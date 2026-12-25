/**
 * Everything the kiosk does with a label printer, and the three rules it keeps.
 *
 * **It never blocks a tick.** `printLabel` returns immediately and cannot
 * throw. `onConfirm` paints the green tick before the check-in write lands, and
 * a sticker is even less of a reason to make a parent wait.
 *
 * **It never tells a parent.** Every printer problem goes into `PrinterState`,
 * which only staff surfaces read. A red line beside a green tick reads as "your
 * check-in failed", and a parent cannot fix a printer anyway.
 *
 * **It keeps the device open.** A paired printer is reopened silently at boot —
 * `getPairedDevices` needs no gesture — and held for the evening. `queryStatus`
 * is never on the way to a label: it costs a round trip and takes the printer's
 * busy lock.
 *
 * The library, the raster worker and the queue are mocked at their boundaries.
 * The queue's own ordering and staleness rules are `queue.test.ts`; what is
 * asserted here is the four callbacks this module hands it, and the sentences
 * it turns a library error code into — because "PrinterStatusError" is not
 * something to put in front of a volunteer.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type * as Printing from '@/kiosk/printing';
import type { KioskBinding } from '@/kiosk/binding';
import type { KioskStudent } from '@/kiosk/search';
import type { LabelJob, QueueOptions, RasterResult } from '@/kiosk/printing/queue';
import { KIOSK_KEYS } from '@/kiosk/storage';
import { DEFAULT_PRINTER_LABEL, DEFAULT_PRINTER_MODEL } from '@/kiosk/printing/device';
import { testGrades } from '@/test/translator';

const grades = testGrades();

/* -------------------------------------------------------------------------- */
/* The library                                                                 */
/* -------------------------------------------------------------------------- */

/** Every printer the module has constructed, newest last. */
const cores = vi.hoisted(() => ({ made: [] as ReturnType<typeof Object.assign>[] }));

const usb = vi.hoisted(() => ({
  supported: true,
  /** Devices the origin has already been granted. */
  paired: [] as unknown[],
  /** What `requestPrinterDevice` does when the chooser opens. */
  request: null as null | (() => unknown),
  watchers: null as null | {
    connect: (device?: unknown) => void;
    disconnect: (device?: unknown) => void;
  },
  stopWatching: 0,
}));

/**
 * What the library's own tables say, for the tests about detection.
 *
 * The real ones are exercised in `detect.test.ts`, which needs no transport;
 * here they only have to be answerable, so a test can put two rolls in front of
 * the chooser and see which one the module takes.
 */
const tables = vi.hoisted(() => ({
  /** Every model identifier, for reading a name off the USB bus. */
  models: [] as string[],
  /** What `labelsForModel` offers: the rolls that fit the head. */
  fits: [] as { identifier: string; name: string }[],
  /** What the status packet is taken to match, before the fit filter. */
  matched: [] as { identifier: string; name: string }[],
}));

/**
 * The print server, as the module sees it through the library's bridge client.
 *
 * `made` is every transport constructed, with the options it was given — the
 * address, the token, the printer id, the lease — which is the whole of what
 * the module decides about a connection. `openError` is what opening a core on
 * one does, so a test can make the server unreachable or the key refused.
 */
const bridge = vi.hoisted(() => ({
  made: [] as { options: Record<string, unknown> }[],
  openError: null as unknown,
  /** What `listBridgePrinters` answers, or throws. */
  printers: [] as Record<string, unknown>[],
  listError: null as unknown,
  listCalls: [] as Record<string, unknown>[],
}));

/** A serial the printer might really carry, distinctive enough to grep the record for. */
const SERIAL = '000M6Z401370';

/** One printer, with the parts this module actually drives. */
function makeDevice(overrides: Record<string, unknown> = {}) {
  const handlers = new Map<string, () => void>();
  return {
    model: '',
    opened: false,
    /* What the core exposes of the USB device: the name the printer puts on
       the bus, and the identity the record and the disconnect handler compare. */
    device: {
      vendorId: 1273,
      productId: 8347,
      serialNumber: SERIAL as string | null,
      productName: null as string | null,
    },
    on: vi.fn((event: string, handler: () => void) => handlers.set(event, handler)),
    open: vi.fn(async function (this: { opened: boolean }) {
      this.opened = true;
    }),
    close: vi.fn(async function (this: { opened: boolean }) {
      this.opened = false;
    }),
    sendRaw: vi.fn(async () => {}),
    queryStatus: vi.fn(async () => ({ media: '62x29' })),
    /** Fires whatever the module registered with `on`; a dead transport is not open. */
    emit(this: { opened: boolean }, event: string) {
      if (event === 'disconnect') this.opened = false;
      handlers.get(event)?.();
    },
    ...overrides,
  };
}

/** What the module hands the library to narrate through. */
type Tracer = { event: (category: string, name: string, data?: Record<string, unknown>) => void };

vi.mock('@vrwarp/brother-ql-webusb/printer-core', () => {
  /** The bridge client, reduced to what it is handed and what it reports. */
  class BridgeTransport {
    printer: Record<string, unknown> | null;
    constructor(readonly options: Record<string, unknown>) {
      bridge.made.push(this);
      this.printer =
        bridge.printers.find((listed) => listed.id === options.printerId) ?? {
          id: options.printerId,
          name: 'Server printer',
          statusMode: 'snmp',
        };
    }
  }
  return {
    BridgeTransport,
    listBridgePrinters: vi.fn(async (options: Record<string, unknown>) => {
      bridge.listCalls.push(options);
      if (bridge.listError) throw bridge.listError;
      return bridge.printers;
    }),
    getPairedPrinterDevices: vi.fn(async () =>
      usb.paired.map((core) => (core as { device: unknown }).device),
    ),
    BrotherQLPrinterCore: class {
      static getPairedDevices = vi.fn(async () => usb.paired);
      constructor(
        readonly device: unknown,
        readonly options: { model: string; diagnostics?: Tracer },
      ) {
        // A core on a transport has no USB device — the library's `device`
        // getter is undefined there — and opening it is the bridge's to refuse.
        const viaBridge = device instanceof BridgeTransport;
        Object.assign(this, makeDevice(), {
          model: options.model,
          device: viaBridge ? undefined : device,
          transport: viaBridge ? device : undefined,
          ...(viaBridge
            ? {
                open: vi.fn(async function (this: { opened: boolean }) {
                  if (bridge.openError) throw bridge.openError;
                  this.opened = true;
                }),
              }
            : {}),
        });
        cores.made.push(this);
      }
    },
    isWebUsbSupported: () => usb.supported,
    requestPrinterDevice: async () => {
      if (!usb.request) throw Object.assign(new Error('cancelled'), { code: 'selection-cancelled' });
      return usb.request();
    },
    watchConnectionEvents: (handlers: {
      connect: (device?: unknown) => void;
      disconnect: (device?: unknown) => void;
    }) => {
      usb.watchers = handlers;
      return () => {
        usb.stopWatching += 1;
      };
    },
    suggestLabels: () => tables.matched,
  };
});
vi.mock('@vrwarp/brother-ql-webusb/labels', () => ({
  labelName: (label: { identifier: string; name?: string }) => label.name ?? label.identifier,
  labelsForModel: () => tables.fits,
}));
vi.mock('@vrwarp/brother-ql-webusb/models', () => ({
  modelIdentifiers: () => tables.models,
  // The QL-500 is the one model in the table without PackBits.
  resolveModel: (model: string) => ({ compression: model !== 'QL-500' }),
}));

/* -------------------------------------------------------------------------- */
/* The worker, the queue, the allergy lookup                                   */
/* -------------------------------------------------------------------------- */

const worker = vi.hoisted(() => ({
  posted: [] as unknown[],
  reply: null as null | ((request: { id: number }) => unknown),
  onmessage: null as null | ((event: { data: unknown }) => void),
  started: 0,
}));

vi.mock('@/kiosk/printing/raster.worker?worker', () => ({
  default: class {
    set onmessage(handler: (event: { data: unknown }) => void) {
      worker.onmessage = handler;
    }
    constructor() {
      worker.started += 1;
    }
    postMessage(request: { id: number }) {
      worker.posted.push(request);
      const reply = worker.reply?.(request);
      if (reply) queueMicrotask(() => worker.onmessage?.({ data: reply }));
    }
  },
}));

const queue = vi.hoisted(() => ({
  options: null as unknown as QueueOptions,
  warm: vi.fn(),
  print: vi.fn(),
  forget: vi.fn(),
  printedTonight: vi.fn(() => [] as unknown[]),
  printOwed: vi.fn(),
  rekey: vi.fn(),
  forgetPrinted: vi.fn(),
  depth: vi.fn(() => 0),
  idle: vi.fn(async () => {}),
}));

const allergy = vi.hoisted(() => ({
  note: undefined as string | undefined,
  started: [] as string[],
  forgotten: [] as string[],
  forgotAll: 0,
}));

/**
 * The two stubs as factories, so one describe can lift them and put them back.
 *
 * `vi.mock` is file-wide. The batch cases under "the name tags this kiosk
 * still owes" need the real queue and the real allergy module together,
 * because what they check is a bound between the two that neither stub has —
 * so they `doUnmock` these for the test and `doMock` them back after.
 */
const stubs = vi.hoisted(() => ({
  queue: () => ({
    createLabelQueue: (options: QueueOptions) => {
      queue.options = options;
      return queue;
    },
  }),
  allergy: () => ({
    ALLERGY_UNREAD: 'Allergy',
    setAllergySource: vi.fn(),
    allergyFor: async (studentId: string) => {
      void studentId;
      return allergy.note;
    },
    startAllergyLookup: (student: { id: string }) => allergy.started.push(student.id),
    forgetAllergy: (studentId: string) => allergy.forgotten.push(studentId),
    adoptAllergyNote: vi.fn(),
    forgetAllergies: () => {
      allergy.forgotAll += 1;
    },
  }),
}));

vi.mock('@/kiosk/printing/queue', () => stubs.queue());
vi.mock('@/kiosk/printing/allergy', () => stubs.allergy());

/* -------------------------------------------------------------------------- */

const TEMPLATE = {
  lines: [
    { text: '{{firstName}}', size: 'lg', bold: true, align: 'center', requiresValue: false },
    { text: '{{allergy}}', size: 'sm', bold: false, align: 'center', requiresValue: true },
  ],
  copies: 1,
} as unknown as NonNullable<KioskBinding['labelTemplate']>;

const ADA: KioskStudent = {
  id: 'pco_1',
  firstName: 'Ada',
  lastName: 'Nkemelu',
  grade: 8,
  searchName: 'ada nkemelu',
  hasAllergies: false,
};

function binding(template = TEMPLATE): KioskBinding {
  return {
    eventId: 'friday-2026-02-13',
    eventTitle: 'Friday Fellowship',
    startAt: new Date(2026, 1, 13, 19, 0).toISOString(),
    labelTemplate: template,
  } as unknown as KioskBinding;
}

let loaded: typeof Printing | null = null;

/**
 * A fresh module instance, since all of this is module-level state.
 *
 * The one before it is told to stop listening first: its bus watchers and
 * page listeners live on the same document as the next instance's, and an
 * instance left listening answers events meant for its successor.
 */
async function load() {
  loaded?.unwatch();
  vi.resetModules();
  loaded = await import('@/kiosk/printing');
  return loaded;
}

/**
 * The paired-device lookup the *currently loaded* module is holding.
 *
 * `vi.resetModules()` re-runs the mock factory, so the stub a test wants to
 * drive is the one belonging to the instance `load()` just handed back.
 */
async function pairedDevices() {
  const core = await import('@vrwarp/brother-ql-webusb/printer-core');
  return core.BrotherQLPrinterCore.getPairedDevices as unknown as {
    mockRejectedValueOnce: (cause: unknown) => void;
    mockRejectedValue: (cause: unknown) => void;
  };
}

async function pairedDevicesCalls(): Promise<unknown[][]> {
  const core = await import('@vrwarp/brother-ql-webusb/printer-core');
  return (core.BrotherQLPrinterCore.getPairedDevices as unknown as { mock: { calls: unknown[][] } })
    .mock.calls;
}

/** The browser's device list, as the recovery and a wake ask for it. */
async function listedDevices() {
  const core = await import('@vrwarp/brother-ql-webusb/printer-core');
  return core.getPairedPrinterDevices as unknown as ReturnType<typeof vi.fn>;
}

/** The record without its clock: what happened, in order. */
function said(printing: typeof Printing): string[] {
  return printing.printerLog().map(printing.describeEntry);
}

const LABEL = { job: new Uint8Array(4), pageCount: 1 };
const JOB = { studentId: 'pco_1', name: 'Ada', template: TEMPLATE, values: {} };

/** Lets the promise chains inside the module settle without moving the clock. */
async function settle(): Promise<void> {
  for (let i = 0; i < 8; i += 1) await Promise.resolve();
}

/**
 * Moves the clock and lets everything it set off finish.
 *
 * A timer armed for "now" from inside another timer's promise chain is put a
 * millisecond into the future by the fake clock — its guard against a timer
 * that re-arms itself forever — so the clock is nudged that far once more.
 */
async function tick(ms: number): Promise<void> {
  await vi.advanceTimersByTimeAsync(ms);
  await settle();
  await vi.advanceTimersByTimeAsync(1);
  await settle();
}

/** jsdom has no way to set `visibilityState`, so it is redefined per test. */
function visibility(state: DocumentVisibilityState) {
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => state });
}

function configured(model = 'QL-810W', label = '62x29') {
  window.localStorage.setItem(KIOSK_KEYS.printer, JSON.stringify({ model, label }));
}

beforeEach(() => {
  // The module keeps timers — a grace period, a backoff, a boot search — and a
  // superseded instance's timer must not fire into the next test's devices.
  vi.useFakeTimers();
  visibility('visible');
  window.localStorage.clear();
  usb.supported = true;
  usb.paired = [];
  usb.request = null;
  usb.watchers = null;
  usb.stopWatching = 0;
  cores.made = [];
  bridge.made = [];
  bridge.openError = null;
  bridge.printers = [];
  bridge.listError = null;
  bridge.listCalls = [];
  tables.models = [];
  tables.fits = [];
  tables.matched = [];
  worker.posted = [];
  worker.reply = null;
  worker.started = 0;
  allergy.note = undefined;
  allergy.started = [];
  allergy.forgotten = [];
  allergy.forgotAll = 0;
  queue.warm.mockClear();
  queue.print.mockClear();
  queue.forget.mockClear();
  queue.forgetPrinted.mockClear();
  queue.printedTonight.mockReturnValue([]);
  queue.depth.mockReturnValue(0);
  vi.stubGlobal('__E2E_HOOKS__', false);
});

afterEach(() => {
  loaded?.unwatch();
  loaded = null;
  vi.clearAllTimers();
  vi.useRealTimers();
});

describe('opening the printer at boot', () => {
  it('does nothing at all on a kiosk nobody set up', async () => {
    const printing = await load();

    await expect(printing.ready()).resolves.toEqual({ kind: 'idle' });
    expect(usb.watchers).toBeNull();
  });

  it('says so where the browser cannot talk to USB', async () => {
    // No advice: nobody in a lobby is going to change browser, and the person
    // who can is reading the setup docs rather than this screen.
    configured();
    usb.supported = false;
    const printing = await load();

    await expect(printing.ready()).resolves.toEqual({
      kind: 'unsupported',
      message: { key: 'troubleUnsupported' },
    });
  });

  it('reports an unpaired kiosk without asking for a gesture', async () => {
    configured();
    const printing = await load();

    await expect(printing.ready()).resolves.toEqual({ kind: 'unpaired', searching: true });
  });

  it('reopens the printer this kiosk was set up with', async () => {
    const device = makeDevice();
    usb.paired = [device];
    configured('QL-800', '62');
    const printing = await load();

    const state = await printing.ready();

    expect(state).toEqual({ kind: 'ready', config: { model: 'QL-800', label: '62' } });
    expect(device.open).toHaveBeenCalled();
    expect(device.model).toBe('QL-800');
  });

  it('records a press as a press, so the owed hand-off can tell it from a boot', async () => {
    const device = makeDevice();
    usb.paired = [device];
    configured('QL-800', '62');
    const printing = await load();

    await expect(printing.ready(printing.LOOK_AGAIN)).resolves.toMatchObject({
      kind: 'ready',
      cause: 'press',
    });
    expect(printing.ready()).resolves.not.toHaveProperty('cause');
  });

  it('watches for the printer coming back, once', async () => {
    // The library reports connect and disconnect but never retries, and its
    // README lists replugging mid-job as unverified.
    configured();
    usb.paired = [makeDevice()];
    const printing = await load();

    await printing.ready();
    const first = usb.watchers;
    await printing.ready();

    expect(usb.watchers).toBe(first);
  });

  it('reopens on a connect event', async () => {
    configured();
    const printing = await load();
    await printing.ready();
    expect(printing.currentState()).toMatchObject({ kind: 'unpaired' });

    usb.paired = [makeDevice()];
    usb.watchers?.connect();
    await vi.waitFor(() => expect(printing.currentState().kind).toBe('ready'));
  });

  it('does not claim the interface twice when two connect events land', async () => {
    const device = makeDevice();
    configured();
    const printing = await load();
    await printing.ready();

    usb.paired = [device];
    usb.watchers?.connect();
    usb.watchers?.connect();
    await vi.waitFor(() => expect(printing.currentState().kind).toBe('ready'));

    expect(device.open).toHaveBeenCalledTimes(1);
  });

  it('lets go of the printer when the browser says it is gone', async () => {
    /*
     * The other half of the connect watcher. A handle to a device that is not
     * there answers nothing and takes the busy lock doing it, so the setup
     * screen has to stop asking until a connect event brings one back.
     */
    const device = makeDevice();
    usb.paired = [device];
    configured();
    const printing = await load();
    await printing.ready();
    await expect(printing.checkPrinter()).resolves.not.toBeNull();

    usb.watchers?.disconnect();

    await expect(printing.checkPrinter()).resolves.toBeNull();
  });

  it('gives a dead transport a moment before saying anything', async () => {
    // The library's `disconnect` is "a transfer was rejected", which a printer
    // still on the bus does now and then. What follows is `recovering without
    // a human` below; what is pinned here is that nothing is said yet.
    const device = makeDevice();
    usb.paired = [device];
    configured();
    const printing = await load();
    await printing.ready();

    device.emit('disconnect');

    expect(printing.currentState().kind).toBe('ready');
  });

  it('asks for the printer this kiosk was set up with, not for any printer', async () => {
    // The chooser is per-model: a lobby with a label printer and a receipt
    // printer both paired would otherwise reopen whichever the browser
    // happened to list first, and print a sticker to neither.
    usb.paired = [makeDevice()];
    configured('QL-800', '62');
    const printing = await load();

    await printing.ready();

    expect(await pairedDevicesCalls()).toContainEqual([expect.objectContaining({ model: 'QL-800' })]);
  });

  it('lets go of a transport that has already died before opening another', async () => {
    /*
     * A replug hands back a different device, and the old one is still holding
     * a USB interface this origin can only claim once. Reopening in place is
     * what leaves the kiosk unable to open the printer that is plugged in.
     */
    const first = makeDevice();
    usb.paired = [first];
    configured();
    const printing = await load();
    await printing.ready();

    // The reader loop notices the device go, which drops `opened` without
    // closing the transport.
    first.opened = false;
    const second = makeDevice();
    usb.paired = [second];
    usb.watchers?.connect();

    await vi.waitFor(() => expect(second.open).toHaveBeenCalled());
    expect(first.close).toHaveBeenCalled();
    expect(printing.currentState()).toMatchObject({ kind: 'ready' });
  });

  it('says what went wrong when the reopen itself fails', async () => {
    configured();
    const printing = await load();
    await printing.ready();

    (await pairedDevices()).mockRejectedValueOnce(
      Object.assign(new Error('nope'), { code: 'printer-error', errors: [{ message: 'Lid open' }] }),
    );
    usb.watchers?.connect();

    await vi.waitFor(() =>
      expect(printing.currentState()).toEqual({
        kind: 'trouble',
        message: { text: 'Lid open' },
        advice: { key: 'adviceLidRollCutter' },
      }),
    );
  });

  it('has words of its own for a printer that complained without saying what', async () => {
    configured();
    const printing = await load();
    await printing.ready();

    (await pairedDevices()).mockRejectedValueOnce({ code: 'printer-error' });
    usb.watchers?.connect();

    await vi.waitFor(() =>
      expect(printing.currentState()).toMatchObject({
        kind: 'trouble',
        message: { key: 'troubleReported' },
      }),
    );
  });

  it('survives a failure with nothing on it at all', async () => {
    // `null` is what a transport layer throws often enough, and reading a code
    // off it must not take the lobby screen down with a TypeError.
    configured();
    const printing = await load();
    await printing.ready();

    (await pairedDevices()).mockRejectedValueOnce(null);
    usb.watchers?.connect();

    await vi.waitFor(() => expect(printing.currentState().kind).toBe('trouble'));
    expect(printing.currentState()).toMatchObject({ advice: null });
  });

  it('holds an already-open device rather than reopening it', async () => {
    const device = makeDevice();
    usb.paired = [device];
    configured();
    const printing = await load();
    await printing.ready();

    await printing.ready();

    expect(device.open).toHaveBeenCalledTimes(1);
  });
});

describe('pairing', () => {
  it('remembers what was picked and opens it', async () => {
    usb.request = () => ({ raw: true });
    const printing = await load();

    await printing.pairPrinter({ model: 'QL-810W', label: '62x29' });

    expect(printing.currentState().kind).toBe('ready');
    expect(JSON.parse(window.localStorage.getItem(KIOSK_KEYS.printer) ?? 'null')).toEqual({
      model: 'QL-810W',
      label: '62x29',
      // This device puts no name on the bus, so the model is what the screen
      // was showing rather than what the printer said — and the chooser, which
      // has only this config to read, has to know that before it paints a green
      // tick over a guess. See `PrinterConfig.guessed`.
      guessed: true,
    });
    // Built with the record's tracer, or the transport narrates to nobody.
    expect(cores.made.at(-1)).toMatchObject({
      options: { model: 'QL-810W', diagnostics: { event: expect.any(Function) } },
    });
  });

  it('lets go of the printer it was holding before opening the one picked', async () => {
    const first = makeDevice();
    usb.paired = [first];
    configured();
    const printing = await load();
    await printing.ready();
    usb.request = () => ({ productName: null });

    await printing.pairPrinter({ model: 'QL-810W', label: '62x29' });

    expect(first.close).toHaveBeenCalledTimes(1);
    expect(printing.currentState().kind).toBe('ready');
  });

  it('says nothing when the chooser is dismissed', async () => {
    // Not a failure worth colouring the screen for.
    const printing = await load();

    const found = await printing.pairPrinter({ model: 'QL-810W', label: '62x29' });

    expect(found).toBeNull();
    expect(printing.currentState()).toEqual({ kind: 'idle' });
    expect(window.localStorage.getItem(KIOSK_KEYS.printer)).toBeNull();
  });

  it('reports anything else the chooser threw', async () => {
    usb.request = () => {
      throw Object.assign(new Error('nope'), { code: 'claim-failed', platformHint: 'Close it.' });
    };
    const printing = await load();

    const found = await printing.pairPrinter({ model: 'QL-810W', label: '62x29' });

    expect(found).toBeNull();
    expect(printing.currentState()).toEqual({
      kind: 'trouble',
      message: { key: 'troubleHeld' },
      advice: { text: 'Close it.' },
    });
  });

  it('takes the model off the printer rather than off the screen', async () => {
    /*
     * The whole point of connecting rather than answering a list: the screen's
     * two selects were showing whatever the last kiosk was set to, and the
     * machine that was just plugged in knows better than both of them.
     */
    tables.models = ['QL-800', 'QL-810W', 'QL-1110NWB'];
    usb.request = () => ({ productName: 'Brother QL-1110NWB' });
    const printing = await load();

    const found = await printing.pairPrinter({ model: 'QL-810W', label: '62x29' });

    expect(found?.config.model).toBe('QL-1110NWB');
    expect(found?.modelFromPrinter).toBe(true);
    expect(JSON.parse(window.localStorage.getItem(KIOSK_KEYS.printer) ?? 'null')).toMatchObject({
      model: 'QL-1110NWB',
    });
    // And the device is told, because the head width the rasteriser builds for
    // comes from the model and nothing later re-states it.
    expect(cores.made.at(-1)).toMatchObject({ model: 'QL-1110NWB' });
  });

  it('keeps what the screen was showing for a printer it cannot place', async () => {
    // A name that matches nothing is not a reason to guess a model: a wrong one
    // rasters name badges at the wrong head width and prints something that
    // looks almost right.
    tables.models = ['QL-800', 'QL-810W'];
    usb.request = () => ({ productName: 'Brother PT-9800PCN' });
    const printing = await load();

    const found = await printing.pairPrinter({ model: 'QL-810W', label: '62x29' });

    expect(found?.config.model).toBe('QL-810W');
    expect(found?.modelFromPrinter).toBe(false);
  });
});

describe('changing the media without re-pairing', () => {
  it('stores the new answer and reopens', async () => {
    usb.paired = [makeDevice()];
    configured();
    const printing = await load();
    await printing.ready();

    const state = await printing.configure({ model: 'QL-810W', label: '62' });

    expect(state).toEqual({ kind: 'ready', config: { model: 'QL-810W', label: '62' } });
    expect(JSON.parse(window.localStorage.getItem(KIOSK_KEYS.printer) ?? 'null')).toEqual({
      model: 'QL-810W',
      label: '62',
    });
  });

  it('tells the open printer which model it now is', async () => {
    /*
     * The raster is built for a model — its head width and margins — and the
     * device the reopen finds is the same object it was already holding. A
     * model left at the old value prints the new roll's labels at the old
     * roll's width, which comes out of the printer looking almost right.
     */
    const device = makeDevice();
    usb.paired = [device];
    configured('QL-800', '62');
    const printing = await load();
    await printing.ready();
    expect(device.model).toBe('QL-800');

    await printing.configure({ model: 'QL-810W', label: '62' });

    expect(device.model).toBe('QL-810W');
  });

  it('changes nothing about a printer there is not one of', async () => {
    // Nothing paired: the config is stored for the next boot and the state
    // still says so, rather than throwing on the way to saying it.
    configured();
    const printing = await load();
    await printing.ready();

    const state = await printing.configure({ model: 'QL-810W', label: '62' });

    expect(state).toMatchObject({ kind: 'unpaired' });
  });
});

describe('asking the printer what it is', () => {
  /** A printer holding one roll the tables can name unambiguously. */
  function loaded(overrides: Record<string, unknown> = {}) {
    tables.models = ['QL-800', 'QL-810W'];
    tables.fits = [
      { identifier: '62', name: '62mm endless' },
      { identifier: '62x29', name: '62mm x 29mm die-cut' },
    ];
    tables.matched = [{ identifier: '62x29', name: '62mm x 29mm die-cut' }];
    const device = makeDevice(overrides);
    usb.paired = [device];
    configured();
    return device;
  }

  it('has nothing to say with no printer open', async () => {
    const printing = await load();

    await expect(printing.checkPrinter()).resolves.toBeNull();
  });

  it('has nothing to say for a printer that is there but shut', async () => {
    // Open is the part that matters: a device the origin is paired with but
    // has not claimed answers nothing, and asking it would throw on the setup
    // screen rather than showing the media it is waiting to be told about.
    const device = loaded();
    const printing = await load();
    await printing.ready();
    device.opened = false;

    await expect(printing.checkPrinter()).resolves.toBeNull();
    expect(device.queryStatus).not.toHaveBeenCalled();
  });

  it('asks the printer what it has loaded', async () => {
    loaded();
    const printing = await load();
    await printing.ready();

    await expect(printing.checkPrinter()).resolves.toMatchObject({
      status: { media: '62x29' },
      config: { model: 'QL-810W', label: '62x29' },
      matched: [{ identifier: '62x29' }],
    });
  });

  it('stops calling the config a guess once the printer has named itself', async () => {
    /*
     * The clearing half, which is the half a stale flag would break: a kiosk
     * that was set up blind and later re-checked against a printer that does
     * answer must stop wearing amber in the chooser's foot.
     */
    const device = loaded({ device: { productName: 'QL-810W', serialNumber: SERIAL } });
    window.localStorage.setItem(
      KIOSK_KEYS.printer,
      JSON.stringify({ model: 'QL-810W', label: '62x29', guessed: true }),
    );
    const printing = await load();
    await printing.ready();

    await printing.checkPrinter();

    expect(JSON.parse(window.localStorage.getItem(KIOSK_KEYS.printer) ?? 'null')).toEqual({
      model: 'QL-810W',
      label: '62x29',
    });
    expect(device.opened).toBe(true);
  });

  it('sets the kiosk to the roll it can see', async () => {
    // The reason this is not a suggestion any more. A kiosk left on the roll
    // somebody put in it last month prints a name badge at a size the
    // rasteriser refuses, and the volunteer holding the child sees nothing at
    // all come out.
    const device = loaded();
    configured('QL-810W', '62');
    const printing = await load();
    await printing.ready();

    const found = await printing.checkPrinter();

    expect(found?.config.label).toBe('62x29');
    expect(JSON.parse(window.localStorage.getItem(KIOSK_KEYS.printer) ?? 'null')).toEqual({
      model: 'QL-810W',
      label: '62x29',
      // The roll was read; the model was not, because this device names itself
      // to nobody.
      guessed: true,
    });
    expect(device.opened).toBe(true);
  });

  it('takes the plainer of two rolls it cannot tell apart, and says which', async () => {
    /*
     * 62mm tape is both `62` and `62red` and the packet cannot see the
     * difference. The special roll is the one somebody went out of their way to
     * buy, so the guess is the ordinary one — and every match comes back so the
     * screen can say a guess was made.
     */
    loaded();
    tables.matched = [
      { identifier: '62red', name: '62mm endless (black/red/white)' },
      { identifier: '62', name: '62mm endless' },
    ];
    tables.fits = tables.matched;
    const printing = await load();
    await printing.ready();

    const found = await printing.checkPrinter();

    expect(found?.config.label).toBe('62');
    expect(found?.matched.map((entry) => entry.identifier)).toEqual(['62red', '62']);
  });

  it('leaves the roll alone when nothing in the tables matches what is loaded', async () => {
    // Better the answer somebody gave than one nobody did: a label the table
    // does not carry is a roll this kiosk cannot print on either way, and
    // clearing the stored one would only lose the last thing that worked.
    loaded();
    tables.matched = [];
    const printing = await load();
    await printing.ready();

    const found = await printing.checkPrinter();

    expect(found?.config.label).toBe('62x29');
    expect(found?.matched).toEqual([]);
  });

  it('never selects a roll the printer screen would not offer', async () => {
    // `suggestLabels` applies the media table and the restriction lists but not
    // whether the label fits the head. The select's own list does, and this
    // must not be able to set something that list does not contain.
    loaded();
    tables.matched = [{ identifier: '102', name: '102mm endless' }];
    tables.fits = [{ identifier: '62x29', name: '62mm x 29mm die-cut' }];
    const printing = await load();
    await printing.ready();

    const found = await printing.checkPrinter();

    expect(found?.config.label).toBe('62x29');
    expect(found?.matched).toEqual([]);
  });

  it('turns a failed read into trouble rather than throwing', async () => {
    loaded({
      queryStatus: vi.fn(async () => {
        throw Object.assign(new Error('timed out'), { code: 'status-timeout' });
      }),
    });
    const printing = await load();
    await printing.ready();

    await expect(printing.checkPrinter()).resolves.toMatchObject({ status: null, matched: [] });
    expect(printing.currentState()).toEqual({
      kind: 'trouble',
      message: { key: 'troubleUnresponsive' },
      advice: { key: 'adviceOffAndOn' },
    });
  });
});

describe('what a screen is told when something is wrong', () => {
  async function troubleFrom(error: unknown) {
    usb.request = () => {
      throw error;
    };
    const printing = await load();
    await printing.pairPrinter({ model: 'QL-810W', label: '62x29' });
    return printing.currentState();
  }

  it('repeats the printer’s own first complaint', async () => {
    expect(
      await troubleFrom({ code: 'printer-error', errors: [{ message: 'The lid is open.' }] }),
    ).toEqual({
      kind: 'trouble',
      message: { text: 'The lid is open.' },
      advice: { key: 'adviceLidRollCutter' },
    });
  });

  it('has words of its own when the printer complained without saying what', async () => {
    expect(await troubleFrom({ code: 'printer-error', errors: [] })).toMatchObject({
      message: { key: 'troubleReported' },
    });
  });

  it('names each failure a volunteer can act on', async () => {
    expect(await troubleFrom({ code: 'disconnected' })).toMatchObject({
      message: { key: 'troubleUnplugged' },
      advice: { key: 'advicePlugBackIn' },
    });
    expect(await troubleFrom({ code: 'editor-lite' })).toMatchObject({
      message: { key: 'troubleEditorLite' },
      advice: { key: 'adviceEditorLite' },
    });
    expect(await troubleFrom({ code: 'transfer-timeout' })).toEqual({
      kind: 'trouble',
      message: { key: 'troubleUnresponsive' },
      advice: { key: 'adviceOffAndOn' },
    });
    expect(await troubleFrom({ code: 'status-timeout' })).toMatchObject({
      message: { key: 'troubleUnresponsive' },
    });
    expect(await troubleFrom({ code: 'status-timeout', pagesPrinted: 0 })).toMatchObject({
      message: { key: 'troubleUnresponsive' },
    });
    // Every page came out and then the printer said nothing more: the sticker
    // is in the tray, and "stopped responding" would send somebody to power-
    // cycle a printer that is fine.
    expect(await troubleFrom({ code: 'status-timeout', pagesPrinted: 1 })).toEqual({
      kind: 'trouble',
      message: { key: 'troubleQuietAfterPrint' },
      advice: { key: 'adviceNextLabel' },
    });
    expect(await troubleFrom({ code: 'busy' })).toEqual({
      kind: 'trouble',
      message: { key: 'troubleBusy' },
      advice: { key: 'adviceTryAgain' },
    });
    expect(await troubleFrom({ code: 'raster' })).toMatchObject({
      message: { key: 'troubleLabelFit' },
      advice: { key: 'adviceLabelSize' },
    });
  });

  it('says a kiosk has no printer at all', async () => {
    expect(await troubleFrom({ code: 'no-config' })).toEqual({
      kind: 'trouble',
      message: { key: 'noPrinter' },
      advice: null,
    });
  });

  it('says a kiosk is set up for a printer it cannot find', async () => {
    for (const code of ['unknown-model', 'unknown-label']) {
      expect(await troubleFrom({ code })).toEqual({
        kind: 'trouble',
        message: { key: 'troubleNotFound' },
        advice: null,
      });
    }
  });

  it('falls through to what an unrecognised failure said', async () => {
    // An unknown failure that says nothing is worse than one that says too
    // much.
    expect(await troubleFrom(new Error('USB stall'))).toMatchObject({
      message: { text: 'USB stall' },
    });
  });

  it('has a sentence for a failure with nothing to say at all', async () => {
    expect(await troubleFrom({ code: 'something-new' })).toMatchObject({
      message: { key: 'troubleDidNotPrint' },
      advice: null,
    });
  });
});

describe('who is listening', () => {
  it('hands a new subscriber the state as it stands', async () => {
    // The printer screen mounts long after boot, and a screen that had to wait
    // for the next change would open blank.
    const printing = await load();
    const seen: string[] = [];

    printing.subscribe((state) => seen.push(state.kind));

    expect(seen).toEqual(['idle']);
  });

  it('tells a subscriber about every change and stops when asked', async () => {
    const printing = await load();
    const seen: string[] = [];
    const stop = printing.subscribe((state) => seen.push(state.kind));

    configured();
    await printing.ready();
    stop();
    usb.supported = false;
    await printing.ready();

    // The state at subscribe, then the one change before it stopped listening.
    expect(seen).toEqual(['idle', 'unpaired']);
  });
});

describe('the jobs this module hands the queue', () => {
  it('warms a label as the confirm screen opens', async () => {
    const printing = await load();

    printing.warmLabel(grades, 'en', ADA, binding());

    expect(queue.warm).toHaveBeenCalledTimes(1);
    expect((queue.warm.mock.calls[0]?.[0] as LabelJob).studentId).toBe('pco_1');
    // The roster's display name, not the sticker's: a volunteer looking for the
    // label that did not come out is looking for the child they can see.
    expect((queue.warm.mock.calls[0]?.[0] as LabelJob).name).toBe('Ada Nkemelu');
  });

  it('keeps the sticker name as the roster spells it, without a trailing space', async () => {
    const printing = await load();

    printing.warmLabel(grades, 'en', { ...ADA, lastName: '' }, binding());

    // A child with no surname on file. `Ada ` on the printer screen's log
    // reads as a name that lost something.
    expect((queue.warm.mock.calls[0]?.[0] as LabelJob).name).toBe('Ada');
  });

  it('starts the allergy lookup before the raster that waits on it', async () => {
    const printing = await load();

    printing.warmLabel(grades, 'en', ADA, binding());

    expect(allergy.started).toEqual(['pco_1']);
  });

  it('warms nothing for a gathering with no template', async () => {
    const printing = await load();

    printing.warmLabel(grades, 'en', ADA, binding(null as never));

    expect(queue.warm).not.toHaveBeenCalled();
    expect(allergy.started).toEqual([]);
  });

  it('prints, and starts the lookup again because the printer screen gets here too', async () => {
    const printing = await load();

    printing.printLabel(grades, 'en', ADA, binding());

    expect(queue.print).toHaveBeenCalledTimes(1);
    expect(allergy.started).toEqual(['pco_1']);
  });

  it('prints nothing for a gathering with no template', async () => {
    const printing = await load();

    printing.printLabel(grades, 'en', ADA, binding(null as never));

    expect(queue.print).not.toHaveBeenCalled();
  });

  it('is the same path for a reprint', async () => {
    // Deliberately not the old `reprintLast`, which re-sent whatever came out
    // most recently: re-rastering can be aimed, and prints what the label
    // should say *now*.
    const printing = await load();

    printing.reprintLabel(grades, 'en', ADA, binding());

    expect(queue.print).toHaveBeenCalledTimes(1);
  });

  it('drops the note with the label when a confirm is backed out of', async () => {
    const printing = await load();

    printing.forgetLabel('pco_1');

    expect(queue.forget).toHaveBeenCalledWith('pco_1');
    expect(allergy.forgotten).toEqual(['pco_1']);
  });

  it('keeps nothing about a gathering it has left', async () => {
    // A list of children's names, held in memory on a device that sits in a
    // lobby for weeks.
    const printing = await load();

    printing.forgetGathering();

    expect(allergy.forgotAll).toBe(1);
    expect(queue.forgetPrinted).toHaveBeenCalled();
  });

  it('hands the printer screen the evening’s attempts and the depth', async () => {
    const printing = await load();
    queue.printedTonight.mockReturnValue([{ id: 'p1' }]);
    queue.depth.mockReturnValue(3);

    expect(printing.printedTonight()).toEqual([{ id: 'p1' }]);
    expect(printing.queueDepth()).toBe(3);
  });

  it('test-prints through the real path, with the media on the label', async () => {
    // A successful test print proves the whole chain rather than just that the
    // device answers.
    configured('QL-800', '62');
    usb.paired = [makeDevice()];
    const printing = await load();
    await printing.ready();

    printing.testPrint('en');

    const job = queue.print.mock.calls.at(-1)?.[0] as LabelJob;
    expect(job.values.eventTitle).toBe('QL-800 · 62');
    expect(job.studentId).toMatch(/^__test__/);

    // The label itself, whole: three centred lines, the first one large and
    // bold, and none of them required — a test print has to come out of a
    // printer whose media is wrong, which is when somebody presses it.
    expect(job.template).toEqual({
      lines: [
        { text: 'Tally', size: 'lg', bold: true, align: 'center', requiresValue: false },
        { text: '{{eventTitle}}', size: 'sm', bold: false, align: 'center', requiresValue: false },
        { text: '{{time}}', size: 'sm', bold: false, align: 'center', requiresValue: false },
      ],
      copies: 1,
    });
    // A wall-clock time a volunteer can read off the sticker and match against
    // the screen, rather than the seconds-and-timezone form `toLocaleTimeString`
    // gives when nobody says otherwise.
    expect(job.values.time).toMatch(/^\d{1,2}:\d{2}(\s|\u202f)?([AP]M)?$/i);
  });

  it('test-prints nothing on a kiosk with no printer configured', async () => {
    const printing = await load();

    printing.testPrint('en');

    expect(queue.print).not.toHaveBeenCalled();
  });
});

describe('rastering', () => {
  it('refuses before a printer is configured', async () => {
    await load();

    await expect(
      queue.options.raster({ studentId: 'pco_1', name: 'Ada', template: TEMPLATE, values: {} }),
    ).rejects.toThrow('No printer is configured.');
  });

  it('sends the job to the worker with the configured media', async () => {
    configured('QL-800', '62');
    usb.paired = [makeDevice()];
    const printing = await load();
    await printing.ready();
    worker.reply = (request) => ({ id: request.id, ok: true, job: new Uint8Array(4), pageCount: 1 });

    const result = (await queue.options.raster({
      studentId: 'pco_1',
      name: 'Ada',
      template: TEMPLATE,
      values: { firstName: 'Ada' },
    })) as RasterResult;

    expect(result.pageCount).toBe(1);
    expect(worker.posted[0]).toMatchObject({ model: 'QL-800', label: '62' });
  });

  it('asks the worker for compressed rows, unless the kiosk was told not to or the model cannot', async () => {
    configured('QL-800', '62');
    usb.paired = [makeDevice()];
    const printing = await load();
    await printing.ready();
    worker.reply = (request) => ({ id: request.id, ok: true, job: new Uint8Array(4), pageCount: 1 });

    await queue.options.raster(JOB);
    expect(worker.posted[0]).toMatchObject({ compress: true });

    // The switch on the printer screen, remembered with the config.
    expect(printing.setCompression(false)).toEqual({ model: 'QL-800', label: '62', compress: false });
    expect(JSON.parse(window.localStorage.getItem(KIOSK_KEYS.printer)!)).toEqual({ model: 'QL-800', label: '62', compress: false });
    await queue.options.raster(JOB);
    expect(worker.posted[1]).toMatchObject({ compress: false });
    expect(said(printing)).toContain('kiosk compression enabled=false');

    // Changing the roll keeps the answer; switching back on drops the field.
    await printing.configure({ model: 'QL-800', label: '62x29' });
    expect(JSON.parse(window.localStorage.getItem(KIOSK_KEYS.printer)!)).toEqual({ model: 'QL-800', label: '62x29', compress: false });
    expect(printing.setCompression(true)).toEqual({ model: 'QL-800', label: '62x29' });
    await queue.options.raster(JOB);
    expect(worker.posted[2]).toMatchObject({ compress: true });

    // A model without PackBits never gets it, whatever the switch says.
    await printing.configure({ model: 'QL-500', label: '62' });
    await queue.options.raster(JOB);
    expect(worker.posted[3]).toMatchObject({ model: 'QL-500', compress: false });
  });

  it('has nothing to switch on a kiosk with no printer', async () => {
    const printing = await load();
    expect(printing.setCompression(false)).toBeNull();
  });

  it('starts the worker once and keeps it', async () => {
    // Lazily, so a kiosk whose printer has been unplugged for a month is not
    // also running a thread for it — and then kept, so the startup cost lands
    // on the first label of the evening rather than every one.
    configured();
    usb.paired = [makeDevice()];
    const printing = await load();
    await printing.ready();
    worker.reply = (request) => ({ id: request.id, ok: true, job: new Uint8Array(1), pageCount: 1 });

    const job = { studentId: 'pco_1', name: 'Ada', template: TEMPLATE, values: {} };
    await queue.options.raster(job);
    await queue.options.raster(job);

    expect(worker.started).toBe(1);
    expect(worker.posted).toHaveLength(2);
  });

  it('has the worker loading while the note is still on its way', async () => {
    // Otherwise the first label of the evening waits for a lookup and then for
    // a thread to start, when the two have nothing to say to each other.
    configured();
    usb.paired = [makeDevice()];
    const printing = await load();
    await printing.ready();
    worker.reply = (request) => ({ id: request.id, ok: true, job: new Uint8Array(1), pageCount: 1 });

    const drawing = queue.options.raster(JOB);
    // The stub's note resolves a microtask from now, so this is before it.
    expect(worker.started).toBe(1);
    expect(worker.posted).toHaveLength(0);

    await drawing;
    expect(worker.started).toBe(1);
  });

  it('folds the allergy note in when there is one', async () => {
    configured();
    usb.paired = [makeDevice()];
    const printing = await load();
    await printing.ready();
    allergy.note = 'Peanuts';
    worker.reply = (request) => ({ id: request.id, ok: true, job: new Uint8Array(1), pageCount: 1 });

    await queue.options.raster({
      studentId: 'pco_1',
      name: 'Ada',
      template: TEMPLATE,
      values: { firstName: 'Ada' },
    });

    expect((worker.posted[0] as { values: Record<string, string> }).values).toEqual({
      firstName: 'Ada',
      allergy: 'Peanuts',
    });
  });

  it('leaves the values alone when there is no note to fold in', async () => {
    configured();
    usb.paired = [makeDevice()];
    const printing = await load();
    await printing.ready();
    worker.reply = (request) => ({ id: request.id, ok: true, job: new Uint8Array(1), pageCount: 1 });

    await queue.options.raster({
      studentId: 'pco_1',
      name: 'Ada',
      template: TEMPLATE,
      values: { firstName: 'Ada' },
    });

    // `toStrictEqual`, because `toEqual` reads an `allergy: undefined` key as
    // no key at all — and the whole point is that the job is handed on
    // untouched when there is nothing to fold into it.
    expect((worker.posted[0] as { values: Record<string, string> }).values).toStrictEqual({
      firstName: 'Ada',
    });
  });

  it('rejects with what the worker said went wrong', async () => {
    configured();
    usb.paired = [makeDevice()];
    const printing = await load();
    await printing.ready();
    worker.reply = (request) => ({ id: request.id, ok: false, message: 'too wide for 62mm' });

    await expect(
      queue.options.raster({ studentId: 'pco_1', name: 'Ada', template: TEMPLATE, values: {} }),
    ).rejects.toThrow('too wide for 62mm');
  });

  it('keeps the worker free for the family at the glass while a batch is drawn', async () => {
    /* One worker, answering in the order it is asked. Handed the whole batch at
       once it would draw every tag of it before the label somebody is standing
       there waiting for, whatever order the queue then sent them in. */
    configured();
    usb.paired = [makeDevice()];
    const printing = await load();
    await printing.ready();
    const drawn: Promise<RasterResult>[] = [];
    const ask = (studentId: string, lane: 'live' | 'owed') =>
      drawn.push(queue.options.raster({ ...JOB, studentId, values: { firstName: studentId } }, lane));
    const handed = () =>
      worker.posted.map((request) => (request as { values: { firstName: string } }).values.firstName);
    const answer = async (index: number) => {
      const { id } = worker.posted[index] as { id: number };
      worker.onmessage?.({ data: { id, ok: true, job: new Uint8Array(1), pageCount: 1 } });
      await Promise.resolve();
    };

    for (const name of ['owed-a', 'owed-b', 'owed-c']) ask(name, 'owed');
    await tick(0);
    expect(handed()).toEqual(['owed-a']);

    // Somebody taps while the first of the batch is on the canvas.
    ask('live', 'live');
    await tick(0);
    expect(handed()).toEqual(['owed-a', 'live']);

    // The batch goes on only once nobody at the glass is waiting, in order.
    await answer(0);
    expect(handed()).toEqual(['owed-a', 'live']);
    await answer(1);
    expect(handed()).toEqual(['owed-a', 'live', 'owed-b']);
    await answer(2);
    await answer(3);
    expect(handed()).toEqual(['owed-a', 'live', 'owed-b', 'owed-c']);
    await expect(Promise.all(drawn)).resolves.toHaveLength(4);
  });

  it('ignores a reply for a request nobody is waiting on', async () => {
    configured();
    usb.paired = [makeDevice()];
    const printing = await load();
    await printing.ready();
    worker.reply = (request) => ({ id: request.id, ok: true, job: new Uint8Array(1), pageCount: 1 });
    await queue.options.raster({ studentId: 'pco_1', name: 'Ada', template: TEMPLATE, values: {} });

    expect(() => worker.onmessage?.({ data: { id: 9999, ok: true } })).not.toThrow();
  });
});

describe('sending', () => {
  const result = { job: new Uint8Array(8), pageCount: 1 };

  it('writes the bytes to the printer', async () => {
    const device = makeDevice();
    usb.paired = [device];
    configured();
    const printing = await load();
    await printing.ready();

    await queue.options.send(result);

    expect(device.sendRaw).toHaveBeenCalledWith(result.job, { pageCount: 1 });
  });

  describe('when the end-to-end suite is watching', () => {
    /*
     * There is no way to give Playwright a USB printer, so the transport is
     * the one thing the end-to-end suite cannot exercise — and a label written
     * to a device that is not there is the failure it most wants to catch. The
     * seam is opt-in from the spec side and inside `__E2E_HOOKS__`, so it is
     * eliminated from anything a church deploys.
     */
    afterEach(() => {
      delete (window as unknown as Record<string, unknown>).__tallyKioskLabels;
    });

    it('records the label instead of writing it to the wire', async () => {
      vi.stubGlobal('__E2E_HOOKS__', true);
      (window as unknown as Record<string, unknown>).__tallyKioskLabels = [];
      const device = makeDevice();
      usb.paired = [device];
      configured();
      const printing = await load();
      await printing.ready();

      await queue.options.send(result);

      expect((window as unknown as Record<string, unknown>).__tallyKioskLabels).toEqual([
        { bytes: 8, pageCount: 1 },
      ]);
      expect(device.sendRaw).not.toHaveBeenCalled();
    });

    it('writes to the wire when no spec asked for the labels', async () => {
      // Opt-in: the array only exists if a spec created it. A build with the
      // hooks compiled in but nobody watching still prints.
      vi.stubGlobal('__E2E_HOOKS__', true);
      const device = makeDevice();
      usb.paired = [device];
      configured();
      const printing = await load();
      await printing.ready();

      await queue.options.send(result);

      expect(device.sendRaw).toHaveBeenCalled();
    });

    it('writes to the wire in a build that shipped, whatever is on the window', async () => {
      (window as unknown as Record<string, unknown>).__tallyKioskLabels = [];
      const device = makeDevice();
      usb.paired = [device];
      configured();
      const printing = await load();
      await printing.ready();

      await queue.options.send(result);

      expect((window as unknown as Record<string, unknown>).__tallyKioskLabels).toEqual([]);
      expect(device.sendRaw).toHaveBeenCalled();
    });
  });

  it('reopens a printer that went down rather than failing the label', async () => {
    // The device may have been replugged without a connect event landing.
    configured();
    const printing = await load();
    await printing.ready();
    expect(printing.currentState().kind).toBe('unpaired');

    const device = makeDevice();
    usb.paired = [device];
    await queue.options.send(result);

    expect(device.sendRaw).toHaveBeenCalled();
  });

  it('refuses when there is still no printer after reopening', async () => {
    configured();
    const printing = await load();
    await printing.ready();

    await expect(queue.options.send(result)).rejects.toThrow('No printer is connected.');
  });

  it('paints a missing printer in the catalogue’s words, not a sentence of its own', async () => {
    // The refusal's English sentence is for the log. Handed to the screen it
    // became `{ text }` — a note the type reserves for words from outside
    // Tally — so a Chinese kiosk read "No printer is connected." in English.
    configured();
    const printing = await load();
    await printing.ready();
    const refusal = await queue.options.send(result).catch((error: unknown) => error);

    queue.options.onFailure?.(refusal, {
      studentId: 'pco_1',
      name: 'Ada',
      template: TEMPLATE,
      values: {},
    });

    expect(printing.currentState()).toMatchObject({
      kind: 'trouble',
      message: { key: 'notConnected' },
      advice: { key: 'advicePlugBackIn' },
    });
    // And the tag is still owed: the failure is painted as trouble, which is
    // what the owed ledger keys on.
    expect(printing.owedLabels()).toHaveLength(1);
  });

  it('does not reopen a printer that is already open', async () => {
    const device = makeDevice();
    usb.paired = [device];
    configured();
    const printing = await load();
    await printing.ready();
    const { BrotherQLPrinterCore } = (await import(
      '@vrwarp/brother-ql-webusb/printer-core'
    )) as unknown as { BrotherQLPrinterCore: { getPairedDevices: { mock: { calls: unknown[] } } } };
    const asked = BrotherQLPrinterCore.getPairedDevices.mock.calls.length;

    await queue.options.send(result);

    // Reopening is the recovery for a device replugged without a connect
    // event. Doing it per label is a USB round trip on every sticker.
    expect(BrotherQLPrinterCore.getPairedDevices.mock.calls.length).toBe(asked);
  });

  it('does not republish "ready" for a label that went out of a working printer', async () => {
    const device = makeDevice();
    usb.paired = [device];
    configured();
    const printing = await load();
    await printing.ready();
    const seen: string[] = [];
    printing.subscribe((state) => seen.push(state.kind));

    await queue.options.send(result);
    await queue.options.send(result);

    // The printer screen redraws on every one of these, and an evening is
    // hundreds of labels.
    expect(seen).toEqual(['ready']);
  });

  it('takes the trouble state down once a label goes out', async () => {
    const device = makeDevice();
    usb.paired = [device];
    configured();
    const printing = await load();
    await printing.ready();
    usb.watchers?.disconnect(device.device);
    expect(printing.currentState().kind).toBe('trouble');

    await queue.options.send(result);

    expect(printing.currentState()).toEqual({
      kind: 'ready',
      config: { model: 'QL-810W', label: '62x29' },
    });
  });
});

describe('the queue’s two ways of not printing', () => {
  it('turns a failure into a sentence for the staff screen', async () => {
    const printing = await load();

    queue.options.onFailure?.(
      { code: 'printer-error', errors: [{ message: 'Out of labels.' }] },
      { studentId: 'pco_1', name: 'Ada', template: TEMPLATE, values: {} },
    );

    expect(printing.currentState()).toMatchObject({
      kind: 'trouble',
      message: { text: 'Out of labels.' },
    });
  });

  it('says when a label was skipped for being too late', async () => {
    const printing = await load();

    queue.options.onDropped?.('stale', {
      studentId: 'pco_1',
      name: 'Ada',
      template: TEMPLATE,
      values: {},
    });

    expect(printing.currentState()).toEqual({
      kind: 'trouble',
      message: { key: 'troubleStale' },
      advice: { key: 'adviceCheckPrinter' },
    });
  });

  it('says nothing about a label dropped for queue overflow', async () => {
    // Overflow is the queue working: eight labels deep means the printer is
    // behind, which the depth on the printer screen already says.
    const printing = await load();

    queue.options.onDropped?.('overflow', {
      studentId: 'pco_1',
      name: 'Ada',
      template: TEMPLATE,
      values: {},
    });

    expect(printing.currentState()).toEqual({ kind: 'idle' });
  });
});

describe('the name tags this kiosk still owes', () => {
  /*
   * The ledger behind the offer. Which rows reach a volunteer is `../owed.ts`;
   * what is asserted here is the narrower and more dangerous question of what
   * gets written into it at all — because a debt written down for a label the
   * parent can still print themselves turns one family's small inconvenience
   * into a staff prompt, and a debt *not* written down is a child in a room
   * with no name on them and nobody who knows.
   */
  function failedJob(studentId = 'pco_1', atMs?: number): LabelJob {
    return { studentId, name: 'Ada', template: TEMPLATE, values: {}, atMs };
  }

  it('owes a tag for a failure painted as trouble', async () => {
    const printing = await load();

    queue.options.onFailure?.(
      { code: 'printer-error', errors: [{ message: 'Out of labels.' }] },
      failedJob('pco_1', 1_700_000_000_000),
    );

    expect(printing.owedLabels()).toEqual([{ studentId: 'pco_1', atMs: 1_700_000_000_000 }]);
  });

  it('owes a tag the queue threw away, however quietly', async () => {
    // Overflow says nothing to anyone — the depth on the printer screen
    // already reports a printer that is behind — but it is still a child with
    // no sticker, which is the one fact the offer exists to carry.
    const printing = await load();

    queue.options.onDropped?.('overflow', failedJob('pco_9'));

    expect(printing.owedLabels().map((tag) => tag.studentId)).toEqual(['pco_9']);
  });

  it('owes nothing for a staff reprint that failed', async () => {
    /* A reprint is staff standing at the printer watching it not work: they
       can press again. Writing it down would put "1 waiting" on the screen of
       the person who is already looking at the failure. */
    const printing = await load();
    queue.print.mockClear();

    printing.reprintLabel(grades, 'en', ADA, binding());
    const job = queue.print.mock.calls[0]?.[0] as LabelJob;
    queue.options.onDropped?.('overflow', job);

    expect(job.owable).toBe(false);
    expect(printing.owedLabels()).toEqual([]);
  });

  it('pays the debt when the sticker finally comes out', async () => {
    const printing = await load();

    queue.options.onDropped?.('overflow', failedJob());
    queue.options.onPrinted?.(failedJob());

    expect(printing.owedLabels()).toEqual([]);
  });

  it('follows a just-registered child to the id the server gave them', async () => {
    /* The one family the room has never met is the one whose labels are keyed
       to a temporary id until the callable answers. A debt left under the old
       key is dropped from the offer as a child the roster cannot name. */
    const printing = await load();

    queue.options.onDropped?.('overflow', failedJob('reg_7:0', 1_700_000_000_000));
    printing.adoptStudentId('reg_7:0', 'pco_42');

    expect(printing.owedLabels()).toEqual([{ studentId: 'pco_42', atMs: 1_700_000_000_000 }]);
  });

  it('settles every row the confirm listed, ticked or not', async () => {
    // One press answers the whole question, so the count on the front door,
    // the mark in the corner and the staff menu's line all clear together.
    const printing = await load();

    queue.options.onDropped?.('overflow', failedJob('a'));
    queue.options.onDropped?.('overflow', failedJob('b'));
    printing.settleOwed(['a', 'b']);

    expect(printing.owedLabels()).toEqual([]);
  });

  it('writes a tag down again if the batch fails again', async () => {
    // The honest answer: it is still owed. A settle that stuck would lose the
    // children whose tags a printer that was never really fixed ate twice.
    const printing = await load();

    printing.settleOwed(['pco_1']);
    queue.options.onDropped?.('overflow', failedJob('pco_1'));

    expect(printing.owedLabels().map((tag) => tag.studentId)).toEqual(['pco_1']);
  });

  it('hands the batch to the queue with each child’s own arrival time', async () => {
    /* `{{time}}` on a nursery sticker is what the room reads for how long a
       child has been here, so the moment travels with the tag rather than
       being taken from the clock when it reaches the tape. */
    const printing = await load();
    queue.printOwed.mockClear();

    printing.printOwedLabels(grades, 'en', binding(), [
      { student: ADA, atMs: 1_700_000_000_000 },
    ]);

    const jobs = queue.printOwed.mock.calls[0]?.[0] as LabelJob[];
    expect(jobs).toHaveLength(1);
    expect(jobs[0].atMs).toBe(1_700_000_000_000);
    expect(queue.print).not.toHaveBeenCalled();
  });

  it('prints no batch for a gathering that prints no labels', async () => {
    const printing = await load();
    queue.printOwed.mockClear();

    printing.printOwedLabels(grades, 'en', binding(null as never), [
      { student: ADA, atMs: 1_700_000_000_000 },
    ]);

    expect(queue.printOwed).not.toHaveBeenCalled();
  });

  it('forgets the debts when the kiosk leaves the gathering', async () => {
    // An owed tag is a child's name waiting to be printed, and last night's
    // children are not tonight's.
    const printing = await load();

    queue.options.onDropped?.('overflow', failedJob());
    printing.forgetGathering();

    expect(printing.owedLabels()).toEqual([]);
  });

  describe('what the batch says about an allergy', () => {
    /*
     * The real queue and the real allergy module, because the claim is about
     * a bound between them. The lookup cache holds eight notes and evicts the
     * oldest — sized for a family at the glass — and a batch is as long as
     * the outage was: `docs/kiosk-owed.md` calls twelve tags ordinary. What
     * is asserted is rule 4 of `allergy.ts`, read off what reaches the
     * worker: a flagged child's sticker says the note, never nothing.
     */
    beforeEach(() => {
      vi.doUnmock('@/kiosk/printing/queue');
      vi.doUnmock('@/kiosk/printing/allergy');
    });

    afterEach(() => {
      vi.doMock('@/kiosk/printing/queue', stubs.queue);
      vi.doMock('@/kiosk/printing/allergy', stubs.allergy);
    });

    /** One of the batch, numbered so the note on the sticker says whose it is. */
    function owedTag(index: number, hasAllergies: boolean) {
      const student: KioskStudent = {
        id: `pco_${index}`,
        firstName: `Kid${index}`,
        lastName: 'Lee',
        grade: null,
        searchName: `kid${index} lee`,
        hasAllergies,
      };
      return { student, atMs: 1_700_000_000_000 + index };
    }

    /** What `{{allergy}}` was handed to the worker as, by first name. */
    function allergyOnEachSticker(): Record<string, string | undefined> {
      return Object.fromEntries(
        worker.posted.map((request) => {
          const { values } = request as { values: { firstName: string; allergy?: string } };
          return [values.firstName, values.allergy];
        }),
      );
    }

    /** A printer that is up, and a source that answers with the child's own id in the note. */
    async function printerWithNotes() {
      configured();
      usb.paired = [makeDevice()];
      const printing = await load();
      await printing.ready();
      printing.setAllergySource(async (studentId) => `Peanuts (${studentId})`);
      worker.reply = (request) => ({ id: request.id, ok: true, job: new Uint8Array(1), pageCount: 1 });
      return printing;
    }

    it('prints every flagged child’s note, however long the batch', async () => {
      /* Nine: one more than the cache holds. The first in the batch is the
         child longest in the room, and the one whose note went missing when
         every lookup was started before the batch was queued — the ninth
         evicted the first before its sticker was drawn, and `allergyFor`
         answered as if that child had never asked. */
      const printing = await printerWithNotes();

      printing.printOwedLabels(
        grades,
        'en',
        binding(),
        Array.from({ length: 9 }, (_, index) => owedTag(index, true)),
      );
      // Past the lookup's own wait, so a sticker that fell back to the bare
      // word is told apart from one still being drawn.
      await tick(5_000);

      expect(worker.posted).toHaveLength(9);
      expect(allergyOnEachSticker()).toEqual(
        Object.fromEntries(
          Array.from({ length: 9 }, (_, index) => [`Kid${index}`, `Peanuts (pco_${index})`]),
        ),
      );
    });

    it('keeps the one flagged child’s note through an ordinary outage of twelve', async () => {
      /* A child with nothing on file takes a slot in the cache too, so one
         flagged child at the head of a batch of twelve lost the note to
         eleven children who never had one. */
      const printing = await printerWithNotes();

      printing.printOwedLabels(
        grades,
        'en',
        binding(),
        Array.from({ length: 12 }, (_, index) => owedTag(index, index === 0)),
      );
      await tick(5_000);

      const stickers = allergyOnEachSticker();
      expect(Object.keys(stickers)).toHaveLength(12);
      expect(stickers.Kid0).toBe('Peanuts (pco_0)');
      // The empty string, which `resolveLines` drops: a tidy label rather than
      // one with a hole where a warning would go. See `startAllergyLookup`.
      expect(stickers.Kid11).toBe('');
    });
  });
});

describe('labelPreview', () => {
  it('shows the words the sticker will carry', async () => {
    const printing = await load();

    expect(printing.labelPreview(grades, 'en', ADA, binding())).toEqual(['Ada']);
  });

  it('drops the lines that come to nothing, exactly as the renderer does', async () => {
    // The preview cannot promise a line the label will not have.
    const printing = await load();

    const lines = printing.labelPreview(grades, 'en', { ...ADA, hasAllergies: false }, binding());

    expect(lines).not.toContain('');
  });

  it('drops a line that only prints when filled, for a child it is not filled for', async () => {
    // `requiresValue` is the renderer's cure for a bare "Grade" on a sticker;
    // the preview used to promise that very line.
    const printing = await load();
    const template = {
      lines: [
        { text: '{{firstName}}', size: 'lg', bold: true, align: 'center', requiresValue: false },
        { text: 'Grade {{grade}}', size: 'sm', bold: false, align: 'center', requiresValue: true },
      ],
      copies: 1,
    } as unknown as NonNullable<KioskBinding['labelTemplate']>;

    const lines = printing.labelPreview(grades, 'en', { ...ADA, grade: null }, binding(template));

    expect(lines).toEqual(['Ada']);
  });

  it('has nothing to show for a gathering with no template', async () => {
    const printing = await load();

    expect(printing.labelPreview(grades, 'en', ADA, binding(null as never))).toEqual([]);
  });
});

describe('what is written down', () => {
  /*
   * The record exists because, until it did, "the printer was unplugged" on a
   * screen whose cable was still in was a question nothing could answer. What
   * is pinned here is that the answer is in it — the browser's own error name,
   * which device the browser meant, why the screens were told what they were
   * told — and that two things never are: the chatter of a working printer,
   * and a child's name.
   */

  /** The tracer the module handed the library with its last request for paired devices. */
  async function tracer(): Promise<Tracer> {
    const calls = await pairedDevicesCalls();
    const options = calls.at(-1)?.[0] as { diagnostics?: Tracer } | undefined;
    if (!options?.diagnostics) throw new Error('the library was given nothing to narrate through');
    return options.diagnostics;
  }

  it('hands the library a tracer and keeps what it says, minus a label going out', async () => {
    usb.paired = [makeDevice()];
    configured();
    const printing = await load();
    await printing.ready();

    const narrate = await tracer();
    narrate.event('transport', 'write-chunk', { at: 0, size: 16384 });
    narrate.event('transport', 'disconnect', {
      during: 'read',
      error: 'NetworkError: A transfer error has occurred.',
    });

    const names = printing.printerLog().map((entry) => `${entry.category} ${entry.name}`);
    expect(names).not.toContain('transport write-chunk');
    expect(printing.printerLog().at(-1)).toMatchObject({
      category: 'transport',
      name: 'disconnect',
      data: { during: 'read', error: 'NetworkError: A transfer error has occurred.' },
    });
  });

  it('records a failed reopen with the browser’s own name for the failure', async () => {
    // `describe()` cannot use a DOMException's name — its `code` is a number and
    // the switch wants the library's strings — but the record can, and the
    // name is the whole diagnosis: a transfer error on a device still present
    // reads differently from a device that has gone.
    configured();
    const printing = await load();
    await printing.ready();
    (await pairedDevices()).mockRejectedValueOnce(
      Object.assign(new Error('A transfer error has occurred.'), { name: 'NetworkError' }),
    );

    usb.watchers?.connect();
    await vi.waitFor(() => expect(printing.currentState().kind).toBe('trouble'));

    expect(printing.printerLog()).toContainEqual(
      expect.objectContaining({
        category: 'kiosk',
        name: 'open-failed',
        data: expect.objectContaining({
          cause: 'usb-connect',
          error: 'NetworkError',
          message: 'A transfer error has occurred.',
        }),
      }),
    );
  });

  it('says which state the screens were told, and why', async () => {
    const device = makeDevice();
    usb.paired = [device];
    configured();
    const printing = await load();
    await printing.ready();

    usb.paired = [];
    device.emit('disconnect');
    await tick(printing.RECOVERY_GRACE_MS);

    const states = printing.printerLog().filter((entry) => entry.category === 'state');
    expect(states.map((entry) => [entry.name, entry.data?.cause])).toEqual([
      ['ready', 'boot'],
      ['trouble', 'transport-lost'],
    ]);
  });

  it('does not write down a state that merely repeated itself', async () => {
    // `ready()` runs again on every printer-screen exit, and each run republishes
    // `ready` for an open printer. A record of heartbeats is not a record.
    usb.paired = [makeDevice()];
    configured();
    const printing = await load();

    await printing.ready();
    await printing.ready();

    expect(printing.printerLog().filter((entry) => entry.category === 'state')).toHaveLength(1);
  });

  it('writes down which device the browser said went away, without its serial', async () => {
    usb.paired = [makeDevice()];
    configured();
    const printing = await load();
    await printing.ready();

    usb.watchers?.disconnect({
      vendorId: 1273,
      productId: 8347,
      serialNumber: SERIAL,
      productName: 'QL-810W',
    });

    const entry = printing.printerLog().find((row) => row.category === 'usb' && row.name === 'disconnect');
    expect(entry?.data).toEqual({
      hasSerial: true,
      vendorId: 1273,
      productId: 8347,
      productName: 'QL-810W',
      ours: true,
    });
    expect(printing.printerLogText()).not.toContain(SERIAL);
  });

  it('knows another Brother device from its own', async () => {
    usb.paired = [makeDevice()];
    configured();
    const printing = await load();
    await printing.ready();

    usb.watchers?.disconnect({ vendorId: 1273, productId: 8200, serialNumber: 'other' });

    const entry = printing.printerLog().find((row) => row.category === 'usb' && row.name === 'disconnect');
    expect(entry?.data).toMatchObject({ ours: false });
  });

  it('keeps the record across a reload', async () => {
    configured();
    const before = await load();
    await before.ready();
    expect(before.printerLog().some((entry) => entry.name === 'ready')).toBe(true);

    const after = await load();

    expect(after.printerLog().some((entry) => entry.name === 'ready')).toBe(true);
  });

  it('never writes down a child’s name', async () => {
    const printing = await load();
    const job = {
      studentId: 'pco_1',
      name: 'Ada Nkemelu',
      template: TEMPLATE,
      values: { firstName: 'Ada' },
    };

    queue.options.onFailure?.({ code: 'printer-error', errors: [{ message: 'Out of labels.' }] }, job);
    queue.options.onDropped?.('stale', job);

    expect(printing.printerLogText()).toContain('label-failed');
    expect(printing.printerLogText()).toContain('label-stale');
    expect(printing.printerLogText()).not.toContain('Ada');
  });
});

describe('recovering without a human', () => {
  /*
   * The library's `disconnect` means "the reader loop's transfer was
   * rejected". A printer that left the bus does that; so does one still there
   * behind one failed transfer in the millions an evening sends, which used to
   * be shown as "unplugged" and left there until somebody re-paired it — the
   * next label would have fixed it silently. Now the kiosk waits a moment for
   * the browser to say the device went, asks what is still listed, and reopens
   * a printer that is there.
   */

  /** A printer whose reader loop just reported the device gone. */
  async function lost() {
    const device = makeDevice();
    usb.paired = [device];
    configured();
    const printing = await load();
    await printing.ready();
    const seen: string[] = [];
    printing.subscribe((state) => seen.push(state.kind));
    device.emit('disconnect');
    return { device, printing, seen };
  }

  it('still recovers after a reopen that found the printer already open', async () => {
    /* `ready()` is called again whenever the shell re-reads the config — after
       a pairing, after a roll change — and the printer is open by then, so the
       reopen takes its shortcut. That shortcut used to leave the "in flight"
       marker holding a finished promise, and every reopen after it — the
       recovery ladder's included — returned that promise and did nothing. */
    const device = makeDevice();
    usb.paired = [device];
    configured();
    const printing = await load();
    await printing.ready();
    await printing.ready();
    expect(device.open).toHaveBeenCalledTimes(1);

    device.emit('disconnect');
    await tick(printing.RECOVERY_GRACE_MS);

    expect(device.open).toHaveBeenCalledTimes(2);
    expect(printing.currentState()).toMatchObject({ kind: 'ready' });
  });

  it('owes no name tag for a label that died while it was looking', async () => {
    /* The label that failed with the transport is the recovery's to explain,
       and while it is looking the state stays `ready` — so the parent standing
       at the glass still has their own ten-minute hold, and this sticker is
       theirs to print rather than a debt for staff. See `../owed.ts`. */
    const { printing } = await lost();

    queue.options.onFailure?.(
      { code: 'disconnected' },
      { studentId: 'pco_1', name: 'Ada', template: TEMPLATE, values: {} },
    );

    expect(printing.currentState().kind).toBe('ready');
    expect(printing.owedLabels()).toEqual([]);
  });

  it('waits before asking whether the printer is still there', async () => {
    const { printing } = await lost();
    const listed = await listedDevices();

    await vi.advanceTimersByTimeAsync(printing.RECOVERY_GRACE_MS - 1);
    expect(listed.mock.calls).toHaveLength(0);
    expect(printing.currentState().kind).toBe('ready');

    await tick(1);
    expect(listed.mock.calls).toHaveLength(1);
  });

  it('reopens a printer the browser still lists, without a word to the screen', async () => {
    const { device, printing, seen } = await lost();

    await tick(printing.RECOVERY_GRACE_MS);

    expect(device.close).toHaveBeenCalled();
    expect(device.open).toHaveBeenCalledTimes(2);
    expect(printing.currentState()).toMatchObject({ kind: 'ready' });
    expect(seen).not.toContain('trouble');
  });

  it('says unplugged only when the browser no longer lists the printer', async () => {
    const { device, printing } = await lost();
    usb.paired = [];

    await tick(printing.RECOVERY_GRACE_MS);

    expect(printing.currentState()).toEqual({
      kind: 'trouble',
      message: { key: 'troubleUnplugged' },
      advice: { key: 'advicePlugBackIn' },
    });
    expect(device.close).toHaveBeenCalled();
    await expect(printing.checkPrinter()).resolves.toBeNull();

    // And it comes back the way it always did: with the connect event.
    const returned = makeDevice();
    usb.paired = [returned];
    usb.watchers?.connect(returned.device);
    await vi.waitFor(() => expect(printing.currentState().kind).toBe('ready'));
  });

  it('keeps trying with backoff, and only the second failure is shown', async () => {
    const { device, printing } = await lost();
    device.open.mockRejectedValue(
      Object.assign(new Error('held'), { code: 'claim-failed', platformHint: 'Close the other tab.' }),
    );

    // The first attempt is immediate and silent.
    await tick(printing.RECOVERY_GRACE_MS);
    expect(device.open).toHaveBeenCalledTimes(2);
    expect(printing.currentState().kind).toBe('ready');

    // The second is the one that gets to colour the screen, with the real error.
    await tick(1_000);
    expect(device.open).toHaveBeenCalledTimes(3);
    expect(printing.currentState()).toEqual({
      kind: 'trouble',
      message: { key: 'troubleHeld' },
      advice: { text: 'Close the other tab.' },
    });

    await tick(5_000);
    expect(device.open).toHaveBeenCalledTimes(4);
    await tick(30_000);
    expect(device.open).toHaveBeenCalledTimes(5);
    await tick(60_000);
    expect(device.open).toHaveBeenCalledTimes(6);
    await tick(60_000);
    expect(device.open).toHaveBeenCalledTimes(7);

    // The other tab lets go.
    device.open.mockImplementation(async function (this: { opened: boolean }) {
      this.opened = true;
    });
    await tick(60_000);
    expect(printing.currentState()).toMatchObject({ kind: 'ready' });

    await tick(600_000);
    expect(device.open).toHaveBeenCalledTimes(8);
  });

  it('stops trying once the connect event has done the job', async () => {
    const { device, printing } = await lost();
    device.open.mockRejectedValue({ code: 'claim-failed' });
    await tick(printing.RECOVERY_GRACE_MS + 1_000);
    expect(printing.currentState().kind).toBe('trouble');

    const replacement = makeDevice();
    usb.paired = [replacement];
    usb.watchers?.connect(replacement.device);
    await vi.waitFor(() => expect(printing.currentState().kind).toBe('ready'));
    const asked = (await pairedDevicesCalls()).length;

    await tick(600_000);

    expect((await pairedDevicesCalls()).length).toBe(asked);
  });

  it('lets a label reopen it at once rather than waiting for the timer', async () => {
    const { device, printing } = await lost();

    await queue.options.send({ job: new Uint8Array(4), pageCount: 1 });

    expect(device.sendRaw).toHaveBeenCalled();
    expect(printing.currentState()).toMatchObject({ kind: 'ready' });
    const asked = (await pairedDevicesCalls()).length;
    await tick(printing.RECOVERY_GRACE_MS + 60_000);
    expect((await pairedDevicesCalls()).length).toBe(asked);
  });

  it('ignores a disconnect from a printer it had already let go of', async () => {
    const first = makeDevice();
    usb.paired = [first];
    configured();
    const printing = await load();
    await printing.ready();
    usb.request = () => ({
      productName: 'QL-810W',
      vendorId: 1273,
      productId: 8347,
      serialNumber: 'another',
    });
    await printing.pairPrinter({ model: 'QL-810W', label: '62x29' });
    const listed = await listedDevices();

    first.emit('disconnect');
    await tick(printing.RECOVERY_GRACE_MS);

    expect(listed.mock.calls).toHaveLength(0);
    expect(printing.currentState().kind).toBe('ready');
    expect(said(printing).some((line) => line.startsWith('kiosk transport-lost'))).toBe(false);
  });

  it('does not blame an unplug for a label that died with the transport', async () => {
    // The label failed because the transport did; the recovery is about to
    // decide whether the printer left or merely dropped a transfer, and
    // "unplugged" painted here would answer before it has looked.
    const { printing } = await lost();

    queue.options.onFailure?.(
      { code: 'disconnected' },
      { studentId: 'pco_1', name: 'Ada', template: TEMPLATE, values: {} },
    );

    expect(printing.currentState().kind).toBe('ready');
    expect(printing.printerLogText()).toContain('label-failed');
  });
});

describe('the browser’s own disconnect', () => {
  it('closes and says unplugged when it is this kiosk’s printer', async () => {
    const device = makeDevice();
    usb.paired = [device];
    configured();
    const printing = await load();
    await printing.ready();

    usb.watchers?.disconnect(device.device);

    expect(device.close).toHaveBeenCalled();
    expect(printing.currentState()).toEqual({
      kind: 'trouble',
      message: { key: 'troubleUnplugged' },
      advice: { key: 'advicePlugBackIn' },
    });
  });

  it('ignores another Brother device going away', async () => {
    // The library filters these to Brother devices, not to this one.
    const device = makeDevice();
    usb.paired = [device];
    configured();
    const printing = await load();
    await printing.ready();

    usb.watchers?.disconnect({ vendorId: 1273, productId: 8200, serialNumber: 'another' });

    expect(device.close).not.toHaveBeenCalled();
    expect(printing.currentState()).toMatchObject({ kind: 'ready' });
  });

  it('settles a recovery that was still waiting to decide', async () => {
    const device = makeDevice();
    usb.paired = [device];
    configured();
    const printing = await load();
    await printing.ready();
    device.emit('disconnect');

    usb.watchers?.disconnect(device.device);
    const listed = await listedDevices();
    await tick(printing.RECOVERY_GRACE_MS + 1_000);

    expect(listed.mock.calls).toHaveLength(0);
    expect(printing.currentState().kind).toBe('trouble');
  });
});

describe('waking up', () => {
  /*
   * A tablet switched away from, locked, or frozen by the platform comes back
   * to the same page with the same transport, and the transport may not have
   * survived — and a device that left while the page was frozen fired its
   * events into a page that was not listening.
   */
  it('reopens on a wake when the printer is not open', async () => {
    const device = makeDevice();
    usb.paired = [device];
    configured();
    const printing = await load();
    await printing.ready();
    device.opened = false;

    document.dispatchEvent(new Event('visibilitychange'));

    await vi.waitFor(() => expect(device.open).toHaveBeenCalledTimes(2));
    expect(printing.currentState()).toMatchObject({ kind: 'ready' });
  });

  it('lets go on a wake when the printer is no longer listed', async () => {
    const device = makeDevice();
    usb.paired = [device];
    configured();
    const printing = await load();
    await printing.ready();
    usb.paired = [];

    window.dispatchEvent(new Event('pageshow'));

    await vi.waitFor(() => expect(printing.currentState().kind).toBe('trouble'));
    expect(device.close).toHaveBeenCalled();
  });

  it('leaves an open, listed printer alone', async () => {
    const device = makeDevice();
    usb.paired = [device];
    configured();
    const printing = await load();
    await printing.ready();

    document.dispatchEvent(new Event('resume'));
    await settle();

    expect(device.open).toHaveBeenCalledTimes(1);
    expect(device.close).not.toHaveBeenCalled();
  });

  it('does nothing while hidden', async () => {
    const device = makeDevice();
    usb.paired = [device];
    configured();
    const printing = await load();
    await printing.ready();
    device.opened = false;
    visibility('hidden');

    document.dispatchEvent(new Event('visibilitychange'));
    await settle();

    expect(device.open).toHaveBeenCalledTimes(1);
  });

  it('closes the printer when the page goes away, with the record on the device', async () => {
    const device = makeDevice();
    usb.paired = [device];
    configured();
    const printing = await load();
    await printing.ready();

    window.dispatchEvent(new Event('pagehide'));
    await settle();

    expect(device.close).toHaveBeenCalled();
    await expect(printing.checkPrinter()).resolves.toBeNull();
    const stored = JSON.parse(window.localStorage.getItem(KIOSK_KEYS.printerLog) ?? 'null') as {
      entries: { category: string; name: string }[];
    };
    const names = stored.entries.map((entry) => `${entry.category} ${entry.name}`);
    expect(names).toContain('page pagehide');
    expect(names).toContain('kiosk close');
  });

  it('lets go even when the close hangs', async () => {
    const device = makeDevice();
    usb.paired = [device];
    configured();
    const printing = await load();
    await printing.ready();
    device.close.mockImplementation(() => new Promise(() => {}));

    let done = false;
    void printing.closePrinter('reload').then(() => {
      done = true;
    });
    await tick(printing.CLOSE_CAP_MS);

    expect(done).toBe(true);
  });
});

describe('looking for the printer at boot', () => {
  /*
   * A printer still enumerating after the nightly reload, or after the tablet
   * woke, is not listed on the first look. Settling on "not connected" at once
   * — in the same words as a kiosk nobody set up — is what used to send a
   * volunteer to the chooser for a printer that turned up two seconds later.
   */
  it('keeps looking for about ten seconds before settling', async () => {
    configured();
    const printing = await load();

    await printing.ready();
    expect(printing.currentState()).toEqual({ kind: 'unpaired', searching: true });
    expect((await pairedDevicesCalls()).length).toBe(1);

    await tick(2_000);
    expect((await pairedDevicesCalls()).length).toBe(2);
    await tick(3_000);
    expect((await pairedDevicesCalls()).length).toBe(3);
    expect(printing.currentState()).toEqual({ kind: 'unpaired', searching: true });

    await tick(5_000);
    expect((await pairedDevicesCalls()).length).toBe(4);
    expect(printing.currentState()).toEqual({ kind: 'unpaired', searching: false });

    await tick(600_000);
    expect((await pairedDevicesCalls()).length).toBe(4);
  });

  it('finds a printer that turned up late', async () => {
    configured();
    const printing = await load();
    await printing.ready();
    const device = makeDevice();
    usb.paired = [device];

    await tick(2_000);

    expect(printing.currentState()).toMatchObject({ kind: 'ready' });
    await tick(600_000);
    expect(device.open).toHaveBeenCalledTimes(1);
  });

  it('starts over rather than doubling up when ready() runs again', async () => {
    // `ready()` runs again on every printer-screen exit.
    configured();
    const printing = await load();

    await printing.ready();
    await printing.ready();
    await tick(10_000);

    expect((await pairedDevicesCalls()).length).toBe(2 + 3);
  });

  it('says out loud what the last look ran into', async () => {
    configured();
    const printing = await load();
    await printing.ready();
    (await pairedDevices()).mockRejectedValue({ code: 'claim-failed', platformHint: 'Close it.' });

    await tick(5_000);
    expect(printing.currentState()).toEqual({ kind: 'unpaired', searching: true });

    await tick(5_000);
    expect(printing.currentState()).toEqual({
      kind: 'trouble',
      message: { key: 'troubleHeld' },
      advice: { text: 'Close it.' },
    });
  });
});

describe('checking a busy printer', () => {
  it('waits for the queue to drain before asking', async () => {
    const device = makeDevice();
    usb.paired = [device];
    configured();
    const printing = await load();
    await printing.ready();
    let release: () => void = () => {};
    queue.idle.mockImplementation(
      () =>
        new Promise<void>((resolve) => {
          release = resolve;
        }),
    );

    const checking = printing.checkPrinter();
    await settle();
    expect(device.queryStatus).not.toHaveBeenCalled();

    release();
    await checking;
    expect(device.queryStatus).toHaveBeenCalled();
  });
});

describe('what the record says, exactly', () => {
  /*
   * The record is only worth having if a line in it means one thing. These pin
   * the lines themselves — category, event, every key and value — scenario by
   * scenario, so a renamed event or a dropped field is a failing test rather
   * than a puzzle on a Sunday.
   */
  const BOOT = [
    'kiosk ready model="QL-810W" label="62x29" connection="usb" discarded=false',
    'usb devices cause="boot" count=1 hasSerial=true vendorId=1273 productId=8347',
    'state ready cause="boot"',
  ];

  async function booted() {
    const device = makeDevice();
    usb.paired = [device];
    configured();
    const printing = await load();
    await printing.ready();
    return { device, printing };
  }

  it('boot, with a printer', async () => {
    const { printing } = await booted();

    expect(said(printing)).toEqual(BOOT);
  });

  it('a kiosk nobody set up, and a browser that cannot', async () => {
    // Idle was the state before boot, so a boot that stays idle is not a change
    // and writes nothing down — the record is transitions, not heartbeats.
    const idle = await load();
    await idle.ready();
    expect(said(idle)).toEqual([]);

    configured();
    usb.supported = false;
    const unsupported = await load();
    await unsupported.ready();
    expect(said(unsupported)).toEqual(['state unsupported cause="boot"']);
  });

  describe('a printer the tablet policy granted, that nobody here set up', () => {
    /*
     * The managed-tablet case. `WebUsbAllowDevicesForUrls` grants the printer to
     * this origin, so `getDevices()` answers on a kiosk that has never been
     * through a chooser and has no stored config. Before this existed, `ready`
     * read the absent config and returned idle without asking the bus, and the
     * pre-grant was invisible to the one kiosk it was set up for.
     */

    it('adopts it, and writes down what it had to guess', async () => {
      tables.models = ['QL-800', 'QL-810W', 'QL-820NWB'];
      const device = makeDevice();
      device.device.productName = 'Brother QL-820NWB';
      usb.paired = [device];
      // No `configured()`. That is the whole point.
      const printing = await load();
      const state = await printing.ready();

      expect(state.kind).toBe('ready');
      expect(JSON.parse(window.localStorage.getItem(KIOSK_KEYS.printer) ?? 'null')).toEqual({
        model: 'QL-820NWB',
        label: DEFAULT_PRINTER_LABEL,
        // The roll was never read. The chooser's strip reads this and colours
        // the printer amber rather than claiming a media size it invented.
        guessed: true,
        // And the provenance, which is what the printer screen's `setByPolicy`
        // is drawn from. It used to be set on the config in memory and dropped
        // by the writer, so the sentence appeared on the boot that adopted the
        // printer and on no boot after it.
        viaPolicy: true,
      });
      // The record names the grant, so a volunteer reading the printer screen's
      // log can tell a printer the policy handed over from one somebody paired.
      expect(said(printing)[0]).toBe(
        'kiosk policy-grant hasSerial=true vendorId=1273 productId=8347 ' +
          'productName="Brother QL-820NWB"',
      );
    });

    it('falls back to the default model when the bus offers no name', async () => {
      const device = makeDevice();
      device.device.productName = null;
      usb.paired = [device];
      const printing = await load();
      await printing.ready();

      expect(JSON.parse(window.localStorage.getItem(KIOSK_KEYS.printer) ?? 'null')).toMatchObject({
        model: DEFAULT_PRINTER_MODEL,
      });
    });

    it('leaves an unmanaged kiosk exactly as it was', async () => {
      // The common case, and the one that must not change: nothing granted,
      // nothing configured, nothing written, no state transition to report.
      usb.paired = [];
      const printing = await load();
      const state = await printing.ready();

      expect(state.kind).toBe('idle');
      expect(window.localStorage.getItem(KIOSK_KEYS.printer)).toBeNull();
      expect(said(printing)).toEqual([]);
    });

    it('does not ask a browser that has no bus to answer', async () => {
      usb.supported = false;
      usb.paired = [makeDevice()];
      const printing = await load();
      const state = await printing.ready();

      expect(state.kind).toBe('idle');
      expect(window.localStorage.getItem(KIOSK_KEYS.printer)).toBeNull();
    });

    it('treats a bus that will not answer as no printer, not as a crash', async () => {
      const printing = await load();
      (await pairedDevices()).mockRejectedValueOnce(new Error('bus busy'));
      await expect(printing.ready()).resolves.toMatchObject({ kind: 'idle' });

      expect(window.localStorage.getItem(KIOSK_KEYS.printer)).toBeNull();
      expect(said(printing).join('\n')).toContain('policy-grant-failed');
    });
  });

  describe('forgetPrinter: handing the evidence back', () => {
    /*
     * `adoptPolicyGrant` can only ever fire on a kiosk with no stored config,
     * because "a printer is granted here and nobody set one up" is the only
     * evidence a page can have that the grant came from the tablet: the browser
     * returns the same device whether it was policy or a chooser, and exposes
     * no provenance for a USB permission. A tablet paired by hand has spent
     * that evidence for good, and the policy it is now carrying is invisible to
     * the kiosk — which is the state a real one is in by the time anybody gets
     * round to staging it. This is the way back.
     */

    it('lets a hand-paired kiosk adopt by policy after all', async () => {
      const { printing } = await booted();
      expect(printing.readPrinterConfig()).toEqual({ model: 'QL-810W', label: '62x29' });

      const next = await printing.forgetPrinter();

      expect(next).toEqual({
        model: DEFAULT_PRINTER_MODEL,
        label: DEFAULT_PRINTER_LABEL,
        guessed: true,
        viaPolicy: true,
      });
      // And on the store, not merely in hand: the sentence this exists to put
      // on the screen is read from a config that has to survive the reload.
      expect(printing.readPrinterConfig()).toMatchObject({ viaPolicy: true });
    });

    it('comes back with nothing when the tablet hands nothing over', async () => {
      const { printing } = await booted();
      usb.paired = [];

      await expect(printing.forgetPrinter()).resolves.toBeNull();

      expect(window.localStorage.getItem(KIOSK_KEYS.printer)).toBeNull();
      expect(printing.currentState().kind).toBe('idle');
    });

    it('writes both halves down, so the log tells a pass from a fail', async () => {
      const { printing } = await booted();
      await printing.forgetPrinter();

      const record = said(printing).join('\n');
      expect(record).toContain('kiosk forget');
      expect(record).toContain('kiosk policy-grant');
      // The cause is the word, so the record says which press this was — a
      // volunteer asking whether the printer is back, or staff asking whether
      // the tablet policy took.
      expect(record).toContain('cause="re-adopt"');
    });

    it('is safe on a kiosk that never had a printer at all', async () => {
      const printing = await load();
      await printing.ready();
      usb.paired = [makeDevice()];

      await expect(printing.forgetPrinter()).resolves.toMatchObject({ viaPolicy: true });
    });

    it('lets go of the printer it was holding before asking again', async () => {
      const { device, printing } = await booted();
      expect(device.opened).toBe(true);

      await printing.forgetPrinter();

      // Closed and reopened rather than carried across: the config it was
      // opened for is gone by then, and a transport outliving its config is
      // how a kiosk ends up printing at the model it used to have.
      expect(device.close).toHaveBeenCalled();
    });
  });

  it('boot, with nothing listed, and the search that follows', async () => {
    configured();
    const printing = await load();
    const seen: string[] = [];
    printing.subscribe((state) => seen.push(`${state.kind}${'searching' in state ? `:${state.searching}` : ''}`));

    await printing.ready();
    expect(said(printing)).toEqual([
      'kiosk ready model="QL-810W" label="62x29" connection="usb" discarded=false',
      'usb devices cause="boot" count=0',
      'state unpaired cause="boot"',
    ]);

    await tick(2_000);
    await tick(3_000);
    await tick(5_000);
    expect(said(printing).slice(3)).toEqual([
      'usb devices cause="boot-retry" count=0',
      'usb devices cause="boot-retry" count=0',
      'usb devices cause="boot-settled" count=0',
      'state unpaired cause="boot-settled"',
    ]);
    // The early looks are silent; only the first word and the last are published.
    expect(seen).toEqual(['idle', 'unpaired:true', 'unpaired:false']);
  });

  it('a transport lost with the printer still listed', async () => {
    const { device, printing } = await booted();

    device.emit('disconnect');
    await tick(printing.RECOVERY_GRACE_MS);

    expect(said(printing).slice(3)).toEqual([
      'kiosk transport-lost hasSerial=true vendorId=1273 productId=8347',
      'usb devices cause="transport-lost" count=1 present=true same=true',
      'kiosk recovery attempt=0',
      'usb devices cause="recovery" count=1 hasSerial=true vendorId=1273 productId=8347',
    ]);
  });

  it('a transport lost with the printer gone', async () => {
    const { device, printing } = await booted();
    usb.paired = [];

    device.emit('disconnect');
    await tick(printing.RECOVERY_GRACE_MS);

    expect(said(printing).slice(3)).toEqual([
      'kiosk transport-lost hasSerial=true vendorId=1273 productId=8347',
      'usb devices cause="transport-lost" count=0 present=false same=false',
      'state trouble cause="transport-lost" message="troubleUnplugged"',
    ]);
  });

  it('a device list that could not be read during a recovery', async () => {
    const { device, printing } = await booted();
    (await listedDevices()).mockRejectedValueOnce(new Error('bus down'));

    device.emit('disconnect');
    await tick(printing.RECOVERY_GRACE_MS);

    // Without a list there is no verdict, so the attempt is made anyway.
    expect(said(printing).slice(3)).toEqual([
      'kiosk transport-lost hasSerial=true vendorId=1273 productId=8347',
      'kiosk devices-failed cause="transport-lost" error="Error" message="bus down"',
      'kiosk recovery attempt=0',
      'usb devices cause="recovery" count=1 hasSerial=true vendorId=1273 productId=8347',
    ]);
    expect(printing.currentState()).toMatchObject({ kind: 'ready' });
  });

  it('the browser saying the printer went, and came back', async () => {
    const { device, printing } = await booted();

    usb.watchers?.disconnect(device.device);
    const returned = makeDevice();
    usb.paired = [returned];
    usb.watchers?.connect(returned.device);
    await vi.waitFor(() => expect(printing.currentState().kind).toBe('ready'));

    expect(said(printing).slice(3)).toEqual([
      'usb disconnect hasSerial=true vendorId=1273 productId=8347 ours=true',
      'state trouble cause="usb-disconnect" message="troubleUnplugged"',
      'usb connect hasSerial=true vendorId=1273 productId=8347',
      'usb devices cause="usb-connect" count=1 hasSerial=true vendorId=1273 productId=8347',
      'state ready cause="usb-connect"',
    ]);
  });

  it('pairing, a chooser dismissed, and a chooser that threw', async () => {
    tables.models = ['QL-800', 'QL-810W', 'QL-1110NWB'];
    usb.request = () => ({ productName: 'Brother QL-1110NWB' });
    const paired = await load();
    await paired.pairPrinter({ model: 'QL-810W', label: '62x29' });
    expect(said(paired)).toEqual([
      'kiosk pair hasSerial=false productName="Brother QL-1110NWB"',
      'state ready cause="pair"',
    ]);

    // The record persists, so each fresh module below starts from a wiped device.
    usb.request = null;
    window.localStorage.clear();
    const dismissed = await load();
    await dismissed.pairPrinter({ model: 'QL-810W', label: '62x29' });
    expect(said(dismissed)).toEqual(['kiosk pair-cancelled']);

    usb.request = () => {
      throw Object.assign(new Error('nope'), { code: 'claim-failed', platformHint: 'Close it.' });
    };
    window.localStorage.clear();
    const failed = await load();
    await failed.pairPrinter({ model: 'QL-810W', label: '62x29' });
    expect(said(failed)).toEqual([
      'kiosk pair-failed error="Error" code="claim-failed" message="nope"',
      'state trouble cause="pair-failed" message="troubleHeld"',
    ]);
  });

  it('a status read that failed', async () => {
    const device = makeDevice({
      queryStatus: vi.fn(async () => {
        throw Object.assign(new Error('timed out'), { code: 'status-timeout' });
      }),
    });
    usb.paired = [device];
    configured();
    const printing = await load();
    await printing.ready();

    await printing.checkPrinter();

    expect(said(printing).slice(3)).toEqual([
      'kiosk status-failed error="Error" code="status-timeout" message="timed out"',
      'state trouble cause="status-failed" message="troubleUnresponsive"',
    ]);
  });

  it('a label that failed, one that was skipped, and one that came out of the trouble', async () => {
    const { device, printing } = await booted();

    queue.options.onFailure?.({ code: 'printer-error', errors: [{ message: 'Out of labels.' }] }, JOB);
    queue.options.onDropped?.('stale', JOB);
    await queue.options.send(LABEL);

    expect(device.sendRaw).toHaveBeenCalled();
    expect(said(printing).slice(3)).toEqual([
      'kiosk label-failed code="printer-error"',
      'state trouble cause="label-failed" message="Out of labels."',
      'kiosk label-stale',
      'state trouble cause="label-stale" message="troubleStale"',
      'state ready cause="label-printed"',
    ]);
  });

  it('a label that reopened the printer on its way out', async () => {
    configured();
    const printing = await load();
    await printing.ready();
    const device = makeDevice();
    usb.paired = [device];

    await queue.options.send(LABEL);

    expect(said(printing).slice(3)).toEqual([
      'usb devices cause="label" count=1 hasSerial=true vendorId=1273 productId=8347',
      'state ready cause="label"',
    ]);
  });

  it('the media changed without re-pairing', async () => {
    const { printing } = await booted();

    await printing.configure({ model: 'QL-810W', label: '62' });

    expect(said(printing).slice(3)).toEqual(['kiosk configure model="QL-810W" label="62"']);
  });

  it('the page coming and going', async () => {
    const { device, printing } = await booted();

    document.dispatchEvent(new Event('visibilitychange'));
    await settle();
    const shown = new Event('pageshow');
    Object.defineProperty(shown, 'persisted', { value: true });
    window.dispatchEvent(shown);
    await settle();
    document.dispatchEvent(new Event('freeze'));
    document.dispatchEvent(new Event('resume'));
    await settle();
    window.dispatchEvent(new Event('pagehide'));
    await settle();

    expect(device.close).toHaveBeenCalledTimes(1);
    expect(said(printing).slice(3)).toEqual([
      'page visibilitychange visible=true',
      'usb devices cause="wake:visibilitychange" count=1 present=true',
      'page pageshow persisted=true',
      'usb devices cause="wake:pageshow" count=1 present=true',
      'page freeze',
      'page resume',
      'usb devices cause="wake:resume" count=1 present=true',
      'page pagehide',
      'kiosk close cause="pagehide" opened=true',
    ]);
  });

  it('a wake that could not read the device list keeps the printer', async () => {
    const { device, printing } = await booted();
    (await listedDevices()).mockRejectedValueOnce(new Error('bus down'));

    window.dispatchEvent(new Event('pageshow'));
    await settle();

    expect(device.close).not.toHaveBeenCalled();
    expect(said(printing).slice(3)).toEqual([
      'page pageshow',
      'kiosk devices-failed cause="wake:pageshow" error="Error" message="bus down"',
    ]);
  });

  it('closing with nothing held', async () => {
    configured();
    const printing = await load();
    await printing.ready();

    await printing.closePrinter('reload');

    expect(said(printing).at(-1)).toBe('kiosk close cause="reload" opened=false');
  });

  it('an error with the browser’s own error inside it', async () => {
    configured();
    const printing = await load();
    await printing.ready();
    (await pairedDevices()).mockRejectedValueOnce(
      Object.assign(new Error('The printer was disconnected.'), {
        name: 'BrotherQLError',
        code: 'disconnected',
        cause: Object.assign(new Error('The device was disconnected.'), { name: 'NotFoundError' }),
      }),
    );

    usb.watchers?.connect();
    await vi.waitFor(() => expect(printing.currentState().kind).toBe('trouble'));

    expect(said(printing).slice(3)).toEqual([
      'usb connect',
      'kiosk open-failed cause="usb-connect" error="BrotherQLError" code="disconnected" message="The printer was disconnected." underlying="NotFoundError" underlyingMessage="The device was disconnected."',
      'state trouble cause="usb-connect" message="troubleUnplugged"',
    ]);
  });

  it('a device with less to say for itself', async () => {
    const { printing } = await booted();

    usb.watchers?.connect({ productName: 'QL-800' });
    await settle();
    usb.watchers?.connect({ vendorId: 1273, productId: 8347, serialNumber: '' });
    await settle();

    expect(said(printing).filter((line) => line.startsWith('usb connect'))).toEqual([
      'usb connect hasSerial=false productName="QL-800"',
      'usb connect hasSerial=false vendorId=1273 productId=8347',
    ]);
  });

  it('the same trouble twice is one line; a different trouble is another', async () => {
    const printing = await load();
    const failure = (message: string) => ({ code: 'printer-error', errors: [{ message }] });

    queue.options.onFailure?.(failure('Out of labels.'), JOB);
    queue.options.onFailure?.(failure('Out of labels.'), JOB);
    queue.options.onFailure?.(failure('The lid is open.'), JOB);

    expect(said(printing).filter((line) => line.startsWith('state'))).toEqual([
      'state trouble cause="label-failed" message="Out of labels."',
      'state trouble cause="label-failed" message="The lid is open."',
    ]);
  });
});

describe('which device is this kiosk’s', () => {
  async function holding(device = makeDevice()) {
    usb.paired = [device];
    configured();
    const printing = await load();
    await printing.ready();
    return { device, printing };
  }

  it('is decided by vendor, product and serial, not by name', async () => {
    const { device, printing } = await holding();

    usb.watchers?.disconnect({ vendorId: 1273, productId: 8347, serialNumber: 'another' });
    usb.watchers?.disconnect({ vendorId: 1273, productId: 8200, serialNumber: SERIAL });
    usb.watchers?.disconnect({ vendorId: 1000, productId: 8347, serialNumber: SERIAL });
    expect(device.close).not.toHaveBeenCalled();
    expect(printing.currentState()).toMatchObject({ kind: 'ready' });

    usb.watchers?.disconnect({
      vendorId: 1273,
      productId: 8347,
      serialNumber: SERIAL,
      productName: 'Anything',
    });
    expect(device.close).toHaveBeenCalled();

    expect(said(printing).filter((line) => line.startsWith('usb disconnect'))).toEqual([
      'usb disconnect hasSerial=true vendorId=1273 productId=8347 ours=false',
      'usb disconnect hasSerial=true vendorId=1273 productId=8200 ours=false',
      'usb disconnect hasSerial=true vendorId=1000 productId=8347 ours=false',
      'usb disconnect hasSerial=true vendorId=1273 productId=8347 productName="Anything" ours=true',
    ]);
  });

  it('matches a printer with no serial against one with none', async () => {
    const { device, printing } = await holding(
      makeDevice({ device: { vendorId: 1273, productId: 8347, serialNumber: null, productName: null } }),
    );

    usb.watchers?.disconnect({ vendorId: 1273, productId: 8347 });

    expect(said(printing).at(-2)).toBe('usb disconnect hasSerial=false vendorId=1273 productId=8347 ours=true');
    expect(device.close).toHaveBeenCalled();
  });

  it('takes a second disconnect with nothing held as its own, and only writes it down', async () => {
    const { device, printing } = await holding();

    usb.watchers?.disconnect(device.device);
    usb.watchers?.disconnect(device.device);

    expect(device.close).toHaveBeenCalledTimes(1);
    expect(said(printing).filter((line) => line.startsWith('usb disconnect'))).toHaveLength(2);
  });

  it('stays let go of once the browser says it went', async () => {
    const { device: first, printing } = await holding();
    usb.watchers?.disconnect(first.device);
    expect(first.close).toHaveBeenCalledTimes(1);

    const second = makeDevice();
    usb.paired = [second];
    usb.watchers?.connect(second.device);
    await vi.waitFor(() => expect(printing.currentState().kind).toBe('ready'));

    // Reopening does not close the one already let go of a second time.
    expect(first.close).toHaveBeenCalledTimes(1);
    expect(second.open).toHaveBeenCalled();
  });

  it('opens the configured model when more than one Brother device is paired', async () => {
    tables.models = ['QL-800', 'QL-810W'];
    const first = makeDevice({
      device: { vendorId: 1273, productId: 8347, serialNumber: 'one', productName: 'Brother QL-800' },
    });
    const second = makeDevice({
      device: { vendorId: 1273, productId: 8348, serialNumber: 'two', productName: 'Brother QL-810W' },
    });
    usb.paired = [first, second];
    configured('QL-810W');
    const printing = await load();

    await printing.ready();

    expect(second.open).toHaveBeenCalled();
    expect(first.open).not.toHaveBeenCalled();
    expect(said(printing)[1]).toBe(
      'usb devices cause="boot" count=2 hasSerial=true vendorId=1273 productId=8348 productName="Brother QL-810W"',
    );
  });
});

describe('the recovery, at its edges', () => {
  async function lost() {
    const device = makeDevice();
    usb.paired = [device];
    configured();
    const printing = await load();
    await printing.ready();
    device.emit('disconnect');
    return { device, printing };
  }

  it('does not restart the grace period for the same transport dying twice', async () => {
    const { device } = await lost();
    await vi.advanceTimersByTimeAsync(1_000);

    device.emit('disconnect');
    await vi.advanceTimersByTimeAsync(500);
    await settle();

    expect((await listedDevices()).mock.calls).toHaveLength(1);
  });

  it('has nothing to decide once a label has reopened a different printer', async () => {
    const { printing } = await lost();
    await vi.advanceTimersByTimeAsync(500);
    const second = makeDevice();
    usb.paired = [second];
    await queue.options.send(LABEL);

    await tick(printing.RECOVERY_GRACE_MS);

    expect(said(printing).some((line) => line.includes('cause="transport-lost"'))).toBe(false);
    expect(said(printing).some((line) => line.startsWith('kiosk recovery'))).toBe(false);
  });

  it('drops a verdict about a printer that was replaced while the list was being read', async () => {
    const { printing } = await lost();
    let resolveList: (devices: unknown[]) => void = () => {};
    (await listedDevices()).mockImplementationOnce(
      () =>
        new Promise<unknown[]>((resolve) => {
          resolveList = resolve;
        }),
    );
    await vi.advanceTimersByTimeAsync(printing.RECOVERY_GRACE_MS);
    await settle();
    const second = makeDevice();
    usb.paired = [second];
    await queue.options.send(LABEL);

    resolveList([second.device]);
    await tick(0);

    expect(said(printing).some((line) => line.includes('cause="transport-lost" count'))).toBe(false);
    expect(printing.currentState()).toMatchObject({ kind: 'ready' });
  });

  it('skips an attempt on a printer a label has reopened in the meantime', async () => {
    const { device, printing } = await lost();
    device.open.mockRejectedValue({ code: 'claim-failed' });
    await tick(printing.RECOVERY_GRACE_MS);
    expect(said(printing)).toContain('kiosk recovery attempt=0');
    const second = makeDevice();
    usb.paired = [second];
    await queue.options.send(LABEL);

    await tick(1_000);

    expect(said(printing)).not.toContain('kiosk recovery attempt=1');
  });

  it('is over once it has succeeded, so a label dying afterwards is an unplug again', async () => {
    const { printing } = await lost();
    await tick(printing.RECOVERY_GRACE_MS);
    expect(printing.currentState()).toMatchObject({ kind: 'ready' });

    queue.options.onFailure?.({ code: 'disconnected' }, JOB);

    expect(printing.currentState()).toMatchObject({
      message: { key: 'troubleUnplugged' },
    });
  });

  it('stops trying once the printer has left between the verdict and the attempt', async () => {
    const { printing } = await lost();
    let resolveList: (devices: unknown[]) => void = () => {};
    (await listedDevices()).mockImplementationOnce(
      () =>
        new Promise<unknown[]>((resolve) => {
          resolveList = resolve;
        }),
    );
    await vi.advanceTimersByTimeAsync(printing.RECOVERY_GRACE_MS);
    await settle();
    const stillListed = usb.paired.map((core) => (core as { device: unknown }).device);
    usb.paired = [];
    resolveList(stillListed);
    await tick(0);
    // The silent first attempt found nothing and said nothing.
    expect(printing.currentState()).toMatchObject({ kind: 'ready' });

    await tick(1_000);
    expect(printing.currentState()).toEqual({ kind: 'unpaired', searching: false });
    const asked = (await pairedDevicesCalls()).length;

    await tick(60_000);
    expect((await pairedDevicesCalls()).length).toBe(asked);
  });

  it('still shows a printer’s own complaint while it is deciding', async () => {
    const { printing } = await lost();

    queue.options.onFailure?.({ code: 'printer-error', errors: [{ message: 'Out of labels.' }] }, JOB);

    expect(printing.currentState()).toMatchObject({
      kind: 'trouble',
      message: { text: 'Out of labels.' },
    });
  });

  it('is cancelled by a connect event before it has decided', async () => {
    const { device, printing } = await lost();

    usb.watchers?.connect(device.device);
    await tick(printing.RECOVERY_GRACE_MS);

    expect(printing.currentState()).toMatchObject({ kind: 'ready' });
    expect(said(printing).some((line) => line.includes('cause="transport-lost"'))).toBe(false);
  });

  it('is cancelled by letting go of the printer', async () => {
    const { printing } = await lost();

    await printing.closePrinter('reload');
    await tick(printing.RECOVERY_GRACE_MS);

    expect((await listedDevices()).mock.calls).toHaveLength(0);
    expect(said(printing).at(-1)).toBe('kiosk close cause="reload" opened=false');
  });

  it('is cancelled by unwatch, along with the page listeners', async () => {
    const { printing } = await lost();

    printing.unwatch();
    await tick(printing.RECOVERY_GRACE_MS);
    const before = said(printing).length;
    document.dispatchEvent(new Event('visibilitychange'));
    window.dispatchEvent(new Event('pageshow'));
    window.dispatchEvent(new Event('pagehide'));
    document.dispatchEvent(new Event('freeze'));
    document.dispatchEvent(new Event('resume'));
    await settle();

    expect((await listedDevices()).mock.calls).toHaveLength(0);
    expect(said(printing)).toHaveLength(before);
    expect(usb.stopWatching).toBe(1);
  });
});

describe('the boot search, at its edges', () => {
  it('is ended by a connect event', async () => {
    configured();
    const printing = await load();
    await printing.ready();
    const device = makeDevice();
    usb.paired = [device];

    usb.watchers?.connect(device.device);
    await vi.waitFor(() => expect(printing.currentState().kind).toBe('ready'));
    const asked = (await pairedDevicesCalls()).length;
    await tick(10_000);

    expect((await pairedDevicesCalls()).length).toBe(asked);
  });

  it('is abandoned once a label has found the printer', async () => {
    configured();
    const printing = await load();
    await printing.ready();
    const seen: string[] = [];
    printing.subscribe((state) => seen.push(state.kind));
    const device = makeDevice();
    usb.paired = [device];
    await queue.options.send(LABEL);

    await tick(10_000);

    expect(seen).toEqual(['unpaired', 'ready']);
  });

  it('leaves no search behind once a printer was found at boot', async () => {
    const device = makeDevice();
    usb.paired = [device];
    configured();
    const printing = await load();
    await printing.ready();
    usb.paired = [];
    device.opened = false;

    const state = await printing.configure({ model: 'QL-810W', label: '62' });

    expect(state).toEqual({ kind: 'unpaired', searching: false });
  });
});

describe('asking the printer what it is, at its edges', () => {
  it('takes a model read off the printer at a check, not only at pairing', async () => {
    tables.models = ['QL-800', 'QL-810W'];
    const device = makeDevice({
      device: { vendorId: 1273, productId: 8347, serialNumber: SERIAL, productName: 'Brother QL-800' },
    });
    usb.paired = [device];
    configured('QL-810W', '62x29');
    const printing = await load();
    await printing.ready();

    const found = await printing.checkPrinter();

    expect(found?.config.model).toBe('QL-800');
    expect(said(printing)).toContain('kiosk configure model="QL-800" label="62x29"');
  });

  it('turns the tables refusing the model into trouble rather than a throw', async () => {
    const device = makeDevice();
    usb.paired = [device];
    configured();
    const printing = await load();
    await printing.ready();
    Object.defineProperty(tables, 'fits', {
      configurable: true,
      get() {
        throw Object.assign(new Error('no such model'), { code: 'unknown-model' });
      },
    });
    try {
      const found = await printing.checkPrinter();

      expect(found).toMatchObject({ matched: [] });
      expect(printing.currentState()).toEqual({
        kind: 'trouble',
        message: { key: 'troubleNotFound' },
        advice: null,
      });
      expect(said(printing).at(-1)).toBe(
        'state trouble cause="tables" message="troubleNotFound"',
      );
    } finally {
      Object.defineProperty(tables, 'fits', { configurable: true, writable: true, value: [] });
    }
  });
});

/* -------------------------------------------------------------------------- */
/* The print server                                                            */
/* -------------------------------------------------------------------------- */

/**
 * The second way to reach a printer: through the print server, over the
 * library's bridge client. What is under test is what the module decides —
 * which connection to make, on what terms, what to do when it fails, and what
 * a volunteer is told — not the protocol, which the library's own suite owns.
 * See docs/wifi-printing.md.
 */
describe('the print server', () => {
  const SERVER = { url: 'wss://print.church.example/ws', token: 'bql_kiosk', rev: 1700000000000 };
  const SHIPPING = { kind: 'server', printerId: 'p1', printerName: 'Shipping desk' } as const;

  function printServer(server: typeof SERVER | null = SERVER) {
    if (server) window.localStorage.setItem(KIOSK_KEYS.printServer, JSON.stringify(server));
    else window.localStorage.removeItem(KIOSK_KEYS.printServer);
  }

  function configuredForServer(model = 'QL-810W', label = '62x29') {
    window.localStorage.setItem(
      KIOSK_KEYS.printer,
      JSON.stringify({ model, label, connection: SHIPPING }),
    );
  }

  const LISTED = [
    { id: 'p1', name: 'Shipping desk', host: '10.0.0.5', port: 9100, model: 'QL-810W', statusMode: 'snmp', busy: false },
    { id: 'p2', name: 'Old QL-700', host: '10.0.0.6', port: 9100, statusMode: 'none', busy: false },
  ];

  it('opens the server’s printer on a lease, named for the server’s log, and never asks the bus', async () => {
    printServer();
    configuredForServer();
    const printing = await load();

    await printing.ready();

    expect(bridge.made).toHaveLength(1);
    expect(bridge.made[0]!.options).toMatchObject({
      url: SERVER.url,
      token: SERVER.token,
      printerId: 'p1',
      lease: { idleMs: printing.LEASE_IDLE_MS, busyTimeoutMs: printing.BUSY_WAIT_MS },
    });
    expect(bridge.made[0]!.options.clientName).toMatch(/^kiosk-[A-Za-z0-9_-]{8}$/);
    expect(printing.currentState()).toEqual({
      kind: 'ready',
      config: { model: 'QL-810W', label: '62x29', connection: SHIPPING },
    });
    expect(await pairedDevicesCalls()).toHaveLength(0);
  });

  it('needs no WebUSB', async () => {
    usb.supported = false;
    printServer();
    configuredForServer();
    const printing = await load();

    await printing.ready();

    expect(printing.currentState().kind).toBe('ready');
  });

  it('says which half failed', async () => {
    printServer();
    configuredForServer();
    const cases: [unknown, Printing.PrinterNoteKey, Printing.PrinterNoteKey | null][] = [
      [{ code: 'bridge', reason: 'connection' }, 'troublePrintServerUnreachable', 'advicePrintServer'],
      [{ code: 'bridge', reason: 'timeout' }, 'troublePrintServerUnreachable', 'advicePrintServer'],
      [{ code: 'bridge', reason: 'unauthorized' }, 'troublePrintServerRefusedKey', 'adviceKeyInSettings'],
      [{ code: 'bridge', reason: 'printer-busy' }, 'troublePrinterInUse', 'adviceTryAgain'],
      [{ code: 'bridge', reason: 'unknown-printer' }, 'troublePrinterNotOnServer', 'adviceCheckPrintServer'],
      [{ code: 'bridge', reason: 'connect-failed' }, 'troublePrintServerCannotReachPrinter', 'advicePrinterPowerWifi'],
      [{ code: 'disconnected' }, 'troublePrintServerLost', 'advicePrintServer'],
    ];
    for (const [error, message, advice] of cases) {
      bridge.openError = error;
      const printing = await load();
      await printing.ready();
      expect(printing.currentState(), JSON.stringify(error)).toEqual({
        kind: 'trouble',
        message: { key: message },
        advice: advice ? { key: advice } : null,
      });
    }
  });

  it('reads the server’s other refusals as the half they are', async () => {
    printServer();
    configuredForServer();
    const printing = await load();
    expect(printing.describeFailure({ code: 'bridge', reason: 'protocol' })).toEqual({
      message: { key: 'troublePrintServerUnreachable' },
      advice: { key: 'advicePrintServer' },
    });
    for (const reason of ['status-failed', 'status-unavailable', 'write-failed']) {
      expect(printing.describeFailure({ code: 'bridge', reason }), reason).toEqual({
        message: { key: 'troublePrintServerCannotReachPrinter' },
        advice: { key: 'advicePrinterPowerWifi' },
      });
    }
  });

  it('repeats what an unfamiliar refusal said, and says nothing more when it said nothing', async () => {
    printServer();
    configuredForServer();
    bridge.openError = Object.assign(new Error('Printer is on fire.'), { code: 'bridge', reason: 'something-new' });
    const printing = await load();

    await printing.ready();

    expect(printing.currentState()).toEqual({
      kind: 'trouble',
      message: { key: 'troublePrintServerProblem' },
      advice: { text: 'Printer is on fire.' },
    });
    expect(printing.describeFailure({ code: 'bridge', reason: 'something-new' })).toEqual({
      message: { key: 'troublePrintServerProblem' },
      advice: null,
    });
    expect(printing.describeFailure(Object.assign(new Error(''), { code: 'bridge', reason: 'x' })).advice).toBeNull();
    // And what the record says about the failed open.
    expect(said(printing)).toContain(
      'kiosk open-failed cause="boot" connection="server" error="Error" code="bridge" reason="something-new" message="Printer is on fire."',
    );
  });

  it('gives a server label thirty seconds for its confirmation, and a USB label the library’s own', async () => {
    printServer();
    configuredForServer();
    const printing = await load();
    await printing.ready();
    const core = cores.made.at(-1) as unknown as { sendRaw: ReturnType<typeof vi.fn> };

    await queue.options.send(LABEL);

    expect(core.sendRaw).toHaveBeenCalledWith(LABEL.job, {
      pageCount: 1,
      statusTimeoutMs: printing.SERVER_STATUS_TIMEOUT_MS,
    });
    expect(printing.SERVER_STATUS_TIMEOUT_MS).toBe(30_000);
  });

  it('refuses the rest of a batch outright once the server says the printer is out of reach', async () => {
    printServer();
    configuredForServer();
    const printing = await load();
    await printing.ready();
    const core = cores.made.at(-1) as unknown as { sendRaw: ReturnType<typeof vi.fn> };
    const outOfReach = Object.assign(new Error('Could not connect to 10.0.0.5:9100: EHOSTUNREACH.'), {
      code: 'bridge',
      reason: 'connect-failed',
    });
    core.sendRaw.mockRejectedValueOnce(outOfReach);

    // The first tag of the batch finds out; the next eight are told at once.
    await expect(queue.options.send(LABEL)).rejects.toBe(outOfReach);
    await expect(queue.options.send(LABEL)).rejects.toBe(outOfReach);
    await expect(queue.options.send(LABEL)).rejects.toBe(outOfReach);
    expect(core.sendRaw).toHaveBeenCalledTimes(1);
    expect(said(printing)).toContain('kiosk label-refused cause="unreachable"');
    // And worded as the server's failure to reach the printer, as before.
    expect(printing.describeFailure(outOfReach)).toEqual({
      message: { key: 'troublePrintServerCannotReachPrinter' },
      advice: { key: 'advicePrinterPowerWifi' },
    });

    // The hold is short: a label after it asks the server again.
    await tick(printing.UNREACHABLE_HOLD_MS);
    await queue.options.send(LABEL);
    expect(core.sendRaw).toHaveBeenCalledTimes(2);
  });

  it('a press clears the hold: Look again is a real look', async () => {
    printServer();
    configuredForServer();
    const printing = await load();
    await printing.ready();
    const core = cores.made.at(-1) as unknown as { sendRaw: ReturnType<typeof vi.fn> };
    core.sendRaw.mockRejectedValueOnce(Object.assign(new Error('nope'), { code: 'bridge', reason: 'connect-failed' }));
    await expect(queue.options.send(LABEL)).rejects.toBeTruthy();

    // Still within the hold, but somebody pressed: the next label is a real attempt.
    await printing.ready(printing.LOOK_AGAIN);
    await queue.options.send(LABEL);
    const after = cores.made.at(-1) as unknown as { sendRaw: ReturnType<typeof vi.fn> };
    expect(after.sendRaw).toHaveBeenLastCalledWith(LABEL.job, expect.objectContaining({ pageCount: 1 }));
    expect(cores.made.reduce((n, made) => n + (made as { sendRaw: ReturnType<typeof vi.fn> }).sendRaw.mock.calls.length, 0)).toBe(2);
  });

  it('holds only on the server’s word that the printer is out of reach', async () => {
    printServer();
    configuredForServer();
    const printing = await load();
    await printing.ready();
    const core = cores.made.at(-1) as unknown as { sendRaw: ReturnType<typeof vi.fn> };
    core.sendRaw.mockRejectedValueOnce(Object.assign(new Error('busy'), { code: 'bridge', reason: 'printer-busy' }));
    await expect(queue.options.send(LABEL)).rejects.toMatchObject({ reason: 'printer-busy' });
    await queue.options.send(LABEL);
    expect(core.sendRaw).toHaveBeenCalledTimes(2);
  });

  it('a label with no printer to go to is the server’s failure, not a cable', async () => {
    printServer();
    configuredForServer();
    bridge.openError = { code: 'bridge', reason: 'connection' };
    const printing = await load();
    await printing.ready();

    await expect(queue.options.send(LABEL)).rejects.toMatchObject({ code: 'no-printer' });
    expect(printing.describeFailure({ code: 'no-printer' })).toEqual({
      message: { key: 'troublePrintServerUnreachable' },
      advice: { key: 'advicePrintServer' },
    });
  });

  it('falls back to a USB printer when the server cannot be reached, and says so without a flicker', async () => {
    printServer();
    configuredForServer();
    bridge.openError = { code: 'bridge', reason: 'connection' };
    const device = makeDevice();
    usb.paired = [device];
    const printing = await load();
    const seen: string[] = [];
    printing.subscribe((state) => seen.push(state.kind));

    await printing.ready();

    expect(device.open).toHaveBeenCalledTimes(1);
    expect(printing.currentState()).toEqual({
      kind: 'ready',
      config: { model: 'QL-810W', label: '62x29', connection: SHIPPING },
      fallback: 'usb',
    });
    expect(seen).not.toContain('trouble');
    expect(said(printing)).toContain(
      'usb devices cause="boot" fallback=true count=1 hasSerial=true vendorId=1273 productId=8347',
    );
    // Losing the fallback printer is losing a cable, whatever the config says.
    queue.options.onFailure?.({ code: 'disconnected' }, JOB);
    expect(printing.currentState()).toMatchObject({ message: { key: 'troubleUnplugged' } });
  });

  it('a fallback that ends is a change of state, and a server that is simply still up is not', async () => {
    printServer();
    configuredForServer();
    bridge.openError = { code: 'bridge', reason: 'connection' };
    usb.paired = [makeDevice()];
    const printing = await load();
    await printing.ready();
    expect(said(printing).filter((line) => line.startsWith('state ready'))).toHaveLength(1);

    // The server is back: the next reopen tries it first and the state line
    // changes, which the record has to say — the two are not the same screen.
    bridge.openError = null;
    await printing.ready(printing.LOOK_AGAIN);
    expect(printing.currentState()).toEqual({
      kind: 'ready',
      config: { model: 'QL-810W', label: '62x29', connection: SHIPPING },
      cause: 'press',
    });
    expect(said(printing).filter((line) => line.startsWith('state ready'))).toHaveLength(2);

    // Whereas a ready that merely repeats itself is not written down again.
    await printing.ready();
    expect(said(printing).filter((line) => line.startsWith('state ready'))).toHaveLength(2);
    expect(printing.LOOK_AGAIN).toBe('look-again');
  });

  it('has no fallback without WebUSB, and none when the bus will not answer', async () => {
    printServer();
    configuredForServer();
    bridge.openError = { code: 'bridge', reason: 'connection' };
    usb.paired = [makeDevice()];
    usb.supported = false;
    let printing = await load();
    await printing.ready();
    expect(printing.currentState()).toMatchObject({ kind: 'trouble', message: { key: 'troublePrintServerUnreachable' } });
    expect(await pairedDevicesCalls()).toHaveLength(0);

    usb.supported = true;
    printing = await load();
    (await pairedDevices()).mockRejectedValueOnce(new DOMException('bus', 'NetworkError'));
    await printing.ready();
    expect(printing.currentState()).toMatchObject({ kind: 'trouble', message: { key: 'troublePrintServerUnreachable' } });
    expect(said(printing)).toContain('kiosk fallback-failed cause="boot" error="NetworkError" message="bus"');
  });

  it('says so when Tally no longer has a print server', async () => {
    printServer(null);
    configuredForServer();
    const printing = await load();

    await printing.ready();

    expect(bridge.made).toHaveLength(0);
    expect(printing.currentState()).toEqual({
      kind: 'trouble',
      message: { key: 'troubleNoPrintServer' },
      advice: { key: 'adviceSetPrintServer' },
    });
  });

  it('reconnects on the ladder when the socket drops, without asking the bus', async () => {
    printServer();
    configuredForServer();
    const printing = await load();
    await printing.ready();
    const first = cores.made[0] as { emit: (event: string) => void };
    const seen: string[] = [];
    printing.subscribe((state) => seen.push(state.kind));

    first.emit('disconnect');
    expect(printing.currentState().kind).toBe('ready');
    await tick(printing.RECOVERY_GRACE_MS);

    expect(bridge.made).toHaveLength(2);
    expect(printing.currentState()).toMatchObject({ kind: 'ready' });
    expect(seen).not.toContain('trouble');
    expect((await listedDevices()).mock.calls).toHaveLength(0);
  });

  it('keeps climbing when a label’s own reopen failed in the meantime', async () => {
    /* An outage that lands mid-label: the socket dies under the job, the
       queue reopens for the label and fails, and that failed reopen leaves a
       fresh unopened core where the dead one was. The ladder must not take
       the swap for a recovery somebody else made. */
    printServer();
    configuredForServer();
    const printing = await load();
    await printing.ready();
    bridge.openError = { code: 'bridge', reason: 'connection' };
    (cores.made[0] as { emit: (event: string) => void }).emit('disconnect');
    await expect(queue.options.send(LABEL)).rejects.toMatchObject({ code: 'no-printer' });
    expect(cores.made).toHaveLength(2);
    expect(printing.currentState()).toMatchObject({ message: { key: 'troublePrintServerUnreachable' } });

    await tick(printing.RECOVERY_GRACE_MS);
    await tick(printing.RECOVERY_ATTEMPT_MS[1]);
    expect(cores.made.length).toBeGreaterThanOrEqual(4);
    bridge.openError = null;
    await tick(printing.RECOVERY_ATTEMPT_MS[2]);

    expect(printing.currentState()).toMatchObject({ kind: 'ready' });
  });

  it('keeps trying while the server stays down, and words the wait after the first silent try', async () => {
    printServer();
    configuredForServer();
    const printing = await load();
    await printing.ready();
    bridge.openError = { code: 'bridge', reason: 'connection' };
    (cores.made[0] as { emit: (event: string) => void }).emit('disconnect');

    await tick(printing.RECOVERY_GRACE_MS);
    expect(bridge.made).toHaveLength(2);
    expect(printing.currentState().kind).toBe('ready'); // the silent first try

    await tick(printing.RECOVERY_ATTEMPT_MS[1]);
    expect(bridge.made).toHaveLength(3);
    expect(printing.currentState()).toMatchObject({ message: { key: 'troublePrintServerUnreachable' } });

    bridge.openError = null;
    await tick(printing.RECOVERY_ATTEMPT_MS[2]);
    expect(printing.currentState().kind).toBe('ready');
  });

  it('a lost label over the server is the server’s to explain', async () => {
    printServer();
    configuredForServer();
    const printing = await load();
    await printing.ready();

    queue.options.onFailure?.({ code: 'disconnected' }, JOB);

    expect(printing.currentState()).toEqual({
      kind: 'trouble',
      message: { key: 'troublePrintServerLost' },
      advice: { key: 'advicePrintServer' },
    });
  });

  it('ignores a USB device leaving the bus, and checks nothing on it when the page wakes', async () => {
    printServer();
    configuredForServer();
    const printing = await load();
    await printing.ready();

    usb.watchers?.disconnect({ vendorId: 1273, productId: 8347, serialNumber: SERIAL });
    expect(printing.currentState().kind).toBe('ready');

    visibility('hidden');
    document.dispatchEvent(new Event('visibilitychange'));
    visibility('visible');
    document.dispatchEvent(new Event('visibilitychange'));
    await settle();

    expect((await listedDevices()).mock.calls).toHaveLength(0);
    expect(printing.currentState().kind).toBe('ready');
    expect(said(printing)).toContain('kiosk verify cause="wake:visibilitychange" connection="server"');
    expect(said(printing).some((line) => line.startsWith('usb disconnect'))).toBe(true);
    expect(said(printing).some((line) => line.includes('ours=true'))).toBe(false);
  });

  it('lists what the server offers, and which of them the kiosk will take', async () => {
    printServer();
    bridge.printers = LISTED;
    tables.models = ['QL-810W', 'QL-700'];
    const printing = await load();

    const offered = await printing.listServerPrinters();

    expect(offered).toEqual([
      { id: 'p1', name: 'Shipping desk', model: 'QL-810W', statusMode: 'snmp', eligible: true },
      { id: 'p2', name: 'Old QL-700', model: null, statusMode: 'none', eligible: false },
    ]);
    expect(bridge.listCalls[0]).toMatchObject({ url: SERVER.url, token: SERVER.token });
    expect(bridge.listCalls[0]!.clientName).toMatch(/^kiosk-/);
  });

  it('has nothing to list without a print server, and says why', async () => {
    printServer(null);
    const printing = await load();

    await expect(printing.listServerPrinters()).rejects.toMatchObject({ code: 'no-print-server' });
    expect(printing.describeFailure({ code: 'no-print-server' })).toEqual({
      message: { key: 'troubleNoPrintServer' },
      advice: { key: 'adviceSetPrintServer' },
    });
  });

  it('pairs a server printer: writes the connection, then reads the roll off it as USB does', async () => {
    printServer();
    bridge.printers = LISTED;
    tables.models = ['QL-810W'];
    tables.fits = [{ identifier: '62x29', name: '62mm x 29mm' }];
    tables.matched = tables.fits;
    const printing = await load();
    await printing.ready(); // idle: nothing configured yet
    const [shipping] = await printing.listServerPrinters();

    const detection = await printing.pairServerPrinter(shipping!, {
      model: DEFAULT_PRINTER_MODEL,
      label: DEFAULT_PRINTER_LABEL,
    });

    expect(printing.readPrinterConfig()).toEqual({
      model: 'QL-810W',
      label: '62x29',
      connection: SHIPPING,
    });
    expect(printing.currentState()).toMatchObject({ kind: 'ready', cause: 'press' });
    expect(detection).toMatchObject({ modelFromPrinter: true, config: { connection: SHIPPING } });
    expect(queue.idle).toHaveBeenCalled();
    expect((cores.made[0] as { queryStatus: unknown }).queryStatus).toHaveBeenCalled();
    expect(said(printing)).toContain('kiosk server-printers count=2');
    expect(said(printing)).toContain('kiosk pair connection="server" printerId="p1"');
  });

  it('takes the model the screen was showing when the server names none, and calls it a guess', async () => {
    printServer();
    bridge.printers = [{ ...LISTED[0]!, model: undefined }];
    const printing = await load();
    const [shipping] = await printing.listServerPrinters();
    expect(shipping!.model).toBeNull();

    await printing.pairServerPrinter(shipping!, { model: 'QL-800', label: '62' });

    // No status could be matched (the tables are empty here), so the guess stands.
    expect(printing.readPrinterConfig()).toEqual({
      model: 'QL-800',
      label: '62',
      guessed: true,
      connection: SHIPPING,
    });
  });

  it('puts the printer it had down before taking the server’s, and says so when the server refuses', async () => {
    printServer();
    bridge.printers = LISTED;
    const device = makeDevice();
    usb.paired = [device];
    configured();
    const printing = await load();
    await printing.ready();
    const [shipping] = await printing.listServerPrinters();

    bridge.openError = { code: 'bridge', reason: 'printer-busy' };
    expect(await printing.pairServerPrinter(shipping!, { model: 'QL-810W', label: '62x29' })).toBeNull();

    expect(device.close).toHaveBeenCalled();
    expect(printing.currentState()).toEqual({
      kind: 'trouble',
      message: { key: 'troublePrinterInUse' },
      advice: { key: 'adviceTryAgain' },
    });
    expect(said(printing)).toContain('kiosk pair-failed connection="server" code="bridge" reason="printer-busy"');
    expect((cores.made.at(-1) as { open: unknown }).open).toHaveBeenCalled();
    // The config is written before the open, so the next boot tries the server.
    expect(printing.readPrinterConfig()?.connection).toEqual(SHIPPING);
  });

  it('refuses a printer with no status path', async () => {
    printServer();
    bridge.printers = LISTED;
    const printing = await load();
    const [, old] = await printing.listServerPrinters();

    expect(await printing.pairServerPrinter(old!, { model: 'QL-700', label: '62x29' })).toBeNull();

    expect(printing.readPrinterConfig()).toBeNull();
    expect(bridge.made).toHaveLength(0);
    expect(printing.currentState()).toEqual({
      kind: 'trouble',
      message: { key: 'troublePrinterNoStatus' },
      advice: null,
    });
    expect(said(printing)).toContain('kiosk pair-refused printerId="p2" statusMode="none"');
  });

  it('keeps the connection when the roll changes, and when the server has no model to offer', async () => {
    printServer();
    configuredForServer();
    const printing = await load();
    await printing.ready();

    await printing.configure({ model: 'QL-810W', label: '62' });
    expect(printing.readPrinterConfig()?.connection).toEqual(SHIPPING);
    // Whereas a config that names its own connection is believed: this is how
    // a USB pairing takes a server kiosk back.
    await printing.configure({ model: 'QL-810W', label: '62', connection: { kind: 'usb' } });
    expect(printing.readPrinterConfig()?.connection).toBeUndefined();
    await printing.configure({ model: 'QL-810W', label: '62', connection: SHIPPING });
    expect(printing.readPrinterConfig()?.connection).toEqual(SHIPPING);

    // `checkPrinter` with a server record that names no model keeps what is set.
    tables.models = ['QL-810W'];
    tables.fits = [{ identifier: '62', name: '62mm' }];
    tables.matched = tables.fits;
    const detection = await printing.checkPrinter();
    expect(detection).toMatchObject({ modelFromPrinter: false, config: { model: 'QL-810W', label: '62' } });
    expect(printing.readPrinterConfig()?.connection).toEqual(SHIPPING);
  });

  it('reconnects with what Tally now holds when the print server changes', async () => {
    printServer();
    configuredForServer();
    const printing = await load();
    await printing.ready();

    printServer({ ...SERVER, token: 'bql_rotated', rev: SERVER.rev + 1 });
    await printing.printServerChanged();
    expect(bridge.made).toHaveLength(2);
    expect(bridge.made[1]!.options.token).toBe('bql_rotated');
    expect(printing.currentState().kind).toBe('ready');
    expect(said(printing)).toContain('kiosk print-server-changed has=true');
    expect(said(printing)).toContain('kiosk close cause="print-server-changed" opened=true');

    printServer(null);
    await printing.printServerChanged();
    expect(printing.currentState()).toMatchObject({ message: { key: 'troubleNoPrintServer' } });
    expect(said(printing)).toContain('kiosk print-server-changed has=false');
    expect(said(printing)).toContain('state trouble cause="print-server-changed" message="troubleNoPrintServer"');
  });

  it('is nothing to a USB kiosk', async () => {
    usb.paired = [makeDevice()];
    configured();
    const printing = await load();
    await printing.ready();

    printServer();
    await printing.printServerChanged();

    expect(bridge.made).toHaveLength(0);
    expect(printing.currentState()).toEqual({ kind: 'ready', config: { model: 'QL-810W', label: '62x29' } });
    expect(said(printing).some((line) => line.startsWith('kiosk print-server-changed'))).toBe(false);
  });

  it('names a label a registration is still waiting on by its registration and place', async () => {
    const printing = await load();
    expect(printing.pendingLabelId('reg-1', 2)).toBe('reg-1:2');
  });
});
