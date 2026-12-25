/**
 * The kiosk's localStorage, in one place.
 *
 * Every key is namespaced `tally:kiosk:` — the kiosk shares an origin with the
 * main app, and must never collide with `tally:roster` or `tally:theme`.
 * Reads parse defensively and answer null for anything malformed: a kiosk that
 * throws on a corrupt cache entry is a kiosk somebody has to drive out and
 * reboot.
 */
import { isDeviceId } from '@/lib/kioskDevice';
import { isQuietHour } from '@/lib/kioskQuietHour';
import { DEFAULT_LOCALE, LOCALES, type Locale } from '@/lib/locales';
import { asGrade } from '@/types';
import type { KioskStudent } from './search';

export const KIOSK_KEYS = {
  binding: 'tally:kiosk:binding',
  roster: 'tally:kiosk:roster',
  phoneIndex: 'tally:kiosk:phoneIndex',
  /**
   * Who belongs to the gathering this kiosk is bound to — the scoped search and
   * the pre-ticked siblings. Cached whole rather than per chain: it is one small
   * document, and a kiosk moved to a different gathering must not have to go
   * back to the network before it can find anybody.
   */
  participation: 'tally:kiosk:participation',
  /**
   * The last pulse revisions this kiosk acted on — see `fetchPulse` in
   * services. On disk so that a reboot compares against what this kiosk last
   * saw: a change that happened while it was powered off is caught on the
   * first poll instead of waiting out a cache TTL.
   */
  pulse: 'tally:kiosk:pulse',
  /**
   * The old retry queue, read once by `migrateLegacyQueue` and then gone. The
   * kiosk's taps are the journal's now — one key each, under
   * `tally:kiosk:record:` (see `journal.ts`).
   */
  pending: 'tally:kiosk:pending',
  /**
   * Who this tablet believes is in the room for the bound gathering — see
   * `room.ts`. Ids only, and cleared with the rest of the evening.
   */
  room: 'tally:kiosk:room',
  pairing: 'tally:kiosk:pairing',
  /**
   * Who this device is, to the server: the id its session is minted for.
   *
   * Minted once by the kiosk and kept for the life of the storage container.
   * It is the key of the device row `claimKioskToken` writes, which is the
   * kiosk's standing in the rules — so a wiped tablet is a new kiosk, which is
   * the honest answer, and an installed copy of a browser-paired one is too
   * (see `install.ts`).
   */
  deviceId: 'tally:kiosk:deviceId',
  /**
   * The label printer attached to *this* device: model and loaded media.
   *
   * Deliberately not on the event, and deliberately not in Firestore. Which
   * roll is loaded is a fact about the machine in this lobby — see
   * `lib/labelTemplate.ts` — and this key is also what tells the kiosk whether
   * to load the printing module at all, so a kiosk with no printer never parses
   * a byte of it.
   */
  printer: 'tally:kiosk:printer',
  /**
   * What has happened to that printer lately — see `printing/log.ts`.
   *
   * A bounded ring of events with no names in it, kept across the nightly
   * reload on purpose: the reload is one of the things it exists to explain,
   * and the question it answers — "why did the kiosk say the printer was
   * unplugged?" — is asked the morning after.
   */
  printerLog: 'tally:kiosk:printerLog',
  /**
   * The print server this kiosk may print through — see `readPrintServer`.
   *
   * Written by the kiosk from what `getKioskEvents` hands it, never typed on
   * the tablet: the core team enters the address and token once in Settings
   * and every kiosk picks them up. Held beside the printer rather than on it,
   * because it is a fact about the building, not about which printer this
   * kiosk chose — a kiosk that has never paired a printer still knows there
   * is a print server to offer. docs/wifi-printing.md §2.
   */
  printServer: 'tally:kiosk:printServer',
  /**
   * The Chinese slice of the message catalogue, if this kiosk speaks Chinese.
   *
   * One locale at a time — a lobby has one default language and the switcher on
   * the search screen is for the family whose language is not it, not a second
   * setting. Kept for the same reason the roster is: the words have to be on
   * the glass before the network answers. Discarded when it no longer matches
   * the build — see `src/kiosk/messages.ts`.
   */
  messages: 'tally:kiosk:messages',
  /**
   * The languages this lobby's families read beside English — see `readPins`.
   *
   * A property of the tablet on the wall, like the printer: set on the pairing
   * screen, offered at the top of the search screen, taken off again by the
   * staff gate's **English only** row. Never the family's own choice, which is
   * the provider's one current language and rests back to English on its own.
   */
  pins: 'tally:kiosk:pins',
  /** The local date of the last quiet-hour reload — see `claimNightlyReload`. */
  reloadedOn: 'tally:kiosk:reloadedOn',
} as const;

export function readJson<T>(key: string): T | null {
  try {
    const raw = localStorage.getItem(key);
    // Stryker disable next-line ConditionalExpression: nothing observable turns
    // on this. A missing key is `null`, which `JSON.parse` coerces to the string
    // "null" and answers `null` for; an empty one throws into the catch, which
    // answers `null` too. It is here to say what the empty cases mean.
    if (!raw) return null;
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}

export function writeJson(key: string, value: unknown): void {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // Storage full or blocked. The kiosk keeps working from memory; the cache
    // is a warm-start convenience, never the source of truth.
  }
}

export function removeKey(key: string): void {
  try {
    localStorage.removeItem(key);
  } catch {
    // Same posture as writeJson.
  }
}

/* -------------------------------------------------------------------------- */
/* The nightly reload                                                          */
/* -------------------------------------------------------------------------- */

/**
 * Whether tonight's reload is still to be had, taking it if so.
 *
 * On disk because the page that reloads is not the page that has to know: the
 * next one comes up inside the same quiet hour, and without this it reloads
 * again every minute until five.
 *
 * Read back rather than trusted, since `writeJson` swallows a full or blocked
 * store. When the night cannot be remembered the page's own age answers: one
 * that loaded inside tonight's hour is already the fresh page the reload is
 * for. That still sheds a weeks-old page, and still cannot loop.
 */
export function claimNightlyReload(loadedAt: Date): boolean {
  const now = new Date();
  const tonight = now.toDateString();
  if (readJson(KIOSK_KEYS.reloadedOn) === tonight) return false;
  writeJson(KIOSK_KEYS.reloadedOn, tonight);
  if (readJson(KIOSK_KEYS.reloadedOn) === tonight) return true;
  return !(isQuietHour(loadedAt) && loadedAt.toDateString() === tonight);
}

/* -------------------------------------------------------------------------- */
/* The device id                                                               */
/* -------------------------------------------------------------------------- */

/**
 * This kiosk's own id — read off the disk, or minted now and kept.
 *
 * Minted here rather than by the server so that a device has its id *before*
 * it has a session: the pairing claim sends it up, and the uid the token is
 * minted for is derived from it. The shape is `kiosk-` and 24 hex characters,
 * which `DEVICE_ID_PATTERN` admits with room to spare; anything on the disk
 * that does not fit the pattern is treated as absent rather than sent, since
 * it is about to become a document path.
 *
 * Kept for the life of the storage container. A wiped tablet is a new kiosk —
 * the honest answer — and so is an installed copy of a browser-paired one,
 * which is why `install.ts` asks for the install before the pairing.
 */
export function ensureDeviceId(): string {
  const held = readJson<unknown>(KIOSK_KEYS.deviceId);
  if (isDeviceId(held)) return held;
  const minted = mintDeviceId();
  writeJson(KIOSK_KEYS.deviceId, minted);
  return minted;
}

function mintDeviceId(): string {
  const bytes = new Uint8Array(12);
  if (globalThis.crypto?.getRandomValues) {
    globalThis.crypto.getRandomValues(bytes);
  } else {
    // No WebCrypto — an old WebView. Uniqueness is all the id needs, not
    // secrecy: the secret in the pairing handshake is a separate thing.
    for (let i = 0; i < bytes.length; i += 1) bytes[i] = Math.floor(Math.random() * 256);
  }
  return `kiosk-${Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('')}`;
}

/* -------------------------------------------------------------------------- */
/* The roster cache                                                            */
/* -------------------------------------------------------------------------- */

/**
 * The shape version of the cached roster. Bump it when a *row* gains a field the
 * kiosk relies on being there.
 *
 * Every other cache in here degrades safely when it is stale — a missing student
 * is a search that finds nobody, and the refresh behind the screen fixes it. The
 * allergy flag is the first field where "absent" and "false" are different
 * claims and only one of them is safe: a roster cached before this version has
 * no `hasAllergies`, and reading that as "no allergy" would print a clean label
 * for a child with a peanut allergy for as long as the cache lasts. So a cache
 * from a previous shape is ignored outright rather than half-trusted. The screen
 * still paints instantly — `KioskApp` seeds from this same reader and the
 * network copy lands a moment later — it simply paints an empty roster once,
 * after a deploy, instead of a confidently wrong one.
 */
export const KIOSK_ROSTER_VERSION = 2;

export interface CachedRoster {
  version?: number;
  fetchedAtMs: number;
  students: KioskStudent[];
}

/** The cached roster, or null when there is none this build can trust. */
export function readCachedRoster(): CachedRoster | null {
  const stored = readCachedRosterOfAnyVersion();
  return stored && stored.version === KIOSK_ROSTER_VERSION ? stored : null;
}

/**
 * The cached roster whatever shape it is in — for when the network has failed
 * and the choice is between an old copy and nothing.
 *
 * Nothing is the worse answer. A kiosk that rebooted into a new build with the
 * hallway switch unplugged would otherwise have an empty search box and no way
 * to check anybody in, which is a far bigger failure than the one the version
 * gate exists to prevent. The rows are still names and grades; what they may
 * lack is the allergy flag, and a missing flag reads as "print no allergy line"
 * — exactly what every label did before the token existed. It is never read as
 * a positive "this child has nothing on file" while a fresh copy is reachable,
 * because `readCachedRoster` above refuses it first.
 */
export function readCachedRosterOfAnyVersion(): CachedRoster | null {
  const stored = readJson<CachedRoster>(KIOSK_KEYS.roster);
  if (!stored || !Array.isArray(stored.students) || stored.students.length === 0) return null;
  /*
   * The grade is re-checked on the way out, because a cache is the one input
   * that can be older than the code reading it. A build before `asGrade` wrote
   * whatever the backend offered, including the `-1` a graduation year derives
   * for a child not yet in school — and this is the copy the screen paints from
   * at boot, before any network read lands, and the only copy it has at all
   * when the hallway switch is unplugged.
   */
  const students = stored.students.map((student) => ({ ...student, grade: asGrade(student.grade) }));
  return { ...stored, students };
}

export function writeCachedRoster(students: KioskStudent[]): void {
  writeJson(KIOSK_KEYS.roster, {
    version: KIOSK_ROSTER_VERSION,
    fetchedAtMs: Date.now(),
    students,
  } satisfies CachedRoster);
}

/* -------------------------------------------------------------------------- */
/* The participation cache                                                     */
/* -------------------------------------------------------------------------- */

/**
 * Who belongs to a gathering, as the kiosk holds it. See `loadParticipation`.
 *
 * The reader lives here rather than in `services` so that `KioskApp` can seed
 * from it synchronously at mount, exactly as it seeds the roster and the phone
 * index. The alternative is a kiosk that is briefly unscoped on every boot —
 * safe, because every failure here widens the search rather than narrowing it,
 * but needlessly non-deterministic for something already on the disk.
 */
export interface CachedParticipation {
  fetchedAtMs: number;
  builtAtMs: number | null;
  chains: Record<string, { participated: string[]; recent: string[] }>;
}

export interface KioskParticipationScope {
  participated: ReadonlySet<string>;
  recent: ReadonlySet<string>;
}

/**
 * Empty means "nothing to scope by" to every reader.
 *
 * Stryker cannot answer for this one and says so: the object is built when the
 * module loads, which is before any mutant is switched on, so a test can read
 * the emptied version only by reloading the module — see `docs/mutation-testing.md`.
 */
// Stryker disable next-line ObjectLiteral: built at module load, so no test run can see it emptied.
export const NO_PARTICIPATION: KioskParticipationScope = {
  participated: new Set<string>(),
  recent: new Set<string>(),
};

export function participationScope(
  stored: CachedParticipation | null,
  chain: string | null | undefined,
): KioskParticipationScope {
  const held = chain ? stored?.chains?.[chain] : undefined;
  if (!held) return NO_PARTICIPATION;
  return {
    participated: new Set(Array.isArray(held.participated) ? held.participated : []),
    recent: new Set(Array.isArray(held.recent) ? held.recent : []),
  };
}

/** The scope for one chain, straight off the disk. */
export function readCachedParticipation(chain: string | null | undefined): KioskParticipationScope {
  return participationScope(readJson<CachedParticipation>(KIOSK_KEYS.participation), chain);
}

/* -------------------------------------------------------------------------- */
/* The pulse cache                                                             */
/* -------------------------------------------------------------------------- */

/**
 * The revisions this kiosk last acted on, one number per channel.
 *
 * Numbers only. The revs are opaque change markers: any difference from the
 * live document means "refetch that channel", nothing more. (A copy written
 * by a pre-retirement bundle may carry a `registration` number; it is ignored
 * on read and dropped on the next write.)
 */
export interface CachedPulse {
  roster: number;
  phones: number;
  participation: number;
  /**
   * Absent from copies written before the print server existed, and read as
   * zero then — which is the one value guaranteed to differ from any live
   * revision, so the first poll after an upgrade refetches it.
   */
  printServer: number;
}

function pulseNumber(value: unknown): number {
  // Stryker disable next-line ConditionalExpression: `Number.isFinite` — the
  // static one, not the global — is already false for everything that is not a
  // number, so the `typeof` refuses nothing it would let through. It is here
  // for the narrowing that makes `value` a number at the return.
  return typeof value === 'number' && Number.isFinite(value) ? value : 0;
}

export function readCachedPulse(): CachedPulse | null {
  const stored = readJson<CachedPulse>(KIOSK_KEYS.pulse);
  if (!stored || typeof stored !== 'object') return null;
  return {
    roster: pulseNumber(stored.roster),
    phones: pulseNumber(stored.phones),
    participation: pulseNumber(stored.participation),
    printServer: pulseNumber(stored.printServer),
  };
}

export function writeCachedPulse(pulse: CachedPulse): void {
  writeJson(KIOSK_KEYS.pulse, pulse);
}

/* -------------------------------------------------------------------------- */
/* The print server                                                            */
/* -------------------------------------------------------------------------- */

/**
 * Where this kiosk may print over Wi-Fi, as Tally handed it over.
 *
 * `url` is the print server's WebSocket endpoint and `token` the bearer token
 * the core team pasted into Settings; `rev` is the save that produced them,
 * compared with `!==` and never ordered. Null means the kiosk has no print
 * server and prints over USB only. See `functions/src/kiosk/printServer.ts`.
 */
export interface KioskPrintServer {
  url: string;
  token: string;
  rev: number;
}

/** A well-formed print server, or null for anything less. */
export function sanitizePrintServer(value: unknown): KioskPrintServer | null {
  if (!value || typeof value !== 'object') return null;
  const { url, token, rev } = value as Record<string, unknown>;
  if (typeof url !== 'string' || !/^wss?:\/\//.test(url)) return null;
  if (typeof token !== 'string' || token === '') return null;
  return { url, token, rev: pulseNumber(rev) };
}

export function readPrintServer(): KioskPrintServer | null {
  return sanitizePrintServer(readJson(KIOSK_KEYS.printServer));
}

/**
 * Remembers what the server said — including that there is none, which is how
 * clearing the card in Settings turns the feature off on every kiosk.
 */
export function writePrintServer(server: KioskPrintServer | null): void {
  if (server) writeJson(KIOSK_KEYS.printServer, server);
  else removeKey(KIOSK_KEYS.printServer);
}

/* -------------------------------------------------------------------------- */
/* The pinned languages                                                        */
/* -------------------------------------------------------------------------- */

/**
 * How many languages a lobby can offer beside English.
 *
 * Three is every language the catalogue has, so the cap is not a limit any
 * lobby meets today. It is here so the switch on the search screen has one
 * known largest shape — four names, two across and two down — and so a hand-
 * edited key cannot hand the idle screen a column of buttons.
 */
export const MAX_PINS = 3;

/**
 * A stored set of languages, made safe to offer, in the one order the kiosk
 * ever offers them.
 *
 * English is never a pin: it is the resting language and the first cell of the
 * switch whatever this list says. Anything else that is not a locale this
 * build speaks — a tag from a build that spoke more, a typo in a hand-edited
 * key — is dropped rather than offered, because the next thing done with a pin
 * is to import its catalogue and put its name on a button.
 *
 * ## Which is a set, not a sequence
 *
 * The pins were kept in the order a volunteer tapped them, and the switch
 * stood in that order. It bought nothing and cost a question nobody should
 * have to answer at a kiosk with a queue: *does it matter which I press
 * first?* The chips are drawn in catalogue order, so the control and the
 * switch then disagreed — a lobby that tapped Chinese then Spanish read
 * `Español · 简体中文` across the chips and `简体中文 · Español` on the glass —
 * and the only way to reorder was to unpin everything and start again, which
 * nothing said.
 *
 * So the order is the catalogue's, decided here and nowhere else. Tapping is
 * a set operation: the same three languages give the same switch however they
 * were chosen, and there is no sequence to get wrong, to show, or to explain.
 */
export function sanitizePins(value: unknown): Locale[] {
  if (!Array.isArray(value)) return [];
  /*
   * Asked for, rather than accepted. The stored list is a question — *are
   * these offered?* — and the catalogue answers it, which is what makes the
   * set untyped: a tag from a build that spoke more languages, or a typo in a
   * hand-edited key, is simply a question nothing says yes to. Sieving the
   * input first and then sieving the catalogue would be the same filter
   * written twice, and the second copy is the one that decides the order.
   */
  const asked = new Set<unknown>(value);
  /*
   * `slice` is the bound `MAX_PINS` exists for. It cannot fire while the
   * catalogue holds exactly `MAX_PINS` languages besides English, so no test
   * can reach it; it is here because the cap is a number and the catalogue is
   * a list, and nothing makes them move together.
   */
  // Stryker disable next-line MethodExpression: the cap is unreachable — see above.
  return LOCALES.filter((locale) => locale !== DEFAULT_LOCALE && asked.has(locale)).slice(
    0,
    MAX_PINS,
  );
}

/** The languages this kiosk offers beside English, in the order it offers them. */
export function readPins(): Locale[] {
  return sanitizePins(readJson<unknown>(KIOSK_KEYS.pins));
}

export function writePins(pins: readonly Locale[]): void {
  writeJson(KIOSK_KEYS.pins, sanitizePins(pins));
}
