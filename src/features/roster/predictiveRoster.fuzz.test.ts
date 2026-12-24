/**
 * Properties of the roster, not examples of it.
 *
 * The example tests in `predictiveRoster.test.ts` say what the roster does for
 * a Friday with three students. These say what must be true of *every* roster:
 * that no student is ever lost or duplicated, that the counts add up, that a
 * focus only ever narrows, and that typing in the search box cannot make a
 * student disappear from the ministry.
 *
 * Conservation is the one that matters most. A counselor cannot tell a missing
 * student from an absent one, so a bug that silently drops somebody from the
 * roster is invisible until a parent asks why their child was never checked in.
 */
import { describe, expect } from 'vitest';
import { forAll } from '../../../tests/fuzz/property';
import { arbitraryRosterInput, arbitraryStudent } from '../../../tests/fuzz/arbitrary';
import { buildRoster, effectiveThreshold } from './predictiveRoster';
import type { RosterEntry } from '@/types';

const ids = (entries: readonly RosterEntry[]) => entries.map((entry) => entry.student.id);

describe('buildRoster properties', () => {
  forAll(
    'never throws, for any roster input',
    arbitraryRosterInput,
    (input) => {
      expect(() => buildRoster(input)).not.toThrow();
    },
  );

  forAll(
    'lists every student at most once',
    arbitraryRosterInput,
    (input) => {
      const all = ids(buildRoster(input).entries);

      expect(new Set(all).size).toBe(all.length);
    },
  );

  forAll(
    'keeps present + absent equal to eligible, and none of them negative',
    arbitraryRosterInput,
    (input) => {
      const { counts } = buildRoster(input);

      expect(counts.present + counts.absent).toBe(counts.eligible);
      // The room split. `present` is still the head count — a missed pickup
      // must never reduce it — and the two halves have to add back up to it.
      expect(counts.inRoom + counts.checkedOut).toBe(counts.present);
      expect(counts.inRoom).toBeGreaterThanOrEqual(0);
      expect(counts.checkedOut).toBeGreaterThanOrEqual(0);
      expect(counts.present).toBeGreaterThanOrEqual(0);
      expect(counts.absent).toBeGreaterThanOrEqual(0);
      expect(counts.eligible).toBeGreaterThanOrEqual(0);
      expect(counts.historyWindow).toBeGreaterThanOrEqual(0);
      expect(counts.recent).toBeGreaterThanOrEqual(0);
      expect(counts.recent).toBeLessThanOrEqual(counts.eligible);
    },
  );

  forAll(
    'flags a student as recent exactly when they meet the threshold',
    arbitraryRosterInput,
    (input) => {
      const view = buildRoster(input);
      const threshold = effectiveThreshold(input.settings, view.counts.historyWindow);

      for (const entry of view.entries) {
        expect(entry.isRecent).toBe(entry.recentHits >= threshold);
      }
    },
  );

  /**
   * Search must be a pure filter over the same roster. If a query could pull in
   * a student the unfiltered view excluded, the search box would be a second,
   * inconsistent source of truth about who is eligible.
   */
  forAll(
    'search only ever narrows, and never changes the counts',
    arbitraryRosterInput,
    (input) => {
      // Focus pinned: a search stands the Recent filter down, so comparing a
      // focused view against an unfocused one would be measuring that, not the
      // query. `everyone` rather than `all`, because that is what a search
      // reaches on a gathering with grades set; without them the two are one.
      const filters = { ...input.filters, focus: 'everyone' as const };
      const unfiltered = buildRoster({ ...input, filters: { ...filters, query: '' } });
      const filtered = buildRoster({ ...input, filters: { ...filters, query: 'a' } });

      const universe = new Set(ids(unfiltered.entries));
      for (const id of ids(filtered.entries)) expect(universe.has(id)).toBe(true);

      // The header describes the event, not the query.
      expect(filtered.counts.present).toBe(unfiltered.counts.present);
      expect(filtered.counts.eligible).toBe(unfiltered.counts.eligible);
      expect(filtered.counts.recent).toBe(unfiltered.counts.recent);
      expect(filtered.counts.participated).toBe(unfiltered.counts.participated);
    },
  );

  /**
   * A focus is a view of the roster, never a different roster. Every focus must
   * be a subset of the unfocused list, or a chip could conjure up a student the
   * event was never open to.
   */
  forAll(
    'every focus is a subset of the whole roster',
    arbitraryRosterInput,
    (input) => {
      const all = buildRoster({ ...input, filters: { ...input.filters, focus: 'all' } });
      const universe = new Set(ids(all.entries));

      for (const focus of ['recent', 'participated', 'checkedIn'] as const) {
        const view = buildRoster({ ...input, filters: { ...input.filters, focus } });
        for (const id of ids(view.entries)) expect(universe.has(id)).toBe(true);
      }
    },
  );

  /**
   * The ladder, as a property.
   *
   * Recent narrows hardest, Participated sits one rung wider, and `all` is the
   * whole roster. A focus that cannot be honoured has to fall *down* that ladder
   * rather than off it — a stood-down Recent landing straight on four hundred
   * synced names is the thing this ordering exists to prevent.
   */
  forAll(
    'stands the Recent focus down one rung at a time',
    arbitraryRosterInput,
    (input) => {
      const view = buildRoster({ ...input, filters: { ...input.filters, focus: 'recent' } });

      if (view.focus === 'recent') {
        expect(view.counts.recent).toBeGreaterThan(0);
        // Everyone on the list is either expected or already through the door.
        for (const entry of view.entries) {
          expect(entry.isRecent || entry.attendance !== null).toBe(true);
        }
      } else if (view.focus === 'participated') {
        // Only ever reached because Recent had nothing to say.
        expect(view.counts.recent).toBe(0);
      } else {
        expect(view.focus).toBe('all');
      }
    },
  );

  forAll(
    'stands Participated down unless it actually narrows the roster',
    arbitraryRosterInput,
    (input) => {
      const view = buildRoster({ ...input, filters: { ...input.filters, focus: 'participated' } });

      if (view.focus === 'participated') {
        expect(view.counts.participated).toBeGreaterThan(0);
        expect(view.counts.participated).toBeLessThan(view.counts.eligible);
        // Nobody on the list is a stranger to the gathering.
        for (const entry of view.entries) expect(entry.hasParticipated).toBe(true);
      } else {
        expect(view.focus).toBe('all');
      }
    },
  );

  /**
   * Grades on a gathering decide what is listed first and never who can be
   * found. Whatever range somebody sets, a search and the last step of the
   * ladder both reach everybody the same gathering would list without one.
   */
  forAll(
    'puts nobody out of reach by setting grades',
    arbitraryRosterInput,
    (input) => {
      const open = { ...input, event: { ...input.event, gradeRange: null } };
      const at = (from: typeof input, filters: object) =>
        ids(buildRoster({ ...from, filters: { ...input.filters, ...filters } }).entries);

      expect(at(input, { query: 'a', focus: 'all' })).toEqual(at(open, { query: 'a', focus: 'all' }));
      expect(at(input, { query: '', focus: 'everyone' })).toEqual(at(open, { query: '', focus: 'all' }));

      const narrowed = new Set(at(input, { query: '', focus: 'all' }));
      for (const record of input.attendance) {
        const listedOpen = at(open, { query: '', focus: 'all' }).includes(record.studentId);
        if (listedOpen) expect(narrowed.has(record.studentId)).toBe(true);
      }
    },
  );

  /**
   * Recent ⊆ Participated ⊆ eligible, at the level of the counts the chips
   * print. A "Recent 40 / Participated 12" row would be nonsense a counselor
   * could read straight off the screen.
   */
  forAll(
    'never counts more regulars than participants',
    arbitraryRosterInput,
    (input) => {
      const { counts, participationSource } = buildRoster(input);

      expect(counts.participated).toBeGreaterThanOrEqual(0);
      expect(counts.participated).toBeLessThanOrEqual(counts.eligible);
      expect(counts.participationWindow).toBeGreaterThanOrEqual(0);

      // A regular is by definition somebody who has been here — unless there is
      // no history to have been in, in which case nothing is claimed at all.
      if (participationSource === 'gathering') {
        expect(counts.recent).toBeLessThanOrEqual(counts.participated);
        expect(counts.participationWindow).toBeGreaterThanOrEqual(counts.historyWindow);
      }
      if (participationSource === 'none') expect(counts.participated).toBe(0);
    },
  );

  forAll(
    'shows only students who are here under the checked-in focus',
    arbitraryRosterInput,
    (input) => {
      // Without a query: a search stands every list down and reaches everybody.
      const view = buildRoster({
        ...input,
        filters: { ...input.filters, query: '', focus: 'checkedIn' },
      });

      expect(view.focus).toBe('checkedIn');
      for (const entry of view.entries) expect(entry.attendance).not.toBeNull();
    },
  );

  /**
   * The numbers on the tabs are numbers of rows, and the first is the other two
   * added up, whatever the night looks like.
   */
  forAll(
    'counts the Regulars list as who is to come and who is here',
    arbitraryRosterInput,
    (input) => {
      const at = (focus: 'recent' | 'toCome') =>
        buildRoster({
          ...input,
          settled: new Set(input.attendance.map((record) => record.studentId)),
          filters: { ...input.filters, query: '', focus },
        });
      const view = at('recent');
      if (view.base !== 'recent' || view.counts.toCome === null) return;

      expect(view.entries).toHaveLength(view.counts.regulars);
      expect(view.counts.regulars).toBe(view.counts.toCome + view.counts.present);
      expect(at('toCome').entries).toHaveLength(view.counts.toCome);
    },
  );

  forAll(
    'is deterministic: the same input twice gives the same answer',
    arbitraryRosterInput,
    (input) => {
      const first = buildRoster(input);
      const second = buildRoster(input);

      expect(ids(second.entries)).toEqual(ids(first.entries));
      expect(second.counts).toEqual(first.counts);
      expect(second.focus).toEqual(first.focus);
    },
  );

  /**
   * The no-movement rule, as a property.
   *
   * Checking a student in must not change anybody's position in the list. This
   * is the whole reason the check-in screen is one list and not three: with two
   * counselors working the same queue, a roster that re-sorts on every write
   * moves the row out from under the slower thumb.
   */
  forAll(
    'never reorders the list when a student is checked in',
    arbitraryRosterInput,
    (input) => {
      const before = buildRoster({ ...input, attendance: [], filters: { ...input.filters, focus: 'all' } });
      const after = buildRoster({ ...input, filters: { ...input.filters, focus: 'all' } });

      // Everyone who was eligible before is still in place; attendance can only
      // *add* students (someone inactive, checked in by mistake).
      const positions = ids(after.entries);
      const kept = ids(before.entries).filter((id) => positions.includes(id));

      expect(positions.filter((id) => kept.includes(id))).toEqual(kept);
    },
  );

  /**
   * The undo path. A student who was checked in by mistake — inactive, not on
   * the RSVP list, whatever — must stay on screen, or there is no way to take
   * it back. That holds under the Recent focus too, which is why it admits
   * checked-in students it never predicted.
   */
  forAll(
    'never hides a student who is already checked in',
    (rng) => {
      const input = arbitraryRosterInput(rng);
      const student = arbitraryStudent(rng, { status: 'inactive' });
      return {
        ...input,
        students: [...input.students, student],
        rsvps: [],
        attendance: [
          ...input.attendance,
          {
            id: student.id,
            studentId: student.id,
            eventId: input.event.id,
            seriesId: null,
            checkedInAt: new Date(),
            checkedInBy: 'fuzz',
            method: 'tap' as const,
            isFirstEver: false,
            checkedOutAt: null,
            checkedOutBy: null,
          },
        ],
        filters: { query: '' },
        group: null,
      };
    },
    (input) => {
      const checkedInId = input.attendance.at(-1)!.studentId;

      for (const focus of ['all', 'recent', 'checkedIn'] as const) {
        const view = buildRoster({ ...input, filters: { ...input.filters, focus } });
        expect(ids(view.entries)).toContain(checkedInId);
      }
    },
  );

  /*
   * The cancelled-session rule, as a property. A run of past instances nobody was
   * checked into is a run of gatherings that did not happen, and prediction from
   * gatherings that did not happen is prediction from nothing.
   */
  forAll(
    'predicts nothing from past instances nobody attended',
    (rng) => {
      const input = arbitraryRosterInput(rng);
      return {
        ...input,
        history: input.history.map((snapshot) => ({
          ...snapshot,
          presentStudentIds: new Set<string>(),
          held: false,
        })),
        filters: { ...input.filters, query: '' },
      };
    },
    (input) => {
      const view = buildRoster(input);

      expect(view.counts.historyWindow).toBe(0);
      expect(view.counts.recent).toBe(0);
      expect(view.entries.every((entry) => !entry.isRecent)).toBe(true);
    },
  );

  forAll('never repeats a warning on one row', arbitraryRosterInput, (input) => {
    const view = buildRoster(input);

    for (const entry of view.entries) {
      expect(new Set(entry.warnings).size).toBe(entry.warnings.length);
    }
  });
});
