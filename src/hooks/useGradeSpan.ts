/**
 * A gathering's grades in a few words: "K to 5th", "Pre-K and no grade".
 *
 * Its own file rather than a member of `usePureStrings.ts`: the lobby kiosk
 * imports that one, and it would drag these strings into the kiosk's catalogue
 * for a line the kiosk never draws.
 */
import { useCallback } from 'react';
import { useTranslations } from 'use-intl';
import { useGrades } from '@/hooks/usePureStrings';
import type { GatheringGrades } from '@/lib/gatheringGrades';
import { gradeDescription, gradeName } from '@/lib/grades';

/** Null for a gathering that is for every grade. */
export function useGradeSpan(): (range: GatheringGrades | null | undefined) => string | null {
  const names = useGrades();
  const t = useTranslations('GradeRange');
  return useCallback(
    (range) => {
      if (!range) return null;
      const grades =
        range.from === range.to
          ? gradeDescription(names, range.from)
          : t('span', { from: gradeName(names, range.from), to: gradeName(names, range.to) });
      return range.includeNoGrade ? t('withNoGrade', { grades }) : grades;
    },
    [names, t],
  );
}
