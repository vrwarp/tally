/**
 * The call list: who came regularly and has stopped (Journey 5, step 2).
 *
 * A student who has quietly stopped coming is invisible in every other view.
 * Longest-absent first, because that is the order a leader should work the
 * phone, and every row carries the way to reach the family.
 *
 * Each row is one name, one line and one button. "Stop expecting" is a job for
 * the list rather than a second button on every row of it: pressing it under
 * the names turns the one button on each into that, and Done turns them back.
 * It ends the last question anybody was asking about a child, so a step before
 * it is no loss.
 */
import { memo, useState } from 'react';
import { ExportCsvButton } from '@/components/ExportCsvButton';
import { Button, Card } from '@/components/ui';
import { CopyContactsButton, FollowUpActions } from '@/features/dashboard/FollowUpActions';
import {
  buildMiaCsv,
  NO_EXPORT_CONTEXT,
  type FollowUpCsvContext,
} from '@/features/dashboard/followUpCsv';
import {
  ListFoot,
  ListHeader,
  PersonList,
  PersonRow,
  PersonRowsLoading,
} from '@/features/dashboard/PersonRow';
import { sessionReleaseKey, type SessionRelease } from '@/features/dashboard/sessionRelease';
import { useGrades } from '@/hooks/usePureStrings';
import { useTimeFormats } from '@/hooks/useTimeFormats';
import { exportFilename } from '@/lib/csv';
import { sortByName } from '@/lib/utils';
import { TRANSITION_REASON_LABEL, studentFullName, type MiaStudent } from '@/types';
import { useTranslations } from 'use-intl';

export interface MiaListProps {
  items: readonly MiaStudent[];
  /** `settings.miaConsecutiveMisses`, quoted back so the list explains itself. */
  threshold: number;
  /** The roster or the history is still being read, so `items` is no answer. */
  loading?: boolean;
  gatheringTitle: string;
  /**
   * Its chain key. A row released this session greys in place on the page it
   * was released on; on another gathering's it is somebody else's resolution.
   */
  gatheringKey: string;
  /** Called when a row has just put a contact into Planning Center. */
  onContactAdded?: () => void;
  /** What the CSV needs that the rows do not carry. See `followUpCsv.ts`. */
  exportContext?: FollowUpCsvContext;
  /** Absent for a viewer, who releases nobody. */
  onResolve?: (item: MiaStudent) => void;
  /** Rows released this session, rendered greyed in place. */
  sessionReleases?: ReadonlyMap<string, SessionRelease>;
  onUndoSessionRelease?: (release: SessionRelease) => void;
  /** The session-release key an undo is in flight for. */
  undoBusyKey?: string | null;
}

/**
 * Memoised: the page above listens to a clock and holds the release dialog, and
 * neither a minute nor a press is news to these rows.
 */
export const MiaList = memo(function MiaList({
  items,
  threshold,
  loading = false,
  gatheringTitle,
  gatheringKey,
  onContactAdded,
  exportContext = NO_EXPORT_CONTEXT,
  onResolve,
  sessionReleases,
  onUndoSessionRelease,
  undoBusyKey = null,
}: MiaListProps) {
  const t = useTranslations('Mia');
  const tList = useTranslations('FollowUpList');
  const tCommon = useTranslations('Common');
  const time = useTimeFormats();
  const grades = useGrades();
  const [releasing, setReleasing] = useState(false);

  /*
   * The list plus this session's released rows, in one order. A released row
   * holds the place its streak earned, so the merge re-applies the list's own
   * comparator rather than appending. A row the derivation still produces (the
   * release failed to land, or undo won) renders as a live row, not twice.
   */
  const live = new Set(items.map((item) => sessionReleaseKey(item.gatheringKey, item.student.id)));
  const entries: Array<{ key: string; item: MiaStudent; release?: SessionRelease }> = [
    ...items.map((item) => ({ key: sessionReleaseKey(item.gatheringKey, item.student.id), item })),
    ...[...(sessionReleases ?? [])]
      .filter(([key, release]) => !live.has(key) && release.item.gatheringKey === gatheringKey)
      .map(([key, release]) => ({ key, item: release.item, release })),
  ].sort(
    (a, b) =>
      b.item.consecutiveMisses - a.item.consecutiveMisses ||
      sortByName(a.item.student, b.item.student),
  );

  /** One line: how long, and the one fact that changes what the call is about. */
  const detail = (item: MiaStudent) =>
    item.notSeenAnywhereSince
      ? t('rowNowhere', {
          count: item.consecutiveMisses,
          date: time.shortDate(item.notSeenAnywhereSince),
        })
      : item.seenElsewhere
        ? t('rowElsewhere', {
            count: item.consecutiveMisses,
            gathering: item.seenElsewhere.title,
            date: time.shortDate(item.seenElsewhere.at),
          })
        : t('rowMissed', {
            count: item.consecutiveMisses,
            date: item.lastAttendedAt ? time.shortDate(item.lastAttendedAt) : '',
          });

  return (
    <Card>
      <ListHeader
        tone="away"
        title={t('title')}
        count={loading ? undefined : items.length}
        description={
          !loading && entries.length === 0
            ? t('emptyTitle', { threshold })
            : t('description', { threshold })
        }
      />

      {loading ? (
        <PersonRowsLoading rows={3} />
      ) : (
        <PersonList>
          {entries.map(({ key, item, release }) =>
            release ? (
              <ReleasedRow
                key={key}
                release={release}
                onUndo={onUndoSessionRelease}
                busy={undoBusyKey === key}
              />
            ) : (
              <PersonRow key={key} tone="away" student={item.student} detail={detail(item)}>
                {releasing && onResolve ? (
                  <Button
                    variant="secondary"
                    size="md"
                    onClick={() => onResolve(item)}
                    aria-label={t('resolveAria', { name: studentFullName(item.student) })}
                  >
                    {t('resolve')}
                  </Button>
                ) : (
                  <FollowUpActions quiet student={item.student} onContactAdded={onContactAdded} />
                )}
              </PersonRow>
            ),
          )}
        </PersonList>
      )}

      {items.length > 0 ? (
        <ListFoot>
          <CopyContactsButton
            students={items.map((item) => item.student)}
            title={t('copyTitle', { count: items.length })}
          />
          <ExportCsvButton
            build={() => ({
              filename: exportFilename({
                kind: 'follow-up',
                scope: t('exportScopeScoped', { gathering: gatheringTitle }),
                at: new Date(),
              }),
              contents: buildMiaCsv(grades, items, exportContext),
            })}
            count={items.length}
            noun="students"
            label={tList('export')}
          />
          {onResolve ? (
            <Button
              variant="ghost"
              size="md"
              aria-pressed={releasing}
              onClick={() => setReleasing((current) => !current)}
            >
              {releasing ? tCommon('done') : t('resolveMode')}
            </Button>
          ) : null}
        </ListFoot>
      ) : (
        <div className="h-3" />
      )}
    </Card>
  );
});

/**
 * A row released seconds ago: greyed in place, one tap from coming back.
 *
 * What stays is the identity, what was decided, and Undo. A Contact button on a
 * resolved row would invite exactly the phone call the press was ending. On
 * reload this row is the ledger strip's, not the list's.
 */
export function ReleasedRow({
  release,
  onUndo,
  busy,
}: {
  release: SessionRelease;
  onUndo?: (release: SessionRelease) => void;
  busy: boolean;
}) {
  const t = useTranslations('Mia');
  const tReason = useTranslations('Transitions');
  const tCommon = useTranslations('Common');

  return (
    <PersonRow
      settled
      student={release.item.student}
      detail={t('noLongerExpectedHere', {
        reason: tReason(TRANSITION_REASON_LABEL[release.reason]),
      })}
    >
      {onUndo ? (
        <Button variant="ghost" size="md" onClick={() => onUndo(release)} loading={busy}>
          {tCommon('undo')}
        </Button>
      ) : null}
    </PersonRow>
  );
}
