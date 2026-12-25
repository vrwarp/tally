/**
 * People who used to come and whom no gathering has seen lately.
 *
 * The call list no gathering's page can hold (`computeUnseen`). It used to be
 * every one of them, in full, ordered by a count they all shared, so a church
 * with a few years of records opened Insights on two hundred and sixty-nine
 * names from A. What somebody can act on is the handful who slipped away this
 * half-year, newest first; the rest are a line at the foot that opens.
 *
 * Every open row reads one family's contact from Planning Center, which is the
 * other reason to draw a few of them rather than all.
 */
import { memo, useState } from 'react';
import { ExportCsvButton } from '@/components/ExportCsvButton';
import { ProfileLink } from '@/components/ProfileLink';
import { Button, Card } from '@/components/ui';
import { CopyContactsButton, FollowUpActions } from '@/features/dashboard/FollowUpActions';
import {
  buildMiaCsv,
  NO_EXPORT_CONTEXT,
  type FollowUpCsvContext,
} from '@/features/dashboard/followUpCsv';
import { ReleasedRow } from '@/features/dashboard/MiaList';
import { ListFoot, ListHeader, PersonList, PersonRow } from '@/features/dashboard/PersonRow';
import { sessionReleaseKey, type SessionRelease } from '@/features/dashboard/sessionRelease';
import { useGrades } from '@/hooks/usePureStrings';
import { useTimeFormats } from '@/hooks/useTimeFormats';
import { exportFilename } from '@/lib/csv';
import { studentFullName, type MiaStudent } from '@/types';
import { useTranslations } from 'use-intl';

/** Five rows of two on a computer, and about two screens on a phone. */
const FIRST_ROWS = 10;
/** Names only, so a page of the long-gone can be a longer one. */
const EARLIER_PAGE = 60;

export interface UnseenListProps {
  /** Last here within half a year, newest first. */
  recent: readonly MiaStudent[];
  /** Longer ago than that. */
  earlier: readonly MiaStudent[];
  onContactAdded?: () => void;
  exportContext?: FollowUpCsvContext;
  onResolve?: (item: MiaStudent) => void;
  sessionReleases?: ReadonlyMap<string, SessionRelease>;
  onUndoSessionRelease?: (release: SessionRelease) => void;
  undoBusyKey?: string | null;
}

export function UnseenList({
  recent,
  earlier,
  onContactAdded,
  exportContext = NO_EXPORT_CONTEXT,
  onResolve,
  sessionReleases,
  onUndoSessionRelease,
  undoBusyKey = null,
}: UnseenListProps) {
  const t = useTranslations('Unseen');
  const tMia = useTranslations('Mia');
  const tList = useTranslations('FollowUpList');
  const grades = useGrades();
  const [all, setAll] = useState(false);

  const live = new Set(recent.map((item) => sessionReleaseKey(null, item.student.id)));
  const released = [...(sessionReleases ?? [])].filter(
    ([key, release]) => release.item.gatheringKey === null && !live.has(key),
  );
  if (recent.length + earlier.length + released.length === 0) return null;

  const shown = all ? recent : recent.slice(0, FIRST_ROWS);

  return (
    <Card>
      <ListHeader
        title={t('title')}
        count={recent.length}
        description={
          recent.length + released.length > 0 ? t('description') : t('nobodyRecent')
        }
      />

      {recent.length + released.length > 0 ? (
        <PersonList columns={2}>
          {shown.map((item) => (
            <UnseenRow
              key={item.student.id}
              item={item}
              onContactAdded={onContactAdded}
              onResolve={onResolve}
            />
          ))}
          {released.map(([key, release]) => (
            <ReleasedRow
              key={key}
              release={release}
              onUndo={onUndoSessionRelease}
              busy={undoBusyKey === key}
            />
          ))}
        </PersonList>
      ) : null}

      {recent.length > 0 ? (
        <ListFoot>
          {recent.length > shown.length ? (
            <Button variant="ghost" size="md" onClick={() => setAll(true)}>
              {tList('showAll', { count: recent.length })}
            </Button>
          ) : null}
          <CopyContactsButton
            students={recent.map((item) => item.student)}
            title={tMia('copyTitle', { count: recent.length })}
          />
          <ExportCsvButton
            build={() => ({
              filename: exportFilename({
                kind: 'follow-up',
                scope: t('exportScope'),
                at: new Date(),
              }),
              contents: buildMiaCsv(grades, recent, exportContext),
            })}
            count={recent.length}
            noun="students"
            label={tList('export')}
          />
        </ListFoot>
      ) : null}

      {earlier.length > 0 ? <Earlier items={earlier} exportContext={exportContext} /> : null}
    </Card>
  );
}

/**
 * Memoised by the row, not the list: the page's clock is no news to these, and
 * it is what keeps "7 months ago" true on the names at the foot.
 */
const UnseenRow = memo(function UnseenRow({
  item,
  onContactAdded,
  onResolve,
}: {
  item: MiaStudent;
  onContactAdded?: () => void;
  onResolve?: (item: MiaStudent) => void;
}) {
  const time = useTimeFormats();
  const t = useTranslations('Mia');
  const { student, lastAttendedAt, lastAttendedEventTitle, release } = item;

  return (
    <PersonRow
      student={student}
      detail={
        release
          ? t.rich(release.fromTitle ? 'movedOnFrom' : 'movedOn', {
              gathering: release.fromTitle ?? '',
              date: time.shortDate(release.at),
              nowrap: (chunks) => (
                <span key="since" className="whitespace-nowrap">
                  {chunks}
                </span>
              ),
            })
          : lastAttendedAt
            ? t(lastAttendedEventTitle ? 'lastSeenAtEvent' : 'lastSeen', {
                date: time.shortDate(lastAttendedAt),
                event: lastAttendedEventTitle ?? '',
              })
            : t('neverCheckedIn')
      }
    >
      {/* Only a row a release produced can be answered with another one; the
          remedy for the rest is a call, or their own page. */}
      {onResolve && release ? (
        <Button
          variant="ghost"
          size="md"
          className="px-3 text-ink-400"
          onClick={() => onResolve(item)}
          aria-label={t('resolveAria', { name: studentFullName(student) })}
        >
          {t('resolve')}
        </Button>
      ) : (
        <FollowUpActions quiet student={student} onContactAdded={onContactAdded} />
      )}
    </PersonRow>
  );
});

/** The ones who left long ago: names and dates, and nothing asked about them. */
function Earlier({
  items,
  exportContext,
}: {
  items: readonly MiaStudent[];
  exportContext: FollowUpCsvContext;
}) {
  const time = useTimeFormats();
  const grades = useGrades();
  const t = useTranslations('Unseen');
  const tList = useTranslations('FollowUpList');
  const [open, setOpen] = useState(false);
  const [limit, setLimit] = useState(EARLIER_PAGE);

  return (
    <div>
      <button
        type="button"
        onClick={() => setOpen((current) => !current)}
        aria-expanded={open}
        className="flex min-h-11 w-full items-center gap-2 rounded-b-2xl px-5 pb-3 pt-1 text-left lg:px-6 text-sm text-ink-400 hover:text-ink-200"
      >
        <span aria-hidden="true" className="w-3 text-xs">
          {open ? '▾' : '▸'}
        </span>
        <span className="min-w-0 flex-1">{t('earlier', { count: items.length })}</span>
      </button>

      {open ? (
        <div className="px-5 pb-4 lg:px-6">
          <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between sm:gap-3">
            <p className="text-sm text-ink-500">{t('earlierHint')}</p>
            <div className="shrink-0">
              <ExportCsvButton
                build={() => ({
                  filename: exportFilename({
                    kind: 'follow-up',
                    scope: t('earlierExportScope'),
                    at: new Date(),
                  }),
                  contents: buildMiaCsv(grades, items, exportContext),
                })}
                count={items.length}
                noun="students"
                label={tList('export')}
              />
            </div>
          </div>
          <ul className="mt-2 grid gap-x-6 sm:grid-cols-2 lg:grid-cols-3">
            {items.slice(0, limit).map(({ student, lastAttendedAt }) => (
              <li key={student.id} className="min-w-0">
                <ProfileLink
                  to={`/students/${student.id}`}
                  className="flex min-h-11 items-center justify-between gap-3 text-sm hover:text-brand-300"
                >
                  <span className="truncate text-ink-200">{studentFullName(student)}</span>
                  <span className="shrink-0 text-xs text-ink-500">
                    {lastAttendedAt
                      ? t('earlierSeen', {
                          date: time.shortDate(lastAttendedAt),
                          relative: time.relative(lastAttendedAt),
                        })
                      : null}
                  </span>
                </ProfileLink>
              </li>
            ))}
          </ul>
          {items.length > limit ? (
            <Button
              variant="ghost"
              size="md"
              onClick={() => setLimit((current) => current + EARLIER_PAGE)}
            >
              {t('showMore', { count: Math.min(EARLIER_PAGE, items.length - limit) })}
            </Button>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
