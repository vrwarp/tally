/**
 * Every gathering on one line each: how the last one went, and who it left to
 * follow up.
 *
 * Insights used to open on all of them at once, with the call lists of five
 * different crowds poured into one and a chart that added the nursery to the
 * youth group. Nobody leads all of that as one thing. The line answers "is
 * there anything for me here", and the page behind it answers the rest.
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
  followUp: { calls: number; fresh: number } | null;
}

/** Where one gathering's page lives. The key can be any chain id, so: encoded. */
function gatheringPath(key: string): string {
  return `/dashboard?gathering=${encodeURIComponent(key)}`;
}

export function GatheringRows({
  rows,
  loading,
}: {
  rows: readonly GatheringRow[];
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
            <Link
              to={gatheringPath(row.key)}
              className="group flex min-h-18 items-center gap-3 px-4 py-3 active:bg-ink-800/50"
            >
              <span className="flex min-w-0 flex-1 flex-col">
                <span className="truncate text-base font-semibold text-ink-50 group-hover:text-brand-300">
                  {row.title}
                </span>
                {/* One line's height whatever it says, because what it says is
                    the last thing on this screen to be known. */}
                <span className="min-h-5 truncate text-sm text-ink-400">
                  {row.followUp && row.last
                    ? t('rowFollowUp', { calls: row.followUp.calls, fresh: row.followUp.fresh })
                    : row.last || loading
                      ? '…'
                      : t('rowNobody')}
                </span>
              </span>

              <span className="shrink-0 text-right">
                <span className="block text-xl font-bold leading-tight tabular-nums text-ink-50">
                  {row.last ? row.last.count : '—'}
                </span>
                <span className="block min-h-4 text-xs text-ink-500">
                  {row.last
                    ? row.last.usual === null
                      ? t('first')
                      : t('usually', { count: row.last.usual })
                    : null}
                </span>
                <span className="block min-h-4 text-xs text-ink-500">
                  {row.last ? time.weekdayDate(row.last.at) : null}
                </span>
              </span>

              <span aria-hidden="true" className="shrink-0 text-lg text-ink-600">
                ›
              </span>
            </Link>
          </li>
        ))}
      </ul>
    </Card>
  );
}
