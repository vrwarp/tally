import { useTranslations } from 'use-intl';
import type { GradeChoice } from '@/features/roster/predictiveRoster';
import { useGrades } from '@/hooks/usePureStrings';
import { gradeDescription, gradeName, type GradeStrings } from '@/lib/grades';

/** "8th", or "No grade" for the children nobody has one for. */
export function gradeChoiceName(names: GradeStrings, grade: GradeChoice): string {
  return grade === null ? names('none') : gradeName(names, grade);
}

/** The same with its noun: "8th grade". */
export function gradeChoiceDescription(names: GradeStrings, grade: GradeChoice): string {
  return grade === null ? names('none') : gradeDescription(names, grade);
}

/**
 * What the list is narrowed to, in words. Empty when it is not.
 *
 * `short` is for the button, beside three tabs on a phone; `long` is for a
 * sentence. Past two grades the names are longer than either has room for, so
 * the count carries it instead.
 */
export function useGradeSummary(grades: readonly GradeChoice[]): { short: string; long: string } {
  const t = useTranslations('CheckIn');
  const names = useGrades();
  if (grades.length === 0) return { short: '', long: '' };
  if (grades.length > 2) {
    const count = t('someGrades', { count: grades.length });
    return { short: count, long: count };
  }
  const short = grades.map((grade) => gradeChoiceName(names, grade)).join(', ');
  return { short, long: grades.length === 1 ? gradeChoiceDescription(names, grades[0]!) : short };
}
