/**
 * The Predictive Roster (PRD 4.2).
 *
 * Pure functions only — no Firebase, no React. Everything the check-in screen
 * shows is derived here from plain data, which keeps the interesting logic
 * fully testable and keeps the components dumb.
 *
 * The rule: a student is flagged `isRecent` when they attended at least
 * `predictiveMinAttended` of the last `predictiveOfLastN` instances of *one
 * specific gathering*. Friday history predicts Friday; Sunday history predicts
 * Sunday. They never cross. A one-off names the gathering it borrows from and
 * otherwise predicts from nothing — see `lib/gatherings.ts`.
 *
 * The prediction is a *filter* on one list, not a block above it. See
 * `RosterFocus` for why the check-in screen stopped moving students around.
 */
import { isForGrade } from '@/lib/gatheringGrades';
import { predictionChain } from '@/lib/gatherings';
import { chainKey } from '@/lib/materialize';
import { PARTICIPATION_MAX_AGE_DAYS, thresholdFor } from '@/lib/participation';
import { wasHeld } from '@/lib/sessionHistory';
import { createSearchMatcher, sortByName } from '@/lib/utils';
import type {
  AppSettings,
  AttendanceRecord,
  EventAttendanceSnapshot,
  Grade,
  RosterEntry,
  RosterWarning,
  Rsvp,
  Student,
  TallyEvent,
} from '@/types';

/**
 * Which slice of the one roster list is on screen.
 *
 * These are *filters*, not sections. The check-in screen renders a single list
 * and a tap never moves a student out of it — that was the old three-block
 * layout's worst habit, and with two counselors checking the same queue in at
 * once the list reshuffled under whichever thumb was slower.
 *
 * `recent` and `participated` are nested rather than parallel: the regulars the
 * prediction expects tonight are a subset of everyone who has ever walked into
 * this gathering, which is itself a subset of the ministry's whole roster. That
 * is the ladder the check-in screen widens along — see `resolveFocus`.
 *
 * Both therefore include anyone already checked in, regardless of what the
 * prediction or the history thought of them: a visitor quick-added mid-queue
 * has to be visible without the counselor changing filters, and an accidental
 * tap has to stay reachable so it can be undone.
 *
 * Undoing that tap must not take the row away either — see `pinned`.
 */
export type RosterFocus =
  /**
   * This gathering's whole list. Everybody eligible, unless the gathering says
   * which grades it is for; then it is those grades and anybody who has been.
   */
  | 'all'
  /**
   * The whole church, past the gathering's own grades. The last rung of the
   * ladder, and stood down to `all` where no grades are set, because there the
   * two are the same list.
   */
  | 'everyone'
  | 'recent'
  /**
   * The list the screen opens on, less everybody who is here: who the door is
   * still waiting for. A search stands it down, like the prediction, and so
   * does a gathering with no list worth waiting on (see `offersToCome`).
   *
   * Tapped down like any other list, so somebody checked in while it is on
   * screen stays where they are, green. See `kept`.
   */
  | 'toCome'
  | 'participated'
  | 'checkedIn'
  /**
   * Checked in and not yet checked out — the live room count, and the only
   * number a nursery volunteer is actually working from. Both of these are
   * stood down to `all` on an event that does not track check-out, so a
   * leftover value cannot strand somebody on a filter whose chip is not on
   * screen.
   */
  | 'inRoom'
  | 'checkedOut';

/**
 * What "has participated" is being measured against, for the screen that has to
 * say so out loud.
 *
 * `gathering` — attended one of this chain's loaded past instances. The answer
 * a counselor means by "who comes to this".
 *
 * `ever` — attended anything in the last year, read off the student's own
 * `lastAttendedAt`. The fallback for an event with no history to read: a retreat
 * that borrows from nothing, or the very first night of a new gathering. It is
 * a weaker claim, so the roster heading says which one it is rather than letting
 * the two look alike. Same year as everything else — a student last seen in the
 * spring of the year before last belongs to no roster this app draws.
 *
 * `none` — nothing worth filtering by. An RSVP trip is already a curated list;
 * narrowing it again could only hide somebody who said yes.
 */
export type ParticipationSource = 'gathering' | 'ever' | 'none';

/** One button on the grade picker: a grade, or `null` for "no grade". */
export type GradeChoice = Grade | null;

/** A grade on offer, and how many rows picking it alone would leave. */
export interface GradeCount {
  grade: GradeChoice;
  count: number;
}

export interface RosterFilters {
  /** Free text from the persistent search bar. */
  query?: string;
  /**
   * Restrict to these grades, `null` being nobody's grade on file. Empty or
   * omitted means everybody.
   */
  grades?: readonly GradeChoice[];
  /** Only students still missing parent contact info. */
  incompleteOnly?: boolean;
  /** Which slice of the list to show. Defaults to all of it. */
  focus?: RosterFocus;
}

/**
 * How many people, split by the gender the people backend holds.
 *
 * `unset` is a student with no gender on file (`Student.gender === null`) — a
 * visitor quick-added at the door, a backend that holds neither value, or a
 * register entry whose student has left the roster. It is a real bucket, never
 * folded into the other two, so the three always add up to the head count.
 */
export interface GenderCounts {
  male: number;
  female: number;
  unset: number;
}

/**
 * One grade's line in the check-in breakdown.
 *
 * Counted over everybody eligible tonight, *before* the grade filter, so the
 * sheet keeps offering every grade while the list is narrowed to one — the
 * same reason `gradesOnList` is collected there.
 */
export interface GradeBreakdown {
  /** Null for everybody with no grade: the nursery, adults, former students. */
  grade: Grade | null;
  /** Checked in. Attendance — check-out does not touch it. */
  present: GenderCounts;
  /** Checked in and not checked out. Equal to `present` where nobody checks out. */
  inRoom: GenderCounts;
  /** Students the prediction expects in this grade — the regulars. */
  usual: number;
  /** Checked in tonight for the first time anywhere. */
  firstTime: number;
}

export interface RosterView {
  /** The one roster list, A–Z, already narrowed by `focus` and the query. */
  entries: RosterEntry[];
  /**
   * The regulars In room is still waiting for, A–Z — the list drawn under it.
   *
   * Only ever filled on a gathering that tracks check-out, under the In room
   * focus, with no search running. There the filter row spends its slots on
   * the room, which used to leave a check-out gathering with no way to see its
   * regulars at all — and on a morning the room fills from a lobby kiosk,
   * "who usually comes and is not here yet" is the question the door is
   * actually asking. It is not a filter, and it moves nothing: a regular who
   * arrives leaves this list for In room by the kiosk's hand, and one checked
   * in from here stays here, green, for as long as `held` says so.
   *
   * Empty everywhere else, so a caller can render it whenever it is non-empty.
   */
  expected: RosterEntry[];
  /**
   * The focus actually applied. A requested `recent` degrades to `all` when the
   * prediction has nothing to say, so callers can render the chip from this and
   * never show an active filter that is not doing anything.
   */
  focus: RosterFocus;
  /**
   * The list this gathering opens on, search aside: the regulars, or whatever
   * stands in for them. The screen's first tab.
   */
  base: 'recent' | 'participated' | 'all';
  /** True when a search query is narrowing the list. */
  isFiltered: boolean;
  /**
   * The grades of the people on this gathering's list, ascending with "no
   * grade" last, and how many of them each one has.
   *
   * Of the list the gathering opens on, not of everybody it could check in. A
   * youth group without grades set can check in anybody the church knows, and
   * offering a counselor Pre-K because of it was a menu of fourteen for a
   * choice between seven. Only a list that has been widened by hand counts the
   * wider list.
   *
   * Collected before the search and before the grade filter itself, so
   * narrowing to one grade does not collapse the grades on offer.
   */
  gradesOnList: readonly GradeCount[];
  /**
   * Tonight by grade and gender, ascending by grade with "no grade" last.
   * Includes a row for every grade on the gathering's own roster, plus one for
   * no grade when anybody on it has none. See `GradeBreakdown`.
   */
  breakdown: readonly GradeBreakdown[];
  /** What `counts.participated` counted, so the screen can say which it means. */
  participationSource: ParticipationSource;
  counts: {
    /**
     * Checked in. This is attendance, and check-out does not touch it: a
     * missed pickup must never reduce a head count.
     *
     * Every record on the register, whether or not its student is still on
     * the roster — the same head count the catch-up list and Insights read
     * off `presentStudentIds`, so the two never disagree. See `formerStudent`.
     */
    present: number;
    /** Checked in and not checked out. `inRoom + checkedOut === present`. */
    inRoom: number;
    /** Checked in and checked out. */
    checkedOut: number;
    /**
     * `present` and `inRoom` before the grade filter: everybody, whichever
     * grade a counselor is looking after. The header prints these. "2 here"
     * over a gathering of eleven is read as the gathering, not the filter.
     */
    presentOverall: number;
    inRoomOverall: number;
    /**
     * Students on this gathering's list, before search filtering: everybody who
     * may be checked in here or, on a gathering with grades set, the ones who
     * belong to it. See `belongs` in `buildRoster`.
     */
    eligible: number;
    /**
     * Everybody who may be checked in here, whatever grades are set. Equal to
     * `eligible` on a gathering without any.
     */
    everyone: number;
    /** Eligible students not yet checked in. */
    absent: number;
    /** How many past instances the prediction actually had to work with. */
    historyWindow: number;
    /** Eligible students the prediction expects, before search filtering. */
    recent: number;
    /**
     * How many rows the Regulars list holds: the prediction's, and anybody else
     * who is here or was a moment ago. The number to print beside its name.
     *
     * `recent` is not that number, and printing it was a sum that did not come
     * out: with one visitor in, a tab read 26 over a list of 27, and 16 to come
     * plus 11 here made 27 as well. `regulars` is always `toCome + present`.
     */
    regulars: number;
    /**
     * Still to come, before search filtering. `null` where the question has no
     * honest answer: a list of everybody the church knows is not a list of who
     * is expected.
     */
    toCome: number | null;
    /** Of `expected`, the ones still not checked in. */
    expectedAbsent: number;
    /**
     * Eligible students who have been to this gathering before (or, under the
     * `ever` source, to anything), before search filtering. Zero when there is
     * nothing to measure against.
     */
    participated: number;
    /**
     * How many past instances `participated` was drawn from — always at least
     * `historyWindow`, and zero unless the source is `gathering`.
     */
    participationWindow: number;
  };
}

/* -------------------------------------------------------------------------- */
/* Prediction                                                                  */
/* -------------------------------------------------------------------------- */

/**
 * How many of the given past instances a student attended.
 * `history` should already be limited to one series and to the most recent
 * `ofLastN` instances (see `buildSeriesHistory`).
 */
export function countRecentHits(
  studentId: string,
  history: readonly EventAttendanceSnapshot[],
): number {
  let hits = 0;
  for (const instance of history) {
    if (instance.presentStudentIds.has(studentId)) hits += 1;
  }
  return hits;
}

/**
 * The threshold actually applied, given how much history exists.
 *
 * The rule itself is in `lib/participation.ts`, because the kiosk's nightly
 * aggregate applies the very same one on the server and two copies of it would
 * drift silently — both would go on producing plausible lists. This is the
 * spelling the roster uses, taking the settings document it already holds.
 */
export function effectiveThreshold(settings: AppSettings, historyWindow: number): number {
  return thresholdFor(settings.predictiveMinAttended, historyWindow);
}

/**
 * Selects the past instances that inform a given event's prediction.
 *
 * Only instances of the same chain count, only instances that have already
 * finished, and only the most recent `ofLastN` of them. The event being checked
 * into is excluded — an event never predicts itself.
 *
 * "Same chain" is `chainKey`, not `seriesId`. A series document is one way to
 * say two gatherings are the same gathering; a shared recurrence root is the
 * other, and it is the only one a weekly event created in the app has. Reading
 * `seriesId` alone meant such an event predicted from nothing forever, however
 * many Saturdays it had behind it, which looked exactly like a broken feature.
 *
 * A one-off names its chain instead of having one. A retreat is not the latest
 * instance of anything, so there is nothing to derive — but the students on the
 * coach are the ones who come on Friday nights, and `predictFromChain` is a
 * leader saying so. Left unset, a trip predicts from nothing, as before.
 *
 * What is never borrowed *from* is another one-off: a retreat is not evidence
 * about who turns up to a retreat, whichever chain either of them names.
 *
 * Nothing older than `PARTICIPATION_MAX_AGE_DAYS` counts, here or anywhere else
 * the roster reads history. A prediction drawn from gatherings a year gone is
 * not a prediction, and one rule for how far back the roster looks is easier to
 * keep true than two.
 *
 * A gathering that never happened is excluded too, whether it was marked
 * cancelled or merely has nobody checked in (see `wasHeld`). That filter runs
 * *before* the slice on purpose: a snowed-out Friday must cost the window
 * nothing rather than consume one of its three slots and quietly demote every
 * regular in the ministry to "not recent".
 */
export function buildSeriesHistory(
  event: Pick<
    TallyEvent,
    'id' | 'mode' | 'seriesId' | 'recurrenceRootId' | 'predictFromChain' | 'startAt'
  >,
  snapshots: readonly EventAttendanceSnapshot[],
  settings: AppSettings,
): EventAttendanceSnapshot[] {
  // Extra dates are left out before the slice, the way a cancelled night is:
  // nobody was expected at the party, so it must not push a real Friday out of
  // a regular's "2 of the last 3". They still count in `buildChainHistory`,
  // which is the wider "does this student belong here" question.
  return buildChainHistory(event, snapshots)
    .filter((snapshot) => !snapshot.event.extra)
    .slice(0, settings.predictiveOfLastN);
}

/**
 * How far back a roster is willing to call somebody one of its own.
 *
 * Defined in `lib/participation.ts` and re-exported here, where every caller
 * already looks for it. Shared for the same reason the threshold is: the kiosk's
 * nightly aggregate has to draw its year from the same place this does, or the
 * lobby screen and the check-in screen quietly disagree about who belongs to a
 * gathering.
 *
 * Measured here from the gathering being checked into rather than from the wall
 * clock, so back-filling last month's register asks who belonged to the room
 * *that* night, and so the same inputs always give the same roster.
 */
export { PARTICIPATION_MAX_AGE_DAYS };

const DAY_MS = 86_400_000;

/** The oldest attendance `event` will count as participation. */
function participationCutoff(event: Pick<TallyEvent, 'startAt'>): Date {
  return new Date(event.startAt.getTime() - PARTICIPATION_MAX_AGE_DAYS * DAY_MS);
}

/**
 * Every past instance of the chain from the last year, newest first, unsliced.
 *
 * The same selection `buildSeriesHistory` makes, minus the prediction's window.
 * The prediction asks a narrow question — "is this student a regular *now*" —
 * and three Fridays is the right amount of evidence for it. "Does this student
 * belong to this gathering" is a different question and wants every Friday the
 * app has, so the two windows are taken separately from one load rather than
 * the wider one being inferred from the narrower.
 *
 * Bounded twice over: by the year above, and by what the caller passed, which is
 * bounded in turn by how far back the check-in screen reads
 * (`useSeriesHistoryEvents`). Whichever is tighter wins, and neither claims to
 * be all of history — which is why the screen prints the window it actually got
 * alongside the count.
 */
export function buildChainHistory(
  event: Pick<
    TallyEvent,
    'id' | 'mode' | 'seriesId' | 'recurrenceRootId' | 'predictFromChain' | 'startAt'
  >,
  snapshots: readonly EventAttendanceSnapshot[],
): EventAttendanceSnapshot[] {
  const chain = predictionChain(event);
  if (!chain) return [];
  const cutoff = participationCutoff(event);
  return snapshots
    .filter(
      (snapshot) =>
        snapshot.event.id !== event.id &&
        snapshot.event.mode !== 'oneoff' &&
        chainKey(snapshot.event) === chain &&
        // Bounded at both ends. The check-in screen only ever loads finished
        // instances, but back-filling last month's register would otherwise
        // count the Fridays since as evidence about who belonged to the room
        // that night — history running backwards.
        snapshot.event.startAt < event.startAt &&
        snapshot.event.startAt >= cutoff &&
        wasHeld(snapshot),
    )
    .sort((a, b) => b.event.startAt.getTime() - a.event.startAt.getTime());
}

/** Everything `buildRoster` asks of the past, answered for everybody at once. */
interface PastEvidence {
  /** What it was worked out for, beside the snapshots themselves. */
  askedFor: string;
  /** `buildChainHistory`'s length: how many nights `beenHere` was drawn from. */
  chainWindow: number;
  /** Everybody at any of them. */
  beenHere: ReadonlySet<string>;
  /** The prediction's few, and how many of those each student was at. */
  historyWindow: number;
  recentHits: ReadonlyMap<string, number>;
}

/**
 * The last answer, held against the snapshots it was read from.
 *
 * Nothing a counselor types or taps changes the past, but the roster is rebuilt
 * for both, and asking a year of Fridays about five hundred students one at a
 * time was two thirds of every rebuild. Snapshots are replaced rather than
 * edited, so the array *is* the version, and the rest of the question is the key.
 */
const evidenceFrom = new WeakMap<readonly EventAttendanceSnapshot[], PastEvidence>();

function pastEvidence(
  event: TallyEvent,
  snapshots: readonly EventAttendanceSnapshot[],
  ofLastN: number,
): PastEvidence {
  const askedFor = JSON.stringify([
    event.id,
    event.mode,
    event.seriesId,
    event.recurrenceRootId,
    event.predictFromChain,
    event.startAt.getTime(),
    ofLastN,
  ]);
  const last = evidenceFrom.get(snapshots);
  if (last?.askedFor === askedFor) return last;

  // One selection, two windows. The prediction reads the most recent few of
  // these; "has been here before" reads all of them.
  const chainHistory = buildChainHistory(event, snapshots);
  // Extra dates only count in the second: see `buildSeriesHistory`.
  const history = chainHistory.filter((instance) => !instance.event.extra).slice(0, ofLastN);

  const beenHere = new Set<string>();
  for (const instance of chainHistory) {
    for (const studentId of instance.presentStudentIds) beenHere.add(studentId);
  }
  const recentHits = new Map<string, number>();
  for (const instance of history) {
    for (const studentId of instance.presentStudentIds) {
      recentHits.set(studentId, (recentHits.get(studentId) ?? 0) + 1);
    }
  }

  const evidence: PastEvidence = {
    askedFor,
    chainWindow: chainHistory.length,
    beenHere,
    historyWindow: history.length,
    recentHits,
  };
  evidenceFrom.set(snapshots, evidence);
  return evidence;
}

/**
 * What this event can honestly measure participation against.
 *
 * An RSVP trip opts out entirely: `isEligible` has already narrowed the roster
 * to the students who said yes, and a second filter over that list could only
 * take away somebody who is getting on the bus.
 *
 * Everything else prefers the gathering's own history and falls back to the
 * student's `lastAttendedAt` when there is none — a retreat pointed at no
 * chain, or a gathering meeting for the first time. That fallback is worth
 * having because the alternative is the whole ministry: on a roster synced from
 * Planning Center, most of the names have never walked into anything.
 */
export function participationSource(
  event: Pick<TallyEvent, 'requiresRsvp'>,
  historyWindow: number,
): ParticipationSource {
  if (event.requiresRsvp) return 'none';
  return historyWindow > 0 ? 'gathering' : 'ever';
}

/* -------------------------------------------------------------------------- */
/* Eligibility                                                                 */
/* -------------------------------------------------------------------------- */

/**
 * Who may appear on this event's roster at all, before any UI filtering.
 *
 * Recurring events open to every active student. One-off events with an RSVP
 * requirement are restricted to students who said yes or maybe — a declined
 * RSVP means they are not getting on the bus (Journey 4).
 *
 * Anyone already checked in is always eligible regardless of the above. A
 * student who was checked in by mistake, or who turned up despite declining,
 * must remain visible so a counselor can see and undo it — which is why
 * `buildRoster` passes a pinned student here as checked in even once they are
 * not.
 */
export function isEligible(
  student: Student,
  event: Pick<TallyEvent, 'mode' | 'requiresRsvp'>,
  rsvp: Rsvp | undefined,
  isCheckedIn: boolean,
): boolean {
  if (isCheckedIn) return true;
  if (student.status !== 'active') return false;
  if (event.requiresRsvp) return rsvp !== undefined && rsvp.status !== 'no';
  return true;
}

/**
 * Advisory badges for one roster row.
 *
 * Both depend only on the student, never on the event: what a counselor needs
 * to know about a kid does not change between a Friday and a retreat.
 */
export function computeWarnings(student: Student): RosterWarning[] {
  const warnings: RosterWarning[] = [];
  if (student.hasAllergies) warnings.push('allergy');
  // `=== false` deliberately, not falsy: `null` means nobody has checked, and a
  // badge on every row is a badge nobody reads.
  if (student.profileComplete === false) warnings.push('incomplete-profile');
  // Their Planning Center record is known dead, so the rules will refuse the
  // check-in; the row has to say so before the tap, not after it fails.
  if (student.upstreamRecordMissing === true) warnings.push('record-missing');
  return warnings;
}

/* -------------------------------------------------------------------------- */
/* The roster itself                                                           */
/* -------------------------------------------------------------------------- */

export interface BuildRosterInput {
  event: TallyEvent;
  students: readonly Student[];
  /** Live attendance for `event`. */
  attendance: readonly AttendanceRecord[];
  /** Live RSVPs for `event`. Empty for recurring events. */
  rsvps: readonly Rsvp[];
  /** Past instances of the same series, any order — filtered here. */
  history: readonly EventAttendanceSnapshot[];
  settings: AppSettings;
  filters?: RosterFilters;
  /**
   * Students to keep on the roster whatever happens to their attendance.
   *
   * Checking somebody in pulls them onto the Recent list even when the
   * prediction never expected them there. Undoing it used to drop them straight
   * back off, which is exactly backwards: an undo is most often a correction of
   * a mis-tap, and the row the counselor now needs is the one that just
   * vanished. So the caller holds the ids it has seen checked in and passes
   * them here, and they stay put — on Recent, and eligible for the roster at
   * all — until the page is reloaded.
   *
   * Deliberately not persisted anywhere: it is a courtesy to the thumb in the
   * middle of a correction, not a lasting claim that these students are
   * regulars. Reload and the list is the prediction's again.
   */
  pinned?: ReadonlySet<string>;
  /**
   * Regulars drawn on the "not here yet" list, held there.
   *
   * The second list under In room on a check-out gathering (see `expected`) is
   * one a counselor taps down, and a tap never moves a row: a regular checked in
   * from it turns green where it stands instead of leaving for the In room list
   * above. So does one the lobby kiosk or the other phone checks in, because
   * the row under this thumb moves just the same whoever's tap it was. A held
   * student is drawn in `expected` and left out of `entries`, so nobody is on
   * screen twice.
   */
  held?: ReadonlySet<string>;
  /**
   * Everybody the main list has drawn since it was last drawn afresh.
   *
   * They stay on it, whatever has happened to them since: checked in from To
   * come, undone on Here, collected from In room. The row says what they are
   * now and stands where it was, so no tap, this counselor's or another's, moves
   * the name somebody else is about to press. The caller starts again with an
   * empty set when a counselor asks for a list (see `useSteadyList`).
   */
  kept?: ReadonlySet<string>;
}

/** Shared so an unpinned call allocates nothing per render. */
const EMPTY_PINNED: ReadonlySet<string> = new Set();

/**
 * Earlier arrival first, then id. Only ever asked about two former rows, whose
 * records are what the rows were built from — see `buildRoster`'s sort.
 */
function arrivalOrder(a: RosterEntry, b: RosterEntry): number {
  const arrived = (entry: RosterEntry) => entry.attendance?.checkedInAt.getTime() ?? 0;
  return (
    arrived(a) - arrived(b) ||
    (a.student.id < b.student.id ? -1 : a.student.id > b.student.id ? 1 : 0)
  );
}

/**
 * Whether a requested focus can actually be honoured, and what to show instead.
 *
 * `recent` is the default the check-in screen opens on, so it has to fail
 * gracefully rather than present an empty list. It used to fail all the way to
 * the whole roster, which on a Planning Center sync is every teenager the church
 * has a record of — a hundred and twenty-nine names, most of whom have never
 * come to anything. So a stood-down `recent` lands on `participated` first and
 * only reaches `all` when that has nothing to offer either.
 *
 * A search is a direct lookup and stands every list down, the ones of who is here
 * included: the student in front of the counselor may well be somebody this
 * gathering has never seen, and a search box that cannot find them is worse than
 * a long list. On a nursery, which opens on In room, the child being looked up is
 * usually the one who has just arrived; a search held to the room answered "No
 * match" and offered to add them a second time.
 *
 * `participated` is also stood down when it would not narrow anything. A filter
 * that selects the entire roster is a chip that lies about what it is doing.
 *
 * The two check-out focuses go the same way on a gathering that does not track
 * it. Their chips are not on screen there, so a value left over from the last
 * roster a counselor had open would be a filter with no way to turn it off.
 */
function resolveFocus(
  requested: RosterFocus,
  context: {
    isFiltered: boolean;
    recent: number;
    participated: number;
    eligible: number;
    tracksCheckOut: boolean;
    /** The gathering says which grades it is for. */
    hasGrades: boolean;
    /** A repeating gathering with none of its own nights behind it. */
    firstNight: boolean;
    /** Whether "who is still to come" means anything here. */
    offersToCome: boolean;
  },
): RosterFocus {
  let wanted = requested;

  if (context.isFiltered && wanted !== 'everyone') return 'all';

  if ((wanted === 'inRoom' || wanted === 'checkedOut') && !context.tracksCheckOut) return 'all';

  // Nothing past the list to widen to. Also what a filter left over from a
  // gathering that does have grades falls back to.
  if (wanted === 'everyone' && !context.hasGrades) return 'all';

  // A filter left over from a gathering that could answer it.
  if (wanted === 'toCome' && !context.offersToCome) wanted = 'recent';
  if (wanted === 'toCome') return 'toCome';

  if (wanted === 'recent') {
    if (context.recent > 0) return 'recent';
    /*
     * A new gathering's first night opens on the whole roster.
     *
     * The step below would offer "been before", and with no nights of this
     * gathering to read, that means "been to anything". On the first night of
     * a children's program it listed the youth group and the nursery, who
     * already come to something, and hid every child the program is for. The
     * filter is still there for somebody who picks it. A gathering that says
     * which grades it is for opens on those, which is what `all` means there.
     */
    if (context.firstNight) return 'all';
    wanted = 'participated';
  }

  if (wanted === 'participated') {
    if (context.participated > 0 && context.participated < context.eligible) return 'participated';
    return 'all';
  }

  return wanted;
}

/**
 * The row for a record whose student is not on the roster.
 *
 * The roster is the backend's people plus Tally's own documents, and either
 * can stop answering for somebody after the night was taken: a duplicate
 * merged away in Planning Center, a child taken off the list, a kiosk
 * visitor whose linked person now answers under another id. Their attendance
 * document is still there, and it is still a head count — the catch-up list,
 * the event page and Insights all read it — so the check-in screen has to
 * count it and show it too, or the same night reads "9 checked in" on one
 * screen and "8" on the next.
 *
 * Nothing here is known but the record, so nothing here claims more: no name
 * (the row prints "Former student"), no grade, no allergy, no profile, and
 * `inactive` because they are not on the roster. The id is the record's, which
 * is what lets undo, check-out and "Wrong person" act on the record itself.
 */
export function formerStudent(
  record: Pick<AttendanceRecord, 'studentId' | 'checkedInAt' | 'checkedInBy'>,
): Student {
  return {
    id: record.studentId,
    firstName: '',
    lastName: '',
    grade: null,
    notes: null,
    status: 'inactive',
    isVisitor: false,
    fromPlanningCenter: false,
    // `null`, not `false`: "nobody has looked", so no incomplete-profile
    // badge on a row that has no profile to complete.
    profileComplete: null,
    hasAllergies: false,
    birthday: null,
    gender: null,
    searchName: '',
    firstAttendedAt: null,
    lastAttendedAt: null,
    pcoPersonId: null,
    upstreamPushPending: false,
    createdAt: record.checkedInAt,
    updatedAt: record.checkedInAt,
    createdBy: record.checkedInBy,
    updatedBy: null,
  };
}

const noGender = (): GenderCounts => ({ male: 0, female: 0, unset: 0 });

function bump(counts: GenderCounts, student: Student): void {
  if (student.gender === 'male') counts.male += 1;
  else if (student.gender === 'female') counts.female += 1;
  else counts.unset += 1;
}

/** Adds one eligible person to their grade's line of the breakdown. */
function tally(
  byGrade: Map<Grade | null, GradeBreakdown>,
  student: Student,
  record: AttendanceRecord | null,
  isRecent: boolean,
): void {
  let row = byGrade.get(student.grade);
  if (!row) {
    row = { grade: student.grade, present: noGender(), inRoom: noGender(), usual: 0, firstTime: 0 };
    byGrade.set(student.grade, row);
  }
  if (isRecent) row.usual += 1;
  if (!record) return;
  bump(row.present, student);
  if (!record.checkedOutAt) bump(row.inRoom, student);
  if (record.isFirstEver) row.firstTime += 1;
}

/** Ascending by grade, with "no grade" after every grade. */
function gradeOrder(grade: GradeChoice): number {
  return grade ?? Number.MAX_SAFE_INTEGER;
}

function byGradeOrder(a: GradeBreakdown, b: GradeBreakdown): number {
  return gradeOrder(a.grade) - gradeOrder(b.grade);
}

export function buildRoster(input: BuildRosterInput): RosterView {
  const { event, students, attendance, rsvps, settings } = input;
  const filters = input.filters ?? {};
  const pinned = input.pinned ?? EMPTY_PINNED;
  const held = input.held ?? EMPTY_PINNED;
  const kept = input.kept ?? EMPTY_PINNED;

  const attendanceByStudent = new Map(attendance.map((record) => [record.studentId, record]));
  const rsvpByStudent = new Map(rsvps.map((record) => [record.studentId, record]));

  const past = pastEvidence(event, input.history, settings.predictiveOfLastN);
  const { historyWindow } = past;
  const threshold = effectiveThreshold(settings, historyWindow);

  const source = participationSource(event, past.chainWindow);
  const participationWindow = source === 'gathering' ? past.chainWindow : 0;
  const participationSince = participationCutoff(event);

  // Built once for the whole pass: the matcher does the query-side work up
  // front, and knows better than a `trim()` whether anything searchable was
  // actually typed (a query of pure punctuation narrows nothing).
  const matcher = createSearchMatcher(filters.query ?? '');
  const isFiltered = !matcher.isEmpty;
  const grades = filters.grades ?? [];

  // An RSVP list is already exactly who is going, so grades never narrow it.
  const range = event.requiresRsvp ? null : (event.gradeRange ?? null);

  const matched: RosterEntry[] = [];
  // Of those, the ones this gathering's own list leaves out. Kept beside the
  // rows rather than on them: it is a fact about the list, not the person.
  const outside = new Set<string>();
  // Counted before the search filter: the header must keep reading "12 of 34"
  // while a counselor types, not "1 of 34".
  let eligible = 0;
  let everyone = 0;
  // How many of each grade every list this could turn out to be would hold.
  // Which list it is depends on totals only known at the end of the pass.
  const gradesOn = {
    recent: new Map<GradeChoice, number>(),
    participated: new Map<GradeChoice, number>(),
    all: new Map<GradeChoice, number>(),
    everyone: new Map<GradeChoice, number>(),
  };
  const countGrade = (list: keyof typeof gradesOn, grade: GradeChoice): void => {
    gradesOn[list].set(grade, (gradesOn[list].get(grade) ?? 0) + 1);
  };
  let presentOverall = 0;
  let inRoomOverall = 0;
  let presentTotal = 0;
  let checkedOutTotal = 0;
  let recentTotal = 0;
  // Before the grade filter too, for the one question that must not turn on it:
  // whether this gathering has regulars at all.
  let anyRecent = 0;
  let regularsTotal = 0;
  let regularsAbsent = 0;
  let participatedTotal = 0;
  const byGrade = new Map<Grade | null, GradeBreakdown>();

  /**
   * One pass over one person — a student on the roster, or the placeholder
   * for a record the roster cannot account for. One function so the two are
   * counted, filtered and searched by exactly the same rules.
   */
  const consider = (student: Student, former: boolean): void => {
    const record = attendanceByStudent.get(student.id) ?? null;
    const rsvp = rsvpByStudent.get(student.id);

    const isPinned = pinned.has(student.id);

    if (!isEligible(student, event, rsvp, record !== null || isPinned)) return;

    // Asked before the grade filter, because the breakdown below needs it for
    // every grade — whether somebody is a regular is a fact about the past and
    // does not depend on which slice is on screen.
    const recentHits = past.recentHits.get(student.id) ?? 0;
    const isRecent = recentHits >= threshold;
    if (isRecent) anyRecent += 1;

    const beenHere = source === 'gathering' && past.beenHere.has(student.id);

    /*
     * Whether this gathering's own list has them on it.
     *
     * Always, without grades set. With them: the grades it is for, and anybody
     * those would wrongly hide. Somebody who has been here belongs here, so a
     * helper from another grade and the child who moved up in September stay on
     * the list, and so does anybody checked in tonight.
     *
     * Everybody else is off the list and nothing more. They are found by a
     * search, listed under `everyone`, and checked in like anyone.
     */
    const belongs =
      record !== null ||
      isPinned ||
      isForGrade(range, student.grade) ||
      beenHere;

    // The breakdown, on the same terms and before the same filter.
    if (belongs) tally(byGrade, student, record, isRecent);

    /*
     * Being here counts as having been here.
     *
     * Unlike `isRecent`, which is a claim about the past and must not move when
     * a row is tapped, this is a claim about whether the student belongs to the
     * gathering at all — and a visitor quick-added at the door plainly does, as
     * of tonight. Counting them keeps the filter's number and its list saying
     * the same thing while the queue moves.
     */
    const hasParticipated =
      source === 'none'
        ? false
        : record !== null ||
          (source === 'gathering'
            ? beenHere
            : student.lastAttendedAt !== null && student.lastAttendedAt >= participationSince);
    const isRegular = isRecent || record !== null || isPinned;

    // Both of these before the grade filter narrows anything: the picker has to
    // go on offering the way back to the other grades, and the header goes on
    // counting the gathering.
    if (record) presentOverall += 1;
    if (record && !record.checkedOutAt) inRoomOverall += 1;
    if (isRegular) countGrade('recent', student.grade);
    if (hasParticipated && belongs) countGrade('participated', student.grade);
    if (belongs) countGrade('all', student.grade);
    countGrade('everyone', student.grade);

    // Scope filters narrow *who is on this counselor's roster*; they apply
    // before search so the counts below describe the slice being taken, not
    // the whole ministry.
    // Somebody with no grade is in no grade — narrowing to 6th must not hand
    // a counselor the adult volunteers, or the nursery. They have a button of
    // their own.
    if (grades.length > 0 && !grades.includes(student.grade)) return;
    if (filters.incompleteOnly && student.profileComplete !== false) return;

    everyone += 1;
    if (belongs) eligible += 1;
    else outside.add(student.id);
    if (record) presentTotal += 1;
    if (record?.checkedOutAt) checkedOutTotal += 1;
    if (isRecent) recentTotal += 1;
    if (isRegular) {
      regularsTotal += 1;
      if (record === null) regularsAbsent += 1;
    }
    if (hasParticipated && belongs) participatedTotal += 1;

    if (!matcher.matches(student.searchName)) return;

    matched.push({
      student,
      former,
      isRecent,
      hasParticipated,
      attendance: record,
      rsvp: rsvp ?? null,
      warnings: computeWarnings(student),
      recentHits,
      recentWindow: historyWindow,
    });
  };

  for (const student of students) consider(student, false);

  /*
   * Then the records the roster cannot account for.
   *
   * Read off the map rather than the array, so two documents for one id —
   * which the id scheme rules out, and a fuzzed input does not — become one
   * row, as they do for a student on the roster.
   */
  const known = new Set(students.map((student) => student.id));
  for (const record of attendanceByStudent.values()) {
    if (!known.has(record.studentId)) consider(formerStudent(record), true);
  }

  const context = {
    isFiltered,
    // Narrowed to a grade with no regulars in it, the list is empty and says so.
    // Standing the prediction down instead answered "which 1st graders do we
    // expect?" with forty 1st graders who have never been.
    recent: anyRecent,
    participated: participatedTotal,
    eligible,
    tracksCheckOut: event.requiresCheckOut,
    hasGrades: range !== null,
    firstNight: event.mode === 'recurring' && source === 'ever',
    offersToCome: false,
  };
  const base = resolveFocus('recent', { ...context, isFiltered: false }) as RosterView['base'];
  /*
   * Only over a list of people somebody expects: the regulars, or the ones who
   * said yes to a trip. "To come" over the whole church would be four hundred
   * names nobody is waiting for. A gathering that hands children back asks it
   * under In room instead, see `expected`.
   */
  context.offersToCome =
    !event.requiresCheckOut && (base === 'recent' || (base === 'all' && event.requiresRsvp));
  const focus = resolveFocus(filters.focus ?? 'all', context);

  /*
   * The second list, and what it takes out of the first.
   *
   * Grade filters apply (they narrow who this counselor is looking after);
   * a search stands it down entirely, because a search is a lookup and its
   * answer has to be one list.
   */
  const showExpected = event.requiresCheckOut && focus === 'inRoom' && !isFiltered;
  const expected = showExpected
    ? matched.filter(
        (entry) =>
          held.has(entry.student.id) ||
          (entry.isRecent && entry.attendance === null && !kept.has(entry.student.id)),
      )
    : [];
  const heldHere = new Set(expected.map((entry) => entry.student.id));

  const onRegulars = (entry: RosterEntry): boolean =>
    entry.isRecent || entry.attendance !== null || pinned.has(entry.student.id);

  const entries = matched.filter((entry) => {
    if (heldHere.has(entry.student.id)) return false;
    if (kept.has(entry.student.id)) return true;
    // A search is a lookup and reaches the whole church; so does `everyone`.
    if (!isFiltered && focus !== 'everyone' && outside.has(entry.student.id)) return false;
    // `checkedIn` is a statement about right now and stays literal: a pinned
    // student who has just been undone is precisely somebody who is *not* here.
    // One undone from this very list is `kept` above, until it is drawn afresh.
    if (focus === 'checkedIn') return entry.attendance !== null;
    if (focus === 'inRoom') return entry.attendance !== null && entry.attendance.checkedOutAt === null;
    if (focus === 'checkedOut') return entry.attendance?.checkedOutAt != null;
    if (focus === 'recent') return onRegulars(entry);
    if (focus === 'toCome') {
      if (entry.attendance !== null) return false;
      return base !== 'recent' || onRegulars(entry);
    }
    if (focus === 'participated')
      return entry.hasParticipated || pinned.has(entry.student.id);
    return true;
  });

  /*
   * One ordering for the one list, and it depends on nothing that a tap can
   * change. A student's position is a function of their name alone, so checking
   * somebody in paints their row green exactly where the thumb already is
   * instead of teleporting it past the four names underneath.
   *
   * While a query is running, why a row matched comes first and the name breaks
   * ties inside each band. That is not the same rule bent: the order still
   * changes only between keystrokes, never as a consequence of checking
   * somebody in. Without it, typing "ma" for the Maya at the front of the queue
   * put five people whose surnames merely contain "ma" above her.
   */
  const order = (a: RosterEntry, b: RosterEntry): number =>
      (isFiltered ? matcher.rank(a.student) - matcher.rank(b.student) : 0) ||
      // A row with no name to file under goes after every row that has one:
      // the list is read by name, and a "Former student" between Maya and
      // Noah is a row in a place nobody would look for it.
      Number(a.former) - Number(b.former) ||
      sortByName(a.student, b.student) ||
      // Two such rows tie on their empty names; they go in order of arrival,
      // and then by id so the order is total. Only for them — a named pair
      // that ties keeps the roster's own order, which a check-in must not
      // disturb.
      (a.former ? arrivalOrder(a, b) : 0);
  entries.sort(order);
  expected.sort(order);

  // The list on screen, unless it is a search, which is not a list of anybody's.
  const counted =
    !isFiltered && (focus === 'participated' || focus === 'all' || focus === 'everyone')
      ? focus
      : base;
  const gradesOnList = [...gradesOn[counted]].map(([grade, count]) => ({ grade, count }));
  // Always including what is picked: a button that is on must stay on the
  // panel to be switched off, even if the list moved out from under it.
  for (const grade of grades) {
    if (!gradesOn[counted].has(grade)) gradesOnList.push({ grade, count: 0 });
  }
  gradesOnList.sort((a, b) => gradeOrder(a.grade) - gradeOrder(b.grade));

  return {
    entries,
    expected,
    focus,
    base,
    isFiltered,
    gradesOnList,
    breakdown: [...byGrade.values()].sort(byGradeOrder),
    participationSource: source,
    counts: {
      present: presentTotal,
      inRoom: presentTotal - checkedOutTotal,
      checkedOut: checkedOutTotal,
      presentOverall,
      inRoomOverall,
      eligible,
      everyone,
      absent: Math.max(0, eligible - presentTotal),
      historyWindow,
      recent: recentTotal,
      regulars: regularsTotal,
      toCome: context.offersToCome
        ? base === 'recent'
          ? regularsAbsent
          : Math.max(0, eligible - presentTotal)
        : null,
      expectedAbsent: expected.filter((entry) => entry.attendance === null).length,
      participated: participatedTotal,
      participationWindow,
    },
  };
}
