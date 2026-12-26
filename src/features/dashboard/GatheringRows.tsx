/**
 * Every gathering at a glance: how many came last time, and who is new.
 *
 * One large number, a plain chart of the weeks before it, and the names. The
 * first version of this also printed the count and the date of every bar and
 * the day each new face first came, which came to sixty small figures for four
 * gatherings and nothing to look at first. All of it is a tap away, on the
 * gathering's own page.
 *
 * Nothing is said about the numbers. At twenty-five people three away with a
 * cold is an eighth of the room, so an arrow, a percentage or a "usually" would
 * be a verdict on noise. The bars start at nought for the same reason: two
 * people fewer has to look like two people fewer.
 */
import { memo } from 'react';
import { Link } from 'react-router-dom';
import { Card } from '@/components/ui';
import type { AttendancePoint } from '@/features/dashboard/insights';
import { cn } from '@/lib/cn';
import { useTimeFormats } from '@/hooks/useTimeFormats';
import { useTranslations } from 'use-intl';

export interface GatheringRow {
  key: string;
  title: string;
  /** Oldest first, at most eight. Null while the registers are being read. */
  nights: readonly AttendancePoint[] | null;
  /** Names, newest first. Null while the roster they come from is being read. */
  faces: readonly string[] | null;
  /** It began inside these weeks, so its first night is not a list of names. */
  opened: boolean;
}

export interface RestingRow {
  key: string;
  title: string;
  lastHeldAt: Date;
}

const NIGHTS = 8;
/** What fits a line on a phone; the page behind it has them all. */
const FACES_SHOWN = 3;
const MAX_BAR_PX = 56;
const MIN_BAR_PX = 3;

/** Where one gathering's page lives. The key can be any chain id, so: encoded. */
function gatheringPath(key: string): string {
  return `/dashboard?gathering=${encodeURIComponent(key)}`;
}

/**
 * Memoised: a night at the door moves the roster on every check-in, and none of
 * those changes a card unless it is a new face.
 */
export const GatheringRows = memo(function GatheringRows({
  rows,
}: {
  rows: readonly GatheringRow[];
}) {
  const time = useTimeFormats();
  const t = useTranslations('Insights');

  return (
    <ul className="grid gap-4 lg:grid-cols-2 lg:gap-6">
      {rows.map(({ key, title, nights, faces, opened }) => {
        const last = nights?.[nights.length - 1] ?? null;
        return (
          <li key={key} className="min-w-0">
            <Link
              to={gatheringPath(key)}
              className="group flex h-full flex-col overflow-hidden rounded-2xl bg-ink-900 ring-1 ring-ink-800 hover:ring-ink-700 active:bg-ink-800/50"
            >
              <span className="flex-1 p-5 lg:px-6">
                <span className="block truncate text-base font-semibold text-ink-200 group-hover:text-brand-300">
                  {title}
                </span>
                <span className="mt-3 flex items-end justify-between gap-6">
                  <span>
                    <span className="block text-5xl font-bold leading-none tabular-nums text-ink-50">
                      {last ? last.count : nights ? '0' : '\u00a0'}
                    </span>
                    <span className="mt-2 block text-sm text-ink-500">
                      {last ? time.weekdayDate(last.date) : nights ? t('rowNobody') : '\u00a0'}
                    </span>
                  </span>
                  <Bars nights={nights} />
                </span>
              </span>
              {/* On every card, so the same answer is in the same place on each
                  and a pair stays level, and in color only where there is a
                  name in it: the green is what to look at. */}
              <span
                className={cn(
                  'flex gap-1.5 px-5 py-3.5 text-base text-ink-100 lg:px-6',
                  faces?.length ? 'bg-present-500/15' : 'bg-ink-800/50',
                )}
              >
                <Faces faces={faces} opened={opened} />
              </span>
            </Link>
          </li>
        );
      })}
    </ul>
  );
});

function Faces({ faces, opened }: { faces: readonly string[] | null; opened: boolean }) {
  const t = useTranslations('Insights');
  if (!faces) return '\u00a0';
  if (faces.length === 0) {
    return <span className="truncate text-ink-400">{t(opened ? 'justStarted' : 'nobodyNew')}</span>;
  }

  const shown = faces.length > FACES_SHOWN + 1 ? faces.slice(0, FACES_SHOWN) : faces;
  const more = faces.length - shown.length;
  return (
    <>
      <span className="shrink-0 font-semibold text-present-300">{t('new')}</span>{' '}
      <span className="min-w-0 truncate">{shown.join(', ')}</span>{' '}
      {more > 0 ? <span className="shrink-0">{t('newMore', { count: more })}</span> : null}
    </>
  );
}

/** The last eight nights, newest at the right, whatever number there are. */
function Bars({ nights }: { nights: readonly AttendancePoint[] | null }) {
  const t = useTranslations('Insights');
  const peak = (nights ?? []).reduce((max, night) => Math.max(max, night.count), 0);
  if (nights && nights.length < 2) return null;

  return (
    <>
      {nights ? (
        <span className="sr-only">
          {t('weeksBefore', {
            counts: nights
              .slice(0, -1)
              .reverse()
              .map((night) => night.count)
              .join(', '),
          })}
        </span>
      ) : null}
      <span aria-hidden="true" className="flex items-end gap-1.5" style={{ height: MAX_BAR_PX }}>
        {(nights ?? Array.from({ length: NIGHTS }, () => null)).map((night, index, all) => (
          <span
            key={night?.id ?? index}
            style={{
              height: night
                ? Math.max(MIN_BAR_PX, Math.round((night.count / Math.max(1, peak)) * MAX_BAR_PX))
                : MIN_BAR_PX,
            }}
            className={cn(
              'block w-4 rounded-sm sm:w-5',
              !night
                ? 'animate-pulse bg-ink-800'
                : index === all.length - 1
                  ? 'bg-brand-400'
                  : 'bg-ink-700',
            )}
          />
        ))}
      </span>
    </>
  );
}

/** Gatherings that have stopped meeting. Their history is still a tap away. */
export function RestingList({ rows }: { rows: readonly RestingRow[] }) {
  const time = useTimeFormats();
  const t = useTranslations('Insights');
  if (rows.length === 0) return null;

  return (
    <Card>
      <h2 className="px-5 pt-5 text-lg lg:px-6 font-semibold text-ink-50">{t('resting')}</h2>
      <ul className="px-5 pb-2 pt-1 lg:px-6">
        {rows.map((row) => (
          <li key={row.key} className="border-b border-ink-800 last:border-0">
            <Link
              to={gatheringPath(row.key)}
              className="flex min-h-12 flex-wrap items-center justify-between gap-x-4 text-base text-ink-100 hover:text-brand-300"
            >
              {row.title}
              <span className="text-sm text-ink-500">
                {t('lastMet', { date: time.weekdayDate(row.lastHeldAt) })}
              </span>
            </Link>
          </li>
        ))}
      </ul>
    </Card>
  );
}
