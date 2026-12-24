/**
 * Every gathering in one row each: how many came, and who is new.
 *
 * Those are what somebody opens this screen to see. It used to lead with how
 * many people there were to call, which is a job for whoever runs one
 * gathering, and it is on that gathering's page.
 *
 * The counts are the last eight nights as they were, with nothing said about
 * them. At twenty-five people three away with a cold is an eighth of the room,
 * so an arrow, a percentage or a "usually" would be a verdict on noise. The
 * bars start at nought for the same reason: two people fewer has to look like
 * two people fewer.
 *
 * A gathering that has stopped meeting has no last week to report. It is a name
 * at the foot, so its history is still a tap away.
 */
import type { ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { Card } from '@/components/ui';
import { NEW_FACES_WEEKS, type AttendancePoint } from '@/features/dashboard/insights';
import { cn } from '@/lib/cn';
import { useTimeFormats } from '@/hooks/useTimeFormats';
import { useTranslations } from 'use-intl';

export interface NewFace {
  id: string;
  name: string;
  at: Date;
}

export interface GatheringRow {
  key: string;
  title: string;
  /** Oldest first, at most eight. Null while the registers are being read. */
  nights: readonly AttendancePoint[] | null;
  /** Newest first. Null while the roster the names come from is being read. */
  faces: readonly NewFace[] | null;
  /** It began inside these weeks, so its first night is not a list of names. */
  opened: boolean;
}

export interface RestingRow {
  key: string;
  title: string;
  lastHeldAt: Date;
}

const NIGHTS = 8;
/** Two short lines beside the counts; the page behind it has them all. */
const FACES_SHOWN = 4;
const MAX_BAR_PX = 28;
const MIN_BAR_PX = 2;

/** Where one gathering's page lives. The key can be any chain id, so: encoded. */
function gatheringPath(key: string): string {
  return `/dashboard?gathering=${encodeURIComponent(key)}`;
}

export function GatheringRows({
  rows,
  resting,
  elsewhere,
  others,
}: {
  rows: readonly GatheringRow[];
  resting: readonly RestingRow[];
  /** New faces met somewhere that has no row: a one-off, or a first night. */
  elsewhere: readonly NewFace[];
  /** The page for people outside every gathering, and what is on it if anything. */
  others: { path: string; summary: string };
}) {
  const time = useTimeFormats();
  const t = useTranslations('Insights');

  return (
    <Card>
      <ul className="divide-y divide-ink-800">
        {rows.map((row) => (
          <li key={row.key}>
            {/* Stacked under a thumb; the counts and the names side by side
                where there is room, with every row's counts in one column. */}
            <Link
              to={gatheringPath(row.key)}
              className="group grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 gap-y-2 px-4 py-3 active:bg-ink-800/50 lg:grid-cols-[13rem_24rem_minmax(0,1fr)_auto] lg:gap-x-8"
            >
              <span className="truncate text-base font-semibold text-ink-50 group-hover:text-brand-300">
                {row.title}
              </span>
              <span aria-hidden="true" className="text-lg text-ink-600 lg:order-last">
                ›
              </span>
              <span className="col-span-2 lg:col-span-1">
                <Nights nights={row.nights} />
              </span>
              <span className="col-span-2 min-h-5 text-sm lg:col-span-1">
                {row.faces ? (
                  <Faces faces={row.faces} opened={row.opened} />
                ) : (
                  <span className="text-ink-500">…</span>
                )}
              </span>
            </Link>
          </li>
        ))}
        {elsewhere.length > 0 ? (
          <li>
            <FootLink to={others.path} title={t('elsewhere')}>
              <Faces faces={elsewhere} opened={false} />
            </FootLink>
          </li>
        ) : null}
        {others.summary ? (
          <li>
            <FootLink to={others.path} title={t('others')}>
              <span className="text-ink-500">{others.summary}</span>
            </FootLink>
          </li>
        ) : null}
      </ul>

      {resting.length > 0 ? (
        <div
          className={cn(
            'flex flex-wrap items-center gap-x-6 px-4 py-1 text-sm text-ink-500',
            rows.length > 0 && 'border-t border-ink-800',
          )}
        >
          <span className="w-full pt-2 sm:w-auto sm:pt-0">{t('resting')}</span>
          {resting.map((row) => (
            <Link
              key={row.key}
              to={gatheringPath(row.key)}
              className="inline-flex min-h-11 items-center gap-2 hover:text-brand-300"
            >
              <span className="font-semibold text-ink-300">{row.title}</span>
              <span className="text-xs">{t('lastMet', { date: time.weekdayDate(row.lastHeldAt) })}</span>
            </Link>
          ))}
        </div>
      ) : null}
    </Card>
  );
}

function FootLink({ to, title, children }: { to: string; title: string; children: ReactNode }) {
  return (
    <Link
      to={to}
      className="group grid min-h-14 grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 px-4 py-2 text-sm active:bg-ink-800/50 lg:grid-cols-[13rem_minmax(0,1fr)_auto] lg:gap-x-8"
    >
      <span className="font-semibold text-ink-300 group-hover:text-brand-300">{title}</span>
      <span aria-hidden="true" className="row-span-2 text-lg text-ink-600 lg:order-last lg:row-span-1">
        ›
      </span>
      <span>{children}</span>
    </Link>
  );
}

/** The last eight nights, newest at the right, whatever number there are. */
function Nights({ nights }: { nights: readonly AttendancePoint[] | null }) {
  const time = useTimeFormats();
  const t = useTranslations('Insights');
  if (nights?.length === 0) {
    return <span className="text-sm text-ink-500">{t('rowNobody')}</span>;
  }

  const peak = (nights ?? []).reduce((max, night) => Math.max(max, night.count), 0);
  const shown: readonly (AttendancePoint | null)[] = nights
    ? [...Array.from({ length: NIGHTS - nights.length }, () => null), ...nights]
    : Array.from({ length: NIGHTS }, () => null);

  return (
    <span className="grid grid-cols-8 items-end gap-x-1.5 text-center">
      {shown.map((night, index) => {
        const last = index === shown.length - 1;
        return (
          <span key={night?.id ?? index} className="flex min-w-0 flex-col items-center">
            <span
              className={cn(
                'text-sm tabular-nums',
                last ? 'font-bold text-ink-50' : 'font-semibold text-ink-300',
              )}
            >
              {night ? night.count : <span className="invisible">0</span>}
            </span>
            <span
              aria-hidden="true"
              style={{
                height: `${night && peak > 0 ? Math.max(MIN_BAR_PX, Math.round((night.count / peak) * MAX_BAR_PX)) : MIN_BAR_PX}px`,
              }}
              className={cn(
                'block w-full rounded-t-sm',
                !night
                  ? nights === null && 'animate-pulse bg-ink-800'
                  : night.extra
                    ? 'border border-dashed border-brand-400 bg-brand-500/10'
                    : last
                      ? 'bg-brand-400'
                      : 'bg-brand-500/35',
              )}
            />
            <span className="mt-0.5 w-full truncate text-[10px] text-ink-500">
              {night ? time.shortDate(night.date) : <span className="invisible">0</span>}
            </span>
          </span>
        );
      })}
    </span>
  );
}

function Faces({ faces, opened }: { faces: readonly NewFace[]; opened: boolean }) {
  const time = useTimeFormats();
  const t = useTranslations('Insights');

  if (faces.length === 0) {
    return (
      <span className="text-ink-500">
        {opened ? t('facesOpened') : t('facesNone', { weeks: NEW_FACES_WEEKS })}
      </span>
    );
  }
  const more = faces.length - FACES_SHOWN;
  return (
    <span className="flex flex-wrap items-baseline gap-x-4 gap-y-0.5">
      <span className="font-semibold text-present-400">{t('faces', { count: faces.length })}</span>
      {faces.slice(0, FACES_SHOWN).map((face) => (
        <span key={face.id} className="text-ink-100">
          {face.name} <span className="text-xs text-ink-500">{time.shortDate(face.at)}</span>
        </span>
      ))}
      {more > 0 ? <span className="text-ink-500">{t('facesMore', { count: more })}</span> : null}
    </span>
  );
}
