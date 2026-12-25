/**
 * The regulars who were not there last time.
 *
 * What a leader wants two days after a gathering and could not get here: the
 * call list above names somebody only once they have missed a few in a row,
 * which is weeks after a message would have been the natural thing to send.
 * These are the same people one or two nights earlier, so nobody is on both.
 *
 * One line until it is opened. One missed Friday is usually a cold, and at
 * twenty-five people there are always a few of them, so drawn in full it was
 * the longest list on the page and the least urgent.
 */
import { memo, useState } from 'react';
import { ExportCsvButton } from '@/components/ExportCsvButton';
import { Card } from '@/components/ui';
import { CopyContactsButton, FollowUpActions } from '@/features/dashboard/FollowUpActions';
import {
  buildMiaCsv,
  NO_EXPORT_CONTEXT,
  type FollowUpCsvContext,
} from '@/features/dashboard/followUpCsv';
import type { MissedLast } from '@/features/dashboard/insights';
import { ListFoot, PersonList, PersonRow } from '@/features/dashboard/PersonRow';
import { useGrades } from '@/hooks/usePureStrings';
import { useTimeFormats } from '@/hooks/useTimeFormats';
import { exportFilename } from '@/lib/csv';
import { useTranslations } from 'use-intl';

export interface MissedLastListProps {
  items: readonly MissedLast[];
  gatheringTitle: string;
  loading?: boolean;
  onContactAdded?: () => void;
  exportContext?: FollowUpCsvContext;
}

/** Memoised for the reason `MiaList` is. */
export const MissedLastList = memo(function MissedLastList({
  items,
  gatheringTitle,
  loading = false,
  onContactAdded,
  exportContext = NO_EXPORT_CONTEXT,
}: MissedLastListProps) {
  const time = useTimeFormats();
  const grades = useGrades();
  const t = useTranslations('MissedLast');
  const tList = useTranslations('FollowUpList');
  const [open, setOpen] = useState(false);
  const none = loading || items.length === 0;

  return (
    <Card>
      <h2>
        <button
          type="button"
          onClick={() => setOpen((current) => !current)}
          aria-expanded={open}
          disabled={none}
          className="flex min-h-14 w-full items-center justify-between gap-3 rounded-2xl px-5 text-left lg:px-6 text-base text-ink-300 enabled:hover:text-ink-50"
        >
          {loading ? '…' : t('title', { count: items.length })}
          {none ? null : (
            <span aria-hidden="true" className="text-sm text-ink-500">
              {open ? '▾' : '▸'}
            </span>
          )}
        </button>
      </h2>

      {open && !none ? (
        <>
          <PersonList>
            {items.map((item) => (
              <PersonRow
                key={item.student.id}
                student={item.student}
                detail={
                  item.consecutiveMisses > 1
                    ? t('missedSome', {
                        count: item.consecutiveMisses,
                        date: time.shortDate(item.lastAttendedAt!),
                      })
                    : item.cameBefore > 1
                      ? t('cameBefore', { count: item.cameBefore })
                      : t('lastHere', { date: time.shortDate(item.lastAttendedAt!) })
                }
              >
                <FollowUpActions quiet student={item.student} onContactAdded={onContactAdded} />
              </PersonRow>
            ))}
          </PersonList>
          <ListFoot>
            <CopyContactsButton
              students={items.map((item) => item.student)}
              title={t('copyTitle', { count: items.length, gathering: gatheringTitle })}
            />
            <ExportCsvButton
              build={() => ({
                filename: exportFilename({
                  kind: 'follow-up',
                  scope: t('exportScope', { gathering: gatheringTitle }),
                  at: new Date(),
                }),
                contents: buildMiaCsv(grades, items, exportContext),
              })}
              count={items.length}
              noun="students"
              label={tList('export')}
            />
          </ListFoot>
        </>
      ) : null}
    </Card>
  );
});
