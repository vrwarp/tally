import { describe, expect, it } from 'vitest';
import { drawList, type Drawn } from '@/features/checkin/useSteadyList';
import { buildRoster, type BuildRosterInput, type RosterFocus } from '@/features/roster/predictiveRoster';
import {
  makeAttendance,
  makeEvent,
  makeSettings,
  makeSnapshot,
  makeStudent,
  makeWeeklyEvents,
} from '../../../tests/factories';
import type { RosterEntry } from '@/types';

const event = makeEvent({ id: 'tonight', seriesId: 'friday' });
const names: ReadonlyArray<readonly [string, string]> = [
  ['ada', 'Abara'],
  ['bo', 'Brook'],
  ['cy', 'Cole'],
  ['dee', 'Dunn'],
];
const students = names.map(([id, lastName]) => makeStudent({ id, lastName }));
/** Ada, Bo and Dee are regulars; Cy, who sorts between them, has never come. */
const history = makeWeeklyEvents({ count: 3, seriesId: 'friday' }).map((past) =>
  makeSnapshot(past, ['ada', 'bo', 'dee']),
);

const here = (...ids: string[]) =>
  ids.map((studentId) => makeAttendance({ studentId, eventId: event.id }));
const gone = (studentId: string) =>
  makeAttendance({ studentId, eventId: event.id, checkedOutAt: new Date() });
const ids = (entries: readonly RosterEntry[]) => entries.map((entry) => entry.student.id);

/** A screen that goes on being drawn while the night happens around it. */
function screen(focus: RosterFocus, on = event) {
  let last: Drawn | null = null;
  return (attendance: BuildRosterInput['attendance'], key = 'same') => {
    const [list, drawn] = drawList(
      (memory) =>
        buildRoster({
          event: on,
          students,
          attendance,
          rsvps: [],
          history,
          settings: makeSettings(),
          filters: { focus },
          ...memory,
        }),
      last,
      key,
    );
    last = drawn;
    return { entries: ids(list.entries), expected: ids(list.expected), late: ids(list.late), list };
  };
}

describe('drawList', () => {
  it('puts a newcomer under the list instead of between two names on it', () => {
    const draw = screen('recent');
    expect(draw(here('bo')).entries).toEqual(['ada', 'bo', 'dee']);

    const after = draw(here('bo', 'cy'));
    expect(after.entries).toEqual(['ada', 'bo', 'dee']);
    expect(after.late).toEqual(['cy']);

    // Pressing a tab is what files them.
    const asked = draw(here('bo', 'cy'), 'asked again');
    expect(asked.entries).toEqual(['ada', 'bo', 'cy', 'dee']);
    expect(asked.late).toEqual([]);
  });

  it('keeps whoever is checked in from To come where they are', () => {
    const draw = screen('toCome');
    expect(draw([]).entries).toEqual(['ada', 'bo', 'dee']);
    const after = draw(here('bo'));
    expect(after.entries).toEqual(['ada', 'bo', 'dee']);
    expect(after.list.entries[1]!.attendance).not.toBeNull();
    expect(draw(here('bo'), 'asked again').entries).toEqual(['ada', 'dee']);
  });

  it('keeps an undone check-in on Here, back to not here', () => {
    const draw = screen('checkedIn');
    draw(here('ada', 'bo', 'dee'));
    const after = draw(here('ada', 'dee'));
    expect(after.entries).toEqual(['ada', 'bo', 'dee']);
    expect(after.list.entries[1]!.attendance).toBeNull();
    expect(after.late).toEqual([]);
  });

  it('adds arrivals to Here in the order they came', () => {
    const draw = screen('checkedIn');
    draw(here('bo'));
    expect(draw(here('bo', 'dee')).late).toEqual(['dee']);
    // Ada sorts first and still goes last: Dee's tile is already on screen.
    expect(draw(here('bo', 'dee', 'ada')).late).toEqual(['dee', 'ada']);
  });

  describe('a gathering that hands children back', () => {
    const nursery = { ...event, requiresCheckOut: true };

    it('keeps a child on In room after they are collected', () => {
      const draw = screen('inRoom', nursery);
      expect(draw(here('ada', 'bo', 'dee')).entries).toEqual(['ada', 'bo', 'dee']);
      const after = draw([...here('ada', 'dee'), gone('bo')]);
      expect(after.entries).toEqual(['ada', 'bo', 'dee']);
      expect(after.list.roster.counts.inRoom).toBe(2);
    });

    it('keeps a regular on the list they were waited for on, whoever checks them in', () => {
      const draw = screen('inRoom', nursery);
      expect(draw(here('ada')).expected).toEqual(['bo', 'dee']);
      const after = draw(here('ada', 'bo'));
      expect(after.entries).toEqual(['ada']);
      expect(after.expected).toEqual(['bo', 'dee']);
      expect(after.late).toEqual([]);
    });

    it('does not move a child whose check-in is undone down to the expected list', () => {
      const draw = screen('inRoom', nursery);
      draw(here('ada', 'bo'));
      const after = draw(here('bo'));
      expect(after.entries).toEqual(['ada', 'bo']);
      expect(after.expected).toEqual(['dee']);
    });
  });

  it('draws nobody twice, whatever happens and in whatever order', () => {
    const steps = [here('cy'), here('cy', 'ada'), here('ada'), [], here('bo', 'cy', 'dee')];
    for (const focus of ['recent', 'toCome', 'checkedIn', 'all'] as const) {
      const draw = screen(focus);
      let before = draw([]);
      for (const step of steps) {
        const now = draw(step);
        const all = [...now.entries, ...now.expected, ...now.late];
        expect(new Set(all).size).toBe(all.length);
        // Nothing already on screen has changed places.
        expect(now.entries).toEqual(before.entries);
        expect(now.late.slice(0, before.late.length)).toEqual(before.late);
        before = now;
      }
    }
  });
});
