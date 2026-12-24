/**
 * Every gathering on one line each: how the last one went, and who it left to
 * follow up.
 *
 * Insights used to open on all of them at once, with the call lists of five
 * different crowds poured into one and a chart that added the nursery to the
 * youth group. Nobody leads all of that as one thing. The line answers "is
 * there anything for me here", and the page behind it answers the rest.
 *
 * On a computer the line has room for the names themselves, so the answer to
 * the usual question is on it; on a phone it is the count, and a tap.
 *
 * A gathering that has stopped meeting has no last week to report and nobody
 * to call. It is a name at the foot, so its history is still a tap away.
 */
import { Link } from 'react-router-dom';
import { Card } from '@/components/ui';
import { useTimeFormats } from '@/hooks/useTimeFormats';
import { useTranslations } from 'use-intl';

export interface GatheringRow {
  key: string;
  title: string;
  /** Null until a night of it has been read, or if nobody has ever come. */
  last: { at: Date; count: number; usual: number | null } | null;
  /** Null while the roster the names come from is still being read. */
  followUp: { calls: readonly string[]; fresh: number } | null;
}

export interface RestingRow {
  key: string;
  title: string;
  lastHeldAt: Date;
}

/** As many as fit the line beside a count; the page behind it has them all. */
const NAMES_SHOWN = 4;

/** Where one gathering's page lives. The key can be any chain id, so: encoded. */
function gatheringPath(key: string): string {
  return `/dashboard?gathering=${encodeURIComponent(key)}`;
}

export function GatheringRows({
  rows,
  resting,
  loading,
}: {
  rows: readonly GatheringRow[];
  resting: readonly RestingRow[];
  /** The registers are still being read, so an absent night is not an answer. */
  loading: boolean;
}) {
  const time = useTimeFormats();
  const t = useTranslations('Insights');

  return (
    <Card>
      <ul className="divide-y divide-ink-800">
        {rows.map((row) => (
          <li key={row.key}>
            {/* Three columns on a phone, the follow-up under the title. The
                fourth is the empty middle of a wide screen, put to work. */}
            <Link
              to={gatheringPath(row.key)}
              className="group grid min-h-16 grid-cols-[minmax(0,1fr)_auto_auto] items-center gap-x-3 px-4 py-2 active:bg-ink-800/50 lg:grid-cols-[minmax(0,16rem)_minmax(0,1fr)_auto_auto] lg:gap-x-6"
            >
              <span className="col-start-1 row-start-1 truncate text-base font-semibold text-ink-50 group-hover:text-brand-300">
                {row.title}
              </span>
              {/* One line's height whatever it says, because what it says is
                  the last thing on this screen to be known. */}
              <span className="col-start-1 row-start-2 min-h-5 truncate text-sm text-ink-400 lg:col-start-2 lg:row-start-1">
                {row.followUp && row.last ? (
                  <FollowUp calls={row.followUp.calls} fresh={row.followUp.fresh} />
                ) : row.last || loading ? (
                  '…'
                ) : (
                  t('rowNobody')
                )}
              </span>

              <span className="col-start-2 row-span-2 row-start-1 text-right lg:col-start-3 lg:row-span-1">
                <span className="flex items-baseline justify-end gap-2">
                  <span className="min-h-4 text-xs text-ink-500">
                    {row.last
                      ? row.last.usual === null
                        ? t('first')
                        : t('usually', { count: row.last.usual })
                      : null}
                  </span>
                  <span className="min-w-8 text-xl font-bold leading-tight tabular-nums text-ink-50">
                    {row.last ? row.last.count : '—'}
                  </span>
                </span>
                <span className="block min-h-4 text-xs text-ink-500">
                  {row.last ? time.weekdayDate(row.last.at) : null}
                </span>
              </span>

              <span
                aria-hidden="true"
                className="col-start-3 row-span-2 row-start-1 text-lg text-ink-600 lg:col-start-4 lg:row-span-1"
              >
                ›
              </span>
            </Link>
          </li>
        ))}
      </ul>

      {resting.length > 0 ? (
        <div
          className={
            'flex flex-wrap items-center gap-x-6 px-4 py-1 text-sm text-ink-500 ' +
            (rows.length > 0 ? 'border-t border-ink-800' : '')
          }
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

function FollowUp({ calls, fresh }: { calls: readonly string[]; fresh: number }) {
  const t = useTranslations('Insights');
  const more = calls.length - NAMES_SHOWN;

  return (
    <>
      {fresh > 0 ? <span className="text-present-400">{t('rowFresh', { count: fresh })} </span> : null}
      {calls.length === 0 ? (
        t('rowNobodyToCall')
      ) : (
        <>
          <span className="text-ink-200">{t('rowCalls', { count: calls.length })}</span>
          <span className="hidden lg:inline">
            {t('rowNames', { names: calls.slice(0, NAMES_SHOWN).join(', ') })}
            {more > 0 ? t('rowMoreNames', { count: more }) : ''}
          </span>
        </>
      )}
    </>
  );
}
