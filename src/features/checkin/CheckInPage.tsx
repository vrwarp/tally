/**
 * The check-in screen — the reason Tally exists.
 *
 * Everything here serves one number: under three seconds per student, thumb
 * only, in a noisy hallway. That budget is why the roster is derived in memory
 * from listeners that are already open, why a tap paints and buzzes before the
 * network is consulted, and why undo is a second tap rather than a dialog.
 *
 * The live check-in state is *never* mirrored in component state. Firestore's
 * local cache echoes a write back through `useAttendance` within a frame, so the
 * onSnapshot stream is the only source of truth for who is present — which is
 * also what keeps two counselors' phones agreeing with each other. The one piece
 * of local state, `flashing`, exists purely to drive an animation.
 *
 * The corrections live here too, because they are what the tap budget is really
 * protecting: a mis-tap that costs a trip to another screen is a mis-tap nobody
 * fixes. On a phone undo is the check mark, one tap, no dialog, and the rest of
 * the row opens a card holding the rarer ones; on a wide screen a green tile
 * opens one with all of them. One of them, "Move check-in", turns this whole
 * screen into the person picker rather than inventing a second search box on
 * top of it. See `swapForId`.
 *
 * And a tap never moves another name, whoever's tap it was. See `useSteadyList`.
 *
 * The event is never chosen here. `/` is a question — see `ChooseEvent` — and
 * this screen only renders once `/event/:eventId` names an answer. That is a
 * deliberate reversal: Tally used to pick from the clock and open straight into
 * a roster, which saved a tap and made the app capable of being confidently,
 * silently wrong about which night forty check-ins belonged to.
 */
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  // Aliased: the document-level handler below is given the DOM event of the
  // same name, and the two are not interchangeable.
  type KeyboardEvent as ReactKeyboardEvent,
} from 'react';
import { createPortal } from 'react-dom';
import { useLocation, useParams } from 'react-router-dom';
import { useAppBar, useHoldsAppError } from '@/components/appBar';
import { pageFrameWidth } from '@/components/pageFrameWidth';
import { PlanningCenterErrorDetails } from '@/components/PlanningCenterErrorDetails';
import { RosterErrorBanner } from '@/components/RosterErrorBanner';
import { Button, EmptyState, ErrorBanner, SkeletonRows } from '@/components/ui';
import { useAuth, useCanSee } from '@/context/authContext';
import { useData } from '@/context/dataContext';
import { useToast } from '@/context/toastContext';
import { DoorNotices, MovingNotice, type DoorNotice } from '@/features/checkin/BarNotice';
import { BreakdownBand, BreakdownSheet } from '@/features/checkin/Breakdown';
import {
  readBandOpen,
  readRecordsGender,
  sumOf,
  usualGrade,
  writeBandOpen,
  writeRecordsGender,
} from '@/features/checkin/breakdownCounts';
import { EventHeader } from '@/features/checkin/EventHeader';
import { RosterTabs, type RosterTab } from '@/features/checkin/RosterTabs';
import { ArchivedNight } from '@/features/checkin/ArchivedNight';
import { LockedGathering } from '@/features/events/LockedGathering';
import { ChooseEvent } from '@/features/checkin/ChooseEvent';
import { QuickAddVisitorModal } from '@/features/checkin/QuickAddVisitorModal';
import { PastChangeDialog, type PastChange } from '@/features/checkin/PastChangeDialog';
import { RosterList } from '@/features/checkin/RosterList';
import { SearchBar } from '@/features/checkin/SearchBar';
import { useGradeSummary } from '@/features/checkin/useGradeSummary';
import { DOUBLE_TAP_MS } from '@/features/checkin/placeCard';
import { useQuietKiosks } from '@/features/checkin/useQuietKiosks';
import { useSame } from '@/features/checkin/useSame';
import { useSteadyList } from '@/features/checkin/useSteadyList';
import {
  buildRoster,
  formerStudent,
  type BuildRosterInput,
  type GradeChoice,
  type RosterFocus,
} from '@/features/roster/predictiveRoster';
import { useActiveEvent, useSeriesHistoryEvents } from '@/hooks/useActiveEvent';
import { useAllergyNotes } from '@/hooks/useAllergyNotes';
import { useAttendance, useRsvps } from '@/hooks/useAttendance';
import { useBackClearsSearch } from '@/hooks/useBackClearsSearch';
import { useGradeSpan } from '@/hooks/useGradeSpan';
import { useHeightVar } from '@/hooks/useHeightVar';
import { useRosterProblem } from '@/hooks/useRosterProblem';
import { isWideScreen, useWideScreen } from '@/hooks/useWideScreen';
import { invalidateSnapshotCache, useEventSnapshots } from '@/hooks/useEventSnapshots';
import { chainKey } from '@/lib/materialize';
import { isPermissionDenied } from '@/lib/permissionDenied';
import { clearSkippedNight } from '@/services/skippedNights';
import { haptic } from '@/lib/utils';
import { cn } from '@/lib/cn';
import {
  checkIn,
  checkOut,
  swapCheckIn,
  undoCheckIn,
  undoCheckOut,
} from '@/services/attendance';
import { isCheckInOpen, isPastGathering } from '@/lib/time';
import { ensureMaterialized } from '@/services/events';
import { studentFullName, type Grade, type RosterEntry, type TallyEvent } from '@/types';
import { useTranslations } from 'use-intl';
import { useTimeFormats } from '@/hooks/useTimeFormats';

/**
 * The one left edge this screen has.
 *
 * Check-in is four stacked bands rather than one column — the event header, the
 * search box that sticks, the tabs and their rule, the roster — and each is
 * its own element because two of them have to reach past the others (sticky
 * offsets, an opaque background). They all carry this so the bands line up with
 * each other and, more to the point, with Insights, Events, Students and
 * Settings: same gutter off the rail, same measure, same page.
 *
 * It widens at `lg` like every other tab. It used to hold the phone measure on
 * the reasoning that a roster row stretched across a monitor puts a name and
 * the control that checks it in a foot apart — which was true while the list
 * was one 704px line per student, and pinned 8 or 9 names on a 1440×900 screen
 * out of a roster of 49, with about half the window left as gutter. The width
 * is spent on tiles, three or four across, rather than on a longer line: see
 * `StudentTile`, and the two-per-row chooser in `ChooseEvent`, which
 * widens in the same change so the left edge does not move between the two
 * screens of one tab.
 */
const BAND = pageFrameWidth({ width: '3xl' });

/**
 * How many refused check-ins on one gathering before the page says so.
 *
 * Three, because three refusals cannot be three frozen students. One is a
 * toast, as it always was; the third adds a notice that stays (see `BarNotice`),
 * and says what the page has seen and nothing more — no reason is inferred from
 * a refusal code, and no callable is asked. The live access
 * stream flips the page for the ordinary case; this is the cheap, honest
 * remainder for the one it has not caught up with.
 */
const REFUSALS_BEFORE_BANNER = 3;

/**
 * Whether a check-in out of a search should empty the box and take the caret
 * back, asked at the moment of the check-in because nothing renders differently
 * on the answer.
 *
 * At a laptop it is the difference between thirty back-filled students and
 * thirty select-alls. Under a finger it would pull the list out from under the
 * thumb that has just landed, on a phone and on a tablet alike, and raise a
 * keyboard over what was left. A search result tapped there leaves the query
 * alone.
 */
function atAKeyboard(): boolean {
  return isWideScreen() && window.matchMedia('(pointer: fine)').matches;
}

/** The list while it waits: the rows it is about to be, without their words. */
function RosterSkeleton({ wide }: { wide: boolean }) {
  if (wide) {
    return (
      <div aria-hidden="true" className="grid grid-cols-3 gap-3 pt-4 xl:grid-cols-4">
        {Array.from({ length: 12 }, (_, index) => (
          <div key={index} className="flex h-19 items-center gap-3 rounded-2xl bg-ink-900 px-3.5">
            <span className="size-10 shrink-0 animate-pulse rounded-full bg-ink-800/60" />
            <span className="h-4 w-28 animate-pulse rounded bg-ink-800/60" />
          </div>
        ))}
      </div>
    );
  }
  return (
    <div aria-hidden="true" className="-mx-4 flex flex-col">
      {Array.from({ length: 6 }, (_, index) => (
        <div key={index} className="px-4">
          <div className="flex h-[4.75rem] items-center gap-4 border-b border-ink-800">
            <span className="size-10 shrink-0 animate-pulse rounded-full bg-ink-800/60" />
            <span className="h-4 w-36 animate-pulse rounded bg-ink-800/60" />
          </div>
        </div>
      ))}
    </div>
  );
}

/** Long enough to register as confirmation, short enough not to lag the queue. */
const FLASH_MS = 700;

/** A stable empty list, for the renders before an event has been chosen. */
const NO_ENTRIES: readonly RosterEntry[] = [];

/**
 * How long the screen waits for the prediction before giving up on it.
 *
 * One round trip is worth waiting behind the skeleton that is already up. A
 * stalled one is not: a counselor cannot check anybody in against a skeleton,
 * and the whole roster is never the *wrong* answer, only a longer one.
 */
const PREDICTION_GRACE_MS = 1500;

/**
 * What the one list is called, given the filter currently applied to it — and
 * what it says when that filter matches nobody.
 *
 * Keys rather than words: these are module-level tables read at render, and a
 * table cannot call a hook.
 */
const FOCUS_TITLE = {
  all: "focusAll",
  everyone: "focusEveryone",
  recent: "focusRecent",
  toCome: "focusToCome",
  participated: "focusParticipated",
  checkedIn: "focusCheckedIn",
  inRoom: "focusInRoom",
  checkedOut: "focusCheckedOut",
} as const satisfies Record<RosterFocus, string>;

const FOCUS_EMPTY = {
  all: "emptyAll",
  everyone: "emptyAll",
  recent: "emptyRecent",
  toCome: "emptyToCome",
  participated: "emptyParticipated",
  checkedIn: "emptyCheckedIn",
  inRoom: "emptyInRoom",
  checkedOut: "emptyCheckedOut",
} as const satisfies Record<RosterFocus, string>;


/** The lists whose hint says what a tap does. */
const TAP_HINTS: ReadonlySet<RosterFocus> = new Set(['checkedIn', 'inRoom', 'checkedOut']);

const ROSTER_FOCUSES: readonly RosterFocus[] = [
  "all",
  "everyone",
  "recent",
  "toCome",
  "participated",
  "checkedIn",
  "inRoom",
  "checkedOut",
];

/** The filter a profile's back link handed back, if it is one this screen has. */
function restoredRosterFocus(state: unknown): RosterFocus | null {
  const focus = (state as { focus?: unknown } | null)?.focus;
  return ROSTER_FOCUSES.find((known) => known === focus) ?? null;
}

export function CheckInPage() {
  const time = useTimeFormats();
  const t = useTranslations('CheckIn');
  const tCommon = useTranslations('Common');
  const tErrors = useTranslations('Errors');
  const tRoster = useTranslations('Roster');
  const gradeSpan = useGradeSpan();
  const { eventId } = useParams();
  const {
    event: chosen,
    eventLoading,
    fromArchive,
    now,
    selectableEvents,
  } = useActiveEvent(eventId ?? null);
  // Any write to any gathering re-reads the whole calendar into new objects, and
  // every row's handlers are built on this one: a leader editing next month's
  // retreat repainted the entire list at tonight's door. See `useSame`.
  const event = useSame(chosen);

  const {
    students,
    settings,
    loading: dataLoading,
    error: dataError,
    rosterError,
    rosterLoading,
    refreshRoster,
    canOn,
    canWork,
  } = useData();
  const rosterProblem = useRosterProblem();
  const { user } = useAuth();
  const canSee = useCanSee();
  /*
   * A viewer reads this register and works none of it: no tap checks anybody
   * in, no quick-add, and nothing is brought into existence on their behalf.
   * The rules refuse every write they could make; this is what stops the
   * screen offering one.
   */
  const readOnly = event !== null && event !== undefined && !canOn(event, 'counselor');
  const { show } = useToast();

  /*
   * Decided before a single listener is opened, and passed as `null` rather
   * than branched on below — hooks cannot be skipped, so the only way to not
   * mount the register is to give it nothing to mount.
   *
   * Every piece of this screen would otherwise be refused and keep asking. The
   * attendance listener retries, `ensureMaterialized` runs on a timer until it
   * succeeds, the prediction hangs behind a skeleton and then silently drops to
   * "all", and the optimistic green flash on a tap lands a moment before the
   * write comes back refused. A person who has simply not been added to a
   * gathering would watch the app appear to work and then take it back.
   */
  const locked = event ? !canWork(event) : false;

  const { attendance, loading: attendanceLoading, error: attendanceError } = useAttendance(
    locked ? null : (event?.id ?? null),
  );
  const { rsvps } = useRsvps(
    locked ? null : (event?.id ?? null),
    event?.requiresRsvp ?? false,
  );
  const historyEvents = useSeriesHistoryEvents(locked ? null : event);
  const { snapshots } = useEventSnapshots(historyEvents);

  const [query, setQuery] = useState("");
  // Back clears a search before it leaves the screen. See the hook.
  useBackClearsSearch(query, setQuery);
  const [grades, setGrades] = useState<readonly GradeChoice[]>(() => []);
  const wide = useWideScreen();
  // The screen opens on the regulars, because on a recurring gathering they are
  // most of the taps. `buildRoster` quietly downgrades this to the whole roster
  // whenever the prediction has nothing to say, so a one-off trip or a brand-new
  // series never opens on an empty list.
  //
  // Unless this is a return from a profile opened here: the back link hands the
  // filter back (see `profileBack`), and a counselor who opened somebody from
  // "Checked out" comes back to "Checked out", not to a different list.
  const location = useLocation();
  const [restoredFocus] = useState(() => restoredRosterFocus(location.state));
  const [focus, setFocus] = useState<RosterFocus>(restoredFocus ?? "recent");
  const { long: gradeSummary } = useGradeSummary(grades);
  /** Counts the times a counselor has asked for a list. See `useSteadyList`. */
  const [asked, setAsked] = useState(0);
  const profileRestore = useMemo(() => ({ focus }), [focus]);

  /*
   * A check-out roster opens on the room while the gathering is running.
   *
   * `isCheckInOpen` as a *default*, never as a lock — the rest of this screen
   * is built on the principle that a counselor may record attendance whenever
   * they get to it. After the window it opens on the whole roster, because the
   * question has changed from "who is here" to "who came".
   */
  const openedOnRoom = useRef(restoredFocus !== null);
  useEffect(() => {
    if (!event?.requiresCheckOut || openedOnRoom.current) return;
    openedOnRoom.current = true;
    setFocus(isCheckInOpen(event, now) ? "inRoom" : "all");
  }, [event, now]);

  /*
   * "Everyone" is a look past this gathering's grades, not a way of working, so
   * it does not follow a counselor to the next gathering they open.
   */
  const widenedOn = useRef<string | null>(null);
  useEffect(() => {
    if (!event) return;
    const moved = widenedOn.current !== null && widenedOn.current !== event.id;
    widenedOn.current = event.id;
    if (moved) setFocus((current) => (current === "everyone" ? "recent" : current));
  }, [event]);
  const [quickAddOpen, setQuickAddOpen] = useState(false);
  const [announcement, setAnnouncement] = useState("");

  /**
   * The one name with its card open, if any.
   */
  const [expandedId, setExpandedId] = useState<string | null>(null);

  /**
   * The check-in being handed to somebody else, by student id.
   *
   * "Wrong person" is not a modal with a second search box in it. It puts *this
   * screen* into the picking mood: the same search field, the same fuzzy
   * matching, the same grade filter, the same rows — which is the entire point,
   * because the counselor is looking for the student they have just failed to
   * find once already, and a different search box would behave differently at
   * exactly the wrong moment. Only what a tap means changes, and every row says
   * so while it is true.
   */
  const [swapForId, setSwapForId] = useState<string | null>(null);
  const searchInput = useRef<HTMLInputElement | null>(null);
  const rosterList = useRef<HTMLUListElement | null>(null);

  /**
   * The values a tap needs to know but no tap handler may be rebuilt for.
   *
   * Refreshed every render and read at tap time, so the tap handlers do not
   * have to be reborn on every keystroke and every attendance echo. The row
   * memo in `StudentRow` compares callback identity before it compares the
   * entry, so a handler that changes with `query` or `attendance.length`
   * repaints the whole list to turn one row green — which is five hundred rows
   * of work for a counselor who has just typed one letter.
   *
   * Written in place rather than reallocated, and written here rather than in
   * an effect: the object is the handlers' window onto the current render, and
   * a render that returned early below (archive, locked, no roster) without
   * updating it would leave that window showing the render before it.
   */
  const latest = useRef({ query: '', attendanceCount: 0, now });
  latest.current.query = query;
  latest.current.attendanceCount = attendance.length;
  latest.current.now = now;

  /**
   * An attendance write on a past gathering, held until somebody confirms it.
   *
   * Every write on a past gathering asks first, without exception — see
   * `PastChangeDialog`. The clock is read through `latest` at tap time, so its
   * tick does not rebuild every row's handlers.
   */
  const [pastChange, setPastChange] = useState<
    (PastChange & { run: () => void }) | null
  >(null);
  const unlessPast = useCallback(
    (change: PastChange, run: () => Promise<void>): Promise<void> => {
      if (!event || !isPastGathering(event, latest.current.now)) return run();
      setPastChange({ ...change, run: () => void run() });
      return Promise.resolve();
    },
    [event],
  );

  /**
   * The "Who's on" sheet, and which gathering it is open for.
   *
   * Lifted out of `EventHeader` because the page opens the same sheet from two
   * places — the menu behind the gathering's name, and the notice about refused check-ins — and a
   * gathering chosen from the select's "Not yours" group is not this one.
   */
  const [accessSheet, setAccessSheet] = useState<TallyEvent | null>(null);

  /**
   * Refused check-ins, counted per gathering — see `REFUSALS_BEFORE_BANNER`.
   *
   * A ref keyed by chain, so it starts again when the event changes and never
   * re-renders anything on its own; `refusedOn` is the chain the line is up
   * for, compared against the current one at render rather than cleared.
   */
  const refusals = useRef({ chain: '', count: 0 });
  const [refusedOn, setRefusedOn] = useState<string | null>(null);
  /**
   * A write that landed is the gathering letting them in, whatever it said a
   * minute ago: somebody added them, or the refusals were about something else.
   */
  const noteLanded = useCallback(() => {
    refusals.current = { chain: '', count: 0 };
    setRefusedOn(null);
  }, []);

  /**
   * The last event this page had a roster mounted for.
   *
   * What lets the locked page say "you've just been taken off" rather than a
   * sentence that reads as though the reader was never on it: the live access
   * stream swaps the roster for that page the moment somebody is removed, and
   * only this component knows what was on screen a second before.
   */
  const hadRoster = useRef<string | null>(null);

  /*
   * The gathering in front of the counselor becomes a document, if it was not
   * one already.
   *
   * The calendar is projected from the recurrence rules, so tonight's Friday
   * exists as a computed occurrence until somebody does something about it —
   * and taking attendance is that something. Done when check-in opens rather
   * than on the first tap, so the round trip happens while a counselor is still
   * finding the first student instead of underneath them.
   *
   * Gated on the window being open, not merely on an event being selected.
   * Browsing next month's Friday from the picker is not doing anything to it,
   * and it must not leave a document behind for a night nobody turned up to.
   * The tap itself is covered separately, in `handlePress`.
   *
   * Failure is deliberately silent here. It is retried on the tap, and saying
   * "could not create the event" to somebody with a queue at the door would be
   * noise about a thing they did not ask for.
   */
  const materializing = useRef<string | null>(null);
  useEffect(() => {
    // `locked` first: this one runs on a timer, so a refused gathering would
    // retry a write it can never land for as long as the tab is open.
    if (locked || readOnly) return;
    if (!event || event.materialized || !isCheckInOpen(event, now)) return;
    if (materializing.current === event.id) return;

    materializing.current = event.id;
    void ensureMaterialized(event).catch(() => {
      materializing.current = null;
    });
  }, [event, now, locked, readOnly]);

  // Published for the roster heading below it, which sticks to the underside of
  // the search box rather than to the top of the window.
  const searchBar = useHeightVar<HTMLDivElement>('--checkin-search-h');

  /*
   * Everybody this screen has seen checked in, for as long as it is open.
   *
   * Checking somebody in brings them onto the Recent list even when the
   * prediction never expected them. Undoing it dropped them off again, and an
   * undo is usually a mis-tap being corrected — so the row a counselor reaches
   * for next was the one that had just disappeared out from under the thumb.
   * Pinned ids keep it there until the page is reloaded.
   *
   * Derived from the attendance stream rather than from the tap handler, which
   * costs nothing and covers the two cases a tap does not: a visitor arriving
   * already checked in from the quick-add modal, and a student the *other*
   * counselor's phone checked in a moment ago.
   *
   * An accumulator in a ref, read through a memo, rather than state: it is a
   * running total of what the attendance stream has said, and holding it in
   * state made every snapshot that added a record cost a second render pass
   * and a second full roster rebuild for five hundred students — the stream
   * lands, the effect sets the state, the roster is built twice for one tap.
   * A memo folds it into the same render the records arrived in. A plain ref
   * would do the accumulating but give the roster memo nothing to depend on;
   * the memo is what makes "one more pinned id" a reason to rebuild.
   *
   * Filtered on the record's own `eventId`, which is what makes it safe to
   * derive during render. `event.id` and `attendance` do not change in the
   * same commit — for one render the new night is in hand while the stream
   * still holds the old one's records — and without the filter that render
   * would pin the previous gathering's students onto this one.
   *
   * Copied only when something is actually added, so the set keeps its
   * identity across a snapshot that says nothing new. That is thrift in this
   * derivation alone and nothing more: `useAttendance` hands the roster memo a
   * fresh array on every snapshot regardless, so the rebuild below happens
   * either way.
   */
  const pinnedRef = useRef<{ eventId: string | null; ids: ReadonlySet<string> }>({
    eventId: null,
    ids: new Set(),
  });
  const pinned = useMemo(() => {
    const id = event?.id ?? null;
    const held = pinnedRef.current;
    let ids = held.eventId === id ? held.ids : new Set<string>();
    for (const record of attendance) {
      if (id === null || record.eventId !== id) continue;
      if (ids.has(record.studentId)) continue;
      if (ids === held.ids) ids = new Set(ids);
      (ids as Set<string>).add(record.studentId);
    }
    pinnedRef.current = { eventId: id, ids };
    return ids;
  }, [attendance, event?.id]);

  // A different gathering is a different queue: keep nothing from the last one.
  // Guarded on the id it was built for rather than run on mount, so opening the
  // screen does not spend a second render clearing state that is already empty.
  // The pinned ids are not reset here — they are keyed by gathering above, and
  // an effect clearing them would land a frame after the new night's first
  // roster had already been built with the old night's set.
  const pinnedFor = useRef(event?.id ?? null);
  useEffect(() => {
    const id = event?.id ?? null;
    if (pinnedFor.current === id) return;
    pinnedFor.current = id;
    // Both are statements about one row of one gathering, and neither survives
    // being pointed at a different night.
    setExpandedId(null);
    setSwapForId(null);
    // And a question parked for the other night is not this night's to ask.
    setPastChange(null);
  }, [event?.id]);

  /**
   * The check-in being moved, read live rather than captured on the tap.
   *
   * Two phones are on this queue. If the other counselor undoes the check-in
   * while this one is still looking for the right name, the thing being
   * corrected no longer exists — and moving a record that has been deleted
   * would quietly *create* one, at a timestamp copied from a screen. So the
   * source is looked up on every render and the mode closes itself when it goes.
   */
  const swapSource = useMemo(() => {
    if (!swapForId) return null;
    const record = attendance.find((item) => item.studentId === swapForId);
    if (!record) return null;
    const student = students.find((item) => item.id === swapForId);
    // A record whose student is gone from the roster is the one this mode is
    // most useful for: filed under an id nobody answers to any more, and
    // waiting to be handed to the child who was actually there. Its row is
    // the placeholder `buildRoster` drew, so the picker marks the same row.
    return student
      ? { record, student, former: false }
      : { record, student: formerStudent(record), former: true };
  }, [swapForId, attendance, students]);

  const swapSourceRef = useRef(swapSource);
  swapSourceRef.current = swapSource;

  useEffect(() => {
    if (!swapForId || swapSource) return;
    setSwapForId(null);
    // The dialog asking whether to move it goes with it: confirmed after the
    // other phone's undo, it would copy a deleted record's time onto a new
    // one — precisely the write this mode reads its source live to prevent.
    setPastChange(null);
    show(t("swapGone"), { tone: "info" });
  }, [swapForId, swapSource, show, t]);

  // The card is a check-in's own, so an undo — this counselor's or the
  // other phone's — takes it away with the check mark.
  useEffect(() => {
    if (!expandedId) return;
    if (!attendance.some((record) => record.studentId === expandedId)) setExpandedId(null);
  }, [attendance, expandedId]);

  const [flashing, setFlashing] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  const [pending, setPending] = useState<ReadonlySet<string>>(() => new Set());
  const flashTimers = useRef(new Map<string, ReturnType<typeof setTimeout>>());
  // Guarding on a ref rather than on `pending` keeps the tap handler out of the
  // render cycle: a second tap is rejected even before React re-renders.
  const inFlight = useRef(new Set<string>());

  useEffect(() => {
    const timers = flashTimers.current;
    return () => {
      timers.forEach((timer) => clearTimeout(timer));
      timers.clear();
    };
  }, []);

  /* ---- The roster -------------------------------------------------------- */

  /*
   * The prediction, before it has landed. See "Waiting for the prediction".
   */
  const predictionPending = historyEvents.length > snapshots.length;

  const build = useMemo(() => {
    if (!event) return null;
    return (memory: Pick<BuildRosterInput, 'kept' | 'held'>) =>
      buildRoster({
        event,
        students,
        attendance,
        rsvps,
        history: snapshots,
        settings,
        filters: { query, grades, focus },
        pinned,
        ...memory,
      });
  }, [event, students, attendance, rsvps, snapshots, settings, query, grades, focus, pinned]);

  /*
   * What has to be in before a list can be held still: the church, this night's
   * register (and not, for the one render between two gatherings, the last
   * one's), and the prediction where it decides who is listed.
   */
  const arriving =
    dataLoading ||
    attendanceLoading ||
    attendance.some((record) => record.eventId !== event?.id) ||
    (predictionPending && (focus === 'recent' || focus === 'toCome' || focus === 'inRoom'));
  const list = useSteadyList(
    build,
    arriving || !event ? null : [event.id, focus, query.trim(), grades.join(','), asked].join('|'),
  );
  const roster = list?.roster ?? null;

  useEffect(() => {
    if (event && !locked && roster) hadRoster.current = event.id;
  }, [event, locked, roster]);

  /*
   * What the flagged rows are actually allergic to.
   *
   * Asked for the rows on screen rather than for the whole ministry, and only
   * for the ones the roster read already flagged — the point of the read is that
   * a counselor can act on the badge without leaving the queue, not that the
   * device ends up holding four hundred children's medical notes. A row whose
   * note has not landed, or could not be read, keeps the badge it always had.
   */
  // Every list's rows — the regulars still expected wear their badges too.
  const onScreen = useMemo(() => {
    if (!roster) return NO_ENTRIES;
    return roster.expected.length > 0 ? [...roster.entries, ...roster.expected] : roster.entries;
  }, [roster]);

  /*
   * Whether the header keeps a line for "4 boys · 5 girls" before there is
   * anybody to count. Without it the first check-in of the night adds the line
   * and pushes every name down by it. Remembered per device, because the answer
   * comes with the church's records, a moment after the header is drawn.
   */
  const recordsGender = useMemo(
    () =>
      dataLoading ? readRecordsGender() : students.some((student) => student.gender != null),
    [students, dataLoading],
  );
  useEffect(() => {
    if (!dataLoading && students.length > 0) writeRecordsGender(recordsGender);
  }, [dataLoading, students, recordsGender]);

  /*
   * Who is here, by grade and gender.
   *
   * The count and the line under it open it: a sheet on a phone, and on a
   * laptop a full-width table that stays open or shut per device. The table
   * is never open by default, because a lobby laptop at the door is also a
   * check-in screen and the table costs it a third of its rows. The summary,
   * like the header's own count, is of the whole gathering whatever grade the
   * list is narrowed to. See `Breakdown`.
   */
  const [breakdownSheet, setBreakdownSheet] = useState(false);
  const [bandOpen, setBandOpen] = useState(readBandOpen);
  /*
   * The same object while the counts are the same. The roster is rebuilt on
   * every keystroke and a search changes none of these numbers, so a fresh one
   * each time repainted the memoised header, the access sheet under it and the
   * open table for every letter typed.
   */
  const breakdown = useSame(roster?.breakdown);
  const genderSum = useMemo(
    () => (breakdown && event ? sumOf(breakdown, event.requiresCheckOut) : undefined),
    [breakdown, event],
  );
  const showBreakdown = useCallback(() => {
    // `lg`, where the table has the width to sit above the roster.
    if (isWideScreen()) {
      setBandOpen(!bandOpen);
      writeBandOpen(!bandOpen);
    } else {
      setBreakdownSheet(true);
    }
  }, [bandOpen]);
  const hideBand = useCallback(() => {
    setBandOpen(false);
    writeBandOpen(false);
  }, []);
  const pickGrade = useCallback((grade: Grade) => setGrades([grade]), []);
  const allergyNotes = useAllergyNotes(onScreen);

  /* ---- Waiting for the prediction ---------------------------------------- */

  /**
   * The prediction arrives a beat after the roster does — it is a one-shot read
   * of the past instances' attendance, not a listener, and on a second visit
   * the students come straight back out of Firestore's local cache while that
   * read goes to the network. Painting the whole ministry and then deleting two
   * thirds of it when the read lands is the same jump this screen exists to
   * avoid, so the list waits behind a skeleton until the prediction is in.
   *
   * Derived from the data rather than from `useEventSnapshots`'s own `loading`,
   * which is only raised inside an effect — one frame after the wide roster
   * would already have been painted.
   */
  const waitingForPrediction = (focus === "recent" || focus === "toCome") && predictionPending;

  useEffect(() => {
    if (!waitingForPrediction) return;
    // Giving up switches the filter off rather than leaving it armed to narrow
    // the list later, under a thumb that has already started tapping.
    const timer = setTimeout(() => setFocus("all"), PREDICTION_GRACE_MS);
    return () => clearTimeout(timer);
  }, [waitingForPrediction]);

  /* ---- The tap ----------------------------------------------------------- */

  const flash = useCallback((studentId: string) => {
    setFlashing((current) => new Set(current).add(studentId));
    const existing = flashTimers.current.get(studentId);
    if (existing) clearTimeout(existing);
    flashTimers.current.set(
      studentId,
      setTimeout(() => {
        flashTimers.current.delete(studentId);
        setFlashing((current) => {
          const next = new Set(current);
          next.delete(studentId);
          return next;
        });
      }, FLASH_MS),
    );
  }, []);

  const setBusy = useCallback((studentId: string, busy: boolean) => {
    setPending((current) => {
      const next = new Set(current);
      if (busy) next.add(studentId);
      else next.delete(studentId);
      return next;
    });
  }, []);

  /**
   * Attendance history is read once and memoised for the session, so back-filling
   * a gathering that already finished has to drop the cached answer for it.
   *
   * That matters most for the night this is usually used on: a gathering with no
   * attendance is read everywhere as cancelled, and somebody taking the register
   * for last Friday after the fact should see the dashboard agree without a
   * reload. Live events are untouched — their attendance comes from a listener.
   *
   * `attendanceCount` is handed in rather than read off the stream here,
   * because this runs once the write has landed, by which point it has already
   * echoed back through the listener. Reading it at that point would count the
   * tap that is still being processed and move the "nearly empty" boundary
   * below by one.
   */
  const forgetCachedHistory = useCallback((attendanceCount: number) => {
    if (!event || event.checkInClosesAt >= new Date()) return;
    invalidateSnapshotCache(event.id);

    /*
     * The same correction, told to everybody else.
     *
     * A finished night with nobody in it gets written down as skipped, and every
     * profile then reads it from that one document instead of re-deriving it. So
     * the moment somebody back-fills a register, that entry has to go — a night
     * this leader just proved happened must stop being reported as one that did
     * not.
     *
     * Only while the register is nearly empty. The entry is gone after the first
     * tap; the next couple are insurance against a lost write, and after that a
     * back-fill of forty students would be forty writes to one document to
     * remove something already removed.
     *
     * Fire and forget, deliberately. The check-in is committed and correct, and
     * a derived summary that failed to update is not worth a red toast over a
     * tap that worked — the next examination that finds this night held will
     * clear the entry anyway.
     */
    if (attendanceCount <= 3) {
      void clearSkippedNight(chainKey(event), event.id).catch(() => {});
    }
  }, [event]);

  /**
   * Whether this student can be given a check-in at all, and a reason if not.
   *
   * A frozen student — their Planning Center record deleted or merged away —
   * cannot: the rules would refuse the write, and saying why beats a generic
   * failure toast landing after an optimistic green flash. It guards the two
   * writes that *create* attendance for somebody, a check-in and the receiving
   * end of a swap. Undo is deliberately not guarded: a delete is allowed, and a
   * student who was frozen after being checked in must not be stranded present.
   */
  const refuseFrozen = useCallback(
    (entry: RosterEntry): boolean => {
      if (entry.student.upstreamRecordMissing !== true) return false;
      const frozen = t("frozen", { name: studentFullName(entry.student) });
      setAnnouncement(frozen);
      show(frozen, { tone: 'error' });
      return true;
    },
    [show, t],
  );

  /**
   * The bookkeeping every attendance write shares.
   *
   * `ids` is what the write touches — one student for a check-in or an undo,
   * two for a swap, and both of those have to be locked out for the duration.
   * The guard is a ref rather than `pending` so a second tap is rejected before
   * React has re-rendered anything.
   */
  const write = useCallback(
    async (
      ids: readonly string[],
      /** What to say when it fails: a sentence, or a function of the cause. */
      failure: string | ((cause: unknown) => string),
      work: () => Promise<void>,
    ) => {
      /*
       * Taken here, before anything else this function does, because by the
       * time the write has landed it has echoed back through the attendance
       * listener — by then the register has grown by the very tap being made,
       * and `forgetCachedHistory` would be answering a different question than
       * the one the tap asked.
       */
      const attendanceCount = latest.current.attendanceCount;

      if (ids.some((id) => inFlight.current.has(id))) return;
      for (const id of ids) {
        inFlight.current.add(id);
        setBusy(id, true);
      }

      try {
        await work();
        /*
         * Only for a write that landed. A refused one has proved nothing
         * about the night, and the skipped-night entry this would clear is
         * never put back by anybody — a night missing from it is read as
         * held — so clearing it for a failed tap would report a night nobody
         * attended as an absence for every student, for good.
         */
        forgetCachedHistory(attendanceCount);
        noteLanded();
      } catch (cause) {
        const sentence = typeof failure === 'function' ? failure(cause) : failure;
        setAnnouncement(sentence);
        show(sentence, { tone: "error" });
      } finally {
        for (const id of ids) {
          inFlight.current.delete(id);
          setBusy(id, false);
        }
      }
    },
    [setBusy, show, forgetCachedHistory, noteLanded],
  );

  /**
   * A check-in the rules refused. On the third for this gathering a notice says
   * so and stays. The toast still comes as well: it is what somebody halfway
   * down the list sees, with the notice at the edge of the screen.
   *
   * It infers nothing from the code beyond "refused": not why, not whether the
   * reader was removed or the gathering narrowed. It says what it saw.
   */
  const noteRefusal = useCallback(
    (cause: unknown): void => {
      if (!event || !isPermissionDenied(cause)) return;
      const chain = chainKey(event);
      if (refusals.current.chain !== chain) refusals.current = { chain, count: 0 };
      refusals.current.count += 1;
      if (refusals.current.count === REFUSALS_BEFORE_BANNER) setRefusedOn(chain);
    },
    [event],
  );

  /** How many were here when the last quick add was pressed. */
  const countBeforeAdd = useRef(0);

  const handleCheckIn = useCallback(
    async (entry: RosterEntry) => {
      if (!event || !user) return;
      if (refuseFrozen(entry)) return;
      const name = studentFullName(entry.student);
      // Through the ref, not the closure: this handler is a prop on every row,
      // and closing over `query` would rebuild it — and repaint the roster —
      // on each of the three letters that led to this tap. See `latest`.
      await unlessPast({ kind: "checkIn", name }, () => {
        const searched = latest.current.query.trim() !== "";

        return write(
          [entry.student.id],
          (cause) => {
            noteRefusal(cause);
            return t("errorCheckIn", { name });
          },
          async () => {
            // Paint and buzz first — the confirmation must land on the tap, not on
            // the round trip.
            haptic();
            flash(entry.student.id);
            setAnnouncement(t("announceCheckedIn", { name }));
            // Attendance hangs off the event document, so the gathering has to be
            // one. Almost always already done by the effect above; this is what
            // makes it true for a counselor getting a head start on a gathering
            // whose check-in has not opened yet.
            await ensureMaterialized(event);
            await checkIn({
              event,
              student: entry.student,
              uid: user.uid,
              method: searched ? "search" : "tap",
            });

            /*
             * An empty box and a caret, ready for the next name.
             *
             * Only after the write actually lands — `write` swallows the failure,
             * so anything past the await is a check-in that happened — and only
             * for a check-in that came out of a search, on a laptop. That is the
             * back-fill loop: a core member with a paper register types three
             * letters, arrows down, presses Enter, and types the next three. The
             * alternative was select-all-and-retype thirty times, or two device
             * switches per student.
             */
            if (searched && atAKeyboard()) {
              setQuery("");
              searchInput.current?.focus();
            }
          },
        );
      });
    },
    [event, user, flash, write, refuseFrozen, noteRefusal, unlessPast, t],
  );

  /**
   * What a toast or an announcement calls a row.
   *
   * A former student's placeholder has no name to say — see `formerStudent` —
   * and "Undid " with nothing after it is a sentence about nobody.
   */
  const nameOf = useCallback(
    (entry: Pick<RosterEntry, 'student' | 'former'>): string =>
      entry.former ? t("formerStudent") : studentFullName(entry.student),
    [t],
  );

  const handleUndo = useCallback(
    async (entry: RosterEntry) => {
      if (!event) return;
      const name = nameOf(entry);

      // No confirm dialog on the night: a mistaken undo costs one more tap,
      // whereas a modal costs every counselor a beat on every correction. A
      // past gathering is the exception — see `unlessPast`.
      await unlessPast({ kind: "undo", name }, () => {
        setExpandedId(null);
        return write([entry.student.id], t("errorUndo", { name }), async () => {
          await undoCheckIn(event.id, entry.student.id);
          setAnnouncement(t("announceRemoved", { name }));
          show(t("toastUndid", { name }), { tone: "info" });
        });
      });
    },
    [event, show, write, nameOf, unlessPast, t],
  );

  const handleCheckOut = useCallback(
    async (entry: RosterEntry) => {
      if (!event || !user) return;
      // The rules refuse a check-out on a frozen student just as they refuse a
      // check-in, so say why rather than letting it die on a generic toast.
      if (refuseFrozen(entry)) return;
      const name = nameOf(entry);

      await unlessPast({ kind: "checkOut", name }, () => {
        setExpandedId(null);
        return write([entry.student.id], t("errorCheckOut", { name }), async () => {
          // No `flash`: the green animation means "checked in", and saying that
          // as somebody leaves would be the wrong confirmation entirely.
          haptic();
          setAnnouncement(t("announceCheckedOut", { name }));
          await checkOut(event.id, entry.student.id, user.uid);
        });
      });
    },
    [event, user, write, refuseFrozen, nameOf, unlessPast, t],
  );

  const handleUndoCheckOut = useCallback(
    async (entry: RosterEntry) => {
      if (!event) return;
      if (refuseFrozen(entry)) return;
      const name = nameOf(entry);

      await unlessPast({ kind: "undoCheckOut", name }, () => {
        setExpandedId(null);
        return write([entry.student.id], t("errorUndoCheckOut", { name }), async () => {
          haptic();
          setAnnouncement(t("announceBackInRoom", { name }));
          await undoCheckOut(event.id, entry.student.id);
        });
      });
    },
    [event, write, refuseFrozen, nameOf, unlessPast, t],
  );

  /**
   * Hands one check-in to the student it should have been.
   *
   * The mode is dropped before the write rather than after it: the source
   * record disappears out of the local cache the instant the batch is queued,
   * and a picker still on screen looking for a record that is already gone
   * would announce that the thing it is holding no longer exists.
   */
  const handleSwapPick = useCallback(
    async (entry: RosterEntry) => {
      // Through the ref, not the closure: the source is looked up afresh for
      // every record that lands, so closing over it rebuilt this handler, and
      // repainted every row, for each check-in made while the picker is up.
      const from = swapSourceRef.current;
      if (!event || !user || !from) return;
      if (refuseFrozen(entry)) return;
      const wrong = nameOf(from);
      const right = studentFullName(entry.student);
      const when = time.clock(from.record.checkedInAt);

      // Cancelling leaves the picker up, so the right name is still one tap
      // away if the wrong one was picked.
      await unlessPast({ kind: "swap", wrong, right }, () => {
        // Asked again at the moment of the write, for the beat between the
        // other phone's undo landing and the dialog above noticing it.
        if (swapSourceRef.current?.record.studentId !== from.record.studentId) {
          show(t("swapGone"), { tone: "info" });
          return Promise.resolve();
        }
        setSwapForId(null);
        setQuery("");

        return write(
          [from.student.id, entry.student.id],
          t("errorSwap", { name: right }),
          async () => {
            haptic();
            flash(entry.student.id);
            setAnnouncement(t("announceSwapped", { when, wrong, right }));
            await swapCheckIn({
              event,
              from: from.record,
              to: entry.student,
              uid: user.uid,
            });
            show(t("toastSwapped", { wrong, right, when }), { tone: "success" });
          },
        );
      });
    },
    [event, user, flash, show, write, refuseFrozen, nameOf, unlessPast, t, time],
  );

  const lastCheckIn = useRef({ id: '', at: 0 });
  const closeActions = useCallback(() => setExpandedId(null), []);

  /**
   * The one entry point the rows have, because a row is one target.
   *
   * What it means depends on the screen's mood and on whether the student is
   * already here — and that ordering matters: while a check-in is being moved,
   * *every* row is a candidate for it, including one a counselor might
   * otherwise have been about to check in.
   */
  const onPress = useCallback(
    (entry: RosterEntry) => {
      if (swapForId) {
        void handleSwapPick(entry);
        return;
      }
      if (entry.attendance) {
        // The second half of a double tap on a name that has just gone green.
        // It was a check-in, not a request to see the card about it.
        const last = lastCheckIn.current;
        if (last.id === entry.student.id && Date.now() - last.at < DOUBLE_TAP_MS) return;
        setExpandedId((current) => (current === entry.student.id ? null : entry.student.id));
        return;
      }
      if (readOnly) return;
      lastCheckIn.current = { id: entry.student.id, at: Date.now() };
      void handleCheckIn(entry);
    },
    [swapForId, handleSwapPick, handleCheckIn, readOnly],
  );

  const onUndo = useCallback(
    (entry: RosterEntry) => {
      void handleUndo(entry);
    },
    [handleUndo],
  );

  /**
   * "Wrong person" — the roster becomes a picker.
   *
   * The query is cleared and the caret put in the search box, because the next
   * thing that happens is always typing: the two names that get confused for
   * each other are the ones that look alike, and finding the right one is the
   * job the search box already does.
   */
  const onSwap = useCallback((entry: RosterEntry) => {
    setSwapForId(entry.student.id);
    setExpandedId(null);
    setQuery("");
  }, []);

  /*
   * After the render rather than in the handler: the button is on a card, and
   * while that is open nothing behind it can take the caret. Without scrolling,
   * because the box is always in sight and the list is not to move.
   */
  useEffect(() => {
    if (swapForId) searchInput.current?.focus({ preventScroll: true });
  }, [swapForId]);

  const cancelSwap = useCallback(() => {
    setSwapForId(null);
    setQuery("");
  }, []);

  /*
   * The keyboard's way out of the search box.
   *
   * Search was a dead end for anybody not holding a mouse: the field filtered
   * the list and then had nowhere to send you, so the only route from a typed
   * name to a check-in was keyboard → mouse → click → keyboard → select all →
   * retype, per student. The down arrow hands focus to the first result and
   * `RosterList` walks from there.
   *
   * Enter is deliberately left alone. Several results are students who are
   * already checked in, whose Enter means "open the card about it" rather
   * than "check in" — a field that submitted its top match blind would write
   * the wrong thing on the wrong row, quietly, at speed.
   */
  const onSearchKeyDown = useCallback((keyEvent: ReactKeyboardEvent<HTMLInputElement>) => {
    if (keyEvent.key !== "ArrowDown") return;
    const first = rosterList.current?.querySelector<HTMLButtonElement>(
      '[data-roster-row]:not(:disabled)',
    );
    if (!first) return;
    keyEvent.preventDefault();
    first.focus();
  }, []);

  /** Escape, from a row. The box is the only other place a keyboard belongs. */
  const returnToSearch = useCallback(() => {
    searchInput.current?.focus();
  }, []);

  /*
   * Escape leaves the picker — on the second press, if something has been typed.
   *
   * The search field clears itself on the first one (see `TextField`), and that
   * is the right order: a counselor who mistyped a name wants their query back,
   * not the whole correction abandoned.
   */
  useEffect(() => {
    if (!swapForId) return;
    const onKeyDown = (keyEvent: KeyboardEvent) => {
      if (keyEvent.key !== "Escape" || query !== "") return;
      setSwapForId(null);
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [swapForId, query]);

  const { slot: barSlot } = useAppBar();
  const [headerSlot, setHeaderSlot] = useState<HTMLElement | null>(null);
  const quietKiosks = useQuietKiosks(locked || fromArchive ? null : event, now);
  // With names on the screen every warning is a notice, which takes no room from
  // them. With none there is nothing to move, and the explanation is the screen.
  const hasNames =
    !!event && !fromArchive && !locked && !!roster && !!list && roster.counts.everyone > 0;
  useHoldsAppError(hasNames);

  /* ---- Render ------------------------------------------------------------ */

  /*
   * Before everything else, the archive included. There is no honest roster to
   * draw, and drawing one anyway would offer forty rows whose every tap is
   * refused; nor is there an honest record, because a locked night's register
   * was never asked for and would read as a night nobody came to.
   */
  if (event && locked) {
    return <LockedGathering event={event} now={now} justRemoved={hadRoster.current === event.id} />;
  }

  /*
   * A night from before the loaded calendar: a record, not a roster.
   *
   * This is checked before the roster branch below, because `roster` is built
   * from history that is not loaded for a night this old and would otherwise
   * describe the wrong term. See `ArchivedNight`.
   */
  if (event && fromArchive) {
    return <ArchivedNight event={event} attendance={attendance} students={students} now={now} />;
  }

  if (!event || !roster || !list) {
    if (dataLoading || eventLoading) {
      return (
        <div className={cn(BAND, 'pt-4 lg:pt-6')}>
          <SkeletonRows />
        </div>
      );
    }
    return <ChooseEvent events={selectableEvents} now={now} />;
  }

  const { counts, focus: appliedFocus } = roster;

  const notices: DoorNotice[] = [];
  if (hasNames && dataError) {
    notices.push({
      id: 'stream',
      text: dataError,
      urgent: true,
      action: () => (
        <Button variant="secondary" onClick={() => window.location.reload()}>
          {tCommon('reload')}
        </Button>
      ),
    });
  }
  if (hasNames && attendanceError) {
    notices.push({ id: 'attendance', text: attendanceError, urgent: true });
  }
  if (hasNames && rosterProblem) {
    notices.push({
      id: 'roster',
      text: rosterProblem.text,
      urgent: rosterProblem.failed,
      action: () => (
        <>
          {rosterProblem.failed ? <p className="text-ink-300">{tRoster('staleShowing')}</p> : null}
          <Button variant="secondary" loading={rosterLoading} onClick={() => void refreshRoster(true)}>
            {tErrors('tryAgain')}
          </Button>
          {rosterError ? <PlanningCenterErrorDetails report={rosterError} /> : null}
        </>
      ),
    });
  }
  // Refused three times: see `REFUSALS_BEFORE_BANNER`. The one action opens the
  // same sheet the header's menu does.
  if (refusedOn === chainKey(event)) {
    notices.push({
      id: 'refused',
      text: t('refusedBanner'),
      action: (close) => (
        <Button
          variant="secondary"
          onClick={() => {
            close();
            setAccessSheet(event);
          }}
        >
          {t('refusedSee')}
        </Button>
      ),
    });
  }
  // What was checked in at a quiet kiosk since is on the tablet, not on this list.
  for (const [index, text] of quietKiosks.entries()) notices.push({ id: `kiosk-${index}`, text });

  /*
   * A list drawn with nobody on it, such as Here before the doors open, has
   * nobody to keep still. Whoever arrives is that list, rather than a second one
   * under a sentence saying there is no one.
   */
  const lateIsTheList =
    list.entries.length === 0 && list.expected.length === 0 && list.late.length > 0;
  const listed = lateIsTheList ? list.late : list.entries;

  /*
   * The tabs: the list this gathering opens on, then the two halves of it.
   *
   * Every count is the number of rows behind the tab, so the first is always
   * the other two added up, and a counselor who counts heads against them gets
   * the same answer whichever pair they pick. While the prediction is still in
   * flight the names stand without numbers rather than showing the whole
   * church's and taking it back.
   *
   * A gathering that hands children back asks two other questions all morning —
   * who is still in the room, and who has gone — and those take the places To
   * come and Here hold elsewhere. Its regulars who are not here yet are listed
   * under the room.
   */
  const tracksCheckOut = event.requiresCheckOut;
  const base = waitingForPrediction ? 'recent' : roster.base;
  const counted = (count: number) => (waitingForPrediction ? undefined : count);
  const tabs: RosterTab[] = [
    base === 'recent'
      ? { focus: base, label: t('focusRecent'), hint: t('chipRecentLabel'), count: counted(counts.regulars) }
      : base === 'participated'
        ? { focus: base, label: t('focusParticipated'), hint: t('chipParticipatedLabel'), count: counts.participated }
        : { focus: base, label: t('focusAll'), hint: t('chipAllLabel'), count: counts.eligible },
  ];
  if (tracksCheckOut) {
    tabs.push(
      { focus: 'inRoom', label: t('focusInRoom'), hint: t('chipInRoomLabel'), count: counts.inRoom },
      {
        focus: 'checkedOut',
        label: t('focusCheckedOut'),
        hint: t('chipCheckedOutLabel'),
        count: counts.checkedOut,
      },
    );
  } else {
    if (counts.toCome !== null || waitingForPrediction) {
      tabs.push({
        focus: 'toCome',
        label: t('focusToCome'),
        hint: t('chipToComeLabel'),
        count: counted(counts.toCome ?? 0),
      });
    }
    tabs.push({
      focus: 'checkedIn',
      label: t('tabHere'),
      hint: t('chipCheckedInLabel'),
      count: counts.present,
    });
  }
  /*
   * A tab is a list, and a search is not on any of them: it reaches the whole
   * church. So pressing one while there is something in the box means "back to
   * that list", and the box empties.
   */
  const selectTab = (next: RosterFocus) => {
    setQuery('');
    setFocus(next);
    // The one already open included: pressing it is how the names that joined
    // since are put in their places and the ones that left are let go.
    setAsked((count) => count + 1);
  };
  const activeTab = waitingForPrediction ? focus : appliedFocus;
  // Named by a lit tab, so the list needs no second name over it. The grades it
  // is narrowed to are on the button beside the tabs.
  const namedByTab = !roster.isFiltered && tabs.some((tab) => tab.focus === activeTab);

  const canFocusParticipated =
    !roster.isFiltered && counts.participated > 0 && counts.participated < counts.eligible;
  const seeingEveryone = appliedFocus === 'everyone';

  /*
   * The way back out, one rung at a time.
   *
   * This used to be a single jump to "Show all 129 students", which on a roster
   * synced from Planning Center is every teenager the church has a record of —
   * a list nobody wants and which buries the forty students who actually come.
   * So a counselor widening out of Recent lands on the gathering's own people
   * first, and only reaches the whole ministry from there.
   *
   * A gathering that says which grades it is for has one rung more: its own
   * list first, and only past that the whole church.
   *
   * The rung is skipped when it would reveal nobody new, so the button is never
   * an invitation to press it and watch nothing happen.
   */
  const hasGrades = event.gradeRange != null && !event.requiresRsvp;
  const shownCount =
    appliedFocus === 'recent' || appliedFocus === 'toCome'
      ? counts.regulars
      : appliedFocus === 'inRoom'
        ? counts.inRoom
        : appliedFocus === 'checkedOut'
          ? counts.checkedOut
          : appliedFocus === 'participated'
            ? counts.participated
            : appliedFocus === 'all'
              ? counts.eligible
              : counts.present;
  const widenTo: RosterFocus =
    appliedFocus !== 'participated' && canFocusParticipated && counts.participated > shownCount
      ? 'participated'
      : hasGrades && counts.eligible <= shownCount
        ? 'everyone'
        : 'all';
  // The bottom rung is where there is nobody left to show, and with a search
  // running the list already covers the whole church.
  const canWiden = hasGrades
    ? !roster.isFiltered && !seeingEveryone && counts.everyone > shownCount
    : appliedFocus !== 'all';

  /*
   * The tab row, built once and placed twice.
   *
   * On a phone it keeps the row of its own it has always had, under the sticky
   * search box, and scrolls away with the header. At `lg` it rides the search
   * box's line instead — the field is a name lookup and does not need 656px to
   * hold two letters.
   *
   * Two placements rather than one element that moves, because the phone's
   * stacking depends on *only* the search box being sticky: a tab row inside
   * that band would pin itself on a phone too and cost a row of queue for the
   * whole shift. `hidden`/`lg:hidden` means exactly one of them is rendered at
   * any width, and a display-none copy is out of the accessibility tree.
   */
  const tabRow = (
    <RosterTabs
      tabs={tabs}
      active={activeTab}
      onSelect={selectTab}
      grades={grades}
      onGradesChange={setGrades}
      availableGrades={roster.gradesOnList}
    />
  );

  /*
   * Where a check-in is being moved, and nobody on this list can take it: they
   * are all here already. On a wide screen the way back to the others is behind
   * the notice saying so.
   */
  const nobodyToTake =
    swapSource !== null &&
    !roster.isFiltered &&
    [...list.entries, ...list.expected, ...list.late].every((entry) => entry.attendance !== null);
  const moving = swapSource ? (
    <MovingNotice
      name={nameOf(swapSource)}
      time={time.clock(swapSource.record.checkedInAt)}
      onCancel={cancelSwap}
    >
      {wide && nobodyToTake ? (
        <button
          type="button"
          onClick={() => selectTab(base)}
          className="h-full shrink-0 rounded-xl px-3.5 text-sm font-semibold text-brand-200 -outline-offset-2 hover:bg-brand-500/20 active:bg-brand-500/20"
        >
          {tabs[0]!.label}
        </button>
      ) : null}
    </MovingNotice>
  ) : null;

  return (
    <div className="flex flex-col">
      {/* The phone's bar is one notice wide, and the one about what a tap does
          right now goes first. */}
      {!wide && barSlot
        ? createPortal(moving ?? <DoorNotices notices={notices} />, barSlot)
        : null}
      {wide && headerSlot ? createPortal(<DoorNotices notices={notices} />, headerSlot) : null}

      {/* Scrolls away, and is meant to. Which event, what time, how many are
          here — a counselor reads that on arrival and then works the queue for
          an hour without needing it again, so it is the one part of the screen
          that can afford to cost nothing once it has been read. */}
      <div className={cn(BAND, 'pt-3 lg:pt-6')}>
        <EventHeader
          event={event}
          selectableEvents={selectableEvents}
          now={now}
          present={counts.presentOverall}
          eligible={counts.eligible}
          inRoom={counts.inRoomOverall}
          tracksCheckOut={event.requiresCheckOut}
          accessSheet={accessSheet}
          onAccessSheetChange={setAccessSheet}
          genderSum={genderSum}
          holdsGenderLine={recordsGender}
          breakdownOpen={breakdownSheet || bandOpen}
          onShowBreakdown={showBreakdown}
          noticeSlot={setHeaderSlot}
        />
      </div>

      {/* The one thing that stays. Search is how a counselor finds the student
          in front of them in a list of two hundred, and it has to be reachable
          from anywhere in that list — so it rides the page down and then pins
          itself under the app bar, whose height is measured rather than assumed
          (safe-area inset on a notched phone, nothing at all on desktop).

          Opaque, not translucent: the names pass underneath, and a blurred band
          would let them smear through the placeholder text. */}
      <div
        className="sticky z-20 bg-ink-950 pt-3"
        style={{ top: 'var(--app-header-h, 0px)' }}
        ref={searchBar}
      >
        {/* At `lg` the rule under the filters comes up here, because the
            filters do. It still ends where the band does — it used to run the
            full width of the window while everything inside it stopped at a
            centred column. */}
        <div className={cn(BAND, 'lg:border-b lg:border-ink-800 lg:pb-3.5')}>
          <div className="lg:flex lg:items-center lg:gap-6">
            {/* Capped, because it is a name lookup and not prose: two or three
                letters is the whole query this field was built for, and at the
                full width of a laptop band it was 656px of box holding "ma".
                The room goes to the button and the tabs beside it. */}
            <div className="lg:w-96 lg:shrink-0 xl:w-[27rem]">
              <SearchBar
                value={query}
                onChange={setQuery}
                inputRef={searchInput}
                onKeyDown={onSearchKeyDown}
                placeholder={swapSource ? t("swapSearchPlaceholder") : undefined}
                /* Quick-add is stood down while a check-in is being moved: it
                   creates a *new* student and checks them in on the server clock,
                   which is the one thing this correction exists to avoid. */
                onQuickAdd={swapSource || readOnly ? undefined : () => setQuickAddOpen(true)}
              />
            </div>

            {/* While a check-in is being moved the notice about it stands where
                the tabs are. They keep their room, so it is the same height. */}
            <div className="relative hidden lg:block lg:min-w-0 lg:flex-1">
              <div className={cn(wide && moving && 'invisible')}>{tabRow}</div>
              {wide ? moving : null}
            </div>
          </div>
        </div>
      </div>

      {/* The phone's own row. The space over it is what sets the lists apart
          from the search box: without it the two read as one block of controls
          to get past. */}
      <div className={cn(BAND, 'border-b border-ink-800 pt-2 lg:hidden')}>{tabRow}</div>

      {/* Nothing floats over the end of this list any more — quick-add rides
          the search band, see `SearchBar`. */}
      <div className={cn(BAND, 'pb-4 lg:pb-6')}>
        {bandOpen && breakdown ? (
          <div className="hidden lg:block">
            <BreakdownBand
              rows={breakdown}
              tracksCheckOut={tracksCheckOut}
              selected={grades}
              onPickGrade={pickGrade}
              onHide={hideBand}
            />
          </div>
        ) : null}

        {/* Only with nobody on the screen. With names on it these are notices,
            see `BarNotice`. */}
        {hasNames ? null : (
          <>
            {attendanceError ? (
              <div className="pt-3">
                <ErrorBanner message={attendanceError} />
              </div>
            ) : null}
            <RosterErrorBanner className="mt-3" />
          </>
        )}

        {/* The list, and only the list, waits for the prediction. The header,
            the search box and the quick-add button are all still usable — a
            visitor walking in while the history read is in flight must not find
            a screen with nothing on it. */}
        {waitingForPrediction ? (
          <RosterSkeleton wide={wide} />
        ) : counts.everyone === 0 ? (
          <EmptyState
            className="pt-10"
            icon={rosterError ? "⚠️" : "👋"}
            title={
              rosterError
                ? t("emptyRosterError")
                : event.requiresRsvp
                  ? t("emptyNoRsvp")
                  : t("emptyNoRoster")
            }
            description={
              rosterError
                ? t("emptyRosterErrorBody")
                : event.requiresRsvp
                  ? t("emptyNoRsvpBody")
                  : t("emptyNoRosterBody")
            }
          />
        ) : roster.isFiltered && listed.length === 0 ? (
          <EmptyState
            className="pt-10"
            icon="🔍"
            title={t("noMatchTitle", { query: query.trim() })}
            description={
              swapSource
                ? t("noMatchSwapBody")
                : readOnly
                  ? t("noMatchReadOnlyBody")
                  : t("noMatchBody")
            }
            action={
              /* A brand-new student is not somewhere a check-in can be *moved*
                 to — quick-add writes its own, on the server clock — so the way
                 out of the picker is offered rather than a button that would
                 quietly do something else. */
              swapSource ? (
                <button
                  type="button"
                  onClick={cancelSwap}
                  className="min-h-11 rounded-xl bg-ink-900 px-4 text-sm font-semibold text-ink-300 ring-1 ring-ink-800 hover:bg-ink-800 active:bg-ink-800"
                >
                  {t("swapLeave")}
                </button>
              ) : readOnly ? null : (
                <button
                  type="button"
                  onClick={() => setQuickAddOpen(true)}
                  className="min-h-11 rounded-xl bg-brand-500 px-4 text-sm font-semibold text-white hover:bg-brand-400 active:bg-brand-600"
                >
                  {t("swapAddVisitor")}
                </button>
              )
            }
          />
        ) : (
          <>
            {/* A tap recolours a name; it never relocates one. */}
            <RosterList
              title={roster.isFiltered ? t("results") : t(FOCUS_TITLE[appliedFocus])}
              showTitle={!namedByTab}
              entries={listed}
              wide={wide}
              // One that has nobody else to go under grows at the end.
              downward={!lateIsTheList}
              // The number on the tab, not the number of rows. The room is the
              // room, whoever is still drawn in it after being collected and
              // whoever is held green in the list below, and a volunteer counts
              // heads against this.
              count={
                roster.isFiltered
                  ? undefined
                  : appliedFocus === "toCome"
                    ? (counts.toCome ?? undefined)
                    : appliedFocus === "everyone"
                      ? counts.everyone
                      : shownCount
              }
              description={
                appliedFocus === "participated"
                  ? // Says which window, because "participated" is only ever
                      // true of what the app loaded — and says which
                      // *question*, because an event with no history of its
                      // own is answering a weaker one. See
                      // `ParticipationSource`.
                      roster.participationSource === "gathering"
                      ? t("hintParticipatedHere", { count: counts.participationWindow })
                      : t("hintParticipatedEver")
                    : hasGrades && appliedFocus === "all" && !roster.isFiltered
                      ? // A short list has to say why it is short.
                        t("hintGrades", { grades: gradeSpan(event.gradeRange) ?? "" })
                    : // Every hint below is an instruction to tap, and a
                      // viewer's taps do nothing.
                      readOnly
                      ? t("hintReadOnly")
                      : // While a check-in is being moved a tap means something
                        // else. Said where a hint already stood and nowhere new,
                        // so the names stay where they are.
                        swapSource && TAP_HINTS.has(appliedFocus)
                      ? t("hintSwap")
                      : appliedFocus === "checkedIn"
                        ? wide
                          ? t("hintCheckedInTile")
                          : t("hintCheckedIn")
                        : appliedFocus === "inRoom"
                          ? t("hintInRoom")
                          : appliedFocus === "checkedOut"
                            ? t("hintCheckedOut")
                            : undefined
              }
              emptyLabel={
                // Nobody in this list, and a room with children in it: they were
                // checked in from the list below and are still standing there.
                appliedFocus === "inRoom" && counts.inRoom > 0 && list.expected.length > 0
                  ? t("emptyInRoomBelow")
                  : grades.length > 0
                  ? t("emptyAll")
                  : hasGrades && appliedFocus === "all"
                    ? t("emptyGrades")
                    : t(FOCUS_EMPTY[appliedFocus])
              }
              tone={
                appliedFocus === "checkedIn" || appliedFocus === "inRoom" ? "present" : "default"
              }
              onPress={onPress}
              onClose={closeActions}
              onUndo={onUndo}
              onSwap={onSwap}
              onCheckOut={handleCheckOut}
              onUndoCheckOut={handleUndoCheckOut}
              tracksCheckOut={tracksCheckOut}
              mode={swapSource ? "swap" : "checkin"}
              swapSourceId={swapSource?.student.id ?? null}
              expandedId={expandedId}
              canOpenProfile={canSee("core")}
              profileRestore={profileRestore}
              readOnly={readOnly}
              flashing={flashing}
              busy={pending}
              allergyNotes={allergyNotes}
              listRef={rosterList}
              onLeave={returnToSearch}
            />

            {/* The regulars the room is still waiting for, under the room. Not
                a filter and not a tab: on a check-out gathering the door is
                asking two things at once — who is here, and who usually comes
                and is not — and the second used to be unanswerable. See
                `expected` on `buildRoster`. */}
            {list.expected.length > 0 ? (
              <RosterList
                title={
                  now >= event.endAt ? t('expectedTitleAfter') : t('expectedTitle')
                }
                count={counts.expectedAbsent}
                entries={list.expected}
                wide={wide}
                description={
                  list.expected.length > counts.expectedAbsent
                    ? t('expectedArrived', {
                        count: list.expected.length - counts.expectedAbsent,
                      })
                    : undefined
                }
                onPress={onPress}
                onClose={closeActions}
                onUndo={onUndo}
                onSwap={onSwap}
                onCheckOut={handleCheckOut}
                onUndoCheckOut={handleUndoCheckOut}
                tracksCheckOut={tracksCheckOut}
                mode={swapSource ? "swap" : "checkin"}
                swapSourceId={swapSource?.student.id ?? null}
                expandedId={expandedId}
                canOpenProfile={canSee("core")}
                readOnly={readOnly}
                flashing={flashing}
                busy={pending}
                allergyNotes={allergyNotes}
                onLeave={returnToSearch}
              />
            ) : null}

            {/* Under everything, because it is the one list that grows while it
                is on screen. See `useSteadyList`. */}
            {list.late.length > 0 && !lateIsTheList ? (
              <RosterList
                title={t('lateTitle')}
                entries={list.late}
                wide={wide}
                downward={false}
                onPress={onPress}
                onClose={closeActions}
                onUndo={onUndo}
                onSwap={onSwap}
                onCheckOut={handleCheckOut}
                onUndoCheckOut={handleUndoCheckOut}
                tracksCheckOut={tracksCheckOut}
                mode={swapSource ? "swap" : "checkin"}
                swapSourceId={swapSource?.student.id ?? null}
                expandedId={expandedId}
                canOpenProfile={canSee("core")}
                profileRestore={profileRestore}
                readOnly={readOnly}
                flashing={flashing}
                busy={pending}
                allergyNotes={allergyNotes}
                onLeave={returnToSearch}
              />
            ) : null}

            {/* The way back out. A filtered list looks exactly like a short
                roster, and a counselor who cannot find a student needs to be
                told the rest of the ministry is one tap away before they
                conclude the student is missing and quick-add a duplicate. */}
            {canWiden ? (
              /* Full width is right on a phone, where it is the width of the
                 list it widens. At `lg` the list is a wall of tiles and a 1152px button is a banner, so it shrinks to its
                 words and centres under them. */
              <div className="pb-3 lg:flex lg:justify-center">
                <button
                  type="button"
                  onClick={() => setFocus(widenTo)}
                  className="min-h-11 w-full rounded-xl bg-ink-900 px-4 text-sm font-semibold text-ink-300 ring-1 ring-ink-800 hover:bg-ink-800 active:bg-ink-800 lg:w-auto lg:px-6"
                >
                  {widenTo === "participated"
                    ? t("showAllParticipated", { count: counts.participated })
                    : hasGrades && widenTo === "all"
                      ? t("showAllGrades", { count: counts.eligible })
                      : grades.length > 0
                        ? t("showAllInGrades", { count: counts.everyone, grades: gradeSummary })
                        : t("showAllStudents", { count: counts.everyone })}
                </button>
              </div>
            ) : null}
          </>
        )}
      </div>

      {/* Rendered only while it is open, rather than mounted shut. `Modal`
          supports both — it documents dismissal by rendering `null` as the
          commoner of the two — and the closed form was costing this screen a
          reconciliation of the whole dialog on every keystroke, since the
          search box and the modal share a parent. Nothing is lost by
          unmounting: the form seeds its fields on mount, so a fresh mount is
          the reset. */}
      {user && quickAddOpen ? (
        <QuickAddVisitorModal
          open
          onClose={() => setQuickAddOpen(false)}
          event={event}
          uid={user.uid}
          initialName={query}
          // A room children are checked out from has mostly children too young
          // for a grade, so it opens on none.
          suggestedGrade={
            event.requiresCheckOut || !roster ? null : usualGrade(roster.breakdown)
          }
          // A new visitor on last Friday's register is still a write on a
          // past gathering, and asks like every other one — see `unlessPast`.
          confirm={unlessPast}
          onAdded={(name) => {
            // Clearing the search is what makes the new visitor visible — they
            // arrive checked in, and every focus keeps checked-in students on
            // screen, so the filters need no nudging.
            setQuery("");
            setAnnouncement(t("announceAdded", { name }));
            // The register as it stands before this visitor's own record
            // arrives, which is the count `forgetCachedHistory` asks about.
            countBeforeAdd.current = attendance.length;
          }}
          // As for a tap: a refused visitor proves nothing about the night, and
          // counts towards saying the gathering isn't letting them check in.
          onSettled={(failure) => {
            if (failure) {
              noteRefusal(failure.cause);
              return;
            }
            forgetCachedHistory(countBeforeAdd.current);
            noteLanded();
          }}
        />
      ) : null}

      {/* Rendered only while open, for the reason the quick-add sheet is. */}
      {breakdownSheet ? (
        <BreakdownSheet
          open
          onClose={() => setBreakdownSheet(false)}
          rows={roster.breakdown}
          tracksCheckOut={tracksCheckOut}
          selected={grades}
          onPickGrade={pickGrade}
        />
      ) : null}

      {pastChange ? (
        <PastChangeDialog
          event={event}
          change={pastChange}
          onCancel={() => setPastChange(null)}
          onConfirm={() => {
            setPastChange(null);
            pastChange.run();
          }}
        />
      ) : null}

      <span aria-live="polite" role="status" className="sr-only">
        {announcement}
      </span>
    </div>
  );
}
