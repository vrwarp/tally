/**
 * The core team's Monday screen (Journey 5): how many have been coming, and who
 * is new.
 *
 * It opens on every gathering, one row each, and a row opens that gathering's
 * own page, which is where the calls are. Friday Fellowship and Sunday School are different crowds led by
 * different people, and the check-in roster has always predicted them
 * separately; a single screen of all of them made one call list out of five and
 * left a leader to work out which rows were theirs. A ministry with one
 * gathering has nothing to choose between, so it gets that page straight away.
 *
 * The people no gathering can claim have a page of their own behind the last
 * row: seen at nothing lately, met once on a retreat, new at a one-off. No
 * gathering's page can hold them, and two hundred of them are not what somebody
 * opens this screen to read.
 *
 * What is not here is on the screen that owns it. Profiles with nobody to ring
 * are a filter on Students, which this page links to with the count, and what a
 * one-off event drew is on Events.
 *
 * Attendance history is fetched once for a fixed window per gathering (see
 * `useEventSnapshots`) — a Friday from six weeks ago will not change while a
 * leader reads this.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { useTranslations } from 'use-intl';
import {
  Card,
  EmptyState,
  ErrorBanner,
  LoadingScreen,
} from '@/components/ui';
import { PageFrame } from '@/components/PageFrame';
import { useAuth, useReadOnly } from '@/context/authContext';
import { useData } from '@/context/dataContext';
import { useToast } from '@/context/toastContext';
import { useEventSnapshots } from '@/hooks/useEventSnapshots';
import { useNow } from '@/hooks/useNow';
import { useTimeFormats } from '@/hooks/useTimeFormats';
import { useAdultContact } from '@/hooks/useAdultContact';
import { useTransitions } from '@/hooks/useTransitions';
import { GatheringRows, RestingList, type GatheringRow } from '@/features/dashboard/GatheringRows';
import { LastTimeCard } from '@/features/dashboard/LastTimeCard';
import { MiaList } from '@/features/dashboard/MiaList';
import { MissedLastList } from '@/features/dashboard/MissedLastList';
import { sessionReleaseKey, type SessionRelease } from '@/features/dashboard/sessionRelease';
import { NewVisitorList } from '@/features/dashboard/NewVisitorList';
import { OneOffOnlyList } from '@/features/dashboard/OneOffInsights';
import { ReleaseDialog, type ReleaseTarget } from '@/features/dashboard/ReleaseDialog';
import { TransitionLedger, type LedgerRow } from '@/features/dashboard/TransitionLedger';
import { UnseenList } from '@/features/dashboard/UnseenList';
import {
  computeAttendanceTrend,
  computeMiaByGathering,
  computeMissedLast,
  computeOneOffOnly,
  gatheringsOnCalendar,
  groupByGathering,
  isInertRelease,
  isUnreachable,
  nameArrivals,
  recentArrivals,
  restingGatherings,
  selectInsightsWindow,
  splitUnseen,
} from '@/features/dashboard/insights';
import { chainKey } from '@/lib/materialize';
import { presumedCancelled } from '@/lib/sessionHistory';
import { sameItems } from '@/lib/utils';
import { releaseStudent, undoRelease } from '@/services/transitions';
import { studentFullName, type MiaStudent, type NewVisitor, type Student, type TallyEvent, type Transition, type TransitionReason } from '@/types';

/** The page of the people no gathering can claim. */
const OTHERS_PATH = '/dashboard?show=others';

const nameOf = (row: NewVisitor) => studentFullName(row.student);

export function DashboardPage() {
  const t = useTranslations();
  const time = useTimeFormats();
  const {
    students,
    events,
    series,
    settings,
    loading,
    rosterLoading,
    rosterSettled,
    rosterBackends,
    canWork,
    streamErrors,
  } = useData();
  const now = useNow(60_000);
  // In the address rather than in state, so Back leaves a gathering for the list
  // of them, and a leader can send somebody the page they are looking at.
  const [searchParams] = useSearchParams();
  const selected = searchParams.get('gathering');
  const { user, profile } = useAuth();
  // A viewer reads every list here and releases, undoes and adds nothing.
  const readOnly = useReadOnly();
  const { show } = useToast();

  /*
   * The aging-out record (docs/aging-out.md), read live so the ledger strip
   * and the undo reflect an act made on another device. Loaded here and on
   * the student page only — never provider-wide, because the check-in
   * screen's promise is that this feature costs a door nothing.
   */
  const { transitions } = useTransitions();

  /** The release being composed, if any: the dialog's whole state. */
  const [pendingRelease, setPendingRelease] = useState<{
    item: MiaStudent;
    target: ReleaseTarget;
  } | null>(null);
  const [releaseBusy, setReleaseBusy] = useState(false);
  /**
   * Rows released this session, so they grey in place instead of vanishing
   * under the reader who pressed the button. Cleared only by undo — a reload
   * hands the record to the ledger strip.
   */
  const [sessionReleases, setSessionReleases] = useState<ReadonlyMap<string, SessionRelease>>(
    new Map(),
  );
  const [undoBusyKey, setUndoBusyKey] = useState<string | null>(null);
  const [ledgerUndoBusyId, setLedgerUndoBusyId] = useState<string | null>(null);

  /*
   * The window, taken per gathering.
   *
   * Only finished events. A night still in progress would count as a miss for
   * every student who has not walked in yet, and would put the whole ministry
   * on the MIA list at 7:05pm.
   */
  /*
   * The clock ticks once a minute and almost never moves an event across the
   * "finished" boundary, so almost every tick picks exactly the same window.
   * Handing back a new array anyway recomputed every list on this screen —
   * gatherings, MIA, new faces, the summary tiles — sixty times an hour for a
   * leader who left the tab open. The window's identity only changes when its
   * members do.
   */
  const lastWindow = useRef<TallyEvent[]>([]);

  const recentEvents = useMemo(() => {
    const picked = selectInsightsWindow(events, now);

    if (!sameItems(lastWindow.current, picked)) lastWindow.current = picked;
    return lastWindow.current;
  }, [events, now]);

  /*
   * Narrowed to the gatherings this reader may work, before the read.
   *
   * This is where restriction stops being cosmetic for the core team: the
   * numbers on this screen come from registers, so a gathering the reader is
   * not on cannot appear in them at all. Silently shrinking would be the worst
   * failure available on a screen whose job is "who is missing" — a leader
   * would read a smaller MIA list as good news. So what was left out is named
   * under the tabs.
   */
  const workable = useMemo(() => recentEvents.filter(canWork), [recentEvents, canWork]);
  const { snapshots, denied, loading: snapshotsLoading, error } = useEventSnapshots(workable);
  /**
   * The registers have not all come back yet, so nothing on this screen that is
   * counted from them can be drawn. Declared up here rather than beside its two
   * siblings below because the tabs consult it, and they are settled before
   * anything is rendered.
   *
   * "Not yet", never "again" — the same rule `rosterSettled` states for the
   * roster, and it earns its keep for the same reason. The window is rebuilt
   * whenever the calendar or this reader's access does, and a rebuilt window is
   * briefly a set of nights nothing is cached for: `snapshots` empties, this
   * would go true a second time, and the chart a leader was already looking at
   * would drop back to a placeholder and then redraw. Once history has landed
   * once, what is in flight is a revalidation with nothing to correct until it
   * comes back different.
   */
  /*
   * Every register, not the first few. They are cached for the session, so
   * arriving here from a roster means one gathering's nights are already in
   * hand while the others are still being read, and lists computed from that
   * said every child of the other gatherings had not been seen anywhere.
   */
  const everyRegisterIn =
    snapshots.length > 0 && snapshots.length + denied.size >= workable.length;
  const sawHistory = useRef(false);
  useEffect(() => {
    if (everyRegisterIn) sawHistory.current = true;
  }, [everyRegisterIn]);
  const awaitingHistory = snapshotsLoading && !everyRegisterIn && !sawHistory.current;

  /** The gatherings excluded from every number on this screen, by title. */
  const excluded = useMemo(() => {
    const titles = new Map<string, string>();
    for (const event of recentEvents) {
      if (!canWork(event)) titles.set(chainKey(event), event.title);
    }
    return [...titles.values()].sort((a, b) => a.localeCompare(b));
  }, [recentEvents, canWork]);

  /*
   * The gatherings that actually happened, grouped by the chain they belong to.
   * A scheduled night with nobody checked in was cancelled, and counting it
   * would flag every student in the ministry as having missed it.
   */
  const gatherings = useMemo(() => groupByGathering(snapshots, series), [snapshots, series]);

  /**
   * What the screen lists: the gatherings that were held, or — until the
   * registers say which those are — the ones the calendar shows ran.
   *
   * The row sits above everything else on this screen, so drawing it only once
   * the registers had landed pushed the tiles, the call lists and the chart
   * down 60px, seconds after a leader started reading them. Which gatherings
   * ran is a fact about the calendar, and the calendar has streamed in before
   * this screen paints at all.
   *
   * It hands over to the history rather than standing in for it, because the
   * two can honestly disagree: a chain that was scheduled and that nobody ever
   * checked into is not a gathering this screen can say anything about, and
   * `groupByGathering` is what decides that. So the calendar's answer holds the
   * row until the real one arrives, and the real one wins.
   *
   * The handover asks the history what it has, not whether a read is out.
   * `awaitingHistory` was the question here, and it is false for one render
   * longer than it looks: `useEventSnapshots` starts its read from an effect,
   * so the render that first hands it a window reports no snapshots and no
   * read in flight — the shape of "asked, and there were none". For one frame
   * the row therefore agreed with the history's silence and drew nothing, and
   * on a machine loaded enough to paint that frame the row arrived a paint
   * later and shoved the whole screen down 60px: 0.0319 on the loading pass,
   * against a budget of 0.02, found with `LAYOUT_SHIFT_SLOW_READS`. Reading
   * `gatherings` directly cannot have a frame like that, because it is data
   * rather than a state of the read — the row appears with the tiles, from the
   * same answer, and changes only when a truer one lands.
   *
   * The cost is a calendar whose gatherings have no registers at all keeping
   * its tabs instead of losing them when the read comes back empty. That is an
   * install with nothing recorded yet, where the row names the gatherings it
   * has and every one of them is as empty as the screen says.
   */
  const planned = useMemo(() => gatheringsOnCalendar(workable, series), [workable, series]);
  const offered = gatherings.length > 0 ? gatherings : planned;

  // A gathering can leave the window while its page is open, and a link can name
  // one this reader is not on; both land on the list rather than on a page about
  // nothing.
  const active =
    offered.find((gathering) => gathering.key === selected) ??
    (offered.length === 1 ? offered[0]! : null);
  const activeKey = active?.key ?? null;
  const showOthers = !active && offered.length > 0 && searchParams.get('show') === 'others';
  const activeGathering = gatherings.find((gathering) => gathering.key === activeKey) ?? null;

  // Said out loud rather than left implicit: "last 8 gatherings" when the
  // calendar shows ten scheduled reads as a bug in the numbers, and a leader
  // who knows two nights were called off can confirm it. One-offs are excluded
  // — an empty retreat is not a cancelled gathering.
  const skipped = useMemo(
    () =>
      presumedCancelled(snapshots).filter(
        (snapshot) =>
          snapshot.event.mode === 'recurring' &&
          chainKey(snapshot.event) === activeKey,
      ).length,
    [snapshots, activeKey],
  );

  /*
   * The gatherings that have stopped meeting. Asked of the calendar until every
   * register is in: half of them make a gathering look older than it is.
   *
   * By the day, not the minute, because every list below hangs off the answer.
   */
  const dayNumber = Math.floor(now.getTime() / 86_400_000);
  const today = useMemo(() => new Date(dayNumber * 86_400_000), [dayNumber]);
  const resting = useMemo(
    () =>
      restingGatherings(
        awaitingHistory || gatherings.length === 0
          ? workable
          : gatherings.flatMap((gathering) => gathering.snapshots.map(({ event }) => event)),
        events,
        today,
      ),
    [awaitingHistory, gatherings, workable, events, today],
  );
  const restingHere = activeKey ? (resting.get(activeKey) ?? null) : null;

  /*
   * Whether this view has the people no gathering can claim on it, and whether
   * it has any call list at all. The list of gatherings, which is what the
   * screen opens on, has neither, and working them out anyway put a pass over
   * the roster for every gathering's nights behind each check-in that moved it.
   */
  const showsUnclaimed = showOthers || (active !== null && offered.length === 1);
  const showsCalls = active !== null || showsUnclaimed;

  /*
   * Computed over the whole window and filtered afterwards, never computed from
   * the filtered history: which gathering a first-timer walked into is a fact
   * about the calendar, and a window narrowed to Sunday would attribute a
   * Friday arrival to Sunday.
   */
  const miaRows = useMemo(
    () =>
      showsCalls
        ? computeMiaByGathering(students, snapshots, settings, series, transitions, resting)
        : [],
    [showsCalls, students, snapshots, settings, series, transitions, resting],
  );
  // Rows for one gathering, or the ones no gathering can claim.
  const mia = useMemo(
    () => miaRows.filter((row) => row.gatheringKey === activeKey),
    [miaRows, activeKey],
  );
  const missedLast = useMemo(
    () =>
      activeGathering ? computeMissedLast(activeGathering, students, settings, transitions) : [],
    [activeGathering, students, settings, transitions],
  );
  /**
   * People seen at nothing lately, wherever they used to go.
   *
   * Under the list of gatherings, and also on the page of a ministry's only
   * one, which is the only page that ministry has.
   */
  const unseen = useMemo(
    () =>
      splitUnseen(
        miaRows.filter((row) => row.gatheringKey === null),
        today,
      ),
    [miaRows, today],
  );
  const unseenReleases = useMemo(
    () =>
      new Map([...sessionReleases].filter(([, release]) => release.item.gatheringKey === null)),
    [sessionReleases],
  );

  /*
   * The act, from the row that announces the need for it.
   *
   * A gathering row releases from that gathering; an unseen row that a
   * moved-on release produced re-answers the same release (usually with the
   * other reason). One student at a time, deliberately — see `ReleaseDialog`
   * for why there is no multi-select.
   */
  const handleResolve = useCallback((item: MiaStudent) => {
    const chain = item.gatheringKey ?? item.release?.chainKey;
    if (!chain) return;
    setPendingRelease({
      item,
      target: {
        student: item.student,
        chainKey: chain,
        gatheringTitle: item.gatheringTitle ?? item.release?.fromTitle ?? t('Dashboard.thisGathering'),
        // An unseen row is by definition unseen since its last visit; a
        // gathering row carries the pre-computed mark or nothing.
        notSeenAnywhereSince:
          item.notSeenAnywhereSince ?? (item.gatheringKey === null ? item.lastAttendedAt : null),
      },
    });
  }, [t]);

  const confirmRelease = useCallback(
    async (target: ReleaseTarget, reason: TransitionReason, note: string) => {
      if (!pendingRelease || !user) return;
      setReleaseBusy(true);
      try {
        await releaseStudent({
          chainKey: target.chainKey,
          studentId: target.student.id,
          reason,
          note,
          uid: user.uid,
          authorName: profile?.displayName ?? user.email ?? t('Dashboard.somebody'),
        });
        const key = sessionReleaseKey(pendingRelease.item.gatheringKey, target.student.id);
        setSessionReleases((current) =>
          new Map(current).set(key, { item: pendingRelease.item, reason }),
        );
        setPendingRelease(null);
      } catch {
        show(t('Dashboard.releaseFailed'), { tone: 'error' });
      } finally {
        setReleaseBusy(false);
      }
    },
    [pendingRelease, user, profile, show, t],
  );

  const handleUndoSessionRelease = useCallback(
    async (release: SessionRelease) => {
      const chain = release.item.gatheringKey ?? release.item.release?.chainKey;
      if (!chain) return;
      const key = sessionReleaseKey(release.item.gatheringKey, release.item.student.id);
      setUndoBusyKey(key);
      try {
        await undoRelease(chain, release.item.student.id);
        setSessionReleases((current) => {
          const next = new Map(current);
          next.delete(key);
          return next;
        });
      } catch {
        show(t('Dashboard.undoFailed'), { tone: 'error' });
      } finally {
        setUndoBusyKey(null);
      }
    },
    [show, t],
  );

  /*
   * The ledger, scoped like every list on this screen: one gathering's
   * releases under its tab, all of them under "All". Names come from the
   * roster (the record holds ids), titles from the same map the tabs use, and
   * a release the student's own attendance has stood down is rendered as
   * stood down rather than dropped.
   */
  const ledgerRows = useMemo<LedgerRow[]>(() => {
    if (!showsCalls) return [];
    const scoped = activeKey
      ? transitions.filter((transition) => transition.chainKey === activeKey)
      : transitions;
    if (scoped.length === 0) return [];

    const titles = new Map<string, string>();
    for (const entry of [...planned, ...gatherings]) titles.set(entry.key, entry.title);
    const byChain = new Map(gatherings.map((gathering) => [gathering.key, gathering.snapshots]));

    /*
     * Every id a student answers to, own and merged, indexed once: a search of
     * the roster per release was a season of releases times the whole ministry,
     * and one naming somebody no longer on it read to the end every time. The
     * first student to claim an id keeps it.
     */
    const byId = new Map<string, Student>();
    for (const student of students) {
      for (const id of [student.id, ...(student.mergedFromStudentIds ?? [])]) {
        if (!byId.has(id)) byId.set(id, student);
      }
    }

    return scoped.map((transition) => {
      const student = byId.get(transition.studentId);
      return {
        transition,
        studentName: student ? studentFullName(student) : t('Dashboard.someoneUnknown'),
        gatheringTitle: titles.get(transition.chainKey) ?? null,
        inert: isInertRelease(
          transition,
          byChain.get(transition.chainKey),
          student?.id ?? transition.studentId,
        ),
      };
    });
  }, [showsCalls, transitions, activeKey, planned, gatherings, students, t]);

  const handleLedgerUndo = useCallback(
    async (transition: Transition) => {
      setLedgerUndoBusyId(transition.id);
      try {
        await undoRelease(transition.chainKey, transition.studentId);
      } catch {
        show(t('Dashboard.undoFailed'), { tone: 'error' });
      } finally {
        setLedgerUndoBusyId(null);
      }
    },
    [show, t],
  );

  /*
   * The whole calendar, not `recentEvents`, and this is the one list here that
   * wants it.
   *
   * A first-timer appears the instant they are checked in — `firstAttendedAt`
   * is on the student document and streams live — but the history above is
   * finished nights only, on purpose, so nothing in it can name the night they
   * are standing in. The row said "Unknown event" for the whole of a visitor's
   * first evening, which is exactly when a leader reads it. `nameArrivals`
   * falls back to the gathering that began on that instant; passing the events
   * unfiltered is what lets it.
   */
  /*
   * The clock decides only who is still inside the eight weeks, and almost no
   * minute moves anybody out of them. Held on to like `recentEvents` above, or
   * every tick named every first-timer afresh and handed new rows to the cards,
   * the names on them and the one-off list, on a tab somebody left open.
   */
  const lastArrivals = useRef<Student[]>([]);
  const arrivals = useMemo(() => {
    const recent = recentArrivals(students, now);

    if (!sameItems(lastArrivals.current, recent)) lastArrivals.current = recent;
    return lastArrivals.current;
  }, [students, now]);
  const visitorRows = useMemo(
    () => nameArrivals(arrivals, snapshots, events),
    [arrivals, snapshots, events],
  );
  /**
   * One gathering's first-timers, or the ones no row on the list accounts for:
   * met at a one-off, or at a gathering still on its first night.
   */
  const newVisitors = useMemo(
    () =>
      activeKey
        ? visitorRows.filter((row) => row.gatheringKey === activeKey && !row.atOpening)
        : visitorRows.filter(
            (row) =>
              !row.atOpening && !offered.some((gathering) => gathering.key === row.gatheringKey),
          ),
    [visitorRows, activeKey, offered],
  );

  /** Its first night ever was inside these weeks, and is not in the list. */
  const justOpened = visitorRows.some((row) => row.gatheringKey === activeKey && row.atOpening);

  /*
   * Who has a contact on file is Planning Center's answer, not the roster's: a
   * roster read reports `profileComplete: null` for everybody, because
   * hydrating households is not work a counselor should wait through at a door.
   * Asked here, by the one screen that lists the students nobody can reach.
   */
  const adultContact = useAdultContact();
  // Counted, not listed: `computeIncompleteProfiles` puts them in order by name,
  // and the link this feeds says only how many, where the unclaimed are shown.
  const incomplete = useMemo(
    () =>
      showsUnclaimed
        ? students.filter((student) => isUnreachable(student, adultContact.reachable)).length
        : 0,
    [showsUnclaimed, students, adultContact.reachable],
  );

  /*
   * The two session-held answers a follow-up file needs and its rows do not
   * carry: who can be reached, and when each backend last answered. Assembled
   * once here rather than in three cards, so all three files agree.
   */
  const exportContext = useMemo(
    () => ({ reachable: adultContact.reachable, backends: rosterBackends }),
    [adultContact.reachable, rosterBackends],
  );
  /*
   * The roster arrives separately from the streams — it is read from Planning
   * Center — and every list on this screen is a statement about who is on it.
   *
   * Without this the screen spends its first second saying "Nobody has missed 3
   * in a row — nice" and then replaces it with eleven names. The check-in screen
   * holds its roster behind a skeleton for exactly this reason: a list that
   * fills in after the fact is one a leader has already read and believed.
   *
   * `rosterLoading` alone, not "and there is nobody yet": the roster is the
   * union of Planning Center's people and Tally's own documents, and the second
   * half streams in from Firestore in milliseconds. Waiting only for an *empty*
   * roster therefore waited for nothing at all — five quick-added visitors were
   * enough to call it loaded and publish a call list missing everybody else.
   *
   * Only until the first read settles, though. `rosterLoading` is equally true
   * of every re-read after it, including the one fired on coming back to the
   * tab, and waiting on that meant a counselor returning from their texts
   * watched every number blank to a dash and every list vanish — the screen they
   * had already read, taken away and handed back a second later. Once a roster
   * has landed once, these numbers are computed from a real one, and a
   * revalidation has nothing to correct until it comes back different.
   */
  const awaitingRoster = rosterLoading && !rosterSettled;
  const awaiting = awaitingHistory || awaitingRoster;

  const rows: GatheringRow[] = useMemo(
    () =>
      offered.filter(({ key }) => !resting.has(key)).map(({ key, title }) => {
        const gathering = gatherings.find((candidate) => candidate.key === key) ?? null;
        const fresh = visitorRows.filter((row) => row.gatheringKey === key);
        return {
          key,
          title,
          // Not from half the registers: a night still being read would be a
          // gap in the counts, and a gap reads as a week nobody met.
          nights: awaitingHistory
            ? null
            : gathering
              ? computeAttendanceTrend(gathering.snapshots)
              : [],
          faces: awaiting ? null : fresh.filter((row) => !row.atOpening).map(nameOf),
          opened: fresh.some((row) => row.atOpening),
        };
      }),
    [offered, resting, gatherings, awaiting, awaitingHistory, visitorRows],
  );
  const restingRows = useMemo(
    () =>
      offered.flatMap(({ key, title }) => {
        const rest = resting.get(key);
        return rest ? [{ key, title, lastHeldAt: rest.lastHeldAt }] : [];
      }),
    [offered, resting],
  );

  // Somebody new at the retreat is a new face, and is on that list with a name
  // and a date. Once is enough.
  const oneOffOnly = useMemo(() => {
    if (!showsUnclaimed) return [];
    const fresh = new Set(newVisitors.map((row) => row.student.id));
    return computeOneOffOnly(students, snapshots).filter((row) => !fresh.has(row.student.id));
  }, [showsUnclaimed, students, snapshots, newVisitors]);

  if (loading) return <LoadingScreen message={t('Dashboard.loading')} />;

  /** The people no gathering's page can speak for. */
  const unclaimed = awaiting ? null : (
    <>
      <UnseenList
        recent={unseen.recent}
        earlier={unseen.earlier}
        onContactAdded={adultContact.refresh}
        exportContext={exportContext}
        onResolve={readOnly ? undefined : handleResolve}
        sessionReleases={unseenReleases}
        onUndoSessionRelease={readOnly ? undefined : handleUndoSessionRelease}
        undoBusyKey={undoBusyKey}
      />
      <OneOffOnlyList items={oneOffOnly} exportContext={exportContext} />
    </>
  );

  return (
    <PageFrame width="lg">
      <header>
        {showOthers || (active && offered.length > 1) ? (
          <Link
            to="/dashboard"
            className="-my-2 inline-flex min-h-11 items-center text-sm font-semibold text-brand-300"
          >
            {t('Insights.back')}
          </Link>
        ) : null}
        <h1 className="text-xl font-bold text-ink-50">
          {active?.title ?? (showOthers ? t('Insights.others') : t('Dashboard.title'))}
        </h1>
        {restingHere ? (
          <p className="mt-0.5 max-w-prose text-sm text-ink-400">
            {t(restingHere.nextAt ? 'Insights.restingBreak' : 'Insights.restingEnded', {
              date: time.weekdayDate(restingHere.lastHeldAt),
              next: restingHere.nextAt ? time.weekdayDate(restingHere.nextAt) : '',
            })}
          </p>
        ) : showOthers || (active && offered.length > 1) ? null : (
          /* A line the answer has to fit in, reserved because this sits above
             everything else on the screen. */
          <p className="mt-0.5 min-h-5 text-sm text-ink-500">
            {active
              ? t('Dashboard.title')
              : offered.length > 0
                ? t('Insights.intro')
                : null}
          </p>
        )}
        {active && !restingHere && skipped > 0 ? (
          <p className="mt-1 text-xs text-ink-600">
            {t('Dashboard.skippedGatherings', { count: skipped })}
          </p>
        ) : null}
      </header>

      {excluded.length > 0 && !showOthers && (!active || offered.length === 1) ? (
        <p className="text-xs text-ink-500">
          {excluded.length === 1
            ? t('Dashboard.excludedOne', { name: excluded[0]! })
            : t('Dashboard.excludedMany', {
                names: excluded.slice(0, -1).join(', '),
                last: excluded[excluded.length - 1]!,
              })}
        </p>
      ) : null}

      {error ? <ErrorBanner message={t('Dashboard.historyError', { error })} /> : null}

      {/* Said once for the whole screen: every list waits on the same two
          reads, and three interleaved announcements name no more than one. */}
      {awaiting ? (
        <span role="status" className="sr-only">
          {awaitingRoster ? t('Common.loadingRoster') : t('Common.loadingHistory')}
        </span>
      ) : null}

      {offered.length === 0 ? (
        <Card>
          {streamErrors?.events !== undefined ? (
            /* A refused calendar arrives as an empty one. */
            <EmptyState
              title={t('Errors.calendarUnreadTitle')}
              description={t('Errors.calendarUnreadBody')}
            />
          ) : excluded.length > 0 ? (
            /* "No gatherings on record" under a line naming the ones left out
               would contradict it: they were held, and this reader is not on
               them. The page an event opens to names who can change that. */
            <EmptyState
              title={t('Dashboard.emptyLockedTitle')}
              description={t('Dashboard.emptyLockedBody')}
              action={
                <Link
                  to="/events"
                  className="inline-flex min-h-11 items-center rounded-xl bg-ink-800 px-4 text-sm font-semibold text-ink-100 ring-1 ring-ink-700 hover:bg-ink-700"
                >
                  {t('ChooseEvent.goToEvents')}
                </Link>
              }
            />
          ) : (
            <EmptyState title={t('Dashboard.emptyTitle')} description={t('Dashboard.emptyBody')} />
          )}
        </Card>
      ) : active && restingHere ? (
        /* What it was, and nothing asked about it: nobody can miss a gathering
           that is not being held. */
        <>
          <LastTimeCard
            key={active.key}
            gatheringKey={active.key}
            gathering={awaitingHistory ? null : activeGathering}
          />
          <TransitionLedger
            rows={ledgerRows}
            showGathering={false}
            onUndo={readOnly ? undefined : handleLedgerUndo}
            undoBusyId={ledgerUndoBusyId}
          />
          {offered.length === 1 ? unclaimed : null}
        </>
      ) : active ? (
        /*
         * One column where there is a thumb, in the order the questions come:
         * how it went, who has stopped, who is new, who missed this one. Two
         * where there is a pointer, and the call list keeps the fluid one,
         * because its rows are the wide ones. See `MiaList` for what 28rem and
         * 24rem are measured against.
         *
         * The waiting shape is drawn by the cards themselves, so an answer
         * landing swaps rows inside a card that stays put.
         */
        <div className="flex flex-col gap-4 lg:gap-6">
          <LastTimeCard
            key={active.key}
            gatheringKey={active.key}
            gathering={awaitingHistory ? null : activeGathering}
          />
          <div className="flex flex-col gap-4 lg:grid lg:grid-cols-2 lg:items-start lg:gap-6">
            <NewVisitorList
              items={newVisitors}
              justOpened={justOpened}
              loading={awaiting}
              gatheringTitle={active.title}
              reachable={adultContact.reachable}
              onContactAdded={adultContact.refresh}
              exportContext={exportContext}
            />
            <div className="flex min-w-0 flex-col gap-4">
              <MiaList
                items={mia}
                threshold={settings.miaConsecutiveMisses}
                loading={awaiting}
                gatheringTitle={active.title}
                gatheringKey={active.key}
                onContactAdded={adultContact.refresh}
                exportContext={exportContext}
                onResolve={readOnly ? undefined : handleResolve}
                sessionReleases={sessionReleases}
                onUndoSessionRelease={readOnly ? undefined : handleUndoSessionRelease}
                undoBusyKey={undoBusyKey}
              />
              <MissedLastList
                items={missedLast}
                gatheringTitle={active.title}
                loading={awaiting}
                onContactAdded={adultContact.refresh}
                exportContext={exportContext}
              />
              {/* Rendered whenever there is anything to say, including over an
                  empty list: "nobody to call" must never be the only record of
                  what was released from it. */}
              <TransitionLedger
                rows={ledgerRows}
                showGathering={false}
                onUndo={readOnly ? undefined : handleLedgerUndo}
                undoBusyId={ledgerUndoBusyId}
              />
            </div>
          </div>
          {offered.length === 1 ? unclaimed : null}
        </div>
      ) : showOthers ? (
        <>
          {newVisitors.length > 0 ? (
            <NewVisitorList
              items={newVisitors}
              reachable={adultContact.reachable}
              onContactAdded={adultContact.refresh}
              exportContext={exportContext}
            />
          ) : null}
          <RestingList rows={restingRows} />
          {unclaimed}
          <TransitionLedger
            rows={ledgerRows}
            showGathering
            onUndo={readOnly ? undefined : handleLedgerUndo}
            undoBusyId={ledgerUndoBusyId}
          />
        </>
      ) : (
        <>
          <GatheringRows rows={rows} />
          {/* With nothing meeting, the ones that used to are the screen. */}
          {rows.length === 0 ? <RestingList rows={restingRows} /> : null}
          <Link
            to={OTHERS_PATH}
            className="inline-flex min-h-11 flex-wrap items-center gap-x-3 self-start text-sm text-ink-400 hover:text-ink-200"
          >
            {t('Insights.others')}
            {!awaiting && newVisitors.length > 0 ? (
              <span className="text-ink-500">
                {t('Insights.othersNew', { count: newVisitors.length })}
              </span>
            ) : null}
            <span aria-hidden="true">›</span>
          </Link>
        </>
      )}

      {/* A count and a way to the list, not a second copy of it. Held until
          both reads are in: a number that says 5 and becomes 12 a second later
          has already been read and believed. */}
      {showsUnclaimed && !awaitingRoster && adultContact.loaded && incomplete > 0 ? (
        <Link
          to="/students"
          state={{ quick: 'incomplete' }}
          className="inline-flex min-h-11 items-center text-sm font-semibold text-brand-300"
        >
          {t('Insights.noContact', { count: incomplete })}
        </Link>
      ) : null}

      <ReleaseDialog
        target={pendingRelease?.target ?? null}
        threshold={settings.miaConsecutiveMisses}
        busy={releaseBusy}
        onClose={() => setPendingRelease(null)}
        onConfirm={confirmRelease}
      />
    </PageFrame>
  );
}
