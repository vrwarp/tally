import { describe, expect, it } from 'vitest';
import {
  LATELY_WEEKS,
  NOTHING_CHOSEN,
  birthdaySections,
  gradeCounts,
  gradeSections,
  inGrades,
  missingOnly,
  readRosterChoice,
  rosterLists,
} from '@/features/students/rosterViews';
import { PRE_K, type Student, type UpstreamEdit } from '@/types';
import { makeStudent } from '../../../tests/factories';

const NOW = new Date(2026, 2, 14, 10, 0);
const DAY = 86_400_000;
const ago = (ms: number) => new Date(NOW.getTime() - ms);
const ids = (students: readonly Student[]) => students.map((student) => student.id);

function cut(
  students: Student[],
  reachable: Record<string, boolean> = {},
  edits: Record<string, UpstreamEdit['state']> = {},
) {
  return rosterLists(students, {
    now: NOW,
    reachable: new Map(Object.entries(reachable)),
    edits: new Map(Object.entries(edits).map(([id, state]) => [id, { state } as UpstreamEdit])),
  });
}

describe('rosterLists', () => {
  it('calls the last eight weeks lately, to the moment', () => {
    const edge = LATELY_WEEKS * 7 * DAY;
    const lists = cut([
      makeStudent({ id: 'pco_1', lastAttendedAt: ago(edge) }),
      makeStudent({ id: 'pco_2', lastAttendedAt: ago(edge + 1) }),
      makeStudent({ id: 'pco_3', lastAttendedAt: null }),
      makeStudent({ id: 'pco_4', lastAttendedAt: ago(DAY), status: 'inactive' }),
    ]);
    expect(LATELY_WEEKS).toBe(8);
    expect(ids(lists.lately)).toEqual(['pco_1']);
    expect(ids(lists.everyone)).toEqual(['pco_1', 'pco_2', 'pco_3']);
    expect(ids(lists.inactive)).toEqual(['pco_4']);
  });

  it('knows which of the two is missing, and never of somebody inactive', () => {
    const lists = cut(
      [
        makeStudent({ id: 'pco_1', profileComplete: null, birthday: '03-14' }),
        makeStudent({ id: 'pco_2', profileComplete: true, birthday: null }),
        makeStudent({ id: 'pco_3', profileComplete: false, birthday: null }),
        makeStudent({ id: 'pco_4', profileComplete: true, birthday: '03-14' }),
        makeStudent({ id: 'pco_5', profileComplete: false, birthday: null, status: 'inactive', isVisitor: true }),
      ],
      { pco_1: false },
    );
    expect(Object.fromEntries(lists.gaps)).toEqual({
      pco_1: { contact: true, birthday: false },
      pco_2: { contact: false, birthday: true },
      pco_3: { contact: true, birthday: true },
    });
    expect(ids(missingOnly(lists, 'all'))).toEqual(['pco_1', 'pco_2', 'pco_3']);
    expect(ids(missingOnly(lists, 'contact'))).toEqual(['pco_1', 'pco_3']);
    expect(ids(missingOnly(lists, 'birthday'))).toEqual(['pco_2', 'pco_3']);
    expect(lists.visitors).toEqual([]);
  });

  it('does not ask for the birthday of somebody the directory has not heard of', () => {
    const lists = cut([makeStudent({ id: 'tally-1', pcoPersonId: null, birthday: null, isVisitor: true })]);
    expect(lists.missing).toEqual([]);
    expect(ids(lists.visitors)).toEqual(['tally-1']);
  });

  it('sorts edits by whether somebody has to do something, active or not', () => {
    const lists = cut(
      ['a', 'b', 'c', 'd'].map((id) => makeStudent({ id, status: id === 'b' ? 'inactive' : 'active' })),
      {},
      { a: 'queued', b: 'failed', c: 'landed' },
    );
    expect(ids(lists.sending)).toEqual(['a']);
    expect(ids(lists.stuck)).toEqual(['b']);
  });
});

describe('birthdays', () => {
  const born = (id: string, birthday: string | null, status: Student['status'] = 'active') =>
    makeStudent({ id: `pco_${id}`, birthday, status });

  it('are the week either side of today, across a new year', () => {
    const newYear = new Date(2026, 11, 29, 10, 0);
    const students = [
      born('a', '01-05'),
      born('b', '12-29'),
      born('c', '12-22'),
      born('d', '01-06'),
      born('e', '12-21'),
      born('f', null),
      born('g', '12-29', 'inactive'),
      born('h', '01-01'),
      born('i', '12-28'),
    ];
    const lists = rosterLists(students, { now: newYear, reachable: new Map(), edits: new Map() });
    expect(ids(lists.birthdays)).toEqual(['pco_a', 'pco_b', 'pco_c', 'pco_h', 'pco_i']);
    expect(birthdaySections(lists.birthdays, newYear).map(({ when, students: theirs }) => [when, ids(theirs)])).toEqual([
      ['today', ['pco_b']],
      ['soon', ['pco_h', 'pco_a']],
      ['recent', ['pco_i', 'pco_c']],
    ]);
  });

  it('leave out a heading with nobody under it', () => {
    expect(birthdaySections([born('a', '03-15')], NOW).map(({ when }) => when)).toEqual(['soon']);
  });
});

describe('grades', () => {
  const roster = [
    makeStudent({ id: '1', grade: 7 }),
    makeStudent({ id: '2', grade: null }),
    makeStudent({ id: '3', grade: PRE_K }),
    makeStudent({ id: '4', grade: 7 }),
    makeStudent({ id: '5', grade: 0 }),
  ];

  it('go youngest first, with nobody-knows last and names in the order given', () => {
    expect(gradeSections(roster).map(({ grade, students }) => [grade, ids(students)])).toEqual([
      [PRE_K, ['3']],
      [0, ['5']],
      [7, ['1', '4']],
      [null, ['2']],
    ]);
  });

  it('narrow a list to the ones picked, and to nothing when none are', () => {
    expect(inGrades(roster, [])).toBe(roster);
    expect(ids(inGrades(roster, [null, 7]))).toEqual(['1', '2', '4']);
  });

  it('go on offering one that is picked and has emptied', () => {
    expect(gradeCounts(roster, [3, 7])).toEqual([
      { grade: PRE_K, count: 1 },
      { grade: 0, count: 1 },
      { grade: 3, count: 0 },
      { grade: 7, count: 2 },
      { grade: null, count: 1 },
    ]);
  });
});

describe('readRosterChoice', () => {
  it('reads back what was kept', () => {
    const roster = { view: 'missing', missing: 'birthday', grades: [6, null] };
    expect(readRosterChoice({ roster })).toEqual(roster);
    expect(readRosterChoice({ roster: { ...roster, missing: 'contact' }, quick: 'incomplete' })).toEqual({
      ...roster,
      missing: 'contact',
    });
  });

  it('opens where Insights points', () => {
    expect(readRosterChoice({ quick: 'incomplete' })).toEqual({ view: 'missing', missing: 'contact', grades: [] });
    expect(readRosterChoice({ quick: 'other' })).toEqual(NOTHING_CHOSEN);
  });

  it('makes nothing of anything else', () => {
    for (const state of [null, undefined, {}, { roster: null }, { roster: { view: 'nope' } }, { roster: { view: 3 } }]) {
      expect(readRosterChoice(state)).toEqual(NOTHING_CHOSEN);
    }
    expect(readRosterChoice({ roster: { view: 'everyone', missing: 'x', grades: 'x' } })).toEqual({
      view: 'everyone',
      missing: 'all',
      grades: [],
    });
  });
});
