/**
 * Who is here, by grade and by gender — the three surfaces of one table.
 *
 * - `GenderSummary`, the one line under the header's count: "4 boys · 5
 *   girls". It answers the coordinator's question (do I need another female
 *   leader in the girls' room?) without a tap, which is why it is always on.
 * - `BreakdownSheet`, what tapping the count opens on a phone: every grade,
 *   split by gender, against how many usually come. A grade row is a button
 *   that narrows the roster to that grade and closes the sheet, which is the
 *   two-tap path from "2nd usually has 3 and has 1" to the names.
 * - `BreakdownBand`, the same table transposed across a laptop's width, closed
 *   by default and remembered per device, with Copy for the ministry report.
 *
 * Gender is only ever a count. It is never on a child's row and never a
 * filter: a list narrowed to one gender is a list of named minors labelled by
 * it. The words are "boys" and "girls", mapped from the stored `male` and
 * `female`, because this is a children's screen; the editor and the exports
 * keep the record's own words. "Not set" is the editor's word for a blank, so
 * the gap points at where it is fixed.
 *
 * The count follows the header's unit — in room on a gathering that hands
 * children back, checked in everywhere else — so the header and the table can
 * never disagree. Explored in `uxr/` against six journeys; see
 * `docs/refinements.md`.
 */
import { memo, useState } from 'react';
import { useTranslations } from 'use-intl';
import { Button, Modal } from '@/components/ui';
import { useToast } from '@/context/toastContext';
import type { GenderCounts, GradeBreakdown, GradeChoice } from '@/features/roster/predictiveRoster';
import { useGrades } from '@/hooks/usePureStrings';
import { cn } from '@/lib/cn';
import { gradeName } from '@/lib/grades';
import type { Grade } from '@/types';
import { isGendered, sumOf, totalOf, unitOf } from './breakdownCounts';

const CHEVRON = (
  <svg aria-hidden="true" viewBox="0 0 20 20" fill="none" className="size-3.5 shrink-0 text-brand-300">
    <path d="m5 8 5 5 5-5" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" />
  </svg>
);

/** "4 boys · 5 girls", plus "· 1 not set" only when somebody is. */
function useSummary() {
  const t = useTranslations('Breakdown');
  return (sum: GenderCounts) =>
    sum.unset > 0
      ? t('summaryWithUnset', { boys: sum.male, girls: sum.female, unset: sum.unset })
      : t('summary', { boys: sum.male, girls: sum.female });
}

/**
 * The line under the count. Renders nothing when the split would say nothing —
 * nobody here yet, or a backend that holds no gender at all.
 */
export function GenderSummary({
  sum,
  expanded,
  onPress,
  holdsLine = false,
}: {
  sum: GenderCounts;
  expanded: boolean;
  onPress: () => void;
  /**
   * Keeps the line's height while it has nothing to say, so that the first
   * check-in of the night does not push the whole roster down by it.
   */
  holdsLine?: boolean;
}) {
  const summary = useSummary();
  if (totalOf(sum) === 0 || !isGendered(sum)) {
    return holdsLine ? <div className="-mb-2.5 -mt-2 min-h-11 pointer-fine:min-h-8" /> : null;
  }
  return (
    <div className="-mb-2.5 -mt-2 flex justify-end">
      <button
        type="button"
        onClick={onPress}
        aria-haspopup="dialog"
        aria-expanded={expanded}
        className="-mr-2 flex min-h-11 items-center gap-1.5 rounded-full px-2 text-sm font-medium tabular-nums whitespace-nowrap text-ink-300 hover:bg-ink-900 active:bg-ink-900 pointer-fine:min-h-8 pointer-fine:text-xs"
      >
        {summary(sum)}
        {CHEVRON}
      </button>
    </div>
  );
}

interface TableProps {
  rows: readonly GradeBreakdown[];
  tracksCheckOut: boolean;
  /** The grades the roster is narrowed to, so their rows read as chosen. */
  selected: readonly GradeChoice[];
  onPickGrade: (grade: Grade) => void;
}

/** What both tables need, worked out once. */
function useTable({ rows, tracksCheckOut }: Pick<TableProps, 'rows' | 'tracksCheckOut'>) {
  const t = useTranslations('Breakdown');
  const tCommon = useTranslations('Common');
  const names = useGrades();
  const sum = sumOf(rows, tracksCheckOut);
  const present = sumOf(rows, false);
  return {
    sum,
    usual: rows.reduce((total, row) => total + row.usual, 0),
    firstTime: rows.reduce((total, row) => total + row.firstTime, 0),
    checkedOut: tracksCheckOut ? totalOf(present) - totalOf(sum) : 0,
    gendered: isGendered(sum),
    showUnset: sum.unset > 0 && isGendered(sum),
    label: (grade: Grade | null) => (grade === null ? tCommon('noGrade') : gradeName(names, grade)),
    title: tracksCheckOut ? t('titleInRoom') : t('titlePresent'),
  };
}

/** A zero is a dash, everywhere in both tables, so a gap reads as a gap. */
function Cell({ value, className }: { value: number; className?: string }) {
  return <span className={cn(value === 0 && 'text-ink-600', className)}>{value === 0 ? '–' : value}</span>;
}

/** The facts under the sheet's title, each its own phrase. */
function Facts({ table }: { table: ReturnType<typeof useTable> }) {
  const t = useTranslations('Breakdown');
  const summary = useSummary();
  const facts = [
    table.checkedOut > 0 ? t('checkedOut', { count: table.checkedOut }) : null,
    table.gendered ? summary(table.sum) : null,
    table.firstTime > 0 ? t('firstTime', { count: table.firstTime }) : null,
  ].filter((fact): fact is string => fact !== null);
  if (facts.length === 0) return null;
  return (
    <p className="-mt-1 mb-3 text-sm tabular-nums text-ink-300">
      {facts.map((fact, index) => (
        <span key={fact}>
          {index > 0 ? <span aria-hidden="true"> · </span> : null}
          {fact}
        </span>
      ))}
    </p>
  );
}

/** The phone's sheet. A grade row narrows the roster and closes it. */
export function BreakdownSheet({
  open,
  onClose,
  ...props
}: TableProps & { open: boolean; onClose: () => void }) {
  const t = useTranslations('Breakdown');
  const tCommon = useTranslations('Common');
  const table = useTable(props);
  const { rows, tracksCheckOut, selected, onPickGrade } = props;

  const columns = cn(
    'grid items-center',
    table.gendered
      ? table.showUnset
        ? 'grid-cols-[minmax(0,1fr)_3.5rem_3.5rem_4rem_5.5rem_1rem]'
        : 'grid-cols-[minmax(0,1fr)_3.75rem_3.75rem_5.75rem_1rem]'
      : 'grid-cols-[minmax(0,1fr)_5.75rem_1rem]',
  );
  const genderCells = (counts: GenderCounts) =>
    table.gendered ? (
      <>
        <Cell value={counts.male} className="text-right" />
        <Cell value={counts.female} className="text-right" />
        {table.showUnset ? <Cell value={counts.unset} className="text-right" /> : null}
      </>
    ) : null;

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={table.title}
      size="sm"
      autoFocusField={false}
      footer={
        <Button variant="secondary" onClick={onClose}>
          {tCommon('done')}
        </Button>
      }
    >
      <Facts table={table} />
      <div
        aria-hidden="true"
        className={cn(
          columns,
          'gap-x-1 pb-1.5 text-[11px] font-semibold uppercase tracking-wide text-ink-500 [&>span]:self-end',
        )}
      >
        <span>{t('colGrade')}</span>
        {table.gendered ? (
          <>
            <span className="text-right">{t('colBoys')}</span>
            <span className="text-right">{t('colGirls')}</span>
            {table.showUnset ? <span className="text-right">{t('colUnset')}</span> : null}
          </>
        ) : null}
        <span className="text-right">{tracksCheckOut ? t('colInRoomUsual') : t('colPresentUsual')}</span>
        <span />
      </div>
      <ul className="border-b border-ink-600">
        {rows.map((row) => {
          const counts = unitOf(row, tracksCheckOut);
          const here = totalOf(counts);
          const inner = (
            <>
              <span className="font-semibold normal-nums text-ink-50">{table.label(row.grade)}</span>
              {genderCells(counts)}
              <span className="text-right">
                <span className={cn('font-bold', here === 0 ? 'text-ink-600' : 'text-ink-50')}>{here}</span>
                <span className="text-sm text-ink-500"> / {row.usual}</span>
              </span>
            </>
          );
          const line = cn(columns, 'min-h-12 w-full gap-x-1 border-t border-ink-800 text-left tabular-nums');
          return (
            <li key={row.grade ?? 'none'}>
              {row.grade === null ? (
                // Nobody can narrow to "no grade" — the filter keeps those
                // students out of every grade — so this line only counts.
                <div className={line}>
                  {inner}
                  <span />
                </div>
              ) : (
                <button
                  type="button"
                  aria-pressed={selected.includes(row.grade)}
                  aria-label={t('rowAria', {
                    grade: table.label(row.grade),
                    boys: counts.male,
                    girls: counts.female,
                    here,
                    usual: row.usual,
                  })}
                  onClick={() => {
                    onPickGrade(row.grade!);
                    onClose();
                  }}
                  className={cn(
                    line,
                    'hover:bg-ink-800 active:bg-ink-800',
                    selected.includes(row.grade) && 'bg-brand-500/10',
                  )}
                >
                  {inner}
                  <span aria-hidden="true" className="text-lg text-ink-600">›</span>
                </button>
              )}
            </li>
          );
        })}
        <li className={cn(columns, 'min-h-12 gap-x-1 border-t border-ink-600 font-bold tabular-nums text-ink-50')}>
          <span>{t('all')}</span>
          {genderCells(table.sum)}
          <span className="text-right whitespace-nowrap">
            {totalOf(table.sum)}
            <span className="text-sm font-medium text-ink-500">
              {' / '}
              {table.showUnset ? table.usual : t('usual', { count: table.usual })}
            </span>
          </span>
          <span />
        </li>
      </ul>
      <p className="mt-3 text-sm text-ink-400">{t('hintTouch')}</p>
    </Modal>
  );
}

/**
 * The laptop's table: grades across, the split down. Full width rather than a
 * popover or a side panel, because both of those cost the roster columns, and
 * a narrower row is a truncated allergy line.
 *
 * Memoised, because it stands open under the search box and nothing typed there
 * changes a number in it.
 */
export const BreakdownBand = memo(function BreakdownBand({
  onHide,
  ...props
}: TableProps & { onHide: () => void }) {
  const t = useTranslations('Breakdown');
  const { show } = useToast();
  const table = useTable(props);
  const { rows, tracksCheckOut, selected, onPickGrade } = props;
  const [copying, setCopying] = useState(false);

  const lines: { key: string; label: string; values: number[]; total: number; tone?: string }[] = [];
  if (table.gendered) {
    lines.push({ key: 'boys', label: t('colBoys'), values: rows.map((row) => unitOf(row, tracksCheckOut).male), total: table.sum.male });
    lines.push({ key: 'girls', label: t('colGirls'), values: rows.map((row) => unitOf(row, tracksCheckOut).female), total: table.sum.female });
    if (table.showUnset) {
      lines.push({ key: 'unset', label: t('colUnset'), values: rows.map((row) => unitOf(row, tracksCheckOut).unset), total: table.sum.unset });
    }
  }
  lines.push({
    key: 'here',
    label: tracksCheckOut ? t('rowInRoom') : t('rowPresent'),
    values: rows.map((row) => totalOf(unitOf(row, tracksCheckOut))),
    total: totalOf(table.sum),
    tone: 'font-bold text-ink-50',
  });
  if (table.firstTime > 0) {
    lines.push({ key: 'first', label: t('rowFirstTime'), values: rows.map((row) => row.firstTime), total: table.firstTime });
  }
  lines.push({
    key: 'usual',
    label: t('rowUsual'),
    values: rows.map((row) => row.usual),
    total: table.usual,
    tone: 'text-ink-500',
  });

  const copy = async () => {
    const header = ['', ...rows.map((row) => table.label(row.grade)), t('all')];
    const text = [header, ...lines.map((line) => [line.label, ...line.values, line.total])]
      .map((cells) => cells.join('\t'))
      .join('\n');
    setCopying(true);
    try {
      await navigator.clipboard.writeText(text);
      show(t('copied'), { tone: 'success' });
    } catch {
      show(t('copyFailed'), { tone: 'error' });
    } finally {
      setCopying(false);
    }
  };

  return (
    <section aria-label={table.title} className="mt-3 rounded-xl bg-ink-900 px-4 pt-3 pb-2 ring-1 ring-ink-800">
      <div className="mb-1 flex items-baseline gap-3">
        <h2 className="text-sm font-bold text-ink-50">{table.title}</h2>
        <p className="min-w-0 flex-1 truncate text-xs text-ink-400">{t('hintPointer')}</p>
        <button
          type="button"
          onClick={copy}
          disabled={copying}
          className="min-h-8 rounded-full px-3 text-xs font-semibold text-brand-300 ring-1 ring-ink-700 hover:bg-ink-800"
        >
          {t('copy')}
        </button>
        <button
          type="button"
          onClick={onHide}
          className="min-h-8 rounded-full px-3 text-xs font-semibold text-brand-300 ring-1 ring-ink-700 hover:bg-ink-800"
        >
          {t('hide')}
        </button>
      </div>
      <table className="w-full border-collapse text-sm tabular-nums">
        <thead>
          <tr>
            <th scope="col" className="w-36">
              <span className="sr-only">{t('colGrade')}</span>
            </th>
            {rows.map((row) => (
              <th key={row.grade ?? 'none'} scope="col" className="h-8 px-2 text-right font-semibold">
                {row.grade === null ? (
                  <span className="normal-nums text-ink-300">{table.label(null)}</span>
                ) : (
                  <button
                    type="button"
                    aria-pressed={selected.includes(row.grade)}
                    onClick={() => onPickGrade(row.grade!)}
                    className={cn(
                      'rounded-full px-2 py-0.5 normal-nums text-brand-300 hover:bg-ink-800',
                      selected.includes(row.grade) && 'bg-brand-500/20 text-brand-200',
                    )}
                  >
                    {table.label(row.grade)}
                  </button>
                )}
              </th>
            ))}
            <th scope="col" className="h-8 border-l border-ink-700 pl-3 text-right font-semibold text-ink-100">
              {t('all')}
            </th>
          </tr>
        </thead>
        <tbody>
          {lines.map((line) => (
            <tr key={line.key} className={cn('border-t border-ink-800', line.tone ?? 'text-ink-200')}>
              <th scope="row" className="h-7 text-left font-medium text-ink-400">
                {line.label}
              </th>
              {line.values.map((value, index) => (
                <td key={index} className="px-2 text-right">
                  <Cell value={value} />
                </td>
              ))}
              <td className="border-l border-ink-700 pl-3 text-right">{line.total}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  );
});
