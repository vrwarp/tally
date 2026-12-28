/**
 * What reaches a sticker, for the child whose name is in two scripts.
 *
 * The case that made this file: `Student.firstName` holds the composite the
 * roster row shows — `Benson “蔡秉洲”` — and for the first weeks of label
 * printing that string went onto the label whole, curly quotes and all, on the
 * `xl` line that exists to be read across a room. Nobody chose that; the token
 * was a pass-through of a field whose shape had been decided elsewhere, for
 * search. These tests pin the halves apart so it cannot quietly become a
 * pass-through again.
 */
import { describe, expect, it, vi } from 'vitest';

import { tokenValuesFor } from './tokens';
import type { KioskBinding } from '../binding';
import type { KioskStudent } from '../search';
import { testGrades } from '@/test/translator';

const grades = testGrades();

function student(overrides: Partial<KioskStudent> = {}): KioskStudent {
  return {
    id: 'student-1',
    firstName: 'Ada',
    lastName: 'Lovelace',
    grade: 8,
    searchName: 'ada lovelace',
    hasAllergies: false,
    ...overrides,
  };
}

const BINDING: KioskBinding = {
  eventId: 'nursery-today',
  seriesId: null,
  title: 'Sunday Nursery',
  startAtMs: 0,
  endAtMs: 0,
  checkInClosesAtMs: 0,
  requiresCheckOut: true,
  labelTemplate: null,
  boundAtMs: 0,
};

describe('tokenValuesFor', () => {
  it('carries the room, which is the only thing on a sticker that says where to walk', () => {
    const values = tokenValuesFor(grades, 'en', student(), { ...BINDING, location: 'Room 104' });
    expect(values.location).toBe('Room 104');
  });

  it('sends an empty room rather than none, so a line that is only the room drops', () => {
    /*
     * Most gatherings have no location typed. Empty is what `fillLabelTemplate`
     * reads as nothing — the same distinction `nickname` draws — so a template
     * line carrying only this token prints nothing instead of a blank sticker,
     * and one carrying a caption beside it is what `requiresValue` is for.
     */
    expect(tokenValuesFor(grades, 'en', student(), BINDING).location).toBe('');
    expect(
      tokenValuesFor(grades, 'en', student(), { ...BINDING, location: null }).location,
    ).toBe('');
  });

  it('splits the stored composite into a first name and a nickname', () => {
    const values = tokenValuesFor(grades, 'en', student({ firstName: 'Benson “蔡秉洲”' }), BINDING);

    expect(values.firstName).toBe('Benson');
    expect(values.nickname).toBe('蔡秉洲');
  });

  it('leaves a plain first name alone and reports no nickname', () => {
    const values = tokenValuesFor(grades, 'en', student({ firstName: 'Ada' }), BINDING);

    expect(values.firstName).toBe('Ada');
    // Empty rather than absent: the kiosk looked, and there is none.
    expect(values.nickname).toBe('');
  });

  it('never puts the quotes on a label', () => {
    // The regression itself, stated in the terms the label cares about: whatever
    // the roster row holds, nothing typographic reaches the sticker.
    for (const name of ['Benson “蔡秉洲”', 'Jonathan “Jonny”', 'Ada']) {
      const values = tokenValuesFor(grades, 'en', student({ firstName: name }), BINDING);
      expect(values.firstName).not.toMatch(/[“”"]/);
      expect(values.nickname).not.toMatch(/[“”"]/);
    }
  });

  it('answers the rest of the row the way the label editor promises', () => {
    const values = tokenValuesFor(grades, 'en', student(), BINDING);

    expect(values.lastName).toBe('Lovelace');
    // No full stop — a template that wants one says `{{lastInitial}}.`
    expect(values.lastInitial).toBe('L');
    expect(values.grade).toBe('8th grade');
    expect(values.eventTitle).toBe('Sunday Nursery');
  });

  it('gives a child with nothing on file empty strings rather than gaps', () => {
    const values = tokenValuesFor(grades, 'en', student({ lastName: '', grade: null }), BINDING);

    expect(values.lastName).toBe('');
    expect(values.lastInitial).toBe('');
    expect(values.grade).toBe('');
  });

  it('leaves allergy for the rasteriser to fold in', () => {
    // It is the one value the roster row cannot answer; `allergyFor` adds it at
    // rasterise time, and absent reads as empty until it does.
    expect(tokenValuesFor(grades, 'en', student({ hasAllergies: true }), BINDING).allergy).toBeUndefined();
  });

  describe('the two the clock answers', () => {
    /*
     * Asserted by what they must *not* carry rather than by their exact text,
     * because the locale is the device's and a kiosk in Taipei is as ordinary
     * as one in Texas. What is not negotiable is the width: this is 62mm of
     * tape, most of it already spent on a child's name.
     */
    it('dates the label without the year', () => {
      const date = tokenValuesFor(grades, 'en', student(), BINDING).date ?? '';
      const year = String(new Date().getFullYear());

      expect(date).not.toBe('');
      expect(date).not.toContain(year);
      expect(date.length).toBeLessThanOrEqual(12);
    });

    it('times it to the minute, not the second', () => {
      const time = tokenValuesFor(grades, 'en', student(), BINDING).time ?? '';

      // A sticker that says 7:04:31 PM is reporting on the printer, not on the
      // check-in.
      expect(time).not.toMatch(/\d:\d\d:\d\d/);
      expect(time).toMatch(/\d/);
    });

    it('says when the child arrived, for a tag the printer owed', () => {
      /* A sticker printed twenty minutes late still belongs to the check-in it
         was taken for: `{{time}}` on a nursery tag is what the room reads for
         how long a child has been here, so a tag saying 9:40 for a child who
         walked in at 9:12 is a tag read wrongly. See `../owed.ts`. */
      const arrived = new Date();
      arrived.setHours(9, 12, 0, 0);
      const { time = '', date = '' } = tokenValuesFor(
        grades,
        'en',
        student(),
        BINDING,
        arrived.getTime(),
      );

      expect(time).toBe(arrived.toLocaleTimeString('en', { hour: 'numeric', minute: '2-digit' }));
      expect(date).toBe(arrived.toLocaleDateString('en', { month: 'short', day: 'numeric' }));
    });

    it('builds its formatters once for a family, not once per child', () => {
      const Real = Intl.DateTimeFormat;
      let built = 0;
      class Counting extends Real {
        constructor(...args: ConstructorParameters<typeof Real>) {
          super(...args);
          built += 1;
        }
      }
      Intl.DateTimeFormat = Counting as unknown as typeof Real;
      try {
        const at = Date.UTC(2026, 1, 15, 15, 32);
        // A locale no other case here asks for, so the pair is built in sight.
        for (let child = 0; child < 8; child += 1) {
          const { date, time } = tokenValuesFor(grades, 'fr', student(), BINDING, at);
          expect(date).toBe(new Date(at).toLocaleDateString('fr', { month: 'short', day: 'numeric' }));
          expect(time).toBe(new Date(at).toLocaleTimeString('fr', { hour: 'numeric', minute: '2-digit' }));
        }
        expect(built).toBe(2);
      } finally {
        Intl.DateTimeFormat = Real;
      }
    });

    it('follows a tablet whose time zone is put right while the kiosk is open', () => {
      /* The zone is moved by standing in for the two things that read it, the
         clock's offset and a new formatter's default, and not by assigning
         `process.env.TZ`. The mutation run puts every test on a worker thread,
         where that assignment does nothing (see `vitest.mutation.config.ts`),
         and one failing test there stops the whole run. */
      const at = Date.UTC(2026, 1, 15, 15, 32);
      const Real = Intl.DateTimeFormat;
      let zone = { name: 'America/New_York', offset: 300 };
      class Zoned extends Real {
        constructor(locale?: string, options?: Intl.DateTimeFormatOptions) {
          super(locale, { timeZone: zone.name, ...options });
        }
      }
      vi.spyOn(Date.prototype, 'getTimezoneOffset').mockImplementation(() => zone.offset);
      Intl.DateTimeFormat = Zoned as unknown as typeof Real;
      try {
        // A locale no other case here asks for, so no formatter is held already.
        expect(tokenValuesFor(grades, 'en-AU', student(), BINDING, at).time).toMatch(/^10:32/);
        zone = { name: 'America/Los_Angeles', offset: 480 };
        expect(tokenValuesFor(grades, 'en-AU', student(), BINDING, at).time).toMatch(/^7:32/);
      } finally {
        Intl.DateTimeFormat = Real;
      }
    });

    it('says today, and this hour', () => {
      const { date = '', time = '' } = tokenValuesFor(grades, 'en', student(), BINDING);
      const now = new Date();

      // A sticker is handed over within a second of being asked for, so these
      // are the wall clock and not anything cached from when the kiosk booted.
      expect(date).toContain(String(now.getDate()));
      expect(time).toContain(String(now.getMinutes()).padStart(2, '0'));
    });
  });
});
