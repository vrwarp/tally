/**
 * Everything the kiosk does with a label printer, behind one dynamic import.
 *
 * Loaded the way `services.ts` is — `void import('./printing')` after first
 * paint — with one extra condition: only if `KIOSK_KEYS.printer` says this
 * device has a printer at all. A kiosk in a lobby with no printer never parses a
 * byte of this, and that gate is answered from localStorage by `device.ts`
 * without touching the library.
 *
 * The shape of the thing:
 *
 *   KioskApp ──warm/print──▶ queue.ts ──raster──▶ raster.worker.ts (CPU)
 *                               └─────send─────▶ printer-core (USB, here)
 *
 * The worker does the rasterising because it is one long synchronous pass and
 * the kiosk's first rule is that the screen does not stutter. The transport
 * stays here because `navigator.usb` is not exposed to workers. `queue.ts` owns
 * ordering, staleness and failure, and knows about neither.
 *
 * Three things this file is careful about.
 *
 * **It never blocks a tick.** `printLabel` returns immediately and cannot throw.
 * `onConfirm` paints the green tick before the check-in write lands, and a label
 * is even less of a reason to make a parent wait.
 *
 * **It never tells a parent.** A printer problem goes into `PrinterState`, which
 * only staff-facing surfaces read. A red line beside a green tick reads as "your
 * check-in failed", and a parent cannot fix a printer anyway.
 *
 * **It keeps the device open.** `getPairedPrinterDevices` needs no user gesture,
 * so a paired printer is reopened silently at boot and held for the evening.
 * `queryStatus` is never called on the way to printing: it costs a round trip
 * and takes the printer's busy lock.
 *
 * **It writes down what happened.** Every state change, every device the
 * browser listed or lost, every failed open with the browser's own error name,
 * and everything the library's transport says about the wire, into `log.ts` —
 * because "the printer was unplugged" on a screen whose cable is still in is a
 * question the morning after, and until this existed nothing could answer it.
 *
 * **It reconnects by itself.** The library's `disconnect` means "a transfer was
 * rejected", which a printer still on the bus does now and then, and the
 * browser's `disconnect` means the device left. The first used to be shown as
 * the second and left there until somebody re-paired; now it is given a
 * moment for the browser to confirm, checked against the device list, and
 * reopened with backoff if the printer is still there. See `startRecovery`.
 */
import {
  BridgeTransport,
  BrotherQLPrinterCore,
  getPairedPrinterDevices,
  isWebUsbSupported,
  listBridgePrinters,
  requestPrinterDevice,
  watchConnectionEvents,
  type BridgePrinterInfo,
  type BridgeStatusMode,
  type PrinterStatus,
} from '@vrwarp/brother-ql-webusb/printer-core';
import type { Label } from '@vrwarp/brother-ql-webusb/labels';
import { anyTokenFilled, fillLabelTokens, type LabelTemplate } from '@/lib/labelTemplate';
import type { KioskBinding } from '../binding';
import type { KioskStudent } from '../search';
import {
  adoptAllergyNote,
  allergyFor,
  forgetAllergies,
  forgetAllergy,
  startAllergyLookup,
} from './allergy';
import { matchLabels, modelFromProductName, preferredLabel } from './detect';
import { tokenValuesFor } from './tokens';
import { compressFor } from './compression';
import {
  DEFAULT_PRINTER_LABEL,
  DEFAULT_PRINTER_MODEL,
  clearPrinterConfig,
  compressionOf,
  connectionOf,
  readPrinterConfig,
  writePrinterConfig,
  type PrinterConfig,
  type PrinterConnection,
} from './device';
import { ensureDeviceId, readPrintServer } from '../storage';
import {
  createLabelQueue,
  type LabelJob,
  type LabelLane,
  type PrintedLabel,
  type RasterResult,
} from './queue';
import type { OwedTag } from '../owed';
import { createPrinterLog, isNoise, type PrinterLogEntry } from './log';
import type { GradeStrings } from '@/lib/grades';
import RasterWorker from './raster.worker?worker';
import type { RasterReply, RasterRequest } from './raster.worker';

export {
  DEFAULT_PRINTER_LABEL,
  DEFAULT_PRINTER_MODEL,
  compressionOf,
  connectionOf,
  readPrinterConfig,
} from './device';
export type { PrinterConfig, PrinterConnection } from './device';
export { readPrintServer } from '../storage';

/* The record of what happened, and the two ways the printer screen reads a line of it. */
export { describeAge, describeEntry, type AgeStrings } from './log';
export type { PrinterLogEntry } from './log';

/* What a child's tokens come to, kept reachable through the one handle. */
export { tokenValuesFor } from './tokens';

/*
 * The allergy lookup's own surface, re-exported so `KioskApp` reaches it the way
 * it reaches everything else here — through the one dynamically imported handle.
 */
export {
  ALLERGY_UNREAD,
  forgetAllergies,
  rememberAllergyNote,
  setAllergySource,
} from './allergy';
export type { PrintedLabel } from './queue';
export type { OwedTag } from '../owed';
export type { AllergySource } from './allergy';

/*
 * The model and label tables, re-exported for the setup screen.
 *
 * It needs them as values — a list of models, a list of media, and the media the
 * printer says it can see — and it must not import them itself. `PrinterScreen`
 * is referenced statically by `KioskApp`, so a direct import there would put the
 * tables and the transport into the first-paint graph and undo the whole reason
 * this module is loaded dynamically. Reaching them through the handle keeps the
 * boundary in one place, the same way every screen gets Firebase through
 * `services`.
 */
export { labelName, labelsForModel } from '@vrwarp/brother-ql-webusb/labels';
export { modelIdentifiers } from '@vrwarp/brother-ql-webusb/models';
export type { Label } from '@vrwarp/brother-ql-webusb/labels';
export type { PrinterStatus } from '@vrwarp/brother-ql-webusb/printer-core';

/**
 * Compile-time flag gating the end-to-end seam below. See `lib/firebase.ts`.
 */
declare const __E2E_HOOKS__: boolean;

/**
 * What the printer is doing, as far as any screen needs to know.
 *
 * Deliberately coarse. The only consumer is a staff surface deciding between
 * "fine", "somebody needs to look at this" and a sentence saying what.
 */
/**
 * A sentence for a volunteer, as either a catalogue key or somebody else's words.
 *
 * This module runs outside React and is imported by the label queue, so it
 * cannot translate anything: what it knows is *which* sentence, and the screen
 * that draws it is what turns that into words. Hence `key`.
 *
 * `text` is the other half, and it is not a fallback — two of these sentences
 * genuinely come from outside Tally. The Brother library's status flags carry
 * their own wording for a jam or an open lid, and a platform hint on a claim
 * failure is the browser's. Neither is ours to have a key for, and neither
 * survives translation, so they arrive as the words they are.
 */
export type PrinterNote =
  | { key: PrinterNoteKey }
  | { text: string };

/** Every sentence about the printer that Tally itself writes. */
export type PrinterNoteKey =
  | 'troubleReported'
  | 'adviceLidRollCutter'
  | 'troubleUnplugged'
  | 'advicePlugBackIn'
  | 'troubleHeld'
  | 'troubleEditorLite'
  | 'adviceEditorLite'
  | 'troubleQuietAfterPrint'
  | 'adviceNextLabel'
  | 'troubleUnresponsive'
  | 'adviceOffAndOn'
  | 'troubleBusy'
  | 'adviceTryAgain'
  | 'troubleLabelFit'
  | 'adviceLabelSize'
  | 'troubleNotFound'
  | 'troubleDidNotPrint'
  | 'troubleUnsupported'
  | 'troubleStale'
  | 'adviceCheckPrinter'
  | 'notConnected'
  | 'noPrinter'
  /* The print server — see docs/wifi-printing.md. Which half failed is the point. */
  | 'troublePrintServerUnreachable'
  | 'advicePrintServer'
  | 'troublePrintServerLost'
  | 'troublePrintServerRefusedKey'
  | 'adviceKeyInSettings'
  | 'troublePrinterInUse'
  | 'troublePrinterNotOnServer'
  | 'adviceCheckPrintServer'
  | 'troublePrintServerCannotReachPrinter'
  | 'advicePrinterPowerWifi'
  | 'troublePrintServerProblem'
  | 'troubleNoPrintServer'
  | 'adviceSetPrintServer'
  | 'troublePrinterNoStatus';

export type PrinterState =
  | { kind: 'idle' }
  | { kind: 'unsupported'; message: PrinterNote }
  /**
   * Set up with a printer the browser does not list. `searching` while the
   * boot retry is still looking — the printer may just be slow to enumerate
   * after a reload — and false once it has settled, which is when a screen
   * should say so in words.
   */
  | { kind: 'unpaired'; searching: boolean }
  | {
      kind: 'ready';
      config: PrinterConfig;
      /**
       * Whether a person pressed something on a staff screen to get here.
       *
       * `press` for the browser's chooser and for **Look again**; absent for
       * every silent path — the boot, the recovery ladder, a `connect` event,
       * the next family's label. One reader, and it is the whole of why the
       * field exists: the kiosk may open the owed confirm by itself *only*
       * when somebody just asked the printer a question and is looking at the
       * answer. A screen that swapped under a hand on a timer's say-so would
       * land a descending thumb on a commit it never aimed at.
       *
       * Deliberately not part of {@link sameState}: this is a property of the
       * arrival, not of what the screen says, so a second `ready` never
       * re-renders for it.
       */
      cause?: 'press';
      /**
       * Set when the kiosk is set up for the print server but is printing
       * over a USB printer because the server could not be reached. The
       * printer screen says so; nothing switches back by itself mid-evening —
       * the next reopen tries the server first again. See `reopen`.
       */
      fallback?: 'usb';
    }
  | { kind: 'trouble'; message: PrinterNote; advice: PrinterNote | null };

/**
 * What asking the printer about itself came to.
 *
 * Handed back by {@link pairPrinter} and {@link checkPrinter} so the setup
 * screen can both show the filled-in answers and say how much of them was a
 * guess. Everything in here has already been applied — this is a report, not a
 * proposal.
 */
export interface PrinterDetection {
  /** What the kiosk is set to now, printer's answers included. */
  config: PrinterConfig;
  /**
   * Whether the model came off the printer rather than being left as it was.
   *
   * False means the USB product string matched nothing in the model table, and
   * the list on the setup screen is still somebody's to answer.
   */
  modelFromPrinter: boolean;
  /**
   * Every roll the sensed media could be. Empty when nothing matched, or when
   * the printer could not be asked.
   *
   * More than one is the interesting case: `config.label` is then the plainest
   * of them rather than a fact, and the screen says which was taken.
   */
  matched: readonly Label[];
  /** The packet those came from, or `null` if the printer did not answer. */
  status: PrinterStatus | null;
}

/* -------------------------------------------------------------------------- */
/* State, and who is listening                                                 */
/* -------------------------------------------------------------------------- */

let state: PrinterState = { kind: 'idle' };
const listeners = new Set<(state: PrinterState) => void>();

/**
 * The children whose name tag never came out, and when it should have.
 *
 * Not the same set as "labels that failed", and the difference is the whole of
 * why it is a map here rather than a filter over the log. A label that failed
 * while the printer was still `ready` — one rejected transfer the recovery
 * ladder quietly fixes — leaves the parent's own ten-minute hold available, so
 * it is theirs to print and no staff surface should count it; that failure
 * never reaches `owe`. What does reach it is every failure the kiosk *painted*,
 * which is exactly the set nobody else can fix. See `../owed.ts` for what is
 * then done with it, and `reprintOffer.ts` for the hold this defers to.
 *
 * Bounded by age rather than by count, in the screens that read it: the log's
 * eight is a bound on names held in memory for weeks, and dropping the oldest
 * *here* would drop the children who have been in a room longest without a
 * tag — the rows a runner most needs. Ids and moments only; the names come
 * from the roster at render.
 */
const owed = new Map<string, number>();

/** Write one down. Never for a test label, which is about the printer. */
function owe(job: LabelJob): void {
  if (!job.name || job.owable === false) return;
  owed.set(job.studentId, job.atMs ?? Date.now());
}

/**
 * The record of what happened — see `log.ts`. Module-level like the state,
 * and for the same reason: there is one printer and one evening.
 */
const log = createPrinterLog();

/**
 * The library's diagnostics, pointed at the log.
 *
 * With a tracer attached the transport narrates every open, claim, stall,
 * resync and timeout — and, the one that started all this, the exact browser
 * error behind a `disconnect`. Without one it does not even build the event
 * objects, which is what the kiosk did until now. The per-chunk chatter of a
 * label going out is dropped on the way in; see `isNoise`.
 */
const tracer = {
  event(category: string, name: string, data?: Record<string, unknown>): void {
    if (!isNoise(name)) log.record(category, name, data);
  },
};

/** Whether two states would read the same on a screen. */
function sameState(a: PrinterState, b: PrinterState): boolean {
  if (a.kind !== b.kind) return false;
  // By what the note *says*, not by object identity: `describe` builds a fresh
  // `{ key }` for every failure, so comparing references would write the same
  // trouble down twice.
  if (a.kind === 'trouble' && b.kind === 'trouble') return noteId(a.message) === noteId(b.message);
  if (a.kind === 'unpaired' && b.kind === 'unpaired') return a.searching === b.searching;
  if (a.kind === 'ready' && b.kind === 'ready') return a.fallback === b.fallback;
  return true;
}

/** A note as one stable token for the record — its key, or the words it came as. */
function noteId(note: PrinterNote): string {
  return 'key' in note ? note.key : note.text;
}

/**
 * `cause` is for the record: the same `trouble` arriving from a failed reopen
 * and from a failed label are two different stories. A state that merely
 * repeats itself — `ready` republished by a second `ready()` on an open
 * printer — is not written down, so the record is transitions rather than
 * heartbeats.
 */
function setState(next: PrinterState, cause: string): void {
  if (!sameState(state, next)) {
    log.record(
      'state',
      next.kind,
      // The note's *identity*, not its words: this record is copied out for
      // support, and a key that means the same thing in every language is more
      // use there than a sentence that changes with the kiosk's setting.
      next.kind === 'trouble' ? { cause, message: noteId(next.message) } : { cause },
    );
  }
  state = next;
  for (const listener of listeners) listener(next);
}

export function currentState(): PrinterState {
  return state;
}

export function subscribe(listener: (state: PrinterState) => void): () => void {
  listeners.add(listener);
  listener(state);
  return () => listeners.delete(listener);
}

/**
 * A library error as a sentence somebody in a lobby could act on.
 *
 * The `code` values are the package's documented stable surface; the messages
 * here are ours, because "PrinterStatusError" is not something to put in front
 * of a volunteer. Anything unrecognised falls through to its own message rather
 * than to a shrug — an unknown failure that says nothing is worse than one that
 * says too much.
 */
function describe(error: unknown): { message: PrinterNote; advice: PrinterNote | null } {
  const code = (error as { code?: string } | null)?.code;
  const hint = (error as { platformHint?: string } | null)?.platformHint ?? null;
  const advice: PrinterNote | null = hint === null ? null : { text: hint };
  /*
   * Whether the failure is about a USB cable or a print server. By the printer
   * in hand first — a kiosk on its USB fallback that loses that printer has
   * lost a cable, whatever its config says — and by the config when there is
   * no printer, which is the case after a failed open.
   */
  const overUsb = printer ? printer.device !== undefined : connectionOf(config).kind === 'usb';

  switch (code) {
    // Thrown by this module, not the library: the sentence on the Error is for
    // the log and the caller, and the screen gets the catalogue's words for it.
    case 'no-printer':
      return overUsb
        ? { message: { key: 'notConnected' }, advice: { key: 'advicePlugBackIn' } }
        : { message: { key: 'troublePrintServerUnreachable' }, advice: { key: 'advicePrintServer' } };
    case 'no-config':
      return { message: { key: 'noPrinter' }, advice: null };
    case 'no-print-server':
      return { message: { key: 'troubleNoPrintServer' }, advice: { key: 'adviceSetPrintServer' } };
    case 'no-status-path':
      return { message: { key: 'troublePrinterNoStatus' }, advice: null };
    case 'bridge':
      return describeBridge((error as { reason?: string }).reason, error);
    case 'printer-error': {
      const flags = (error as { errors?: { message: string }[] }).errors ?? [];
      const flag = flags[0]?.message;
      return {
        // The library's own words for a jam or an open lid — see `PrinterNote`.
        message: flag ? { text: flag } : { key: 'troubleReported' },
        advice: { key: 'adviceLidRollCutter' },
      };
    }
    case 'disconnected':
      return overUsb
        ? { message: { key: 'troubleUnplugged' }, advice: { key: 'advicePlugBackIn' } }
        : { message: { key: 'troublePrintServerLost' }, advice: { key: 'advicePrintServer' } };
    case 'claim-failed':
      return { message: { key: 'troubleHeld' }, advice };
    case 'editor-lite':
      return {
        message: { key: 'troubleEditorLite' },
        advice: { key: 'adviceEditorLite' },
      };
    case 'status-timeout': {
      // The library waits for the printer to say it is ready for the next job
      // after the last page. A printer that printed every page and then went
      // quiet is not one that stopped responding — the sticker is in the tray.
      const printed = Number((error as { pagesPrinted?: unknown }).pagesPrinted);
      if (printed > 0) {
        return {
          message: { key: 'troubleQuietAfterPrint' },
          advice: { key: 'adviceNextLabel' },
        };
      }
      return { message: { key: 'troubleUnresponsive' }, advice: { key: 'adviceOffAndOn' } };
    }
    case 'transfer-timeout':
      return { message: { key: 'troubleUnresponsive' }, advice: { key: 'adviceOffAndOn' } };
    case 'busy':
      return { message: { key: 'troubleBusy' }, advice: { key: 'adviceTryAgain' } };
    case 'raster':
      return {
        message: { key: 'troubleLabelFit' },
        advice: { key: 'adviceLabelSize' },
      };
    case 'unknown-model':
    case 'unknown-label':
      return { message: { key: 'troubleNotFound' }, advice: null };
    default:
      return {
        message:
          error instanceof Error ? { text: error.message } : { key: 'troubleDidNotPrint' },
        advice: null,
      };
  }
}

/**
 * The print server's refusals, each as the half that failed.
 *
 * A volunteer who reads "the printer did not print" cannot act on it; one who
 * reads "the print server could not be reached" checks the Wi-Fi and the NAS,
 * and one who reads "the print server could not reach the printer" checks the
 * printer. The `reason` values are the library's stable surface.
 */
function describeBridge(
  reason: string | undefined,
  error: unknown,
): { message: PrinterNote; advice: PrinterNote | null } {
  switch (reason) {
    case 'connection':
    case 'timeout':
    case 'protocol':
      return { message: { key: 'troublePrintServerUnreachable' }, advice: { key: 'advicePrintServer' } };
    case 'unauthorized':
      return { message: { key: 'troublePrintServerRefusedKey' }, advice: { key: 'adviceKeyInSettings' } };
    case 'printer-busy':
      return { message: { key: 'troublePrinterInUse' }, advice: { key: 'adviceTryAgain' } };
    case 'unknown-printer':
      return { message: { key: 'troublePrinterNotOnServer' }, advice: { key: 'adviceCheckPrintServer' } };
    case 'connect-failed':
    case 'status-failed':
    case 'status-unavailable':
    case 'write-failed':
      return {
        message: { key: 'troublePrintServerCannotReachPrinter' },
        advice: { key: 'advicePrinterPowerWifi' },
      };
    default:
      return {
        message: { key: 'troublePrintServerProblem' },
        advice: error instanceof Error && error.message ? { text: error.message } : null,
      };
  }
}

/**
 * An error as the record wants it: names, never the object.
 *
 * The browser's own errors are `DOMException`s, and the interesting thing about
 * one is its `name` — `NetworkError` is a transfer that failed on a device still
 * present, `NotFoundError` one that has gone — which is exactly what `describe`
 * above cannot use: a DOMException's `code` is a number, and the switch wants
 * the library's strings. The library wraps the browser's error as `cause`, so
 * both layers are kept.
 */
function errorInfo(error: unknown): Record<string, string> {
  const info: Record<string, string> = {};
  const failure = error as
    | { name?: unknown; code?: unknown; message?: unknown; cause?: unknown }
    | null
    | undefined;
  if (typeof failure?.name === 'string') info.error = failure.name;
  if (typeof failure?.code === 'string') info.code = failure.code;
  // The print server's refusals carry which half failed as `reason`; the
  // record wants it for the same reason the screen does.
  if (typeof (failure as { reason?: unknown } | null)?.reason === 'string') {
    info.reason = (failure as { reason: string }).reason;
  }
  if (typeof failure?.message === 'string') info.message = failure.message;
  // `underlying` rather than `cause`: the record's `cause` is why the kiosk
  // acted, and the two are written into the same entry.
  const underlying = failure?.cause as { name?: unknown; message?: unknown } | null | undefined;
  if (typeof underlying?.name === 'string') info.underlying = underlying.name;
  if (typeof underlying?.message === 'string') info.underlyingMessage = underlying.message;
  return info;
}

/** What the record may know about a USB device: what it is, never its serial. */
interface UsbIdentity {
  vendorId?: number;
  productId?: number;
  serialNumber?: string | null;
  productName?: string | null;
}

function identity(
  device: UsbIdentity | null | undefined,
): Record<string, string | number | boolean> {
  if (!device) return {};
  const named: Record<string, string | number | boolean> = {
    hasSerial: typeof device.serialNumber === 'string' && device.serialNumber.length > 0,
  };
  if (typeof device.vendorId === 'number') named.vendorId = device.vendorId;
  if (typeof device.productId === 'number') named.productId = device.productId;
  if (device.productName) named.productName = device.productName;
  return named;
}

/**
 * Whether a device the browser is talking about is the one this kiosk holds.
 *
 * The same object first — Chrome hands a page one `USBDevice` per device for
 * as long as it stays plugged in — then vendor, product and serial, for the
 * device that has been re-enumerated in between. Either side missing is taken
 * as a yes: a kiosk holding no printer has nothing to defend, and the library
 * filters these events to Brother devices already.
 */
function isOurs(
  candidate: UsbIdentity | null | undefined,
  ours: UsbIdentity | null | undefined,
): boolean {
  if (!candidate || !ours) return true;
  if (candidate === ours) return true;
  return (
    candidate.vendorId === ours.vendorId &&
    candidate.productId === ours.productId &&
    (candidate.serialNumber ?? null) === (ours.serialNumber ?? null)
  );
}

/** Whether the browser threw this page away and brought it back — Chrome says so on the document. */
function wasDiscarded(): boolean {
  return Boolean((document as { wasDiscarded?: boolean }).wasDiscarded);
}

/* -------------------------------------------------------------------------- */
/* The worker                                                                  */
/* -------------------------------------------------------------------------- */

let worker: Worker | null = null;
let nextRequestId = 1;
const waiting = new Map<number, (reply: RasterReply) => void>();
/** Owed tags not yet handed to the worker, oldest first. See `rasterInWorker`. */
const behind: (() => void)[] = [];

/**
 * The worker, started on first use.
 *
 * Lazily, so a kiosk whose printer has been unplugged for a month is not also
 * running a thread for it. Once started it is kept: the startup cost is paid
 * against the first label of the evening, not against every one.
 */
function rasterWorker(): Worker {
  if (worker) return worker;
  const started = new RasterWorker();
  started.onmessage = (event: MessageEvent<RasterReply>) => {
    const resolve = waiting.get(event.data.id);
    if (!resolve) return;
    // Stryker disable next-line CallExpression: the worker answers each request
    // once, so nothing can observe the entry still being there. It is here so a
    // lobby screen's map does not grow by one per label for the evening.
    waiting.delete(event.data.id);
    resolve(event.data);
    if (waiting.size === 0) behind.shift()?.();
  };
  worker = started;
  return started;
}

/**
 * Have the worker draw one label.
 *
 * An owed tag is handed over only when the worker has nothing else to do. The
 * worker answers in the order it is asked and cannot be interrupted, so a batch
 * posted all at once put a dozen drawings in front of the label of whoever
 * tapped next — the family `queue.ts` promises never waits behind a batch. Fed
 * one at a time, the most a live label waits for is the one already started.
 */
function rasterInWorker(
  config: PrinterConfig,
  job: LabelJob,
  lane: LabelLane,
): Promise<RasterResult> {
  return new Promise<RasterResult>((resolve, reject) => {
    const post = () => {
      // Stryker disable next-line UpdateOperator: all this has to be is a number
      // no other in-flight request is using, and counting either way gives one.
      const id = nextRequestId++;
      waiting.set(id, (reply) => {
        if (reply.ok) resolve({ job: reply.job, pageCount: reply.pageCount });
        else reject(new Error(reply.message));
      });
      const request: RasterRequest = {
        id,
        model: config.model,
        label: config.label,
        compress: compressionOf(config) && compressFor(config.model),
        template: job.template,
        values: job.values,
      };
      rasterWorker().postMessage(request);
    };
    if (lane === 'owed' && waiting.size > 0) behind.push(post);
    else post();
  });
}

/* -------------------------------------------------------------------------- */
/* The device                                                                  */
/* -------------------------------------------------------------------------- */

let printer: BrotherQLPrinterCore | null = null;
let config: PrinterConfig | null = null;
let opening: Promise<void> | null = null;
let watching: (() => void) | null = null;
let lifecycle: (() => void) | null = null;

/**
 * How long a dead transport is given for the browser to say the device has
 * gone, before the kiosk goes and looks for itself.
 *
 * A real unplug rejects the pending transfer and fires the browser's own
 * `disconnect` within a few hundred milliseconds of each other, in either
 * order. A transfer that failed on a printer still there fires only the
 * first. Waiting this long is what tells them apart without a device list.
 */
export const RECOVERY_GRACE_MS = 1_500;

/**
 * How long each attempt to reopen a printer still on the bus waits, by attempt.
 *
 * The first is immediate and silent — most of these are one rejected transfer,
 * and the reopen simply works. The second is the one that gets to colour the
 * screen, with the real error. The last interval repeats: a claim held by
 * another tab is released when that tab closes, and a kiosk that stopped asking
 * would never notice.
 */
export const RECOVERY_ATTEMPT_MS = [0, 1_000, 5_000, 30_000, 60_000] as const;

/**
 * How long a configured printer the browser does not list at boot is looked
 * for before the screen says so. A printer still enumerating after the
 * nightly reload, or after the tablet woke, turns up inside this.
 */
export const BOOT_RETRY_MS = [2_000, 3_000, 5_000] as const;

/** Longest a close is waited for before the page moves on without it. */
export const CLOSE_CAP_MS = 2_000;

/**
 * How long after a job the print server's printer is held before another
 * kiosk may have it. Long enough that a family's three labels share one
 * open; short enough that the second kiosk in the room is never waiting on
 * an idle one. See `BridgeLeaseOptions` in the library.
 */
export const LEASE_IDLE_MS = 3_000;

/**
 * How long a label waits for a printer another kiosk is using before it fails
 * the ordinary way and is owed. The queue's two-minute staleness rule applies
 * on top. Thirty seconds was the product owner's number.
 */
export const BUSY_WAIT_MS = 30_000;

/**
 * How long a print server label may wait for the printer to confirm it.
 *
 * The library's own allowance is ten seconds of status silence, which is right
 * for a USB printer that volunteers its packets. A server printer is polled
 * over SNMP, and on the first Sunday's Wi-Fi those reads were lost in bursts
 * of more than ten seconds while the printer, which had every byte, printed:
 * the kiosk called the label failed, owed it, and the volunteer printed it
 * again. Thirty seconds is longer than any burst the bundle showed and still
 * short enough that a printer which has really stopped is reported before the
 * family has left the glass.
 */
export const SERVER_STATUS_TIMEOUT_MS = 30_000;

/**
 * How long a printer the server could not reach is taken at its word.
 *
 * Each attempt to open an unreachable printer costs the server its connect
 * timeout — three to five seconds on that Sunday — and a batch of owed tags
 * made that attempt once per tag, so nine tags kept the kiosk at it for a
 * minute before it could say the printer was gone. Within this window a label
 * is refused outright with the same failure, so the batch fails in one breath
 * and is owed again at once. A press on the printer screen clears it, because
 * the person pressing is asking for a real look.
 */
export const UNREACHABLE_HOLD_MS = 10_000;

type Timer = ReturnType<typeof setTimeout>;

/** A transport that died with its printer still listed, being brought back. */
let recovery: { dead: BrotherQLPrinterCore; timer: Timer | null; attempt: number } | null = null;

/** The boot-time search for a printer the browser has not listed yet. */
let bootRetry: { timer: Timer | null; step: number } | null = null;

function stopBootRetry(): void {
  if (bootRetry?.timer) clearTimeout(bootRetry.timer);
  bootRetry = null;
}

/** Nothing pending: the printer is open, gone for good, or being let go of. */
function cancelTimers(): void {
  if (recovery?.timer) clearTimeout(recovery.timer);
  recovery = null;
  stopBootRetry();
}

/**
 * The printer has gone: let go of it and say so.
 *
 * Reached from the browser's own `disconnect` for this device, from a dead
 * transport whose device the browser no longer lists, and from a wake that
 * finds the device missing. The connect watcher is what brings it back.
 */
function lose(gone: BrotherQLPrinterCore, cause: string): void {
  cancelTimers();
  if (printer === gone) printer = null;
  void gone.close().catch(() => {});
  setState(
    {
      kind: 'trouble',
      message: { key: 'troubleUnplugged' },
      advice: { key: 'advicePlugBackIn' },
    },
    cause,
  );
}

/**
 * The library says the transport died. Was that the printer leaving, or one
 * rejected transfer on a printer still there?
 *
 * Nothing is said to the screens yet. A real unplug announces itself through
 * the browser's `disconnect` inside the grace period and `lose` takes over;
 * otherwise `decide` asks the browser what it lists.
 */
function startRecovery(dead: BrotherQLPrinterCore): void {
  if (recovery?.dead === dead) return;
  if (recovery?.timer) clearTimeout(recovery.timer);
  recovery = {
    dead,
    attempt: 0,
    timer: setTimeout(() => {
      void decide(dead);
    }, RECOVERY_GRACE_MS),
  };
}

/**
 * Whether something else has already brought a printer back, so the recovery
 * can stand down: a connect event, a label, a press, or the kiosk letting go.
 *
 * By whether a printer is *open*, never by which object is in hand. A label's
 * own reopen that failed leaves a fresh, unopened core in `printer`, and a
 * recovery that stood down for that — as it did, comparing identities — left
 * the kiosk in trouble until the next label, wake or press. The print server
 * journeys found it on an outage that hit mid-label.
 */
function overtaken(): boolean {
  return !config || printer?.opened === true;
}

async function decide(dead: BrotherQLPrinterCore): Promise<void> {
  if (overtaken()) {
    recovery = null;
    return;
  }
  // Whatever stands for the printer now: the dead core, or the unopened one a
  // failed reopen left behind — same device either way.
  const held = printer ?? dead;
  // A print server connection has no bus to ask. The socket said it closed;
  // whether the server is back is found out by trying, on the same ladder.
  if (held.device === undefined) {
    scheduleAttempt(dead, 0);
    return;
  }
  let devices: UsbIdentity[] | null;
  try {
    devices = await getPairedPrinterDevices();
  } catch (error) {
    log.record('kiosk', 'devices-failed', { cause: 'transport-lost', ...errorInfo(error) });
    devices = null;
  }
  if (overtaken()) {
    recovery = null;
    return;
  }
  if (devices) {
    // `device` is undefined on a core driven by a non-USB transport (the
    // library's `device` getter is optional since the bridge transport); the
    // USB ladder only ever runs for a USB printer, so an absent device is
    // simply "not among them".
    const lost = held.device;
    const present = lost !== undefined && devices.some((device) => isOurs(device, lost));
    log.record('usb', 'devices', {
      cause: 'transport-lost',
      count: devices.length,
      present,
      same: lost !== undefined && devices.includes(lost),
    });
    if (!present) {
      lose(held, 'transport-lost');
      return;
    }
  }
  scheduleAttempt(dead, 0);
}

function scheduleAttempt(dead: BrotherQLPrinterCore, attempt: number): void {
  const delay = RECOVERY_ATTEMPT_MS[Math.min(attempt, RECOVERY_ATTEMPT_MS.length - 1)];
  recovery = {
    dead,
    attempt,
    timer: setTimeout(() => {
      void attemptReopen(dead, attempt);
    }, delay),
  };
}

async function attemptReopen(dead: BrotherQLPrinterCore, attempt: number): Promise<void> {
  // Never from a timer onto a printer that is already open: `reopen` would
  // republish `ready`, and the printer screen redraws on every publish.
  if (!config || printer?.opened) {
    recovery = null;
    return;
  }
  log.record('kiosk', 'recovery', { attempt });
  await reopen('recovery', { quiet: attempt === 0 });
  if (printer?.opened) {
    recovery = null;
    return;
  }
  // The printer left while this was looking. The connect watcher owns it now.
  if (state.kind === 'unpaired') {
    recovery = null;
    return;
  }
  scheduleAttempt(dead, attempt + 1);
}

/** Attach to a device and hold it open for the evening. */
async function adopt(
  device: BrotherQLPrinterCore,
  active: PrinterConfig,
  cause: string,
  fallback?: 'usb',
): Promise<void> {
  printer = device;
  device.model = active.model;
  device.on('disconnect', () => {
    // A core this module has already let go of has nothing to say.
    if (printer !== device) return;
    // The reader loop's transfer was rejected. The library calls that a
    // disconnect whatever the browser said, and the browser's own words are
    // already in the record by now — they are the difference between a printer
    // that left the bus and one still there behind a failed transfer. Which
    // of the two it was is decided in a moment, not here.
    log.record('kiosk', 'transport-lost', identity(device.device));
    startRecovery(device);
  });
  await device.open();
  setState(readyState(active, cause, fallback), cause);
}

/**
 * The `ready` state, carrying whether a press is what produced it.
 *
 * One place rather than two, because the two publishers of `ready` — this
 * module's `adopt` and `reopen`'s already-open shortcut — are the two ends of
 * the same question, and a hand-off that fired from one and not the other
 * would be a hand-off nobody could predict. See the `cause` field.
 */
function readyState(active: PrinterConfig, cause: string, fallback?: 'usb'): PrinterState {
  const pressed = cause === 'pair' || cause === LOOK_AGAIN || cause === RE_ADOPT;
  return {
    kind: 'ready',
    config: active,
    ...(pressed ? { cause: 'press' as const } : {}),
    ...(fallback ? { fallback } : {}),
  };
}

/**
 * The cause `ready()` records when a volunteer pressed **Look again**.
 *
 * The same call serves the boot, where nobody pressed anything, so the caller
 * says which it is. It is a log line as well as a flag: "why did the printer
 * come back at 9:31" is answered by the word, in the record, for free.
 */
export const LOOK_AGAIN = 'look-again';

/**
 * The cause `ready()` records when staff asked the tablet to hand the printer over.
 *
 * Distinct from {@link LOOK_AGAIN} in the record because the two answer
 * different questions. *Look again* asks whether the printer is back; this asks
 * whether the *tablet's policy* is working at all, and the difference matters to
 * whoever reads the log afterwards — a `forget` followed by a `policy-grant` is
 * the proof that `WebUsbAllowDevicesForUrls` took, and a `forget` followed by
 * nothing is the proof that it did not.
 */
export const RE_ADOPT = 're-adopt';

/**
 * A printer this kiosk was never set up with, granted to the origin anyway.
 *
 * On a managed tablet, Chrome's `WebUsbAllowDevicesForUrls` pre-grants the
 * printer to this origin without anybody touching a chooser — see
 * `docs/tablet-management.md`. That makes a state this module did not used to
 * have: the device is *present* while the config is *absent*. `ready()` read
 * the absent config, concluded there was no printer, and returned `idle`
 * without ever asking the bus — so the pre-grant was invisible to precisely the
 * kiosk it was configured for, and a shelf tablet staged printer-free came up
 * asking a volunteer to connect a printer that was already connected.
 *
 * So: look before concluding. Returns the config to carry on with, or null when
 * this really is a kiosk with no printer, which is still the common case.
 *
 * The roll is a guess and is flagged as one. `checkPrinter` settles it against
 * what the printer reports the next time the screen is opened, and until then
 * the chooser's strip reads the flag and colours the printer amber rather than
 * green — the same treatment a chooser-paired printer gets when its media could
 * not be read. Inventing a media size and calling it a fact is how a nursery
 * gets a sheet of labels cropped down the middle.
 */
async function adoptPolicyGrant(): Promise<PrinterConfig | null> {
  if (!isWebUsbSupported()) return null;
  try {
    // Brother only, deliberately. The policy pre-grants three vendors because a
    // grant is free and a replacement printer is not, but this transport speaks
    // one of them — see `src/lib/printerVendor.ts`.
    const paired = await BrotherQLPrinterCore.getPairedDevices({
      model: DEFAULT_PRINTER_MODEL,
      diagnostics: tracer,
    });
    const found = paired[0];
    if (!found) return null;
    const granted: PrinterConfig = {
      model: modelFromProductName(found.device?.productName) ?? DEFAULT_PRINTER_MODEL,
      label: DEFAULT_PRINTER_LABEL,
      guessed: true,
      viaPolicy: true,
    };
    log.record('kiosk', 'policy-grant', identity(found.device));
    writePrinterConfig(granted);
    return granted;
  } catch (error) {
    // A bus that will not answer is not a printer that is not there, and this
    // path has no screen to colour: `ready` falls back to `idle`, which is what
    // it would have done a moment ago anyway.
    log.record('kiosk', 'policy-grant-failed', errorInfo(error));
    return null;
  }
}

/**
 * Reopen the printer this kiosk was set up with, if it is there.
 *
 * No user gesture: `getDevices` returns what the origin has already been granted,
 * which is exactly the case a kiosk that rebooted at 4am is in.
 */
export async function ready(
  /**
   * Why this is being called: the boot, or a volunteer pressing **Look again**.
   *
   * Only the printer screen passes {@link LOOK_AGAIN} or {@link RE_ADOPT}, and
   * only from a press. It reaches the state as `cause: 'press'` and it reaches
   * the record as the word — both of which exist so the kiosk can tell "the
   * printer came back because somebody asked it to, and they are looking at the
   * screen" from the four ways it comes back with nobody watching.
   */
  cause: 'boot' | typeof LOOK_AGAIN | typeof RE_ADOPT = 'boot',
): Promise<PrinterState> {
  const stored = readPrinterConfig() ?? (await adoptPolicyGrant());
  if (!stored) {
    setState({ kind: 'idle' }, cause);
    return state;
  }
  config = stored;

  // WebUSB gates the USB kind only. A kiosk on the print server prints from
  // any browser; its USB fallback simply has nothing to fall back to here.
  if (!isWebUsbSupported() && connectionOf(stored).kind === 'usb') {
    setState(
      {
        kind: 'unsupported',
        message: { key: 'troubleUnsupported' },
        // No advice: nobody in a lobby is going to change browser, and the
        // person who can is reading the setup docs rather than this screen.
      },
      cause,
    );
    return state;
  }

  // Reconnection is this layer's job — the library reports connect and
  // disconnect but never reopens the device itself. One reopen on a connect
  // event is what a kiosk needs, and upstream has now seen the whole sequence
  // work on a QL-810W: an unplug mid-job is noticed in about a second and the
  // printer needs nothing after it comes back.
  if (isWebUsbSupported()) {
    watching ??= watchConnectionEvents({
      connect: (device) => {
        log.record('usb', 'connect', identity(device));
        cancelTimers();
        void reopen('usb-connect');
      },
      disconnect: (device) => {
        // The library filters these to Brother devices, not to this one. A
        // second Brother device leaving the bus must not cost the kiosk the
        // printer it is holding — and a printer reached over the print server
        // has no device on this bus at all, so nothing leaving it is ours.
        const held = printer?.device;
        const ours = held !== undefined && isOurs(device, held);
        log.record('usb', 'disconnect', { ...identity(device), ours });
        if (printer && ours) lose(printer, 'usb-disconnect');
      },
    });
  }
  lifecycle ??= watchPageLifecycle();

  log.record('kiosk', 'ready', {
    model: stored.model,
    label: stored.label,
    connection: connectionOf(stored).kind,
    discarded: wasDiscarded(),
  });
  // Searching until proven otherwise — a printer the browser has not listed
  // yet is looked for a little longer before the screen says it is missing.
  // Cancel-then-restart, because this runs again on every printer-screen exit.
  stopBootRetry();
  bootRetry = { timer: null, step: 0 };
  await reopen(cause);
  if (state.kind === 'unpaired') scheduleBootStep();
  else stopBootRetry();
  return state;
}

function scheduleBootStep(): void {
  if (!bootRetry) return;
  const step = bootRetry.step;
  bootRetry.timer = setTimeout(() => {
    void bootStep(step);
  }, BOOT_RETRY_MS[step]);
}

async function bootStep(step: number): Promise<void> {
  if (!bootRetry || !config || printer?.opened) {
    stopBootRetry();
    return;
  }
  // The last look is the one that gets to say what it found; the ones before
  // it are silent, so the screen reads "looking" rather than flickering.
  const last = step + 1 >= BOOT_RETRY_MS.length;
  if (last) bootRetry = null;
  else bootRetry.step = step + 1;
  await reopen(last ? 'boot-settled' : 'boot-retry', { quiet: !last });
  if (!last) scheduleBootStep();
}

/**
 * The page is back: is the printer?
 *
 * A tablet switched away from, locked, or frozen by the platform comes back to
 * the same page with the same transport, and the transport may not have
 * survived. Not open is reopened; open is checked against the browser's list,
 * because a device that left while the page was frozen fired its events into
 * a page that was not listening.
 */
async function verify(cause: string): Promise<void> {
  if (!config) return;
  if (!printer?.opened) {
    await reopen(cause);
    return;
  }
  const held = printer;
  // A print server connection is a socket, and a socket that died while the
  // page was frozen says so itself the moment the page is back — through the
  // transport's `disconnect`, which the ladder answers. Nothing to list.
  if (held.device === undefined) {
    log.record('kiosk', 'verify', { cause, connection: 'server' });
    return;
  }
  let devices: UsbIdentity[];
  try {
    devices = await getPairedPrinterDevices();
  } catch (error) {
    log.record('kiosk', 'devices-failed', { cause, ...errorInfo(error) });
    return;
  }
  if (printer !== held) return;
  const present = devices.some((device) => isOurs(device, held.device));
  log.record('usb', 'devices', { cause, count: devices.length, present });
  if (!present) lose(held, cause);
}

/**
 * Let go of the printer on purpose.
 *
 * Before the page goes away — `pagehide`, and the ~4am reload in `KioskApp`
 * — so the interface is released rather than dropped with the document, and
 * the next page cannot race the browser's teardown for the claim. Capped:
 * a close that hangs must not hold up a reload. Idempotent, so both callers
 * can use it.
 */
export async function closePrinter(cause: string): Promise<void> {
  cancelTimers();
  const held = printer;
  printer = null;
  log.record('kiosk', 'close', { cause, opened: held?.opened ?? false });
  if (!held) return;
  await Promise.race([
    held.close().catch(() => {}),
    new Promise<void>((resolve) => {
      setTimeout(resolve, CLOSE_CAP_MS);
    }),
  ]);
}

/**
 * Put the saved printer down and ask the tablet for one from scratch.
 *
 * Staff-only, from the folded policy block on the printer screen, and it exists
 * to answer one question that cannot otherwise be answered from inside the app:
 * **did `WebUsbAllowDevicesForUrls` actually take?**
 *
 * {@link adoptPolicyGrant} only ever runs on a kiosk with no stored config,
 * because "a printer is granted to this origin and nobody here set one up" is
 * the only evidence a *page* can have that the grant came from the tablet
 * rather than from a chooser — `getDevices()` returns the same `USBDevice`
 * either way and Android Chrome exposes no provenance for a USB permission. So
 * a tablet that was ever paired by hand has spent that evidence, and the policy
 * it is now carrying is invisible to the kiosk forever after. This hands the
 * evidence back: drop the config, and the next `ready()` is indistinguishable
 * from a tablet staged fresh.
 *
 * **What it proves is only as good as what was revoked first.** An old chooser
 * grant in Chrome's site settings makes the printer come back exactly as a
 * policy grant would, and the kiosk will believe it and say so. The screen's
 * copy carries that condition, because this module cannot check it and must not
 * pretend to — see `docs/tablet-management.md` §4.5, which says the same thing
 * about running the check by hand.
 *
 * Safe to press with nothing attached and safe to press twice. The worst case
 * is a kiosk back where it started, one press of *Connect* from a printer.
 *
 * Returns the config the kiosk came back with, or `null` when it came back with
 * nothing — which is the answer the screen reports.
 */
export async function forgetPrinter(): Promise<PrinterConfig | null> {
  await closePrinter(RE_ADOPT);
  clearPrinterConfig();
  config = null;
  log.record('kiosk', 'forget');
  // No interim `idle` published: `ready()` publishes whatever it lands on, and
  // a state that exists only between two lines of this function is a frame the
  // screens would have to render and nobody wants to see.
  await ready(RE_ADOPT);
  return config;
}

/**
 * The page's own comings and goings, written down.
 *
 * A tablet is not a page that runs uninterrupted — it is switched away from,
 * locked, frozen by the platform and brought back days later — and the
 * printer's transport does not survive all of that. These entries are what
 * puts a lost printer next to the thing that lost it.
 */
function watchPageLifecycle(): () => void {
  const onVisibility = () => {
    const visible = document.visibilityState === 'visible';
    log.record('page', 'visibilitychange', { visible });
    if (visible) void verify('wake:visibilitychange');
  };
  const onPageShow = (event: Event) => {
    log.record('page', 'pageshow', { persisted: (event as PageTransitionEvent).persisted });
    void verify('wake:pageshow');
  };
  const onPageHide = (event: Event) => {
    log.record('page', 'pagehide', { persisted: (event as PageTransitionEvent).persisted });
    void closePrinter('pagehide');
  };
  const onFreeze = () => log.record('page', 'freeze');
  const onResume = () => {
    log.record('page', 'resume');
    void verify('wake:resume');
  };
  document.addEventListener('visibilitychange', onVisibility);
  window.addEventListener('pageshow', onPageShow);
  window.addEventListener('pagehide', onPageHide);
  document.addEventListener('freeze', onFreeze);
  document.addEventListener('resume', onResume);
  return () => {
    document.removeEventListener('visibilitychange', onVisibility);
    window.removeEventListener('pageshow', onPageShow);
    window.removeEventListener('pagehide', onPageHide);
    document.removeEventListener('freeze', onFreeze);
    document.removeEventListener('resume', onResume);
  };
}

/**
 * `quiet` keeps a failure out of the state: the first recovery attempt and the
 * boot retry's early looks are silent, because most of them succeed and a
 * screen that flickered through "unplugged" on the way to "ready" has told a
 * volunteer something that was not true. A success is never quiet.
 */
async function reopen(cause: string, options: { quiet?: boolean } = {}): Promise<void> {
  const active = config;
  if (!active) return;
  // A second connect event while the first reopen is still going would
  // otherwise claim the interface twice.
  if (opening) return opening;

  /*
   * The in-flight marker is set *after* the attempt is made and cleared by
   * identity, never from inside it. An `async` function runs synchronously up
   * to its first `await`, and the "already open" branch below has none — so
   * an attempt that cleared the marker in its own `finally` did so before the
   * marker had even been assigned, and the resolved promise then sat in it
   * for the rest of the evening: every later reopen, the recovery ladder's
   * included, returned it and did nothing, and the kiosk stayed "unplugged"
   * with the cable in until the nightly reload. The print server journeys
   * found that: Look again after a jam waited on a boot that had finished
   * hours before.
   */
  // Somebody is looking again — a press, a label, the ladder: whatever the
  // server said a moment ago, this is a fresh question.
  unreachable = null;
  const attempt = (async () => {
    try {
      if (printer?.opened) {
        /*
         * Open already — unless this is the USB fallback of a print server
         * kiosk, where every reopen is the chance to get back to the server
         * the config actually names. Then the fallback printer is put down
         * and the whole ladder runs again; if the server is still down the
         * same USB printer is opened a moment later, still as the fallback.
         */
        const onFallback =
          state.kind === 'ready' && state.fallback !== undefined && connectionOf(active).kind === 'server';
        if (!onFallback) {
          setState({ kind: 'ready', config: active }, cause);
          return;
        }
      }
      // A transport that has already died is closed rather than reopened in
      // place, so whatever it still held is released before another claim.
      if (printer) await printer.close().catch(() => {});
      printer = null;

      const connection = connectionOf(active);
      if (connection.kind === 'server') {
        await reopenServer(active, connection, cause, options);
        return;
      }

      const paired = await BrotherQLPrinterCore.getPairedDevices({
        model: active.model,
        diagnostics: tracer,
      });
      const chosen = chooseDevice(paired, active.model);
      log.record('usb', 'devices', { cause, count: paired.length, ...identity(chosen?.device) });
      if (!chosen) {
        if (!options.quiet) setState({ kind: 'unpaired', searching: bootRetry !== null }, cause);
        return;
      }
      await adopt(chosen, active, cause);
    } catch (error) {
      log.record('kiosk', 'open-failed', { cause, ...errorInfo(error) });
      if (!options.quiet) {
        const { message, advice } = describe(error);
        setState({ kind: 'trouble', message, advice }, cause);
      }
    }
  })();
  opening = attempt;
  try {
    await attempt;
  } finally {
    if (opening === attempt) opening = null;
  }
}

/**
 * The print server first, then a USB printer if there is one.
 *
 * Each reopen of a `server` kiosk tries the server; if that fails and the
 * browser lists a paired Brother device, the kiosk opens it with the same
 * model and roll and says so on the state (`fallback: 'usb'`). Nothing
 * switches back by itself mid-evening — the next reopen, whatever caused it,
 * is this function again, and it starts with the server. A failure with no
 * fallback is worded by which half failed; see `describeBridge`.
 */
async function reopenServer(
  active: PrinterConfig,
  connection: Extract<PrinterConnection, { kind: 'server' }>,
  cause: string,
  options: { quiet?: boolean },
): Promise<void> {
  let failure: unknown;
  try {
    await adopt(serverCore(active, connection), active, cause);
    return;
  } catch (error) {
    failure = error;
    log.record('kiosk', 'open-failed', { cause, connection: 'server', ...errorInfo(error) });
  }
  if (await fallbackToUsb(active, cause)) return;
  if (!options.quiet) {
    const { message, advice } = describe(failure);
    setState({ kind: 'trouble', message, advice }, cause);
  }
}

/**
 * A core for the print server's printer, on a lease: the socket stays up so
 * the kiosk knows the server is reachable and the printer registered, but the
 * printer itself is held only while labels flow — a second kiosk in the room
 * is never locked out by an idle one. See `LEASE_IDLE_MS` and `BUSY_WAIT_MS`.
 */
/**
 * The server's last word that it could not reach the printer, and until when it
 * is believed. See `UNREACHABLE_HOLD_MS`.
 */
let unreachable: { untilMs: number; error: unknown } | null = null;

/** Whether a failure is the server saying the printer itself is out of reach. */
function printerOutOfReach(error: unknown): boolean {
  const failure = error as { code?: unknown; reason?: unknown } | null;
  return failure?.code === 'bridge' && (failure.reason === 'connect-failed' || failure.reason === 'write-failed');
}

function serverCore(
  active: PrinterConfig,
  connection: Extract<PrinterConnection, { kind: 'server' }>,
): BrotherQLPrinterCore {
  const server = readPrintServer();
  if (!server) {
    // Set up for a print server Tally no longer has: the card was cleared, or
    // this kiosk has never received one.
    throw Object.assign(new Error('Tally has no print server.'), { code: 'no-print-server' });
  }
  const transport = new BridgeTransport({
    url: server.url,
    token: server.token,
    printerId: connection.printerId,
    clientName: kioskClientName(),
    lease: { idleMs: LEASE_IDLE_MS, busyTimeoutMs: BUSY_WAIT_MS },
    diagnostics: tracer,
  });
  return new BrotherQLPrinterCore(transport, { model: active.model, diagnostics: tracer });
}

/**
 * What this kiosk calls itself on the print server, so its log and print log
 * say which kiosk printed when several share one token. The device id's
 * prefix: stable across evenings, matchable against the team's Kiosk page,
 * and nobody's name.
 */
function kioskClientName(): string {
  return `kiosk-${ensureDeviceId().slice(0, 8)}`;
}

/**
 * The USB printer, if a `server` kiosk has one to fall back to.
 *
 * Same model and roll — the fallback printer is the one that used to be the
 * only printer, loaded the same way. Silent when there is none: the server's
 * failure is the one worth a sentence.
 */
async function fallbackToUsb(active: PrinterConfig, cause: string): Promise<boolean> {
  if (!isWebUsbSupported()) return false;
  try {
    const paired = await BrotherQLPrinterCore.getPairedDevices({
      model: active.model,
      diagnostics: tracer,
    });
    const chosen = chooseDevice(paired, active.model);
    log.record('usb', 'devices', {
      cause,
      fallback: true,
      count: paired.length,
      ...identity(chosen?.device),
    });
    if (!chosen) return false;
    await adopt(chosen, active, cause, 'usb');
    return true;
  } catch (error) {
    log.record('kiosk', 'fallback-failed', { cause, ...errorInfo(error) });
    return false;
  }
}

/**
 * The paired device that is the configured printer, or the first one.
 *
 * `getPairedDevices` hands back every Brother device the origin was ever
 * granted, whatever `model` it was asked for — the option names the core, it
 * filters nothing — so a lobby with a label printer and a receipt printer both
 * paired used to reopen whichever the browser listed first.
 */
function chooseDevice(
  paired: readonly BrotherQLPrinterCore[],
  model: string,
): BrotherQLPrinterCore | undefined {
  return (
    paired.find((core) => modelFromProductName(core.device?.productName) === model) ?? paired[0]
  );
}

/**
 * Show the browser's device chooser, then ask whatever was picked what it is.
 *
 * The one place a user gesture is required, which is why it is only ever reached
 * from a button pressed directly — the printer screen's primary, and the
 * chooser's connect, which calls this in place rather than sending a volunteer
 * through a screen to press a second button for the same errand. Everything
 * after pairing — reopening at boot, printing, reading status — needs none.
 *
 * "Directly" is load-bearing on the chooser: `requestDevice` needs transient
 * activation and an `await import` spends it, so the chunk has to be resident
 * before the press. That is what `wantsPrinting` widening to the day's list
 * buys — see `KioskApp`.
 *
 * `next` is what the screen was showing when the button was pressed, and it is
 * the fallback rather than the answer: a printer that names itself on the bus
 * and reports the roll it can see has just answered both of the questions that
 * screen exists to ask, and making somebody answer them again from a list is
 * asking them to confirm a guess against a fact. See {@link checkPrinter} for
 * what is and is not taken on trust.
 *
 * `null` when nothing was connected — a dismissed chooser, or a failure the
 * state now carries.
 */
export async function pairPrinter(next: PrinterConfig): Promise<PrinterDetection | null> {
  try {
    const device = await requestPrinterDevice();
    log.record('kiosk', 'pair', identity(device));
    // Before `adopt`, because the model decides the head width the rasteriser
    // builds for and the device is told its model once, here.
    const chosen: PrinterConfig = {
      model: modelFromProductName(device.productName) ?? next.model,
      label: next.label,
    };
    writePrinterConfig(chosen);
    config = chosen;
    if (printer) await printer.close().catch(() => {});
    await adopt(
      new BrotherQLPrinterCore(device, { model: chosen.model, diagnostics: tracer }),
      chosen,
      'pair',
    );
  } catch (error) {
    // Dismissing the chooser is not a failure worth colouring the screen for.
    if ((error as { code?: string }).code === 'selection-cancelled') {
      log.record('kiosk', 'pair-cancelled');
      return null;
    }
    log.record('kiosk', 'pair-failed', errorInfo(error));
    const { message, advice } = describe(error);
    setState({ kind: 'trouble', message, advice }, 'pair-failed');
    return null;
  }
  return checkPrinter();
}

/** Change the model or media without re-pairing. */
export async function configure(next: PrinterConfig): Promise<PrinterState> {
  // How the printer got here survives a change to what is in it. Every caller
  // builds `next` from a model and a roll, so without this the first time
  // anybody picked the other spindle a policy-granted printer would start
  // describing itself as one somebody paired by hand.
  const carried: PrinterConfig = {
    ...next,
    ...(config?.viaPolicy ? { viaPolicy: true } : {}),
    // And how it is reached: changing the roll on the print server's printer
    // must not quietly turn it back into a USB one.
    ...(config?.connection && !next.connection ? { connection: config.connection } : {}),
    // And whether its rows are compressed, which only the switch below changes.
    ...(config?.compress === false && next.compress === undefined ? { compress: false } : {}),
  };
  writePrinterConfig(carried);
  config = carried;
  if (printer) printer.model = next.model;
  log.record('kiosk', 'configure', { model: next.model, label: next.label });
  await reopen('configure');
  return state;
}

/**
 * Switch the compression of label rows on or off, without touching the printer.
 *
 * On is the default and the right answer; the switch exists for a printer that
 * turns out to print compressed rows wrong, so that a Sunday is not lost to
 * finding out. The change is kept with the config and reaches the next label
 * rasterised. Returns the config as it now stands, for the screen to hold.
 */
export function setCompression(enabled: boolean): PrinterConfig | null {
  if (!config) return null;
  const { compress: _was, ...rest } = config;
  const next: PrinterConfig = enabled ? rest : { ...rest, compress: false };
  writePrinterConfig(next);
  config = next;
  log.record('kiosk', 'compression', { enabled });
  return next;
}

/**
 * Ask the printer what it has loaded.
 *
 * Only from the setup screen, and only through {@link checkPrinter}. It costs a
 * round trip and takes the busy lock, so it must never be on the way to a label.
 */
async function readStatus(): Promise<PrinterStatus | null> {
  if (!printer?.opened) return null;
  try {
    return await printer.queryStatus();
  } catch (error) {
    log.record('kiosk', 'status-failed', errorInfo(error));
    const { message, advice } = describe(error);
    setState({ kind: 'trouble', message, advice }, 'status-failed');
    return null;
  }
}

/**
 * The rolls the sensed media could be, or none if the tables refuse the model.
 *
 * `labelsForModel` throws on an identifier it does not carry, which a config
 * written by an older kiosk — or edited by hand — can still be. That is worth
 * saying on the screen and is not worth failing a button press over.
 */
function suggested(status: PrinterStatus, model: string): readonly Label[] {
  try {
    return matchLabels(status, model);
  } catch (error) {
    const { message, advice } = describe(error);
    setState({ kind: 'trouble', message, advice }, 'tables');
    return [];
  }
}

/**
 * What the printer says it is and what it says is in it, adopted.
 *
 * The setup screen's two questions, answered by the machine that knows. Both
 * answers are taken — the config is written and the kiosk is set to them — and
 * both are reported back, because neither is certain in the same way:
 *
 * **The model** is the name the device puts on the USB bus. Right on every QL
 * this has met, and `null` rather than a guess for one it cannot place, in which
 * case whatever was already set is kept and `modelFromPrinter` says so.
 *
 * **The roll** is sensed, and may not resolve to one entry in the table: 62mm
 * tape is both `62` and `62red` and the packet cannot tell them apart. Every
 * match is returned in `matched`, the plainest is taken, and a screen with more
 * than one of them in hand owes somebody a sentence about it.
 *
 * Deliberately not on the boot path. A kiosk reopening its printer at 4am must
 * not overwrite a deliberate `62red` with the roll a status packet cannot
 * distinguish from it — this runs when a person connects a printer or presses
 * the button that says it will.
 *
 * `null` when there is no open printer to ask, which is a screen state rather
 * than a failure.
 */
export async function checkPrinter(): Promise<PrinterDetection | null> {
  // A label in flight holds the printer's busy lock, and a status read that
  // walks into it fails with a sentence a volunteer cannot act on. Let the
  // queue empty first; it is a second at most.
  await queue.idle();
  const active = config;
  if (!active || !printer?.opened) return null;

  // Off the USB bus, or off the print server's record of the printer — the
  // `model` the administrator typed when registering it, which may be blank.
  const detected = modelFromProductName(
    printer.device ? printer.device.productName : serverPrinterOf(printer)?.model,
  );
  // Before the status read rather than after it: a read that fails leaves
  // trouble on the state, and `configure` reopens and would paint over it.
  if (detected !== null && detected !== active.model) {
    await configure({ model: detected, label: active.label });
  }
  const model = config?.model ?? active.model;

  const status = await readStatus();
  const matched = status ? suggested(status, model) : [];
  const label = preferredLabel(matched)?.identifier ?? config?.label ?? active.label;
  if (label !== config?.label) await configure({ model, label });

  /*
   * Whether either answer above had to be guessed, written where the answering
   * happens.
   *
   * The chooser's strip has no `PrinterDetection` — it has a config and a state
   * — so without this it reported a guessed roll as a green *Printer connected*
   * while this screen was calling the same fact amber. `configure` writes the
   * two fields without it, which is the right clearing rule for free: a
   * volunteer who picks the other roll by hand has answered the question, so it
   * stops being a guess.
   *
   * A failed status read leaves the flag alone rather than inventing a guess:
   * nothing was sensed, so nothing was guessed, and the state line is already
   * saying the printer did not answer.
   */
  const guessed =
    status === null ? config?.guessed === true : detected === null || matched.length !== 1;
  if (guessed !== (config?.guessed === true)) {
    const settled: PrinterConfig = {
      model,
      label,
      ...(guessed ? { guessed: true } : {}),
      // Settling the roll answers a question about the media, not about how the
      // printer got here. Dropping this would quietly relabel a policy-granted
      // printer as one somebody paired, the first time the screen is opened.
      ...(config?.viaPolicy ? { viaPolicy: true } : {}),
      ...(config?.connection ? { connection: config.connection } : {}),
    };
    writePrinterConfig(settled);
    config = settled;
  }

  return {
    config: { model, label, ...(config?.connection ? { connection: config.connection } : {}) },
    modelFromPrinter: detected !== null,
    matched,
    status,
  };
}

/** The print server's record of the printer a core is on, if that is how it is reached. */
function serverPrinterOf(core: BrotherQLPrinterCore): BridgePrinterInfo | null {
  const transport = core.transport as { printer?: BridgePrinterInfo | null };
  return transport.printer ?? null;
}

/* -------------------------------------------------------------------------- */
/* The print server                                                            */
/* -------------------------------------------------------------------------- */

/** One printer the print server offers, as the printer screen lists it. */
export interface ServerPrinterChoice {
  id: string;
  name: string;
  /** What the administrator typed when registering it, matched to a model identifier if it is one. */
  model: string | null;
  statusMode: BridgeStatusMode;
  /**
   * Whether the kiosk will pair it. A printer registered with no status path
   * cannot say when a label is out or when it has jammed, and every owed-label
   * and reprint behaviour rests on hearing that — so it is listed, greyed, and
   * refused. docs/wifi-printing.md.
   */
  eligible: boolean;
}

/**
 * What the print server offers this kiosk, by name.
 *
 * Only from the printer screen, behind a press. Throws what the connection
 * threw — the screen words it with {@link describeFailure} — and throws
 * `no-print-server` when Tally has not handed this kiosk one.
 */
export async function listServerPrinters(): Promise<ServerPrinterChoice[]> {
  const server = readPrintServer();
  if (!server) {
    throw Object.assign(new Error('Tally has no print server.'), { code: 'no-print-server' });
  }
  const printers = await listBridgePrinters({
    url: server.url,
    token: server.token,
    clientName: kioskClientName(),
    diagnostics: tracer,
  });
  log.record('kiosk', 'server-printers', { count: printers.length });
  return printers.map((printer) => ({
    id: printer.id,
    name: printer.name,
    model: modelFromProductName(printer.model),
    statusMode: printer.statusMode,
    eligible: printer.statusMode !== 'none',
  }));
}

/**
 * A failure as the words a volunteer gets, for a screen that caught one itself.
 * The same sentences `PrinterState.trouble` carries.
 */
export function describeFailure(error: unknown): { message: PrinterNote; advice: PrinterNote | null } {
  return describe(error);
}

/**
 * Set this kiosk up on one of the print server's printers.
 *
 * The counterpart of {@link pairPrinter} for the second way in: no browser
 * chooser, the pick comes off {@link listServerPrinters}. The model is the
 * server's record of it when that names one, else what the screen was
 * showing; the roll is `next`'s until `checkPrinter` reads it off the printer
 * — over SNMP, through the server — which is what the call ends with, as the
 * USB pairing does. A printer with no status path is refused here as well as
 * greyed on the screen, because the screen is not the only caller a module
 * can have.
 */
export async function pairServerPrinter(
  choice: ServerPrinterChoice,
  next: PrinterConfig,
): Promise<PrinterDetection | null> {
  if (!choice.eligible) {
    log.record('kiosk', 'pair-refused', { printerId: choice.id, statusMode: choice.statusMode });
    const { message, advice } = describe(
      Object.assign(new Error('The printer has no status path.'), { code: 'no-status-path' }),
    );
    setState({ kind: 'trouble', message, advice }, 'pair-refused');
    return null;
  }
  const chosen: PrinterConfig = {
    model: choice.model ?? next.model,
    label: next.label,
    guessed: true,
    connection: { kind: 'server', printerId: choice.id, printerName: choice.name },
  };
  log.record('kiosk', 'pair', { connection: 'server', printerId: choice.id });
  writePrinterConfig(chosen);
  config = chosen;
  cancelTimers();
  try {
    if (printer) await printer.close().catch(() => {});
    printer = null;
    await adopt(serverCore(chosen, chosen.connection as Extract<PrinterConnection, { kind: 'server' }>), chosen, 'pair');
  } catch (error) {
    log.record('kiosk', 'pair-failed', { connection: 'server', ...errorInfo(error) });
    const { message, advice } = describe(error);
    setState({ kind: 'trouble', message, advice }, 'pair-failed');
    return null;
  }
  return checkPrinter();
}

/**
 * Tally's print server changed — a new address, a rotated token, or none now.
 *
 * Called by the shell when the pulse says so. A kiosk on the print server
 * reconnects with what it now holds, which is how a rotated token clears
 * "the print server refused this kiosk's key" without a visit; a kiosk on USB
 * has nothing to do.
 */
export async function printServerChanged(): Promise<void> {
  if (connectionOf(config).kind !== 'server') return;
  log.record('kiosk', 'print-server-changed', { has: readPrintServer() !== null });
  await closePrinter('print-server-changed');
  await reopen('print-server-changed');
}

/* -------------------------------------------------------------------------- */
/* Printing                                                                    */
/* -------------------------------------------------------------------------- */

/**
 * Where a job goes instead of the wire, when the end-to-end suite is watching.
 *
 * There is no way to give Playwright a USB printer, so the transport is the one
 * part of this that cannot be exercised in CI. Everything upstream of it can be,
 * and is worth far more than a stub of the whole feature: a recorded job proves
 * the real worker started, `OffscreenCanvas` measured and drew real text in a
 * real browser, and `createJob` produced a plausible number of bytes — none of
 * which the unit tests can show, because jsdom has no canvas and Node has no
 * worker.
 *
 * Opt-in from the test side: the array only exists if a spec created it. A test
 * seam that ships is not a test seam, it is a way in — and this one is inside
 * `__E2E_HOOKS__` besides, so it is eliminated from anything a church deploys.
 */
function recorder(): { bytes: number; pageCount: number }[] | null {
  if (!__E2E_HOOKS__) return null;
  const held = (window as unknown as Record<string, unknown>).__tallyKioskLabels;
  return Array.isArray(held) ? (held as { bytes: number; pageCount: number }[]) : null;
}

const queue = createLabelQueue({
  raster: async (job, lane = 'live') => {
    if (!config) throw Object.assign(new Error('No printer is configured.'), { code: 'no-config' });
    // Immediately before the read, and nothing in between: `printOwed`
    // rasterises each of the batch in turn, and a lookup started here is in
    // `allergyFor`'s hands before the next one can evict it. See
    // `LabelJob.prepare`.
    job.prepare?.();
    // Started alongside the note rather than after it. For the first label of
    // the evening the worker has a script to load, and for a flagged child the
    // note is a request: one after the other, the sticker waits for both.
    rasterWorker();
    const allergy = await allergyFor(job.studentId);
    return rasterInWorker(
      config,
      allergy === undefined ? job : { ...job, values: { ...job.values, allergy } },
      lane,
    );
  },
  send: async (result) => {
    const recording = recorder();
    if (recording) {
      recording.push({ bytes: result.job.length, pageCount: result.pageCount });
      return;
    }
    // The server said a moment ago that the printer is out of reach; the rest
    // of the batch is told the same without another wait. See `UNREACHABLE_HOLD_MS`.
    if (unreachable && Date.now() < unreachable.untilMs) {
      log.record('kiosk', 'label-refused', { cause: 'unreachable' });
      throw unreachable.error;
    }
    unreachable = null;
    // A label arriving while the printer is down should reopen it rather than
    // fail: the device may have been replugged without a connect event landing.
    if (!printer?.opened) await reopen('label');
    if (!printer?.opened) {
      throw Object.assign(new Error('No printer is connected.'), { code: 'no-printer' });
    }
    const viaServer = connectionOf(config).kind === 'server' && printer.device === undefined;
    try {
      await printer.sendRaw(result.job, {
        pageCount: result.pageCount,
        ...(viaServer ? { statusTimeoutMs: SERVER_STATUS_TIMEOUT_MS } : {}),
      });
    } catch (error) {
      if (viaServer && printerOutOfReach(error)) {
        unreachable = { untilMs: Date.now() + UNREACHABLE_HOLD_MS, error };
      }
      throw error;
    }
    if (state.kind === 'trouble' && config) setState({ kind: 'ready', config }, 'label-printed');
  },
  onPrinted: (job) => {
    // Whoever asked for it — the check-in, a staff reprint, the parent's own
    // hold, the batch — a sticker that came out is a debt that is paid.
    owed.delete(job.studentId);
  },
  onFailure: (error, job) => {
    // The error and never the job: the job is a child's name and the words on
    // their sticker, and the record lives on a lobby tablet for weeks.
    log.record('kiosk', 'label-failed', errorInfo(error));
    // A label that died with the transport is the recovery's to explain: it is
    // deciding whether the printer left or merely dropped a transfer, and
    // painting "unplugged" here would answer before it has looked. It is also
    // why nothing is owed on this branch: the state stays `ready`, so the
    // parent standing at the kiosk still has their own hold. See `owed`.
    if ((error as { code?: unknown } | null)?.code === 'disconnected' && recovery) return;
    const { message, advice } = describe(error);
    setState({ kind: 'trouble', message, advice }, 'label-failed');
    owe(job);
  },
  onDropped: (reason, job) => {
    if (reason === 'stale') {
      log.record('kiosk', 'label-stale');
      setState(
        {
          kind: 'trouble',
          message: { key: 'troubleStale' },
          advice: { key: 'adviceCheckPrinter' },
        },
        'label-stale',
      );
    }
    // Either way it is a child with no sticker and nobody told: a spool that
    // overran is not something the family at the glass can see happen.
    owe(job);
  },
});

function jobFor(
  grades: GradeStrings,
  locale: string,
  student: KioskStudent,
  binding: KioskBinding,
  template: LabelTemplate,
  /**
   * When this label's moment was — absent for the ordinary one, which is now.
   *
   * Carried on the job rather than resolved at the wire, because a tag the
   * printer owed is re-rastered twenty minutes late and `{{time}}` has to say
   * when the child arrived. See `tokenValuesFor`.
   */
  atMs?: number,
  /** Whether a failure here leaves a child owed a tag — see `owe`. */
  owable = true,
): LabelJob {
  return {
    studentId: student.id,
    atMs: atMs ?? Date.now(),
    owable,
    // What the printer screen's log will call them. The roster's own display
    // name, not the sticker's — a template may print a first name and an
    // initial, and a volunteer looking for the label that did not come out is
    // looking for the child they can see.
    name: `${student.firstName} ${student.lastName}`.trim(),
    template,
    values: tokenValuesFor(grades, locale, student, binding, atMs),
  };
}

/**
 * Start building this child's label now, because the confirm screen just opened.
 *
 * The reason a label is moving by the time the tick paints. Callers gate this
 * on the intent being a check-in: a check-out prints nothing, so warming one is
 * work thrown away.
 */
export function warmLabel(
  grades: GradeStrings,
  locale: string,
  student: KioskStudent,
  binding: KioskBinding,
): void {
  const template = binding.labelTemplate;
  if (!template) return;
  // Before the queue, not after: `warm` starts rasterising synchronously, and
  // the rasteriser is what waits for this.
  startAllergyLookup(student, template);
  queue.warm(jobFor(grades, locale, student, binding, template));
}

/**
 * Print this child's label. Returns immediately and never throws.
 *
 * Both of which are load-bearing: this is called from `onConfirm` after the
 * success screen has already been set, and nothing about a sticker may reach
 * back into a screen that has told a parent their child is checked in.
 */
export function printLabel(
  grades: GradeStrings,
  locale: string,
  student: KioskStudent,
  binding: KioskBinding,
): void {
  const template = binding.labelTemplate;
  if (!template) return;
  // A no-op when `warmLabel` already started it, and the reason this is not
  // simply left to the warm: the printer screen reaches `printLabel` too.
  startAllergyLookup(student, template);
  queue.print(jobFor(grades, locale, student, binding, template));
}

/**
 * The id a registration's sticker is queued under before its child has one.
 *
 * The run's own id and the child's place in it, which is unique for as long as
 * it needs to be and is reproducible from either side — `adoptStudentId` is
 * handed the same pair when the callable finally answers.
 */
export function pendingLabelId(registrationId: string, index: number): string {
  return `${registrationId}:${index}`;
}

/**
 * The child whose sticker went to the printer before the server named them.
 *
 * Everything downstream of a printed label looks the child up on the roster by
 * this id: the printer screen's log reprints a row that way, and the reprint
 * confirm reads "last printed at" from it. A label left under the temporary key
 * is a dead row for the one family whose sticker is newest — and the likeliest
 * to be asked about, because it is the one that has just come out.
 */
export function adoptStudentId(from: string, to: string): void {
  queue.rekey(from, to);
  adoptAllergyNote(from, to);
  // And the debt, if that sticker is one: a registration whose labels failed
  // is owed under the run's own key until the callable says who the children
  // are, and a row keyed to a child the roster cannot answer for is dropped
  // from the offer (see `offeredOwed`) — so without this the one family whose
  // tags matter most, the one the room has never met, is the one left out.
  const at = owed.get(from);
  if (at !== undefined) {
    owed.delete(from);
    owed.set(to, at);
  }
}

/** The confirm screen closed without confirming; its label is not wanted. */
export function forgetLabel(studentId: string): void {
  queue.forget(studentId);
  // Backed out, so nothing is going to print this child's note. Dropping it here
  // rather than waiting for the cache to evict it keeps the window it is held
  // for as close to the sticker as it can be.
  forgetAllergy(studentId);
}

/**
 * Print this child's name tag again.
 *
 * Same path as `printLabel`, and deliberately not the old `reprintLast`, which
 * re-sent the bytes of whatever came out most recently. Two things follow from
 * re-rastering instead. It can be aimed: a volunteer names the child rather than
 * hoping nobody has checked in behind them. And it prints what the label *should
 * say now* — a child whose allergy note was still in flight when the first
 * sticker was drawn gets the note on the second, which is one of the four
 * reasons anybody asks for one.
 *
 * Reachable only from behind the staff gate, and from the ten-minute window on
 * the already-checked-in screen. See `reprintOffer.ts` for what bounds the
 * second one, and `docs/kiosk-reprint.md` for why a wider parent-facing reprint
 * is a roll of labels on the floor.
 */
export function reprintLabel(
  grades: GradeStrings,
  locale: string,
  student: KioskStudent,
  binding: KioskBinding,
): void {
  const template = binding.labelTemplate;
  if (!template) return;
  startAllergyLookup(student, template);
  /*
   * `owable: false`, which is the one thing that differs from a check-in's
   * label. A reprint that fails is failing in front of the person who asked
   * for it, on a screen that says so; writing it into the owed set would put
   * a child this kiosk may never have checked in — staff may reprint for
   * anybody — into a list whose whole claim is "this kiosk took these
   * arrivals and no sticker came out". See `owed`.
   */
  queue.print(jobFor(grades, locale, student, binding, template, undefined, false));
}

/**
 * Print the name tags this printer owes, in the order given.
 *
 * The one place a batch happens, and everything careful about it is either in
 * `queue.printOwed` (a family at the glass never waits behind it; nothing in it
 * is dropped) or in `owed.ts` (who is on the list at all). What is here is the
 * one fact neither of those can supply: each tag is rasterised with the moment
 * its child arrived, so a sticker that comes out at 9:40 for a 9:12 check-in
 * says 9:12 — which on a nursery tag is what the room reads for how long a
 * child has been in it.
 *
 * Settling is the caller's, not this function's: the confirm spends the whole
 * question in one press, printing the ticked rows and skipping the rest, so it
 * calls {@link settleOwed} for all of them and these come back only if they
 * fail again.
 */
export function printOwedLabels(
  grades: GradeStrings,
  locale: string,
  binding: KioskBinding,
  tags: readonly { student: KioskStudent; atMs: number }[],
): void {
  const template = binding.labelTemplate;
  if (!template) return;
  const jobs = tags.map(({ student, atMs }) => ({
    ...jobFor(grades, locale, student, binding, template, atMs),
    // Not started here, where the live lane starts its own: the lookup cache
    // holds eight, and nine of these at once evicted the first child's note
    // before the first sticker was drawn. See `LabelJob.prepare`.
    prepare: () => startAllergyLookup(student, template),
  }));
  log.record('kiosk', 'owed-print', { count: jobs.length });
  queue.printOwed(jobs);
}

/** The name tags this kiosk still owes — see `owed`. */
export function owedLabels(): readonly OwedTag[] {
  return [...owed].map(([studentId, atMs]) => ({ studentId, atMs }));
}

/**
 * These have been answered for: printed, skipped, or no longer offered.
 *
 * One press on the confirm settles every row it listed — the ticked ones go to
 * the printer and the rest are let go — so the count on the glass, the mark in
 * the corner and the row on the staff menu all clear together rather than
 * leaving a volunteer asked the same question by three surfaces. A tag that
 * then fails again is written down again, which is the honest answer: it is
 * still owed.
 */
export function settleOwed(studentIds: readonly string[]): void {
  for (const studentId of studentIds) owed.delete(studentId);
  log.record('kiosk', 'owed-settled', { count: studentIds.length });
}

/**
 * What this child's sticker would say, line by line, for the reprint confirm.
 *
 * The same fill the rasteriser does, minus the drawing: a volunteer standing at
 * a printer that produced something blank is checking a suspicion, and the
 * cheapest way to answer it is to show them the words before the tape moves.
 * Lines that come to nothing are dropped exactly as the renderer drops them, so
 * the preview cannot promise a line the label will not have.
 */
export function labelPreview(
  grades: GradeStrings,
  locale: string,
  student: KioskStudent,
  binding: KioskBinding,
): string[] {
  const template = binding.labelTemplate;
  if (!template) return [];
  const values = tokenValuesFor(grades, locale, student, binding);
  return template.lines
    // The renderer's rule, both halves: a line that only prints when a token
    // filled it is dropped for a child it did not, and so is one that came
    // to nothing. Promising "Grade" on the confirm for a sticker that will
    // not say it is the suspicion this screen exists to settle.
    .filter((line) => !line.requiresValue || anyTokenFilled(line.text, values))
    .map((line) => fillLabelTokens(line.text, values))
    .filter((text) => text.length > 0);
}

/**
 * Unbinding: a kiosk that has left a gathering keeps nothing about who was at it.
 *
 * The allergy notes were already dropped here. The evening's label log goes with
 * them, and for the same reason — it is a list of children's names, held in
 * memory on a device that sits in a lobby for weeks.
 */
export function forgetGathering(): void {
  forgetAllergies();
  queue.forgetPrinted();
  // The same argument as the allergy notes and the label log: a kiosk that has
  // left a gathering holds nothing about the children who were at it, and an
  // owed tag is a child's name waiting to be printed.
  owed.clear();
}

/** The evening's attempts, newest first, for the printer screen. */
export function printedTonight(): readonly PrintedLabel[] {
  return queue.printedTonight();
}

/**
 * A label with the loaded media's own dimensions on it, for setup.
 *
 * Uses the real path — worker, raster, transport — so a successful test print
 * proves the whole chain rather than just that the device answers.
 */
export function testPrint(locale: string): void {
  const active = config;
  if (!active) return;
  queue.print({
    studentId: `__test__${nextRequestId}`,
    template: {
      lines: [
        { text: 'Tally', size: 'lg', bold: true, align: 'center', requiresValue: false },
        { text: '{{eventTitle}}', size: 'sm', bold: false, align: 'center', requiresValue: false },
        { text: '{{time}}', size: 'sm', bold: false, align: 'center', requiresValue: false },
      ],
      copies: 1,
    },
    values: {
      eventTitle: `${active.model} · ${active.label}`,
      time: new Date().toLocaleTimeString(locale, { hour: 'numeric', minute: '2-digit' }),
    },
  });
}

/** Waiting labels, for the printer screen. */
export function queueDepth(): number {
  return queue.depth();
}

/**
 * Stop listening to the bus and the page, and drop whatever was pending.
 *
 * The listeners are meant to live for the page — a kiosk that stopped
 * watching for its printer coming back is the fault this module exists to
 * fix — so nothing in the kiosk calls this. Tests do: they load this module
 * afresh for every case, on one shared document, and an instance that kept
 * listening would answer events meant for the next.
 */
export function unwatch(): void {
  watching?.();
  watching = null;
  lifecycle?.();
  lifecycle = null;
  cancelTimers();
}

/** What has happened to the printer lately, oldest first, for the printer screen. */
export function printerLog(): readonly PrinterLogEntry[] {
  return log.entries();
}

/** The same as text, one line per event, for a bug report. */
export function printerLogText(): string {
  return log.text();
}
