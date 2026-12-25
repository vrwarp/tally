/**
 * How the last one went, and the ones before it.
 *
 * The head count, and the nights before it as bars, each of which opens that
 * night's own page. No "usually", and nothing said about which way it is going:
 * at twenty-five people three away with a cold would read as a trend, and the
 * counts are right here for somebody who knows why. The attendance export
 * sits here too, because this is where somebody who has just read the number
 * goes looking for the spreadsheet of it.
 *
 * Drawn by hand: no chart library is installed and none is warranted for eight
 * bars.
 */
import { memo, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { Button, Card } from '@/components/ui';
import {
  checkOutRate,
  computeAttendanceTrend,
  type Gathering,
} from '@/features/dashboard/insights';
import { AttendanceGridModal } from '@/features/events/AttendanceGridModal';
import { cn } from '@/lib/cn';
import { useTimeFormats } from '@/hooks/useTimeFormats';
import { useTranslations } from 'use-intl';

/** Tallest bar, in px. Fixed pixels rather than percentages so the bar heights
 *  do not depend on a flex container resolving its own height first. */
const MAX_BAR_PX = 132;
const MIN_BAR_PX = 4;

/**
 * The placeholder chart's bars.
 *
 * One of them is `MAX_BAR_PX` because the tallest real bar always is, so the
 * placeholder is exactly as tall as the chart it stands in for.
 */
const PLACEHOLDER_BARS = [80, 102, 66, MAX_BAR_PX, 92, 70, 110, 84] as const;

export interface LastTimeCardProps {
  gatheringKey: string;
  /** Null until its registers have been read. */
  gathering: Gathering | null;
}

/** Memoised for the reason `MiaList` is; the attendance grid opens inside it. */
export const LastTimeCard = memo(function LastTimeCard({ gatheringKey, gathering }: LastTimeCardProps) {
  const time = useTimeFormats();
  const t = useTranslations('Insights');
  const [exporting, setExporting] = useState(false);

  const nights = useMemo(
    () => (gathering ? computeAttendanceTrend(gathering.snapshots) : []),
    [gathering],
  );
  const last = gathering?.snapshots[0] ?? null;
  const rate = gathering ? checkOutRate(gathering.snapshots) : null;
  const peak = nights.reduce((max, night) => Math.max(max, night.count), 0);
  const height = (count: number) =>
    peak > 0 ? Math.max(MIN_BAR_PX, Math.round((count / peak) * MAX_BAR_PX)) : MIN_BAR_PX;

  return (
    <Card className="p-5 lg:flex lg:gap-12 lg:p-6">
      <div className="flex items-start justify-between gap-4 lg:w-52 lg:shrink-0 lg:flex-col">
        <div>
          <h2 className="text-4xl font-bold leading-none tabular-nums text-ink-50">
            {last ? t('came', { count: last.presentStudentIds.size }) : '\u00a0'}
          </h2>
          <p className="mt-2 text-sm text-ink-500">
            {last ? time.weekdayDate(last.event.startAt) : t('reading')}
          </p>
          {/* A record of what got written down, not a score: attendance never
              depends on it. */}
          {rate === null ? null : (
            <p className="text-sm text-ink-500">{t('checkedOutRate', { rate })}</p>
          )}
        </div>
        <Button variant="secondary" size="md" onClick={() => setExporting(true)}>
          {t('exportAttendance')}
        </Button>
      </div>

      <div className="mt-6 min-w-0 flex-1 lg:mt-0">
        {gathering ? (
          /* Newest at the right whatever number there are, and a widest a bar can
             be, so a program's first two nights are two bars and not two walls. */
          <ul className="flex items-end justify-end gap-2 lg:gap-5">
            {nights.map((night, index) => (
              <li key={night.id} className="min-w-0 max-w-14 lg:max-w-20 flex-1">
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
                  className="group flex flex-col items-center justify-end rounded-md"
                >
                  <span
                    className={cn(
                      'text-sm font-semibold tabular-nums',
                      index === nights.length - 1 ? 'text-ink-50' : 'text-ink-400',
                    )}
                  >
                    {night.count}
                  </span>
                  <span
                    aria-hidden="true"
                    style={{ height: `${height(night.count)}px` }}
                    className={cn(
                      'mt-1.5 block w-full rounded-md',
                      // An extra date is outlined rather than filled: it
                      // happened, and it is not one of the usual nights.
                      night.extra
                        ? 'border border-dashed border-ink-500'
                        : index === nights.length - 1
                          ? 'bg-brand-400'
                          : 'bg-ink-700 group-hover:bg-ink-600',
                    )}
                  />
                  <span className="mt-2 w-full truncate text-center text-[11px] text-ink-500 lg:text-xs">
                    {time.shortDate(night.date)}
                  </span>
                </Link>
              </li>
            ))}
          </ul>
        ) : (
          /* The chart's own boxes with the ink taken out, so the registers
             landing paint bars rather than moving what is under this card. */
          <div aria-hidden="true" className="flex items-end justify-end gap-2 lg:gap-5">
            {PLACEHOLDER_BARS.map((bar, index) => (
              <div key={index} className="flex min-w-0 max-w-14 lg:max-w-20 flex-1 flex-col items-center">
                <span className="text-sm">{'\u00a0'}</span>
                <div
                  style={{ height: `${bar}px` }}
                  className="mt-1.5 w-full animate-pulse rounded-md bg-ink-800/60"
                />
                <span className="mt-2 text-[11px] lg:text-xs">{'\u00a0'}</span>
              </div>
            ))}
          </div>
        )}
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
});
