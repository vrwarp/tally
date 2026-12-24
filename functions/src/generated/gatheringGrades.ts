/*
 * GENERATED FILE — DO NOT EDIT.
 *
 * Copied from src/lib/gatheringGrades.ts by scripts/sync-functions-shared.mjs, because the
 * functions package deploys on its own and cannot import from src/. Edit the
 * original; `npm run functions:build` regenerates this, and a unit test fails
 * if the two ever disagree.
 */

/**
 * Which grades a gathering is for.
 *
 * One church roster serves every gathering, so with a youth group, a nursery
 * and a Sunday school on it the check-in list for any one of them is mostly
 * children who belong to another. A gathering can say which grades it is for,
 * and its check-in list opens on those.
 *
 * It decides what is *listed first* and nothing else. Nobody is refused at a
 * door over it: a search reaches the whole church, one tap under the list shows
 * the whole church, and somebody checked in here is on the list whatever grade
 * they are in. See `buildRoster`.
 *
 * Null, which is every gathering written before this existed, means every
 * grade: the list behaves exactly as it always has.
 *
 * Shared verbatim with the Cloud Functions, which copy it onto the document
 * they write for a night of a repeating gathering — so, like the other modules
 * in `scripts/sync-functions-shared.mjs`, it imports nothing.
 */

/** Pre-K, then Kindergarten to 12th. The same span `Grade` covers. */
export const LOWEST_GRADE = -1;
export const HIGHEST_GRADE = 12;

export interface GatheringGrades {
  /** The youngest grade, inclusive. Pre-K is -1 and Kindergarten is 0. */
  from: number;
  /** The oldest grade, inclusive. */
  to: number;
  /**
   * Whether people with no grade on file are listed too.
   *
   * Asked rather than assumed, because "no grade" is two different groups: the
   * two-year-olds a nursery is for, and the adults and unfinished records a
   * youth group is not.
   */
  includeNoGrade: boolean;
}

function gradeOrNull(value: unknown): number | null {
  return typeof value === 'number' &&
    Number.isInteger(value) &&
    value >= LOWEST_GRADE &&
    value <= HIGHEST_GRADE
    ? value
    : null;
}

/**
 * A stored value as a range, or null for one that is not a range.
 *
 * Null is the safe direction: a gathering that lists everybody is a longer
 * list, and one that lists nobody is a door with no names on it.
 */
export function sanitizeGatheringGrades(value: unknown): GatheringGrades | null {
  if (typeof value !== 'object' || value === null) return null;
  const { from, to, includeNoGrade } = value as Record<string, unknown>;
  const low = gradeOrNull(from);
  const high = gradeOrNull(to);
  if (low === null || high === null || low > high) return null;
  return { from: low, to: high, includeNoGrade: includeNoGrade === true };
}

/** Whether somebody in `grade` (null for none on file) is who a gathering is for. */
export function isForGrade(range: GatheringGrades | null | undefined, grade: number | null): boolean {
  if (!range) return true;
  if (grade === null) return range.includeNoGrade;
  return grade >= range.from && grade <= range.to;
}
