import { describe, expect, it } from 'vitest';
import { GRADES } from '@/types';
import {
  HIGHEST_GRADE,
  isForGrade,
  LOWEST_GRADE,
  sanitizeGatheringGrades,
} from '@/lib/gatheringGrades';

describe('sanitizeGatheringGrades', () => {
  it('reads a range back as it was written, and nothing else on it', () => {
    expect(
      sanitizeGatheringGrades({ from: 0, to: 5, includeNoGrade: true, stray: 'key' }),
    ).toEqual({ from: 0, to: 5, includeNoGrade: true });
  });

  it('takes a single grade, and both ends of the ladder', () => {
    expect(sanitizeGatheringGrades({ from: -1, to: -1 })).toEqual({
      from: -1,
      to: -1,
      includeNoGrade: false,
    });
    expect(sanitizeGatheringGrades({ from: -1, to: 12 })).not.toBeNull();
  });

  it('is every grade for anything that is not a range', () => {
    // Null rather than a repair: a list of everybody is only long, and a guess
    // at what a broken range meant could leave a child off it.
    for (const value of [
      null,
      undefined,
      'K-5',
      7,
      {},
      { from: 0 },
      { to: 5 },
      { from: 6, to: 5 },
      { from: -2, to: 5 },
      { from: 0, to: 13 },
      { from: 0.5, to: 5 },
      { from: '0', to: '5' },
    ]) {
      expect(sanitizeGatheringGrades(value)).toBeNull();
    }
  });

  it('spans exactly the grades the app has', () => {
    expect([LOWEST_GRADE, HIGHEST_GRADE]).toEqual([GRADES[0], GRADES.at(-1)]);
  });
});

describe('isForGrade', () => {
  const kids = { from: 0, to: 5, includeNoGrade: false };

  it('includes both ends', () => {
    expect([-1, 0, 5, 6].map((grade) => isForGrade(kids, grade))).toEqual([
      false,
      true,
      true,
      false,
    ]);
  });

  it('leaves no grade out unless asked for', () => {
    expect(isForGrade(kids, null)).toBe(false);
    expect(isForGrade({ ...kids, includeNoGrade: true }, null)).toBe(true);
  });

  it('is for everybody when there is no range', () => {
    expect(isForGrade(null, null)).toBe(true);
    expect(isForGrade(undefined, 9)).toBe(true);
  });
});
