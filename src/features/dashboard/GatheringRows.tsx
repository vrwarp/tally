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

export function GatheringRows({ rows }: { rows: readonly GatheringRow[] }) {
  const time = useTimeFormats();
  const t = useTranslations('Insights');

  return (
    <ul className="grid gap-4 lg:grid-cols-2 lg:gap-6">
      {rows.map(({ key, title, nights, faces }) => {
        const last = nights?.[nights.length - 1] ?? null;
        return (
          <li key={key} className="min-w-0">
            <Link
              to={gatheringPath(key)}
              className="group block rounded-2xl bg-ink-900 p-5 ring-1 ring-ink-800 hover:ring-ink-700 active:bg-ink-800/50 lg:p-6"
            >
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
              {/* A line whatever it says, because it is the last thing on this
                  screen to be known. */}
              <span className="mt-4 block min-h-6 text-base text-ink-100">
                {faces && faces.length > 0 ? (
                  <>
                    <span className="mr-1 font-semibold text-present-400">{t('new')}</span>{' '}
                    {faces.length > FACES_SHOWN + 1
                      ? t('newNames', {
                          names: faces.slice(0, FACES_SHOWN).join(', '),
                          count: faces.length - FACES_SHOWN,
                        })
                      : faces.join(', ')}
                  </>
                ) : null}
              </span>
            </Link>
          </li>
        );
      })}
    </ul>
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
      <ul className="pb-3 pt-1">
        {rows.map((row) => (
          <li key={row.key}>
            <Link
              to={gatheringPath(row.key)}
              className="flex min-h-12 flex-wrap items-center justify-between gap-x-4 px-5 text-base lg:px-6 text-ink-100 hover:text-brand-300"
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
