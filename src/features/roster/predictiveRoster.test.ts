/**
 * Unit tests for the Predictive Roster (PRD 4.2).
 *
 * The headline behaviour — "attended 2 of the last 3 Fridays" — is easy to get
 * approximately right and hard to keep exactly right, so this suite pins the
 * boundaries: the threshold either side, the window edge, and above all *series
 * isolation*, because a bug there is invisible (the Recent list still looks
 * plausible) and it silently destroys the feature's value.
 */
import { describe, expect, it, vi } from 'vitest';
import {
  buildRoster,
  buildSeriesHistory,
  computeWarnings,
  countRecentHits,
  effectiveThreshold,
  formerStudent,
  isEligible,
  type BuildRosterInput,
  type RosterView,
  type GradeChoice,
} from '@/features/roster/predictiveRoster';
import type { EventAttendanceSnapshot, RosterEntry, Student, TallyEvent } from '@/types';
import {
  NOW,
  makeAttendance,
  makeEvent,
  makeRsvp,
  makeSettings,
  makeSnapshot,
  makeStudent,
  makeWeeklyEvents,
} from '../../../tests/factories';

/* -------------------------------------------------------------------------- */
/* Fixtures                                                                    */
/* -------------------------------------------------------------------------- */

const FRIDAY = 'friday-fellowship';
const SUNDAY = 'sunday-school';

/** Tonight's gathering — the event a counselor is checking students into. */
const tonight = makeEvent({ id: 'tonight', seriesId: FRIDAY, title: 'Friday Fellowship' });

/** `count` past Fridays, oldest first; `[-1]` is last week. */
const pastFridays = (count: number) => makeWeeklyEvents({ count, seriesId: FRIDAY });

const pastSundays = (count: number) =>
  makeWeeklyEvents({ count, seriesId: SUNDAY, title: 'Sunday School' });

const ids = (entries: readonly RosterEntry[]) => entries.map((entry) => entry.student.id);

/*
 * The roster is one list now, so these read the three interesting slices back
 * out of it. They are only meaningful on an unfocused view — with a focus
 * applied, `entries` is already the answer.
 */

/** Students the prediction expects tonight and who are not here yet. */
const predicted = (view: RosterView) =>
  view.entries.filter((entry) => entry.isRecent && !entry.attendance);

/** Everyone else still to arrive. */
const waiting = (view: RosterView) =>
  view.entries.filter((entry) => !entry.isRecent && !entry.attendance);

/** Everyone already through the door. */
const arrived = (view: RosterView) => view.entries.filter((entry) => entry.attendance);

/**
 * A student who comes to everything, and who no test ever asks about.
 *
 * A past instance with an empty attendance list reads as a cancelled session, so
 * a Friday that none of a test's *own* students attended still needs somebody
 * through the door to count as a Friday that happened.
 */
const REGULAR = 'regular-who-never-misses';

/** A past instance that definitely happened, plus whoever the test cares about. */
const held = (event: TallyEvent, present: readonly string[] = []) =>
  makeSnapshot(event, [REGULAR, ...present]);

/** A retreat: one date, no series and no chain behind it. */
const makeOneOff = (overrides: Partial<TallyEvent>): TallyEvent => ({
  ...makeEvent({ mode: 'oneoff', ...overrides }),
  seriesId: null,
  recurrenceRootId: null,
});

/** buildRoster with everything defaulted to a plain recurring Friday. */
function roster(input: Partial<BuildRosterInput> & { students: readonly Student[] }): RosterView {
  return buildRoster({
    event: tonight,
    attendance: [],
    rsvps: [],
    history: [],
    settings: makeSettings(),
    ...input,
  });
}

/* -------------------------------------------------------------------------- */
/* countRecentHits                                                             */
/* -------------------------------------------------------------------------- */

describe('countRecentHits', () => {
  const [weekC, weekB, weekA] = pastFridays(3);

  it('counts the instances a student was present at', () => {
    const student = makeStudent();
    const history = [
      makeSnapshot(weekA!, [student.id]),
      makeSnapshot(weekB!, []),
      makeSnapshot(weekC!, [student.id]),
    ];
    expect(countRecentHits(student.id, history)).toBe(2);
  });

  it('is zero for a student who appears nowhere, and for empty history', () => {
    expect(countRecentHits('ghost', [makeSnapshot(weekA!, ['someone-else'])])).toBe(0);
    expect(countRecentHits('ghost', [])).toBe(0);
  });
});

/* -------------------------------------------------------------------------- */
/* effectiveThreshold                                                          */
/* -------------------------------------------------------------------------- */

describe('effectiveThreshold', () => {
  const settings = makeSettings({ predictiveMinAttended: 2, predictiveOfLastN: 3 });

  it('uses the configured minimum when enough history exists', () => {
    expect(effectiveThreshold(settings, 3)).toBe(2);
    expect(effectiveThreshold(settings, 10)).toBe(2);
  });

  it('clamps down to the available window on a young series', () => {
    expect(effectiveThreshold(settings, 2)).toBe(2);
    expect(effectiveThreshold(settings, 1)).toBe(1);
  });

  it('never drops below one, even with a nonsensical setting', () => {
    expect(effectiveThreshold(makeSettings({ predictiveMinAttended: 0 }), 3)).toBe(1);
    expect(effectiveThreshold(makeSettings({ predictiveMinAttended: -5 }), 3)).toBe(1);
  });

  it('is unreachable with no history at all, so nothing is predicted', () => {
    expect(effectiveThreshold(settings, 0)).toBe(Number.POSITIVE_INFINITY);
    expect(0 >= effectiveThreshold(settings, 0)).toBe(false);
  });
});

/* -------------------------------------------------------------------------- */
/* buildSeriesHistory                                                          */
/* -------------------------------------------------------------------------- */

describe('buildSeriesHistory', () => {
  const settings = makeSettings({ predictiveOfLastN: 3 });

  it('returns the most recent instances of the same series, newest first', () => {
    const fridays = pastFridays(5);
    const snapshots = fridays.map((event) => held(event));

    const history = buildSeriesHistory(tonight, snapshots, settings);

    expect(history.map((snapshot) => snapshot.event.id)).toEqual([
      `${FRIDAY}-1`,
      `${FRIDAY}-2`,
      `${FRIDAY}-3`,
    ]);
  });

  it('leaves extra dates out of the window, the way it leaves out a cancelled night', () => {
    const fridays = pastFridays(3);
    const party = makeEvent({
      id: 'extra-party',
      seriesId: FRIDAY,
      extra: true,
      startAt: new Date(fridays[2]!.startAt.getTime() + 86_400_000),
    });
    const snapshots = [...fridays.map((event) => held(event)), held(party)];

    const history = buildSeriesHistory(tonight, snapshots, settings);

    expect(history.map((snapshot) => snapshot.event.id)).toEqual([
      `${FRIDAY}-1`,
      `${FRIDAY}-2`,
      `${FRIDAY}-3`,
    ]);
  });

  it('excludes the event being checked into — an event never predicts itself', () => {
    const snapshots = [
      makeSnapshot(tonight, ['someone']),
      ...pastFridays(2).map((event) => held(event)),
    ];

    const history = buildSeriesHistory(tonight, snapshots, settings);

    expect(history.map((snapshot) => snapshot.event.id)).not.toContain(tonight.id);
    expect(history).toHaveLength(2);
  });

  it('excludes instances of other series', () => {
    const snapshots = [
      ...pastFridays(2).map((event) => held(event)),
      ...pastSundays(2).map((event) => held(event)),
    ];

    const history = buildSeriesHistory(tonight, snapshots, settings);

    expect(history.every((snapshot) => snapshot.event.seriesId === FRIDAY)).toBe(true);
    expect(history).toHaveLength(2);
  });

  it('excludes cancelled instances', () => {
    const [older, newest] = pastFridays(2);
    const snapshots = [
      // With attendance on it — somebody turned up before the call was made — so
      // the exclusion is the status and nothing else.
      makeSnapshot(makeEvent({ ...newest!, status: 'cancelled' }), [REGULAR]),
      held(older!),
    ];

    const history = buildSeriesHistory(tonight, snapshots, settings);

    expect(history.map((snapshot) => snapshot.event.id)).toEqual([older!.id]);
  });

  /*
   * The cancelled-session rule. A Friday nobody was checked into did not happen,
   * whether or not anybody remembered to mark it, so it cannot be evidence about
   * who is a regular.
   */
  it('excludes an instance nobody was ever checked into', () => {
    const [older, newest] = pastFridays(2);
    const snapshots = [makeSnapshot(newest!, []), held(older!)];

    const history = buildSeriesHistory(tonight, snapshots, settings);

    expect(history.map((snapshot) => snapshot.event.id)).toEqual([older!.id]);
  });

  it('reaches further back rather than letting a cancelled week shrink the window', () => {
    const fridays = pastFridays(5); // oldest first: -5 … -1
    const snapshots = [
      ...fridays.slice(0, 4).map((event) => held(event)),
      makeSnapshot(fridays[4]!, []), // last week, called off
    ];

    const history = buildSeriesHistory(tonight, snapshots, settings);

    // Three instances, not two: the filter runs before the slice, so the storm
    // night costs the window nothing instead of eating one of its slots.
    expect(history.map((snapshot) => snapshot.event.id)).toEqual([
      `${FRIDAY}-2`,
      `${FRIDAY}-3`,
      `${FRIDAY}-4`,
    ]);
  });

  it('returns nothing for a one-off that borrows from nothing', () => {
    const retreat = makeOneOff({ id: 'retreat' });
    const snapshots = pastFridays(3).map((event) => held(event));

    expect(buildSeriesHistory(retreat, snapshots, settings)).toEqual([]);
  });

  /*
   * A trip has no past of its own, but the students on the coach are the
   * students who come on Friday nights. Naming that gathering is the whole
   * feature — see `predictFromChain`.
   */
  describe('a one-off borrowing a gathering', () => {
    const retreat = makeOneOff({ id: 'retreat', predictFromChain: FRIDAY });

    it('predicts from the gathering it names', () => {
      const snapshots = pastFridays(5).map((event) => held(event));

      const history = buildSeriesHistory(retreat, snapshots, settings);

      expect(history.map((snapshot) => snapshot.event.id)).toEqual([
        `${FRIDAY}-1`,
        `${FRIDAY}-2`,
        `${FRIDAY}-3`,
      ]);
    });

    it('reads a chain held together by a recurrence root, not only a series', () => {
      const ROOT = 'saturday-root';
      const rooted = (weeksBack: number) => {
        const [instance] = makeWeeklyEvents({ count: weeksBack, seriesId: ROOT });
        return makeEvent({ ...instance!, seriesId: null, recurrenceRootId: ROOT });
      };
      const outing = makeOneOff({ id: 'outing', predictFromChain: ROOT });
      const snapshots = [rooted(1), rooted(2)].map((event) => held(event));

      const history = buildSeriesHistory(outing, snapshots, settings);

      expect(history.map((snapshot) => snapshot.event.id)).toEqual([`${ROOT}-1`, `${ROOT}-2`]);
    });

    it('takes nothing from the gatherings it did not name', () => {
      const snapshots = [
        ...pastFridays(2).map((event) => held(event)),
        ...pastSundays(2).map((event) => held(event)),
      ];

      const history = buildSeriesHistory(retreat, snapshots, settings);

      expect(history.every((snapshot) => snapshot.event.seriesId === FRIDAY)).toBe(true);
    });

    /*
     * Two trips pointed at Friday are still two trips. A retreat is not
     * evidence about who turns up to a retreat, whichever chain either names.
     */
    it('never counts another one-off, even one borrowing the same gathering', () => {
      const lastYear = makeSnapshot(
        makeOneOff({ id: 'last-retreat', predictFromChain: FRIDAY }),
        [REGULAR],
      );
      const snapshots = [lastYear, ...pastFridays(2).map((event) => held(event))];

      const history = buildSeriesHistory(retreat, snapshots, settings);

      expect(history.map((snapshot) => snapshot.event.id)).not.toContain('last-retreat');
      expect(history).toHaveLength(2);
    });

    it('predicts from nothing when the gathering it names has gone', () => {
      const snapshots = pastSundays(3).map((event) => held(event));

      expect(buildSeriesHistory(makeOneOff({ id: 't', predictFromChain: 'gone' }), snapshots, settings)).toEqual(
        [],
      );
    });
  });

  /*
   * The case a series document does not cover: a weekly gathering created in
   * the app. Nothing carries a `seriesId` — the chain is held together by the
   * root its occurrences were copied forward from — and reading `seriesId`
   * alone left it predicting from nothing for as long as it ran.
   */
  describe('a chain with no series document', () => {
    const ROOT = 'saturday-root';

    /** Instance `weeksBack` weeks ago, rooted at ROOT and in no series. */
    const rooted = (weeksBack: number) => {
      const [instance] = makeWeeklyEvents({ count: weeksBack, seriesId: ROOT });
      return makeEvent({ ...instance!, seriesId: null, recurrenceRootId: ROOT });
    };

    const upcoming = makeEvent({
      id: 'next-saturday',
      seriesId: null,
      recurrenceRootId: ROOT,
    });

    it('predicts from the instances sharing its recurrence root', () => {
      const snapshots = [rooted(1), rooted(2)].map((event) => held(event));

      const history = buildSeriesHistory(upcoming, snapshots, settings);

      expect(history.map((snapshot) => snapshot.event.id)).toEqual([`${ROOT}-1`, `${ROOT}-2`]);
    });

    it('counts the root itself — it is a gathering that happened', () => {
      // The hand-made event the chain grew from carries no root of its own.
      const root = makeEvent({ ...rooted(3), id: ROOT, recurrenceRootId: null });
      const snapshots = [held(rooted(1)), held(root)];

      const history = buildSeriesHistory(upcoming, snapshots, settings);

      expect(history.map((snapshot) => snapshot.event.id)).toEqual([`${ROOT}-1`, ROOT]);
    });

    it('does not cross with another rootless chain, or with a series', () => {
      const other = makeEvent({
        ...rooted(1),
        id: 'other-chain-1',
        recurrenceRootId: 'other-root',
      });
      const snapshots = [
        held(rooted(1)),
        held(other),
        ...pastFridays(2).map((event) => held(event)),
      ];

      const history = buildSeriesHistory(upcoming, snapshots, settings);

      expect(history.map((snapshot) => snapshot.event.id)).toEqual([`${ROOT}-1`]);
    });

    it('is still no history at all for a one-off, whatever ids collide', () => {
      const retreat = makeOneOff({ id: ROOT });
      const snapshots = [rooted(1), rooted(2)].map((event) => held(event));

      expect(buildSeriesHistory(retreat, snapshots, settings)).toEqual([]);
    });
  });
});

/* -------------------------------------------------------------------------- */
/* isEligible                                                                  */
/* -------------------------------------------------------------------------- */

describe('isEligible', () => {
  const recurring = { mode: 'recurring' as const, requiresRsvp: false };
  const retreat = { mode: 'oneoff' as const, requiresRsvp: true };

  it('admits every active student to a recurring event', () => {
    expect(isEligible(makeStudent(), recurring, undefined, false)).toBe(true);
  });

  it('excludes an inactive student from a recurring event', () => {
    expect(isEligible(makeStudent({ status: 'inactive' }), recurring, undefined, false)).toBe(false);
  });

  it('restricts an RSVP event to students who said yes or maybe', () => {
    const student = makeStudent();
    expect(isEligible(student, retreat, makeRsvp({ status: 'yes' }), false)).toBe(true);
    expect(isEligible(student, retreat, makeRsvp({ status: 'maybe' }), false)).toBe(true);
    expect(isEligible(student, retreat, makeRsvp({ status: 'no' }), false)).toBe(false);
    expect(isEligible(student, retreat, undefined, false)).toBe(false);
  });

  it('always admits someone already checked in, so the undo path stays reachable', () => {
    expect(isEligible(makeStudent({ status: 'inactive' }), recurring, undefined, true)).toBe(true);
    expect(isEligible(makeStudent(), retreat, undefined, true)).toBe(true);
    expect(isEligible(makeStudent({ status: 'inactive' }), retreat, makeRsvp({ status: 'no' }), true)).toBe(
      true,
    );
  });
});

/* -------------------------------------------------------------------------- */
/* computeWarnings                                                             */
/* -------------------------------------------------------------------------- */

describe('computeWarnings', () => {
  it('says nothing about a student with no flags on file', () => {
    expect(computeWarnings(makeStudent({ hasAllergies: false, profileComplete: true }))).toEqual([]);
  });

  it('flags allergies and incomplete profiles', () => {
    const needsCare = makeStudent({ hasAllergies: true, profileComplete: false });
    expect(computeWarnings(needsCare)).toEqual(['allergy', 'incomplete-profile']);
  });

  it('treats an unchecked profile as complete, so the badge means something', () => {
    const unchecked = makeStudent({ hasAllergies: false, profileComplete: null });
    expect(computeWarnings(unchecked)).toEqual([]);
  });
});

/* -------------------------------------------------------------------------- */
/* buildRoster — prediction                                                    */
/* -------------------------------------------------------------------------- */

describe('buildRoster: the 2-of-3 rule', () => {
  const [weekC, weekB, weekA] = pastFridays(3);
  const regular = makeStudent({ id: 'regular', firstName: 'Ada', lastName: 'Abbott' });
  const occasional = makeStudent({ id: 'occasional', firstName: 'Ben', lastName: 'Baker' });

  const history = [
    held(weekA!, [regular.id]),
    held(weekB!, [regular.id, occasional.id]),
    held(weekC!),
  ];

  it('surfaces a student who attended 2 of the last 3, and not one who attended 1', () => {
    const view = roster({ students: [regular, occasional], history });

    expect(ids(predicted(view))).toEqual([regular.id]);
    expect(ids(waiting(view))).toEqual([occasional.id]);
    expect(view.counts.historyWindow).toBe(3);
  });

  it('does not let an extra date push a real night out of the window', () => {
    const party = makeEvent({
      id: 'extra-party',
      seriesId: FRIDAY,
      extra: true,
      startAt: new Date(weekC!.startAt.getTime() + 86_400_000),
    });
    const view = roster({
      students: [regular, occasional],
      history: [...history, held(party, [occasional.id])],
    });

    expect(ids(predicted(view))).toEqual([regular.id]);
    expect(ids(waiting(view))).toEqual([occasional.id]);
  });

  it('reports hits, window and the verdict on every entry', () => {
    const view = roster({ students: [regular, occasional], history });

    expect(predicted(view)[0]).toMatchObject({ recentHits: 2, recentWindow: 3, isRecent: true });
    expect(waiting(view)[0]).toMatchObject({ recentHits: 1, recentWindow: 3, isRecent: false });
  });
});

describe('buildRoster: series isolation', () => {
  const fridays = pastFridays(3);
  const sundays = pastSundays(3);

  const fridayRegular = makeStudent({ id: 'friday-regular', firstName: 'Fay', lastName: 'Fields' });
  const sundayRegular = makeStudent({ id: 'sunday-regular', firstName: 'Sam', lastName: 'Stone' });
  const students = [fridayRegular, sundayRegular];

  // One mixed pile of history, exactly as the hook hands it over.
  const snapshots: EventAttendanceSnapshot[] = [
    ...fridays.map((event) => makeSnapshot(event, [fridayRegular.id])),
    ...sundays.map((event) => makeSnapshot(event, [sundayRegular.id])),
  ];

  const sundayEvent = makeEvent({
    id: 'sunday-today',
    title: 'Sunday School',
    seriesId: SUNDAY,
    startAt: new Date(2026, 1, 15, 9, 0),
    endAt: new Date(2026, 1, 15, 10, 30),
  });

  it('does not surface a perfect Sunday attender on the Friday roster', () => {
    const view = roster({ students, history: snapshots });

    expect(ids(predicted(view))).toEqual([fridayRegular.id]);
    expect(ids(waiting(view))).toEqual([sundayRegular.id]);
    expect(waiting(view)[0]!.recentHits).toBe(0);
  });

  it('does not surface a perfect Friday attender on the Sunday roster', () => {
    const view = roster({ event: sundayEvent, students, history: snapshots });

    expect(ids(predicted(view))).toEqual([sundayRegular.id]);
    expect(ids(waiting(view))).toEqual([fridayRegular.id]);
    expect(waiting(view)[0]!.recentHits).toBe(0);
  });

  it('counts only same-series instances toward the history window', () => {
    const view = roster({ students, history: snapshots });
    expect(view.counts.historyWindow).toBe(3);
  });
});

describe('buildRoster: the history window', () => {
  it('never counts the event being checked into as its own history', () => {
    const student = makeStudent({ id: 'eager' });
    // The only snapshot is tonight's own — which must leave nothing to predict from.
    const view = roster({ students: [student], history: [makeSnapshot(tonight, [student.id])] });

    expect(view.counts.historyWindow).toBe(0);
    expect(predicted(view)).toEqual([]);
    expect(ids(waiting(view))).toEqual([student.id]);
  });

  it('excludes cancelled past instances from the window', () => {
    const [older, newest] = pastFridays(2);
    const stormNight = makeEvent({ ...newest!, status: 'cancelled' });

    const onlyCameToTheCancelledOne = makeStudent({ id: 'snowed-in', lastName: 'Snow' });
    const cameToTheRealOne = makeStudent({ id: 'showed-up', lastName: 'Ames' });

    const view = roster({
      students: [onlyCameToTheCancelledOne, cameToTheRealOne],
      history: [
        makeSnapshot(stormNight, [onlyCameToTheCancelledOne.id]),
        makeSnapshot(older!, [cameToTheRealOne.id]),
      ],
    });

    // One usable instance left, so the threshold clamps to 1.
    expect(view.counts.historyWindow).toBe(1);
    expect(ids(predicted(view))).toEqual([cameToTheRealOne.id]);
    expect(ids(waiting(view))).toEqual([onlyCameToTheCancelledOne.id]);
  });

  it('does not let a week nobody attended demote a regular out of Recent', () => {
    const fridays = pastFridays(4); // oldest first: -4 … -1
    const regular = makeStudent({ id: 'every-week' });

    const view = roster({
      students: [regular],
      history: [
        held(fridays[0]!, [regular.id]),
        held(fridays[1]!, [regular.id]),
        held(fridays[2]!, [regular.id]),
        // Last week was called off, and nobody marked it.
        makeSnapshot(fridays[3]!, []),
      ],
      settings: makeSettings({ predictiveMinAttended: 3, predictiveOfLastN: 3 }),
    });

    // Perfect attendance at the three Fridays that happened. Counting the storm
    // night as an instance would make this "3 of 3" unreachable for everybody in
    // the ministry at once — the Recent list would simply empty out.
    expect(view.counts.historyWindow).toBe(3);
    expect(predicted(view)[0]).toMatchObject({ student: regular, recentHits: 3 });
  });

  it('looks only at the most recent predictiveOfLastN instances', () => {
    const fridays = pastFridays(5); // oldest first: -5, -4, -3, -2, -1
    const lapsed = makeStudent({ id: 'lapsed', lastName: 'Lapsed' });
    const current = makeStudent({ id: 'current', lastName: 'Current' });

    const view = roster({
      students: [lapsed, current],
      history: fridays.map((event, index) =>
        // `lapsed` was a regular two months ago; `current` comes every week now.
        makeSnapshot(event, index < 2 ? [lapsed.id, current.id] : [current.id]),
      ),
    });

    expect(view.counts.historyWindow).toBe(3);
    expect(ids(predicted(view))).toEqual([current.id]);
    expect(waiting(view)[0]).toMatchObject({ student: lapsed, recentHits: 0 });
  });
});

describe('buildRoster: threshold clamping on a young series', () => {
  it('surfaces a student from the single instance that has happened', () => {
    const [onlyFriday] = pastFridays(1);
    const student = makeStudent({ id: 'pioneer' });

    const view = roster({
      students: [student],
      history: [makeSnapshot(onlyFriday!, [student.id])],
      settings: makeSettings({ predictiveMinAttended: 2, predictiveOfLastN: 3 }),
    });

    expect(view.counts.historyWindow).toBe(1);
    expect(ids(predicted(view))).toEqual([student.id]);
  });

  it('still excludes a student who missed that single instance', () => {
    const [onlyFriday] = pastFridays(1);
    const student = makeStudent({ id: 'absent' });

    const view = roster({ students: [student], history: [held(onlyFriday!)] });

    expect(predicted(view)).toEqual([]);
    expect(ids(waiting(view))).toEqual([student.id]);
  });

  it('predicts nobody when the series has no history at all', () => {
    const student = makeStudent({ id: 'brand-new' });
    const view = roster({ students: [student], history: [] });

    expect(view.counts.historyWindow).toBe(0);
    expect(predicted(view)).toEqual([]);
    expect(ids(waiting(view))).toEqual([student.id]);
  });
});

describe('buildRoster: custom thresholds', () => {
  it('honours a 3-of-5 configuration', () => {
    const fridays = pastFridays(5);
    const three = makeStudent({ id: 'three', lastName: 'Three' });
    const two = makeStudent({ id: 'two', lastName: 'Two' });

    const view = roster({
      students: [three, two],
      history: fridays.map((event, index) => {
        const present = [REGULAR];
        if (index >= 2) present.push(three.id); // the 3 newest
        if (index >= 3) present.push(two.id); //   the 2 newest
        return makeSnapshot(event, present);
      }),
      settings: makeSettings({ predictiveMinAttended: 3, predictiveOfLastN: 5 }),
    });

    expect(view.counts.historyWindow).toBe(5);
    expect(ids(predicted(view))).toEqual([three.id]);
    expect(ids(waiting(view))).toEqual([two.id]);
  });

  it('honours a 1-of-2 configuration, window and all', () => {
    const fridays = pastFridays(3); // -3, -2, -1
    const showedUpLastWeek = makeStudent({ id: 'recent-one', lastName: 'Ames' });
    const showedUpLongAgo = makeStudent({ id: 'stale-one', lastName: 'Zane' });

    const view = roster({
      students: [showedUpLastWeek, showedUpLongAgo],
      history: [
        held(fridays[0]!, [showedUpLongAgo.id]), // outside the 2-week window
        held(fridays[1]!),
        held(fridays[2]!, [showedUpLastWeek.id]),
      ],
      settings: makeSettings({ predictiveMinAttended: 1, predictiveOfLastN: 2 }),
    });

    expect(view.counts.historyWindow).toBe(2);
    expect(ids(predicted(view))).toEqual([showedUpLastWeek.id]);
    expect(ids(waiting(view))).toEqual([showedUpLongAgo.id]);
  });
});

describe('buildRoster: reading the past once', () => {
  const [older, newer] = pastFridays(2);

  it('does not read the registers again for a keystroke, and does for new ones', () => {
    const ada = makeStudent({ id: 'ada', firstName: 'Ada', lastName: 'Lee' });
    const history = [held(older!, ['ada']), held(newer!, ['ada'])];
    const reads = history.map((snapshot) =>
      vi.spyOn(snapshot.presentStudentIds as Set<string>, Symbol.iterator),
    );
    const counted = () => reads.reduce((sum, read) => sum + read.mock.calls.length, 0);

    const first = roster({ students: [ada], history });
    const once = counted();
    const typed = roster({ students: [ada], history, filters: { query: 'ada' } });
    expect(counted()).toBe(once);
    expect(typed.entries[0]).toMatchObject({ recentHits: 2, hasParticipated: true });
    expect(typed.counts.participationWindow).toBe(first.counts.participationWindow);

    // Another night's list, and a history that has moved on, are other questions.
    const sunday = makeEvent({ id: 'sunday', seriesId: SUNDAY });
    expect(roster({ event: sunday, students: [ada], history }).entries[0]!.recentHits).toBe(0);
    const moved = [held(older!, ['ada']), held(newer!)];
    expect(roster({ students: [ada], history: moved }).entries[0]!.recentHits).toBe(1);
    const narrow = makeSettings({ predictiveOfLastN: 1 });
    expect(roster({ students: [ada], history, settings: narrow }).entries[0]!.recentHits).toBe(1);
  });
});

/* -------------------------------------------------------------------------- */
/* buildRoster — eligibility                                                   */
/* -------------------------------------------------------------------------- */

describe('buildRoster: recurring eligibility', () => {
  it('excludes inactive students', () => {
    const active = makeStudent({ id: 'active', lastName: 'Active' });
    const inactive = makeStudent({ id: 'inactive', lastName: 'Gone', status: 'inactive' });

    const view = roster({ students: [active, inactive] });

    expect(ids(waiting(view))).toEqual([active.id]);
    expect(view.counts.eligible).toBe(1);
  });

  it('keeps an inactive student who is already checked in, so a mistake can be undone', () => {
    const inactive = makeStudent({ id: 'inactive', status: 'inactive' });
    const view = roster({
      students: [inactive],
      attendance: [makeAttendance({ studentId: inactive.id, eventId: tonight.id })],
    });

    expect(ids(arrived(view))).toEqual([inactive.id]);
    expect(view.counts).toMatchObject({ present: 1, eligible: 1, absent: 0 });
  });
});

describe('buildRoster: one-off events', () => {
  const retreat = makeOneOff({ id: 'retreat', title: 'Winter Retreat', requiresRsvp: true });

  const yes = makeStudent({ id: 'yes', lastName: 'Ames' });
  const maybe = makeStudent({ id: 'maybe', lastName: 'Brook' });
  const no = makeStudent({ id: 'no', lastName: 'Crane' });
  const silent = makeStudent({ id: 'silent', lastName: 'Doyle' });

  const rsvps = [
    makeRsvp({ studentId: yes.id, eventId: retreat.id, status: 'yes' }),
    makeRsvp({ studentId: maybe.id, eventId: retreat.id, status: 'maybe' }),
    makeRsvp({ studentId: no.id, eventId: retreat.id, status: 'no' }),
  ];

  it('restricts the roster to students who did not decline', () => {
    const view = roster({ event: retreat, students: [yes, maybe, no, silent], rsvps });

    expect(ids(waiting(view))).toEqual([yes.id, maybe.id]);
    expect(view.counts.eligible).toBe(2);
  });

  it('includes a student who turned up despite having no RSVP, once checked in', () => {
    const view = roster({
      event: retreat,
      students: [yes, silent],
      rsvps,
      attendance: [makeAttendance({ studentId: silent.id, eventId: retreat.id })],
    });

    expect(ids(arrived(view))).toEqual([silent.id]);
    expect(ids(waiting(view))).toEqual([yes.id]);
    expect(view.counts).toMatchObject({ present: 1, eligible: 2 });
  });

  it('knows who is still to get on the bus', () => {
    const view = roster({
      event: retreat,
      students: [yes, maybe, no],
      rsvps,
      attendance: [makeAttendance({ studentId: yes.id, eventId: retreat.id })],
      filters: { focus: 'toCome' },
    });

    expect(ids(view.entries)).toEqual([maybe.id]);
    expect(view.counts).toMatchObject({ eligible: 2, toCome: 1, present: 1 });
  });

  it('includes a student who declined but was checked in anyway', () => {
    const view = roster({
      event: retreat,
      students: [no],
      rsvps,
      attendance: [makeAttendance({ studentId: no.id, eventId: retreat.id })],
    });

    expect(ids(arrived(view))).toEqual([no.id]);
    expect(arrived(view)[0]!.rsvp?.status).toBe('no');
  });

  it('attaches the RSVP to the row, and raises no warning for the trip itself', () => {
    const view = roster({ event: retreat, students: [yes], rsvps });

    expect(waiting(view)[0]!.rsvp?.studentId).toBe(yes.id);
    expect(waiting(view)[0]!.warnings).toEqual([]);
  });

  it('predicts nothing on its own — a one-off has no history', () => {
    const view = roster({
      event: retreat,
      students: [yes],
      rsvps,
      history: pastFridays(3).map((event) => makeSnapshot(event, [yes.id])),
    });

    expect(view.counts.historyWindow).toBe(0);
    expect(predicted(view)).toEqual([]);
  });

  /*
   * The two roster rules on a trip are independent, and this is where that
   * shows: the RSVP list says who may be on the coach, and the borrowed
   * gathering says which of them a counselor should expect at the door.
   */
  it('marks the borrowed gathering’s regulars, without letting them past the RSVP list', () => {
    const view = roster({
      event: makeOneOff({ ...retreat, predictFromChain: FRIDAY }),
      students: [yes, maybe, silent],
      rsvps,
      history: pastFridays(3).map((event) => makeSnapshot(event, [yes.id, silent.id])),
      settings: makeSettings({ predictiveOfLastN: 3, predictiveMinAttended: 2 }),
    });

    expect(view.counts.historyWindow).toBe(3);
    // `silent` is a Friday regular and did not RSVP, so the prediction says
    // nothing about them: they are not on the trip at all.
    expect(ids(predicted(view))).toEqual([yes.id]);
    expect(view.counts.eligible).toBe(2);
  });
});

/* -------------------------------------------------------------------------- */
/* buildRoster — search                                                        */
/* -------------------------------------------------------------------------- */

describe('buildRoster: search', () => {
  const marcus = makeStudent({ id: 'marcus', firstName: 'Marcus', lastName: 'Lee' });
  const ana = makeStudent({ id: 'ana', firstName: 'Ana', lastName: 'Martinez' });
  const jose = makeStudent({ id: 'jose', firstName: 'José', lastName: 'García' });
  const students = [marcus, ana, jose];

  // Marcus is a regular; without a query the Recent filter is all he needs.
  const [weekC, weekB, weekA] = pastFridays(3);
  const history = [
    held(weekA!, [marcus.id]),
    held(weekB!, [marcus.id]),
    held(weekC!),
  ];

  it('is not "filtered" for an empty or whitespace query', () => {
    expect(roster({ students }).isFiltered).toBe(false);
    expect(roster({ students, filters: { query: '' } }).isFiltered).toBe(false);
    expect(roster({ students, filters: { query: '   ' } }).isFiltered).toBe(false);
  });

  it('matches on first name', () => {
    const view = roster({ students, filters: { query: 'marcus' } });
    expect(view.isFiltered).toBe(true);
    expect(ids(view.entries)).toEqual([marcus.id]);
  });

  it('matches on last name', () => {
    expect(ids(roster({ students, filters: { query: 'martinez' } }).entries)).toEqual([ana.id]);
  });

  it('matches a two-letter prefix against either name part', () => {
    expect(ids(roster({ students, filters: { query: 'ma' } }).entries)).toEqual([
      marcus.id,
      ana.id,
    ]);
    expect(ids(roster({ students, filters: { query: 'le' } }).entries)).toEqual([marcus.id]);
    expect(ids(roster({ students, filters: { query: 'jo' } }).entries)).toEqual([jose.id]);
  });

  /**
   * A search is a lookup, not a browse. Leaving the Recent filter switched on
   * would mean typing a visitor's name and being told nobody by that name is on
   * the roster — the one moment the screen must not lie about who exists.
   */
  it('stands the Recent filter down while a query is active', () => {
    const unfiltered = roster({ students, history, filters: { focus: 'recent' } });
    expect(unfiltered.focus).toBe('recent');
    expect(ids(unfiltered.entries)).toEqual([marcus.id]);

    const filtered = roster({ students, history, filters: { focus: 'recent', query: 'ana' } });
    expect(filtered.focus).toBe('all');
    expect(ids(filtered.entries)).toEqual([ana.id]);
  });

  it('keeps the header counts describing the whole roster, not the search result', () => {
    const attendance = [makeAttendance({ studentId: ana.id, eventId: tonight.id })];
    const unfiltered = roster({ students, history, attendance });
    const filtered = roster({ students, history, attendance, filters: { query: 'marcus' } });

    expect(unfiltered.counts).toMatchObject({ present: 1, eligible: 3, absent: 2 });
    // Ana is checked in but does not match "marcus" — the tally must not move.
    expect(filtered.counts).toMatchObject({ present: 1, eligible: 3, absent: 2 });
    expect(arrived(filtered)).toEqual([]);
  });

  it('returns an empty list but intact counts when nothing matches', () => {
    const view = roster({ students, history, filters: { query: 'zzz' } });

    expect(view.entries).toEqual([]);
    expect(view.counts.eligible).toBe(3);
  });
});

/* -------------------------------------------------------------------------- */
/* buildRoster — scoping filters                                               */
/* -------------------------------------------------------------------------- */

describe('buildRoster: scoping filters', () => {
  const eighthA = makeStudent({ id: 'eighth-a', lastName: 'Brook', grade: 8 });
  const ninthA = makeStudent({ id: 'ninth-a', lastName: 'Crane', grade: 9 });
  const eighthB = makeStudent({ id: 'eighth-b', lastName: 'Doyle', grade: 8 });

  const students = [eighthA, ninthA, eighthB];

  it('takes the whole ministry when nothing narrows it', () => {
    expect(roster({ students }).counts.eligible).toBe(3);
  });

  it('filters by grade', () => {
    const view = roster({ students, filters: { grades: [8] } });
    expect(ids(waiting(view))).toEqual([eighthA.id, eighthB.id]);
  });

  it('takes the union of several grades, and every grade for an empty list', () => {
    const tenth = makeStudent({ id: 'tenth', lastName: 'Eaves', grade: 10 });
    const roll = [...students, tenth];

    expect(ids(waiting(roster({ students: roll, filters: { grades: [8, 9] } })))).toEqual([
      eighthA.id,
      ninthA.id,
      eighthB.id,
    ]);
    expect(roster({ students: roll, filters: { grades: [] } }).counts.eligible).toBe(4);
  });

  it('leaves out somebody Planning Center holds no grade for', () => {
    // An adult on a hand-picked roster: no grade and no graduation year
    // upstream, so nobody holds one. Narrowing to 6th graders must not hand a
    // counselor the ministry's volunteers — or, now, its nursery.
    const volunteer = makeStudent({ id: 'volunteer', lastName: 'Wan', grade: null });
    const sixth = makeStudent({ id: 'sixth', lastName: 'Abara', grade: 6 });
    const view = roster({ students: [volunteer, sixth], filters: { grades: [6] } });

    expect(ids(waiting(view))).toEqual([sixth.id]);
  });

  it('filters to incomplete profiles only', () => {
    const missing = makeStudent({ id: 'missing', lastName: 'Nolan', profileComplete: false });
    const view = roster({ students: [...students, missing], filters: { incompleteOnly: true } });

    expect(ids(waiting(view))).toEqual([missing.id]);
    expect(view.counts.eligible).toBe(1);
  });
});

/* -------------------------------------------------------------------------- */
/* buildRoster — ordering                                                      */
/* -------------------------------------------------------------------------- */

describe('buildRoster: ordering', () => {
  it('sorts Recent by hits descending, then by name', () => {
    const fridays = pastFridays(3);
    const perfect = makeStudent({ id: 'perfect', firstName: 'Ada', lastName: 'Abbott' });
    const twoLate = makeStudent({ id: 'two-z', firstName: 'Ben', lastName: 'Zimmer' });
    const twoEarly = makeStudent({ id: 'two-b', firstName: 'Cara', lastName: 'Baker' });

    const view = roster({
      students: [twoLate, perfect, twoEarly],
      history: [
        makeSnapshot(fridays[0]!, [perfect.id]),
        makeSnapshot(fridays[1]!, [perfect.id, twoLate.id, twoEarly.id]),
        makeSnapshot(fridays[2]!, [perfect.id, twoLate.id, twoEarly.id]),
      ],
    });

    // Given-name order: Ada, then Ben, then Cara.
    expect(ids(predicted(view))).toEqual([perfect.id, twoLate.id, twoEarly.id]);
    expect(predicted(view).map((entry) => entry.recentHits)).toEqual([3, 2, 2]);
  });

  // Given name first, surname only to break a tie — the key the row prints
  // first, so a counselor can scan the column by the word they are looking at.
  it('sorts the list by name, whatever the focus', () => {
    const students = [
      makeStudent({ id: 'c', firstName: 'Zoe', lastName: 'Crane' }),
      makeStudent({ id: 'a', firstName: 'Zoe', lastName: 'Ames' }),
      makeStudent({ id: 'b', firstName: 'Abe', lastName: 'Brook' }),
    ];
    const attendance = [makeAttendance({ studentId: 'c', eventId: tonight.id })];

    expect(ids(roster({ students }).entries)).toEqual(['b', 'a', 'c']);
    expect(ids(roster({ students, attendance }).entries)).toEqual(['b', 'a', 'c']);
    expect(
      ids(roster({ students, attendance, filters: { focus: 'checkedIn' } }).entries),
    ).toEqual(['c']);
  });

  /**
   * The whole point of the rewrite. Two counselors working the same queue used
   * to watch rows jump between blocks under their thumbs; a student's place in
   * the list now depends on their name and on nothing else.
   */
  it('does not move a student when they are checked in', () => {
    const first = makeStudent({ id: 'first', lastName: 'Ames' });
    const second = makeStudent({ id: 'second', lastName: 'Brook' });
    const third = makeStudent({ id: 'third', lastName: 'Crane' });
    const students = [first, second, third];

    const before = roster({ students });
    const after = roster({
      students,
      attendance: [
        makeAttendance({ studentId: second.id, checkedInAt: new Date(NOW.getTime() + 60_000) }),
      ],
    });

    expect(ids(after.entries)).toEqual(ids(before.entries));
    expect(after.counts).toMatchObject({ present: 1, eligible: 3, absent: 2 });
  });

  it('keeps a checked-in regular exactly where they were, prediction intact', () => {
    const fridays = pastFridays(3);
    const regular = makeStudent({ id: 'regular' });

    const view = roster({
      students: [regular],
      history: fridays.map((event) => makeSnapshot(event, [regular.id])),
      attendance: [makeAttendance({ studentId: regular.id, eventId: tonight.id })],
      filters: { focus: 'recent' },
    });

    // Still on the Recent list, now with a tick against their name.
    expect(ids(view.entries)).toEqual([regular.id]);
    expect(view.entries[0]!.isRecent).toBe(true);
    expect(view.entries[0]!.attendance).not.toBeNull();
    // The prediction is still reported, for the row's "3 of 3" hint.
    expect(view.entries[0]!.recentHits).toBe(3);
  });
});

/* -------------------------------------------------------------------------- */
/* buildRoster — focus                                                         */
/* -------------------------------------------------------------------------- */

describe('buildRoster: focus', () => {
  const fridays = pastFridays(3);
  const regular = makeStudent({ id: 'regular', lastName: 'Ames' });
  const stranger = makeStudent({ id: 'stranger', lastName: 'Brook' });
  const visitor = makeStudent({ id: 'visitor', lastName: 'Crane' });
  const students = [regular, stranger, visitor];
  const history = fridays.map((event) => held(event, [regular.id]));

  /** The visitor walked in and was quick-added; nobody predicted them. */
  const attendance = [makeAttendance({ studentId: visitor.id, eventId: tonight.id })];

  it('shows everyone by default', () => {
    const view = roster({ students, history, attendance });

    expect(view.focus).toBe('all');
    expect(ids(view.entries)).toEqual([regular.id, stranger.id, visitor.id]);
  });

  /**
   * A student who is on screen has to stay on screen. Hiding the visitor the
   * moment they were checked in would leave a mistaken tap with no way back,
   * and would make a quick-add look like it had failed.
   */
  it('keeps checked-in students on the Recent list even when unpredicted', () => {
    const view = roster({ students, history, attendance, filters: { focus: 'recent' } });

    expect(view.focus).toBe('recent');
    expect(ids(view.entries)).toEqual([regular.id, visitor.id]);
  });

  /**
   * The undo case, and the reason `pinned` exists.
   *
   * An undo is nearly always a mis-tap being corrected. Dropping the row the
   * moment the check-in went away sent the counselor hunting through filters
   * for the student standing in front of them.
   */
  it('keeps a student on Recent once checked in, even after the undo', () => {
    const view = roster({
      students,
      history,
      attendance: [],
      pinned: new Set([visitor.id]),
      filters: { focus: 'recent' },
    });

    expect(ids(view.entries)).toEqual([regular.id, visitor.id]);
    // Still not here, and still not a regular — only still on screen.
    expect(view.entries[1]).toMatchObject({ isRecent: false, attendance: null });
    expect(view.counts).toMatchObject({ present: 0, recent: 1 });
  });

  /**
   * The three numbers a counselor can check against the room.
   *
   * `recent` is the prediction's own count and stops at it, so printed over a
   * list that also holds a visitor it is one short: 26 over 27 rows, with 16
   * still to come and 11 here.
   */
  it('counts the Regulars list as its two halves, whoever is on it', () => {
    const undone = makeStudent({ id: 'undone', lastName: 'Dale' });
    const view = roster({
      students: [...students, undone],
      history,
      attendance,
      pinned: new Set([visitor.id, undone.id]),
      filters: { focus: 'recent' },
    });

    expect(view.base).toBe('recent');
    expect(view.counts).toMatchObject({ recent: 1, regulars: 3, toCome: 2, present: 1 });
    expect(view.entries).toHaveLength(view.counts.regulars);
  });

  it('lists who is to come, and keeps whoever arrives while it is on screen', () => {
    const toCome = (kept: readonly string[]) =>
      roster({
        students,
        history,
        attendance,
        kept: new Set(kept),
        filters: { focus: 'toCome' },
      });

    expect(ids(toCome([]).entries)).toEqual([regular.id]);
    expect(ids(toCome([regular.id, visitor.id]).entries)).toEqual([regular.id, visitor.id]);
    // The tab goes on counting who is missing, not the rows held green.
    expect(toCome([regular.id, visitor.id]).counts.toCome).toBe(toCome([]).counts.toCome);
  });

  it('keeps a row on Here after its check-in is undone', () => {
    const view = roster({
      students,
      history,
      attendance: [],
      kept: new Set([visitor.id]),
      filters: { focus: 'checkedIn' },
    });
    expect(ids(view.entries)).toEqual([visitor.id]);
    expect(view.entries[0]!.attendance).toBeNull();
    expect(view.counts.present).toBe(0);
  });

  it('searches everybody from a list of who is here', () => {
    // Otherwise a child who has just walked up is "No match", and gets added
    // to the church's records a second time.
    const nursery = { ...tonight, requiresCheckOut: true };
    for (const [event, focus] of [
      [tonight, 'checkedIn'],
      [nursery, 'inRoom'],
      [nursery, 'checkedOut'],
    ] as const) {
      const view = roster({ event, students, history, filters: { focus, query: 'brook' } });
      expect(view.focus).toBe('all');
      expect(ids(view.entries)).toEqual([stranger.id]);
    }
  });

  it('stays on the regulars for a grade that has none', () => {
    const view = roster({
      students: [{ ...regular, grade: 8 }, { ...stranger, grade: 6 }],
      history,
      filters: { focus: 'recent', grades: [6] },
    });

    expect(view.focus).toBe('recent');
    expect(view.base).toBe('recent');
    expect(view.entries).toEqual([]);
    expect(view.counts).toMatchObject({ regulars: 0, toCome: 0, eligible: 1 });
  });

  it('has nobody to wait for where nobody is expected', () => {
    const view = roster({ students, filters: { focus: 'toCome' } });

    expect(view.base).toBe('all');
    expect(view.focus).toBe('all');
    expect(view.counts.toCome).toBeNull();
  });

  it('stands To come down for a search, which reaches everybody', () => {
    const view = roster({
      students,
      history,
      filters: { focus: 'toCome', query: 'brook' },
    });

    expect(view.focus).toBe('all');
    expect(ids(view.entries)).toEqual([stranger.id]);
  });

  it('drops a pinned student from Checked in, which is about right now', () => {
    const view = roster({
      students,
      history,
      attendance: [],
      pinned: new Set([visitor.id]),
      filters: { focus: 'checkedIn' },
    });

    expect(ids(view.entries)).toEqual([]);
  });

  /**
   * Eligibility has the same trapdoor: a student who is only on this roster
   * because somebody checked them in — a declined RSVP, a lapsed profile —
   * leaves it entirely on the undo, taking the way back with them.
   */
  it('keeps a pinned student who is otherwise ineligible', () => {
    const trip = makeOneOff({ id: 'retreat', requiresRsvp: true });
    const declined = makeStudent({ id: 'declined', lastName: 'Dale' });

    const view = roster({
      event: trip,
      students: [declined],
      rsvps: [makeRsvp({ studentId: declined.id, eventId: trip.id, status: 'no' })],
      pinned: new Set([declined.id]),
    });

    expect(ids(view.entries)).toEqual([declined.id]);
    expect(view.counts).toMatchObject({ eligible: 1, present: 0, absent: 1 });
  });

  it('ignores a pinned student who is not on this roster at all', () => {
    const view = roster({ students, history, pinned: new Set(['someone-else']) });

    expect(ids(view.entries)).toEqual([regular.id, stranger.id, visitor.id]);
  });

  it('narrows to the students who are actually here', () => {
    const view = roster({ students, history, attendance, filters: { focus: 'checkedIn' } });

    expect(view.focus).toBe('checkedIn');
    expect(ids(view.entries)).toEqual([visitor.id]);
  });

  it('counts the regulars regardless of the focus applied, or the query', () => {
    expect(roster({ students, history }).counts.recent).toBe(1);
    expect(roster({ students, history, filters: { focus: 'checkedIn' } }).counts.recent).toBe(1);
    expect(roster({ students, history, filters: { query: 'zzz' } }).counts.recent).toBe(1);
  });

  it('falls back to the whole roster when the prediction has nobody to offer', () => {
    const view = roster({ students, filters: { focus: 'recent' } });

    expect(view.counts.recent).toBe(0);
    expect(view.focus).toBe('all');
    expect(ids(view.entries)).toEqual([regular.id, stranger.id, visitor.id]);
  });
});

/* -------------------------------------------------------------------------- */
/* buildRoster — participation                                                 */
/* -------------------------------------------------------------------------- */

/**
 * "Show all 129 students" is the whole church's teenagers, not this gathering's.
 *
 * On a roster synced from Planning Center the eligible count is every young
 * person the church has a record of, and most of them have never walked into
 * anything. Participation is the middle rung that makes the way out of a filter
 * useful: the forty who come, rather than the four hundred who could.
 *
 * The window is wider than the prediction's on purpose — a student who came
 * every week until Christmas is still one of this gathering's students in
 * February, even though nothing would call them recent.
 */
describe('buildRoster: participation', () => {
  const fridays = pastFridays(6);
  const regular = makeStudent({ id: 'regular', lastName: 'Ames' });
  const lapsed = makeStudent({ id: 'lapsed', lastName: 'Brook' });
  const stranger = makeStudent({ id: 'stranger', lastName: 'Crane' });
  const students = [regular, lapsed, stranger];

  /** Six Fridays: the regular at all of them, the lapsed student at the first. */
  const history = fridays.map((friday, index) =>
    held(friday, index === 0 ? [regular.id, lapsed.id] : [regular.id]),
  );

  it('counts everyone the gathering has seen, not only the regulars', () => {
    const view = roster({ students, history });

    expect(view.participationSource).toBe('gathering');
    expect(view.counts).toMatchObject({
      eligible: 3,
      recent: 1,
      participated: 2,
      // The prediction reads three Fridays; participation reads all six.
      historyWindow: 3,
      participationWindow: 6,
    });
  });

  it('narrows to the students who have been here before', () => {
    const view = roster({ students, history, filters: { focus: 'participated' } });

    expect(view.focus).toBe('participated');
    expect(ids(view.entries)).toEqual([regular.id, lapsed.id]);
  });

  /**
   * The middle rung of the ladder. A stood-down Recent used to land on the whole
   * ministry, which is the list this feature exists to stop showing.
   */
  it('stands Recent down onto Participated rather than onto everybody', () => {
    // Nobody clears the threshold: one Friday each, out of a window of three.
    const sparse = [
      held(fridays[3]!, [regular.id]),
      held(fridays[4]!, [lapsed.id]),
      held(fridays[5]!, []),
    ];
    const view = roster({ students, history: sparse, filters: { focus: 'recent' } });

    expect(view.counts).toMatchObject({ recent: 0, participated: 2 });
    expect(view.focus).toBe('participated');
    expect(ids(view.entries)).toEqual([regular.id, lapsed.id]);
  });

  it('reaches the whole roster from Participated, and no sooner', () => {
    const view = roster({ students, history, filters: { focus: 'all' } });

    expect(ids(view.entries)).toEqual([regular.id, lapsed.id, stranger.id]);
  });

  /**
   * A search is a direct lookup: the student at the door may well be one this
   * gathering has never seen, and a search box that cannot find them is worse
   * than a long list.
   */
  it('stands the filter down while a search is running', () => {
    const view = roster({ students, history, filters: { focus: 'participated', query: 'crane' } });

    expect(view.focus).toBe('all');
    expect(ids(view.entries)).toEqual([stranger.id]);
  });

  /** A filter that selects the whole roster is a chip that lies about itself. */
  it('stands the filter down when everybody has been here', () => {
    const view = roster({
      students: [regular, lapsed],
      history,
      filters: { focus: 'participated' },
    });

    expect(view.counts).toMatchObject({ eligible: 2, participated: 2 });
    expect(view.focus).toBe('all');
  });

  /**
   * Same reasoning as the Recent focus: a visitor quick-added at the door is one
   * of this gathering's students as of tonight, and hiding them behind a filter
   * a counselor did not touch would make the quick-add look like it failed.
   */
  it('treats being here as having been here', () => {
    const view = roster({
      students,
      history,
      attendance: [makeAttendance({ studentId: stranger.id, eventId: tonight.id })],
      filters: { focus: 'participated' },
    });

    expect(view.counts.participated).toBe(3);
    // ...which is now everybody, so the filter stands itself down.
    expect(view.focus).toBe('all');
    expect(view.entries.map((entry) => entry.hasParticipated)).toEqual([true, true, true]);
  });

  it('keeps a pinned student on the list once the check-in is undone', () => {
    const view = roster({
      students,
      history,
      pinned: new Set([stranger.id]),
      filters: { focus: 'participated' },
    });

    expect(ids(view.entries)).toEqual([regular.id, lapsed.id, stranger.id]);
    // On screen, but never counted as one of the gathering's own.
    expect(view.counts.participated).toBe(2);
  });

  /**
   * Series isolation, again. Sunday's crowd are strangers to Friday however
   * faithfully they turn up on Sundays.
   */
  it('never borrows participation from another gathering', () => {
    const sundays = pastSundays(4).map((sunday) => held(sunday, [stranger.id]));
    const view = roster({ students, history: [...history, ...sundays] });

    expect(view.counts.participated).toBe(2);
    expect(view.counts.participationWindow).toBe(6);
  });
});

/* -------------------------------------------------------------------------- */
/* buildRoster — participation ages out                                        */
/* -------------------------------------------------------------------------- */

/**
 * A ministry turns over.
 *
 * "Everyone who has ever been here" is, after a few years, everyone the church
 * has ever met — the same useless list the filter exists to replace, arrived at
 * the long way round. The students who filled the room two years ago have
 * graduated; a roster that still counts them is not describing tonight.
 */
describe('buildRoster: participation ages out', () => {
  const graduated = makeStudent({ id: 'graduated', lastName: 'Ames' });
  const current = makeStudent({ id: 'current', lastName: 'Brook' });
  const students = [graduated, current];

  /** A Friday from two years ago, and one from last month. */
  const longAgo = makeWeeklyEvents({
    count: 1,
    seriesId: FRIDAY,
    endingBefore: new Date(NOW.getTime() - 730 * 86_400_000),
  })[0]!;
  const lastMonth = makeWeeklyEvents({
    count: 1,
    seriesId: FRIDAY,
    endingBefore: new Date(NOW.getTime() - 30 * 86_400_000),
  })[0]!;

  it('ignores gatherings more than a year before this one', () => {
    const view = roster({
      students,
      history: [held(longAgo, [graduated.id]), held(lastMonth, [current.id])],
      filters: { focus: 'participated' },
    });

    // One Friday in the window, not two.
    expect(view.counts).toMatchObject({ participated: 1, participationWindow: 1 });
    expect(ids(view.entries)).toEqual([current.id]);
  });

  /**
   * Measured from the gathering, not from the clock: back-filling a register
   * asks who belonged to the room *that* night.
   */
  it('measures the year from the event being checked into', () => {
    const backfill = makeEvent({
      id: 'backfill',
      seriesId: FRIDAY,
      startAt: new Date(longAgo.startAt.getTime() + 7 * 86_400_000),
    });
    const view = roster({
      event: backfill,
      students,
      history: [held(longAgo, [graduated.id]), held(lastMonth, [current.id])],
      filters: { focus: 'participated' },
    });

    // The old Friday is a week back from this one; last month's is in the future.
    expect(view.counts.participationWindow).toBe(1);
    expect(ids(view.entries)).toEqual([graduated.id]);
  });

  /** The fallback ages out on the same year, off the student's own record. */
  it('ignores a student last seen more than a year ago', () => {
    const trip = makeOneOff({ id: 'retreat' });
    const view = roster({
      event: trip,
      students: [
        makeStudent({ id: 'lapsed', lastAttendedAt: new Date(NOW.getTime() - 400 * 86_400_000) }),
        makeStudent({ id: 'recent', lastAttendedAt: new Date(NOW.getTime() - 60 * 86_400_000) }),
      ],
      filters: { focus: 'participated' },
    });

    expect(view.counts.participated).toBe(1);
    expect(ids(view.entries)).toEqual(['recent']);
  });
});

/* -------------------------------------------------------------------------- */
/* buildRoster — participation on events with no history to read               */
/* -------------------------------------------------------------------------- */

describe('buildRoster: participation without a gathering', () => {
  const been = makeStudent({ id: 'been', lastName: 'Ames', lastAttendedAt: NOW });
  const never = makeStudent({ id: 'never', lastName: 'Brook' });
  const students = [been, never];

  /**
   * A retreat is not the latest instance of anything, so there is no gathering
   * history to read. The whole ministry is still the wrong answer, and the
   * student's own record is a weaker but honest one — which is why the source is
   * published rather than left for the screen to guess.
   */
  it('falls back to whether the student has ever checked in', () => {
    const trip = makeOneOff({ id: 'retreat' });
    const view = roster({ event: trip, students, filters: { focus: 'participated' } });

    expect(view.participationSource).toBe('ever');
    expect(view.counts).toMatchObject({ participated: 1, participationWindow: 0 });
    expect(ids(view.entries)).toEqual([been.id]);
  });

  /** Same fallback the first time a new weekly gathering meets. */
  it('uses it for a gathering with no instances behind it yet', () => {
    const view = roster({ students, filters: { focus: 'participated' } });

    expect(view.participationSource).toBe('ever');
    expect(ids(view.entries)).toEqual([been.id]);
  });

  /**
   * But it is not where that first night opens. The children a new program is
   * for have been to nothing yet, so the fallback lists everybody except them.
   */
  it('opens a new weekly gathering on the whole roster, not on who has been elsewhere', () => {
    const view = roster({ students, filters: { focus: 'recent' } });

    expect(view.focus).toBe('all');
    expect(view.entries).toHaveLength(students.length);
  });

  it('still opens a one-off with no gathering behind it on who has been before', () => {
    const trip = makeOneOff({ id: 'retreat' });
    const view = roster({ event: trip, students, filters: { focus: 'recent' } });

    expect(view.focus).toBe('participated');
  });

  /**
   * An RSVP roster is already the curated list. Filtering it again could only
   * hide a student who said yes, so the filter opts out entirely.
   */
  it('says nothing at all about an RSVP trip', () => {
    const trip = makeOneOff({ id: 'retreat', requiresRsvp: true });
    const view = roster({
      event: trip,
      students,
      rsvps: students.map((student) =>
        makeRsvp({ studentId: student.id, eventId: trip.id, status: 'yes' }),
      ),
      filters: { focus: 'participated' },
    });

    expect(view.participationSource).toBe('none');
    expect(view.counts).toMatchObject({ eligible: 2, participated: 0 });
    expect(view.focus).toBe('all');
    expect(ids(view.entries)).toEqual([been.id, never.id]);
  });

  /**
   * A trip that names the gathering it borrows from reads that gathering's
   * history, exactly as the prediction does.
   */
  it('reads the gathering a one-off points at', () => {
    const trip = makeOneOff({ id: 'retreat', predictFromChain: FRIDAY });
    const history = pastFridays(4).map((friday) => held(friday, [never.id]));
    const view = roster({ event: trip, students, history, filters: { focus: 'participated' } });

    expect(view.participationSource).toBe('gathering');
    // The student Tally has never seen elsewhere is the one who comes to this.
    expect(ids(view.entries)).toEqual([never.id]);
  });
});

/* -------------------------------------------------------------------------- */
/* buildRoster — degenerate inputs                                             */
/* -------------------------------------------------------------------------- */

describe('buildRoster: empty inputs', () => {
  it('returns an empty view rather than throwing', () => {
    const view = roster({ students: [] });

    expect(view).toMatchObject({
      entries: [],
      focus: 'all',
      isFiltered: false,
      counts: { present: 0, eligible: 0, absent: 0, historyWindow: 0, recent: 0 },
    });
  });

  it('does not report a negative absent count', () => {
    // The only student is inactive, so they count as eligible solely because
    // they are checked in — `eligible - present` must not go below zero.
    const student = makeStudent({ id: 'only', status: 'inactive' });
    const view = roster({
      students: [student],
      attendance: [makeAttendance({ studentId: student.id, eventId: tonight.id })],
    });

    expect(view.counts.absent).toBe(0);
  });
});

/* -------------------------------------------------------------------------- */
/* Check-out                                                                   */
/* -------------------------------------------------------------------------- */

/**
 * The room, as distinct from the register.
 *
 * `present` is attendance and does not move when somebody is checked out — every
 * dashboard metric reads it, and a missed pickup must never reduce a head
 * count. `inRoom` is the number a nursery volunteer is actually working from.
 */
describe('buildRoster: check-out', () => {
  const nursery = makeEvent({ id: 'nursery-1', seriesId: 'sunday', requiresCheckOut: true });
  const ada = makeStudent({ id: 'ada', lastName: 'Abara' });
  const bo = makeStudent({ id: 'bo', lastName: 'Brook' });

  /** Both students checked in; `checkedOut` have been handed back. */
  const withPickups = (checkedOut: readonly string[]) => ({
    event: nursery,
    students: [ada, bo],
    attendance: [ada, bo].map((student) =>
      makeAttendance({
        studentId: student.id,
        eventId: nursery.id,
        checkedOutAt: checkedOut.includes(student.id) ? new Date('2026-02-15T10:15:00') : null,
      }),
    ),
    rsvps: [],
    history: [],
    settings: makeSettings(),
  });

  it('splits the room without touching the head count', () => {
    const view = buildRoster(withPickups(['ada']));

    expect(view.counts.present).toBe(2);
    expect(view.counts.inRoom).toBe(1);
    expect(view.counts.checkedOut).toBe(1);
  });

  it('narrows to who is still here', () => {
    const view = buildRoster({
      ...withPickups(['ada']),
      filters: { focus: 'inRoom' },
    });

    expect(view.entries.map((entry) => entry.student.id)).toEqual(['bo']);
  });

  it('narrows to who has gone', () => {
    const view = buildRoster({
      ...withPickups(['ada']),
      filters: { focus: 'checkedOut' },
    });

    expect(view.entries.map((entry) => entry.student.id)).toEqual(['ada']);
  });

  /**
   * A leftover focus from the last roster a counselor had open must not strand
   * them on a filter whose chip is not on screen.
   */
  it('stands both focuses down on a gathering that does not track check-out', () => {
    for (const focus of ['inRoom', 'checkedOut'] as const) {
      const view = buildRoster({
        event: makeEvent({ id: 'friday-1', seriesId: 'friday' }),
        students: [ada, bo],
        attendance: [],
        rsvps: [],
        history: [],
        settings: makeSettings(),
        filters: { focus },
      });

      expect(view.focus).toBe('all');
      expect(view.entries).toHaveLength(2);
    }
  });
});

/**
 * The regulars a check-out room is still waiting for.
 *
 * A check-out gathering's In room list is the room, and the room fills from a
 * lobby kiosk; what the door also wants is who usually comes and is not here.
 * That is a second list under In room, and it has to keep the one rule the
 * roster has: a tap never moves a row.
 */
describe('buildRoster: regulars not here yet', () => {
  const kids = makeEvent({ id: 'kids-tonight', seriesId: 'kids', requiresCheckOut: true });
  const pastSundays = makeWeeklyEvents({ count: 3, seriesId: 'kids', title: 'Kids' });
  const ada = makeStudent({ id: 'ada', lastName: 'Abara' });
  const bo = makeStudent({ id: 'bo', lastName: 'Brook' });
  const cy = makeStudent({ id: 'cy', lastName: 'Cole' });
  const dee = makeStudent({ id: 'dee', lastName: 'Dunn' });

  /** Ada, Bo and Cy are regulars; Dee has never come. */
  const base = (overrides: Partial<BuildRosterInput> = {}): BuildRosterInput => ({
    event: kids,
    students: [dee, cy, bo, ada],
    attendance: [],
    rsvps: [],
    history: pastSundays.map((event) => held(event, ['ada', 'bo', 'cy'])),
    settings: makeSettings(),
    filters: { focus: 'inRoom' },
    ...overrides,
  });
  const here = (...students: string[]) =>
    students.map((studentId) => makeAttendance({ studentId, eventId: kids.id }));

  it('lists the regulars who have not arrived, A–Z, under In room', () => {
    const view = buildRoster(base({ attendance: here('bo', 'dee') }));

    expect(ids(view.entries)).toEqual(['bo', 'dee']);
    expect(ids(view.expected)).toEqual(['ada', 'cy']);
    expect(view.counts.expectedAbsent).toBe(2);
  });

  it('keeps a regular checked in from it where they were, and nowhere else', () => {
    const view = buildRoster(base({ attendance: here('ada'), held: new Set(['ada']) }));

    // Green, in the list the thumb was on — not moved up into In room as well.
    expect(ids(view.expected)).toEqual(['ada', 'bo', 'cy']);
    expect(view.expected[0]!.attendance).not.toBeNull();
    expect(ids(view.entries)).toEqual([]);
    expect(view.counts.expectedAbsent).toBe(2);
    // The room count is still the room.
    expect(view.counts.inRoom).toBe(1);
  });

  it('lets an arrival from anywhere else go to In room', () => {
    const view = buildRoster(base({ attendance: here('ada') }));

    expect(ids(view.entries)).toEqual(['ada']);
    expect(ids(view.expected)).toEqual(['bo', 'cy']);
  });

  it('respects the grade filter', () => {
    const view = buildRoster(
      base({
        students: [makeStudent({ id: 'ada', lastName: 'Abara', grade: 2 }), bo, cy, dee],
        filters: { focus: 'inRoom', grades: [2] },
      }),
    );

    expect(ids(view.expected)).toEqual(['ada']);
  });

  it('stands down for a search, another focus, or a gathering without check-out', () => {
    expect(buildRoster(base({ filters: { focus: 'inRoom', query: 'ab' } })).expected).toEqual([]);
    expect(buildRoster(base({ filters: { focus: 'checkedOut' } })).expected).toEqual([]);
    expect(buildRoster(base({ filters: { focus: 'all' } })).expected).toEqual([]);
    expect(
      buildRoster(base({ event: { ...kids, requiresCheckOut: false }, filters: { focus: 'all' } }))
        .expected,
    ).toEqual([]);
  });

  it('is empty with no history to predict from', () => {
    expect(buildRoster(base({ history: [] })).expected).toEqual([]);
  });
});

/* -------------------------------------------------------------------------- */
/* A record whose student is gone                                              */
/* -------------------------------------------------------------------------- */

/**
 * The register outlives the roster. A student merged or removed upstream after
 * the night was taken keeps their attendance document, and every other reader
 * of that document — the catch-up list, the event page, Insights — counts it.
 * This screen used to count roster rows instead, and read one short.
 */
describe('buildRoster: a record whose student is gone', () => {
  const ada = makeStudent({ id: 'ada', firstName: 'Ada', lastName: 'Abara' });
  const bo = makeStudent({ id: 'bo', firstName: 'Bo', lastName: 'Brook' });

  /** Checked in on the night, and off the roster since. */
  const gone = makeAttendance({
    studentId: 'gone-1',
    eventId: tonight.id,
    checkedInAt: new Date('2026-02-13T19:04:00'),
  });
  const adaHere = makeAttendance({ studentId: ada.id, eventId: tonight.id });

  it("counts the record, so the head count is the register's", () => {
    const view = roster({ students: [ada, bo], attendance: [adaHere, gone] });

    expect(view.counts.present).toBe(2);
    // Checked in is eligible, whoever it is — the same rule `isEligible`
    // applies to a student checked in by mistake.
    expect(view.counts.eligible).toBe(3);
    expect(view.counts.absent).toBe(1);
  });

  it('lists it as a former student, after everybody with a name', () => {
    const view = roster({ students: [bo, ada], attendance: [gone] });

    expect(ids(view.entries)).toEqual(['ada', 'bo', 'gone-1']);

    const former = view.entries.at(-1)!;
    expect(former.former).toBe(true);
    expect(former.attendance).toBe(gone);
    expect(former.hasParticipated).toBe(true);
    expect(former.warnings).toEqual([]);
    expect(view.entries.slice(0, 2).every((entry) => !entry.former)).toBe(true);
  });

  it('keeps it on every focus that shows who is here', () => {
    for (const focus of ['all', 'checkedIn', 'recent', 'participated'] as const) {
      const view = roster({ students: [ada, bo], attendance: [gone], filters: { focus } });

      expect(ids(view.entries)).toContain('gone-1');
    }
  });

  it('splits the room by the record, on a gathering that hands children back', () => {
    const nursery = makeEvent({ id: 'nursery-1', seriesId: 'sunday', requiresCheckOut: true });
    const stillHere = makeAttendance({ studentId: 'gone-1', eventId: nursery.id });
    const collected = makeAttendance({
      studentId: 'gone-2',
      eventId: nursery.id,
      checkedOutAt: new Date('2026-02-15T10:15:00'),
    });
    const input = {
      event: nursery,
      students: [ada],
      attendance: [makeAttendance({ studentId: ada.id, eventId: nursery.id }), stillHere, collected],
      rsvps: [],
      history: [],
      settings: makeSettings(),
    };

    const view = buildRoster(input);
    expect(view.counts.present).toBe(3);
    expect(view.counts.inRoom).toBe(2);
    expect(view.counts.checkedOut).toBe(1);

    expect(ids(buildRoster({ ...input, filters: { focus: 'inRoom' } }).entries)).toEqual([
      'ada',
      'gone-1',
    ]);
    expect(ids(buildRoster({ ...input, filters: { focus: 'checkedOut' } }).entries)).toEqual([
      'gone-2',
    ]);
  });

  it('files two of them by arrival, whatever order the register came in', () => {
    const later = makeAttendance({
      studentId: 'gone-0',
      eventId: tonight.id,
      checkedInAt: new Date('2026-02-13T19:30:00'),
    });

    expect(ids(roster({ students: [], attendance: [later, gone] }).entries)).toEqual([
      'gone-1',
      'gone-0',
    ]);
    expect(ids(roster({ students: [], attendance: [gone, later] }).entries)).toEqual([
      'gone-1',
      'gone-0',
    ]);
  });

  it('is one row for one id, however many documents say so', () => {
    const view = roster({ students: [], attendance: [gone, { ...gone }] });

    expect(ids(view.entries)).toEqual(['gone-1']);
    expect(view.counts.present).toBe(1);
  });

  it('has no name to search for, and the header keeps counting it', () => {
    const view = roster({ students: [ada], attendance: [gone], filters: { query: 'ad' } });

    expect(ids(view.entries)).toEqual(['ada']);
    expect(view.counts.present).toBe(1);
  });

  it('is in no grade, so narrowing to one leaves it out of the slice', () => {
    const view = roster({ students: [ada], attendance: [gone], filters: { grades: [8] } });

    expect(ids(view.entries)).toEqual(['ada']);
    expect(view.counts.present).toBe(0);
    expect(view.counts.eligible).toBe(1);
  });

  it('never stands in for a student who is on the roster', () => {
    const view = roster({ students: [ada], attendance: [adaHere] });

    expect(view.entries).toHaveLength(1);
    expect(view.entries[0]!.former).toBe(false);
    expect(view.entries[0]!.student).toBe(ada);
  });

  it('claims nothing about them but the record', () => {
    const student = formerStudent(gone);

    expect(student).toMatchObject({
      id: 'gone-1',
      firstName: '',
      lastName: '',
      grade: null,
      status: 'inactive',
      hasAllergies: false,
      profileComplete: null,
      searchName: '',
      pcoPersonId: null,
      createdAt: gone.checkedInAt,
    });
    expect(computeWarnings(student)).toEqual([]);
  });
});

/* -------------------------------------------------------------------------- */
/* A gathering that says which grades it is for                                */
/* -------------------------------------------------------------------------- */

describe('buildRoster: grades set on the gathering', () => {
  const second = makeStudent({ id: 'second', lastName: 'Ames', grade: 2 });
  const fifth = makeStudent({ id: 'fifth', lastName: 'Brook', grade: 5 });
  const ninth = makeStudent({ id: 'ninth', lastName: 'Cole', grade: 9, lastAttendedAt: NOW });
  const ungraded = makeStudent({ id: 'ungraded', lastName: 'Dale', grade: null });
  const students = [second, fifth, ninth, ungraded];
  const grades = { from: 0, to: 5, includeNoGrade: false };
  const kids = { ...tonight, gradeRange: grades };

  it('opens a first night on the grades it is for', () => {
    // Nobody has a history here, which is the night it matters most: without
    // grades this opens on all four.
    const view = roster({ event: kids, students, filters: { focus: 'recent' } });
    expect(view.focus).toBe('all');
    expect(ids(view.entries)).toEqual(['second', 'fifth']);
    expect(view.counts).toMatchObject({ eligible: 2, everyone: 4, absent: 2 });
    expect(view.gradesOnList).toEqual([
      { grade: 2, count: 1 },
      { grade: 5, count: 1 },
    ]);
    expect(view.breakdown.map((row) => row.grade)).toEqual([2, 5]);
  });

  it('is exactly the old list on a gathering with none set', () => {
    for (const gradeRange of [undefined, null]) {
      const view = roster({ event: { ...tonight, gradeRange }, students });
      expect(ids(view.entries)).toEqual(['second', 'fifth', 'ninth', 'ungraded']);
      expect(view.counts).toMatchObject({ eligible: 4, everyone: 4 });
    }
  });

  it('narrows to a grade, or to the children with none', () => {
    const only = (picked: readonly GradeChoice[]) =>
      roster({ students, filters: { focus: 'all', grades: picked } });
    expect(ids(only([5]).entries)).toEqual(['fifth']);
    expect(ids(only([null]).entries)).toEqual(['ungraded']);
    expect(ids(only([2, null]).entries)).toEqual(['second', 'ungraded']);
    // The way back to the others is still on offer.
    expect(only([5]).gradesOnList.map((row) => row.grade)).toEqual([2, 5, 9, null]);
  });

  it('offers the grades of the gathering\'s own list, not of the whole church', () => {
    const past = makeWeeklyEvents({ count: 3, seriesId: tonight.seriesId! });
    const view = roster({
      students,
      history: past.map((event) => held(event, ['fifth', 'ninth'])),
      filters: { focus: 'recent' },
    });
    expect(view.focus).toBe('recent');
    expect(view.gradesOnList).toEqual([
      { grade: 5, count: 1 },
      { grade: 9, count: 1 },
    ]);
  });

  it('goes on offering a picked grade that nobody on the list is in', () => {
    const view = roster({ event: kids, students, filters: { focus: 'recent', grades: [9] } });
    expect(view.gradesOnList).toContainEqual({ grade: 9, count: 0 });
  });

  it('counts the gathering for the header whichever grade is picked', () => {
    const view = roster({
      students,
      attendance: [second, fifth, ninth].map((student) =>
        makeAttendance({ studentId: student.id, eventId: tonight.id }),
      ),
      filters: { focus: 'all', grades: [5] },
    });
    expect(view.counts).toMatchObject({ present: 1, presentOverall: 3, inRoomOverall: 3 });
  });

  it('lists nobody without a grade unless the gathering asks for them', () => {
    const asks = { ...tonight, gradeRange: { ...grades, includeNoGrade: true } };
    expect(ids(roster({ event: asks, students }).entries)).toEqual(['second', 'fifth', 'ungraded']);
  });

  it('finds anybody by name, whatever grade they are in', () => {
    const find = (query: string) => ids(roster({ event: kids, students, filters: { query } }).entries);
    expect(find('Cole')).toEqual(['ninth']);
    expect(find('Dale')).toEqual(['ungraded']);
  });

  it('shows the whole church one step past the list', () => {
    const view = roster({ event: kids, students, filters: { focus: 'everyone' } });
    expect(view.focus).toBe('everyone');
    expect(ids(view.entries)).toEqual(['second', 'fifth', 'ninth', 'ungraded']);
    // Every grade on screen can be filtered to, and the header does not move.
    expect(view.gradesOnList.map((row) => row.grade)).toEqual([2, 5, 9, null]);
    expect(view.counts.eligible).toBe(2);
  });

  it('has no step past the list where no grades are set', () => {
    expect(roster({ students, filters: { focus: 'everyone' } }).focus).toBe('all');
  });

  it('lists somebody checked in here, and keeps them when it is undone', () => {
    const record = makeAttendance({ studentId: 'ninth', eventId: kids.id });
    const here = roster({ event: kids, students, attendance: [record] });
    expect(ids(here.entries)).toEqual(['second', 'fifth', 'ninth']);
    expect(here.counts).toMatchObject({ present: 1, eligible: 3, absent: 2 });

    const undone = roster({ event: kids, students, pinned: new Set(['ninth']) });
    expect(ids(undone.entries)).toEqual(['second', 'fifth', 'ninth']);
  });

  it('keeps somebody who has been here, whatever grade they are in now', () => {
    // The helper, and the child who moved up in September.
    const [past] = pastFridays(1);
    const view = roster({ event: kids, students, history: [held(past!, ['ninth'])] });
    expect(ids(view.entries)).toEqual(['second', 'fifth', 'ninth']);
  });

  it('does not count somebody who has only been to other gatherings', () => {
    // `ninth` has been to something, and nobody has been to this. Counting them
    // here would offer a "been before" filter that draws an empty list.
    const view = roster({ event: kids, students, filters: { focus: 'participated' } });
    expect(view.counts.participated).toBe(0);
    expect(view.focus).toBe('all');
  });

  it('never narrows a trip closed to its RSVPs', () => {
    const trip = makeOneOff({ id: 'retreat', requiresRsvp: true, gradeRange: grades });
    const view = roster({
      event: trip,
      students,
      rsvps: [makeRsvp({ studentId: 'ninth', status: 'yes' })],
    });
    expect(ids(view.entries)).toEqual(['ninth']);
    expect(view.counts).toMatchObject({ eligible: 1, everyone: 1 });
  });
});
