/**
 * The regulars who were not there last time.
 *
 * What a leader wants two days after a gathering and could not get here: the
 * call list above names somebody only once they have missed a few in a row,
 * which is weeks after a message would have been the natural thing to send.
 * These are the same people one or two nights earlier, so nobody is on both.
 *
 * Quieter than that list on purpose. One missed Friday is usually a cold, so
 * there is no red number and no "stop expecting", only a way to reach the family.
 */
import { ProfileLink } from '@/components/ProfileLink';
import { ExportCsvButton } from '@/components/ExportCsvButton';
import { Card, CardHeader, EmptyState } from '@/components/ui';
import { CopyContactsButton, FollowUpActions } from '@/features/dashboard/FollowUpActions';
import { CallListLoadingRows } from '@/features/dashboard/LoadingRows';
import {
  buildMiaCsv,
  NO_EXPORT_CONTEXT,
  type FollowUpCsvContext,
} from '@/features/dashboard/followUpCsv';
import type { MissedLast } from '@/features/dashboard/insights';
import { useGrades } from '@/hooks/usePureStrings';
import { useTimeFormats } from '@/hooks/useTimeFormats';
import { exportFilename } from '@/lib/csv';
import { gradeLabel } from '@/lib/grades';
import { initials } from '@/lib/utils';
import { studentFullName } from '@/types';
import { useTranslations } from 'use-intl';

export interface MissedLastListProps {
  items: readonly MissedLast[];
  gatheringTitle: string;
  loading?: boolean;
  onContactAdded?: () => void;
  exportContext?: FollowUpCsvContext;
}

export function MissedLastList({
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

  return (
    <Card className="@container">
      <CardHeader
        byCard
        title={t('title')}
        count={loading ? undefined : items.length}
        description={t('description')}
        action={
          loading || items.length > 0 ? (
            <>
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
            </>
          ) : undefined
        }
      />

      {loading ? (
        <CallListLoadingRows rows={2} />
      ) : items.length === 0 ? (
        <EmptyState title={t('emptyTitle')} description={t('emptyBody')} />
      ) : (
        <ul className="divide-y divide-ink-800">
          {items.map((item) => (
            <li key={item.student.id} className="px-3 py-2">
              <div className="flex items-center gap-3">
                <span
                  aria-hidden="true"
                  className="flex size-11 shrink-0 items-center justify-center rounded-full bg-ink-800 text-sm font-bold text-ink-300"
                >
                  {initials(item.student.firstName, item.student.lastName)}
                </span>
                <ProfileLink
                  to={`/students/${item.student.id}`}
                  className="flex min-h-11 min-w-0 flex-1 flex-col justify-center hover:text-brand-300"
                >
                  <span className="flex items-baseline gap-2">
                    <span className="truncate text-base font-semibold text-ink-50">
                      {studentFullName(item.student)}
                    </span>
                    <span className="shrink-0 text-xs text-ink-500">
                      {gradeLabel(grades, item.student)}
                    </span>
                  </span>
                  <span className="text-xs text-ink-500">
                    {item.consecutiveMisses > 1
                      ? t('missedSome', {
                          count: item.consecutiveMisses,
                          date: time.shortDate(item.lastAttendedAt!),
                        })
                      : item.cameBefore > 1
                        ? t('cameBefore', { count: item.cameBefore })
                        : t('lastHere', { date: time.shortDate(item.lastAttendedAt!) })}
                  </span>
                </ProfileLink>
              </div>
              <FollowUpActions
                student={item.student}
                onContactAdded={onContactAdded}
                className="mt-1 pb-1 pl-14"
              />
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}
