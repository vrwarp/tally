import { useGrades } from '@/hooks/usePureStrings';
import { gradeDescription, gradeName, type GradeStrings } from '@/lib/grades';
import type { Grade } from '@/types';
import { useTranslations } from 'use-intl';

/** The three keys the summary needs, as a narrow function type. */
type GradeFilterTranslator = (
  key: 'allGrades' | 'someGrades',
  values?: Record<string, number>,
) => string;

function summarise(
  t: GradeFilterTranslator,
  names: GradeStrings,
  grades: readonly Grade[],
): string {
  if (grades.length === 0) return t('allGrades');
  if (grades.length === 1) return gradeDescription(names, grades[0]!);
  // Past two, the ordinals are longer than the chip and get truncated to
  // something unreadable ("6th, 7th, 9…"), so the count carries it instead.
  if (grades.length === 2) return grades.map((grade) => gradeName(names, grade)).join(', ');
  return t('someGrades', { count: grades.length });
}

/** What the list is narrowed to, in words: "8th grade", "8th, 9th". */
export function useGradeSummary(grades: readonly Grade[]): string {
  const t = useTranslations('CheckIn');
  const names = useGrades();
  return summarise(t, names, grades);
}
