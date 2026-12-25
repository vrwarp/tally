/**
 * Which grades a gathering is for, in the event editor.
 *
 * One question until it is answered. "Every grade" is the resting state and
 * hides the other two controls, because a church with one gathering never needs
 * them; choosing a first grade brings up the last one and the question of
 * children with no grade.
 */
import { memo } from 'react';
import { CheckboxField, SelectField } from '@/components/ui';
import { useGrades } from '@/hooks/usePureStrings';
import { cn } from '@/lib/cn';
import { HIGHEST_GRADE, type GatheringGrades } from '@/lib/gatheringGrades';
import { gradeDescription } from '@/lib/grades';
import { GRADES } from '@/types';
import { useTranslations } from 'use-intl';

export interface GradeRangeFieldProps {
  value: GatheringGrades | null;
  onChange: (value: GatheringGrades | null) => void;
}

export const GradeRangeField = memo(function GradeRangeField({ value, onChange }: GradeRangeFieldProps) {
  const t = useTranslations('GradeRange');
  const names = useGrades();

  const options = (from: number) =>
    GRADES.filter((grade) => grade >= from).map((grade) => (
      <option key={grade} value={grade}>
        {gradeDescription(names, grade)}
      </option>
    ));

  const pickFrom = (raw: string) => {
    if (raw === '') {
      onChange(null);
      return;
    }
    const from = Number(raw);
    onChange({
      from,
      // Opens on the widest answer: saved half-finished, a list that runs too
      // far is only long, and one that stops short is missing children.
      to: value ? Math.max(value.to, from) : HIGHEST_GRADE,
      includeNoGrade: value?.includeNoGrade ?? false,
    });
  };

  return (
    <div className="flex flex-col gap-3">
      <div className={cn('grid items-start gap-3', value && 'grid-cols-2')}>
        <SelectField
          label={value ? t('from') : t('label')}
          value={value ? String(value.from) : ''}
          onChange={(changed) => pickFrom(changed.target.value)}
        >
          <option value="">{t('every')}</option>
          {options(GRADES[0]!)}
        </SelectField>
        {value ? (
          <SelectField
            label={t('to')}
            value={String(value.to)}
            onChange={(changed) => onChange({ ...value, to: Number(changed.target.value) })}
          >
            {options(value.from)}
          </SelectField>
        ) : null}
      </div>
      <p className="text-xs text-ink-500">{value ? t('hint') : t('hintEvery')}</p>
      {value ? (
        <CheckboxField
          label={t('noGrade')}
          hint={t('noGradeHint')}
          checked={value.includeNoGrade}
          onChange={(changed) => onChange({ ...value, includeNoGrade: changed.target.checked })}
        />
      ) : null}
    </div>
  );
});
