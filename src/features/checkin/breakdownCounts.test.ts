/**
 * The check-in breakdown: who is here, by grade and gender.
 *
 * Pinned here because the numbers sit one tap from the header's own count and
 * a disagreement between the two is the failure that matters — a leader
 * splitting small groups off "9 present" and a table that sums to 8. So the
 * suite checks the table against the header's arithmetic: the same eligibility,
 * the same unit (in room where children are handed back), the same slice under
 * a grade filter, and a bucket for nobody-has-said that is never folded away.
 */
import { describe, expect, it } from 'vitest';
import { buildRoster, type BuildRosterInput, type GradeBreakdown } from '@/features/roster/predictiveRoster';
import type { Student } from '@/types';
import { isGendered, sumOf, totalOf, usualGrade } from '@/features/checkin/breakdownCounts';
import {
  makeAttendance,
  makeEvent,
  makeSettings,
  makeSnapshot,
  makeStudent,
  makeWeeklyEvents,
  NOW,
} from '../../../tests/factories';

const tonight = makeEvent({ id: 'tonight', seriesId: 'kids' });

function roster(overrides: Partial<BuildRosterInput>) {
  return buildRoster({
    event: tonight,
    students: [],
    attendance: [],
    rsvps: [],
    history: [],
    settings: makeSettings(),
    ...overrides,
  });
}

const here = (student: Student, extra: Parameters<typeof makeAttendance>[0] = {}) =>
  makeAttendance({ studentId: student.id, eventId: tonight.id, ...extra });

describe('the breakdown buildRoster counts', () => {
  const maya = makeStudent({ id: 'maya', grade: 2, gender: 'female' });
  const mateo = makeStudent({ id: 'mateo', grade: 2, gender: 'male' });
  const felix = makeStudent({ id: 'felix', grade: 2, gender: 'male' });
  const leo = makeStudent({ id: 'leo', grade: 1, gender: 'male' });
  const rowan = makeStudent({ id: 'rowan', grade: 1, gender: null });
  const baby = makeStudent({ id: 'baby', grade: null, gender: 'female' });

  it('splits each grade by gender and keeps nobody-has-said as its own bucket', () => {
    const view = roster({
      students: [maya, mateo, felix, leo, rowan],
      attendance: [here(maya), here(mateo), here(leo), here(rowan)],
    });
    expect(view.breakdown.map((row) => [row.grade, row.present])).toEqual([
      [1, { male: 1, female: 0, unset: 1 }],
      [2, { male: 1, female: 1, unset: 0 }],
    ]);
  });

  it('adds up to the header’s own count', () => {
    const view = roster({
      students: [maya, mateo, felix, leo, rowan, baby],
      attendance: [here(maya), here(leo), here(rowan), here(baby)],
    });
    expect(totalOf(sumOf(view.breakdown, false))).toBe(view.counts.present);
  });

  it('lists every grade anybody eligible is in, ascending, with no grade last', () => {
    const view = roster({ students: [baby, maya, leo] });
    expect(view.breakdown.map((row) => row.grade)).toEqual([1, 2, null]);
    expect(view.breakdown.every((row) => totalOf(row.present) === 0)).toBe(true);
  });

  it('counts in room separately, so a check-out room follows its own unit', () => {
    const room = makeEvent({ id: 'tonight', seriesId: 'kids', requiresCheckOut: true });
    const view = roster({
      event: room,
      students: [maya, mateo, leo],
      attendance: [here(maya), here(mateo, { checkedOutAt: NOW }), here(leo)],
    });
    expect(totalOf(sumOf(view.breakdown, true))).toBe(view.counts.inRoom);
    expect(totalOf(sumOf(view.breakdown, false))).toBe(view.counts.present);
    const second = view.breakdown.find((row) => row.grade === 2)!;
    expect(second.present).toEqual({ male: 1, female: 1, unset: 0 });
    expect(second.inRoom).toEqual({ male: 0, female: 1, unset: 0 });
  });

  it('counts the regulars per grade as “usual”', () => {
    const past = makeWeeklyEvents({ count: 3, seriesId: 'kids' });
    const view = roster({
      students: [maya, mateo, felix, leo],
      // Maya and Felix came to all three; Leo to one, which is not a regular.
      history: past.map((event, index) =>
        makeSnapshot(event, index === 0 ? ['maya', 'felix', 'leo'] : ['maya', 'felix']),
      ),
    });
    expect(view.breakdown.map((row) => [row.grade, row.usual])).toEqual([
      [1, 0],
      [2, 2],
    ]);
    expect(view.breakdown.reduce((total, row) => total + row.usual, 0)).toBe(view.counts.recent);
  });

  it('counts first-timers', () => {
    const view = roster({
      students: [maya, leo],
      attendance: [here(maya, { isFirstEver: true }), here(leo)],
    });
    expect(view.breakdown.find((row) => row.grade === 2)!.firstTime).toBe(1);
    expect(view.breakdown.find((row) => row.grade === 1)!.firstTime).toBe(0);
  });

  it('keeps every grade while the list is narrowed to one', () => {
    const view = roster({
      students: [maya, mateo, leo, rowan],
      attendance: [here(maya), here(leo)],
      filters: { grades: [2] },
    });
    expect(view.breakdown.map((row) => row.grade)).toEqual([1, 2]);
    // …and the summary follows the narrowed slice, as the header does.
    expect(totalOf(sumOf(view.breakdown, false, [2]))).toBe(view.counts.present);
  });

  it('is not narrowed by a search, because the header count is not either', () => {
    const view = roster({
      students: [maya, mateo, leo],
      attendance: [here(maya), here(leo)],
      filters: { query: 'maya' },
    });
    expect(totalOf(sumOf(view.breakdown, false))).toBe(2);
  });

  it('counts a register entry whose student has left the roster, with no grade and nothing set', () => {
    const view = roster({ students: [maya], attendance: [here(maya), makeAttendance({ studentId: 'gone', eventId: tonight.id })] });
    expect(view.breakdown.at(-1)).toMatchObject({ grade: null, present: { male: 0, female: 0, unset: 1 } });
  });
});

describe('isGendered', () => {
  it('is true when anybody has a gender on file', () => {
    expect(isGendered({ male: 1, female: 0, unset: 4 })).toBe(true);
  });

  it('is false when everybody here has nothing on file — a backend that holds no gender', () => {
    expect(isGendered({ male: 0, female: 0, unset: 9 })).toBe(false);
  });

  it('is true when nobody is here yet, since nothing says the split is missing', () => {
    expect(isGendered({ male: 0, female: 0, unset: 0 })).toBe(true);
  });
});

describe('usualGrade', () => {
  const row = (grade: GradeBreakdown['grade'], usual: number, present = 0): GradeBreakdown => {
    const counts = { male: present, female: 0, unset: 0 };
    return { grade, present: counts, inRoom: counts, usual, firstTime: 0 };
  };

  it('is the middle grade of the regulars, not of the grades on the roster', () => {
    // The whole ministry is on the roster; only the children's program comes.
    expect(usualGrade([row(1, 4), row(2, 5), row(3, 4), row(9, 0), row(12, 0)])).toBe(2);
    expect(usualGrade([row(6, 3), row(9, 8), row(12, 3), row(2, 0)])).toBe(9);
  });

  it('counts tonight on a first night, once each', () => {
    expect(usualGrade([row(3, 0, 2), row(4, 0, 3)])).toBe(4);
    expect(usualGrade([row(3, 2, 2), row(4, 1, 1)])).toBe(3);
  });

  it('says nothing for too few people, or for people with no grade', () => {
    expect(usualGrade([])).toBeNull();
    expect(usualGrade([row(9, 2)])).toBeNull();
    expect(usualGrade([row(null, 12)])).toBeNull();
  });
});
