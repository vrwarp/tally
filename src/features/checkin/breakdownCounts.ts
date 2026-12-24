/**
 * The arithmetic behind the check-in breakdown: who is here, by grade and by
 * gender. Pure, so the screen and its tests read the same numbers.
 *
 * Gender is only ever a count on this screen. It is never drawn on a child's
 * row and never offered as a filter, because a list narrowed to one gender is
 * a list of named minors labelled by it — see `docs/minors-data.md`.
 */
import type { GenderCounts, GradeBreakdown } from '@/features/roster/predictiveRoster';
import type { Grade } from '@/types';

/**
 * The count the breakdown follows: in the room on a gathering that hands
 * children back, checked in everywhere else — the same unit the header leads
 * with, so the two can never disagree.
 */
export function unitOf(row: GradeBreakdown, tracksCheckOut: boolean): GenderCounts {
  return tracksCheckOut ? row.inRoom : row.present;
}

export function totalOf(counts: GenderCounts): number {
  return counts.male + counts.female + counts.unset;
}

/**
 * Everybody the header is counting, whatever grade the list below it has been
 * narrowed to: the header speaks for the gathering.
 */
export function sumOf(rows: readonly GradeBreakdown[], tracksCheckOut: boolean): GenderCounts {
  const sum: GenderCounts = { male: 0, female: 0, unset: 0 };
  for (const row of rows) {
    const counts = unitOf(row, tracksCheckOut);
    sum.male += counts.male;
    sum.female += counts.female;
    sum.unset += counts.unset;
  }
  return sum;
}

/**
 * Whether the boys/girls split says anything.
 *
 * A people backend that holds no gender at all — or a roster read from a
 * server older than the field — puts everybody in `unset`, and a summary
 * reading "9 not set" is noise in the header. Nobody here yet is different:
 * there is nothing to split, but nothing says the split is missing either.
 */
export function isGendered(sum: GenderCounts): boolean {
  return sum.male + sum.female > 0 || sum.unset === 0;
}

/** The desktop table's open/closed state, remembered per device. */
const BAND_KEY = 'tally.checkin.breakdownBand';

/** Never throws: private-mode Safari throws on `localStorage`. */
export function readBandOpen(): boolean {
  try {
    return window.localStorage.getItem(BAND_KEY) === 'open';
  } catch {
    return false;
  }
}

export function writeBandOpen(open: boolean): void {
  try {
    if (open) window.localStorage.setItem(BAND_KEY, 'open');
    else window.localStorage.removeItem(BAND_KEY);
  } catch {
    // A preference that does not stick is a preference, not an error.
  }
}

/** Whether this church records gender, as of the last time this device looked. */
const GENDER_KEY = 'tally.checkin.recordsGender';

export function readRecordsGender(): boolean {
  try {
    return window.localStorage.getItem(GENDER_KEY) === 'yes';
  } catch {
    return false;
  }
}

export function writeRecordsGender(records: boolean): void {
  try {
    if (records) window.localStorage.setItem(GENDER_KEY, 'yes');
    else window.localStorage.removeItem(GENDER_KEY);
  } catch {
    // The line is a moment late next time, which is where it started.
  }
}

/** Below this many people a middle grade is a guess about one or two of them. */
const ENOUGH_FOR_A_GRADE = 3;

/**
 * The middle grade of the people this gathering has: its regulars, and whoever
 * is checked in tonight. Null when there are too few to say, as on a new
 * gathering's first night, and never a grade invented from nothing.
 */
export function usualGrade(breakdown: readonly GradeBreakdown[]): Grade | null {
  const counts = breakdown
    .flatMap((row) =>
      row.grade === null
        ? []
        : [{ grade: row.grade, count: Math.max(row.usual, totalOf(row.present)) }],
    )
    .sort((a, b) => a.grade - b.grade);
  const total = counts.reduce((sum, row) => sum + row.count, 0);
  if (total < ENOUGH_FOR_A_GRADE) return null;

  let seen = 0;
  for (const row of counts) {
    seen += row.count;
    if (seen * 2 >= total) return row.grade;
  }
  return null;
}
