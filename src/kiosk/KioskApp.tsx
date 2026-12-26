/**
 * The kiosk's state machine. Four phases, one overlay pair:
 *
 *   booting → pairing → choosing → ready
 *                          ↑___________|   (event ends, or a staff hold)
 *
 * `ready` renders the search screen; picking a student overlays confirm, and
 * confirming overlays success — which returns to an empty search, because the
 * next person at the kiosk is usually the next family in the queue, and a name
 * left on the glass is both their problem and the previous family's.
 *
 * One confirm can cover several children. The kiosk offers a tapped child's
 * brothers and sisters — see family.ts for what it takes to be that sure — so a
 * parent with three of them walks the flow once rather than three times.
 *
 * Firebase loads *behind* the first paint: everything persisted — the
 * binding, the roster, the phone index, who belongs to this gathering, who is
 * in the room — is read synchronously from localStorage at mount, so a warm
 * kiosk is searchable before the SDK has parsed. And a tap needs no network at
 * all: it is written to this tablet's journal before its tick, and the
 * uploader carries it to Tally when Tally can be reached — see `journal.ts`.
 */
import type { KioskPrinterReport } from '@/lib/kioskDevice';
import { startTransition, useCallback, useEffect, useMemo, useRef, useState } from 'react';
// Type-only, so the services chunk stays out of this graph — the value import
// below is dynamic, and that boundary is the whole startup strategy.
import type * as ServicesModule from './services';
import type { KioskParticipation } from './services';
import { isRefusal, type PairingReason } from './session';
// The same arrangement for printing, with one extra condition: the value import
// only happens if this device has a printer configured, so a kiosk without one
// never parses the rasteriser, the worker or the WebUSB transport.
import type * as PrintingModule from './printing';
import type { PrinterState } from './printing';
// The same arrangement again for the registration wizard: a screen most
// families never reach must not sit on the path to the one they all use.
import type * as RegistrationModule from './registration';
import type { Grade } from '@/types';
import {
  bindingIsLive,
  clearBinding,
  eventWindow,
  opensAtLabel,
  readBinding,
  windowHasOpened,
  writeBinding,
  type KioskBinding,
} from './binding';
import { applyKioskTheme } from './theme';
import { loadBackdrop } from './backdrop';
import { Backdrop } from './components/Backdrop';
import { useOrphanClickGuard } from './components/tapGuard';
import { tallyRender } from './renderTally';
import type { KioskKey } from './components/Keyboard';
import { sortByName } from '@/lib/utils';
import { gradeDescription } from '@/lib/grades';
import { isQuietHour } from '@/lib/kioskQuietHour';
import { hasGrantedPrinter } from './policyGrant';
import { takePairLink } from './pairLink';
import { buildFamilyDigits, familyOf } from './family';
import {
  DEFAULT_PRINTER_LABEL,
  DEFAULT_PRINTER_MODEL,
  connectionOf,
  readPrinterConfig,
  type PrinterConfig,
} from './printing/device';
import { searchStudents, type KioskStudent } from './search';
import {
  KIOSK_KEYS,
  claimNightlyReload,
  readCachedParticipation,
  readCachedPulse,
  readCachedRoster,
  readJson,
  readPins,
  sanitizePins,
  writePins,
  type CachedPulse,
} from './storage';
import { keepScreenAwake } from './wakeLock';
import {
  doorCachesWereGivenUp,
  heldInMemoryCount,
  isHeldInMemory,
  migrateLegacyQueue,
  mintRecordId,
  noteAttempt,
  records as journalRecords,
  remove as removeRecord,
  subscribeJournal,
  write as writeRecord,
  type KioskRecord,
} from './journal';
import {
  afterLanding,
  afterRead,
  afterRegistration,
  clearRoom,
  emptyRoom,
  readRoom,
  roomView,
  settledView,
  writeRoom,
  type KioskRoom,
  type RoomView,
} from './room';
import { outOfTouchSince, reached, subscribeTouch, unreached } from './touch';
import { sameIndex, sameRoster, sameScope } from './unchanged';
import type { UploaderState } from './uploader';
import { ConfirmScreen } from './screens/ConfirmScreen';
import { StaffScreen } from './screens/StaffScreen';
import { useCheckInsLine, type CheckInsSummary } from './checkInsLine';
// Type-only, like the services and printing chunks above — see the effect that
// loads it, just behind the services chunk.
import type * as CheckInsModule from './screens/CheckInsScreen';
import { ReprintScreen, MAX_REPRINT_RESULTS } from './screens/ReprintScreen';
import { ReprintConfirmScreen } from './screens/ReprintConfirmScreen';
import {
  STAFF_ASKING_MS,
  STAFF_READING_MS,
  STAFF_RETURN_MS,
  StaffSession,
} from './components/StaffSession';
import { loadCatalog } from './messages';
import { reprintOffer, reprintStanding, type ReprintStanding } from './reprintOffer';
import { OWED_HANDOFF_MS, OWED_NOTICE_MS, OWED_QUIET_MS, offeredOwed, type OwedRow } from './owed';
import { OwedScreen, type OwedGroup } from './screens/OwedScreen';
import { useQuietGlass } from './components/useQuietGlass';
import { SiblingScreen } from './screens/SiblingScreen';
import { EventChooser } from './screens/EventChooser';
import { LanguagesScreen } from './screens/LanguagesScreen';
import { PairingScreen } from './screens/PairingScreen';
import { PrinterScreen } from './screens/PrinterScreen';
import { SearchScreen, type KioskMark } from './screens/SearchScreen';
import { ChangeEventScreen } from './screens/ChangeEventScreen';
import { SuccessScreen } from './screens/SuccessScreen';
import { NotOpenScreen, SeeALeaderScreen } from './screens/NotOpenScreen';
import { useGrades } from '@/hooks/usePureStrings';
import { useLocale, useTranslations } from 'use-intl';
import type { Locale } from '@/lib/locales';
import { useLocaleControl } from '@/i18n/localeContext';

export type KioskServices = typeof ServicesModule;
export type KioskPrinting = typeof PrintingModule;
export type KioskRegistration = typeof RegistrationModule;
export type { KioskEventEntry, KioskParticipation } from './services';

/**
 * `printer` is a staff detour off the chooser rather than a phase of its own —
 * it is reached from there and returns there, and a kiosk mid-setup is not a
 * kiosk in a different state as far as the rest of this is concerned.
 */
type Phase = 'booting' | 'pairing' | 'choosing' | 'printer' | 'ready';

/**
 * What the overlay is asking about.
 *
 * `intent` is what a confirm would do, decided once when the row is tapped so
 * the confirm and the success screen cannot disagree — a register refresh
 * landing mid-tap must not turn "Check out" into "already checked in" under a
 * parent's thumb.
 */
export type KioskIntent = 'check-in' | 'check-out' | 'done';

/**
 * `family` is the same decision made the same way: who else the confirm could
 * cover, settled when the row is tapped. A sibling seen to by another kiosk
 * while this screen was up must not vanish from under the finger already on its
 * way to the button, and nothing is lost by letting the record go: Tally
 * answers a check-in it already has `already-recorded`, keeping the earlier of
 * the two moments, and a pickup the same way — see `functions/src/kiosk/landing.ts`.
 */
type ConfirmOverlay = {
  kind: 'confirm';
  student: KioskStudent;
  intent: KioskIntent;
  family: KioskStudent[];
  /**
   * Siblings the parent has unticked. Empty means everybody, because a family
   * arrives together.
   *
   * Held here rather than inside the confirm screen so that it survives the
   * detour through "find a brother or sister": that screen unmounts the
   * confirm, and a decision somebody made with their thumb must outlive the
   * screen they made it on.
   */
  skipped: ReadonlySet<string>;
  /**
   * Whether a parent-facing reprint is on the table, decided here for the same
   * reason `intent` and `family` are — see `reprintStanding`. Only whether the
   * *one label* has since been spent is read live.
   */
  standing: ReprintStanding;
};

/**
 * How the "look again online" offer under an empty result is doing.
 *
 * One search's worth of state, not the device's: it resets whenever the buffer
 * empties, so the next family at the kiosk is offered the same thing this one
 * was rather than inheriting the answer somebody else got.
 */
export type KioskRefresh = 'idle' | 'refreshing' | 'done' | 'failed';

/**
 * "Who else is with them" — a sub-screen of the confirm, not a screen of its
 * own.
 *
 * It carries the confirm it came from so that Back is a genuine return rather
 * than a re-entry: a parent who opens it, finds nobody, and goes back is
 * looking at the same ticked family they left.
 */
type SiblingOverlay = { kind: 'sibling'; from: ConfirmOverlay };

/**
 * The printer screen, and where its **Done** goes.
 *
 * Two doors onto it now. `staff` is the old one, behind the two-second hold on
 * Clear, and **Done** goes back to the staff screen the volunteer was on.
 * `home` is the amber dot in the corner of the search screen — one tap from a
 * parent-facing screen, so **Done** returns straight to it rather than dropping
 * somebody who only wanted to know what the dot meant onto a staff screen they
 * never asked for.
 */
type PrinterOverlay = { kind: 'printer'; from: 'staff' | 'home' };

/**
 * Where a reprint confirm was opened from, so Back is a return.
 *
 * The two doors onto the same act — find a name, or pick a row out of the
 * evening's log — go through one confirm, and a volunteer who backs out of it
 * belongs on the screen they came from rather than on whichever one the code
 * happens to name first.
 *
 * The printer's door is carried whole rather than named, the way `SiblingOverlay`
 * carries its confirm: that screen now has two ways in of its own, and a return
 * that rebuilt it from the word "printer" would forget which of them was used.
 */
type ReprintFrom = 'reprint' | PrinterOverlay;

/**
 * The offer to print the name tags the printer owes — see `owed.ts`.
 *
 * One door onto it, which is why `from` is the printer overlay whole rather
 * than a word: every way in goes through the printer screen (the amber dot,
 * the staff menu's printer row, the notice on the front door), so Back is a
 * return to the screen whose primary opened this, and the receipt for the
 * press lands there too.
 */
type OwedOverlay = { kind: 'owed'; from: PrinterOverlay };

type Overlay =
  | ConfirmOverlay
  | SiblingOverlay
  /**
   * The staff flow: what the two-second hold on Clear opens, and the three
   * screens behind it.
   *
   * All four are overlays rather than phases, which is the whole point of the
   * work — the kiosk stays bound to its gathering while a volunteer prints a
   * name tag, so the door does not shut on the queue standing at it. The old
   * route to a reprint went out through `unbind` and the chooser, and the
   * kiosk was out of service for the whole errand.
   *
   * Being overlays also keeps `idleRef` honest for free: a kiosk with a
   * volunteer on it is not idle, so the binding cannot expire and the nightly
   * reload cannot fire underneath them.
   */
  | { kind: 'staff' }
  | { kind: 'reprint' }
  /**
   * Which languages this lobby offers — see `LanguagesScreen`.
   *
   * One way in, so it carries no `from`: the staff gate's own row. Its
   * **Done** goes to the door rather than back to the menu, because the
   * errand is one decision and the chips have already recorded it.
   */
  | { kind: 'languages' }
  | { kind: 'reprint-confirm'; student: KioskStudent; from: ReprintFrom }
  | PrinterOverlay
  | OwedOverlay
  | { kind: 'success'; students: KioskStudent[]; intent: KioskIntent }
  /**
   * The refusal — a check-in offered to a gathering that has not opened yet.
   *
   * Carries the sentence rather than the binding so the screen does no clock
   * work of its own: the moment that matters is the tap, and an overlay that
   * re-derived "is it today" on every render would relabel itself under a
   * parent's eyes at midnight. See NotOpenScreen.
   */
  | { kind: 'not-open'; opensAt: string }
  /**
   * The staff gate's question — see ChangeEventScreen.
   *
   * An overlay like the others, which is what keeps `idleRef` honest: a kiosk
   * with a question on it is not idle, so the binding cannot expire and the
   * nightly reload cannot fire while somebody stands there deciding.
   */
  | { kind: 'unbind' }
  /**
   * What is still on this tablet — see CheckInsScreen. From the staff menu's
   * row, or from the front door's corner mark and staff notice, and **Done**
   * goes back to whichever it was.
   */
  | { kind: 'check-ins'; from: 'staff' | 'home' }
  /** *First time here?* on a kiosk that cannot reach Tally — see SeeALeaderScreen. */
  | { kind: 'see-a-leader' }
  | null;

const MAX_BUFFER = 24;
const PRESENT_REFRESH_MS = 5 * 60_000;
/** How long out of touch before the front door says so, for staff. */
const OFFLINE_NOTICE_AFTER_MS = 10 * 60_000;
/**
 * How often the kiosk asks "did anything I cache change?"
 *
 * The QR screen used to argue that polling a lobby screen all evening was a
 * great deal of traffic to buy a few seconds nobody was waiting on — and that
 * was right about polling the *data* and wrong about polling a *signal*. This
 * reads one small document (`kioskIndex/pulse`), ~2,900 reads a day, next to
 * an attendance poll that already re-reads a whole subcollection every five
 * minutes. The expensive refetches happen only when a revision moved, and the
 * two church-wide sweeps a parent used to trigger by button are gone.
 */
export const PULSE_POLL_MS = 30_000;
/**
 * How long a forced refresh answers for.
 *
 * Behind that button is a sweep of the whole church at both backends, and the
 * families who cannot find themselves arrive in a clump — the ten minutes after
 * a service starts. Without this, one queue of latecomers is one sweep each. Two
 * minutes is long enough to collapse a clump and short enough that a leader who
 * adds a child *because* the kiosk could not find them is picked up on the
 * family's second try.
 */
const REFRESH_COOLDOWN_MS = 2 * 60_000;
/**
 * How long a name query has to sit still before an empty result is believed.
 *
 * Four digits are complete by construction and skip this; letters are a name
 * somebody may still be typing, and "no match" two characters in is not a
 * finding, it is a keystroke.
 */
const NO_MATCH_SWEEP_DEBOUNCE_MS = 2_000;
/**
 * The shortest a **Search everyone** press is allowed to look like work.
 *
 * Two of the three things behind that button can answer in no time at all: the
 * widening is a re-search of memory, and a sweep inside the two-minute cooldown
 * is answered from the read that already happened. A control that searches an
 * entire church and returns before the finger is off it does not read as fast,
 * it reads as broken, and the parent's next move is to press it again or to
 * stop trusting the answer. Only ever felt when the answer is "nobody" — a
 * press that finds somebody takes the whole panel off the screen.
 */
const MIN_WIDEN_SPINNER_MS = 1_500;
/**
 * How long the glass has to go untouched before the kiosk stops believing
 * there is anybody in front of it.
 *
 * The expiry clock below refuses to unbind a kiosk somebody is using, and the
 * test for "somebody is using it" is what is on screen — a query typed, an
 * overlay open, a wizard part-answered. That is exactly right while a parent is
 * standing there and exactly wrong an hour after they walked off mid-tap: the
 * state they abandoned is indistinguishable from the state they are working in,
 * so a kiosk left on a confirm screen at the end of a nursery Sunday stayed
 * bound to it — and stayed showing one child's name on a lobby shelf — until
 * somebody drove out and reloaded it. This is the backstop under that.
 *
 * Two minutes, so the flows that clean up after themselves get there first and
 * this is never the thing a person meets: the wizard puts a half-typed
 * registration away after ninety seconds (`INACTIVITY_MS`), the staff gate
 * hands the kiosk back after forty-five (`STAFF_RETURN_MS`), and a success
 * screen returns in four. What is left is the search buffer and the confirm
 * screens, which have no clock of their own because a parent reading a list of
 * their own children should not be raced by one.
 */
const ABANDONED_MS = 2 * 60_000;

/**
 * What the glass goes back to speaking when nobody is using it.
 *
 * A language on a lobby kiosk is something one family chose, not a setting the
 * tablet holds. The people behind them are strangers to them, and a screen left
 * in somebody else's script is one more thing to get past before they can
 * start — the chip's own purpose wearing the opposite face.
 *
 * English rather than "whatever it was set to at pairing", because this app's
 * house language is English and the Chinese is the accommodation. A church
 * whose lobby is Chinese-first would want the resting language to be a
 * property of the mount instead; that is a different feature, and this constant
 * is where it would begin.
 */
const RESTING_LOCALE: Locale = 'en';

/**
 * How often the owed offer re-reads its own clock.
 *
 * The rows' ticks and the offer itself age (`owed.ts`), and nothing else on
 * this screen re-renders on a clock, so a volunteer standing at an open offer
 * would otherwise be looking at what was true when they opened it. Slow, and
 * armed only while something is owed: on every evening nothing went wrong
 * there is no interval at all.
 */
const OWED_TICK_POLL_MS = 30_000;

/**
 * How long a language nobody is touching stays on the home screen.
 *
 * Long enough to read the screen it was chosen for — the chip sits on the
 * search screen and the next thing after it is typing a name — and short enough
 * that the family after does not inherit it. Between the staff gate's
 * forty-five seconds and the wizard's ninety, under `ABANDONED_MS`'s two-minute
 * backstop, so it is never also the clock that clears somebody's typing.
 */
const LANGUAGE_RESET_MS = 60_000;

/**
 * What the reprint search shows while nobody has that screen open.
 *
 * One frozen object rather than a fresh `{ results: [] }` per render, so the
 * memo that hands it out cannot be the thing that invalidates a downstream
 * comparison.
 */
const NO_REPRINT_MATCHES: { results: KioskStudent[]; total: number } = {
  results: [],
  total: 0,
};

/**
 * The id one run of the registration wizard submits under, for as many attempts
 * as it takes.
 *
 * `randomUUID` needs a secure context, which a real kiosk always has (WebUSB
 * already demands one) — the fallback is for a test renderer and an http LAN
 * address, where uniqueness within one device is all this has to buy.
 */
function newRegistrationId(): string {
  const uuid = globalThis.crypto?.randomUUID?.();
  if (uuid) return uuid;
  return `r-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
}

/**
 * The id every child put on the register by one press of the confirm button
 * shares, so the pickup screen can ask who came in together.
 *
 * Minted per confirm rather than per child, and unique even for a child who
 * arrived alone: "came alone" is a real answer, and it is what stops a sibling
 * dropped off half an hour later from arriving pre-ticked for collection.
 */
function newArrivalId(): string {
  const uuid = globalThis.crypto?.randomUUID?.();
  if (uuid) return uuid;
  return `a-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
}

export function KioskApp() {
  tallyRender('KioskApp');
  const tDoor = useTranslations('Door');
  // The kiosk's own language, not the browser's — the dates and times below
  // are formatted against it. See `eventWindow` in binding.ts.
  const locale = useLocale();
  const { setLocale } = useLocaleControl();
  // The connector `opensAtLabel` needs; see there for why it is handed in.
  const dayAtTime = useCallback(
    (values: { day: string; time: string }) => tDoor('dayAtTime', values),
    [tDoor],
  );
  const grades = useGrades();
  const [phase, setPhase] = useState<Phase>('booting');
  const [services, setServices] = useState<KioskServices | null>(null);
  const [printing, setPrinting] = useState<KioskPrinting | null>(null);
  /**
   * The printing module for the callbacks the bound effect is keyed on.
   *
   * A ref, because the chunk lands a moment into the boot of every kiosk with a
   * printer: as a dependency it gave those callbacks a new identity, and the
   * effect answered by reading the roster, the indexes and the register, polling
   * the pulse and reporting the kiosk all over again.
   */
  const printingRef = useRef(printing);
  printingRef.current = printing;
  const [printerConfig, setPrinterConfig] = useState<PrinterConfig | null>(() => readPrinterConfig());
  const [printerState, setPrinterState] = useState<PrinterState | null>(null);
  /** The last kind the printing module published — see the subscribe below. */
  const printerKindRef = useRef<PrinterState['kind'] | null>(null);
  /**
   * Whether today's list holds a gathering that prints and can still be bound.
   *
   * Reported by the chooser when `listEvents` resolves, and the *only* reason a
   * kiosk with no printer of its own fetches the printing chunk at all. The
   * chooser's connect is drawn before any row is touched — the hold path never
   * touches one — and `requestDevice` needs transient activation that an
   * `await import` would spend, so the module has to be resident before the
   * first press rather than fetched by it.
   */
  const [chooserPrints, setChooserPrints] = useState(false);
  /**
   * Whether a printer is already granted to this origin by tablet policy.
   *
   * Asked once, at boot, and never again: a policy grant is not something that
   * appears mid-evening, and the `connect` watcher the printing module installs
   * covers the printer being plugged back in. False until the probe answers,
   * which costs a warm managed kiosk nothing — the chunk it unlocks is fetched
   * asynchronously either way.
   */
  const [policyGranted, setPolicyGranted] = useState(false);
  /**
   * The row the chooser has picked, held here so it survives the printer door.
   *
   * `selected` was local to `EventChooser` and `setPhase('printer')` unmounts
   * it, so a volunteer who went to connect a printer came back to a screen that
   * had forgotten which gathering they were setting up — and the fix the whole
   * strip depends on is that *Back to the gatherings* lands on the row still
   * ringed, with the strip drawn and its state changed.
   */
  const [chooserSelected, setChooserSelected] = useState<string | null>(null);
  /**
   * Whether the last connect came back from the browser with nothing picked.
   *
   * `pairPrinter` resolves null for a dismissed chooser and an empty one alike
   * — the browser reports both the same way — and deliberately does not colour
   * the state for it, so without this the strip was byte-identical before and
   * after the one press a volunteer had just made.
   */
  const [listCameBackEmpty, setListCameBackEmpty] = useState(false);
  const [uid, setUid] = useState<string | null>(null);
  /**
   * Why a paired kiosk is showing its code again, for the pairing screen to
   * say. Null for a kiosk that has never been paired, which needs no reason.
   */
  const [pairingReason, setPairingReason] = useState<PairingReason | null>(null);
  const [binding, setBinding] = useState<KioskBinding | null>(() => readBinding());
  /**
   * The languages this lobby offers beside English — the tablet's own setting
   * (`readPins`), chosen on the pairing screen, and the names on the idle
   * screen's switch.
   */
  const [pins, setPinsState] = useState<Locale[]>(() => readPins());
  const setPins = useCallback((next: Locale[]) => {
    /*
     * Through `sanitizePins` before either the disk or the screen sees it,
     * because that is where the order is decided: the pins are a set, and the
     * switch stands in catalogue order however the chips were tapped. Writing
     * the raw list and holding the raw list would have left the glass in tap
     * order until the next reload put it right.
     */
    const ordered = sanitizePins(next);
    writePins(ordered);
    setPinsState(ordered);
    /*
     * Fetch the words for anything just added, now.
     *
     * A pin is a promise the tablet may not be able to keep. The catalogue is
     * a lazy `import()` fired when the provider first sees the locale, the
     * kiosk's worker precaches nothing and learns assets on first fetch, and
     * `loadCatalog` answers a chunk that will not load with English and no
     * error. So a language pinned on a tablet that has never rendered it — or
     * on the morning after a deploy, when every chunk URL is new — could paint
     * a cell reading 中文 that changes nothing when the family it was added
     * for presses it, silently, in front of them.
     *
     * Here is the moment to spend the network: a member of staff is standing
     * at the device, nobody is queueing behind the request, and the fetch puts
     * the chunk in the worker's asset cache for every Sunday after. Fire and
     * forget — the failure it guards against is the one `loadCatalog` already
     * handles, and a rejected warm must never cost a volunteer their tap.
     */
    for (const pin of next) if (!pins.includes(pin)) void loadCatalog(pin);
  }, [pins]);
  const [students, setStudents] = useState<KioskStudent[]>(
    () => readCachedRoster()?.students ?? [],
  );
  const [last4Index, setLast4Index] = useState<Record<string, string[]>>(
    () => readJson<{ last4: Record<string, string[]> }>(KIOSK_KEYS.phoneIndex)?.last4 ?? {},
  );
  /**
   * Who belongs to *this* gathering, and who comes to it regularly.
   *
   * Seeded off the disk at mount like the roster and the phone index, so a warm
   * kiosk is scoped from the first paint rather than for a moment after it. The
   * gap would be safe — every reader treats empty as "no scope" and falls back
   * to what the kiosk did before, see `searchable` and `skippedFor` — but a
   * search that quietly widens for the first second of every boot is not
   * something to leave to timing.
   *
   * Empty, and staying empty, on a kiosk bound before this existed or to a
   * chain nothing has been run for.
   */
  const [scope, setScope] = useState<KioskParticipation>(() =>
    readCachedParticipation(readBinding()?.predictsFrom),
  );
  /**
   * Who this tablet believes is in the room for the bound gathering: what the
   * register said at its last read, and what Tally has taken from this tablet
   * since. On the disk, so a reboot mid-outage still offers a pickup as a
   * pickup — see `room.ts`. Null while the kiosk is set to nothing.
   */
  const [room, setRoom] = useState<KioskRoom | null>(() => {
    const stored = readBinding();
    return stored ? readRoom(stored.eventId) : null;
  });
  /**
   * Every tap still on this tablet, as of the journal's last change — the
   * room's other half, and what the staff surfaces count.
   */
  const [journal, setJournal] = useState<KioskRecord[]>(() => journalRecords());
  /*
   * The room as the screens ask it. `arrivals` is student id -> the arrival
   * that put them here, for the ones that carry one: the register's answer to
   * "who came in together", which is the question a pickup is really asking.
   * Only this kiosk's confirm button and its registrations state one, so a
   * missing entry is "nobody stated it", not "came alone".
   */
  const roomViewRef = useRef<RoomView | null>(null);
  const {
    present: presentIds,
    checkedOut: checkedOutIds,
    arrivals,
  } = useMemo(() => {
    const view = settledView(roomViewRef.current, roomView(room, journal));
    roomViewRef.current = view;
    return view;
  }, [room, journal]);
  const [buffer, setBuffer] = useState('');
  const [overlay, setOverlay] = useState<Overlay>(null);
  const [refresh, setRefresh] = useState<KioskRefresh>('idle');

  /*
   * When this kiosk checked each child in tonight, and who has had a second
   * name tag since.
   *
   * Both exist for one question — may the parent standing here print a name tag
   * again — and `reprintOffer.ts` is where that question is answered. Its first
   * condition is *this kiosk checked them in*, not *they are on the register*,
   * which is why this is a timestamp written beside the tick rather than
   * anything read back from Firestore: a child checked in at the other kiosk, or
   * by a leader in the app, is not this screen's business.
   *
   * `reprintedIds` is the shared counter. A staff reprint spends it exactly as a
   * parent's own hold does, because the cap is one label per child and not one
   * per surface.
   */
  const [checkedInAtMs, setCheckedInAtMs] = useState<ReadonlyMap<string, number>>(new Map());
  const [reprintedIds, setReprintedIds] = useState<ReadonlySet<string>>(new Set());
  /*
   * The children this kiosk registered tonight.
   *
   * One reader: the owed confirm marks their rows *New tonight* and keeps them
   * ticked however long it has been, because theirs is the sticker a room
   * cannot do without — nobody in it has met the child. Ids only, and they go
   * with the binding like everything else here.
   */
  const [registeredIds, setRegisteredIds] = useState<ReadonlySet<string>>(new Set());
  /*
   * The ones among them whose parent gave an allergy.
   *
   * The callable's echo is the only thing on this tablet that knows: the
   * roster read answers false for every Tally-owned student by rule (see
   * `fromDocument` in roster.ts), and the server bumps the roster channel for
   * every registration — so the flag `applyRegistration` folds in would be
   * reverted by the pulse's own refetch within a poll, and a staff reprint
   * after that would raster a clean label. `landStudents` puts it back on
   * these rows. A ref rather than state because its only reader is a landing
   * callback, and a dependency there would re-arm the pulse interval on every
   * registration. Goes with the binding, like `registeredIds`.
   */
  const allergicTonightRef = useRef<Set<string>>(new Set());
  /*
   * Whose tag this press will print, while the owed confirm is open.
   *
   * Held here rather than inside the screen for the reason the confirm's
   * `skipped` set is: a decision somebody made with their thumb outlives the
   * screen they made it on, and this one survives the register poll, a printer
   * state change and the age-out tick that all re-render underneath it.
   */
  const [owedTicked, setOwedTicked] = useState<ReadonlySet<string>>(new Set());
  /*
   * The batch this errand sent, for the printer screen's receipt — see there.
   * Cleared when the staff flow ends, which is when the errand did.
   */
  const [owedSent, setOwedSent] = useState<{ count: number } | null>(null);
  /*
   * When the printer last came back, and whether somebody pressed to get it.
   *
   * Two readers, and they are the whole of the difference between the kiosk
   * *offering* and the kiosk *interrupting*. The front door's notice stands
   * for ten minutes from this moment — measured from the recovery rather than
   * from the tags' age, because the nine children checked in while a tablet
   * was carried to a bus door are twenty minutes old by the time it is docked.
   * And the hand-off — the kiosk opening the offer by itself — happens only
   * when `byPress` is true, which is only on the printer screen, which is only
   * where somebody just asked the printer a question and is looking at the
   * answer.
   */
  const [recovered, setRecovered] = useState<{ atMs: number; byPress: boolean } | null>(null);
  /** Bumped by a slow interval so the owed offer's clock can land. */
  const [owedTick, setOwedTick] = useState(0);
  /*
   * The child whose name tag just went to the printer, for the line on their
   * row. By id, never by rendered name: this list exists because a church has
   * two Alvarezes in it.
   */
  const [sentId, setSentId] = useState<string | null>(null);
  /*
   * Bumped whenever a label is queued, so the printer screen's list re-reads.
   * The log lives in the printing module's queue — it is the same list the
   * evening's check-ins wrote — and nothing about it is React state.
   */
  const [printTick, setPrintTick] = useState(0);
  /**
   * A registration in progress: the wizard, with the id it will submit under.
   *
   * The id is minted here rather than inside the wizard so that a re-render of
   * the flow cannot mint a second one: it is what makes a retried call answer
   * instead of creating the family twice.
   */
  const [registering, setRegistering] = useState<{
    registrationId: string;
    /**
     * The family a sibling is being added to, when the wizard was opened
     * from a confirm screen rather than from the front door. Empty means
     * the six-question form for a family nobody has met.
     */
    anchors: KioskStudent[];
  } | null>(null);
  const [registration, setRegistration] = useState<KioskRegistration | null>(null);

  /**
   * Whether anybody is mid-anything on this glass — nothing typed, nothing
   * overlaid, nobody in the wizard. One expression with two readers: the
   * expiry clock below asks it through `idleRef`, and the backdrop shows the
   * gathering's photograph exactly while it is true — which is the whole of
   * when a photograph is lawful (see components/Backdrop.tsx).
   */
  const calm = buffer === '' && overlay === null && registering === null;
  const idleRef = useRef(true);
  // A family halfway through the wizard is not an idle kiosk: the binding must
  // not expire under them and the 4am reload must not take the screen away.
  idleRef.current = calm;

  /**
   * When the glass was last touched — the other half of that question.
   *
   * What is on screen says whether somebody *was* here; only a touch says
   * whether they still are. Recorded on the window in the capture phase so it
   * counts every press, including the ones a control swallows, and cheap enough
   * to run on a Pi: one ref write, no render. `keydown` is here for the
   * walkthrough runner and a bench with a real keyboard on it, not for the
   * lobby.
   */
  /*
   * A gesture outlives the control that answered it: see `useOrphanClickGuard`.
   * Installed here because it is the whole kiosk's rule, not one screen's, and
   * because this is where what the glass is showing is decided.
   */
  useOrphanClickGuard(`${phase}:${overlay?.kind ?? ''}`);

  const touchedAtRef = useRef(Date.now());
  useEffect(() => {
    const touched = () => {
      touchedAtRef.current = Date.now();
    };
    window.addEventListener('pointerdown', touched, { capture: true });
    window.addEventListener('keydown', touched, { capture: true });
    return () => {
      window.removeEventListener('pointerdown', touched, { capture: true });
      window.removeEventListener('keydown', touched, { capture: true });
    };
  }, []);

  /*
   * The language goes home when the family does.
   *
   * Two ways back, because there are two ways to stop using a kiosk. One is to
   * finish — the check-in lands, the success screen thanks them by name, and
   * four seconds later the glass is the front door again. That is an edge, and
   * `awayRef` catches it, so the queue behind them meets English. The other is
   * to drift off mid-thought, which no transition marks at all; the clock below
   * asks how long ago the glass was last touched instead.
   *
   * Keyed on leaving-and-returning rather than on `calm`, and the difference is
   * a real case: clearing a mistyped name empties the buffer without anybody
   * having gone anywhere, and a parent who lost their language for pressing
   * Clear would have to find the chip again in the middle of their own search.
   *
   * `phase === 'ready'` scopes all of it to the family-facing screen. Pairing,
   * printer setup and the chooser belong to a volunteer, and a language picked
   * while mounting the tablet is a decision rather than a leftover.
   */
  const away = overlay !== null || registering !== null;
  const awayRef = useRef(away);
  useEffect(() => {
    const cameHome = awayRef.current && !away;
    awayRef.current = away;
    if (phase === 'ready' && cameHome) setLocale(RESTING_LOCALE);
  }, [away, phase, setLocale]);

  useEffect(() => {
    if (phase !== 'ready' || away || locale === RESTING_LOCALE) return;
    /*
     * Re-armed rather than polled: a touch moves the deadline without causing a
     * render, so the timer has to re-read `touchedAtRef` when it fires and wait
     * out whatever is left rather than assume the deadline it was set for.
     */
    let timer: ReturnType<typeof setTimeout>;
    const check = () => {
      const since = Date.now() - touchedAtRef.current;
      if (since >= LANGUAGE_RESET_MS) {
        setLocale(RESTING_LOCALE);
        return;
      }
      timer = setTimeout(check, LANGUAGE_RESET_MS - since);
    };
    timer = setTimeout(check, LANGUAGE_RESET_MS);
    return () => clearTimeout(timer);
  }, [away, locale, phase, setLocale]);

  /**
   * The pulse revisions this kiosk last acted on — seeded from disk, so the
   * first poll after a reboot compares against what it last *saw* and catches
   * anything that changed while it was powered off. Null only on a
   * storage-cold boot, where the first sighting seeds without refetching
   * (hydrate has just loaded everything anyway).
   */
  /*
   * Through a lazy initialiser, because `useRef(read())` reads on every render
   * and keeps only the first answer: a localStorage read and a parse per letter
   * typed, for a value nothing looked at again.
   */
  const [bootPulse] = useState(readCachedPulse);
  const pulseRef = useRef<CachedPulse | null>(bootPulse);

  /**
   * Settles when the reads that make this kiosk searchable have — see
   * `hydrate`. Null until then, which awaits as "now": a kiosk that never
   * hydrates (unbound, or a test renderer) has no queue for a photograph to
   * get behind.
   */
  const searchReadyRef = useRef<Promise<unknown> | null>(null);

  /**
   * The photograph's pixels, as an object URL — or null, which is most
   * kiosks. Resolved by the effect below: this device's cached copy without a
   * byte of network, or one fetch per new id once the kiosk is searchable.
   */
  const [backdropUrl, setBackdropUrl] = useState<string | null>(null);
  const backdropId = binding?.kioskBackdropId ?? null;

  /**
   * The id the URL on screen answers for, and the URL itself — refs, because
   * they exist to keep the resolve effect *idempotent across its own deps*.
   * The effect re-runs when the services chunk lands a moment into every
   * boot, and without this guard a warm kiosk resolved its cached photograph
   * twice: revoke, null, re-read, re-decode — a restarted fade for nothing.
   */
  const backdropResolvedRef = useRef<string | null>(null);
  const backdropUrlRef = useRef<string | null>(null);
  const retireBackdropUrl = useCallback(() => {
    // Revoked, not merely dropped: the blob behind a forgotten object URL is
    // pinned for the life of the page, and this page's life is weeks.
    if (backdropUrlRef.current) URL.revokeObjectURL(backdropUrlRef.current);
    backdropUrlRef.current = null;
    backdropResolvedRef.current = null;
  }, []);

  useEffect(() => {
    if (!backdropId) {
      retireBackdropUrl();
      setBackdropUrl(null);
      return;
    }
    // Already on the glass — the re-run is the services chunk arriving, and
    // there is nothing it could add to a photograph already resolved.
    if (backdropResolvedRef.current === backdropId) return;
    let cancelled = false;
    /*
     * No fetcher until the services chunk has landed: the effect runs again
     * when it does, and until then `loadBackdrop` answers from this device's
     * cache alone — which is the whole warm-boot path, ~4am reload included,
     * and needs neither Firebase nor the network. The fetcher itself waits
     * out `searchReadyRef` first: cache-first means the wait is only ever
     * paid on the first evening a photograph is new to this device.
     */
    const fetcher = services
      ? async () => {
          await searchReadyRef.current;
          if (cancelled) return null;
          const image = await services.fetchBackdrop(backdropId);
          if (!image) return null;
          return new Blob([image.bytes as BlobPart], { type: image.contentType });
        }
      : null;
    void loadBackdrop(backdropId, fetcher).then((blob) => {
      if (cancelled || !blob) return;
      retireBackdropUrl();
      backdropResolvedRef.current = backdropId;
      backdropUrlRef.current = URL.createObjectURL(blob);
      setBackdropUrl(backdropUrlRef.current);
    });
    return () => {
      cancelled = true;
    };
  }, [backdropId, services, retireBackdropUrl]);

  // The unmount is the one exit the effect above deliberately does not
  // handle, so the last URL still gets its revocation.
  useEffect(() => retireBackdropUrl, [retireBackdropUrl]);

  /**
   * The staff gate's answer to a photograph that is wrong *today*: take it
   * off this device, now, with no network and no editor. Written through to
   * the stored binding so the ~4am reload keeps it off, and healed the way
   * every optional binding field heals — the next rebind re-reads the row and
   * wears whatever the gathering says by then. The event itself is untouched;
   * fixing the photograph for every kiosk is still Tuesday's job in the
   * editor.
   */
  const hideBackdrop = useCallback(() => {
    if (binding) {
      const shorn = { ...binding, kioskBackdropId: null };
      writeBinding(shorn);
      setBinding(shorn);
    }
    // Back to the door: the volunteer's confirmation is the idle screen
    // standing there plain.
    setOverlay(null);
  }, [binding]);

  /**
   * The languages screen's answer to a switch that is wrong *today* — the pins
   * taken off this device now, with no network and no re-pairing. Built like
   * `hideBackdrop`: written through so the ~4am reload keeps them off, and the
   * idle screen standing there in English is the confirmation.
   *
   * It used to be a row on the staff menu, one press from a queue and undoable
   * only by an administrator retiring the device. It is the quiet control on
   * the screen that can also put them back — the same words in the same order
   * for anyone told the old script over the phone.
   *
   * It no longer closes the overlay, and that is the safety rather than an
   * oversight: while it did, a thumb that landed on it instead of **Done**
   * produced exactly the confirmation **Done** would have — the idle screen —
   * and the deletion was invisible until the next family. Staying put makes
   * the mistake visible where it was made and the undo one tap per language.
   */
  const englishOnly = useCallback(() => setPins([]), [setPins]);

  /* ---- The journal and the room ------------------------------------------ */

  /*
   * The journal, as React sees it.
   *
   * Re-read once per burst of changes rather than once per change: a pass that
   * lands twenty-five records removes them one key at a time, and a re-read
   * parses every record the tablet holds — after a long outage, hundreds. The
   * tap's own records do not wait for this; `onConfirm` adds them itself.
   */
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | null = null;
    const unsubscribe = subscribeJournal(() => {
      if (timer !== null) return;
      timer = setTimeout(() => {
        timer = null;
        setJournal(journalRecords());
      }, 0);
    });
    return () => {
      unsubscribe();
      if (timer !== null) clearTimeout(timer);
    };
  }, []);

  /*
   * Whatever the old retry queue left on this tablet becomes records, once —
   * the first boot of this bundle. Before the uploader starts, so its first
   * pass sends them.
   */
  useEffect(() => {
    const stored = readBinding();
    if (migrateLegacyQueue(stored ? { eventId: stored.eventId, title: stored.title } : null) > 0) {
      setJournal(journalRecords());
    }
  }, []);

  // Written when it changes; cleared with the rest of the evening in
  // `leaveGathering`.
  useEffect(() => {
    if (room) writeRoom(room);
  }, [room]);

  /* ---- Boot: load Firebase after first paint, restore the session -------- */

  useEffect(() => {
    let cancelled = false;
    void import('./services').then(async (loaded) => {
      if (cancelled) return;
      setServices(loaded);
      const restored = await loaded.restoredSession();
      if (cancelled) return;
      setUid(restored.uid);
      if (!restored.uid) {
        /*
         * No session, or one from before kiosks had identities of their own,
         * signed out just now. Either way the gathering goes with it: pairing
         * leads to the chooser, and a binding made under a session that no
         * longer exists must not be what the next session wakes up bound to.
         */
        clearBinding();
        setBinding(null);
        clearRoom();
        setRoom(null);

        /*
         * Unless the tablet was staged with a pairing in its start URL, which
         * is how a managed tablet arrives: reset in an office, booted into the
         * kiosk with nobody in the room, and no volunteer to read six
         * characters to. `takePairLink` removes it from the address before we
         * do anything with it — it is a credential, and this page is going to
         * stay open for weeks.
         *
         * Failure is not an error state. An expired or spent link, or a wifi
         * blip, lands on the pairing screen, which is where this boot was going
         * anyway and which still works by hand.
         */
        const link = takePairLink();
        if (link) {
          const claimed = await loaded.pollPairing(link.code, link.secret).catch(() => 'gone');
          if (cancelled) return;
          if (typeof claimed === 'object') {
            setUid(claimed.uid);
            setPairingReason(null);
            setPhase('choosing');
            return;
          }
        }

        setPairingReason(restored.reason === 'updated' ? { kind: 'updated' } : null);
        setPhase('pairing');
        return;
      }
      const stored = readBinding();
      const live = stored !== null && bindingIsLive(stored, Date.now());
      /*
       * A binding that did not survive the night is put down here, not left for
       * the clock.
       *
       * The chooser is already what this kiosk shows — the phase below sees to
       * that — but the dead binding stayed in state and on disk until the first
       * tick a minute later, and a tablet opened and closed inside that minute
       * carried last Sunday's gathering to the next boot, and the one after
       * that. Nothing else is loaded yet at this point in the boot, so this is
       * the whole teardown: there is no register, no arrival, no label log and
       * no printing module to forget them from.
       */
      if (stored && !live) {
        clearBinding();
        setBinding(null);
        clearRoom();
        setRoom(null);
      }
      setPhase(live ? 'ready' : 'choosing');
    });
    return () => {
      cancelled = true;
    };
  }, []);

  /* ---- Printing: only if this device has a printer ----------------------- */

  /*
   * Behind its own dynamic import, and behind a localStorage check before that.
   * The check is the point: most kiosks have no printer, and this graph is the
   * rasteriser plus a WebUSB transport. `getPairedDevices` needs no user gesture,
   * so a printer paired weeks ago is reopened silently here.
   *
   * The setup screen is the other way in, and has to be: a kiosk being given a
   * printer for the first time has nothing in localStorage to gate on, and the
   * module is what knows how to ask the browser for a device.
   */
  /*
   * The overlay counts as well as the phase, and leaving it out was a trap.
   *
   * The reasoning above is why `phase === 'printer'` is here at all: a kiosk
   * being given a printer for the first time has nothing in localStorage to gate
   * on. The staff screen opens the same screen as an overlay — the kiosk stays
   * bound — which bypassed that clause, so on a kiosk that has never had a
   * printer the module was never fetched and the screen sat on `Loading…` with
   * nothing on it to press. The gate's own clock is no way out either: it
   * re-arms on every pointer event, so tapping a dead-looking tablet is what
   * holds it there.
   */
  /*
   * From the state, not from `hasConfiguredPrinter()`. The function is a
   * localStorage read and a JSON.parse, and this line used to call it on every
   * render — which is every keystroke, so the profiler found the kiosk parsing
   * the same forty bytes of printer config once per letter typed (~20ms over
   * six letters at a Pi-3-class throttle). `printerConfig` was read from the
   * same key at mount and is re-read at every printer-screen exit; the one
   * window in which the module writes the key without that state catching up —
   * pairing or reconfiguring, mid-setup — is a window in which the first two
   * clauses are true anyway, because the printer screen is what is up.
   */
  /*
   * `chooserPrints` is the clause that reaches the kiosk this campaign is
   * about: one that has never had a printer, on a Sunday whose nursery prints.
   * It fetches the chunk while the volunteer is still reading the rows, so the
   * connect in the chooser's foot is live by the time a finger reaches it. A
   * kiosk whose day has no printing row still never fetches it.
   */
  /*
   * `policyGranted` is the clause that reaches a *managed* tablet. A kiosk
   * staged from `docs/tablet-management.md` has the printer granted to the
   * origin by Chrome policy and no config of its own, so none of the four
   * clauses above fire on a warm boot into a bound gathering: the chooser is
   * not up to report a printing row, and the config it would have written does
   * not exist yet. The probe is a bare `getDevices()` and never the chunk —
   * see `policyGrant.ts`, and the budget gate it is written around.
   */
  const wantsPrinting =
    phase === 'printer' ||
    overlay?.kind === 'printer' ||
    printerConfig !== null ||
    chooserPrints ||
    policyGranted;

  useEffect(() => {
    // Only worth asking while the answer could still change anything: a kiosk
    // that already has a config is loading the chunk regardless.
    if (printerConfig !== null) return;
    let cancelled = false;
    void hasGrantedPrinter().then((granted) => {
      if (!cancelled && granted) setPolicyGranted(true);
    });
    return () => {
      cancelled = true;
    };
  }, [printerConfig]);

  useEffect(() => {
    if (!wantsPrinting) return;
    let cancelled = false;
    void import('./printing').then((loaded) => {
      if (cancelled) return;
      setPrinting(loaded);
      void loaded.ready();
    });
    return () => {
      cancelled = true;
    };
  }, [wantsPrinting, printerConfig]);

  useEffect(
    () =>
      printing?.subscribe((next) => {
        /*
         * The edge into `ready`, which is the only transition anything here
         * reacts to. A ref rather than the state it mirrors, because this runs
         * outside React's own update and must not read a value a batched
         * render has not committed yet.
         */
        const wasReady = printerKindRef.current === 'ready';
        printerKindRef.current = next.kind;
        if (next.kind === 'ready' && !wasReady) {
          setRecovered({ atMs: Date.now(), byPress: next.cause === 'press' });
        }
        setPrinterState(next);
        // Any emission is an answer, so the account of a press that produced
        // none does not outlive it.
        setListCameBackEmpty(false);
      }),
    [printing],
  );

  /*
   * The three things the chooser's strip can do, done in place.
   *
   * Called straight out of a `useTap` handler so `requestDevice` is inside the
   * press's own transient activation — none of these navigates, because a
   * control reading *Connect the printer again* whose effect is *open a screen
   * with another button on it* is not true at the moment it is read, and
   * unpaired is the one state only a human press on the browser's own chooser
   * can fix.
   */
  const connectPrinter = useCallback(() => {
    if (!printing) return;
    setListCameBackEmpty(false);
    void printing
      .pairPrinter(printerConfig ?? { model: DEFAULT_PRINTER_MODEL, label: DEFAULT_PRINTER_LABEL })
      .then((found) => {
        if (found) setPrinterConfig(readPrinterConfig());
        else setListCameBackEmpty(true);
      });
  }, [printing, printerConfig]);

  const lookAgainForPrinter = useCallback(() => {
    setListCameBackEmpty(false);
    void printing?.ready(printing.LOOK_AGAIN);
  }, [printing]);

  const printTestLabel = useCallback(() => {
    setListCameBackEmpty(false);
    printing?.testPrint(locale);
  }, [printing, locale]);

  /*
   * The one thing a label needs that the printing chunk cannot fetch for itself.
   *
   * `services.ts` is the only module under src/kiosk/ allowed to import
   * Firebase, so the printing module is handed the callable rather than reaching
   * for it — see `AllergySource`. Here because this is where both chunks are
   * known to have landed, and cleared on the way out so a module kept alive by a
   * dynamic import cannot go on holding a reference to a torn-down session.
   */
  useEffect(() => {
    if (!printing) return;
    printing.setAllergySource(services ? services.fetchAllergyNote : null);
    return () => printing.setAllergySource(null);
  }, [printing, services]);
  /* ---- Registration: only once somebody asks for it ---------------------- */

  useEffect(() => {
    if (registering === null || registration !== null) return;
    let cancelled = false;
    void import('./registration').then((loaded) => {
      if (!cancelled) setRegistration(loaded);
    });
    return () => {
      cancelled = true;
    };
  }, [registering, registration]);

  /* ---- Bound: load the roster, the index, who is already here ------------ */

  /*
   * Background data lands as a transition, and the split is deliberate.
   *
   * A roster refetch commits four hundred new student objects into state, and
   * every memo keyed on `students` recomputes in the render that follows —
   * which used to be one synchronous frame. Measured on a Pi-3-class throttle,
   * that frame is the worst stutter the kiosk has outside a boot: the
   * pulse-refetch scenario's longest task, landing under whoever happens to be
   * typing. `startTransition` makes that render interruptible, so a keystroke
   * arriving mid-commit is answered first and the roster finishes landing
   * around it. Numbers in docs/kiosk-performance.md.
   *
   * Only the *background* landings come through here: pulse-driven refetches,
   * the hydrate reads behind a warm boot, the five-minute register poll, the
   * church-wide sweep. Everything a person is watching for stays synchronous —
   * the optimistic tick in `onConfirm`, and a just-registered family entering
   * the roster in `onRegistered` — because an interruptible answer to a
   * question somebody is standing at the screen asking is a screen that
   * flickers its truth in late.
   *
   * And a read that says what the kiosk already holds keeps the copy it holds:
   * a warm boot lands all three of its own caches a second time, and a new
   * object is a new search and a new inversion of the phone index, for the
   * screen that is already up. See `unchanged.ts`.
   */
  const landStudents = useCallback((students: KioskStudent[]) => {
    // What the server cannot tell this tablet tonight, kept over what it did
    // — see `allergicTonightRef`. The rest of the row is the read's: a
    // reviewer may have corrected the name or the grade since.
    const flagged = allergicTonightRef.current;
    const landed =
      flagged.size === 0
        ? students
        : students.map((student) =>
            flagged.has(student.id) && !student.hasAllergies
              ? { ...student, hasAllergies: true }
              : student,
          );
    startTransition(() => setStudents((held) => (sameRoster(held, landed) ? held : landed)));
  }, []);
  const landLast4 = useCallback((last4: Record<string, string[]>) => {
    startTransition(() => setLast4Index((held) => (sameIndex(held, last4) ? held : last4)));
  }, []);
  const landScope = useCallback((scope: KioskParticipation) => {
    startTransition(() => setScope((held) => (sameScope(held, scope) ? held : scope)));
  }, []);

  /**
   * One read of who is here, into the register's half of the room.
   *
   * Lands as a transition like the rest of the background reads — a lobby
   * mid-queue must not stutter for it — and only onto the room it was asked
   * for: a read that comes back after the kiosk has moved on says nothing
   * about the gathering it is on now. A failed read leaves the room as it was.
   */
  const readRegister = useCallback((loaded: KioskServices, bound: KioskBinding) => {
    const startedAtMs = Date.now();
    void loaded
      .fetchAttendance(bound.eventId)
      .then((register) => {
        startTransition(() => {
          setRoom((held) =>
            held && held.eventId === bound.eventId ? afterRead(held, register, startedAtMs) : held,
          );
        });
      })
      .catch(() => {});
  }, []);

  const hydrate = useCallback(
    (loaded: KioskServices, bound: KioskBinding) => {
      const rosterLanded = loaded.loadRoster(landStudents).then(landStudents);
      const phonesLanded = loaded.loadPhoneIndex(landLast4).then(landLast4);
      /*
       * The moment this kiosk is searchable, for the one consumer that has
       * agreed to wait for it: the backdrop's network fetch. A photograph on
       * lobby wifi contends with the reads a queue is actually waiting on, so
       * it goes last — behind the roster and the phone index, the two that
       * make a family findable. `allSettled` because a failed roster read
       * must not also strand the photograph: the point is ordering, not
       * success.
       */
      searchReadyRef.current = Promise.allSettled([rosterLanded, phonesLanded]);
      // Per binding rather than per boot: a kiosk moved from Friday to Sunday
      // is a kiosk asking about a different set of children.
      void loaded.loadParticipation(bound.predictsFrom, landScope).then(landScope).catch(() => {});
    },
    [landStudents, landLast4, landScope],
  );

  /**
   * One poll of the pulse, and the refetches it routes to.
   *
   * Revisions are opaque change markers, compared with `!==` and never
   * ordered. Everything in here is void-and-swallow: a pulse failure must
   * never surface on the glass, and the next tick tries again.
   */
  const onPulse = useCallback(async () => {
    if (!services || !binding) return;
    const seen = pulseRef.current;
    const fresh = await services.fetchPulse();
    if (!fresh) return; // No signal — the TTLs the loaders run under govern.

    const next = {
      roster: fresh.roster,
      phones: fresh.phones,
      participation: fresh.participation,
      printServer: fresh.printServer,
    };
    pulseRef.current = next;
    services.rememberPulse(next);
    // First sighting ever (storage-cold boot): hydrate has just loaded
    // everything this could refetch, so seeing the revs is enough.
    if (!seen) return;

    if (fresh.roster !== seen.roster) void services.refetchRoster(landStudents);
    if (fresh.phones !== seen.phones) void services.refetchPhoneIndex(landLast4);
    if (fresh.participation !== seen.participation) {
      void services.refetchParticipation(binding.predictsFrom, landScope);
    }
    // A pulse cached before the print server existed reads zero here, so the
    // first poll after an upgrade fetches it — see `CachedPulse.printServer`.
    // Then the printing module, if it is loaded, reconnects with what the
    // kiosk now holds: a rotated token clears "refused this kiosk's key"
    // without a visit, and a cleared card lets the printer go.
    if (fresh.printServer !== seen.printServer) {
      void services.refetchPrintServer().then(() => printingRef.current?.printServerChanged());
    }
  }, [services, binding, landStudents, landLast4, landScope]);

  /* ---- Leaving a gathering ----------------------------------------------- */

  /**
   * Everything the kiosk holds about the gathering it was on, put down at once.
   *
   * One function because there are two doors out — a volunteer choosing
   * **Leave** on the staff gate, and the clock below reaching the end of the
   * evening — and they were clearing different halves of the same state. The
   * clock's half was the dangerous one to get wrong: it dropped the register
   * and kept `forgetGathering`'s side of it, so a kiosk that unbound itself at
   * the end of a nursery Sunday sat in the lobby all week still holding that
   * morning's allergy notes and the list of which children had a name tag
   * printed. Which door was used is not a fact about how much a lobby tablet
   * should remember.
   *
   * `phase` moves only off `ready`: the expiry clock runs in every phase, and a
   * kiosk on its pairing screen or halfway through printer setup must not be
   * pushed to the chooser by a binding it is not looking at.
   */
  const leaveGathering = useCallback(() => {
    printingRef.current?.forgetGathering();
    clearBinding();
    setBinding(null);
    setBuffer('');
    setOverlay(null);
    setRegistering(null);
    // The room goes; the journal stays. A tap still on the tablet is a fact
    // about a child, not about which gathering the kiosk is showing, and it
    // goes to Tally whatever the kiosk is set to next.
    setRoom(null);
    clearRoom();
    setCheckedInAtMs(new Map());
    setReprintedIds(new Set());
    setRegisteredIds(new Set());
    allergicTonightRef.current = new Set();
    setOwedTicked(new Set());
    setOwedSent(null);
    setRecovered(null);
    setSentId(null);
    setPhase((current) => (current === 'ready' ? 'choosing' : current));
    // The row says idle rather than last Sunday. Fire and forget: a kiosk
    // being put down is not a kiosk anybody is waiting on.
    void services?.reportStanding(null);
  }, [services]);

  /**
   * This device is nobody any more: put the gathering down, sign out, and show
   * the code with the reason above it.
   *
   * Reached from `checkStanding` only — the one place that can tell a refusal
   * about this kiosk from a refusal about a child. The journal is deliberately
   * kept: the device id survives, so a kiosk paired again is the same uid, and
   * what it could not send lands when it is back.
   */
  const retire = useCallback(
    (reason: PairingReason) => {
      leaveGathering();
      setUid(null);
      setPairingReason(reason);
      setPhase('pairing');
      void services?.unpair().catch(() => {});
    },
    [leaveGathering, services],
  );

  /**
   * The printer as the Kiosk page should hear of it — see `KioskPrinterReport`.
   *
   * A ref rather than a dependency of `checkStanding`, because the report goes
   * out on the register's tick and must not re-wire the uploader every time
   * the printer's state moves. Null is a kiosk with no printer; undefined is
   * a kiosk whose printing module has not said anything yet, which leaves the
   * row's last word standing.
   */
  const printerReportRef = useRef<KioskPrinterReport | null | undefined>(undefined);
  printerReportRef.current = ((): KioskPrinterReport | null | undefined => {
    if (!printerConfig) return null;
    if (!printerState || printerState.kind === 'idle') return undefined;
    const connection = connectionOf(printerConfig);
    const state: KioskPrinterReport['state'] =
      printerState.kind === 'ready'
        ? printerState.fallback === 'usb'
          ? 'fallback'
          : 'ready'
        : printerState.kind === 'unpaired'
          ? 'unpaired'
          : 'trouble';
    return {
      kind: connection.kind,
      state,
      name: connection.kind === 'server' ? connection.printerName : null,
    };
  })();

  /**
   * Reports to the device row, and acts on what the row says back.
   *
   * On a timer while bound (the register poll's own tick), at the moment of
   * binding, and after any refused write — see `reportStanding` in services
   * for why the report is the oracle. `unknown` is the network, and means
   * nothing; the next tick tries again.
   */
  const checkStanding = useCallback(
    async (bound: KioskBinding | null) => {
      if (!services) return;
      await services.reportStanding(bound, printerReportRef.current).then((outcome) => {
        if (outcome === 'retired') retire({ kind: 'retired', atMs: Date.now() });
        else if (outcome === 'updated') retire({ kind: 'updated' });
      });
    },
    [services, retire],
  );

  /* ---- The uploader: the journal's one way out ---------------------------- */

  /**
   * What a refused upload asks — the standing report, with the gathering the
   * kiosk is on right now. A ref, because the uploader is made once and must
   * not report last Sunday's binding, or none while it is bound.
   */
  const standingRef = useRef<() => void>(() => {});
  standingRef.current = () =>
    void checkStanding(binding && bindingIsLive(binding, Date.now()) ? binding : null);

  /*
   * Made once the services chunk is here. See `uploader.ts` for what it
   * promises; everything it touches is injected, so this is the whole of the
   * wiring.
   */
  const uploader = useMemo(() => {
    if (!services) return null;
    return services.createUploader({
      records: journalRecords,
      remove: removeRecord,
      noteAttempt,
      land: (request) => services.landRecords(request),
      probe: () => services.reachTally(),
      isRefusal,
      onRefused: () => standingRef.current(),
      reached,
      unreached: () => unreached(),
      settled: (record, outcome) => {
        const nowMs = Date.now();
        setRoom((held) => (held ? afterLanding(held, record, outcome, nowMs) : held));
      },
    });
  }, [services]);

  /*
   * In every phase with a session — bound, on the chooser, behind the staff
   * gate, on the printer screen — and in none without one. The old retry ran
   * only while the kiosk was bound, so an outage that outlasted the gathering
   * sat on the tablet until somebody set it to one again. On the pairing
   * screen there is no session to send with: the records wait, and the first
   * pass after pairing picks them up.
   */
  useEffect(() => {
    if (!uploader || !uid) return;
    return uploader.start();
  }, [uploader, uid]);

  /* ---- What the kiosk says about its records ----------------------------- */

  /** The pass under way and what stopped the last one, for the words below. */
  const [upload, setUpload] = useState<UploaderState>({ sending: null, lastProblem: null });
  useEffect(() => (uploader ? uploader.subscribe(setUpload) : undefined), [uploader]);

  /**
   * Since when this kiosk has been out of touch with Tally, or null — see
   * `touch.ts`. What **Leave**, *First time here?* and the staff notice on
   * the front door hang off; none of them is sync.
   */
  const [outOfTouchAt, setOutOfTouchAt] = useState<number | null>(outOfTouchSince);
  useEffect(() => subscribeTouch(setOutOfTouchAt), []);

  /*
   * Back in touch, report at once rather than on the next five-minute poll:
   * Tally judges "quiet" by this report (`quietOn`), and until it lands the
   * event page and the counselors' list call the kiosk quiet. Only with a
   * session; on the pairing screen there is nobody to report as.
   */
  const wasOutOfTouch = useRef(outOfTouchAt !== null);
  useEffect(() => {
    if (outOfTouchAt !== null) {
      wasOutOfTouch.current = true;
      return;
    }
    if (!wasOutOfTouch.current || !uid) return;
    wasOutOfTouch.current = false;
    standingRef.current();
  }, [outOfTouchAt, uid]);

  /*
   * Out of touch for ten minutes: past a blip, and long enough that somebody
   * may be wondering whether the kiosk still works. The notice it arms is
   * below, beside the owed one.
   */
  const [longOutOfTouch, setLongOutOfTouch] = useState(false);
  useEffect(() => {
    setLongOutOfTouch(false);
    if (outOfTouchAt === null) return;
    const timer = setTimeout(
      () => setLongOutOfTouch(true),
      Math.max(0, outOfTouchAt + OFFLINE_NOTICE_AFTER_MS - Date.now()),
    );
    return () => clearTimeout(timer);
  }, [outOfTouchAt]);

  const checkIns: CheckInsSummary = {
    count: journal.length,
    held: journal.length > 0 ? heldInMemoryCount() : 0,
    problem: upload.lastProblem,
    oldestAtMs: journal[0]?.tappedAtMs ?? null,
  };
  const checkInsLine = useCheckInsLine(checkIns);

  /*
   * The Check-ins screen, behind an import rather than in the first paint:
   * it is staff glass, opened on the rare evening something is waiting, and
   * the first paint's budget is for what a family needs before the network
   * answers (scripts/check-kiosk-budget.mjs). Fetched as soon as the services
   * chunk is in rather than when somebody opens it, and that is the point: the
   * kiosk's worker caches only what it has seen fetched, and this is the one
   * screen that must open with the internet already gone.
   */
  const [checkInsModule, setCheckInsModule] = useState<typeof CheckInsModule | null>(null);
  const wantsCheckIns = overlay?.kind === 'check-ins';
  useEffect(() => {
    if (!services || checkInsModule) return;
    let cancelled = false;
    import('./screens/CheckInsScreen')
      .then((loaded) => {
        if (!cancelled) setCheckInsModule(loaded);
      })
      .catch(() => {
        // A tablet that booted offline onto a bundle it never fetched this
        // chunk for. The screen says *Loading…*, and opening it again — or the
        // next boot — tries again.
      });
    return () => {
      cancelled = true;
    };
  }, [services, checkInsModule, wantsCheckIns]);

  /** A name for a record that carries none — a pickup — off the roster. */
  const studentsById = useMemo(
    () => new Map(students.map((student) => [student.id, student])),
    [students],
  );
  const nameOf = useCallback(
    (studentId: string) => {
      const student = studentsById.get(studentId);
      return student ? `${student.firstName} ${student.lastName}` : null;
    },
    [studentsById],
  );

  /* ---- The bound kiosk: register, pulse, standing ------------------------- */

  useEffect(() => {
    if (phase !== 'ready' || !services || !binding) return;
    hydrate(services, binding);
    // Seed (or catch up) within a tick of binding rather than a poll later.
    void onPulse();
    /*
     * The register is read once the binding has been reported, never beside it:
     * the rules let a kiosk read the register of the gathering its row names.
     * Asked for at the same moment, the read was refused, and nobody who had
     * arrived before the kiosk was set showed as here until the next poll.
     */
    const reportThenRead = () =>
      void checkStanding(binding).then(() => readRegister(services, binding));
    reportThenRead();

    const present = setInterval(() => {
      /*
       * The register replaces the register's half of the room rather than
       * adding to it; this tablet's own taps stand on top of it until a read
       * has spoken for them. So a staff undo on the main app is picked up here,
       * on the next read, not on the next rebind — see `room.ts`.
       */
      reportThenRead();
    }, PRESENT_REFRESH_MS);
    const pulse = setInterval(() => void onPulse(), PULSE_POLL_MS);

    return () => {
      clearInterval(present);
      clearInterval(pulse);
    };
  }, [phase, services, binding, hydrate, onPulse, checkStanding, readRegister]);

  /* ---- The screen: awake for as long as this page is on it ---------------- */

  /*
   * Every phase, not just `ready`. A kiosk showing its pairing code is a kiosk
   * somebody is walking back and forth to a laptop to approve, and a screen that
   * sleeps between the two trips is the one that loses the code. Unconditional
   * for the same reason it is unconditional in wakeLock.ts: there is no state
   * this app can be in where a lobby screen going dark is what anybody wanted.
   */
  useEffect(() => keepScreenAwake(), []);

  /* ---- The gathering's colours ------------------------------------------ */

  /*
   * Worn while bound, and taken off the moment the binding goes.
   *
   * Keyed on the binding rather than on `phase` on purpose. src/kiosk/main.tsx
   * has already put a live binding's colours on the document before this
   * component first rendered — that is what stops a themed kiosk booting navy —
   * and `phase` spends the first few hundred milliseconds on `booting` while
   * the Firebase chunk loads. Reacting to the phase would strip the theme for
   * exactly that window and paint it back, which is the flash the pre-paint
   * apply exists to avoid.
   *
   * The liveness test is the same one main.tsx makes: an expired binding is
   * still in state until the clock below clears it, and a kiosk on its way to
   * the chooser is not at any gathering.
   */
  useEffect(() => {
    const wearing = binding && bindingIsLive(binding, Date.now()) ? binding : null;
    applyKioskTheme(wearing?.kioskGround, wearing?.kioskPalette);
  }, [binding]);

  /* ---- The clock: binding expiry and the nightly reload ------------------ */

  /**
   * Whether there is anybody in front of this kiosk.
   *
   * Nobody on it, or nobody on it for long enough. The first test is what is on
   * screen and the second is when the glass was last touched, and everything
   * below needs only one of them. On its own the first is a guard a parent can
   * leave latched: a query typed at ten past eight and walked away from is "in
   * use" for as long as the page lives, which is weeks — so the evening ended,
   * the gathering was over, and the kiosk stayed on it. See ABANDONED_MS.
   */
  const unattended = useCallback(
    () => idleRef.current || Date.now() - touchedAtRef.current >= ABANDONED_MS,
    [],
  );

  /** One look at "is this gathering still on?" — for the clock and for a wake. */
  const sweepBinding = useCallback(() => {
    if (!unattended()) return;
    if (binding && !bindingIsLive(binding, Date.now())) leaveGathering();
  }, [binding, leaveGathering, unattended]);

  /** Set once the reload is under way, so the next tick does not start another. */
  const reloadingRef = useRef(false);
  /** When this page came up, for a kiosk whose disk cannot remember the night. */
  const [loadedAt] = useState(() => new Date());

  useEffect(() => {
    const tick = setInterval(() => {
      sweepBinding();
      // A page that runs for weeks needs a moment to shed what Chromium
      // accumulates; 4am while unbound-or-idle is that moment, and the
      // no-cache kiosk.html makes it double as the update channel.
      /*
       * Not while a record is held only in this page — the one state in which
       * a reload can still lose one (see `journal.ts`) — and not while the
       * roster or phone index was given up to make room for one and the kiosk
       * cannot fetch it back: a reload then would leave the door finding
       * nobody. The uploader and the next read put both right the moment Tally
       * answers, and the next night's hour is soon enough.
       */
      if (
        unattended() &&
        isQuietHour() &&
        (!binding || !bindingIsLive(binding, Date.now())) &&
        heldInMemoryCount() === 0 &&
        !(outOfTouchSince() !== null && doorCachesWereGivenUp())
      ) {
        // The ref covers this page while the printer closes; the claim covers
        // the pages after it, which come up inside the same hour.
        if (reloadingRef.current || !claimNightlyReload(loadedAt)) return;
        reloadingRef.current = true;
        // Let go of the printer first. The reload is what drops the WebUSB
        // handle, and an interface released on purpose is one the next page
        // cannot race the browser's teardown for. Capped inside, so a close
        // that hangs cannot hold the reload up.
        void (printing ? printing.closePrinter('reload') : Promise.resolve()).finally(() => {
          window.location.reload();
        });
      }
    }, 60_000);
    return () => clearInterval(tick);
  }, [binding, loadedAt, printing, sweepBinding, unattended]);

  /*
   * And again the moment the kiosk is looked at.
   *
   * The interval is not the whole answer, because a tablet is not a page that
   * runs uninterrupted: a kiosk app switched away from — or a screen locked
   * with the browser behind it — has its timers frozen by the platform, and an
   * installed PWA brought back days later comes back to *the same page*, with
   * the binding it had when it went away. It cannot be a reload either, which
   * is what makes this different from the boot path: nothing re-reads the clock
   * on the way back in, so the first thing the volunteer opening the app saw
   * was last week's gathering, and the interval's next tick was up to a minute
   * behind them.
   *
   * `pageshow` as well as `visibilitychange`, because a restore out of the
   * back/forward cache is the other way a frozen page resumes and it does not
   * always come with a visibility change. Both land on the same idempotent
   * sweep — a binding that is still live is left exactly alone.
   */
  useEffect(() => {
    const wake = () => {
      if (document.visibilityState === 'visible') sweepBinding();
    };
    document.addEventListener('visibilitychange', wake);
    window.addEventListener('pageshow', wake);
    return () => {
      document.removeEventListener('visibilitychange', wake);
      window.removeEventListener('pageshow', wake);
    };
  }, [sweepBinding]);

  /* ---- Input ------------------------------------------------------------- */

  const onKey = useCallback((key: KioskKey) => {
    setBuffer((current) => {
      if (key.kind === 'clear') return '';
      if (key.kind === 'backspace') return current.slice(0, -1);
      // Unreachable: search renders the keyboard without a shift key, because
      // it folds case anyway. Handled rather than cast, so the day somebody
      // gives search a shift key this is a decision and not a crash.
      if (key.kind === 'shift') return current;
      const next = current + (current === '' ? key.value.trimStart() : key.value);
      if (next.length > MAX_BUFFER) return current;
      // Four digits answer the phone index completely; a fifth is noise.
      if (/^\d{5,}$/.test(next)) return current;
      /*
       * A mark on digits is a miss, not a query. The keyboard's ’ and - sit
       * under ⌫, and a correction that lands low used to turn "7788" into
       * "7788-", which is no longer a phone query: the family's rows vanished
       * behind a name search that matches nobody and the register door filled
       * the screen. Refused like the fifth digit — the key still buzzes, the
       * readout still says 7788, and the next press lands where it was aimed.
       */
      if (/^\d+$/.test(current) && /^['’-]$/.test(key.value)) return current;
      return next.replace(/\s{2,}/g, ' ');
    });
  }, []);

  /* ---- Looking again, for somebody the cached roster does not hold -------- */

  /*
   * A family who cannot find themselves is usually a family somebody added
   * minutes ago — at the welcome desk, or in Tally while they queued — and the
   * kiosk's roster is up to six hours old by design. "Please see a leader" is
   * the right last word, but it should not be the first one when the answer is
   * one read away.
   *
   * Offered rather than automatic: an empty result is the common shape of a
   * half-typed name, and sweeping the church on every keystroke that matches
   * nobody is how a lobby full of parents becomes a rate limit.
   */
  const refreshedAtRef = useRef(0);

  // A cleared buffer is the next person at the kiosk, and they are owed the
  // offer this one got — except while a read is actually in flight, which is
  // the one state that must survive them walking away from it, or a second tap
  // would start a second sweep of the church behind the first.
  useEffect(() => {
    if (buffer === '') {
      setRefresh((current) => (current === 'refreshing' ? current : 'idle'));
    }
  }, [buffer]);

  /**
   * The sweep in flight, if there is one.
   *
   * A ref rather than the `refresh` state it used to be guarded by, for two
   * reasons. It is synchronous, so two calls in the same tick cannot both find
   * "not refreshing" and start two sweeps of the church. And it is a promise,
   * so a second asker can *wait on the first one's read* rather than being
   * told there is nothing to wait for — which is what the button now needs:
   * pressing it while the silent sweep is already running has to keep the
   * spinner up until that read lands, not for a token second and a half.
   */
  const sweepRef = useRef<Promise<void> | null>(null);

  const runSweep = useCallback((): Promise<void> => {
    if (!services) return Promise.resolve();
    if (sweepRef.current) return sweepRef.current;
    // Already answered, for anybody who asks inside the window. The read that
    // matters happened; saying so costs nothing and skips the sweep.
    if (Date.now() - refreshedAtRef.current < REFRESH_COOLDOWN_MS) {
      setRefresh('done');
      return Promise.resolve();
    }
    setRefresh('refreshing');
    // Each half lands on its own: a name that has arrived shows up without
    // waiting behind a rebuild of every phone number in the church, and a half
    // that failed leaves what the kiosk already held alone.
    const sweep = services
      .refreshDirectory(landStudents, landLast4)
      .then(() => {
        refreshedAtRef.current = Date.now();
        setRefresh('done');
      })
      .catch(() => setRefresh('failed'))
      .finally(() => {
        sweepRef.current = null;
      });
    sweepRef.current = sweep;
    return sweep;
  }, [services, landStudents, landLast4]);

  /* ---- Check-in and pickup ------------------------------------------------ */

  /**
   * What tapping this student would do, right now.
   *
   * On a gathering that does not track check-out this is the behaviour the
   * kiosk has always had: check them in, or tell them they already are. Where
   * it does, a present child becomes a check-out and a checked-out one is done.
   */
  /**
   * Whether this gathering produces stickers at all.
   *
   * Asked once, here, so the warm and the print cannot disagree — and so a
   * gathering that prints nothing never reaches the printing module, rather than
   * reaching it and being turned away inside. `printing.warmLabel` and
   * `printLabel` check the template too, which is not redundant: they are also
   * reachable from the printer screen, and a module that trusts its caller about
   * something this cheap to verify is a module that will one day be wrong.
   */
  const prints = printing !== null && !!binding?.labelTemplate;

  const intentFor = useCallback(
    (student: KioskStudent): KioskIntent => {
      if (!presentIds.has(student.id)) return 'check-in';
      if (!binding?.requiresCheckOut) return 'done';
      return checkedOutIds.has(student.id) ? 'done' : 'check-out';
    },
    [presentIds, checkedOutIds, binding],
  );

  /** Inverted once per index rather than once per tap. See family.ts. */
  const familyDigits = useMemo(() => buildFamilyDigits(last4Index), [last4Index]);

  /**
   * The roster the front door searches: the children who belong to *this*
   * gathering.
   *
   * The kiosk used to search every active student in Tally, which is not the
   * population standing in front of it. A parent at Friday Fellowship typing
   * four digits could be shown a family who has only ever come to Sunday
   * nursery, and — because four digits are four digits — a newcomer could be
   * shown somebody else's children, sorted, spelled correctly, and looking
   * exactly like the answer.
   *
   * The rule is the year look-back the check-in screen already uses to decide
   * who has been to a gathering (`lib/participation.ts`), not the narrower
   * "Recent" prediction: a child who came twice last autumn belongs here, and
   * being asked to register again would be wrong.
   *
   * Three ways out, and all of them widen rather than narrow:
   *
   * - a chain with no history at all scopes to nothing, so the whole roster is
   *   searched. That covers a gathering meeting for the first time, a one-off,
   *   a binding written before this existed, and every kind of failure to read
   *   the aggregate. Scoping switches itself on once a gathering has been run;
   *   there is nothing to configure and nothing to turn off.
   * - anyone on tonight's register is always findable, whatever the aggregate
   *   said at 03:20. They are in the building — a parent must be able to
   *   check them out — and it covers the family who registered at this kiosk
   *   twenty minutes ago.
   * - `widened`, the "Search everyone" row on the no-match panel.
   *
   * Only the front door is scoped. `familyOf` keeps the whole roster, because
   * the point of the confirm screen's list is to *offer* the siblings the
   * prediction does not expect; so does `SiblingScreen`, whose whole population
   * is the children this scope would wrongly exclude.
   */
  /**
   * Whether this search has been widened past the gathering to all of Tally.
   *
   * Real state, set by exactly one thing: the **Search everyone** row on the
   * no-match panel — a control that says what it does, where "I already
   * registered" used to widen as a side effect of a network read nobody could
   * see. One family's worth of lifetime: the buffer-empty effect stands it
   * back down, so the next family at the kiosk starts scoped again.
   *
   * The widening itself is free and instant — the wider roster is already in
   * memory — but the tap that asks for it is not only a widening any more; see
   * `widening` below.
   */
  const [widened, setWidened] = useState(false);
  useEffect(() => {
    if (buffer === '') setWidened(false);
  }, [buffer]);

  /**
   * Whether **Search everyone** is working, which is the whole of its feedback.
   *
   * The button used to widen the pool and then vanish, on the reasoning that a
   * control which has done its job is clutter. What a parent saw was a button
   * disappearing under their finger and a list that still said nothing, with
   * the only evidence of the press being one word changing in the line above —
   * a change nobody watching their own finger is looking at. A press that
   * produces no visible work reads as a press that did not register, and the
   * next thing a parent does about that is find a leader.
   *
   * So it stays on screen and reports instead: its label becomes a spinner
   * while the work runs and comes back when it is done. Staying is not only
   * for the feedback, either — four digits are a small keyspace and names
   * collide, so a family who widened and still sees nobody theirs has a second
   * reason to press it, and a control that removed itself after one use had
   * nothing to offer them.
   *
   * The work behind it is the church-wide re-read: widening only re-searches
   * what this device already holds, and a family added at the welcome desk two
   * minutes ago is not in it. The read is shared with the silent sweep through
   * `sweepRef`, so pressing during one waits on that one rather than starting
   * a second.
   */
  const [widening, setWidening] = useState(false);
  const wideningRef = useRef(false);

  // A spinner belonging to the family who walked away. The read it was waiting
  // on carries on and still lands — `runSweep` owns that, and the next family
  // gets the benefit of it — but the next person's screen must not open on
  // somebody else's busy button.
  useEffect(() => {
    if (buffer !== '') return;
    wideningRef.current = false;
    setWidening(false);
  }, [buffer]);

  const onWiden = useCallback(async () => {
    // A second press while the spinner is up is the same request, not a new
    // one. The button is allowed to be pressed again — it is still there, and
    // a spinner is not a disabled state — it just has nothing new to do.
    if (wideningRef.current) return;
    const alreadyWidened = widened;
    setWidened(true);
    /*
     * When the *widening* answers, that is the whole of the press.
     *
     * The child who belongs to Sunday mornings is on this device already, so a
     * church-wide read here would be spent on a question the free half just
     * answered. Computed from the full roster rather than from `outcome`,
     * which is a memo this render has not recomputed yet.
     *
     * Only the press that turns widening *on* gets that exemption, and the
     * `alreadyWidened` check is what makes the button honest now that it also
     * stands beside a list of results. Pressing it a second time cannot widen
     * anything — the pool is already everybody — so if the exemption applied
     * there too, the press would do nothing at all and say nothing about it.
     * That is the state a parent holding a common name is in: rows on screen,
     * none of them theirs, and the only thing left worth doing is asking the
     * church whether their child was added since this device last looked.
     */
    if (!alreadyWidened && searchStudents(buffer, students, last4Index).results.length > 0) {
      return;
    }

    wideningRef.current = true;
    setWidening(true);

    const started = Date.now();
    try {
      await runSweep();
    } finally {
      /*
       * Held to a floor, deliberately, and only ever felt when the answer is
       * "nobody". An instant return from a search of an entire church is not
       * read as fast, it is read as broken — the same reflex that makes a
       * card reader that beeps immediately feel like it did not read the
       * card. A second and a half is long enough to look like a search and
       * short enough not to be a wait.
       *
       * When the read *does* turn somebody up, nobody sees the end of this:
       * the no-match panel only exists while there are no results, so the
       * button and its spinner leave the screen with it.
       */
      const held = MIN_WIDEN_SPINNER_MS - (Date.now() - started);
      if (held > 0) await new Promise((resolve) => setTimeout(resolve, held));
      wideningRef.current = false;
      setWidening(false);
    }
  }, [runSweep, buffer, students, last4Index, widened]);

  const searchable = useMemo(() => {
    if (widened || scope.participated.size === 0) return students;
    return students.filter(
      (student) => scope.participated.has(student.id) || presentIds.has(student.id),
    );
  }, [students, scope, presentIds, widened]);

  /**
   * The search itself, lifted out of SearchScreen so this file owns the one
   * signal the silent sweep needs: "a completed search found nobody".
   */
  const outcome = useMemo(
    () => searchStudents(buffer, searchable as KioskStudent[], last4Index),
    [buffer, searchable, last4Index],
  );

  /*
   * The sweep, silent now.
   *
   * This is the church-wide forced re-read that used to hide behind
   * "I already registered" — the answer for the family somebody added straight
   * into the backend minutes ago, whom no pulse ever fires for. It runs by
   * itself when a *completed* search finds nobody: a 4-digit phone query is
   * complete by construction and sweeps at once; a name is complete when the
   * typing stops for a couple of seconds, because an empty result is the
   * common shape of a half-typed name and sweeping the church per keystroke is
   * how a lobby of parents becomes a rate limit. The 2-minute cooldown in
   * `runSweep` still collapses a queue of latecomers into one read.
   *
   * Checked against the FULL roster, not the scoped pool: a child who merely
   * needs "Search everyone" is already on this kiosk, and finding them must
   * never cost a backend sweep.
   */
  useEffect(() => {
    if (outcome.mode !== 'phone' && outcome.mode !== 'name') return;
    if (outcome.results.length > 0) return;
    /*
     * Before the full-roster search, not after it. This effect re-runs on
     * every keystroke of an empty result — which is every letter of a name the
     * kiosk does not hold, the family already having the worst night the lobby
     * offers — and once a sweep has answered (`done`, or `failed`), the search
     * below was being run per letter only to reach a guard that returned
     * anyway.
     */
    if (refresh !== 'idle') return;
    /*
     * The identity test is the memo's own shortcut: `searchable` *is*
     * `students` whenever nothing scopes the pool (no history, or widened), and
     * then `outcome` above already answers for the whole roster — empty, by the
     * guard before this one. Only a scoped pool can hide a child the wider
     * roster holds, so only a scoped pool pays for the second look.
     */
    const sweepUnlessHeld = () => {
      if (
        searchable !== students &&
        searchStudents(buffer, students, last4Index).results.length > 0
      ) {
        return;
      }
      void runSweep();
    };
    if (outcome.mode === 'phone') {
      sweepUnlessHeld();
      return;
    }
    // The second look waits for the typing to stop, like the sweep it guards.
    // Asked here instead, it searched the whole church again on every letter of
    // a name this gathering does not hold.
    const timer = setTimeout(sweepUnlessHeld, NO_MATCH_SWEEP_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [outcome, searchable, buffer, students, last4Index, refresh, runSweep]);

  /**
   * The brothers and sisters this tap could cover.
   *
   * Only the ones the confirm would do the *same* thing to. A screen that
   * offered to check out a sibling under a "Check in" button would be two actions
   * wearing one, and the dangerous one is not the one being read.
   *
   * Nothing is offered alongside `done`: that screen has no button to put an
   * offer under, and a parent who re-tapped a child already on the register is
   * not mid-flow — they are checking, and the answer is on the screen already.
   */
  const familyFor = useCallback(
    (student: KioskStudent, intent: KioskIntent): KioskStudent[] => {
      if (intent === 'done') return [];
      const guess = familyOf(student, students, familyDigits);
      if (intent !== 'check-out') return guess.filter((member) => intentFor(member) === intent);

      /*
       * A pickup asks the same question the check-in asked, and has a better
       * answer available: not the kiosk's guess at a family from four phone
       * digits, but the set that actually walked in together — stated by
       * somebody's thumb an hour ago and written on the register.
       *
       * Both, though, and that is the point of the union. The arrival is
       * frequently *wider* than the guess (a child found through "find a
       * brother or sister", a cousin, a neighbour's boy who came in the same
       * car — none of whom share a number with anybody) and sometimes
       * narrower, when a family arrived in two waves. Offering only one of them
       * would drop real children off a screen a parent is using to take their
       * family home. Which of the two are *ticked* is the part that differs;
       * see `skippedFor`.
       *
       * The whole roster either way, never `searchable`: the scope narrows the
       * front door, and the point of this list is to offer the children a
       * narrower answer would have dropped.
       */
      const mine = arrivals.get(student.id);
      const together = mine
        ? students.filter((other) => other.id !== student.id && arrivals.get(other.id) === mine)
        : [];
      const offered = new Map<string, KioskStudent>();
      for (const member of [...together, ...guess]) offered.set(member.id, member);
      return [...offered.values()]
        .filter((member) => intentFor(member) === 'check-out')
        .sort(sortByName);
    },
    [students, familyDigits, intentFor, arrivals],
  );

  /**
   * Which of the offered names arrive unticked.
   *
   * The offer and the tick are two different claims, and they used to be one.
   * `familyOf` is a guess from four phone digits, and it is frequently right
   * about the *household* and wrong about *tonight*: the other children may have
   * come once, or belong to a different programme entirely. Ticking all of them
   * turned that wrong guess into a silent check-in of a child who is not in the
   * building — a name on a register, a sticker printed, and a room count nobody
   * can reconcile.
   *
   * So each intent ticks whatever it has the best evidence for, and offers the
   * rest.
   *
   * **A check-in** ticks the children the gathering actually expects: the ones
   * who pass the same "Recent" prediction the check-in screen uses to decide
   * whose names to put in front of a counselor (see `lib/participation.ts`).
   * Everyone else the guess turned up is still listed, at full weight, one tap
   * from being included — because the parent is the only party who knows who
   * they arrived with, and the screen's job is to make that easy either way.
   *
   * **A pickup** has a better answer than any prediction: the set that actually
   * walked in together, stated by somebody's thumb an hour ago and written on
   * the register. That group is ticked and anyone else the phone guess turned up
   * is listed but left alone — they are on the screen because families do leave
   * together after arriving apart, and unticked because nothing says they are
   * going now.
   *
   * Both fail open. No arrival on file (a volunteer checked them in one at a
   * time, or the record predates arrivals), or no participation aggregate for
   * this chain, and there is nothing better than the guess — so everything is
   * ticked, exactly as it was before either rule existed.
   */
  const skippedFor = useCallback(
    (student: KioskStudent, intent: KioskIntent, family: readonly KioskStudent[]): Set<string> => {
      /*
       * A check-in ticks nobody but the child who was tapped.
       *
       * This used to tick whoever passed the gathering's own "Recent"
       * prediction, and the ministry that runs on it asked for the prediction
       * out: the roster carries parents mis-filed as children by the church's
       * previous check-in kiosk, imported with years of attendance, so a
       * 41-year-old clears "two of the last three" better than a child who
       * joined in September — and arrived pre-ticked under a thumb that was
       * already moving toward the green.
       *
       * It also failed *open*. An empty `scope.recent` — a chain with no
       * history yet, a failed read, a cold tablet, a gathering somebody
       * restricted — skipped nobody, which is to say it ticked the entire
       * household on exactly the mornings with the least evidence behind them.
       *
       * The offer stays as wide as it ever was; only the tick is gone. What
       * replaces it as a guard is the commit button, which counts who is going
       * (see ConfirmScreen): with nobody else offered it is a plain verb, so a
       * number on it means other names are on this screen and are not going.
       */
      if (intent === 'check-in') return new Set(family.map((member) => member.id));
      const mine = intent === 'check-out' ? arrivals.get(student.id) : undefined;
      if (!mine) return new Set();
      return new Set(
        family.filter((member) => arrivals.get(member.id) !== mine).map((member) => member.id),
      );
    },
    [arrivals],
  );

  const onConfirm = useCallback(
    (confirm: ConfirmOverlay, chosen: KioskStudent[]) => {
      if (!services || !binding || !uid || chosen.length === 0) return;
      const { intent } = confirm;

      /*
       * The floor under every arrival this kiosk writes.
       *
       * Here rather than on the search screen, and here rather than anywhere
       * downstream. The search screen is where the sentence goes but not where
       * the decision belongs — a parent can reach a confirm through the sibling
       * screen and the registration wizard too, and all three land on this one
       * callback. Downstream is too late for the opposite reason: by then the
       * tick has painted, the label has been printed and the row is green, so a
       * refusal there would tell a family they are checked in and quietly not
       * do it.
       *
       * Check-in only. A pickup is never premature — a child cannot be
       * checked out from an evening they were not checked into, so the presence
       * that makes `check-out` reachable already proves the window opened —
       * and `done` writes nothing at all.
       */
      if (intent === 'check-in' && !windowHasOpened(binding, Date.now())) {
        setOverlay({ kind: 'not-open', opensAt: opensAtLabel(locale, dayAtTime, binding, Date.now()) });
        return;
      }

      if (intent !== 'done') {
        /*
         * Written down before anything else happens — the first promise in
         * docs/kiosk-offline-recovery.md. The tick below tells a parent their
         * child is recorded, and from this line on that is true whatever the
         * network, the browser or the power does next: the record is on this
         * tablet's own storage, and it leaves only when Tally says it has it.
         * The kiosk writes nothing to the register itself any more; the
         * uploader carries every record there, one road for all of them.
         *
         * One arrival id for this press, shared by everyone it checked in —
         * and in the room at once, because a family can be checked out before
         * the register has been re-read: a parent who drops a child and comes
         * straight back for a forgotten coat is inside the poll interval, and
         * the pickup screen would otherwise have to fall back to the guess for
         * the one arrival it knows most about.
         */
        const tappedAtMs = Date.now();
        const arrivalId = intent === 'check-in' ? newArrivalId() : undefined;
        const written = chosen.map(
          (student): KioskRecord => ({
            v: 1,
            id: mintRecordId(),
            kind: intent,
            eventId: binding.eventId,
            studentId: student.id,
            tappedAtMs,
            ...(arrivalId
              ? {
                  arrivalId,
                  // What the server's date patch writes, so a child the
                  // register has never seen still lands with a name.
                  student: {
                    firstName: student.firstName,
                    lastName: student.lastName,
                    grade: student.grade,
                    searchName: student.searchName,
                  },
                }
              : {}),
            gathering: binding.title,
            attempts: 0,
          }),
        );
        for (const record of written) writeRecord(record);
        // Synchronously, as the tick is: the rows a family comes back to must
        // already say what they just did.
        setJournal((held) => [...held, ...written]);
        void uploader?.kick();
      }

      // Optimistic: the tick paints now; the record is already on the tablet.
      setOverlay({ kind: 'success', students: chosen, intent });

      // A sibling unticked on the way past is a label nobody wants — the warm
      // raster for them was started when this screen opened.
      const taking = new Set(chosen.map((student) => student.id));
      for (const member of confirm.family) {
        if (!taking.has(member.id)) printing?.forgetLabel(member.id);
      }

      if (intent !== 'check-in') return;

      /*
       * And when, which the arrival id does not carry.
       *
       * This is the clock the parent's ten-minute reprint window is measured
       * against, and it is written here — beside the tick, for the children this
       * kiosk itself checked in — rather than read back from the register. See
       * `reprintOffer.ts`.
       */
      const checkedInAt = Date.now();
      setCheckedInAtMs((held) => {
        const next = new Map(held);
        for (const student of chosen) next.set(student.id, checkedInAt);
        return next;
      });

      for (const student of chosen) {
        /*
         * The label, and only here.
         *
         * A check-out prints nothing — handing a child back does not produce an
         * artifact, the sticker went on at the door — and neither does `done`,
         * which returned above: a parent re-tapping a child who is already
         * checked in is exactly the runaway reprint loop to avoid. A second copy
         * is a staff action on the printer screen. A family checked in together
         * gets one sticker each, which is the one thing each of them is for.
         *
         * Last, and inside a `try`. `printLabel` is written not to throw, but the
         * ordering and the catch are what make that not matter: the record is
         * already on the tablet and the tick is already on screen, so there is
         * nothing left for a printer to spoil. Nothing about a sticker may reach
         * back into a screen that has told a parent their child is checked in — a
         * red line beside a green tick reads as "your check-in failed", and a
         * parent cannot fix a printer anyway. Printer trouble surfaces on the staff
         * surfaces instead. One child's jam must not cost the next child's label
         * either, which is why the `try` is inside the loop.
         */
        if (prints) {
          try {
            printing?.printLabel(grades, locale, student, binding);
            // The printer screen lists what has been attempted tonight, and the
            // log is the queue's rather than React's — this is what tells a
            // screen that is open to read it again.
            setPrintTick((tick) => tick + 1);
          } catch {
            // Deliberately swallowed. See above.
          }
        }
      }
    },
    [services, printing, prints, binding, uid, grades, dayAtTime, locale, uploader],
  );

  /**
   * Print this child's name tag again.
   *
   * The one place a reprint happens, whichever of the three doors asked for it:
   * the by-name staff screen, a row of the evening's log, or the parent's hold
   * inside their ten minutes. All three spend the same counter, because the cap
   * is one label per child rather than one per surface.
   *
   * Nothing here touches the register — no check-in, no check-out, no arrival
   * id, nothing upstream. That is the promise the staff screen makes in words
   * and the reason the parent's version is allowed to exist at all.
   */
  const reprintFor = useCallback(
    (student: KioskStudent) => {
      if (!binding || !printing) return;
      try {
        printing.reprintLabel(grades, locale, student, binding);
      } catch {
        // Same reasoning as the check-in path: a sticker may never reach back
        // into the screen that asked for it.
      }
      setReprintedIds((held) => new Set(held).add(student.id));
      setSentId(student.id);
      setPrintTick((tick) => tick + 1);
    },
    [binding, printing, grades, locale],
  );

  /**
   * The reprint screen's own search: the whole roster, and six of it.
   *
   * Not `searchable`. The scope exists so a parent is not shown a stranger's
   * children; a volunteer already knows the name of the child in front of them,
   * and a child whose family came to Sunday nursery is exactly the case where
   * the label went missing.
   */
  /*
   * And only while that screen is up. This memo depends on `buffer`, so it
   * recomputes on every keystroke — which meant every letter a *parent* typed
   * on the search screen ran the roster search twice, once for the screen they
   * were looking at and once for a staff screen nobody had opened. The reprint
   * flow clears the buffer on its way in and out, so nothing is stale when the
   * screen does open: the first keystroke typed on it computes fresh.
   */
  const reprintOpen = overlay?.kind === 'reprint';
  const reprintOutcome = useMemo(() => {
    if (!reprintOpen) return NO_REPRINT_MATCHES;
    const found = searchStudents(buffer, students as KioskStudent[], last4Index);
    return {
      results: found.results.slice(0, MAX_REPRINT_RESULTS),
      total: found.total ?? found.results.length,
    };
  }, [reprintOpen, buffer, students, last4Index]);

  /** The evening's attempts. Held by the queue, not by React — see `printTick`. */
  const printedTonight = useMemo(() => {
    void printTick;
    return printing?.printedTonight() ?? [];
  }, [printing, printTick]);

  /*
   * The name tags this kiosk still owes, and the rows it would offer for them.
   *
   * Two steps, and the split is the same one `printedTonight` makes: the
   * printing module holds *what failed and nobody could fix* (see `owed` in
   * `printing/index.ts`), and this file is the only place that knows the rest
   * of the question — who is still in the room, who the roster can answer for,
   * who was registered here tonight. `offeredOwed` puts the two together.
   *
   * `owedTick` is what makes the age-out land on a screen nobody is touching:
   * the rows' ticks and the offer itself turn on a clock, and nothing else
   * here re-renders on one.
   */
  const owedTags = useMemo(() => {
    void printTick;
    void printerState;
    return printing?.owedLabels() ?? [];
  }, [printing, printTick, printerState]);

  const owedRows = useMemo(
    () =>
      offeredOwed({
        owed: owedTags,
        now: Date.now(),
        requiresCheckOut: binding?.requiresCheckOut ?? false,
        checkedOutIds,
        knownIds: studentsById,
        newIds: registeredIds,
      }),
    // `owedTick` is a clock, not a value: it is in the deps so the age-out and
    // the ticks recompute while somebody is looking at them.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [owedTags, owedTick, binding, checkedOutIds, studentsById, registeredIds],
  );

  /*
   * A slow clock, and only while there is something for it to change.
   *
   * The offer ages out and rows stop being ticked on their own, so a screen
   * left open has to re-read them; a kiosk with nothing owed — every ordinary
   * evening — installs no interval at all.
   */
  useEffect(() => {
    if (owedTags.length === 0) return;
    const timer = setInterval(() => setOwedTick((tick) => tick + 1), OWED_TICK_POLL_MS);
    return () => clearInterval(timer);
  }, [owedTags.length]);

  /** The ids on the offer, for the printer screen's log rows. */
  const owedIds = useMemo(
    () => new Set(owedRows.map((row) => row.studentId)),
    [owedRows],
  );

  /*
   * The offer as the confirm draws it: words, and the groups they sit in.
   *
   * Every string is finished here — the name the roster displays, the grade
   * through `gradeDescription`, the arrival through the kiosk's own clock
   * format — so the screen renders what it is handed, the way the reprint
   * confirm takes its "last printed at" ready-made.
   *
   * The groups follow the *policy's* answer rather than the live ticks, so a
   * row a volunteer unticks stays where it is. A list that re-sorted under a
   * thumb is the failure the check-in screen's first rule exists to prevent.
   */
  const owedGroups = useMemo<OwedGroup[]>(() => {
    const display = (row: OwedRow) => {
      const student = studentsById.get(row.studentId);
      if (!student) return null;
      return {
        studentId: row.studentId,
        name: `${student.firstName} ${student.lastName}`.trim(),
        gradeLabel: student.grade === null ? '' : gradeDescription(grades, student.grade),
        atLabel: new Date(row.atMs).toLocaleTimeString(locale, {
          hour: 'numeric',
          minute: '2-digit',
        }),
        isNew: row.isNew,
      };
    };
    const shown = <T,>(rows: (T | null)[]) => rows.filter((row): row is T => row !== null);
    // One group where the register says who is still in the room, two where a
    // clock has to stand in for it — see `owed.ts`.
    if (binding?.requiresCheckOut) {
      return [{ key: 'room' as const, rows: shown(owedRows.map(display)) }].filter(
        (group) => group.rows.length > 0,
      );
    }
    return [
      { key: 'recent' as const, rows: shown(owedRows.filter((row) => row.recent).map(display)) },
      { key: 'earlier' as const, rows: shown(owedRows.filter((row) => !row.recent).map(display)) },
    ].filter((group) => group.rows.length > 0);
  }, [owedRows, studentsById, grades, locale, binding]);

  /**
   * Open the offer, with the ticks the rules say it opens with.
   *
   * Settled here rather than read on every render, for the reason
   * `reprintStanding` is settled at the tap: the ticks are a decision a
   * volunteer then edits, and a register poll or the age-out clock landing
   * mid-thought must not put a row back under their thumb.
   */
  const openOwed = useCallback(
    (from: PrinterOverlay) => {
      setOwedTicked(new Set(owedRows.filter((row) => row.ticked).map((row) => row.studentId)));
      setOverlay({ kind: 'owed', from });
    },
    [owedRows],
  );

  /**
   * One press, and the whole question is answered.
   *
   * The ticked rows go to the printer and the rest are let go — both halves,
   * because a volunteer who printed three of nine and walked away had settled
   * nothing: the dot stayed lit, the menu still said nine, and the next person
   * was asked again about children somebody had decided against. What can
   * still bring one back is the one thing that should: a label that fails
   * again is written down again.
   *
   * The labels spend the shared one-per-child counter, so a parent whose child
   * is on this list meets `spent` on their own screen rather than a second
   * hold that would put a second sticker on the tape.
   */
  const onOwedCommit = useCallback(
    (printingIds: readonly string[], skippingIds: readonly string[]) => {
      if (!binding || !printing) return;
      const at = new Map(owedRows.map((row) => [row.studentId, row.atMs]));
      const tags = printingIds
        .map((studentId) => {
          const student = studentsById.get(studentId);
          return student ? { student, atMs: at.get(studentId) ?? Date.now() } : null;
        })
        .filter((tag): tag is { student: KioskStudent; atMs: number } => tag !== null);
      if (tags.length > 0) {
        try {
          printing.printOwedLabels(grades, locale, binding, tags);
        } catch {
          // The same rule as every other label this file queues: a printer may
          // never reach back into the screen that asked for one.
        }
        setReprintedIds((held) => {
          const next = new Set(held);
          for (const tag of tags) next.add(tag.student.id);
          return next;
        });
      }
      printing.settleOwed([...printingIds, ...skippingIds]);
      setOwedSent(tags.length > 0 ? { count: tags.length } : null);
      setPrintTick((tick) => tick + 1);
    },
    [binding, printing, studentsById, owedRows, grades, locale],
  );

  /*
   * The hand-off: the kiosk opening the offer by itself, once, and only here.
   *
   * The condition is deliberately the narrowest one that still reaches the
   * person it is for. `byPress` is true only for the browser's chooser and for
   * **Look again**, both of which are presses on the printer screen — so the
   * volunteer is looking at the glass, and the modal the press opened
   * guarantees their finger is off it when the screen changes. The overlay has
   * to *be* the printer screen, which is what keeps this away from the two
   * staff screens whose commit sits where this one's does: a `ready` from the
   * recovery ladder landing on the reprint confirm would put *Print 4 name
   * tags* under a thumb descending on *Print name tag*.
   *
   * Once per recovery, by the moment it carries: a second render with the same
   * `recovered` is the same arrival. And only *at* that moment — a press that
   * brought the printer back at set-up stays the last press all evening, and
   * must not answer a tag owed hours later while the printer is in trouble
   * again. See `OWED_HANDOFF_MS`.
   */
  const handedOffRef = useRef(0);
  useEffect(() => {
    if (!recovered?.byPress || recovered.atMs === handedOffRef.current) return;
    if (overlay?.kind !== 'printer' || owedRows.length === 0) return;
    if (printerState?.kind !== 'ready' || Date.now() - recovered.atMs > OWED_HANDOFF_MS) return;
    handedOffRef.current = recovered.atMs;
    openOwed(overlay);
  }, [recovered, overlay, owedRows, openOwed, printerState]);

  /**
   * When this child's name tag last came out, and what the next one would say.
   *
   * Both are for the confirm, and both are the reason it is a confirm rather
   * than a button: a volunteer is usually here because they suspect something
   * did not print, or printed wrong, and these are the two answers to that
   * available before the tape moves.
   */
  const lastPrintedAt = useCallback(
    (studentId: string): string | null => {
      const entry = printedTonight.find((row) => row.studentId === studentId && !row.failed);
      return entry
        ? new Date(entry.atMs).toLocaleTimeString(locale, { hour: 'numeric', minute: '2-digit' })
        : null;
    },
    [printedTonight, locale],
  );

  const labelLinesFor = useCallback(
    (student: KioskStudent): string[] =>
      binding && printing ? printing.labelPreview(grades, locale, student, binding) : [],
    [binding, printing, grades, locale],
  );

  /**
   * Whether a staff surface should say the printer may not come through.
   *
   * Broader than the amber dot a parent gets, and deliberately so. That dot is
   * `kind === 'trouble'` only — "a kiosk with no printer is not a kiosk with a
   * broken one, and neither is one whose printer is simply unpaired" — because a
   * parent can do nothing about any of it and a warning beside a green tick
   * reads as a failed check-in.
   *
   * A volunteer is not a parent. `unpaired` is the state a browser restart
   * leaves behind, and it is exactly when somebody standing at the printer wants
   * to be told that the next press may produce nothing — while still being
   * allowed to try, because the queue's `send` reopens the device for this case
   * rather than failing.
   */
  const printerUnready = printerState !== null && printerState.kind !== 'ready';

  /*
   * The notice on the front door: the corner dot, said in words, for ten
   * minutes after the printer comes back.
   *
   * Everything about when it appears is a guard, and each one answers a
   * person. The printer must be *ready*, because a notice offering tags a jam
   * would swallow is an errand that fails. Something must be owed. The kiosk
   * must be calm and the glass untouched for a few seconds, so it is never
   * what a parent correcting a typo watches arrive. And the recovery must be
   * recent, because the person it is for is the volunteer who has just fixed
   * the printer and is standing a metre away looking at it.
   *
   * What it is *not* is a second door. Its tap is `onPrinterDot`, the same
   * screen the amber dot opens, so nothing on the parent's glass prints or
   * settles anything and the offer stays two screens from a stray press.
   */
  const noticeWindow =
    printerState?.kind === 'ready' &&
    owedRows.length > 0 &&
    recovered !== null &&
    Date.now() - recovered.atMs < OWED_NOTICE_MS;
  /*
   * One stillness for both notices on the front door — the owed tags and the
   * kiosk that cannot reach Tally — because they obey the same guards: calm,
   * idle, untouched for a few seconds, never under a parent's hand.
   */
  const quiet = useQuietGlass((Boolean(noticeWindow) || longOutOfTouch) && calm, OWED_QUIET_MS);
  const owedNotice = noticeWindow && quiet ? owedRows.length : 0;
  const offlineNotice = longOutOfTouch && quiet;

  /*
   * The corner mark: the printer, the tablet's records, or both — and the
   * screen that answers each. The records light it only in the states a
   * reload would cost something: a record held in this page alone, or a cache
   * the door needs given up to make room for one while the kiosk cannot
   * fetch it back.
   */
  const printerNeedsStaff = printerState?.kind === 'trouble' || owedRows.length > 0;
  const recordsNeedStaff =
    checkIns.held > 0 || (outOfTouchAt !== null && doorCachesWereGivenUp());
  const mark: KioskMark | null =
    printerNeedsStaff && recordsNeedStaff
      ? 'both'
      : printerNeedsStaff
        ? 'printer'
        : recordsNeedStaff
          ? 'check-ins'
          : null;

  /** Leaving the staff flow, by hand or by the gate's own clock. */
  const leaveStaff = useCallback(() => {
    setOverlay(null);
    setBuffer('');
    setSentId(null);
    // The receipt for a batch belongs to the errand it was part of. A
    // volunteer coming back an hour later is starting a new one.
    setOwedSent(null);
  }, []);

  /**
   * The staff gate fired — **Clear**, held for two seconds.
   *
   * A `useCallback` and not an inline arrow, and the identity is the point:
   * this handler rides through `SearchScreen` into the keyboard's `onClearHeld`,
   * and the keyboard is memoized against its props. As an arrow it was a fresh
   * function on every render, which broke that memo on every keystroke — the
   * render counts said the forty keys were re-rendering once per letter typed,
   * on the one subtree whose whole design is that they never do (see
   * components/Keyboard.tsx, and the counts in docs/kiosk-performance.md).
   */
  const onStaffGate = useCallback(() => {
    /*
     * English on the way in, not only on the way out.
     *
     * Behind this gate is staff glass, and the one errand back there whose
     * trigger *is* the language — the switch is offering something nobody in
     * this room reads — was the one the kiosk answered in that language: the
     * menu, the row, the hint and the way out all in it, for the full
     * forty-five seconds of the session, because the reset fires on coming
     * home (the `cameHome` effect above) and the sixty-second clock is
     * disabled while an overlay is up.
     *
     * The dot in the corner is deliberately not this: a parent who taps it to
     * find out what amber means is still a parent, and is handed back to the
     * screen they were reading.
     */
    setLocale(RESTING_LOCALE);
    setOverlay({ kind: 'staff' });
  }, [setLocale]);

  /**
   * The amber dot, tapped.
   *
   * The one door onto a staff screen that is not behind the two-second hold,
   * and it is the right one to open: the dot is the only thing on this kiosk
   * that says the printer has stopped, so the thing that says it should be the
   * thing that explains it. **Done** on that screen comes back here — see
   * `PrinterOverlay`.
   *
   * A `useCallback`, and the identity is the point: this rides into the
   * memoized header, which exists so that a keystroke does not re-render it.
   *
   * The trailing click of this tap is somebody else's problem already —
   * `useOrphanClickGuard` keys on the overlay, so the click that lands after
   * the printer screen has arrived is not an act on it. That guard was written
   * for this exact accident on the staff screen's own door, where the click
   * landed on **Choose a different printer**.
   */
  const onPrinterDot = useCallback(() => setOverlay({ kind: 'printer', from: 'home' }), []);

  /**
   * The corner mark, tapped: the printer screen for the printer, the Check-ins
   * screen for the records, and the staff menu — where both rows say so — when
   * it is both. Stable per mark, for the memoized header.
   */
  const onMark = useCallback(() => {
    if (mark === 'both') setOverlay({ kind: 'staff' });
    else if (mark === 'check-ins') setOverlay({ kind: 'check-ins', from: 'home' });
    else setOverlay({ kind: 'printer', from: 'home' });
  }, [mark]);

  /** The staff notice about a kiosk out of touch, tapped: what is waiting. */
  const onOfflineNotice = useCallback(() => setOverlay({ kind: 'check-ins', from: 'home' }), []);

  /* ---- Registration ------------------------------------------------------- */

  /*
   * "First time here?" opens the wizard directly — one tap from the question
   * to the first question. The QR screen that used to stand between them (a
   * phone form, codes, a pulse channel to walk the kiosk back) is retired:
   * once-per-family work did not earn a standing second door, and the wizard
   * asks everything the phone form asked.
   */
  /**
   * Whether an arrival may be written at all right now.
   *
   * The wizard is a check-in door as much as the keypad is — `registerFamily`
   * creates the children *and* marks them present in one call — so it is gated
   * on the same clock, and refused at the door rather than six questions in.
   * A family who typed a guardian's name and three birthdays only to be told
   * the gathering has not started would have been asked for all of it for
   * nothing.
   */
  const arrivalsOpen = useCallback(
    () => !binding || windowHasOpened(binding, Date.now()),
    [binding],
  );

  const refuseAsNotOpen = useCallback(() => {
    if (!binding) return;
    setOverlay({ kind: 'not-open', opensAt: opensAtLabel(locale, dayAtTime, binding, Date.now()) });
    setBuffer('');
  }, [binding, dayAtTime, locale]);

  /**
   * A registration is one call to the server and cannot wait on the tablet the
   * way a check-in can, so on a kiosk that cannot reach Tally the wizard would
   * be six screens of questions ending in a failure. Said before the first one
   * instead — see SeeALeaderScreen.
   */
  const refuseAsOutOfTouch = useCallback((): boolean => {
    if (outOfTouchSince() === null) return false;
    setBuffer('');
    setOverlay({ kind: 'see-a-leader' });
    return true;
  }, []);

  const startWizard = useCallback(() => {
    if (!arrivalsOpen()) {
      refuseAsNotOpen();
      return;
    }
    if (refuseAsOutOfTouch()) return;
    setBuffer('');
    setRegistering({ registrationId: newRegistrationId(), anchors: [] });
  }, [arrivalsOpen, refuseAsNotOpen, refuseAsOutOfTouch]);

  /**
   * The registration half of "who else is with them".
   *
   * The anchors are the children the kiosk already has for this family, which
   * is what lets the wizard skip the adult's three questions entirely: the
   * household upstream already holds a parent, and the server re-verifies every
   * anchor before it believes any of it. The overlay closes first — the parent
   * is leaving the confirm screen, not stacking a third thing on it.
   */
  const startSiblingWizard = useCallback(
    (anchors: KioskStudent[]) => {
      if (!arrivalsOpen()) {
        refuseAsNotOpen();
        return;
      }
      if (refuseAsOutOfTouch()) return;
      setOverlay(null);
      setBuffer('');
      setRegistering({ registrationId: newRegistrationId(), anchors });
    },
    [arrivalsOpen, refuseAsNotOpen, refuseAsOutOfTouch],
  );

  /**
   * The run whose stickers have already gone, so they cannot go twice.
   *
   * A registration prints from two places now — the saving screen, five seconds
   * in, and `onRegistered` when the callable answers — and on a slow evening
   * both happen. Keyed by the run rather than by a boolean because "Try again"
   * re-enters the submit under the same `registrationId`: a retry that reached
   * `onRegistered` must not put a second sticker on the tape for a child
   * already wearing one.
   */
  const printedRunRef = useRef<string | null>(null);

  /**
   * The stickers, before anybody knows whether the family was written.
   *
   * Five seconds into a save that has not come back — see `PROCESSING_MS`. The
   * label needs nothing from the server: every token on it is a name the parent
   * typed or a fact about the gathering, and the allergy note is the one the
   * wizard was told rather than the one no lookup can answer. What is missing
   * is the child's id, so the label is queued under the run's own — and adopted
   * onto the real one in `onRegistered`, because the log rows downstream are
   * looked back up on the roster by it.
   *
   * The risk this takes is bounded and deliberate: it only ever happens on a
   * save already slow enough to have held a parent for five seconds, which is
   * also the window in which they are still standing here to be told if it then
   * fails. See the timeout wording in `RegistrationFlow`.
   */
  const onEarlyPrint = useCallback(
    (
      registrationId: string,
      children: readonly { firstName: string; lastName: string; grade: Grade | null; allergies: string }[],
    ) => {
      if (!prints || !binding || !printing) return;
      // Not ahead of a save the kiosk already expects to fail: the family would
      // walk off wearing tags for a registration that never happened. The
      // response, if it comes, prints them in `onRegistered`.
      if (outOfTouchSince() !== null) return;
      // At most once per run, whatever the saving screen asks: a child cannot
      // wear two of these, and a second copy is a staff reprint.
      if (printedRunRef.current === registrationId) return;
      printedRunRef.current = registrationId;
      for (const [index, child] of children.entries()) {
        try {
          const id = printing.pendingLabelId(registrationId, index);
          printing.rememberAllergyNote(id, child.allergies);
          printing.printLabel(
            grades,
            locale,
            {
              id,
              firstName: child.firstName,
              lastName: child.lastName,
              grade: child.grade,
              // Nothing searches this row — it is a label's worth of a child,
              // not a roster entry, and it is gone as soon as the real one
              // lands. `tokenValuesFor` reads neither field.
              searchName: '',
              hasAllergies: child.allergies !== '',
            },
            binding,
          );
        } catch {
          // Same rule as everywhere else a label is queued: a printer may not
          // reach back into the screen a family is standing at.
        }
      }
      setPrintTick((tick) => tick + 1);
    },
    [binding, printing, prints, grades, locale],
  );

  /**
   * A family that exists now, and did not a second ago.
   *
   * The server has already written them, checked them in and patched the phone
   * index; what is left is everything this screen holds in memory. The children
   * go into the roster so the next search finds them, their digits into the
   * local index so the *parent* finds them, and their rows go green because
   * they are. Then the stickers, last and inside a `try`, on exactly the terms
   * a tap's label prints on — see `onConfirm`.
   */
  const onRegistered = useCallback(
    (result: {
      children: readonly KioskStudent[];
      last4: string;
      checkedIn: boolean;
      /** The arrival the server recorded for them — the registration's own id. */
      registrationId: string;
      /** The allergy answers as typed, index-aligned with `children`. */
      notes: readonly string[];
    }) => {
      if (!services || !binding) return;
      const added = services.applyRegistration({
        children: result.children.map((child) => ({
          studentId: child.id,
          firstName: child.firstName,
          lastName: child.lastName,
          grade: child.grade,
          searchName: child.searchName,
          // The flag rides along, or the row and the cache say allergy-free
          // for a child whose parent just typed the opposite.
          hasAllergies: child.hasAllergies,
        })),
        last4: result.last4,
      });
      for (const student of added) {
        if (student.hasAllergies) allergicTonightRef.current.add(student.id);
      }

      setStudents((held) => {
        const byId = new Map(held.map((student) => [student.id, student]));
        for (const student of added) byId.set(student.id, student);
        return [...byId.values()];
      });
      // A sibling registered beside a child who gave no digits comes back
      // with none, and the stored index refuses an empty key for the same
      // reason this must: every such child would otherwise be one "family".
      if (result.last4) {
        setLast4Index((held) => ({
          ...held,
          [result.last4]: [
            ...new Set([...(held[result.last4] ?? []), ...added.map((student) => student.id)]),
          ].sort(),
        }));
      }
      if (result.checkedIn) {
        /*
         * Into the room under the same arrival the server wrote on their
         * attendance, so a pickup works before the register has been re-read.
         * A family who registers two children has made the clearest "we came
         * in together" statement the kiosk ever gets, and it should not take a
         * poll to hear it. As a tap Tally has already taken — the server wrote
         * it — and not a record: there is nothing for this tablet to send.
         */
        const takenAtMs = Date.now();
        setRoom((held) =>
          held
            ? afterRegistration(
                held,
                added.map((student) => student.id),
                result.registrationId,
                takenAtMs,
              )
            : held,
        );
        /*
         * And when, which is what the parent's ten-minute reprint hold is
         * measured against — see `reprintOffer.ts`.
         *
         * `onConfirm` has always written this and this path never did, so
         * `reprintStanding` found no entry for a just-registered child and
         * answered `ask`: the one hold built for *I checked in just now and no
         * sticker came out* was unavailable to the only families whose label
         * this kiosk had just printed for the first time. A registration is a
         * check-in this kiosk performed, by the same definition `onConfirm`
         * uses, so it is recorded the same way.
         */
        const checkedInAt = Date.now();
        setCheckedInAtMs((held) => {
          const next = new Map(held);
          for (const student of added) next.set(student.id, checkedInAt);
          return next;
        });
        /*
         * And that the kiosk met them tonight, which is what marks their rows
         * *New tonight* on the owed offer and keeps those rows ticked however
         * long it has been. Theirs are the tags a room cannot do without: the
         * volunteer in it has never seen the child.
         */
        setRegisteredIds((held) => {
          const next = new Set(held);
          for (const student of added) next.add(student.id);
          return next;
        });
      }

      /*
       * The stickers already went, on the saving screen, under this run's own
       * id — so what is left is to tell the printing module who those children
       * turned out to be. Nothing is queued here: a second sticker per child is
       * a staff reprint, never a consequence of a slow call answering.
       */
      if (printing && printedRunRef.current === result.registrationId) {
        for (const [index, student] of added.entries()) {
          printing.adoptStudentId(
            printing.pendingLabelId(result.registrationId, index),
            student.id,
          );
        }
        setPrintTick((tick) => tick + 1);
        return;
      }

      if (prints && result.checkedIn) {
        for (const [index, student] of added.entries()) {
          try {
            /*
             * The note first, because the sticker is drawn from it.
             *
             * This is the one child on the kiosk whose allergy cannot be looked
             * up: registration mints a Tally-owned id, `fetchAllergyNote` has
             * no upstream person to ask about and answers null, and a null
             * under a set flag prints the bare word `Allergy`. The parent typed
             * the real thing four screens ago, so it is handed over rather than
             * asked for. A child whose answer was "none" seeds an empty string,
             * which is what the lookup would have resolved to anyway.
             */
            printing?.rememberAllergyNote(student.id, result.notes[index] ?? '');
            printing?.printLabel(grades, locale, student, binding);
          } catch {
            // Deliberately swallowed, exactly as in `onConfirm`: a printer
            // cannot be allowed to contradict a screen that has told a family
            // they are checked in, and they cannot fix one anyway.
          }
        }
      }
    },
    [services, binding, printing, prints, grades, locale],
  );

  /* ---- Render ------------------------------------------------------------- */

  if (phase === 'booting') {
    return <div className="flex h-full items-center justify-center text-ink-500">Tally</div>;
  }

  if (phase === 'pairing' && services) {
    return (
      <PairingScreen
        services={services}
        reason={pairingReason}
        pins={pins}
        onPins={setPins}
        waiting={journal.length}
        onPaired={(paired) => {
          setUid(paired);
          setPairingReason(null);
          setPhase('choosing');
        }}
      />
    );
  }

  if (phase === 'printer' && printing) {
    return (
      <PrinterScreen
        printing={printing}
        /*
         * Setup, reached from the chooser, so this kiosk is not on a gathering:
         * there is no evening to list and nothing a reprint could be aimed at.
         * The same screen mid-service — reached from the staff gate, with the
         * binding still in place — carries both.
         */
        printedTonight={[]}
        onReprint={() => {}}
        // Defaults for a kiosk being set up for the first time — the QL-810W and
        // the 62x29mm name badge, which is what `device.ts` says is likeliest.
        config={printerConfig ?? { model: DEFAULT_PRINTER_MODEL, label: DEFAULT_PRINTER_LABEL }}
        // Which is why the screen is also told whether those are answers or
        // defaults: two selects full of invented values on a kiosk that has
        // never had a printer is the screen asserting what it does not know.
        hasConfig={printerConfig !== null}
        /*
         * The policy check can leave this kiosk with no printer at all, and
         * `hasConfig` is what stops the screen drawing two selects full of
         * invented values on one. Every other write from that screen leaves a
         * config where there was one, which is why this is the only thing it
         * reports before `onDone`.
         */
        onConfigChange={setPrinterConfig}
        onDone={() => {
          // Re-read rather than trusting the screen: pairing writes the config,
          // and this is what makes the boot effect above pick up a printer that
          // was set up for the first time just now.
          setPrinterConfig(readPrinterConfig());
          setPhase('choosing');
        }}
      />
    );
  }

  if (phase === 'choosing' && services) {
    return (
      <EventChooser
        services={services}
        printerState={printerState}
        printerConfigured={printerConfig !== null}
        printerGuessed={printerConfig?.guessed === true}
        printerModel={printerConfig?.model}
        printingReady={printing !== null}
        listCameBackEmpty={listCameBackEmpty}
        onSetUpPrinter={() => setPhase('printer')}
        onConnectPrinter={connectPrinter}
        onLookAgain={lookAgainForPrinter}
        onPrintTestLabel={printTestLabel}
        onPrintingRows={setChooserPrints}
        selectedKey={chooserSelected}
        onSelect={setChooserSelected}
        onBound={(bound) => {
          writeBinding(bound);
          setBinding(bound);
          setBuffer('');
          setRoom(emptyRoom(bound.eventId));
          setPhase('ready');
        }}
        onRefused={() => standingRef.current()}
        unsent={
          journal.length > 0
            ? {
                count: journal.length,
                // Named only when every one of them is from the same gathering.
                gathering: journal.every(
                  (record) => record.gathering && record.gathering === journal[0]!.gathering,
                )
                  ? journal[0]!.gathering
                  : null,
                sending: upload.sending,
              }
            : null
        }
      />
    );
  }

  if (phase === 'ready' && binding) {
    /*
     * The photograph, first in every frame of the bound kiosk so React keeps
     * the one instance across every screen swap — an overlay replaces the
     * whole subtree beside it, and a layer that remounted per family would
     * pay a decode per family on exactly the hardware that cannot. Visible
     * only while `calm` (see components/Backdrop.tsx); on every other screen
     * it is the same element at opacity zero, which is what keeps the confirm,
     * the tick and the staff glass exactly as flat as they ship.
     */
    const backdrop = <Backdrop url={backdropUrl} shown={calm} />;
    if (registering && services) {
      // The chunk is a few tens of kilobytes off a warm cache; the word is for
      // the cold first tap of an evening, and it holds the frame's shape.
      if (!registration) {
        return (
          <>
            {backdrop}
            <div className="flex h-full items-center justify-center text-ink-500">{tDoor('loading')}</div>
          </>
        );
      }
      return (
        <>
        {backdrop}
        <registration.RegistrationFlow
          binding={binding}
          registrationId={registering.registrationId}
          mode={registering.anchors.length > 0 ? 'sibling' : 'family'}
          anchors={registering.anchors}
          submit={({ registrationId, children, guardian, anchorStudentIds }) => {
            /*
             * The notes ride beside the children, not inside them: the wire
             * shape is the index-aligned array the phone form used, and the
             * key is only sent at all when the binding said the backend can
             * carry it AND somebody typed one. Omitting an all-null array
             * costs nothing (the server fills nulls) and keeps every
             * "No allergies" run working across a functions rollback to a
             * version that refuses the key.
             */
            const notes = children.map((child) => (child.allergies === '' ? null : child.allergies));
            const carryNotes =
              (binding.allergiesSupported ?? false) && notes.some((note) => note !== null);
            return services.registerFamily({
              registrationId,
              children: children.map((child) => ({
                firstName: child.firstName,
                lastName: child.lastName,
                grade: child.grade,
              })),
              guardian,
              anchorStudentIds,
              eventId: binding.eventId,
              ...(carryNotes ? { allergies: notes } : {}),
            });
          }}
          onEarlyPrint={onEarlyPrint}
          onRegistered={(result, notes) =>
            onRegistered({
              notes,
              children: result.children.map((child) => ({
                id: child.studentId,
                firstName: child.firstName,
                lastName: child.lastName,
                grade: child.grade,
                searchName: child.searchName,
                // The callable's echo — the one place tonight's truth lives;
                // the roster read answers false for Tally-owned students by
                // rule until approval pushes the note upstream.
                hasAllergies: child.hasAllergies === true,
              })),
              last4: result.last4,
              checkedIn: result.checkedIn,
              // The id this run submitted under, which is what the server used
              // as the arrival — see registration.ts. Read off the overlay
              // rather than the response so the two cannot drift.
              registrationId: registering.registrationId,
            })
          }
          onClose={() => {
            setRegistering(null);
            setBuffer('');
          }}
        />
        </>
      );
    }
    /*
     * The staff flow, behind one clock.
     *
     * `StaffSession` hands the kiosk back after forty-five seconds of nothing
     * happening, and it wraps the whole flow rather than each screen in it: a
     * timer per screen is a timer the next screen does not get, and the screen
     * that missed out was the printer screen — which, left up, is a lobby tablet
     * showing five children's names and arrival times to whoever walks past.
     */
    if (
      overlay?.kind === 'staff' ||
      overlay?.kind === 'reprint' ||
      overlay?.kind === 'reprint-confirm' ||
      overlay?.kind === 'languages' ||
      overlay?.kind === 'printer' ||
      overlay?.kind === 'owed' ||
      overlay?.kind === 'unbind' ||
      overlay?.kind === 'check-ins'
    ) {
      const staffScreen =
        overlay.kind === 'unbind' ? (
          <ChangeEventScreen
            title={binding.title}
            iconPath={binding.iconPath}
            /*
             * Back to the menu it was opened from, not out to the search screen.
             *
             * This prompt is only ever reached from the staff screen now, and a
             * volunteer lands on it two ways: they mis-tapped the row under the
             * one they wanted, or they opened it to check which gathering the
             * kiosk is on. Both of them want to be where they were. Dropping
             * them at the front door instead costs another two-second hold on
             * Clear, with the parent still standing there — and the gate is the
             * gate, so there is no cheaper way back in.
             */
            onStay={() => setOverlay({ kind: 'staff' })}
            outOfTouch={outOfTouchAt !== null}
            // A kiosk that has left a gathering has no business still holding
            // notes about the children who were at it — nor the evening's list
            // of who had a name tag printed, which is the same argument about
            // the same names. All of it goes, by whichever door: see
            // `leaveGathering`.
            onLeave={leaveGathering}
          />
        ) : overlay.kind === 'staff' ? (
          <StaffScreen
            title={binding.title}
            iconPath={binding.iconPath}
            window={eventWindow(locale, binding)}
            /*
             * `none` means *there is nothing here to print*, and nothing else.
             *
             * It used to include `unpaired`, which was wrong in the direction
             * that costs a volunteer a label: a kiosk whose printer is
             * configured but not currently claimed — a browser restarted, a
             * device replugged without a connect event landing — reports
             * `unpaired`, and the queue's `send` deliberately reopens rather
             * than failing for exactly that case. So the door was refusing a
             * reprint the printer would have made, and the person standing
             * there was told to go away by a kiosk that worked.
             *
             * A printer that is configured and not ready is a printer that
             * needs attention, which is what the word says. The reprint screens
             * carry the same warning, and the attempt is what discovers the
             * truth.
             */
            printer={
              !prints || printerState === null || printerState.kind === 'idle'
                ? 'none'
                : printerState.kind === 'ready'
                  ? 'ready'
                  : 'trouble'
            }
            owed={owedRows.length}
            trouble={printerState?.kind === 'trouble' ? printerState.message : null}
            backdrop={!!binding.kioskBackdropId}
            onHideBackdrop={hideBackdrop}
            pins={pins}
            onLanguages={() => setOverlay({ kind: 'languages' })}
            onReprint={() => {
              setBuffer('');
              setSentId(null);
              setOverlay({ kind: 'reprint' });
            }}
            onPrinter={() => setOverlay({ kind: 'printer', from: 'staff' })}
            onChangeEvent={() => setOverlay({ kind: 'unbind' })}
            checkIns={checkIns}
            onCheckIns={() => setOverlay({ kind: 'check-ins', from: 'staff' })}
            onStay={leaveStaff}
          />
        ) : overlay.kind === 'check-ins' ? (
          checkInsModule === null ? (
            <div className="flex h-full items-center justify-center text-ink-500">{tDoor('loading')}</div>
          ) : (
            <checkInsModule.CheckInsScreen
              records={journal}
              nameOf={nameOf}
              isHeld={isHeldInMemory}
              sending={upload.sending}
              line={checkInsLine}
              onTryNow={() => void uploader?.kick()}
              returnsTo={overlay.from === 'home' ? 'check-in' : 'staff'}
              // Opened from the front door, **Done** goes back there — the dot's
              // rule (see `PrinterOverlay`); from the menu, back to the menu.
              onDone={overlay.from === 'home' ? leaveStaff : () => setOverlay({ kind: 'staff' })}
            />
          )
        ) : overlay.kind === 'languages' ? (
          <LanguagesScreen
            pins={pins}
            onPins={setPins}
            onEnglishOnly={englishOnly}
            onDone={leaveStaff}
          />
        ) : overlay.kind === 'reprint' ? (
          <ReprintScreen
            buffer={buffer}
            outcome={reprintOutcome}
            presentIds={presentIds}
            sentId={sentId}
            printerNeedsAttention={printerUnready}
            onKey={onKey}
            onPick={(student) => {
              // Warmed on the tap, the same trick the confirm screen plays: the
              // rasterising is a few hundred thousand pixels in a worker and
              // this is the slack while the confirm is on its way up.
              printing?.warmLabel(grades, locale, student, binding);
              setOverlay({ kind: 'reprint-confirm', student, from: 'reprint' });
            }}
            onDone={leaveStaff}
          />
        ) : overlay.kind === 'owed' ? (
          <OwedScreen
            groups={owedGroups}
            ticked={owedTicked}
            onToggleRow={(studentId) => {
              setOwedTicked((held) => {
                const next = new Set(held);
                if (!next.delete(studentId)) next.add(studentId);
                return next;
              });
            }}
            onToggleGroup={(key) => {
              const rows = owedGroups.find((group) => group.key === key)?.rows ?? [];
              // To *all* unless the group is already all on, which is the
              // useful direction: the leader back from a walk is ticking six
              // rows, not unticking one.
              const allOn = rows.every((row) => owedTicked.has(row.studentId));
              setOwedTicked((held) => {
                const next = new Set(held);
                for (const row of rows) {
                  if (allOn) next.delete(row.studentId);
                  else next.add(row.studentId);
                }
                return next;
              });
            }}
            onCommit={(printingIds, skippingIds) => {
              onOwedCommit(printingIds, skippingIds);
              // Back to the screen whose primary opened this, where the
              // receipt for the press is.
              setOverlay(overlay.from);
            }}
            onBack={() => setOverlay(overlay.from)}
          />
        ) : overlay.kind === 'reprint-confirm' ? (
          <ReprintConfirmScreen
            student={overlay.student}
            lines={labelLinesFor(overlay.student)}
            printedAt={lastPrintedAt(overlay.student.id)}
            printerNeedsAttention={printerUnready}
            onPrint={() => {
              reprintFor(overlay.student);
              setOverlay(overlay.from === 'reprint' ? { kind: 'reprint' } : overlay.from);
            }}
            onBack={() => {
              // Backed out, so the raster warmed on the way in is not wanted.
              printing?.forgetLabel(overlay.student.id);
              setOverlay(overlay.from === 'reprint' ? { kind: 'reprint' } : overlay.from);
            }}
          />
        ) : (
          <PrinterScreen
            printing={printing!}
            config={printerConfig ?? { model: DEFAULT_PRINTER_MODEL, label: DEFAULT_PRINTER_LABEL }}
            hasConfig={printerConfig !== null}
            /* What decides whether the blue control mid-evening is the reprint
               or the connect. A gathering that prints nothing has no printer
               errand, however the transport is feeling. */
            gatheringPrints={prints}
            printedTonight={printedTonight}
            /* The debts, and what the last press did about them — see the
               printer screen's head. The offer is a confirm away, never a
               print: this screen's primary opens it. */
            owedIds={owedIds}
            owedSent={owedSent}
            onPrintOwed={() => openOwed(overlay)}
            onReprint={(label) => {
              /*
               * A row of the log opens the same confirm the by-name path opens.
               * It used to print on contact, inside a pane that has to be
               * scrolled to reach the rest of itself — so the first touch of a
               * scroll gesture spent a label for whichever child the thumb
               * pushed off with, and this device has no undo.
               *
               * A child who has left the roster since cannot be re-rastered, so
               * their row does nothing rather than printing something built from
               * a name.
               */
              const student = students.find((row) => row.id === label.studentId);
              if (student) {
                printing?.warmLabel(grades, locale, student, binding);
                // The door itself rather than the word: this screen has two
                // ways in, and Back has to come home to the one that was used.
                setOverlay({ kind: 'reprint-confirm', student, from: overlay });
              }
            }}
            onReprintByName={() => {
              setBuffer('');
              setSentId(null);
              setOverlay({ kind: 'reprint' });
            }}
            /* As above: the policy check is the one write from this screen
               that can leave the kiosk with no printer. */
            onConfigChange={setPrinterConfig}
            returnsTo={overlay.from === 'home' ? 'check-in' : 'staff'}
            onDone={() => {
              setPrinterConfig(readPrinterConfig());
              // Opened from the dot, so **Done** is a return to the screen the
              // dot is on — `leaveStaff` rather than the staff screen, because
              // the buffer and the sent row belong to a flow nobody entered.
              if (overlay.from === 'home') leaveStaff();
              else setOverlay({ kind: 'staff' });
            }}
          />
        );

      return (
        <>
          {backdrop}
          <StaffSession
            onReturn={leaveStaff}
            /* The one screen back here whose next step is a question put to a
               person — see `STAFF_ASKING_MS`. */
            returnMs={
              overlay.kind === 'languages'
                ? STAFF_ASKING_MS
                : overlay.kind === 'check-ins'
                  ? STAFF_READING_MS
                  : STAFF_RETURN_MS
            }
          >
            {overlay.kind === 'printer' && !printing ? (
              <div className="flex h-full items-center justify-center text-ink-500">{tDoor('loading')}</div>
            ) : (
              staffScreen
            )}
          </StaffSession>
        </>
      );
    }

    if (overlay?.kind === 'success') {
      return (
        <>
          {backdrop}
          <SuccessScreen
            students={overlay.students}
            intent={overlay.intent}
            room={binding.location ?? null}
            onDone={() => {
              // Home, cleared. A parent with three kids retypes their four digits
              // rather than the whole queue behind them reading the last one's
              // name — and a kiosk left alone mid-search shows nothing about
              // whoever walked away from it.
              setOverlay(null);
              setBuffer('');
            }}
          />
        </>
      );
    }
    if (overlay?.kind === 'see-a-leader') {
      return (
        <>
          {backdrop}
          <SeeALeaderScreen
            onDone={() => {
              setOverlay(null);
              setBuffer('');
            }}
          />
        </>
      );
    }

    if (overlay?.kind === 'not-open') {
      return (
        <>
          {backdrop}
          <NotOpenScreen
            opensAt={overlay.opensAt}
            onDone={() => {
              // Home, cleared — the same landing the tick makes, for the same
              // reason: the next family starts from blank glass.
              setOverlay(null);
              setBuffer('');
            }}
          />
        </>
      );
    }
    if (overlay?.kind === 'sibling') {
      const { from } = overlay;
      const already = new Set([from.student.id, ...from.family.map((member) => member.id)]);
      return (
        <>
        {backdrop}
        <SiblingScreen
          student={from.student}
          buffer={buffer}
          onKey={onKey}
          students={students}
          excludeIds={already}
          presentIds={presentIds}
          onPick={(found) => {
            /*
             * Straight back to the confirm with them on it, ticked. Not a
             * second confirm screen of their own: the parent is assembling one
             * group, and the button at the end says how many it covers.
             */
            printing?.warmLabel(grades, locale, found, binding);
            setBuffer('');
            setOverlay({ ...from, family: [...from.family, found] });
          }}
          onRegister={() => startSiblingWizard([from.student, ...from.family])}
          onBack={() => {
            setBuffer('');
            setOverlay(from);
          }}
        />
        </>
      );
    }
    if (overlay?.kind === 'confirm') {
      return (
        <>
        {backdrop}
        <ConfirmScreen
          student={overlay.student}
          intent={overlay.intent}
          /*
           * Half of this was decided when the row was tapped and half is read
           * here, and which half is which is the whole of `reprintOffer.ts`: the
           * window and the printer are the world's answer and must not move
           * under a thumb already two seconds into a hold; the one label having
           * been spent is the parent's own answer, given on this screen, and a
           * receipt they have to leave and come back for is no receipt.
           */
          reprintOffer={reprintOffer({
            standing: overlay.standing,
            spent: reprintedIds.has(overlay.student.id),
          })}
          onReprint={() => reprintFor(overlay.student)}
          family={overlay.family}
          skipped={overlay.skipped}
          /* Where this child is going, from the binding rather than an event
             read — the kiosk never opens an event document. Null on a
             gathering with no room typed, and the screen falls back to the
             grade line it would otherwise have replaced. */
          room={binding.location ?? null}
          onToggle={(studentId) => {
            const next = new Set(overlay.skipped);
            const ticking = next.delete(studentId);
            if (!ticking) next.add(studentId);
            /*
             * A sibling the prediction did not expect is warmed when the parent
             * says otherwise, not before — see the pick handler. Still ahead of
             * the thumb: a tick is followed by a look at the list, and the
             * commit is a separate press.
             */
            if (ticking && overlay.intent === 'check-in') {
              const member = overlay.family.find((row) => row.id === studentId);
              if (member && prints) printing?.warmLabel(grades, locale, member, binding);
            }
            setOverlay({ ...overlay, skipped: next });
          }}
          onConfirm={(chosen) => onConfirm(overlay, chosen)}
          onFindSibling={() => {
            setBuffer('');
            setOverlay({ kind: 'sibling', from: overlay });
          }}
          onBack={() => {
            // Backed out, so the labels warmed on the way in are not wanted. The
            // cache evicts on its own, but a parent who picks the wrong Noah
            // twice should not push the right one out of it.
            printing?.forgetLabel(overlay.student.id);
            for (const member of overlay.family) printing?.forgetLabel(member.id);
            setOverlay(null);
          }}
        />
        </>
      );
    }
    return (
      <>
      {backdrop}
      <SearchScreen
        binding={binding}
        buffer={buffer}
        onKey={onKey}
        // Computed here, over the scoped pool (or everybody, once widened) —
        // see `searchable` and `outcome`. The screen renders what it is handed.
        outcome={outcome}
        presentIds={presentIds}
        checkedOutIds={checkedOutIds}
        tracksCheckOut={binding.requiresCheckOut ?? false}
        /*
         * "Trouble" — a kiosk with no printer is not a kiosk with a broken
         * one, and neither is one whose printer is simply unpaired — or a
         * printer that is working with name tags still waiting, which is the
         * one addition: the mark means *the printer needs a person*, and a
         * decision nobody has made is a person it needs. It goes out when the
         * tags are printed, skipped, or age out of the offer.
         */
        mark={mark}
        onMark={onMark}
        /* The dot said in words, for ten minutes after a recovery and only on
           glass nobody is touching — see `owedNotice` above. Its tap is the
           dot's own door. */
        owedNotice={owedNotice}
        onOwedNotice={onPrinterDot}
        offlineNotice={offlineNotice}
        onOfflineNotice={onOfflineNotice}
        // Mounted, not merely configured: the header's token step exists for
        // the photograph actually behind the glass, and until the pixels have
        // resolved there is nothing behind it but the page.
        backdrop={backdropUrl !== null}
        refresh={refresh}
        widening={widening}
        onWiden={() => void onWiden()}
        onRegister={startWizard}
        onPick={(student) => {
          const intent = intentFor(student);
          const family = familyFor(student, intent);
          // Before the warming, not after: which siblings arrive ticked is now
          // a real question, and the answer decides what is worth preparing.
          const skipped = skippedFor(student, intent, family);
          const taking = family.filter((member) => !skipped.has(member.id));
          /*
           * Start building the label now, while the confirm screen is on its way
           * up and a thumb is on its way to the button. This is the whole reason
           * a label is moving by the time the tick paints — the rasterising is a
           * few hundred thousand pixels in a worker, and this is the slack.
           *
           * Only for a check-in, because only a check-in prints. On a gathering
           * that tracks check-out, most taps once the room has filled are
           * check-outs, and rasterising for those is work thrown away.
           *
           * Only the siblings arriving *ticked*, which since the tick began
           * failing closed is none of them: the loop below is a no-op on the
           * way in, and every sibling is warmed by the tap that includes them
           * (see `onToggle`), which is still ahead of the thumb reaching the
           * button. That is the right way round rather than a loss. Warming the
           * whole offer would rasterise a few hundred thousand pixels for each
           * child a parent was never going to take, in the same worker the one
           * they did take is queued behind.
           *
           * The loop stays because `skipped` is the caller's to decide and this
           * screen should not assume it is always everybody.
           */
          if (prints && intent === 'check-in') {
            printing?.warmLabel(grades, locale, student, binding);
            for (const member of taking) printing?.warmLabel(grades, locale, member, binding);
          }
          setOverlay({
            kind: 'confirm',
            student,
            intent,
            family,
            skipped,
            standing: reprintStanding({
              studentId: student.id,
              now: Date.now(),
              checkedInAtMs,
              labelWouldPrint: prints && printerState?.kind !== 'trouble',
            }),
          });
        }}
        /*
         * The hold on Clear used to open **Change event?** directly, so every
         * staff errand was on the far side of unbinding the kiosk: to get one
         * child a second sticker a volunteer shut the door on the queue, walked
         * out through the chooser, and held a row for two seconds to put the
         * kiosk back where it already was. It opens the doors now, and leaving
         * the gathering is one of them rather than all of them.
         */
        onStaffGate={onStaffGate}
        pins={pins}
      />
      </>
    );
  }

  // Waiting on the services chunk for a screen that needs it.
  return <div className="flex h-full items-center justify-center text-ink-500">{tDoor('loading')}</div>;
}
