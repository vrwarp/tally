/**
 * Dashboard insights (Journey 5).
 *
 * Pure derivations over data the caller has already loaded. The dashboard's job
 * is to hand the core team a call list, not a table — so every function here
 * answers a pastoral question rather than reporting a number.
 *
 * Everything below is split by gathering, for the reason the predictive roster
 * is: Friday and Sunday are different crowds. Pooling them meant a student who
 * comes to Sunday School every week and has never once been to a Friday read as
 * "missed three in a row" — a phone call to a family that has missed nothing.
 * "One gathering" is `chainKey`, the same identity check-in predicts from, so
 * the two screens can never disagree about which nights are the same night.
 *
 * One-off events are outside that split entirely, and deliberately so: a
 * retreat is not an instance of anything, and nobody can be absent from a bus
 * trip they were never on. They get their own derivations at the bottom of this
 * file, which ask the question a one-off can actually answer — who did we meet
 * there, and have we seen them since?
 */
import { countRecentHits, effectiveThreshold } from '@/features/roster/predictiveRoster';
import { chainKey } from '@/lib/materialize';
import { toDateOnlyValue } from '@/lib/recurrenceCore';
import { wasHeld } from '@/lib/sessionHistory';
import { sortByName } from '@/lib/utils';
import { linkageOfStudent, studentIdFor } from '@/types';
import type {
  AppSettings,
  EventAttendanceSnapshot,
  EventSeries,
  MiaStudent,
  NewVisitor,
  Student,
  TallyEvent,
  Transition,
} from '@/types';

/**
 * How much of the calendar one load of the insights screen reads.
 *
 * `perGathering` is the number that matters: a call list that asks "missed
 * three in a row, after being a regular" cannot be answered from a handful of
 * nights. `max` only stops a very full calendar from costing an unbounded
 * number of register reads.
 */
export interface InsightsWindow {
  perGathering: number;
  oneOffs: number;
  max: number;
}

/**
 * What Insights and the threshold preview on Settings both read, so the two
 * cannot disagree about how many people have stopped coming.
 *
 * Eight nights is about two months of a weekly gathering: long enough to see a
 * drift, short enough that somebody who left in the autumn does not haunt it.
 * Taken per gathering, because Fridays and Sundays pooled gave each of them a
 * handful of nights that could barely hold a three-miss streak. Four one-offs,
 * because a ministry runs a handful a year. Sixty in all covers seven weekly
 * gatherings and the one-offs at full depth.
 */
export const INSIGHTS_WINDOW: InsightsWindow = { perGathering: 8, oneOffs: 4, max: 60 };

/**
 * The finished nights the insights screen reasons over, newest first.
 *
 * Only finished events. A night still in progress would count as a miss for
 * every student who has not walked in yet.
 *
 * The ceiling is shared evenly. It used to be a plain cut-off on the newest
 * nights across the whole calendar, which was invisible with two gatherings and
 * wrong with five: twenty-four reads came to four or five nights each, so
 * somebody who stopped coming five weeks ago had no visit left in the window
 * and dropped off their own gathering's list. Now a gathering gives up its
 * oldest nights only once every gathering has been read to the same depth.
 */
export function selectInsightsWindow(
  events: readonly TallyEvent[],
  now: Date,
  window: InsightsWindow = INSIGHTS_WINDOW,
): TallyEvent[] {
  const finished = events
    .filter((event) => event.status !== 'cancelled' && event.checkInClosesAt < now)
    .sort((a, b) => b.startAt.getTime() - a.startAt.getTime());

  const takenPerGathering = new Map<string, number>();
  let oneOffs = 0;
  // `depth` is how many newer nights of the same gathering were taken first.
  const picked: Array<{ event: TallyEvent; depth: number }> = [];

  for (const event of finished) {
    if (event.mode === 'oneoff') {
      if (oneOffs >= window.oneOffs) continue;
      picked.push({ event, depth: oneOffs });
      oneOffs += 1;
      continue;
    }
    const key = chainKey(event);
    const taken = takenPerGathering.get(key) ?? 0;
    if (taken >= window.perGathering) continue;
    picked.push({ event, depth: taken });
    takenPerGathering.set(key, taken + 1);
  }

  if (picked.length <= window.max) return picked.map(({ event }) => event);

  // Stable, so two nights at the same depth keep their newest-first order.
  return picked
    .sort((a, b) => a.depth - b.depth)
    .slice(0, window.max)
    .map(({ event }) => event)
    .sort((a, b) => b.startAt.getTime() - a.startAt.getTime());
}

/** Newest-first ordering, which every function below assumes. */
export function orderSnapshotsNewestFirst(
  snapshots: readonly EventAttendanceSnapshot[],
): EventAttendanceSnapshot[] {
  return [...snapshots].sort((a, b) => b.event.startAt.getTime() - a.event.startAt.getTime());
}

/**
 * The gatherings attendance patterns are allowed to be read from: recurring
 * instances that actually happened, newest first.
 *
 * "Actually happened" means somebody was checked in — a night with an empty
 * attendance list was cancelled, whether or not anyone marked it (see
 * `wasHeld`). Counting one as a gathering everybody missed would put the entire
 * ministry on the MIA list the week after a snowstorm.
 */
export function recurringSnapshots(
  snapshots: readonly EventAttendanceSnapshot[],
): EventAttendanceSnapshot[] {
  return orderSnapshotsNewestFirst(
    snapshots.filter((snapshot) => snapshot.event.mode === 'recurring' && wasHeld(snapshot)),
  );
}

/** Held one-off events, newest first. The other half of the calendar. */
export function oneOffSnapshots(
  snapshots: readonly EventAttendanceSnapshot[],
): EventAttendanceSnapshot[] {
  return orderSnapshotsNewestFirst(
    snapshots.filter((snapshot) => snapshot.event.mode === 'oneoff' && wasHeld(snapshot)),
  );
}

/** One recurring gathering — a chain of repeats — and the nights it has held. */
export interface Gathering {
  /** `chainKey`: the series id, else the recurrence root, else the event id. */
  key: string;
  title: string;
  /** Held instances of this gathering only, newest first. */
  snapshots: EventAttendanceSnapshot[];
  /** When it last actually met, which is what the tab order is worth sorting by. */
  lastHeldAt: Date;
}

/** The name a gathering goes by: its series' if it has one, its own otherwise. */
function gatheringTitle(
  event: { seriesId?: string | null; title: string },
  seriesTitles: ReadonlyMap<string, string>,
): string {
  const fromSeries = event.seriesId ? seriesTitles.get(event.seriesId) : undefined;
  return fromSeries ?? event.title;
}

/**
 * Which gatherings the calendar holds, newest first — names and keys only.
 *
 * The same grouping `groupByGathering` does, over the events rather than over
 * their registers, and it exists because of *when* each of those is knowable.
 * Which gatherings ran is a fact about the calendar, which streams from
 * Firestore in milliseconds; how many people came to each is a register read
 * per night. The insights screen names its tabs from the first and everything
 * under them from the second, so deriving the tabs from the history meant a row
 * of them appearing seconds late and shoving the whole screen down 60px —
 * under a leader who had started reading it.
 *
 * One-offs are left out here exactly as they are there: a retreat is not an
 * instance of anything, so it is nobody's tab.
 */
export function gatheringsOnCalendar(
  events: readonly TallyEvent[],
  series: readonly EventSeries[] = [],
): Array<{ key: string; title: string }> {
  const seriesTitles = new Map(series.map((entry) => [entry.id, entry.title]));
  const held = new Map<string, { key: string; title: string; lastHeldAt: Date }>();

  for (const event of events) {
    if (event.mode !== 'recurring') continue;
    const key = chainKey(event);
    const existing = held.get(key);
    if (existing) {
      // The title follows the newest instance, as it does in `groupByGathering`.
      if (event.startAt > existing.lastHeldAt) {
        existing.lastHeldAt = event.startAt;
        existing.title = gatheringTitle(event, seriesTitles);
      }
      continue;
    }
    held.set(key, {
      key,
      title: gatheringTitle(event, seriesTitles),
      lastHeldAt: event.startAt,
    });
  }

  return [...held.values()]
    .sort((a, b) => b.lastHeldAt.getTime() - a.lastHeldAt.getTime())
    .map(({ key, title }) => ({ key, title }));
}

/**
 * Splits the loaded history into the gatherings it belongs to.
 *
 * Grouped by `chainKey` rather than by `seriesId` for the reason the predictive
 * roster is: a weekly gathering created in the app has a recurrence root and no
 * series document, and keying on `seriesId` alone would file every one of its
 * nights under "no series" together with every other such gathering — Tuesday
 * small group and Wednesday prayer pooled into one meaningless streak.
 *
 * The title comes from the series document when there is one, so renaming a
 * series renames it here too, and from the most recent instance otherwise.
 */
export function groupByGathering(
  snapshots: readonly EventAttendanceSnapshot[],
  series: readonly EventSeries[] = [],
): Gathering[] {
  const seriesTitles = new Map(series.map((entry) => [entry.id, entry.title]));
  const gatherings = new Map<string, Gathering>();

  // Newest first, so each group's first snapshot is its most recent night.
  for (const snapshot of recurringSnapshots(snapshots)) {
    const key = chainKey(snapshot.event);
    const existing = gatherings.get(key);
    if (existing) {
      existing.snapshots.push(snapshot);
      continue;
    }
    gatherings.set(key, {
      key,
      title: gatheringTitle(snapshot.event, seriesTitles),
      snapshots: [snapshot],
      lastHeldAt: snapshot.event.startAt,
    });
  }

  return [...gatherings.values()].sort((a, b) => b.lastHeldAt.getTime() - a.lastHeldAt.getTime());
}

/* -------------------------------------------------------------------------- */
/* Gatherings that are not meeting                                             */
/* -------------------------------------------------------------------------- */

/** How long a weekly gathering can go quiet before it counts as not meeting. */
export const RESTING_AFTER_DAYS = 42;

/**
 * The longest break a gathering comes back from: a summer, end to end. Past it
 * a date still on the calendar is a repeat nobody ended, not a return.
 */
export const LONGEST_BREAK_DAYS = 112;

/** A gathering that used to meet and is not meeting now. */
export interface RestingGathering {
  key: string;
  lastHeldAt: Date;
  /** When it comes back, or null when it has ended. */
  nextAt: Date | null;
}

/**
 * The gatherings that have stopped, for the summer or for good.
 *
 * The window is a number of nights and says nothing about how old they are, so
 * a program that ended in August kept its last eight on this screen and went
 * on asking for the calls those nights implied until the year ran out. Nobody
 * can miss a gathering that is not being held.
 *
 * Six weeks covers Christmas, a snowed-out fortnight and a holiday weekend. A
 * gathering that meets less often than weekly is given twice its own usual gap
 * instead, or a quarterly breakfast would be resting for most of the year.
 *
 * `held` is the nights that ran, or the calendar's until the registers are in.
 */
export function restingGatherings(
  held: readonly TallyEvent[],
  calendar: readonly TallyEvent[],
  now: Date,
): Map<string, RestingGathering> {
  const nights = new Map<string, number[]>();
  for (const event of held) {
    if (event.mode !== 'recurring') continue;
    const key = chainKey(event);
    nights.set(key, [...(nights.get(key) ?? []), event.startAt.getTime()]);
  }

  const resting = new Map<string, RestingGathering>();
  for (const [key, times] of nights) {
    times.sort((a, b) => b - a);
    const gaps = times.slice(1).map((time, index) => times[index]! - time);
    gaps.sort((a, b) => a - b);
    const usualGap = gaps[Math.floor(gaps.length / 2)] ?? 0;
    const lastHeldAt = times[0]!;
    if (now.getTime() - lastHeldAt <= Math.max(RESTING_AFTER_DAYS * 86_400_000, usualGap * 2)) {
      continue;
    }
    const onABreak = now.getTime() - lastHeldAt <= LONGEST_BREAK_DAYS * 86_400_000;
    const next = (onABreak ? calendar : [])
      .filter(
        (event) =>
          event.mode === 'recurring' &&
          event.status !== 'cancelled' &&
          event.startAt > now &&
          chainKey(event) === key,
      )
      .reduce<Date | null>(
        (soonest, event) => (soonest && soonest <= event.startAt ? soonest : event.startAt),
        null,
      );
    resting.set(key, { key, lastHeldAt: new Date(lastHeldAt), nextAt: next });
  }
  return resting;
}

/* -------------------------------------------------------------------------- */
/* Transitions — the aging-out record                                          */
/* -------------------------------------------------------------------------- */

/**
 * The releases that speak about one student, merged history included.
 *
 * A release recorded against a student id that was later merged away still
 * governs the winner — the record follows `mergedFromStudentIds` at read time,
 * exactly as attendance history does on the student's page. Presence tests in
 * this file stay on `student.id` alone, as they are everywhere else here; the
 * asymmetry is the file's own long-standing one, not this feature's.
 */
export function transitionsFor(
  student: Student,
  transitions: readonly Transition[],
): Transition[] {
  if (transitions.length === 0) return [];
  const ids = new Set([student.id, ...(student.mergedFromStudentIds ?? [])]);
  return transitions.filter((transition) => ids.has(transition.studentId));
}

/**
 * Whether the student's own attendance has stood this release down.
 *
 * A release is inert — treated as absent by every reader — while the chain
 * holds attendance for the student at or after `releasedAt`. Derived, never
 * written: the one tap that unmakes the act is the student walking in, and no
 * device anywhere has to execute a "void". `chainSnapshots` is whatever of the
 * chain the caller has loaded; a release older than the loaded window can only
 * matter to rows the same window can still produce, so the answer is right
 * wherever the question can arise.
 */
export function isInertRelease(
  release: Transition,
  chainSnapshots: readonly EventAttendanceSnapshot[] | undefined,
  studentId: string,
): boolean {
  if (!chainSnapshots) return false;
  return chainSnapshots.some(
    (snapshot) =>
      snapshot.event.startAt.getTime() >= release.releasedAt.getTime() &&
      snapshot.presentStudentIds.has(studentId),
  );
}

/**
 * The standing (non-inert) release of `student` from this gathering, if any.
 *
 * At most one document exists per (chain, student) pair by construction; a
 * merge can contribute a second under an old id, and the most recent act
 * governs — the same precedence the pooled list uses across chains.
 */
export function standingReleaseIn(
  gathering: Gathering,
  student: Student,
  transitions: readonly Transition[],
): Transition | null {
  const candidates = transitionsFor(student, transitions)
    .filter((transition) => transition.chainKey === gathering.key)
    .filter((transition) => !isInertRelease(transition, gathering.snapshots, student.id))
    .sort((a, b) => b.releasedAt.getTime() - a.releasedAt.getTime());
  return candidates[0] ?? null;
}

/** Everybody checked in to any of these nights. */
function seenIds(snapshots: readonly EventAttendanceSnapshot[]): Set<string> {
  const seen = new Set<string>();
  for (const snapshot of snapshots) {
    for (const id of snapshot.presentStudentIds) seen.add(id);
  }
  return seen;
}

export interface GatheringStanding {
  /** Nights of this gathering missed in a row, newest first. */
  consecutiveMisses: number;
  /** The most recent night of it they were at, within the loaded window. */
  lastAttended: EventAttendanceSnapshot | null;
  /** Nights of it held since they joined the roster — the streak's denominator. */
  eligible: number;
  /** Nights of it they were actually at, within the same window. */
  attended: number;
  /**
   * Whether this gathering could expect them: they cleared the Recent bar as of
   * their last visit to it. False for somebody who has only ever dropped in.
   */
  wasRegular: boolean;
}

/**
 * Where one student stands with one gathering.
 *
 * The single implementation of the streak rule, so the MIA list and the student
 * page cannot drift apart: a page that said "2 missed" beside a dashboard that
 * had already phoned the family about 3 is worse than either number alone.
 *
 * `wasRegular` is the answer to "was anybody expecting them?", and it is
 * deliberately the *same* question the check-in screen asks about tonight —
 * `predictiveMinAttended` of the last `predictiveOfLastN` nights of this chain,
 * the rule behind the Recent filter — only asked as of their last visit rather
 * than as of now. The roster is every student in the ministry, not a promise
 * that each of them attends everything, so a streak against somebody who drops
 * in twice a term is arithmetic about an expectation nobody ever had. Read this
 * way the MIA list has one meaning: the people who *fell off* this gathering's
 * Recent list.
 *
 * The threshold is clamped to the history actually behind that visit, exactly
 * as `effectiveThreshold` clamps it for a young series. The cost is that a
 * student whose only visit is the oldest night in the window counts as a
 * regular — there is nothing behind it to judge them by. That is the forgiving
 * direction, and it is the one that keeps a genuine drifter on the list when
 * the window is only just long enough to reach their last night.
 */
export function standingIn(
  gathering: Gathering,
  student: Student,
  settings: AppSettings,
): GatheringStanding {
  // Only nights the student could plausibly have attended.
  const eligible = gathering.snapshots.filter(
    (snapshot) => snapshot.event.startAt.getTime() >= student.createdAt.getTime(),
  );

  let consecutiveMisses = 0;
  let lastAttended: EventAttendanceSnapshot | null = null;

  /*
   * An extra date is asymmetric, on purpose. Turning up to one is being seen —
   * it ends a streak like any night does. Not turning up is nothing: nobody was
   * expected at the Christmas party, so twenty-six regulars who stayed home
   * must not each gain a miss toward a phone call.
   */
  for (const snapshot of eligible) {
    if (snapshot.presentStudentIds.has(student.id)) {
      lastAttended = snapshot;
      break;
    }
    if (snapshot.event.extra) continue;
    consecutiveMisses += 1;
  }

  // The rule nights alone: what the calendar expected, and what the Recent
  // window below is read over.
  const ruleNights = gathering.snapshots.filter((snapshot) => !snapshot.event.extra);
  const eligibleRuleNights = eligible.filter((snapshot) => !snapshot.event.extra);

  const attended = eligibleRuleNights.filter((snapshot) =>
    snapshot.presentStudentIds.has(student.id),
  ).length;

  /*
   * The Recent window as it stood on the night they last came: that night and
   * the ones before it, newest first.
   *
   * Measured over the gathering's whole history rather than over `eligible`,
   * because "was there enough history to judge this visit?" is a question about
   * the calendar, not about when the student was added. Counting from their
   * join date instead made every quick-added visitor a regular by definition:
   * their first night is the oldest one they are eligible for, nothing sits
   * behind it, and the clamp then waved them through. A visitor who came once
   * and never came back is a real follow-up, but they are not somebody a
   * gathering was expecting — and this list is only about expectations broken.
   */
  //
  // Read over rule nights only, the way the check-in screen's own Recent
  // filter is. When the last visit was an extra date the window starts at the
  // newest rule night on or before it — looking the party itself up in a list
  // that leaves it out would find nothing and quietly drop a drifting regular
  // off the call list.
  const visitAt = lastAttended?.event.startAt.getTime() ?? null;
  const inHistory =
    visitAt === null
      ? -1
      : ruleNights.findIndex((snapshot) => snapshot.event.startAt.getTime() <= visitAt);
  const asOfLastVisit =
    inHistory < 0 ? [] : ruleNights.slice(inHistory, inHistory + settings.predictiveOfLastN);
  const wasRegular =
    lastAttended !== null &&
    countRecentHits(student.id, asOfLastVisit) >=
      effectiveThreshold(settings, asOfLastVisit.length);

  return {
    consecutiveMisses,
    lastAttended,
    eligible: eligibleRuleNights.length,
    attended,
    wasRegular,
  };
}

/**
 * Students who have missed `miaConsecutiveMisses` or more recurring gatherings
 * in a row.
 *
 * Three deliberate exclusions:
 *  - Events that happened before a student was added are not counted as misses.
 *    A visitor entered last Friday is not "missing" from the three Fridays
 *    before they existed.
 *  - Inactive students are skipped; they have already been followed up on and
 *    marked as moved away or graduated.
 *  - Gatherings that never happened are not misses either. A cancelled night is
 *    nobody's absence, so it neither counts toward a streak nor breaks one —
 *    `recurringSnapshots` has already dropped it.
 *
 * The streak is counted *within one gathering*, never across the calendar. A
 * Sunday regular who has never been to a Friday has missed no Sundays, and the
 * pooled count that used to sit here put them on the call list every week.
 * `alsoMissingCount` is what survives of the pooled view: it says the drift is
 * not confined to this one gathering, which is a different conversation.
 *
 * Which forces a fourth exclusion, and it is the one that makes the split
 * usable: a gathering may only speak about the students it could *expect*.
 * Every Friday regular has "missed" every Sunday School since the beginning of
 * time, and listing them would put most of the ministry on the Sunday call list
 * — including students seen two days ago. The roster is every student in the
 * ministry, not a promise that each of them attends everything, so a row needs
 * an expectation to have been broken: `wasRegular`, which is the check-in
 * screen's own Recent rule asked as of the student's last visit.
 *
 * Students seen at *nothing* keep their place on the list — they are exactly
 * the person most worth a phone call — but they belong to no gathering, so
 * `computeUnseen` carries them instead, with no gathering named.
 */
export function computeMiaFor(
  gathering: Gathering,
  students: readonly Student[],
  settings: AppSettings,
  transitions: readonly Transition[] = [],
): MiaStudent[] {
  if (gathering.snapshots.length === 0) return [];
  // Most of a ministry has never been to any one of its gatherings, and nobody
  // without a visit can be on this list, so their standing is not worked out.
  const seenHere = seenIds(gathering.snapshots);

  const results: MiaStudent[] = [];

  for (const student of students) {
    if (student.status !== 'active' || !seenHere.has(student.id)) continue;

    const { consecutiveMisses, lastAttended, eligible, wasRegular } = standingIn(
      gathering,
      student,
      settings,
    );
    if (eligible < settings.miaConsecutiveMisses) continue;
    if (consecutiveMisses < settings.miaConsecutiveMisses) continue;
    // Nobody was expecting them, so nobody can have missed them. See the fourth
    // exclusion above: without this, every Friday regular is missing from
    // Sunday School, and everyone who dropped in on one Sunday is missing from
    // the seven Sundays they never intended to be at.
    if (!wasRegular || !lastAttended) continue;

    /*
     * A standing release resolves the row, unconditionally — whatever the
     * dates of the misses. The release is the answer to the question the row
     * asks, and the act is usually performed *late*, from the row itself, so
     * scoping this to misses after `releasedAt` would make the primary
     * gesture fail in the primary case. The student's own attendance at or
     * after the release stands it down (`isInertRelease`), which is what
     * restores them to this computation when they come back.
     *
     * Asked last of the four, because it is the only one that scans the
     * release record: the other three are arithmetic over nights already in
     * hand and discard all but a handful of the roster, and a conjunction of
     * pure predicates has the same answer in any order.
     */
    if (standingReleaseIn(gathering, student, transitions)) continue;

    results.push({
      student,
      consecutiveMisses,
      lastAttendedAt: lastAttended.event.startAt,
      lastAttendedEventTitle: lastAttended.event.title,
      gatheringKey: gathering.key,
      gatheringTitle: gathering.title,
      alsoMissingCount: 0,
    });
  }

  // Longest-absent first: that is the order the core team should work the list.
  return results.sort(
    (a, b) => b.consecutiveMisses - a.consecutiveMisses || sortByName(a.student, b.student),
  );
}

/**
 * Students who have been here before and whom the window has seen nowhere.
 *
 * The other half of the MIA list, and the half no gathering can claim: somebody
 * who used to come and has now turned up to nothing has not drifted from Friday
 * or from Sunday, they have drifted from all of it. Their row names no
 * gathering, because naming one would be a guess about which crowd they used to
 * belong to — the window holds no sighting to read it from.
 *
 * The count is pooled here, deliberately — across a student who attends nothing
 * it is the honest number, and it is the only place in this file where nights
 * of different gatherings are added together.
 *
 * Students seen only at a one-off are left out: `computeOneOffOnly` tells their
 * story better, and two lists asking for the same phone call is how a call list
 * stops being worked.
 *
 * ## How a release steers this list
 *
 * The transition record's one load-bearing bit is spent here (docs/aging-out.md).
 * A student's own recent sightings are what shield them from this list — and a
 * **moved-on** release re-anchors that shield at the act: sightings anywhere
 * *before* the release stop shielding, sightings at or after it shield as
 * normal. Both shields, the recurring one and the one-off one — a July retreat
 * must not hide a child released in September, and retreat-goers are exactly
 * the students whose disappearance most warrants a call. So the child who
 * "moved up" and landed somewhere has post-release sightings and never appears;
 * the child who landed nowhere surfaces once some gathering has held the usual
 * threshold of instances *since the release* — anchored at the act, not the
 * calendar, so a January release detects a lost family exactly as well as a
 * September one. Their row carries the provenance.
 *
 * A **departed** release is the opposite: the record is the resolution, and the
 * row is suppressed while the release stands. Without this, every family that
 * left would surface here as soon as their old sightings aged out of the
 * window, already resolved and back on the call list.
 *
 * The student's own attendance outranks all of it: a release with attendance at
 * or after it is inert (`isInertRelease`), and the most recent standing release
 * governs when several exist across chains.
 *
 * ## The people a program left behind
 *
 * A gathering that is not meeting (`resting`) lists nobody, so its regulars are
 * asked about here, and only the ones who landed nowhere: other gatherings have
 * met the usual number of times since and none has seen them. One on a break
 * still speaks for the people who were coming when it paused, because in July
 * they are on holiday rather than gone.
 */
export function computeUnseen(
  students: readonly Student[],
  snapshots: readonly EventAttendanceSnapshot[],
  settings: AppSettings,
  transitions: readonly Transition[] = [],
  resting: ReadonlyMap<string, RestingGathering> = new Map(),
): MiaStudent[] {
  const history = recurringSnapshots(snapshots);
  if (history.length === 0) return [];
  const oneOffs = oneOffSnapshots(snapshots);
  const gatherings = groupByGathering(snapshots);
  const byChain = new Map(gatherings.map((gathering) => [gathering.key, gathering.snapshots]));
  const meeting = gatherings.filter((gathering) => !resting.has(gathering.key));
  const stopped = gatherings.filter((gathering) => resting.has(gathering.key));
  /*
   * What the release record says about each id it names, built once for the
   * whole call rather than rediscovered per student.
   *
   * The block below is the expensive one — an `isInertRelease` scan of a
   * chain's nights for each release, and a sort — and on a 500-name directory
   * it ran for all 500 to find the handful who have ever been released. Then it
   * ran for those alone, reading every release on record for each of them,
   * which after a few Septembers is a season's leavers squared.
   */
  const releasesById = new Map<string, Transition[]>();
  for (const transition of transitions) {
    const existing = releasesById.get(transition.studentId);
    if (existing) existing.push(transition);
    else releasesById.set(transition.studentId, [transition]);
  }
  // Both asked of every student below, and the ones this list is about are the
  // ones a search night by night reads to the end for.
  const seenAtRecurring = seenIds(history);
  const seenAtOneOff = seenIds(oneOffs);

  const results: MiaStudent[] = [];

  for (const student of students) {
    if (student.status !== 'active') continue;

    // The same ids `transitionsFor` asks about, merged-id asymmetry included. It
    // still answers for a merge that left releases under two of them, because
    // what it keeps is the record's own order between two of the same instant.
    const releasedAs = [student.id, ...(student.mergedFromStudentIds ?? [])].filter((id) =>
      releasesById.has(id),
    );
    /*
     * Null in exactly the cases the filter would have produced an empty array
     * from — a student no transition names has nothing to be governed by — so
     * skipping the work is not a shortcut through a different answer.
     */
    const governing =
      releasedAs.length > 0
        ? ((releasedAs.length === 1
            ? releasesById.get(releasedAs[0]!)!
            : transitionsFor(student, transitions)
          )
            .filter(
              (release) => !isInertRelease(release, byChain.get(release.chainKey), student.id),
            )
            .sort((a, b) => b.releasedAt.getTime() - a.releasedAt.getTime())[0] ?? null)
        : null;

    // Resolved. Somebody said this family is no longer with us, and a resolved
    // family must not reappear on a call list next September because their old
    // sightings aged out. Their own attendance would stand the release down.
    if (governing?.reason === 'departed') continue;

    if (governing) {
      const anchor = governing.releasedAt.getTime();

      const seenSinceRelease = [...history, ...oneOffs].some(
        (snapshot) =>
          snapshot.event.startAt.getTime() >= anchor &&
          snapshot.presentStudentIds.has(student.id),
      );
      if (seenSinceRelease) continue;

      // A student whose only window sighting is a (pre-release) one-off keeps
      // the rule the ordinary path has: `computeOneOffOnly` tells their story,
      // and two lists asking for the same phone call is how a call list stops
      // being worked.
      if (!seenAtRecurring.has(student.id) && seenAtOneOff.has(student.id)) continue;

      const lastAttendedAt = student.lastAttendedAt;
      if (!lastAttendedAt || !Number.isFinite(lastAttendedAt.getTime())) continue;

      /*
       * The gate, anchored at the release rather than at `createdAt` — for a
       * multi-year student the `createdAt` anchor passes instantly, which
       * would surface them the day they were released. Somebody has to have
       * had the usual number of chances to be seen *since the act* before the
       * list says they landed nowhere.
       */
      const heldSince = (nights: readonly EventAttendanceSnapshot[]) =>
        nights.filter((snapshot) => snapshot.event.startAt.getTime() >= anchor).length;
      if (!gatherings.some((g) => heldSince(g.snapshots) >= settings.miaConsecutiveMisses)) {
        continue;
      }

      /*
       * The count is anchored too, or a fresh release would sort to the top of
       * the whole call list on a lifetime night-count and displace the
       * genuinely longest-absent — and the list's order is the order a leader
       * works the phone.
       */
      results.push({
        student,
        consecutiveMisses: heldSince(history),
        lastAttendedAt,
        lastAttendedEventTitle: null,
        gatheringKey: null,
        gatheringTitle: null,
        alsoMissingCount: 0,
        release: {
          chainKey: governing.chainKey,
          fromTitle: gatherings.find((g) => g.key === governing.chainKey)?.title ?? null,
          at: governing.releasedAt,
        },
      });
      continue;
    }

    if (seenAtRecurring.has(student.id)) {
      const left = leftBehind(student, meeting, stopped, oneOffs, settings, resting);
      if (left) results.push(left);
      continue;
    }
    if (seenAtOneOff.has(student.id)) continue;

    /*
     * They have to have been here at some point. `lastAttendedAt` is written on
     * every check-in and never cleared, so it reaches back past the window.
     *
     * Tally's roster is the ministry's Planning Center directory, which holds
     * plenty of young people who have never come to youth group and are not
     * going to start because a list said so. Without this the screen fills with
     * them the moment any gathering has met three times — the same "nobody was
     * expecting them" mistake `wasRegular` fixes for the named rows. A student
     * with no check-in anywhere is not missing; nobody has met them.
     *
     * A corrupt timestamp fails every comparison silently, so it is checked
     * rather than trusted — see `computeNewVisitors` for the same guard.
     */
    const lastAttendedAt = student.lastAttendedAt;
    if (!lastAttendedAt || !Number.isFinite(lastAttendedAt.getTime())) continue;

    /*
     * The threshold is measured against one gathering, exactly as it is
     * everywhere else on this screen.
     *
     * Pooled — which is what this used to do — the trigger depends on how many
     * gatherings a ministry runs rather than on how long anybody has been away:
     * three weekly gatherings that have each met once clears "three in a row"
     * inside a single week, and scheduling a fourth would make it fire sooner
     * still. Somebody has to have gone missing from *something* for three of
     * its nights before this list says so.
     *
     * Counted here rather than read off `standingIn`, which works out a streak
     * and a Recent window as well, and nobody on this list has either.
     */
    const joinedAt = student.createdAt.getTime();
    const eligibleFor = (gathering: Gathering) =>
      gathering.snapshots.filter(
        ({ event }) => !event.extra && event.startAt.getTime() >= joinedAt,
      ).length;
    if (!gatherings.some((g) => eligibleFor(g) >= settings.miaConsecutiveMisses)) continue;

    // Every night they could have been at, anywhere — which is the number the
    // row shows, because "not seen at any of the last N" is what it says.
    const eligible = history.filter(
      (snapshot) => snapshot.event.startAt.getTime() >= joinedAt,
    );

    results.push({
      student,
      consecutiveMisses: eligible.length,
      // The student record is all there is: the window holds no sighting.
      lastAttendedAt,
      lastAttendedEventTitle: null,
      gatheringKey: null,
      gatheringTitle: null,
      alsoMissingCount: 0,
    });
  }

  // Whoever stopped last comes first. Every count here is a count of the whole
  // window, so ordering by it sorted three hundred people by name.
  return results.sort(
    (a, b) => unseenSince(b) - unseenSince(a) || sortByName(a.student, b.student),
  );
}

/** Somebody whose only sightings are at gatherings that have stopped meeting. */
function leftBehind(
  student: Student,
  meeting: readonly Gathering[],
  stopped: readonly Gathering[],
  oneOffs: readonly EventAttendanceSnapshot[],
  settings: AppSettings,
  resting: ReadonlyMap<string, RestingGathering>,
): MiaStudent | null {
  const wasAt = (snapshot: EventAttendanceSnapshot) => snapshot.presentStudentIds.has(student.id);
  if (meeting.some((gathering) => gathering.snapshots.some(wasAt))) return null;

  const standings = stopped
    .filter((gathering) => gathering.snapshots.some(wasAt))
    .map((gathering) => ({ gathering, standing: standingIn(gathering, student, settings) }));
  const waiting = standings.some(
    ({ gathering, standing }) =>
      resting.get(gathering.key)!.nextAt !== null &&
      standing.consecutiveMisses < settings.miaConsecutiveMisses,
  );
  if (waiting) return null;

  // `gatherings` is newest first by its last night, not by this student's.
  const last = standings
    .filter(({ standing }) => standing.wasRegular && standing.lastAttended)
    .sort(
      (a, b) =>
        b.standing.lastAttended!.event.startAt.getTime() -
        a.standing.lastAttended!.event.startAt.getTime(),
    )[0];
  if (!last) return null;

  const lastSeenAt = Math.max(
    last.standing.lastAttended!.event.startAt.getTime(),
    ...oneOffs.filter(wasAt).map((snapshot) => snapshot.event.startAt.getTime()),
  );
  const heldSince = meeting.map(
    (gathering) =>
      gathering.snapshots.filter(
        (snapshot) => !snapshot.event.extra && snapshot.event.startAt.getTime() > lastSeenAt,
      ).length,
  );
  if (!heldSince.some((nights) => nights >= settings.miaConsecutiveMisses)) return null;

  return {
    student,
    consecutiveMisses: heldSince.reduce((sum, nights) => sum + nights, 0),
    lastAttendedAt: last.standing.lastAttended!.event.startAt,
    lastAttendedEventTitle: last.gathering.title,
    gatheringKey: null,
    gatheringTitle: null,
    alsoMissingCount: 0,
  };
}

/** How long ago somebody seen at nothing has to have come to be worth a call. */
export const RECENTLY_UNSEEN_DAYS = 183;

/** The last thing known about an unseen row: their last visit, or a release since. */
function unseenSince(row: MiaStudent): number {
  return Math.max(row.lastAttendedAt?.getTime() ?? 0, row.release?.at.getTime() ?? 0);
}

/**
 * The people seen at nothing, split at half a year.
 *
 * `lastAttendedAt` reaches back as far as the records do, so a church that
 * brought its history along met everybody who had ever come and since stopped,
 * two or three hundred names, in alphabetical order. A call list is for the
 * family that slipped away this term. Half a year holds a whole term and the
 * summer before it; past that the call is a different one, and the names stay
 * in reach without standing in front of the ones that matter this week.
 */
export function splitUnseen(
  rows: readonly MiaStudent[],
  now: Date,
): { recent: MiaStudent[]; earlier: MiaStudent[] } {
  const since = now.getTime() - RECENTLY_UNSEEN_DAYS * 86_400_000;
  return {
    recent: rows.filter((row) => unseenSince(row) >= since),
    earlier: rows.filter((row) => unseenSince(row) < since),
  };
}

/**
 * The MIA rows for every gathering in the loaded history: one row per student
 * per gathering they have drifted from, plus the students no gathering has seen.
 */
export function computeMiaByGathering(
  students: readonly Student[],
  snapshots: readonly EventAttendanceSnapshot[],
  settings: AppSettings,
  series: readonly EventSeries[] = [],
  transitions: readonly Transition[] = [],
  resting: ReadonlyMap<string, RestingGathering> = new Map(),
): MiaStudent[] {
  const rows = [
    ...groupByGathering(snapshots, series)
      .filter((gathering) => !resting.has(gathering.key))
      .flatMap((gathering) => computeMiaFor(gathering, students, settings, transitions)),
    ...computeUnseen(students, snapshots, settings, transitions, resting),
  ];

  /*
   * Pre-mark the exception. Most rows here mean "drifted from this gathering,
   * probably at another one"; a minority mean "and nowhere has seen them
   * since", which is the row a reader must not resolve on momentum. Marked on
   * the row itself, before any press, because a warning that appears only
   * inside a dialog is read after the decision it was meant to inform.
   *
   * Strictly after the last visit: the visit itself is a sighting at this
   * gathering, and a same-instant snapshot is the night in question.
   */
  const recurring = recurringSnapshots(snapshots);
  const anywhere = [...recurring, ...oneOffSnapshots(snapshots)];
  const titles = new Map(
    groupByGathering(snapshots, series).map((gathering) => [gathering.key, gathering.title]),
  );
  for (const row of rows) {
    if (row.gatheringKey === null || row.lastAttendedAt === null) continue;
    const after = row.lastAttendedAt.getTime();
    const seenSince = anywhere.some(
      (snapshot) =>
        snapshot.event.startAt.getTime() > after &&
        snapshot.presentStudentIds.has(row.student.id),
    );
    if (!seenSince) {
      row.notSeenAnywhereSince = row.lastAttendedAt;
      continue;
    }

    /*
     * And the opposite, which changes the phone call just as much: a child who
     * stopped coming on Fridays and was at Sunday School two days ago is not a
     * family anybody has lost. Only a gathering that repeats counts — having
     * been on the retreat is not still coming to something.
     */
    const elsewhere = recurring.find(
      (snapshot) =>
        snapshot.event.startAt.getTime() > after &&
        chainKey(snapshot.event) !== row.gatheringKey &&
        snapshot.presentStudentIds.has(row.student.id),
    );
    if (elsewhere) {
      row.seenElsewhere = {
        title: titles.get(chainKey(elsewhere.event)) ?? elsewhere.event.title,
        at: elsewhere.event.startAt,
      };
    }
  }

  return rows;
}

/**
 * One row per student, for the view that is not looking at a single gathering.
 *
 * A student missing from both Friday and Sunday is one phone call, not two, so
 * the worst streak wins the row and `alsoMissingCount` carries the rest. Ties
 * go to the gathering that met most recently, which `groupByGathering` has
 * already sorted first.
 */
export function mergeMia(rows: readonly MiaStudent[]): MiaStudent[] {
  const worst = new Map<string, MiaStudent>();

  for (const row of rows) {
    const existing = worst.get(row.student.id);
    if (!existing) {
      worst.set(row.student.id, { ...row });
      continue;
    }
    const winner = row.consecutiveMisses > existing.consecutiveMisses ? row : existing;
    worst.set(row.student.id, { ...winner, alsoMissingCount: existing.alsoMissingCount + 1 });
  }

  return [...worst.values()].sort(
    (a, b) => b.consecutiveMisses - a.consecutiveMisses || sortByName(a.student, b.student),
  );
}

/** Every gathering's MIA rows, merged to one row per student. */
export function computeMia(
  students: readonly Student[],
  snapshots: readonly EventAttendanceSnapshot[],
  settings: AppSettings,
  series: readonly EventSeries[] = [],
  transitions: readonly Transition[] = [],
  resting: ReadonlyMap<string, RestingGathering> = new Map(),
): MiaStudent[] {
  return mergeMia(
    computeMiaByGathering(students, snapshots, settings, series, transitions, resting),
  );
}

/**
 * How many people Insights is asking somebody to call, once each: what its
 * lists add up to, without the ones who last came more than half a year ago.
 * Settings quotes it beside the threshold that decides it.
 */
export function countToCall(
  students: readonly Student[],
  snapshots: readonly EventAttendanceSnapshot[],
  settings: AppSettings,
  calendar: readonly TallyEvent[],
  now: Date,
): number {
  const held = recurringSnapshots(snapshots).map((snapshot) => snapshot.event);
  const resting = restingGatherings(held, calendar, now);
  const rows = computeMia(students, snapshots, settings, [], [], resting);
  const named = rows.filter((row) => row.gatheringKey !== null);
  return named.length + splitUnseen(rows.filter((row) => row.gatheringKey === null), now).recent.length;
}

/**
 * The gathering that began on exactly this instant, indexed for lookup.
 *
 * `firstAttendedAt` is not the moment of the tap: check-in writes the event's
 * own `startAt` into it, verbatim (`services/attendance.ts`). So the calendar
 * is a second, independent way to name a first-timer's night — one that needs
 * no attendance read, and therefore still answers in the three cases a scan of
 * the loaded snapshots cannot.
 *
 * Two gatherings that start on the same instant are not told apart: a wrong
 * title is worse than none, so a contested instant maps to null and the row
 * keeps its placeholder.
 */
function calendarByStart(events: readonly TallyEvent[]): Map<number, TallyEvent | null> {
  const byStart = new Map<number, TallyEvent | null>();
  for (const event of events) {
    const key = event.startAt.getTime();
    byStart.set(key, byStart.has(key) ? null : event);
  }
  return byStart;
}

/**
 * The loaded sighting of one student on one instant.
 *
 * The attendance side of the same lookup, and the better half of it: where the
 * calendar can only say "something began then", this says "they were at it",
 * which is what tells two gatherings sharing an hour apart. A contested instant
 * — both of them with this student checked in — still resolves to null, for the
 * reason `calendarByStart` does: a wrong title is worse than none.
 */
function sightingAtStart(
  snapshots: readonly EventAttendanceSnapshot[],
  studentId: string,
  startAt: Date,
): EventAttendanceSnapshot | null {
  const instant = startAt.getTime();
  const matches = snapshots.filter(
    (snapshot) =>
      snapshot.event.startAt.getTime() === instant && snapshot.presentStudentIds.has(studentId),
  );
  return matches.length === 1 ? matches[0]! : null;
}

/**
 * How far back a first visit is still a new face: the eight weeks the counts
 * beside the names cover for a weekly gathering.
 *
 * It was a setting, seven days out of the box, which for something that meets
 * once a week is its last meeting and nothing else. Every gathering said
 * "nobody new" nearly every week, however many had joined since the summer.
 */
export const NEW_FACES_WEEKS = 8;

/**
 * The first nights ever of the gatherings that have just begun, by event id.
 *
 * The night a new Sunday school opens, everybody in the room is somebody Tally
 * has not seen before, and thirty names is a register rather than news. Read
 * from the calendar, because the loaded history only ever starts somewhere. A
 * night that was cancelled, or that nobody was checked in to, did not begin
 * anything.
 */
function openingNights(
  snapshots: readonly EventAttendanceSnapshot[],
  calendar: readonly TallyEvent[],
): Set<string> {
  const present = new Map(
    snapshots.map(({ event, presentStudentIds }) => [event.id, presentStudentIds.size]),
  );
  const first = new Map<string, TallyEvent>();
  for (const event of [...calendar, ...snapshots.map((snapshot) => snapshot.event)]) {
    if (event.mode !== 'recurring' || event.status === 'cancelled') continue;
    if (present.get(event.id) === 0) continue;
    const key = chainKey(event);
    const earliest = first.get(key);
    if (!earliest || event.startAt < earliest.startAt) first.set(key, event);
  }
  return new Set([...first.values()].map((event) => event.id));
}

/**
 * First-time attendees of the last `NEW_FACES_WEEKS`.
 *
 * `firstAttendedAt` is written exactly once, on a student's first ever
 * check-in, which makes it a reliable marker even when the loaded snapshot
 * range does not reach back far enough to prove it.
 *
 * Always call this with the *whole* loaded window, never with one gathering's
 * slice: the point of `gatheringKey` is to say which gathering a first-timer
 * walked into, and history narrowed to Sunday would attribute a Friday arrival
 * to Sunday. Callers showing one gathering filter the rows afterwards.
 *
 * `calendar` is what stops the row saying "Unknown event" about a visit that
 * plainly happened. A first-timer arrives on this list the instant they are
 * checked in, because `firstAttendedAt` is on the student document and streams
 * live — while the night behind them is named from attendance history, which
 * is loaded for *finished* events only, and keyed by the student id the
 * attendance was written under. Three ordinary things break that join:
 *
 *  - the night is still open, so the history window does not cover it yet.
 *    That is every first-timer between the tap and check-in closing — the
 *    common case, and the one a leader sees while the visitor is still in
 *    the room;
 *  - the night has since scrolled out of the window;
 *  - the student's id has moved. A pushed visitor's row now keeps its Tally id
 *    (`mergeRoster` grafts Planning Center's fields onto the document), so
 *    this is down to one case: somebody also added the person from Planning
 *    Center on purpose, and the membership document made the `pco_` id
 *    canonical while the attendance stayed under the Tally one. That one
 *    never heals on its own, because the old id is not recoverable from the
 *    merged row.
 *
 * Both answers are keyed on the same instant, and that is what stops the row
 * naming the wrong night. The event used to be resolved as "the oldest loaded
 * snapshot this student appears in", which is only the same thing while
 * `firstAttendedAt` agrees with the history behind it — and that field is
 * written exactly once on purpose, so that back-filling an older night does not
 * churn this list. Back-fill one and the two disagree: the row went on showing
 * the date of the first check-in Tally recorded, under the title of an older
 * night at a different gathering, and `gatheringKey` filed it under that
 * gathering's tab as well. A leader reading it was told a visitor first came to
 * Friday Fellowship six days ago when the visit six days ago was a one-off.
 *
 * So a row may only name an event that began on the instant it is displaying.
 * The attendance record stays the primary answer — it is evidence of the
 * check-in itself, and it is the half that can tell two gatherings on the same
 * hour apart, because it knows who was in the room. The calendar stands in when
 * no such record is loaded, and when neither can name that instant the row keeps
 * its placeholder: naming no gathering is better advice than naming the wrong
 * one.
 */
export function computeNewVisitors(
  students: readonly Student[],
  snapshots: readonly EventAttendanceSnapshot[],
  now: Date,
  calendar: readonly TallyEvent[] = [],
): NewVisitor[] {
  return nameArrivals(recentArrivals(students, now), snapshots, calendar);
}

/**
 * Who first came in the last `NEW_FACES_WEEKS`, in the order given.
 *
 * The only half of `computeNewVisitors` that asks what time it is, and it is one
 * comparison per student. Apart from the other half so that a screen on a
 * ticking clock can see that a minute moved nobody across the line, and keep the
 * rows it has instead of working out the whole calendar's naming again.
 */
export function recentArrivals(students: readonly Student[], now: Date): Student[] {
  const windowStart = new Date(now.getTime() - NEW_FACES_WEEKS * 7 * 86_400_000);

  return students.filter((student) => {
    // Inactive rows have been dealt with, like everywhere else on the screen.
    // The one this list kept producing was a quick-add merged into a roster
    // row this week: the duplicate keeps its `firstAttendedAt` and stays in the
    // roster read, and the row linked to a profile that no longer exists.
    if (student.status !== 'active') return false;

    const firstAttendedAt = student.firstAttendedAt;
    // An unusable date fails *every* comparison, including `< windowStart`, so
    // without this check a student with a corrupt timestamp would sit on the
    // new-visitor list permanently — and nobody would think to question it.
    if (!firstAttendedAt || !Number.isFinite(firstAttendedAt.getTime())) return false;
    return firstAttendedAt >= windowStart;
  });
}

/** Which night each of `recentArrivals` walked into. See `computeNewVisitors`. */
export function nameArrivals(
  arrivals: readonly Student[],
  snapshots: readonly EventAttendanceSnapshot[],
  calendar: readonly TallyEvent[] = [],
): NewVisitor[] {
  const byStart = calendarByStart(calendar);
  const opening = openingNights(snapshots, calendar);
  const presentAt = new Map(
    snapshots.map(({ event, presentStudentIds }) => [event.id, presentStudentIds.size]),
  );

  const results: NewVisitor[] = [];

  for (const student of arrivals) {
    // `recentArrivals` let nobody through without one.
    const firstAttendedAt = student.firstAttendedAt!;
    const firstEvent =
      sightingAtStart(snapshots, student.id, firstAttendedAt)?.event ??
      byStart.get(firstAttendedAt.getTime()) ??
      null;

    results.push({
      student,
      firstEventId: firstEvent?.id ?? '',
      // Null rather than a sentence: this module is pure and has no catalogue.
      // `NewVisitorRow` renders `NewVisitors.unknownEvent` in its place, which
      // is where the words belong.
      firstEventTitle: firstEvent?.title ?? null,
      firstAttendedAt,
      // Which gathering they arrived at, or null when they arrived at a one-off
      // — somebody met on the retreat bus is a different follow-up from a
      // first-timer who walked into a Friday, and the row says so.
      gatheringKey: firstEvent?.mode === 'recurring' ? chainKey(firstEvent) : null,
      viaOneOff: firstEvent?.mode === 'oneoff',
      atOpening: false,
    });
  }

  /*
   * Most of the room, or it is not a beginning: a Friday whose series was
   * remade for the new year opens on people who have come for years, and the
   * two who had not are exactly who this list is for.
   */
  for (const eventId of opening) {
    const arrivals = results.filter((row) => row.firstEventId === eventId);
    const room = presentAt.get(eventId);
    if (room === undefined || arrivals.length * 2 > room) {
      for (const row of arrivals) row.atOpening = true;
    }
  }

  // Most recent arrival first — follow up while the visit is still fresh.
  return results.sort(
    (a, b) => b.firstAttendedAt.getTime() - a.firstAttendedAt.getTime() || sortByName(a.student, b.student),
  );
}

/**
 * Profiles still missing a contact (Journey 3's handoff).
 *
 * Two sources, because there are two kinds of unreachable student and only one
 * of them is a Tally record:
 *
 *  - A quick-added visitor is a name and a grade in Firestore, and carries
 *    `profileComplete: false` by construction. They are the reason this list
 *    exists.
 *  - A student the church has on file with nobody to ring is a fact about
 *    Planning Center, and the roster does not know it: `profileComplete` is
 *    `null` on every roster row because a roster read does not hydrate
 *    households. `reachable` is the answer to that, asked separately by the
 *    screen that shows this list (`useAdultContact`).
 *
 * Without the second source this list was empty in every ministry that runs its
 * roster off Planning Center — while the follow-up rows above it said, in so
 * many words, "Planning Center has no contact for this student".
 *
 * A student in neither source is one nobody has an answer for — a roster entry
 * that could not be read, or a read that has not landed yet — and is left off.
 * "We did not look" must not be rendered as "nobody can reach them".
 *
 * Quick-added visitors surface first, since they are the freshest to-do.
 */
/**
 * The predicate itself, exported because two screens ask this question.
 *
 * Insights counts unreachable students; the students directory offers the same
 * count as a filter chip. They used to answer it differently — the directory
 * read `profileComplete === false` alone, which is `null` for everybody the
 * roster did not hydrate — so the two screens showed different numbers under
 * the same words, one click apart in the same sidebar. On the one screen whose
 * whole value is that its counts can be trusted, that is not a rounding
 * difference; it is a reason to stop believing either number.
 */
export function isUnreachable(
  student: Student,
  reachable: ReadonlyMap<string, boolean> = new Map(),
): boolean {
  if (student.status !== 'active') return false;
  return hasNoAdultContact(student.profileComplete, reachableFor(student, reachable));
}

/**
 * Planning Center's answer about one student, under whichever id it arrived.
 *
 * The map is keyed by the backends' own ids (`pco_4200014`, `a32_9f0c…`),
 * because that is what a roster read is a list of. Most students are on screen
 * under exactly that id, so most of the time this is a plain lookup.
 *
 * The exception is a visitor Tally created and later pushed upstream. They keep
 * the id Tally gave them until a roster read brings them back as a person —
 * which is a moment later at best, and never at all for somebody the read could
 * not resolve — while the answer about their family is filed under the id the
 * backend gave them. Looking under one id only meant the two halves of this
 * question could not meet for exactly the students the question is most often
 * about.
 */
export function reachableFor(
  student: Student,
  reachable: ReadonlyMap<string, boolean>,
): boolean | undefined {
  const own = reachable.get(student.id);
  if (own !== undefined) return own;
  // Whichever backend the push landed on: an Attendees check files its answer
  // under `a32_<id>`, and only the generic pair on the document names that.
  const link = linkageOfStudent(student);
  return link ? reachable.get(studentIdFor(link.backendId, link.personId)) : undefined;
}

/**
 * The same resolution, for a caller that already holds one student's answer
 * rather than the whole map — a memoised row, for instance.
 *
 * Split out because the expression had been written a third time by hand, and
 * one of the three copies had already lost the `status` check. Two sources, one
 * order of precedence, in one place: Tally's own answer wins where it has one,
 * because a visitor who exists nowhere else cannot be looked up, and `null` on
 * a roster row means nobody asked.
 */
export function hasNoAdultContact(
  profileComplete: boolean | null,
  reachable: boolean | undefined,
): boolean {
  return (profileComplete ?? reachable ?? null) === false;
}

export function computeIncompleteProfiles(
  students: readonly Student[],
  reachable: ReadonlyMap<string, boolean> = new Map(),
): Student[] {
  return students
    .filter((student) => isUnreachable(student, reachable))
    .sort(
      (a, b) =>
        Number(b.isVisitor) - Number(a.isVisitor) ||
        b.createdAt.getTime() - a.createdAt.getTime() ||
        sortByName(a, b),
    );
}

/**
 * The students one gathering has actually seen, in the order they were given.
 *
 * What lets a list that is *not* about attendance answer for one gathering
 * anyway. An unfinished profile is a fact about the roster, not about a night,
 * so there is no such thing as "incomplete at Friday" — but "who do we see on a
 * Friday and cannot reach" is a real question, and it is the one a leader is
 * asking when they pick that tab. Every other card on the screen narrows; a
 * card that quietly kept showing the whole ministry read as the tab having no
 * effect.
 *
 * Only the loaded window can answer, so a student whose last visit fell off the
 * end of it belongs to no gathering here and is left to "All" — the same place
 * the MIA list leaves the students no gathering can claim.
 */
export function seenAt(gathering: Gathering, students: readonly Student[]): Student[] {
  const seen = seenIds(gathering.snapshots);
  return students.filter((student) => seen.has(student.id));
}

/* -------------------------------------------------------------------------- */
/* Last time                                                                   */
/* -------------------------------------------------------------------------- */

/** A regular who was not at the last one, and is not yet on the call list. */
export interface MissedLast extends MiaStudent {
  /** How many nights in a row they came to before they started missing. */
  cameBefore: number;
}

/**
 * Who a gathering was expecting last time and did not see.
 *
 * The question a leader opens this screen with, a day or two after a gathering.
 * "Stopped coming" answers it only after `miaConsecutiveMisses` nights, which
 * for a weekly gathering is most of a month; this is the same rule at one and
 * two, so the two lists never name the same person and somebody moves from this
 * one to that one by missing again.
 *
 * Everything else is `computeMiaFor`'s reasoning unchanged: only people the
 * gathering could expect, only nights since they were added, and nobody a
 * standing release has answered for. A missed extra date is nobody's absence.
 */
export function computeMissedLast(
  gathering: Gathering,
  students: readonly Student[],
  settings: AppSettings,
  transitions: readonly Transition[] = [],
): MissedLast[] {
  const nights = gathering.snapshots.filter((snapshot) => !snapshot.event.extra);
  // As in `computeMiaFor`: no visit, no row.
  const seenHere = seenIds(gathering.snapshots);
  const results: MissedLast[] = [];

  for (const student of students) {
    if (student.status !== 'active' || !seenHere.has(student.id)) continue;

    const { consecutiveMisses, lastAttended, wasRegular } = standingIn(
      gathering,
      student,
      settings,
    );
    if (consecutiveMisses < 1 || consecutiveMisses >= settings.miaConsecutiveMisses) continue;
    if (!wasRegular || !lastAttended) continue;
    if (standingReleaseIn(gathering, student, transitions)) continue;

    let cameBefore = 0;
    for (const night of nights.slice(consecutiveMisses)) {
      if (!night.presentStudentIds.has(student.id)) break;
      cameBefore += 1;
    }

    results.push({
      student,
      consecutiveMisses,
      lastAttendedAt: lastAttended.event.startAt,
      lastAttendedEventTitle: lastAttended.event.title,
      gatheringKey: gathering.key,
      gatheringTitle: gathering.title,
      alsoMissingCount: 0,
      cameBefore,
    });
  }

  // Two in a row before one: they are a week from the call list.
  return results.sort(
    (a, b) => b.consecutiveMisses - a.consecutiveMisses || sortByName(a.student, b.student),
  );
}

export interface AttendancePoint {
  /** One bar, one calendar day — which is also its React key. */
  id: string;
  /** The gathering, or every gathering that met that day, joined for a tooltip. */
  title: string;
  date: Date;
  count: number;
  /** The events behind the bar, newest first. More than one on a busy day. */
  eventIds: string[];
  /**
   * Every gathering behind the bar was an extra date — the party, the makeup
   * night. Drawn with a marker and left out of the average: an eighty-person
   * Christmas party is not evidence that Fridays doubled.
   */
  extra: boolean;
}

/**
 * Head count per day, oldest first, for the trend strip.
 *
 * `gatheringKey` narrows it to one chain of repeats. Left out, the strip mixes
 * every gathering together, which is only meaningful as "how busy were we" —
 * the shape of a single gathering is the sharper question, and it is why the
 * dashboard passes a key.
 *
 * A day is one bar, whatever met on it. Two gatherings on one Sunday used to
 * draw two bars a day apart on a strip labelled by date, which reads as two
 * days — one of them apparently half-attended. Mixed, the honest shape is the
 * day, and the bar is the day's total: switch to a gathering's own tab and its
 * bars still add up to what "All" showed. The cost is that a student at both
 * counts twice, which is what "we had 40 through the door on Sunday" means
 * anyway — and inside one gathering it cannot happen, because a chain holds one
 * occurrence per day.
 *
 * `limit` therefore counts days rather than events: eight bars are eight
 * gatherings' worth of history whether or not a Sunday carried two of them.
 */
export function computeAttendanceTrend(
  snapshots: readonly EventAttendanceSnapshot[],
  options: { gatheringKey?: string | null; limit?: number } = {},
): AttendancePoint[] {
  const filtered = recurringSnapshots(snapshots).filter((snapshot) =>
    options.gatheringKey ? chainKey(snapshot.event) === options.gatheringKey : true,
  );

  // Newest first, so the slice below takes the most recent days.
  const byDay = new Map<string, AttendancePoint & { titles: Set<string> }>();

  for (const snapshot of filtered) {
    const day = toDateOnlyValue(snapshot.event.startAt);
    const existing = byDay.get(day);

    if (existing) {
      existing.count += snapshot.presentStudentIds.size;
      existing.eventIds.push(snapshot.event.id);
      existing.titles.add(snapshot.event.title);
      existing.extra = existing.extra && snapshot.event.extra === true;
      // The day is stamped with when it started, not with whichever of its
      // gatherings happened to be read first.
      if (snapshot.event.startAt < existing.date) existing.date = snapshot.event.startAt;
      continue;
    }

    byDay.set(day, {
      id: day,
      title: snapshot.event.title,
      date: snapshot.event.startAt,
      count: snapshot.presentStudentIds.size,
      eventIds: [snapshot.event.id],
      extra: snapshot.event.extra === true,
      titles: new Set([snapshot.event.title]),
    });
  }

  return [...byDay.values()]
    .slice(0, options.limit ?? 8)
    .reverse()
    .map(({ titles, ...point }) => ({ ...point, title: [...titles].join(' + ') }));
}

/* -------------------------------------------------------------------------- */
/* One-off events                                                              */
/* -------------------------------------------------------------------------- */

export interface OneOffOnlyStudent {
  student: Student;
  /** The one-offs they turned up to, newest first. */
  events: TallyEvent[];
  /** The most recent of those. */
  metAt: Date;
  /** Recurring nights that have been held since, all of which they missed. */
  missedSince: number;
}

/**
 * Students we have only ever met at a one-off.
 *
 * The retreat is where a ministry meets people it does not otherwise see: a
 * friend brought along for the weekend, a sibling on the bus. They are invisible
 * everywhere else in Tally — never MIA, because they have no gathering to have
 * drifted from, and no longer new, because their first visit has aged out of the
 * new-faces window. This is the list that says "they came once, and no Friday
 * since has had them in it".
 *
 * `missedSince` must be at least one for a student to qualify. A retreat that
 * finished yesterday has had no Friday after it, and telling a leader to chase
 * somebody they will see tomorrow night is how a call list stops being read.
 */
export function computeOneOffOnly(
  students: readonly Student[],
  snapshots: readonly EventAttendanceSnapshot[],
): OneOffOnlyStudent[] {
  const oneOffs = oneOffSnapshots(snapshots);
  if (oneOffs.length === 0) return [];
  const recurring = recurringSnapshots(snapshots);
  const seenAtRecurring = seenIds(recurring);

  const results: OneOffOnlyStudent[] = [];

  for (const student of students) {
    if (student.status !== 'active') continue;
    // Seen at any recurring night in the window: they belong to a gathering, so
    // the MIA list speaks for them and this one must not.
    if (seenAtRecurring.has(student.id)) continue;

    const attended = oneOffs.filter((snapshot) => snapshot.presentStudentIds.has(student.id));
    if (attended.length === 0) continue;

    const metAt = attended[0]!.event.startAt;
    const missedSince = recurring.filter(
      (snapshot) => snapshot.event.startAt.getTime() > metAt.getTime(),
    ).length;
    if (missedSince === 0) continue;

    results.push({
      student,
      events: attended.map((snapshot) => snapshot.event),
      metAt,
      missedSince,
    });
  }

  // Freshest meeting first: an invitation lands better the week after the trip
  // than the month after it.
  return results.sort(
    (a, b) => b.metAt.getTime() - a.metAt.getTime() || sortByName(a.student, b.student),
  );
}

/**
 * How often a check-in on a check-out gathering ended with a recorded pickup,
 * as a percentage — or null when none of these nights track check-out.
 *
 * Null rather than zero on purpose: 0% about a Friday fellowship that has never
 * used the feature would be a number about nothing.
 */
export function checkOutRate(snapshots: readonly EventAttendanceSnapshot[]): number | null {
  let tracked = 0;
  let checkedOut = 0;
  for (const snapshot of snapshots) {
    if (!snapshot.event.requiresCheckOut) continue;
    tracked += snapshot.presentStudentIds.size;
    checkedOut += snapshot.checkedOutStudentIds.size;
  }
  return tracked === 0 ? null : Math.round((checkedOut / tracked) * 100);
}
