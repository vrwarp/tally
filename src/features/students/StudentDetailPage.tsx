/**
 * One student, everything the core team needs about them.
 *
 * The page is built around the question a leader actually arrives with: "how
 * long has it been since we saw them, and who do I call?" So contact actions and
 * the consecutive-miss streak sit above the fold, and the attendance history
 * below is the evidence for the streak rather than a report in its own right.
 *
 * The history is grouped by gathering, exactly as the dashboard is, and for the
 * same reason: one pooled list of nights alternating Friday, Sunday, Friday made
 * a Sunday-only student look like somebody missing half of everything. Each
 * gathering carries its own streak — the one the MIA list computed, from the
 * same function — and one-off events sit in a group of their own at the bottom,
 * where "missed" is not a word that applies.
 *
 * History covers a year, over the events already in memory, and is read once —
 * past attendance does not change while this page is open. What it costs is the
 * interesting part: see `useProfileHistory`, which answers "was this student
 * here?" from the student's own records and "did this gathering happen?" from
 * the skipped-nights registry, rather than reading a year of registers to
 * derive both.
 */
import { memo, useCallback, useMemo, useState, type ReactNode } from 'react';
import { Link, useLocation, useNavigate, useParams } from 'react-router-dom';
import {
  Badge,
  Button,
  CakeIcon,
  Card,
  CardHeader,
  ChevronLeftIcon,
  EmptyState,
  ErrorBanner,
  LoadingScreen,
  MailIcon,
  MessageIcon,
  PhoneIcon,
  SkeletonRows,
  StatTile,
} from '@/components/ui';
import { PageFrame } from '@/components/PageFrame';
import { RosterErrorBanner } from '@/components/RosterErrorBanner';
import { useAuth, useReadOnly } from '@/context/authContext';
import { useData } from '@/context/dataContext';
import { EarlierAttendance } from '@/features/students/EarlierAttendance';
import { historyWindow, historyWindowStart } from '@/features/students/historyWindow';
import { reconcileSeen, type SeenDates } from '@/features/students/seenDates';
import { useProfileHistory } from '@/features/students/useProfileHistory';
import { useToast } from '@/context/toastContext';
import {
  groupByGathering,
  isInertRelease,
  orderSnapshotsNewestFirst,
  standingIn,
  transitionsFor,
  type GatheringStanding,
} from '@/features/dashboard/insights';
import { ReleaseDialog, type ReleaseTarget } from '@/features/dashboard/ReleaseDialog';
import { AddParentContact } from '@/features/students/AddParentContact';
import { EditBirthday } from '@/features/students/EditBirthday';
import { StudentEditorModal } from '@/features/students/StudentEditorModal';
import { StudentSyncStrip } from '@/features/students/StudentSyncStrip';
import { useNow } from '@/hooks/useNow';
import { usePersonDetails } from '@/hooks/usePersonDetails';
import {
  birthdayState,
  birthdayYear,
  formatBirthdayLong,
  type BirthdayState,
} from '@/lib/birthday';
import { chainKey } from '@/lib/materialize';
import { pcoPersonUrl } from '@/lib/planningCenter';
import { profileBack } from '@/lib/profileBack';
import { sessionOutcome, type SessionOutcome } from '@/lib/sessionHistory';
import { formatPhone, initials } from '@/lib/utils';
import { cn } from '@/lib/cn';
import { gradeSentence } from '@/lib/grades';
import {
  addRosterMember,
  pushStudentToPlanningCenter,
  recreatePlanningCenterPerson,
  removeRosterMember,
} from '@/services/functions';
import { setStudentStatus } from '@/services/students';
import { releaseStudent, undoRelease } from '@/services/transitions';
import { useTransitions } from '@/hooks/useTransitions';
import {
  cancelUpstreamEdit,
  dismissUpstreamEdit,
  retryUpstreamEdit,
} from '@/services/upstreamEdits';
import {
  TRANSITION_REASON_LABEL,
  backendLabelOf,
  backendOfStudent,
  needsAHuman,
  studentFullName,
  type Student,
  type TallyEvent,
  type Transition,
  type TransitionReason,
} from '@/types';
import { useLocale, useTranslations } from 'use-intl';
import { useGrades } from '@/hooks/usePureStrings';
import { useTimeFormats } from '@/hooks/useTimeFormats';
import { useServerText } from '@/hooks/useServerText';

/** The group one-off events go in. Not a `chainKey`, and cannot collide with one. */
const ONE_OFF_GROUP = 'one-off';

/** Stands in while there is no student to reconcile — the page renders nothing of it. */
const NEVER_SEEN: SeenDates = { firstSeenAt: null, lastSeenAt: null, unseenInWindow: false };

interface HistoryEntry {
  event: TallyEvent;
  present: boolean;
  outcome: SessionOutcome;
}

interface HistoryGroup {
  key: string;
  title: string;
  /** Null for the one-off group, and for a gathering with no held night loaded. */
  standing: GatheringStanding | null;
  /** Every loaded night of it, newest first, cancelled ones included. */
  entries: HistoryEntry[];
}

/** `tel:`/`sms:` want a dialable string, not "(555) 010-0100". */
function dialable(phone: string): string {
  return phone.replace(/[^\d+]/g, '');
}

export function StudentDetailPage() {
  const serverText = useServerText();
  const time = useTimeFormats();
  const grades = useGrades();
  const t = useTranslations('StudentDetail');
  const tCommon = useTranslations('Common');
  const tEditor = useTranslations('StudentEditor');
  const locale = useLocale();
  const tNav = useTranslations('Nav');
  const { studentId } = useParams();
  const navigate = useNavigate();
  const location = useLocation();
  // Back to the screen the profile was opened from. See `profileBack`.
  const back = profileBack(location.state);
  const { students, events, series, settings, loading, rosterError, refreshRoster, upstreamEdits } =
    useData();
  const { user, profile } = useAuth();
  /*
   * A viewer reads the student — the profile Tally holds, the attendance, the
   * releases — and is offered nothing that changes one. Nor is a viewer shown
   * the Planning Center contact card: it is a parent's phone number and email,
   * the same reason Review is closed to them, so the details read that carries
   * it is never made.
   */
  const readOnly = useReadOnly();
  const { show } = useToast();
  const now = useNow(60_000);

  const [editorOpen, setEditorOpen] = useState(false);
  // Stable, so the closed editor sits out this page's renders. See its memo.
  const closeEditor = useCallback(() => setEditorOpen(false), []);
  const [statusBusy, setStatusBusy] = useState(false);
  const [push, setPush] = useState<{ state: 'idle' | 'busy' | 'done' | 'error'; message: string }>({
    state: 'idle',
    message: '',
  });
  const [recreateBusy, setRecreateBusy] = useState(false);
  const [recreateForm, setRecreateForm] = useState<{
    open: boolean;
    firstName: string;
    lastName: string;
  }>({ open: false, firstName: '', lastName: '' });

  const student = students.find((candidate) => candidate.id === studentId) ?? null;

  /*
   * The one edit this record is about, newest first.
   *
   * At most one is drawn, because a strip is a sentence and two of them stacked
   * is a screen arguing with itself. Newest wins: a leader looking at this page
   * cares what is happening now, and a job that needs a human keeps its place
   * because nothing newer can settle it.
   */
  const edit = useMemo(() => {
    if (!studentId) return null;
    const mine = upstreamEdits
      .filter((candidate) => candidate.studentId === studentId)
      .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
    return mine[0] ?? null;
  }, [upstreamEdits, studentId]);

  /** Which way the record's own primary and the strip's trade weight. */
  const editNeedsAHuman = edit !== null && needsAHuman(edit);
  const {
    details,
    error: detailsError,
    loaded: detailsLoaded,
    unavailable: detailsUnavailable,
    refresh: refreshDetails,
  } = usePersonDetails(readOnly ? null : student);

  /*
   * "Not answered yet", not merely "in flight". `loading` is raised inside an
   * effect, which runs after the first paint — so a screen branching on it
   * draws one frame of "nobody can reach this family" before the spinner, and
   * that frame moves everything below it twice. `loaded` is false from the
   * start; `unavailable` (a student no backend holds) never loads and must not
   * wait forever.
   */
  const detailsPending = !readOnly && !detailsLoaded && !detailsUnavailable && !detailsError;

  const recentEvents = useMemo(() => historyWindow(events, now), [events, now]);

  /*
   * Not `useEventSnapshots`. That reads every night's whole register, which is
   * what a year of history cannot afford — see `useProfileHistory`, which asks
   * the student's own records who was where and the skipped-nights registry
   * which gatherings happened, and only falls back to reading registers for
   * nights nobody has examined yet.
   */
  const {
    snapshots,
    withheld,
    settled: historySettled,
    error: historyError,
  } = useProfileHistory(student, recentEvents, historyWindowStart(now));

  /*
   * The numbers below are counted from the calendar and this student's nights,
   * and before both are in, every one of them comes out as nought. "Missed in a
   * row: 0" in green is exactly what a leader hopes to read, so it waits until
   * it is true. A read that failed is not still coming, and says so instead.
   */
  const historyRead = !loading && historySettled;
  const historyPending = !historyRead && !historyError;

  /**
   * The gatherings left out of everything above, by name.
   *
   * A profile that quietly drops a gathering is a profile that under-reports
   * somebody's attendance to the person deciding whether to ring their family:
   * the streak, the last-seen date and the grid are all built from the same
   * snapshots, and none of them can carry a night this reader was never shown.
   * So the omission is stated, and stated by name — "some of this is missing"
   * leaves a leader guessing at how much.
   *
   * Named from `series` first, exactly as `groupByGathering` does, so a
   * gathering reads the same here as it does in the headers below.
   */
  const withheldTitles = useMemo(() => {
    if (withheld.size === 0) return [];

    const seriesTitles = new Map(series.map((entry) => [entry.id, entry.title]));
    const byChain = new Map<string, string>();

    for (const event of recentEvents) {
      if (!withheld.has(event.id)) continue;
      const key = chainKey(event);
      if (byChain.has(key)) continue;
      byChain.set(
        key,
        (event.seriesId ? seriesTitles.get(event.seriesId) : undefined) ?? event.title,
      );
    }

    return [...byChain.values()].sort((a, b) => a.localeCompare(b));
  }, [withheld, recentEvents, series]);

  /**
   * When this student was first and last actually seen.
   *
   * Not `student.firstAttendedAt` / `student.lastAttendedAt` directly: those are
   * high-water marks that a taken-back tap or a deleted night leaves standing,
   * and this page is the one place holding the evidence to say so. See
   * `reconcileSeen`. Before the history lands — and if it fails to — there are
   * no snapshots to reconcile against and this is exactly the stored pair, which
   * is what the page showed before.
   */
  const seen = useMemo(
    () => (student ? reconcileSeen(student, snapshots) : NEVER_SEEN),
    [student, snapshots],
  );

  /**
   * The history, split into the gatherings it belongs to, with each gathering's
   * own streak — computed by `standingIn`, the same function behind the MIA
   * list, so this page and the dashboard can never disagree about a number a
   * leader is about to phone a family over.
   *
   * Built from every loaded snapshot rather than from `groupByGathering`'s held
   * ones, because a cancelled night still earns a row here: it is the evidence
   * for why the streak skipped it, and without the row the count looks wrong.
   */
  const groups = useMemo<HistoryGroup[]>(() => {
    if (!student) return [];

    const standings = new Map(
      groupByGathering(snapshots, series).map((gathering) => [
        gathering.key,
        { title: gathering.title, standing: standingIn(gathering, student, settings) },
      ]),
    );

    const recurring = new Map<string, HistoryGroup>();
    const oneOff: HistoryEntry[] = [];

    for (const snapshot of orderSnapshotsNewestFirst(snapshots)) {
      const entry: HistoryEntry = {
        event: snapshot.event,
        present: snapshot.presentStudentIds.has(student.id),
        // A night nobody was checked into is not an absence: it is a night that
        // did not happen. Labelling it here is what makes the streak legible —
        // otherwise it looks like the count skipped a row.
        outcome: sessionOutcome(snapshot),
      };

      if (snapshot.event.mode === 'oneoff') {
        oneOff.push(entry);
        continue;
      }

      const key = chainKey(snapshot.event);
      const existing = recurring.get(key);
      if (existing) {
        existing.entries.push(entry);
        continue;
      }

      // A gathering whose every loaded night was cancelled has no standing —
      // there is nothing it could tell us — but its nights still show.
      const known = standings.get(key);
      recurring.set(key, {
        key,
        title: known?.title ?? snapshot.event.title,
        standing: known?.standing ?? null,
        entries: [entry],
      });
    }

    const groups = [...recurring.values()];
    // One-offs last: they are not a gathering, and nothing above them applies.
    if (oneOff.length > 0) {
      groups.push({ key: ONE_OFF_GROUP, title: t('oneOffEvents'), standing: null, entries: oneOff });
    }
    return groups;
  }, [snapshots, series, student, settings, t]);

  /*
   * The aging-out record for this student (docs/aging-out.md), and the page's
   * half of the act. This is the n=1 entrance — the nursery drip, the mid-year
   * move — where no MIA row exists yet to act from: Ruth decides at the
   * birthday, from the gathering's own standing block below.
   */
  const { transitions } = useTransitions();
  const [pendingRelease, setPendingRelease] = useState<ReleaseTarget | null>(null);
  const [releaseBusy, setReleaseBusy] = useState(false);
  const [releaseUndoBusyKey, setReleaseUndoBusyKey] = useState<string | null>(null);

  /**
   * The release standing against each gathering here, inertness included.
   *
   * Most recent wins where a merge contributed a second document, and an inert
   * one is kept — the standing block renders it *as* stood down rather than
   * pretending nobody ever decided anything.
   */
  const releasesByChain = useMemo(() => {
    const map = new Map<string, { transition: Transition; inert: boolean }>();
    if (!student) return map;

    const byChain = new Map<string, typeof snapshots>();
    for (const snapshot of snapshots) {
      if (snapshot.event.mode !== 'recurring') continue;
      const key = chainKey(snapshot.event);
      const held = byChain.get(key);
      if (held) held.push(snapshot);
      else byChain.set(key, [snapshot]);
    }

    for (const transition of transitionsFor(student, transitions)) {
      const existing = map.get(transition.chainKey);
      if (existing && existing.transition.releasedAt >= transition.releasedAt) continue;
      map.set(transition.chainKey, {
        transition,
        inert: isInertRelease(transition, byChain.get(transition.chainKey), student.id),
      });
    }
    return map;
  }, [student, transitions, snapshots]);

  const openRelease = (group: HistoryGroup) => {
    if (!student) return;
    // "Seen nowhere since": their last presence in this group, with no presence
    // anywhere — any group, one-offs included — after it. The strongest
    // sentence in the dialog is for exactly this case.
    const lastHere = group.entries.find((entry) => entry.present)?.event.startAt ?? null;
    const seenSince =
      lastHere !== null &&
      snapshots.some(
        (snapshot) =>
          snapshot.event.startAt.getTime() > lastHere.getTime() &&
          snapshot.presentStudentIds.has(student.id),
      );
    setPendingRelease({
      student,
      chainKey: group.key,
      gatheringTitle: group.title,
      notSeenAnywhereSince: lastHere !== null && !seenSince ? lastHere : null,
    });
  };

  const confirmRelease = async (
    target: ReleaseTarget,
    reason: TransitionReason,
    note: string,
  ) => {
    if (!user) return;
    setReleaseBusy(true);
    try {
      await releaseStudent({
        chainKey: target.chainKey,
        studentId: target.student.id,
        reason,
        note,
        uid: user.uid,
        authorName: profile?.displayName ?? user.email ?? 'Somebody',
      });
      setPendingRelease(null);
    } catch {
      show(t('releaseFailed'), { tone: 'error' });
    } finally {
      setReleaseBusy(false);
    }
  };

  const handleReleaseUndo = async (transition: Transition) => {
    setReleaseUndoBusyKey(transition.id);
    try {
      await undoRelease(transition.chainKey, transition.studentId);
    } catch {
      show(t('undoFailed'), { tone: 'error' });
    } finally {
      setReleaseUndoBusyKey(null);
    }
  };

  /**
   * The streak the tile reports: the gathering they have drifted furthest from,
   * counting only the ones they actually come to.
   *
   * A Friday regular has "missed" every Sunday School there has ever been, and
   * leading the page with that number would accuse them of drifting from a
   * gathering that was never theirs — the same exclusion the MIA list makes.
   * Somebody no gathering has seen falls through to the pooled count, which is
   * what the dashboard shows them as too.
   */
  const worst = useMemo(() => {
    const theirs = groups.filter((group) => group.standing?.wasRegular);

    if (theirs.length > 0) {
      const leader = theirs.reduce((best, group) =>
        group.standing!.consecutiveMisses > best.standing!.consecutiveMisses ? group : best,
      );
      return { streak: leader.standing!.consecutiveMisses, scope: leader.title };
    }

    const seenAtAll = groups.some((group) => group.entries.some((entry) => entry.present));
    if (seenAtAll) return { streak: 0, scope: null };

    // Seen at nothing. Every night since they joined is a night they missed.
    return {
      streak: groups.reduce((sum, group) => sum + (group.standing?.eligible ?? 0), 0),
      scope: null,
    };
  }, [groups]);
  const streak = worst.streak;

  if (!student) {
    if (loading) return <LoadingScreen message={t('loading')} />;
    return (
      /* The same frame as the page it stands in for. A hand-written container
         here was how this branch used to sit 80px left of every other screen
         in the app, on the one screen a leader arrives at from a link. */
      <PageFrame width="2xl">
        {/* Without this the screen blames the link, which is the one thing that
            is not wrong: the student is on the roster, their name is not. */}
        <RosterErrorBanner />
        <Card>
          <EmptyState
            icon={rosterError ? '⚠️' : '🤷'}
            title={rosterError ? t('notReadableTitle') : t('notFoundTitle')}
            description={
              rosterError
                ? t('notReadableBody')
                : t('notFoundBody')
            }
            action={
              <Link
                to="/students"
                className="inline-flex min-h-11 items-center rounded-xl bg-ink-800 px-4 text-sm font-semibold text-ink-100 ring-1 ring-ink-700"
              >
                {t('backToStudents')}
              </Link>
            }
          />
        </Card>
      </PageFrame>
    );
  }

  const name = studentFullName(student);
  const grade = gradeSentence(grades, student);
  const backend = backendOfStudent(student);
  const backendName = backendLabelOf(student);
  const phone = details?.contactPhone?.trim() ?? '';
  const email = details?.contactEmail?.trim() ?? '';
  /*
   * The name on file, or a phrase that claims nothing. It used to fall back to
   * `${name}'s parent`, which asserted a relationship Tally has never been told:
   * the adult on a child's record is as often a grandmother, an aunt or a family
   * friend, and the upstream read that finds them takes any family relation
   * flagged as an emergency contact.
   */
  const contactLabel = details?.contactName?.trim() || t('theContactOnFile');

  /*
   * Whether anyone can actually be reached — answered from what is on screen.
   *
   * This screen is the one place that has the contact details in hand, so it
   * does not have to trust the roster's flag. That matters because the flag is
   * usually `null`: a roster read does not hydrate households, and reading
   * `null` as "incomplete" put a warning badge directly above an adult's phone
   * number. Until the lookup lands, nobody is accused of anything.
   */
  const unreachable = details ? !phone && !email : student.profileComplete === false;

  /*
   * The linked upstream record is known dead: the server flagged the
   * membership (which also froze check-ins at the rules), or this screen's own
   * read settled on "no such person". Either signal alone is enough — the
   * flag survives while this page is offline, and the read catches a deletion
   * the roster has not swept yet.
   */
  const recordGone = Boolean(
    backend !== null &&
      (student.upstreamRecordMissing === true || (detailsLoaded && !details && !detailsError)),
  );

  const recreate = async () => {
    if (recreateBusy) return;
    setRecreateBusy(true);
    try {
      const needsTypedName = recreateForm.open;
      const result = await recreatePlanningCenterPerson({
        studentId: student.id,
        ...(needsTypedName
          ? {
              firstName: recreateForm.firstName.trim(),
              lastName: recreateForm.lastName.trim(),
              // Omitted when nobody holds one — the callable refuses to
              // create a person without a grade, and saying so beats sending a
              // number Tally invented.
              ...(student.grade === null ? {} : { grade: student.grade }),
            }
          : {}),
      });
      const { status, message, studentId: continueAs } = result.data;
      if (status === 'needs-details') {
        setRecreateForm((form) => ({ ...form, open: true }));
        show(message, { tone: 'info' });
        return;
      }
      show(message, { tone: status === 'recreated' || status === 'relinked' || status === 'still-there' ? 'success' : 'info' });
      await refreshRoster(true);
      refreshDetails();
      // The same visit under a new id: the way back stays where it was.
      if (continueAs && continueAs !== student.id) {
        navigate(`/students/${continueAs}`, { state: location.state });
      }
    } catch (cause) {
      show(serverText(cause, t('recreateFailed', { backend: backendName })), {
        tone: 'error',
      });
    } finally {
      setRecreateBusy(false);
    }
  };

  /**
   * On or off the roster.
   *
   * Two paths, because membership and identity live in different places. A
   * student Planning Center knows is added and removed through a callable: the
   * document id is a claim about which upstream person this row is, so a
   * browser may not write it. A visitor Tally created is entirely Tally's, and
   * an ordinary write is right.
   *
   * Neither path deletes anything. Every attendance record points at a student
   * id, so erasing the row would drop past head counts and leave history
   * pointing at nobody.
   */
  const toggleStatus = async () => {
    if (!user || statusBusy) return;
    const next = student.status === 'active' ? 'inactive' : 'active';
    const upstreamPersonId = student.upstreamPersonId ?? student.pcoPersonId;
    setStatusBusy(true);
    try {
      if (backend !== null && upstreamPersonId) {
        if (next === 'inactive') await removeRosterMember({ studentId: student.id });
        else await addRosterMember({ pcoPersonId: upstreamPersonId, backendId: backend });
        await refreshRoster(true);
      } else {
        await setStudentStatus(student.id, next, user.uid);
      }
      show(next === 'active' ? t('backOnRoster', { name }) : t('takenOffRoster', { name }), {
        tone: 'success',
      });

      /*
       * Somebody taken off the roster has no screen left to be on.
       *
       * Their name lives upstream and is only read for people the roster
       * asked about, so once they are off it there is nothing to render
       * here — the alternative is a detail page with a blank name on it. The
       * list is where they were, so that is where this goes.
       */
      if (next === 'inactive' && backend !== null) navigate('/students');
    } catch {
      show(t('statusChangeFailed', { name }), { tone: 'error' });
    } finally {
      setStatusBusy(false);
    }
  };

  const pushToPlanningCenter = async () => {
    setPush({ state: 'busy', message: '' });
    try {
      const result = await pushStudentToPlanningCenter({ studentId: student.id });
      setPush({ state: 'done', message: result.data.message });
      show(result.data.message, { tone: result.data.status === 'skipped' ? 'info' : 'success' });
    } catch (cause) {
      const message =
        serverText(cause, t('pushRefused', { backend: backendName }));
      setPush({ state: 'error', message });
      show(message, { tone: 'error' });
    }
  };

  const streakTone = streak >= settings.miaConsecutiveMisses ? 'danger' : streak > 0 ? 'warn' : 'success';

  return (
    /*
      The frame the other core-team screens have stood in since it existed.
      This page never adopted it: a 672px column centred in a 1440px window,
      with not one breakpoint class in the file. So the two cards below were
      always stacked, and the year of attendance that justifies the phone call
      — the evidence this page exists to show — started around y=700 with every
      night chip below that. Same measure on a phone, the room beside the rail
      on a laptop.
    */
    <PageFrame width="2xl">
      <Link
        to={back.to}
        state={back.state}
        className="inline-flex min-h-11 w-fit items-center gap-1 text-sm text-ink-400 hover:text-ink-100"
      >
        <ChevronLeftIcon />{' '}
        {back.label === 'students' ? t('allStudents') : tNav(back.label)}
      </Link>

      <header className="flex items-start gap-3">
        <span
          aria-hidden="true"
          className="flex size-14 shrink-0 items-center justify-center rounded-full bg-ink-800 text-lg font-bold text-ink-300"
        >
          {initials(student.firstName, student.lastName)}
        </span>
        <div className="min-w-0 flex-1">
          <h1 className="text-xl font-bold text-ink-50">{name}</h1>
          {/*
            The one screen with room to say *why* there is no grade.

            A row in a list can only afford "No grade", which reads as an
            omission somebody ought to fix in Tally. Here the sentence can name
            where the answer would have to come from, because for a person whose
            grade is not on file this is always an upstream record — a grade
            typed into Tally is a grade Tally has.
          */}
          <p className="mt-0.5 text-sm text-ink-500">
            {grade ?? t('noGradeIn', { backend: backendName })}
          </p>
          <div className="mt-1.5 flex flex-wrap gap-1.5">
            {student.isVisitor ? <Badge tone="brand">{t('visitorBadge')}</Badge> : null}
            {recordGone ? (
              <Badge tone="danger">{t('recordMissingBadge', { backend: backendName })}</Badge>
            ) : null}
            {unreachable && !recordGone ? <Badge tone="warn">{t('noContactOnFile')}</Badge> : null}
            {student.status === 'inactive' ? <Badge tone="neutral">{t('inactiveBadge')}</Badge> : null}
            {student.hasAllergies ? <Badge tone="warn">{t('allergiesLabel')}</Badge> : null}
          </div>
        </div>
      </header>

      {/*
        The one edit in flight on this student, if there is one.
        Above the actions rather than below them, because it changes what the
        actions mean: a strip that needs a human takes the record's loud button
        and `Edit profile` steps down, so there is exactly one loudest thing on
        the page in every state.
      */}
      {edit ? (
        <StudentSyncStrip
          student={student}
          edit={edit}
          now={now}
          uid={user?.uid ?? ''}
          onCancel={() => void cancelUpstreamEdit(edit.id)}
          onRetry={() => void retryUpstreamEdit(edit.id, edit.studentId)}
          onDismiss={() => void dismissUpstreamEdit(edit.id)}
          onFix={() => setEditorOpen(true)}
          onRecreate={() => void recreate()}
        />
      ) : null}

      {readOnly ? null : (
        <div className="flex flex-wrap items-center gap-2">
          <Button
            variant={editNeedsAHuman ? 'secondary' : 'primary'}
            onClick={() => setEditorOpen(true)}
          >
            {t('editProfile')}
          </Button>
          <Button
            variant={student.status === 'active' ? 'secondary' : 'success'}
            onClick={() => void toggleStatus()}
            loading={statusBusy}
          >
            {student.status === 'active' ? t('removeFromRoster') : t('addBackToRoster')}
          </Button>
          <span className="text-xs text-ink-500">
            {backend !== null
              ? t('removeHintUpstream', { backend: backendName })
              : t('removeHint')}
          </span>
        </div>
      )}

      {/*
        Profile beside Attendance, where there is a window to put them in.

        Stacked, the streak and the year of night chips that evidence it were
        always below the fold: a leader deciding whether to phone a family read
        the contact card, then scrolled past it to find out whether there was
        anything to phone about. Side by side the decision is one screen.

        Profile keeps the measure it was laid out at and Attendance takes the
        rest, because the history grid is the half that grows with the window.
        `items-start` so the shorter card stops where it ends.
      */}
      <div className="flex flex-col gap-4 lg:grid lg:grid-cols-[minmax(0,34rem)_minmax(0,1fr)] lg:items-start lg:gap-6">
        <Card>
          <CardHeader title={tCommon('profile')} />
          <div className="flex flex-col gap-4 px-4 py-3">
            {readOnly ? null : (
              <div>
                <h3 className="text-xs font-medium text-ink-400">
                  {t('contactHeading')}
                </h3>
                {recordGone ? (
                  <p className="mt-1 text-sm text-warn-400">
                    {t('recordGoneContact', { backend: backendName, name })}
                  </p>
                ) : detailsError ? (
                  // A backend outage must not read as "this family has no phone
                  // number" — those look identical and mean opposite things.
                  <p className="mt-1 text-sm text-danger-400">{detailsError}</p>
                ) : detailsPending ? (
                  /*
                   * Shaped like the answer, not like a sentence about the answer.
                   *
                   * This block is the first thing on the page that lands late — the
                   * contact lives upstream and the read takes as long as Planning
                   * Center takes. As a line of text it grew ~56px into the buttons
                   * once the read landed, moving the birthday, the dates and the
                   * whole attendance card under a leader who was already reading
                   * them. Two pill-sized bars and a text bar hold the room the
                   * common answer takes; the rarer, shorter answers leave a little
                   * air rather than pulling the page up.
                   */
                  <div className="mt-2" role="status" aria-label={t('lookingUpIn', { backend: backendName })}>
                    <div aria-hidden="true" className="flex items-center gap-2">
                      <div className="h-11 w-24 animate-pulse rounded-xl bg-ink-800/60" />
                      <div className="h-11 w-24 animate-pulse rounded-xl bg-ink-800/60" />
                    </div>
                    {/* Two lines of it on a phone, where an adult's name, number
                        and address are two lines — the same room the settled line
                        below holds open, so the swap paints rather than moves. */}
                    <div
                      aria-hidden="true"
                      className="mt-2 h-5 w-64 max-w-full animate-pulse rounded-md bg-ink-800/60"
                    />
                    <div
                      aria-hidden="true"
                      className="mt-1 h-5 w-40 max-w-full animate-pulse rounded-md bg-ink-800/60 sm:hidden"
                    />
                  </div>
                ) : phone || email ? (
                  <>
                    <div className="mt-2 flex flex-wrap items-center gap-2">
                      {phone ? (
                        <>
                          <ContactLink
                            href={`tel:${dialable(phone)}`}
                            label={t('callAria', { contact: contactLabel, phone: formatPhone(phone) })}
                            icon={<PhoneIcon />}
                          >
                            {tCommon('call')}
                          </ContactLink>
                          <ContactLink
                            href={`sms:${dialable(phone)}`}
                            label={t('textAria', { contact: contactLabel, phone: formatPhone(phone) })}
                            icon={<MessageIcon />}
                          >
                            {tCommon('text')}
                          </ContactLink>
                        </>
                      ) : null}
                      {email ? (
                        <ContactLink
                          href={`mailto:${email}`}
                          label={t('emailAria', { contact: contactLabel, email })}
                          icon={<MailIcon />}
                        >
                          {tCommon('email')}
                        </ContactLink>
                      ) : null}
                    </div>
                    {/* Two lines' room on a phone whether or not this family needs
                        them: a name with a number is one line and a name with a
                        number and an address is two, and which of those a student
                        has is the last thing this page finds out. Reserving the
                        second line is what keeps the birthday, the dates and the
                        whole attendance card below from stepping down when the
                        answer arrives. */}
                    <p className="mt-2 min-h-10 text-sm text-ink-300 sm:min-h-5">
                      {details?.contactName ? t('contactPrefix', { name: details.contactName }) : ''}
                      {phone ? <span className="tabular-nums">{formatPhone(phone)}</span> : null}
                      {phone && email ? ' · ' : ''}
                      {email ? <span className="break-all">{email}</span> : null}
                    </p>
                  </>
                ) : (
                  <AddParentContact student={student} details={details} onAdded={refreshDetails} />
                )}
              </div>
            )}

            {student.hasAllergies ? (
              <div className="rounded-xl bg-warn-500/10 px-3 py-2 ring-1 ring-warn-500/25">
                <p className="text-xs font-semibold text-warn-400">
                  {t('allergiesLabel')}
                </p>
                <p className="mt-0.5 text-sm text-ink-100">
                  {details?.allergies ?? (detailsPending ? t('detailsLoading') : t('recordedIn', { backend: backendName }))}
                </p>
              </div>
            ) : null}

            <BirthdaySection
              student={student}
              // The whole date once Planning Center has been read, the roster's
              // day until then — so the year appears a moment after the page
              // does, rather than never. The roster is the fallback rather than
              // the loser of a disagreement: a read that came back with nothing
              // must not blank a day this page was already showing.
              onFile={details?.birthdate ?? student.birthday}
              /*
               * The same gate every other write to Planning Center is behind, and
               * for the same reason: the browser cannot see `PCO_WRITE_BACK`, so
               * the server's answer on the person details is the only honest one.
               * Offering a box the write path then refuses is worse than a link.
               */
              writable={Boolean(student.pcoPersonId) && details?.profileWritable === true}
              gateLoading={detailsPending}
              recordGone={recordGone}
              now={now}
              // The year on this page comes from the details, and the edit has
              // just changed it upstream.
              onSaved={refreshDetails}
            />

            <dl className="grid grid-cols-2 gap-3 text-sm lg:grid-cols-4">
              <Detail
                label={tCommon('status')}
                value={student.status === 'active' ? tCommon('active') : tCommon('inactive')}
              />
              <Detail
                label={t('firstSeen')}
                value={seen.firstSeenAt ? time.shortDate(seen.firstSeenAt) : t('lastSeenNever')}
              />
              <Detail
                label={t('lastSeen')}
                value={
                  seen.lastSeenAt
                    ? time.shortDate(seen.lastSeenAt)
                    : // Not "Never": the year below holds no sighting, which is a
                      // smaller claim than never having come at all.
                      seen.unseenInWindow
                      ? t('notInLastYear')
                      : t('lastSeenNever')
                }
              />
            </dl>

            {student.notes ? (
              <div>
                <h3 className="text-xs font-medium text-ink-400">
                  {tEditor('notes')}
                </h3>
                <p className="mt-1 whitespace-pre-line text-sm text-ink-200">{student.notes}</p>
              </div>
            ) : null}

            <div className="border-t border-ink-800 pt-3">
              <h3 className="text-xs font-medium text-ink-400">
                {backendName}
              </h3>
              {recordGone ? (
                <div className="mt-1 flex flex-col gap-2 rounded-xl bg-warn-500/10 px-3 py-2 ring-1 ring-warn-500/25">
                  <p className="text-sm text-warn-300">
                    {t('recordGoneFrozen', { backend: backendName, name })}
                  </p>
                  {recreateForm.open ? (
                    <div className="flex flex-col gap-2">
                      <p className="text-xs text-ink-400">
                        {t('recreateNameNote')}
                      </p>
                      <div className="flex flex-wrap gap-2">
                        <input
                          className="min-h-11 flex-1 rounded-lg border border-ink-700 bg-ink-900 px-3 text-sm text-ink-100"
                          placeholder={tCommon('firstName')}
                          value={recreateForm.firstName}
                          onChange={(event) =>
                            setRecreateForm((form) => ({ ...form, firstName: event.target.value }))
                          }
                        />
                        <input
                          className="min-h-11 flex-1 rounded-lg border border-ink-700 bg-ink-900 px-3 text-sm text-ink-100"
                          placeholder={tCommon('lastName')}
                          value={recreateForm.lastName}
                          onChange={(event) =>
                            setRecreateForm((form) => ({ ...form, lastName: event.target.value }))
                          }
                        />
                      </div>
                    </div>
                  ) : null}
                  {readOnly ? null : (
                    <div className="flex flex-wrap items-center gap-2">
                      <Button
                        variant="secondary"
                        onClick={() => void recreate()}
                        loading={recreateBusy}
                        disabled={
                          recreateForm.open &&
                          (!recreateForm.firstName.trim() || !recreateForm.lastName.trim())
                        }
                      >
                        {t('recreateIn', { backend: backendName })}
                      </Button>
                      <span className="text-xs text-ink-500">
                        {t('relinkNote')}
                      </span>
                    </div>
                  )}
                </div>
              ) : backend !== null ? (
                <p className="mt-1 text-sm text-ink-300">
                  {/* Not "synced": nothing was copied. This screen read the
                      backend a moment ago and is showing what it said. */}
                  {t('readFrom', { backend: backendName })}
                  {backend === 'pco' && student.pcoPersonId ? (
                    // Only Planning Center has a product page to link out to.
                    <>
                      {' '}
                      <a
                        href={pcoPersonUrl(student.pcoPersonId)}
                        target="_blank"
                        rel="noreferrer"
                        className="font-semibold text-brand-300 underline"
                      >
                        {t('openTheirProfile')}
                      </a>
                    </>
                  ) : null}
                </p>
              ) : (
                <div className="mt-1 flex flex-col gap-2">
                  <p className="text-sm text-ink-300">
                    {student.upstreamPushPending
                      ? t('createdWaitingPush', { backend: backendName })
                      : t('createdNotLinked', { backend: backendName })}
                  </p>
                  {student.upstreamPushPending && !readOnly ? (
                    <div className="flex flex-wrap items-center gap-2">
                      <Button
                        variant="secondary"
                        onClick={() => void pushToPlanningCenter()}
                        loading={push.state === 'busy'}
                        disabled={push.state === 'done'}
                      >
                        {push.state === 'done' ? t('pushed') : t('pushTo', { backend: backendName })}
                      </Button>
                      <span
                        role="status"
                        aria-live="polite"
                        className={
                          push.state === 'error' ? 'text-xs text-danger-400' : 'text-xs text-ink-400'
                        }
                      >
                        {push.message}
                      </span>
                    </div>
                  ) : null}
                </div>
              )}
            </div>
          </div>
        </Card>

        <Card>
          <CardHeader
            title={tCommon('attendance')}
            description={
              // The gatherings this counts arrive with the calendar.
              loading ? '\u00a0' : t('attendanceDescription', { count: recentEvents.length })
            }
          />

          <div className="grid grid-cols-2 divide-x divide-ink-800 border-b border-ink-800">
            <StatTile
              variant="cell"
              label={t('missedInARow')}
              pending={historyPending}
              value={historyRead ? streak : t('lastSeenDash')}
              hint={
                // Named, always. "Missed 3 in a row" without saying three of what
                // is the pooled number this page used to print, and it read as an
                // accusation about the whole ministry rather than about a Friday.
                historyError && !historyRead
                  ? undefined
                  : worst.scope
                    ? streak >= settings.miaConsecutiveMisses
                      ? t('worstOnMia', { scope: worst.scope, threshold: settings.miaConsecutiveMisses })
                      : t('worstRun', { scope: worst.scope })
                    : streak > 0
                      ? t('streakNotSeenAny')
                      : t('streakNoGatheringYet')
              }
              tone={historyRead ? streakTone : 'neutral'}
            />
            <StatTile
              variant="cell"
              label={t('lastSeen')}
              value={
                seen.lastSeenAt
                  ? time.relative(seen.lastSeenAt)
                  : // The grid's own mark for a night with nothing on record. The
                    // hint carries the claim, which is about the year rather than
                    // about all of history.
                    seen.unseenInWindow
                    ? t('lastSeenDash')
                    : t('lastSeenNever')
              }
              hint={
                seen.lastSeenAt
                  ? time.shortDate(seen.lastSeenAt)
                  : seen.unseenInWindow
                    ? t('lastSeenNotInYear')
                    : t('lastSeenNoCheckIns')
              }
            />
          </div>

          {historyError ? (
            <div className="px-4 pb-3">
              <ErrorBanner message={t('historyError', { error: historyError })} />
            </div>
          ) : null}

          {withheldTitles.length > 0 ? (
            <div className="px-4 pb-3">
              {/* Not an error — being off one gathering is an ordinary thing to
                  be, and a red banner over it would read as a fault to fix. It
                  is a footnote on the numbers, so it looks like one. */}
              <p className="rounded-xl bg-ink-950 px-3 py-2 text-xs text-ink-400 ring-1 ring-ink-800">
                {t('withheld', {
                  count: withheldTitles.length,
                  titles: new Intl.ListFormat(locale, {
                    style: 'long',
                    type: 'conjunction',
                  }).format(withheldTitles),
                })}
              </p>
            </div>
          ) : null}

          {historyPending ? (
            <SkeletonRows count={4} />
          ) : !historyRead ? null : groups.length === 0 ? (
            <EmptyState
              title={t('noGatheringsTitle')}
              description={t('noGatheringsBody')}
            />
          ) : (
            groups.map((group) => (
              <section key={group.key} className="border-t border-ink-800">
                <header className="flex items-baseline justify-between gap-3 bg-ink-950/40 px-4 py-2">
                  <h3 className="min-w-0 truncate text-sm font-semibold text-ink-100">
                    {group.title}
                  </h3>
                  <p className="shrink-0 text-xs text-ink-500">
                    {group.key === ONE_OFF_GROUP
                      ? // Nothing to be missed: a retreat is not an instance of
                        // anything, and a streak over trips would mean nothing.
                        t('oneOffNoStreak')
                      : group.standing === null
                        ? t('noneHappened')
                        : !group.standing.wasRegular
                          ? // Nobody was expecting them here, so nothing was
                            // missed. A bare "8 missed in a row" beside a student
                            // who goes on Fridays, or who dropped in once in the
                            // spring, is an accusation rather than a count — and
                            // the MIA list will not name them here either.
                            group.standing.attended === 0
                            ? t('notOneTheyComeTo')
                            : t('dropsIn', { attended: group.standing.attended, eligible: group.standing.eligible })
                          : group.standing.consecutiveMisses === 0
                            ? t('atMostRecent')
                            : group.standing.consecutiveMisses >= settings.miaConsecutiveMisses
                              ? t('missedInARowMia', { count: group.standing.consecutiveMisses })
                              : t('missedInARowCount', { count: group.standing.consecutiveMisses })}
                  </p>
                </header>

                {/* The transition record's home on this page: what was decided
                    about this gathering expecting them, and the act itself —
                    the entrance that needs no MIA row to exist first. */}
                {group.key !== ONE_OFF_GROUP ? (
                  <ReleaseStanding
                    release={releasesByChain.get(group.key) ?? null}
                    onRelease={readOnly ? undefined : () => openRelease(group)}
                    onUndo={readOnly ? undefined : handleReleaseUndo}
                    undoBusyId={releaseUndoBusyKey}
                  />
                ) : null}

                {/* Oldest to newest, left to right, which is how a run of misses
                    reads as a run rather than as a list to count backwards. */}
                <ul className="flex flex-wrap gap-1.5 px-4 py-3">
                  {[...group.entries].reverse().map((entry) => (
                    <NightChip
                      key={entry.event.id}
                      entry={entry}
                      // A trip is nobody's regular gathering, but "not on it" is
                      // still worth saying out loud, so one-offs always count.
                      theirs={group.key === ONE_OFF_GROUP || Boolean(group.standing?.wasRegular)}
                    />
                  ))}
                </ul>
              </section>
            ))
          )}
        </Card>
      </div>

      {/* The record under the analysis: every night on file, reaching past the
          window the card above is derived from. See `EarlierAttendance`. */}
      <EarlierAttendance
        studentId={student.id}
        {...(student.mergedFromStudentIds?.length
          ? { alsoStudentIds: student.mergedFromStudentIds }
          : {})}
      />

      <StudentEditorModal
        open={editorOpen}
        onClose={closeEditor}
        student={student}
        // An edit that reached Planning Center changed the allergies and contact
        // contact this page is showing, not just the roster row behind it.
        onSaved={refreshDetails}
      />

      <ReleaseDialog
        target={pendingRelease}
        threshold={settings.miaConsecutiveMisses}
        busy={releaseBusy}
        onClose={() => setPendingRelease(null)}
        onConfirm={confirmRelease}
      />
    </PageFrame>
  );
}

/**
 * One gathering's release state on the student page, and the act's entrance.
 *
 * Three shapes, one line each. Nothing decided: the quiet button, which is the
 * n=1 door the nursery drip comes through. A standing release: the record —
 * reason, note, who, when — with Undo, exactly what the ledger strip on the
 * dashboard says about the same document. A release the student's own
 * attendance has stood down: shown *as* stood down, because a page that
 * quietly dropped it would leave the next reader wondering whether anybody
 * ever decided anything — and the act button returns, since releasing again
 * is one fresh document, not an undo-then-redo.
 */
function ReleaseStanding({
  release,
  onRelease,
  onUndo,
  undoBusyId,
}: {
  release: { transition: Transition; inert: boolean } | null;
  /** Both absent for a viewer: the standing is still said, and the acts are not theirs. */
  onRelease?: () => void;
  onUndo?: (transition: Transition) => void;
  undoBusyId: string | null;
}) {
  const time = useTimeFormats();
  const t = useTranslations('StudentDetail');
  const tReason = useTranslations('Transitions');
  if (!release) {
    if (!onRelease) return null;
    return (
      <div className="flex justify-end px-4 pt-2">
        <Button variant="ghost" size="sm" onClick={onRelease}>
          {t('noLongerExpected')}
        </Button>
      </div>
    );
  }

  const { transition, inert } = release;

  return (
    <div className="mx-4 mt-2 flex items-center gap-2 rounded-xl bg-ink-950 px-3 py-1 ring-1 ring-ink-800">
      <p className={cn('min-w-0 flex-1 truncate text-xs', inert ? 'text-ink-500' : 'text-ink-300')}>
        {inert
          ? t.rich('wasMarkedNoLonger', {
              back: (chunks) => <span className="text-present-400">{chunks}</span>,
            })
          : t('noLongerExpectedHere', {
              reason: tReason(TRANSITION_REASON_LABEL[transition.reason]),
            })}
        {transition.note ? t('transitionNote', { note: transition.note }) : ''}
        {t('releaseMeta', {
          by: transition.releasedByName,
          date: time.shortDate(transition.releasedAt),
        })}
      </p>
      {!onRelease || !onUndo ? null : inert ? (
        <Button variant="ghost" size="sm" onClick={onRelease}>
          {t('noLongerExpected')}
        </Button>
      ) : (
        <Button
          variant="ghost"
          size="sm"
          onClick={() => onUndo(transition)}
          loading={undoBusyId === transition.id}
        >
          {t('undo')}
        </Button>
      )}
    </div>
  );
}

/**
 * One night, as a chip: the date, and what happened under it in small type.
 *
 * A dozen full-width rows of "Friday Fellowship / Jul 24 / Missed" repeated the
 * gathering's name once per night and pushed the trip section off the screen.
 * Grouped by gathering the title is already in the heading above, so all a
 * night has left to say is when it was and whether they were there — and colour
 * says the second part faster than any of the words do.
 *
 * Memoised, and it is the clock rather than any control on this page that makes
 * it worth doing. A year of history is around a hundred and fifty of these, and
 * the page holds a `useNow(60_000)`: every minute, every chip re-rendered to
 * produce the same title it produced a minute ago — the `eventSpoken`
 * interpolation, which is ICU work per chip over a night that finished weeks
 * ago and cannot change. The entries are built once per history load and keep
 * their identity across a tick (see `useProfileHistory`, which hands back the
 * previous snapshots array when the answer is unchanged), so the memo turns the
 * whole minute's work into a hundred and fifty prop comparisons — measured at
 * 9.17ms down to 0.96ms for one re-render of a 156-chip profile.
 */
const NightChip = memo(function NightChip({ entry, theirs }: { entry: HistoryEntry; theirs: boolean }) {
  const time = useTimeFormats();
  const t = useTranslations('StudentDetail');
  const { present, outcome, event } = entry;

  // Not held is not missed. A cancelled night is nobody's absence, so it reads
  // as neither green nor grey — it fades out of the run entirely. A gathering
  // the student does not come to fades for the same reason: eight grey
  // "Missed" chips under a heading that says it was never theirs is the pooled
  // accusation all over again, one night at a time.
  const held = outcome === 'held';
  // And an extra date is never a miss: nobody was expected at the party, so
  // staying home from it fades like a night that was not theirs.
  const extraAbsence = held && !present && event.extra === true;
  const counts = held && !extraAbsence && (theirs || present);

  const label = present
    ? t('attendancePresent')
    : extraAbsence
      ? t('attendanceExtra')
      : !counts
      ? !held
        ? outcome === 'cancelled'
          ? t('attendanceCancelled')
          : t('attendanceNoOne')
        : '—'
      : event.mode === 'oneoff'
        ? t('attendanceNotOnIt')
        : t('attendanceMissed');

  const spoken = present
    ? t('spokenPresent')
    : extraAbsence
      ? t('spokenExtra')
      : !held
      ? t('didNotHappen')
      : !theirs
        ? t('notAGatheringTheyComeTo')
        : event.mode === 'oneoff'
          ? t('notOnThisTrip')
          : t('spokenMissed');

  return (
    <li
      title={t('eventSpoken', { title: event.title, date: time.shortDate(event.startAt), status: spoken })}
      className={cn(
        'w-16 rounded-xl px-1.5 py-1 text-center ring-1',
        present
          ? 'bg-present-500/15 ring-present-500/30'
          : counts
            ? 'bg-ink-800/60 ring-ink-700'
            : 'bg-ink-900/40 opacity-60 ring-ink-800',
      )}
    >
      <span className="sr-only">
        {time.shortDate(event.startAt)}: {spoken}
      </span>
      <span
        aria-hidden="true"
        className={cn(
          'block text-xs font-semibold tabular-nums',
          present ? 'text-present-300' : counts ? 'text-ink-200' : 'text-ink-600',
        )}
      >
        {time.shortDate(event.startAt)}
      </span>
      <span
        aria-hidden="true"
        className={cn(
          'block text-[10px] leading-tight',
          present ? 'text-present-400/90' : counts ? 'text-ink-500' : 'text-ink-600',
        )}
      >
        {label}
      </span>
    </li>
  );
});

/**
 * The birthday, on the one screen that is about this student.
 *
 * Until now it was only ever said on the roster, by a badge that speaks in the
 * fortnight either side of the day — and, for a blank one, only on a wide
 * screen. So for forty-nine weeks of the year the profile of a student whose
 * birthday the ministry cares about said nothing about it at all, and a leader
 * standing in front of the student who has just told them the date had to know
 * that "Edit profile" hides a box for it.
 *
 * The edit is `EditBirthday` — the same component, the same save and the same
 * refresh as the roster badge opens — rather than a second form that could
 * drift from it. Opened in place rather than in the editor modal because this
 * is one field with one answer, and the modal is a form about everything else.
 *
 * What can be offered is decided by `writable`, never guessed at here; without
 * it this points at Planning Center, which owns the field either way.
 */
function BirthdaySection({
  student,
  onFile,
  writable,
  gateLoading,
  recordGone,
  now,
  onSaved,
}: {
  student: Student;
  /**
   * What Planning Center holds — `YYYY-MM-DD` once the details read has landed,
   * the roster's `MM-DD` until then, null for no birthdate at all.
   */
  onFile: string | null;
  /** True only under `PCO_WRITE_BACK=full`, and only for a linked student. */
  writable: boolean;
  /** The details read that answers `writable` is still in flight. */
  gateLoading: boolean;
  /** Planning Center has no record to write to — the block below is the repair. */
  recordGone: boolean;
  now: Date;
  /** Re-reads the details, which are where the year on this page comes from. */
  onSaved: () => void;
}) {
  const t = useTranslations('StudentDetail');
  const tCommon = useTranslations('Common');
  const tTime = useTranslations('Time');
  // A viewer is told where the birthday lives, not sent there to change it.
  const readOnly = useReadOnly();
  const locale = useLocale();
  const [editing, setEditing] = useState(false);
  const backend = backendLabelOf(student);

  // The date as it will be printed, with the year where there is one to print.
  const day = formatBirthdayLong(locale, onFile);
  // The window is a fact about the day of the year, so the roster's is enough
  // and it does not wait for a read: cake this week is not a detail lookup.
  const state = birthdayState(student.birthday, now);
  const upstream = student.pcoPersonId ? pcoPersonUrl(student.pcoPersonId) : null;

  // Only the three faces worth interrupting a read for. "Quiet" is a birthday
  // in August being looked at in March, and it has nothing to add to the date.
  const NEAR: Record<Exclude<BirthdayState, 'missing' | 'quiet'>, string> = {
    today: tTime('today'),
    soon: t('birthdayThisWeek'),
    recent: t('birthdayPastWeek'),
  };

  return (
    <div>
      <h3 className="text-xs font-medium text-ink-400">
        {tCommon('birthday')}
      </h3>

      {editing ? (
        <div className="mt-2">
          <EditBirthday
            student={student}
            onFile={onFile}
            onSaved={onSaved}
            onDone={() => setEditing(false)}
          />
        </div>
      ) : (
        <>
          <div className="mt-1 flex flex-wrap items-center gap-2">
            <p className={cn('text-sm tabular-nums', day ? 'text-ink-100' : 'text-ink-400')}>
              {day ?? t('birthdayNotOnFile')}
              {/*
                The year's room, held whether or not there is a year to put in
                it.

                This line is drawn twice: from the roster's `MM-DD` the moment
                the page opens, and again from Planning Center's full date when
                the details read lands — "20 August" becoming "20 August 2013"
                and shoving the cake badge 40px sideways, seconds after
                somebody started reading. Reserving four digits' width holds
                that still, and holding it for a student Planning Center has no
                year for as well is what keeps the reservation from becoming a
                second jump when the answer is "there isn't one". `tabular-nums`
                above is what makes the placeholder and a real year the same
                width.
              */}
              {day && birthdayYear(onFile) === null ? (
                <span aria-hidden="true" className="invisible"> 0000</span>
              ) : null}
            </p>
            {state !== 'missing' && state !== 'quiet' ? (
              <Badge tone={state === 'today' ? 'success' : state === 'soon' ? 'brand' : 'neutral'}>
                <CakeIcon />
                {NEAR[state]}
              </Badge>
            ) : null}
            {writable && !recordGone ? (
              <Button variant="secondary" size="sm" onClick={() => setEditing(true)}>
                {day ? t('change') : t('addBirthday')}
              </Button>
            ) : null}
          </div>

          {recordGone ? null : upstream === null ? (
            <p className="mt-1 text-xs text-ink-500">
              {t('birthdayUpstreamFirst', { name: student.firstName })}
            </p>
          ) : writable ? (
            <p className="mt-1 text-xs text-ink-500">
              {/*
                Only the missing year is worth a sentence, and only where it is
                really missing. A date printed with its year explains itself;
                one printed without needs to say whose gap that is, or it reads
                as something Tally is holding back.
              */}
              {!day
                ? t('birthdaySavedOptionalYear', { backend })
                : birthdayYear(onFile) === null
                  ? t('birthdaySavedNoYear', { backend })
                  : t('birthdaySaved', { backend })}
            </p>
          ) : gateLoading ? (
            <p className="mt-1 text-xs text-ink-500">{t('readingPermissions')}</p>
          ) : (
            <p className="mt-1 text-xs text-ink-500">
              {t('birthdayKeptIn')}
              {readOnly ? null : (
                <>
                  {' '}
                  <a
                    href={upstream}
                    target="_blank"
                    rel="noreferrer"
                    className="font-semibold text-brand-300 underline"
                  >
                    {day ? t('changeItThere') : t('addOneThere')}
                  </a>
                  .
                </>
              )}
            </p>
          )}
        </>
      )}
    </div>
  );
}

function Detail({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <dt className="text-xs font-medium text-ink-400">{label}</dt>
      <dd className="mt-0.5 text-sm text-ink-100">{value}</dd>
    </div>
  );
}

function ContactLink({
  href,
  label,
  icon,
  children,
}: {
  href: string;
  label: string;
  icon: ReactNode;
  children: string;
}) {
  return (
    <a
      href={href}
      aria-label={label}
      className="inline-flex min-h-11 items-center gap-1.5 rounded-xl bg-ink-800 px-3 text-sm font-semibold text-ink-100 ring-1 ring-ink-700 hover:bg-ink-700"
    >
      <span aria-hidden="true" className="inline-flex items-center">
        {icon}
      </span>
      {children}
    </a>
  );
}
