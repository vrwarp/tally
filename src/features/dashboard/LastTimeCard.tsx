/**
 * How the last one went, against how they usually go.
 *
 * The head count, the ordinary one to read it against, and the nights before it
 * as bars, each of which opens that night's own page. The attendance export
 * sits here too, because this is where somebody who has just read the number
 * goes looking for the spreadsheet of it.
 *
 * Drawn by hand: no chart library is installed and none is warranted for eight
 * bars that answer "are we growing or shrinking?".
 */
import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { Button, Card, CardHeader } from '@/components/ui';
import {
  checkOutRate,
  computeAttendanceTrend,
  usualCount,
  type Gathering,
} from '@/features/dashboard/insights';
import { AttendanceGridModal } from '@/features/events/AttendanceGridModal';
import { cn } from '@/lib/cn';
import { useTimeFormats } from '@/hooks/useTimeFormats';
import { useTranslations } from 'use-intl';

/** Tallest bar, in px. Fixed pixels rather than percentages so the bar heights
 *  do not depend on a flex container resolving its own height first. */
const MAX_BAR_PX = 88;
const MIN_BAR_PX = 4;

/**
 * The placeholder chart's bars.
 *
 * One of them is `MAX_BAR_PX` because the tallest real bar always is, so the
 * placeholder is exactly as tall as the chart it stands in for.
 */
const PLACEHOLDER_BARS = [40, 62, 30, MAX_BAR_PX, 52, 36, 68, 44] as const;

export interface LastTimeCardProps {
  gatheringKey: string;
  /** Null until its registers have been read. */
  gathering: Gathering | null;
}

export function LastTimeCard({ gatheringKey, gathering }: LastTimeCardProps) {
  const time = useTimeFormats();
  const t = useTranslations('Insights');
  const [exporting, setExporting] = useState(false);

  const nights = useMemo(
    () => (gathering ? computeAttendanceTrend(gathering.snapshots) : []),
    [gathering],
  );
  const last = gathering?.snapshots[0] ?? null;
  const usual = gathering ? usualCount(gathering) : null;
  const rate = gathering ? checkOutRate(gathering.snapshots) : null;
  const peak = nights.reduce((max, night) => Math.max(max, night.count), 0);
  const height = (count: number) =>
    peak > 0 ? Math.max(MIN_BAR_PX, Math.round((count / peak) * MAX_BAR_PX)) : MIN_BAR_PX;

  return (
    <Card>
      <CardHeader
        title={last ? t('came', { count: last.presentStudentIds.size }) : '—'}
        description={
          last
            ? usual === null
              ? t('lastFirst', { date: time.weekdayDate(last.event.startAt) })
              : t('lastUsually', { date: time.weekdayDate(last.event.startAt), count: usual })
            : t('reading')
        }
        action={
          <Button variant="secondary" size="md" onClick={() => setExporting(true)}>
            {t('exportAttendance')}
          </Button>
        }
      />

      <div className="px-3 pb-3 pt-3">
        {gathering ? (
          <ul className="flex items-end gap-1.5">
            {nights.map((night, index) => (
              <li key={night.id} className="min-w-0 flex-1">
                <Link
                  to={`/events/${night.eventIds[0]!}`}
                  aria-label={
                    night.extra
                      ? t('nightExtraLabel', {
                          date: time.weekdayDate(night.date),
                          count: night.count,
                        })
                      : t('nightLabel', { date: time.weekdayDate(night.date), count: night.count })
                  }
                  className="group flex flex-col items-center justify-end gap-1 rounded-md"
                >
                  <span className="text-[10px] font-semibold tabular-nums text-ink-400">
                    {night.count}
                  </span>
                  <span
                    aria-hidden="true"
                    style={{ height: `${height(night.count)}px` }}
                    className={cn(
                      'block w-full rounded-t-md',
                      // An extra date is outlined rather than filled: it
                      // happened, and it is not one of the usual nights.
                      night.extra
                        ? 'border border-dashed border-brand-400 bg-brand-500/10'
                        : index === nights.length - 1
                          ? 'bg-brand-400'
                          : 'bg-brand-500/35 group-hover:bg-brand-500/60',
                    )}
                  />
                  <span className="w-full truncate text-center text-[10px] text-ink-500">
                    {time.shortDate(night.date)}
                  </span>
                </Link>
              </li>
            ))}
          </ul>
        ) : (
          /* The chart's own boxes with the ink taken out, so the registers
             landing paint bars rather than moving what is under this card. */
          <div aria-hidden="true" className="flex items-end gap-1.5">
            {PLACEHOLDER_BARS.map((bar, index) => (
              <div key={index} className="flex min-w-0 flex-1 flex-col items-center gap-1">
                <span className="text-[10px] font-semibold text-transparent">0</span>
                <div
                  style={{ height: `${bar}px` }}
                  className="w-full animate-pulse rounded-t-md bg-ink-800/60"
                />
                <span className="text-[10px] text-transparent">0</span>
              </div>
            ))}
          </div>
        )}

        <p className="mt-3 border-t border-ink-800 pt-2 text-xs text-ink-500">
          {gathering ? t('nightsHint', { count: nights.length }) : t('reading')}
          {/* A record of what got written down, not a score: attendance never
              depends on it. */}
          {rate === null ? null : <> · {t('checkedOutRate', { rate })}</>}
        </p>
      </div>

      {exporting ? (
        <AttendanceGridModal
          open
          initialChain={gatheringKey}
          onClose={() => setExporting(false)}
        />
      ) : null}
    </Card>
  );
}
