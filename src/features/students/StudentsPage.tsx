/**
 * The full roster, for the core team.
 *
 * Somebody comes here to find one student ("what is Marcus's mum's number?"),
 * or to work a list ("whose parents can we still not reach?"). The search box is
 * for the first and finds anybody the church has, whatever is on screen. The
 * tabs are the second, and the screen opens on the shortest of them that is
 * useful: the students who have been coming. A church that brings years of
 * records along has several times as many names as it has children in the
 * building, and everybody, A to Z, was a list to be scrolled past.
 *
 * The lists themselves are `rosterViews.ts`, and the names are `StudentWall`.
 *
 * Filtering is a synchronous pass over the roster that is already in memory from
 * the shared snapshot, so there is no debounce: no keystroke is dropped and no
 * timer stands between a letter being typed and the list answering for it. What
 * the list reads is a deferred copy of the query, so React may paint the letter
 * first and the names a beat behind it. See `deferredQuery` below.
 *
 * Nothing on this screen waits on a fetch per student. The reads that *are*
 * expensive, a medical note or an adult's phone number, happen for one student
 * when somebody asks. See `RowBadgeModal`.
 */
import { useCallback, useDeferredValue, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { useTranslations } from 'use-intl';
import { ExportCsvButton } from '@/components/ExportCsvButton';
import { HeaderMenu, HeaderMenuItem } from '@/components/HeaderMenu';
import { PageFrame } from '@/components/PageFrame';
import { RosterErrorBanner } from '@/components/RosterErrorBanner';
import { Button, Card, EmptyState, SkeletonRows, TextField } from '@/components/ui';
import { useAuth, useReadOnly } from '@/context/authContext';
import { useData } from '@/context/dataContext';
import { GradeFilter } from '@/features/checkin/GradeFilter';
import { gradeChoiceDescription, gradeChoiceName } from '@/features/checkin/useGradeSummary';
import { latestByStudent } from '@/features/roster/pendingEdits';
import type { GradeChoice } from '@/features/roster/predictiveRoster';
import { AddFromPlanningCenterModal } from '@/features/students/AddFromPlanningCenterModal';
import { PartialRosterDialog } from '@/features/students/PartialRosterDialog';
import { buildRosterCsv } from '@/features/students/rosterCsv';
import {
  NOTHING_CHOSEN,
  birthdaySections,
  gradeCounts,
  gradeSections,
  inGrades,
  missingOnly,
  readRosterChoice,
  rosterLists,
  type MissingKind,
  type RosterChoice,
  type RosterView,
} from '@/features/students/rosterViews';
import { RowBadgeModal, type RowBadgeAction } from '@/features/students/RowBadgeModal';
import { StudentEditorModal } from '@/features/students/StudentEditorModal';
import { StudentWall, type WallSection } from '@/features/students/StudentWall';
import { useAdultContact } from '@/hooks/useAdultContact';
import { useBackClearsSearch } from '@/hooks/useBackClearsSearch';
import { useGrades } from '@/hooks/usePureStrings';
import { cn } from '@/lib/cn';
import { exportFilename } from '@/lib/csv';
import { createSearchMatcher } from '@/lib/utils';
import type { Student } from '@/types';

const NO_GRADES: readonly GradeChoice[] = [];

/** The lists with a tab. The rest are opened from the header. */
const TABS = ['lately', 'everyone', 'birthdays', 'missing'] as const satisfies readonly RosterView[];
const TAB_LABELS = {
  lately: 'tabLately',
  everyone: 'tabEveryone',
  birthdays: 'tabBirthdays',
  missing: 'tabMissing',
} as const;

const BIRTHDAY_HEADINGS = {
  today: 'birthdaysToday',
  soon: 'birthdaysSoon',
  recent: 'birthdaysRecent',
} as const;

export function StudentsPage() {
  const tCommon = useTranslations('Common');
  const tCheckIn = useTranslations('CheckIn');
  const grades = useGrades();
  const t = useTranslations('Students');
  const tErrors = useTranslations('Errors');
  const {
    students,
    loading,
    rosterError,
    refreshRoster,
    rosterBackends,
    rosterLoading,
    rosterSettled,
    upstreamEdits,
  } = useData();
  // With a second backend connected, "Planning Center" stops being the name
  // for where students come from — the buttons say the neutral thing instead.
  const multiBackend = rosterBackends.length >= 2;
  const { user } = useAuth();
  // A viewer finds and reads students, and exports them; adding one is a write.
  const readOnly = useReadOnly();
  const location = useLocation();
  const navigate = useNavigate();

  const [query, setQuery] = useState('');
  // Back clears a search before it leaves the screen. See the hook.
  useBackClearsSearch(query, setQuery);
  /*
   * What the roster is read through, one commit behind the box.
   *
   * The search field's `value` and its clear button stay on `query`, so the
   * character lands on the keystroke that typed it rather than waiting for five
   * hundred names to be filtered and re-mounted first. *Everything* derived from
   * the roster reads `deferredQuery` instead — the names, the lit tab, the empty
   * state and the export. A tab or an empty state taken from the live query
   * while the names still answer to the old one is this screen describing a list
   * it is not showing. One query in, one coherent snapshot out, at every commit.
   */
  const deferredQuery = useDeferredValue(query);

  /*
   * Which list, kept in the history entry as well as here.
   *
   * Somebody working down a list opens a profile, and comes back by the profile's
   * own link or by the browser's. Both land on this entry, and it should be the
   * list they left. Not while a search is running: that has an entry of its own
   * on top of this one. See `useBackClearsSearch`.
   */
  const [choice, setChoice] = useState<RosterChoice>(() => readRosterChoice(location.state));
  const restore = useMemo(() => ({ roster: choice }), [choice]);
  useEffect(() => {
    const state = location.state as Record<string, unknown> | null;
    if (query !== '' || state?.searching === true) return;
    if (JSON.stringify(state?.roster ?? NOTHING_CHOSEN) === JSON.stringify(choice)) return;
    navigate(
      { pathname: location.pathname, search: location.search, hash: location.hash },
      { replace: true, state: { ...state, roster: choice } },
    );
  }, [choice, query, location, navigate]);

  const [editorOpen, setEditorOpen] = useState(false);
  const [addFromPcoOpen, setAddFromPcoOpen] = useState(false);
  /** Which flag on which student is open. See `RowBadgeModal`. */
  const [badge, setBadge] = useState<{ student: Student; action: RowBadgeAction } | null>(null);

  /*
   * Today, decided once. Reading the clock inside a tile would hand every tile a
   * new value on every render, which defeats the memo they exist behind.
   */
  const now = useMemo(() => new Date(), []);

  /** Stable, so a tile's props do not change identity as the page re-renders. */
  const openBadge = useCallback((student: Student, action: RowBadgeAction) => {
    setBadge({ student, action });
  }, []);

  /** Goes to a list. A search is over the moment somebody asks for one. */
  const show = useCallback((next: Partial<RosterChoice>) => {
    setQuery('');
    setChoice((current) => ({ ...current, ...next }));
  }, []);

  /*
   * Somebody just added has not been here yet, so they are not on the list this
   * screen opens on. Shown everybody, whoever added them can see it worked.
   */
  const showAdded = useCallback(() => show({ view: 'everyone', grades: NO_GRADES }), [show]);

  /*
   * Stable too, for the dialogs this page keeps mounted — these two and the
   * partial-export one. They draw their contents while closed, so an inline
   * closure is all of that re-rendered on every letter of a search.
   */
  const closeEditor = useCallback(() => setEditorOpen(false), []);
  const closeAddFromPco = useCallback(() => {
    setAddFromPcoOpen(false);
    // The modal refreshes after each add, but a read that failed on the
    // way out would otherwise leave the list a student short with no way
    // to notice short of a reload.
    void refreshRoster(true);
  }, [refreshRoster]);

  /** Whoever is already here, so the Planning Center search can say so. */
  const rosterIds = useMemo(() => new Set(students.map((student) => student.id)), [students]);

  /*
   * Who has nobody to ring is Planning Center's answer, not the roster's, and
   * this screen asks the same question Insights does — through the same
   * session-held read, so opening one after the other costs nothing, and the
   * count on one is the count on the other.
   */
  const { reachable, loading: contactLoading } = useAdultContact();

  /** The newest edit of each student that has not finished settling. */
  const edits = useMemo(() => latestByStudent(upstreamEdits), [upstreamEdits]);

  const lists = useMemo(
    () => rosterLists(students, { now, reachable, edits }),
    [students, now, reachable, edits],
  );

  /*
   * Nobody has been here lately in a church that has only just started, or one
   * back from a long summer. An empty first tab over a full roster would read as
   * the roster having gone, so that church opens on everybody.
   */
  const settling = loading || !rosterSettled;
  const view =
    choice.view ?? (lists.lately.length === 0 && !settling ? 'everyone' : 'lately');

  /*
   * The last tab runs off the side of a phone, which is how somebody can see
   * that the row moves. The one that is on is never the one cut short, whether
   * it was pressed here or opened from Insights.
   */
  const litTab = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    litTab.current?.scrollIntoView({ inline: 'nearest', block: 'nearest' });
  }, [view]);

  const matcher = useMemo(() => createSearchMatcher(deferredQuery), [deferredQuery]);
  const searching = !matcher.isEmpty;

  /** The whole list being looked at, before it is narrowed to a grade. */
  const list = useMemo(
    () => (view === 'missing' ? missingOnly(lists, choice.missing) : lists[view]),
    [view, lists, choice.missing],
  );
  const visible = useMemo(() => {
    if (!searching) return inGrades(list, choice.grades);
    // A lookup reaches everybody: whichever tab is open, whichever grade is
    // picked, and whether or not they are still active.
    return students
      .filter((student) => matcher.matches(student.searchName))
      .sort((a, b) => matcher.rank(a) - matcher.rank(b));
  }, [searching, list, choice.grades, students, matcher]);
  const sections = useMemo<WallSection[]>(() => {
    if (visible.length === 0) return [];
    if (searching) {
      return [{ key: 'found', heading: t('matches', { count: visible.length }), students: visible }];
    }
    // When matters more than which grade, on the one list with a clock on it.
    if (view === 'birthdays') {
      return birthdaySections(visible, now).map(({ when, students: theirs }) => ({
        key: when,
        heading: t(BIRTHDAY_HEADINGS[when]),
        students: theirs,
      }));
    }
    return gradeSections(visible).map(({ grade, students: inIt }) => ({
      key: String(grade),
      heading: gradeChoiceDescription(grades, grade),
      students: inIt,
    }));
  }, [visible, searching, view, now, t, grades]);

  /** A tab says how many it will show, so it counts through the grades too. */
  const count = (from: readonly Student[]) => inGrades(from, choice.grades).length;

  /*
   * Every grade the church has, whichever list is open, so that the row of them
   * over the names is the same row on every tab.
   */
  const everyGrade = useMemo(
    () => gradeCounts(lists.everyone, choice.grades),
    [lists.everyone, choice.grades],
  );
  const gradesHere = useMemo(() => gradeCounts(list, choice.grades), [list, choice.grades]);
  const setGrades = useCallback((next: readonly GradeChoice[]) => show({ grades: next }), [show]);
  const litGrades = searching ? NO_GRADES : choice.grades;

  const showEverybody = () => show({ ...NOTHING_CHOSEN, view: 'everyone' });

  /** The whole active roster, which is the one file with nothing left out. */
  const isFiltered = searching || view !== 'everyone' || choice.grades.length > 0;

  /*
   * Whether this roster is fit to leave the app, in three tiers.
   *
   * A screen can be honest about a stale roster with a banner beside it; a file
   * cannot, because it gets forwarded. So the first read in flight disables the
   * control (nothing trustworthy to export yet), a failed read refuses outright
   * (`students` is a local copy of unknown age), and a single backend being down
   * is confirmed and then annotated — see `PartialRosterDialog`.
   */
  const backendsDown = useMemo(
    () => rosterBackends.filter((backend) => !backend.ok),
    [rosterBackends],
  );
  const unresolved = useMemo(
    () => rosterBackends.reduce((total, backend) => total + (backend.unresolved ?? 0), 0),
    [rosterBackends],
  );

  const exportBlockedReason = !rosterSettled
    ? t('exportBlockedLoading')
    : rosterError
      ? t('exportBlockedError')
      : null;

  const [confirmingPartial, setConfirmingPartial] = useState<{
    resolve: (proceed: boolean) => void;
  } | null>(null);

  const confirmExport = useCallback(async () => {
    if (backendsDown.length === 0 && unresolved === 0) return true;
    return new Promise<boolean>((resolve) => {
      setConfirmingPartial({ resolve });
    });
  }, [backendsDown.length, unresolved]);

  const settlePartial = useCallback((proceed: boolean) => {
    setConfirmingPartial((pending) => {
      pending?.resolve(proceed);
      return null;
    });
  }, []);

  const confirmPartial = useCallback(() => settlePartial(true), [settlePartial]);
  const cancelPartial = useCallback(() => settlePartial(false), [settlePartial]);
  const retryPartial = useCallback(() => {
    // Stands the export down rather than holding the dialog open over a
    // read in flight: if the retry lands, the warning banner clears and
    // the button is one press away, now describing a whole roster.
    void refreshRoster(true);
    settlePartial(false);
  }, [refreshRoster, settlePartial]);

  const buildExport = useCallback(
    () => ({
      filename: exportFilename({
        kind: 'roster',
        at: new Date(),
        flags: [
          // Both facts a reader needs before they trust the row count, in the
          // one label the file keeps once the screen is gone.
          ...(isFiltered ? ['filtered'] : []),
          ...(backendsDown.length > 0 ? ['partial'] : []),
        ],
      }),
      // `visible`, never `students`: the file is the names on screen.
      contents: buildRosterCsv(grades, visible, { reachable, backends: rosterBackends }),
    }),
    [visible, reachable, rosterBackends, isFiltered, backendsDown.length, grades],
  );

  const stuck = lists.stuck.length;
  const sending = lists.sending.length;
  /** The pill that is on stays put when its list empties: it is the way out. */
  const queue = [
    { view: 'stuck' as const, label: t('needsYou'), count: stuck, glyph: '!' },
    { view: 'sending' as const, label: t('inFlight'), count: sending, glyph: '→' },
  ].filter((pill) => pill.count > 0 || view === pill.view);

  /** A list with no tab of its own, named where the reader can get out of it. */
  const aside =
    view === 'visitors' ? t('visitors') : view === 'inactive' ? tCommon('inactive') : null;

  return (
    <PageFrame width="2xl">
      <header className="flex min-h-11 items-center gap-2 lg:gap-3">
        <h1 className="mr-auto min-w-0 truncate text-xl font-bold text-ink-50 lg:text-2xl">
          {t('title')}
        </h1>
        {/*
          What is happening to the church directory, only while something is.

          In the header rather than among the tabs because it comes and goes by
          itself: up here it moves nobody's name when it does. Two of them on a
          phone have room for a mark and a number, and either alone for its word.
        */}
        {queue.map((pill) => (
          <button
            key={pill.view}
            type="button"
            onClick={() =>
              show(
                view === pill.view && !searching
                  ? NOTHING_CHOSEN
                  : { view: pill.view, grades: NO_GRADES },
              )
            }
            aria-pressed={view === pill.view && !searching}
            aria-label={`${pill.label} ${pill.count}`}
            className={cn(
              'flex min-h-11 min-w-0 items-center gap-1.5 rounded-full border border-dashed px-3 text-xs font-semibold lg:min-h-9',
              pill.view === 'stuck'
                ? 'border-danger-500/55 text-danger-400'
                : 'border-warn-500/50 text-warn-400',
              view === pill.view && !searching && 'bg-ink-800',
            )}
          >
            <span aria-hidden="true">{pill.glyph}</span>
            <span className={cn('truncate', queue.length > 1 && 'max-lg:hidden')}>{pill.label}</span>
            <span className="tabular-nums">{pill.count}</span>
          </button>
        ))}
        {readOnly ? null : (
          <HeaderMenu
            label={t('add')}
            trigger={
              <>
                <span aria-hidden="true" className="text-xl leading-none">
                  +
                </span>
                {t('add')}
              </>
            }
            triggerClassName="gap-2 bg-brand-500/10 px-4 text-brand-300 ring-brand-500/30 hover:bg-brand-500/20 active:bg-brand-500/20"
          >
            <HeaderMenuItem onPress={() => setEditorOpen(true)}>{t('newVisitor')}</HeaderMenuItem>
            <HeaderMenuItem onPress={() => setAddFromPcoOpen(true)}>
              {multiBackend ? t('addFromDirectory') : t('addFromPco')}
            </HeaderMenuItem>
          </HeaderMenu>
        )}
        <HeaderMenu
          label={t('more')}
          trigger={
            <svg aria-hidden="true" viewBox="0 0 20 20" fill="currentColor" className="size-5">
              <circle cx="4" cy="10" r="1.75" />
              <circle cx="10" cy="10" r="1.75" />
              <circle cx="16" cy="10" r="1.75" />
            </svg>
          }
          triggerClassName="w-11 bg-ink-900 text-ink-300 ring-ink-800 hover:bg-ink-800 active:bg-ink-800"
        >
          <ExportCsvButton
            build={buildExport}
            count={visible.length}
            noun="students"
            blockedReason={exportBlockedReason}
            confirm={confirmExport}
            className="min-h-11 w-full justify-start pointer-fine:min-h-11 rounded-xl px-3 text-[15px] font-medium text-ink-100 ring-0"
          />
          {exportBlockedReason ? (
            <p className="px-3 pb-2 text-xs text-ink-400">{exportBlockedReason}</p>
          ) : null}
          <HeaderMenuItem onPress={() => show({ view: 'visitors' })}>
            {t('showVisitors', { count: count(lists.visitors) })}
          </HeaderMenuItem>
          <HeaderMenuItem onPress={() => show({ view: 'inactive' })}>
            {t('showInactive', { count: count(lists.inactive) })}
          </HeaderMenuItem>
        </HeaderMenu>
      </header>

      <RosterErrorBanner />

      <PartialRosterDialog
        open={confirmingPartial !== null}
        down={backendsDown}
        unresolved={unresolved}
        retrying={rosterLoading}
        onConfirm={confirmPartial}
        onCancel={cancelPartial}
        onRetry={retryPartial}
      />

      <div className="flex flex-col gap-1 lg:gap-4">
        <div className="flex flex-col gap-1 lg:flex-row lg:items-center lg:gap-5">
          <div className="flex items-center gap-3 lg:w-80 lg:shrink-0 xl:w-100">
            <div className="min-w-0 flex-1">
              <TextField
                label={tCommon('search')}
                labelHidden
                type="search"
                inputMode="search"
                enterKeyHint="search"
                autoCapitalize="off"
                autoCorrect="off"
                autoComplete="off"
                spellCheck={false}
                placeholder={t('namePlaceholder')}
                value={query}
                onChange={(changed) => setQuery(changed.target.value)}
                onClear={() => setQuery('')}
                className="lg:h-12 lg:rounded-xl"
              />
            </div>
            <div className="lg:hidden">
              <GradeFilter grades={litGrades} onChange={setGrades} available={gradesHere} />
            </div>
          </div>

          {/* Underlined words on a phone and pills beside the box on anything
              wider, as on check-in. A search leaves all of them unlit, because
              what is on screen then is none of these lists. */}
          <div className="scroll-touch flex overflow-x-auto [scrollbar-width:none] max-lg:scroll-px-4 max-lg:-mx-4 max-lg:border-b max-lg:border-ink-800 max-lg:px-4">
            <div role="group" aria-label={t('lists')} className="flex shrink-0 gap-3 lg:gap-1">
              {TABS.map((tab) => {
                const on = tab === view && !searching;
                // Not until the directory has said who can be reached. A number
                // that jumps by a hundred was never a count of anything.
                const known = tab !== 'missing' || !contactLoading;
                return (
                  <button
                    key={tab}
                    type="button"
                    ref={on ? litTab : undefined}
                    onClick={() => show({ view: tab })}
                    aria-pressed={on}
                    className={cn(
                      'flex min-h-11 shrink-0 items-center gap-1 whitespace-nowrap border-b-2 text-sm font-semibold transition-colors',
                      'lg:gap-2 lg:rounded-full lg:border-b-0 lg:px-4 xl:text-[15px]',
                      on
                        ? 'border-brand-400 text-ink-50 lg:bg-brand-500/20 lg:text-brand-200'
                        : 'border-transparent text-ink-400 hover:text-ink-200 active:text-ink-200',
                    )}
                  >
                    {t(TAB_LABELS[tab])}{' '}
                    {known ? (
                      <span
                        className={cn(
                          'text-xs font-medium tabular-nums',
                          on ? 'text-brand-300' : 'text-ink-500',
                        )}
                      >
                        {count(lists[tab])}
                      </span>
                    ) : null}
                  </button>
                );
              })}
            </div>
          </div>
        </div>

        {/* The grades, laid out where there is room for them. On a phone they
            are behind the button beside the search box. */}
        {everyGrade.length > 1 ? (
          <div role="group" aria-label={tCommon('grades')} className="hidden flex-wrap gap-2 lg:flex">
            {/* The way back to all of them is on the row from the start, so that
                picking a grade never makes the row, or the names, move. */}
            <Chip
              on={litGrades.length === 0 && !searching}
              label={tCheckIn('allGrades')}
              onPress={() => setGrades(NO_GRADES)}
            >
              {t('all')}
            </Chip>
            {everyGrade.map(({ grade }) => (
              <Chip
                key={String(grade)}
                on={litGrades.includes(grade)}
                label={gradeChoiceDescription(grades, grade)}
                onPress={() =>
                  setGrades(
                    choice.grades.includes(grade)
                      ? choice.grades.filter((picked) => picked !== grade)
                      : [...choice.grades, grade],
                  )
                }
              >
                {gradeChoiceName(grades, grade)}
              </Chip>
            ))}
          </div>
        ) : null}

        {view === 'missing' && !searching ? (
          <div role="group" aria-label={t('tabMissing')} className="flex flex-wrap gap-2 pt-3 lg:pt-0">
            {(
              [
                ['all', t('missingAny')],
                ['contact', t('gapContact')],
                ['birthday', t('gapBirthday')],
              ] as const satisfies readonly (readonly [MissingKind, string])[]
            ).map(([kind, label]) => (
              <Chip
                key={kind}
                on={choice.missing === kind}
                onPress={() => show({ view: 'missing', missing: kind })}
              >
                {label}{' '}
                <span className="font-medium tabular-nums opacity-80">
                  {count(missingOnly(lists, kind))}
                </span>
              </Chip>
            ))}
          </div>
        ) : aside !== null && !searching ? (
          <div className="flex pt-3 lg:pt-0">
            <Chip on label={t('leaveList', { list: aside })} onPress={() => show(NOTHING_CHOSEN)}>
              {aside}
              <span aria-hidden="true" className="text-base leading-none">
                ×
              </span>
            </Chip>
          </div>
        ) : null}
      </div>

      {settling && visible.length === 0 && !searching ? (
        <SkeletonRows count={8} />
      ) : visible.length === 0 ? (
        /*
          Several different nothings, and only one of them is "add a student".
          An empty list because Planning Center could not be read used to
          offer the button that had just failed, under a sentence saying the
          roster was empty — which it was not.
        */
        <Card>
          {students.length === 0 && rosterError ? (
            <EmptyState
              icon="⚠️"
              title={t('rosterErrorTitle')}
              description={t('rosterErrorBody')}
              action={
                <Button variant="secondary" onClick={() => void refreshRoster(true)}>
                  {tErrors('tryAgain')}
                </Button>
              }
            />
          ) : students.length === 0 ? (
            <EmptyState
              icon="🔍"
              title={t('emptyTitle')}
              description={readOnly ? undefined : t('emptyBody')}
              action={
                readOnly ? undefined : (
                  <Button onClick={() => setAddFromPcoOpen(true)}>
                    {multiBackend ? t('addFromDirectory') : t('addFromPco')}
                  </Button>
                )
              }
            />
          ) : searching ? (
            <EmptyState
              icon="🔍"
              title={t('emptySearchTitle')}
              description={readOnly ? undefined : t('emptySearchBody')}
              action={
                readOnly ? undefined : (
                  <Button variant="secondary" onClick={() => setEditorOpen(true)}>
                    {t('newVisitor')}
                  </Button>
                )
              }
            />
          ) : (
            <EmptyState
              icon="🔍"
              title={
                choice.grades.length > 0
                  ? t('emptyGrades')
                  : view === 'missing'
                    ? t('emptyMissing')
                    : view === 'birthdays'
                      ? t('emptyBirthdays')
                      : t('emptyList')
              }
              action={
                <Button variant="secondary" onClick={showEverybody}>
                  {t('showEveryone')}
                </Button>
              }
            />
          )}
        </Card>
      ) : (
        <StudentWall
          sections={sections}
          counted={!searching}
          showGrade={searching || view === 'birthdays'}
          roomy={!searching && (view === 'missing' || view === 'birthdays')}
          gaps={view === 'missing' && !searching ? lists.gaps : undefined}
          filling={choice.missing === 'all' ? undefined : choice.missing}
          edits={edits}
          now={now}
          uid={user?.uid ?? null}
          readOnly={readOnly}
          restore={restore}
          onBadge={openBadge}
        />
      )}

      {badge ? (
        <RowBadgeModal
          student={badge.student}
          action={badge.action}
          now={now}
          onClose={() => setBadge(null)}
        />
      ) : null}

      {user && !readOnly ? (
        <StudentEditorModal open={editorOpen} onClose={closeEditor} onSaved={showAdded} />
      ) : null}

      <AddFromPlanningCenterModal
        open={addFromPcoOpen}
        onClose={closeAddFromPco}
        onAdded={showAdded}
        onRoster={rosterIds}
      />
    </PageFrame>
  );
}

/** One choice in a row of them: a grade, or a kind of gap. */
function Chip({
  on,
  label,
  onPress,
  children,
}: {
  on: boolean;
  /** Said in place of what is drawn, where that is a shorthand. */
  label?: string;
  onPress: () => void;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      onClick={onPress}
      aria-pressed={on}
      aria-label={label}
      className={cn(
        'inline-flex min-h-11 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full px-3 text-sm font-semibold transition-colors lg:min-h-9 lg:px-3.5',
        on
          ? 'bg-brand-500/20 text-brand-200'
          : 'bg-ink-900 text-ink-300 hover:bg-ink-800 active:bg-ink-800',
      )}
    >
      {children}
    </button>
  );
}
