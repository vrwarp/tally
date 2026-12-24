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
import { useState } from 'react';
import { ExportCsvButton } from '@/components/ExportCsvButton';
import { ProfileLink } from '@/components/ProfileLink';
import { Button, Card, CardHeader } from '@/components/ui';
import { CopyContactsButton, FollowUpActions } from '@/features/dashboard/FollowUpActions';
import {
  buildMiaCsv,
  NO_EXPORT_CONTEXT,
  type FollowUpCsvContext,
} from '@/features/dashboard/followUpCsv';
import { ReleasedRow } from '@/features/dashboard/MiaList';
import { sessionReleaseKey, type SessionRelease } from '@/features/dashboard/sessionRelease';
import { useGrades } from '@/hooks/usePureStrings';
import { useTimeFormats } from '@/hooks/useTimeFormats';
import { exportFilename } from '@/lib/csv';
import { gradeSentence } from '@/lib/grades';
import { initials } from '@/lib/utils';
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
      <CardHeader
        title={t('title')}
        count={recent.length}
        description={t('description')}
        action={
          recent.length > 0 ? (
            <>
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
            </>
          ) : undefined
        }
      />

      {recent.length + released.length > 0 ? (
        <ul className="lg:grid lg:grid-cols-2">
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
              showGathering
              onUndo={onUndoSessionRelease}
              busy={undoBusyKey === key}
            />
          ))}
        </ul>
      ) : (
        <p className="px-4 py-3 text-sm text-ink-400">{t('nobodyRecent')}</p>
      )}

      {recent.length > shown.length ? (
        <div className="px-3 py-2">
          <Button variant="ghost" size="md" onClick={() => setAll(true)}>
            {tList('showAll', { count: recent.length })}
          </Button>
        </div>
      ) : null}

      {earlier.length > 0 ? <Earlier items={earlier} exportContext={exportContext} /> : null}
    </Card>
  );
}

function UnseenRow({
  item,
  onContactAdded,
  onResolve,
}: {
  item: MiaStudent;
  onContactAdded?: () => void;
  onResolve?: (item: MiaStudent) => void;
}) {
  const time = useTimeFormats();
  const grades = useGrades();
  const t = useTranslations('Mia');
  const { student, lastAttendedAt, lastAttendedEventTitle, release } = item;
  const name = studentFullName(student);
  const grade = gradeSentence(grades, student);

  return (
    <li className="border-b border-ink-800 px-4 py-2 sm:flex sm:items-center sm:gap-3">
      <div className="flex min-w-0 flex-1 items-center gap-3">
        <span
          aria-hidden="true"
          className="flex size-11 shrink-0 items-center justify-center rounded-full bg-ink-800 text-sm font-bold text-ink-300"
        >
          {initials(student.firstName, student.lastName)}
        </span>
        <ProfileLink
          to={`/students/${student.id}`}
          className="flex min-h-11 min-w-0 flex-1 flex-col justify-center hover:text-brand-300"
        >
          <span className="flex items-baseline gap-2">
            <span className="truncate text-base font-semibold text-ink-50">{name}</span>
            {grade ? <span className="shrink-0 text-xs text-ink-500">{grade}</span> : null}
          </span>
          <span className="text-xs text-ink-500">
            {lastAttendedAt
              ? t(lastAttendedEventTitle ? 'lastSeenAtEvent' : 'lastSeen', {
                  date: time.shortDate(lastAttendedAt),
                  relative: time.relative(lastAttendedAt),
                  event: lastAttendedEventTitle ?? '',
                })
              : t('neverCheckedIn')}
          </span>
          {release ? (
            <span className="text-xs text-ink-500">
              {t.rich(release.fromTitle ? 'movedOnFrom' : 'movedOn', {
                gathering: release.fromTitle ?? '',
                date: time.shortDate(release.at),
                nowrap: (chunks) => (
                  <span key="since" className="whitespace-nowrap">
                    {chunks}
                  </span>
                ),
              })}
            </span>
          ) : null}
        </ProfileLink>
      </div>
      {/* A width, because the answers in it are not all buttons: a sentence
          sized by its own length took the row from the name beside it. */}
      <div className="flex flex-wrap items-center gap-2 pl-14 sm:w-40 sm:shrink-0 sm:justify-end sm:pl-0">
        <FollowUpActions student={student} onContactAdded={onContactAdded} />
        {/* Only a row a release produced can be answered with another one; the
            remedy for the rest is a call, or their own page. */}
        {onResolve && release ? (
          <Button
            variant="ghost"
            size="md"
            className="shrink-0 text-ink-400 ring-1 ring-ink-700 hover:text-ink-100"
            onClick={() => onResolve(item)}
            aria-label={t('resolveAria', { name })}
          >
            {t('resolve')}
          </Button>
        ) : null}
      </div>
    </li>
  );
}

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
        className="flex min-h-11 w-full items-center gap-2 rounded-b-2xl px-4 py-2 text-left text-sm text-ink-400 hover:text-ink-200"
      >
        <span aria-hidden="true" className="w-3 text-xs">
          {open ? '▾' : '▸'}
        </span>
        <span className="min-w-0 flex-1">{t('earlier', { count: items.length })}</span>
      </button>

      {open ? (
        <div className="border-t border-ink-800 px-4 py-3">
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
