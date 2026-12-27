/**
 * What a keystroke and a tap are allowed to cost on the check-in screen.
 *
 * Everything else about this page is covered by the tests of the pieces it is
 * made of — `RosterList`, `StudentRow`, `ChooseEvent`, `EventHeader`,
 * `QuickAddVisitorModal`. What none of them can see is the page's own
 * arithmetic: which callbacks it hands down, how often it rebuilds the roster,
 * and what it mounts while nobody has asked for it. Those are the three things
 * that decide whether a counselor with five hundred students on the roster
 * gets a list that filters as they type or one that stutters, and every one of
 * them is invisible in the rendered output. So they are measured here instead.
 *
 * `RosterList` is replaced by a recorder rather than rendered. What the rows
 * do with what they are given is `StudentRow.test.tsx`'s subject — including
 * what its `memo` compares — and what this file needs to know is only what the
 * page *handed* down, so a real list of rows would be five hundred components
 * of noise between the assertion and the thing asserted. `EventHeader` is
 * stubbed for the same reason, and because its own memo is pinned next door.
 *
 * The attendance stream and the chosen gathering are channels rather than
 * fixtures, because both of the things being measured are about *change*: a
 * record landing from the other counselor's phone, and the page being pointed
 * at a different night while the old night's records are still in hand.
 */
import { act, render, screen, waitFor, within } from '@/test/rtl';
import { AppBarContext } from '@/components/appBar';
import { CheckInPage } from '@/features/checkin/CheckInPage';
import userEvent from '@testing-library/user-event';
import { useMemo, useState } from 'react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type * as PredictiveRoster from '@/features/roster/predictiveRoster';
import type { BuildRosterInput } from '@/features/roster/predictiveRoster';
import type { AuthContextValue } from '@/context/authContext';
import type { DataContextValue } from '@/context/dataContext';
import type { ToastContextValue } from '@/context/toastContext';
import type { EventHeaderProps } from '@/features/checkin/EventHeader';
import type { RosterListProps } from '@/features/checkin/RosterList';
import type { AttendanceRecord, EventAttendanceSnapshot, Role, TallyEvent, UserProfile } from '@/types';
import {
  makeAttendance,
  makeEvent,
  makeSettings,
  makeSnapshot,
  makeStudent,
  makeWeeklyEvents,
  NOW,
} from '../../../tests/factories';

/**
 * The two live things, plus the two ledgers the assertions read.
 *
 * A channel is the shape `useAttendance` really has — a listener that hands
 * down a new array when Firestore says something — and publishing to one is
 * the only honest way to ask "what does the page do when a record lands?".
 * Everything else the mocked hooks return is a module constant, because a
 * fresh `[]` or `{}` per render would rebuild the roster on its own and drown
 * the very counts these tests are taking.
 */
const live = vi.hoisted(() => {
  function channel<T>(initial: T) {
    let held = initial;
    const listeners = new Set<() => void>();
    return {
      read: () => held,
      publish(next: T) {
        held = next;
        for (const listener of listeners) listener();
      },
      subscribe(listener: () => void) {
        listeners.add(listener);
        return () => {
          listeners.delete(listener);
        };
      },
    };
  }

  return {
    attendance: channel<AttendanceRecord[]>([]),
    event: channel<TallyEvent | null>(null),
    /** Every `buildRoster` call, in order. Its length is the rebuild count. */
    builds: [] as BuildRosterInput[],
    /** Every props object `RosterList` has been handed, in order. */
    handed: [] as RosterListProps[],
    /** Every props object `EventHeader` has been handed, in order. */
    headers: [] as EventHeaderProps[],
    /** Shared empties, so nothing below allocates one per render. */
    nothing: [] as never[],
    noNotes: new Map<string, string>(),
    /** The page's clock. Moved forward to make a gathering past. */
    now: null as Date | null,
    attendanceError: null as string | null,
    /** Whether the chosen night is older than the loaded calendar. */
    fromArchive: false,
    /** Past instances and their registers, for the tests that need a prediction. */
    history: { events: [] as TallyEvent[], snapshots: [] as EventAttendanceSnapshot[] },
  };
});

const services = vi.hoisted(() => ({
  swapCheckIn: vi.fn(async () => {}),
  checkIn: vi.fn(async () => {}),
  undoCheckIn: vi.fn(async () => {}),
  ensureMaterialized: vi.fn(async () => {}),
  clearSkippedNight: vi.fn(async () => {}),
  quickAddAndCheckIn: vi.fn(async () => 'student-new'),
}));

vi.mock('@/hooks/useAttendance', async () => {
  const { useSyncExternalStore } = await import('react');
  return {
    useAttendance: () => ({
      attendance: useSyncExternalStore(live.attendance.subscribe, live.attendance.read),
      loading: false,
      error: live.attendanceError,
    }),
    useRsvps: () => ({ rsvps: live.nothing, loading: false, error: null }),
  };
});

vi.mock('@/hooks/useActiveEvent', async () => {
  const { useSyncExternalStore } = await import('react');
  return {
    useActiveEvent: () => ({
      event: useSyncExternalStore(live.event.subscribe, live.event.read),
      eventLoading: false,
      fromArchive: live.fromArchive,
      now: live.now ?? NOW,
      selectableEvents: live.nothing,
    }),
    useSeriesHistoryEvents: () => live.history.events,
  };
});

vi.mock('@/hooks/useEventSnapshots', () => ({
  useEventSnapshots: () => ({ snapshots: live.history.snapshots, denied: new Set(), loading: false, error: null }),
  invalidateSnapshotCache: () => {},
}));

vi.mock('@/hooks/useAllergyNotes', () => ({ useAllergyNotes: () => live.noNotes }));

vi.mock('@/context/dataContext', () => ({
  useData: () => data,
}));
vi.mock('@/context/authContext', () => ({
  useAuth: () => auth,
  useCanSee: () => (required: Role) =>
    auth.can(required) || (auth.profile?.role === 'viewer' && required !== 'admin'),
  useReadOnly: () => auth.profile?.role === 'viewer',
}));
vi.mock('@/context/toastContext', () => ({ useToast: () => toast }));

vi.mock('@/features/checkin/EventHeader', () => ({
  EventHeader: (props: EventHeaderProps) => {
    live.headers.push(props);
    return null;
  },
}));

/**
 * The list, as a recorder.
 *
 * It renders nothing and keeps every props object it is given, which is what
 * lets a test compare the callbacks of one render against the next — the
 * question `memo` asks of this component on the real page, asked here directly.
 */
vi.mock('@/features/checkin/RosterList', () => ({
  RosterList: (props: RosterListProps) => {
    live.handed.push(props);
    return null;
  },
}));

vi.mock('@/features/roster/predictiveRoster', async (importOriginal) => {
  const actual = await importOriginal<typeof PredictiveRoster>();
  return {
    ...actual,
    buildRoster: (input: BuildRosterInput) => {
      live.builds.push(input);
      return actual.buildRoster(input);
    },
  };
});

vi.mock('@/services/attendance', () => ({
  checkIn: services.checkIn,
  checkOut: vi.fn(async () => {}),
  swapCheckIn: services.swapCheckIn,
  undoCheckIn: services.undoCheckIn,
  undoCheckOut: vi.fn(async () => {}),
  quickAddAndCheckIn: services.quickAddAndCheckIn,
}));
vi.mock('@/services/events', () => ({ ensureMaterialized: services.ensureMaterialized }));
vi.mock('@/services/skippedNights', () => ({ clearSkippedNight: services.clearSkippedNight }));
// The kiosk line has its own tests (useQuietKiosks.test.tsx); here, no kiosk is quiet.
vi.mock('@/services/kioskPresence', () => ({
  subscribeKioskPresence: () => () => {},
}));
vi.mock('@/services/functions', () => ({ recordVisitorParent: vi.fn(async () => ({ data: null })) }));

/*
 * Reached through `LockedGathering`, which this page imports for a branch none
 * of these tests take. Mocked rather than rendered: an unmocked import loads
 * Firebase and throws on the config, which is how every other component test
 * in this directory handles the same modules.
 */
vi.mock('@/services/users', () => ({
  subscribeUsers: (onChange: (members: never[]) => void) => {
    onChange(live.nothing);
    return () => {};
  },
}));
vi.mock('@/services/accessRequests', () => ({
  subscribeChainRequests: () => () => {},
  askToBeAdded: vi.fn(async () => {}),
  clearAccessRequest: vi.fn(async () => {}),
  isOutstanding: () => true,
  ACCESS_REQUEST_LIFE_MS: 7 * 86_400_000,
}));

const FRIDAY = makeEvent({ id: 'friday-2026-02-13', seriesId: 'friday-fellowship' });
/** A different night, for the one render that holds the new id and the old records. */
const SATURDAY = makeEvent({
  id: 'saturday-2026-02-14',
  title: 'Saturday Serve',
  seriesId: 'saturday-serve',
  startAt: new Date('2026-02-14T09:00:00'),
  endAt: new Date('2026-02-14T12:00:00'),
});

const ADA = makeStudent({ id: 'ada', firstName: 'Ada', lastName: 'Byron' });
const GRACE = makeStudent({ id: 'grace', firstName: 'Grace', lastName: 'Hopper' });
const STUDENTS = [ADA, GRACE];
const SETTINGS = makeSettings();

const data = {
  students: STUDENTS,
  settings: SETTINGS,
  loading: false,
  rosterError: null,
  rosterBackends: live.nothing,
  rosterLoading: false,
  refreshRoster: () => {},
  canWork: () => true,
  // What they are here; a viewer is one everywhere in these tests.
  canOn: () => auth.profile?.role !== 'viewer',
} as unknown as DataContextValue;

const auth = {
  user: { uid: 'counselor-1' },
  profile: null,
  can: () => true,
} as unknown as AuthContextValue;

const toast = {
  toasts: live.nothing,
  show: () => {},
  dismiss: () => {},
} as unknown as ToastContextValue;

/** The props `RosterList` was handed most recently. */
function handed(): RosterListProps {
  const last = live.handed.at(-1);
  if (!last) throw new Error('the roster never rendered');
  return last;
}

function open(event: TallyEvent = FRIDAY, attendance: AttendanceRecord[] = [], state?: unknown) {
  live.event.publish(event);
  live.attendance.publish(attendance);
  live.handed.length = 0;
  live.builds.length = 0;
  render(
    <MemoryRouter initialEntries={[{ pathname: '/', state }]}>
      <Shell />
    </MemoryRouter>,
  );
}

/** The phone's top bar, and the page under it. */
function Shell() {
  const [slot, setSlot] = useState<HTMLElement | null>(null);
  const bar = useMemo(() => ({ slot, holdError: holdsError }), [slot]);
  return (
    <>
      <div data-testid="bar" ref={setSlot} />
      <main>
        <AppBarContext value={bar}>
          <CheckInPage />
        </AppBarContext>
      </main>
    </>
  );
}
const holdsError = vi.fn();
const bar = () => within(screen.getByTestId('bar'));

/** The search field, which is the whole of the keystroke path on this page. */
const searchBox = () => screen.getByLabelText('Search students by name');

beforeEach(() => {
  live.event.publish(null);
  live.attendance.publish([]);
  live.handed.length = 0;
  live.headers.length = 0;
  live.builds.length = 0;
  live.now = null;
  live.attendanceError = null;
  live.fromArchive = false;
  live.history = { events: live.nothing, snapshots: live.nothing };
  services.checkIn.mockClear();
  services.swapCheckIn.mockClear();
  services.undoCheckIn.mockClear();
  services.checkIn.mockImplementation(async () => {});
  services.ensureMaterialized.mockImplementation(async () => {});
  services.ensureMaterialized.mockClear();
  services.clearSkippedNight.mockClear();
  services.quickAddAndCheckIn.mockClear();
  auth.profile = null;
  auth.can = () => true;
});

/**
 * Both rows and list are wrapped in `memo`, and `memo` compares callback
 * identity before it compares anything else — so a handler rebuilt for a
 * reason that has nothing to do with a row repaints every row on the screen.
 * Five hundred of them, to turn one green, or to narrow a list by one letter.
 */
describe('the callbacks the roster is handed', () => {
  it('survive a keystroke', async () => {
    const user = userEvent.setup();
    open();
    const before = handed();

    await user.type(searchBox(), 'a');

    const after = handed();
    // The page really did work: a new render, and a roster narrowed to the
    // query. Without this the identity assertions below would be vacuous.
    expect(after).not.toBe(before);
    expect(after.entries).not.toBe(before.entries);

    expect(after.onPress).toBe(before.onPress);
    expect(after.onUndo).toBe(before.onUndo);
    expect(after.onCheckOut).toBe(before.onCheckOut);
    expect(after.onUndoCheckOut).toBe(before.onUndoCheckOut);
    // All six, not only the four a tap goes through. `onSwap` is forwarded to
    // every row, so a future edit that made it depend on the query — "only
    // offer Wrong person when the list is not filtered" is the plausible one —
    // would reinstate exactly the repaint these tests exist to prevent.
    expect(after.onSwap).toBe(before.onSwap);
    expect(after.onLeave).toBe(before.onLeave);
  });

  it('survive a record landing on the attendance stream', () => {
    open();
    const before = handed();

    // The other counselor's phone, or the echo of this one's own tap: either
    // way the register grows underneath a screen that must not rebuild its
    // handlers for it.
    act(() => {
      live.attendance.publish([makeAttendance({ studentId: 'ada', eventId: FRIDAY.id })]);
    });

    const after = handed();
    expect(after.entries).not.toBe(before.entries);

    expect(after.onPress).toBe(before.onPress);
    expect(after.onUndo).toBe(before.onUndo);
    expect(after.onCheckOut).toBe(before.onCheckOut);
    expect(after.onUndoCheckOut).toBe(before.onUndoCheckOut);
    expect(after.onSwap).toBe(before.onSwap);
    expect(after.onLeave).toBe(before.onLeave);
  });
});

describe('a calendar re-read around the same night', () => {
  it('rebuilds nothing, until something about this night has changed', () => {
    open();
    const before = handed();
    const built = live.builds.length;

    // What every document written anywhere on the calendar does to this one.
    act(() => live.event.publish(structuredClone(FRIDAY)));
    expect(live.builds.length).toBe(built);
    expect(handed().onPress).toBe(before.onPress);
    expect(handed().onUndo).toBe(before.onUndo);

    act(() => live.event.publish({ ...FRIDAY, updatedAt: new Date('2026-02-13T19:00:00') }));
    expect(live.builds.length).toBe(built + 1);
    expect(live.builds.at(-1)?.event.updatedAt).toEqual(new Date('2026-02-13T19:00:00'));
  });
});

describe('the callbacks the roster is handed while a check-in is moved', () => {
  it('survive a record landing on the attendance stream', () => {
    const wrong = makeAttendance({ studentId: 'ada', eventId: FRIDAY.id });
    open(FRIDAY, [wrong]);
    act(() => handed().onSwap?.(handed().entries.find((row) => row.student.id === 'ada')!));
    const before = handed();
    expect(before.mode).toBe('swap');

    act(() => {
      live.attendance.publish([
        { ...wrong },
        makeAttendance({ studentId: 'grace', eventId: FRIDAY.id }),
      ]);
    });

    const after = handed();
    expect(after.entries).not.toBe(before.entries);
    expect(after.mode).toBe('swap');
    expect(after.onPress).toBe(before.onPress);
  });
});

/**
 * `EventHeader` is memoised so that typing does not repaint it, and a shallow
 * compare is only as good as the least steady prop it is given.
 */
describe('the header above the search box', () => {
  it('is handed nothing new by a keystroke', async () => {
    const user = userEvent.setup();
    open(FRIDAY, [makeAttendance({ studentId: 'ada', eventId: FRIDAY.id })]);
    const before = live.headers.at(-1)!;
    const renders = live.headers.length;

    await user.type(searchBox(), 'gr');

    expect(live.headers.length).toBeGreaterThan(renders);
    const after = live.headers.at(-1)!;
    for (const key of Object.keys(after) as (keyof EventHeaderProps)[]) {
      expect(after[key], key).toBe(before[key]);
    }
  });

  it('is handed a new gender count when somebody arrives', () => {
    open();
    expect(live.headers.at(-1)?.genderSum).toEqual({ male: 0, female: 0, unset: 0 });

    act(() => {
      live.attendance.publish([makeAttendance({ studentId: 'ada', eventId: FRIDAY.id })]);
    });
    expect(live.headers.at(-1)?.genderSum).toEqual({ male: 0, female: 0, unset: 1 });
  });
});

describe('the roster', () => {
  it('is rebuilt once for a check-in, not twice', async () => {
    open();
    const entry = handed().entries.find((row) => row.student.id === 'ada');
    expect(entry).toBeDefined();

    // The write echoes back through the listener, which is what a real tap
    // looks like from this page's side of Firestore.
    services.checkIn.mockImplementation(async () => {
      live.attendance.publish([makeAttendance({ studentId: 'ada', eventId: FRIDAY.id })]);
    });

    const built = live.builds.length;
    await act(async () => {
      handed().onPress(entry!);
    });

    /*
     * One. The pinned ids are derived during the render the record arrives in,
     * so the tap costs a single pass over the roster. Held in state behind an
     * effect they cost two — the stream lands and the list is built, then the
     * effect sets the pinned set and the whole thing is built again — which on
     * five hundred students is the difference between a row turning green and
     * a screen that hitches.
     */
    expect(live.builds.length).toBe(built + 1);
  });

  it('does not carry one night\'s pinned students onto the next', () => {
    open(FRIDAY, [makeAttendance({ studentId: 'ada', eventId: FRIDAY.id })]);
    expect(live.builds.at(-1)?.pinned).toContain('ada');

    /*
     * The one render this is about. `event` and `attendance` do not change in
     * the same commit — the new night is in hand a beat before its listener
     * has said anything — so for exactly one pass the page holds Saturday and
     * Friday's records. The first roster of the new night must not be built
     * with the last night's pinned set.
     */
    const beforeTheSwitch = live.builds.length;
    act(() => {
      live.event.publish(SATURDAY);
    });

    /*
     * Every pass, not merely the last one. Cleared in an effect instead, the
     * old set survives exactly one render — and that render is the one that
     * builds the new night's first roster, which is the one a counselor sees.
     */
    const afterTheSwitch = live.builds.slice(beforeTheSwitch);
    expect(afterTheSwitch.length).toBeGreaterThan(0);
    for (const build of afterTheSwitch) {
      expect([...build.pinned!]).toEqual([]);
    }
  });
});

/**
 * A room that hands children back, with regulars to expect.
 *
 * It used to spend its whole filter row on the room and hide the prediction,
 * so a weekly kids' room bound to a lobby kiosk never showed its regulars on
 * this screen at all.
 */
describe('a gathering that tracks check-out', () => {
  const KIDS = makeEvent({ id: 'kids-2026-02-13', seriesId: 'kids', requiresCheckOut: true });

  function withRegulars() {
    // Ada came to all three past Sundays; Grace never has.
    const past = makeWeeklyEvents({ count: 3, seriesId: 'kids', title: 'Kids' });
    live.history = {
      events: past,
      snapshots: past.map((event) => makeSnapshot(event, ['ada'])),
    };
  }

  /** Every list the latest render handed down, by title. */
  function lists(): Map<string, RosterListProps> {
    const lastBuild = live.handed.length;
    const recent = live.handed.slice(Math.max(0, lastBuild - 2));
    return new Map(recent.map((props) => [props.title, props]));
  }

  it('offers the Regulars tab beside In room and Checked out', () => {
    withRegulars();
    open(KIDS);

    // The row is drawn twice — the phone's and the laptop's — and CSS shows one.
    for (const name of [
      'Show likely regulars only',
      'Show students still in the room',
      'Show students who have been checked out',
    ]) {
      expect(screen.getAllByRole('button', { name })).toHaveLength(2);
    }
  });

  it('lists the regulars not here yet under In room, and holds one checked in from there', async () => {
    withRegulars();
    open(KIDS);

    const expected = lists().get('Regulars not here yet');
    expect(expected?.entries.map((row) => row.student.id)).toEqual(['ada']);
    expect(expected?.count).toBe(1);

    services.checkIn.mockImplementation(async () => {
      live.attendance.publish([makeAttendance({ studentId: 'ada', eventId: KIDS.id })]);
    });
    await act(async () => {
      expected!.onPress(expected!.entries[0]!);
    });

    expect(services.checkIn).toHaveBeenCalledTimes(1);
    const after = lists();
    // Green where the thumb was, counted as arrived, and not in In room twice.
    const stillThere = after.get('Regulars not here yet');
    expect(stillThere?.entries.map((row) => row.student.id)).toEqual(['ada']);
    expect(stillThere?.entries[0]!.attendance).not.toBeNull();
    expect(stillThere?.count).toBe(0);
    expect(after.get('In room')?.entries).toEqual([]);
    // …but she is in the room, and the room's heading says so.
    expect(after.get('In room')?.count).toBe(1);
  });

  it('draws no second list without a prediction', () => {
    open(KIDS);

    expect(lists().has('Regulars not here yet')).toBe(false);
    expect(screen.queryByRole('button', { name: 'Show likely regulars only' })).toBeNull();
  });
});

/*
 * The numbers over the list, which a counselor counts heads against.
 *
 * Regulars used to print how many the prediction expected while the list under
 * it also held whoever else had walked in, so one visitor was enough for the
 * tab, the heading and the head count to say three different things.
 */
describe('the tabs', () => {
  beforeEach(() => {
    // Ada is a regular; Grace has never been.
    const past = makeWeeklyEvents({ count: 3, seriesId: 'friday-fellowship' });
    live.history = {
      events: past,
      snapshots: past.map((event) => makeSnapshot(event, ['ada'])),
    };
  });
  const here = (studentId: string) => makeAttendance({ studentId, eventId: FRIDAY.id });
  const named = (title: string) => live.handed.filter((list) => list.title === title).at(-1);
  const listed = () =>
    live.handed
      .filter((list) => list.title !== 'Just added')
      .at(-1)!
      .entries.map((entry) => entry.student.id);
  const justAdded = () => named('Just added')?.entries.map((entry) => entry.student.id);
  /** Drawn once for a phone and once for a laptop; only one is ever visible. */
  const tab = (name: string) => screen.getAllByRole('button', { name })[0]!;
  const REGULARS = 'Show likely regulars only';
  const TO_COME = 'Show who is still to come';
  const HERE = 'Show checked-in students only';

  it('count rows, so the first is the other two added up, visitors included', () => {
    open(FRIDAY, [here('grace')]);

    expect(tab(REGULARS)).toHaveTextContent('Regulars2');
    expect(tab(TO_COME)).toHaveTextContent('To come1');
    expect(tab(HERE)).toHaveTextContent('Here1');
    expect(handed().entries).toHaveLength(2);
  });

  it('name the list, so it is not named twice', async () => {
    const user = userEvent.setup();
    open();
    expect(handed()).toMatchObject({ title: 'Regulars', showTitle: false });

    // A list no tab names says what it is itself.
    await user.type(searchBox(), 'gra');
    expect(handed()).toMatchObject({ title: 'Results', showTitle: true });
  });

  it('list who is still to come, and hold a row that goes green on it', async () => {
    const user = userEvent.setup();
    data.students = [...STUDENTS, makeStudent({ id: 'zoe', firstName: 'Zoe', lastName: 'Abel' })];
    live.history.snapshots = live.history.events.map((event) => makeSnapshot(event, ['ada', 'zoe']));
    open(FRIDAY, [here('zoe')]);
    await user.click(tab(TO_COME));
    expect(listed()).toEqual(['ada']);

    // By either phone: a row that left would move the next one under a thumb.
    act(() => live.attendance.publish([here('zoe'), here('ada')]));
    expect(listed()).toEqual(['ada']);
    expect(handed().count).toBe(0);
    expect(tab(TO_COME)).toHaveTextContent('To come0');

    // Somebody undone belongs on the list again, and does not push into it.
    act(() => live.attendance.publish([here('ada')]));
    expect(listed()).toEqual(['ada']);
    expect(justAdded()).toEqual(['zoe']);
    act(() => live.attendance.publish([here('ada'), here('zoe')]));
    expect(listed()).toEqual(['ada']);
    expect(justAdded()).toEqual(['zoe']);

    // Another tab and back is what tidies the list.
    await user.click(tab(HERE));
    await user.click(tab(TO_COME));
    expect(listed()).toEqual([]);
    data.students = STUDENTS;
  });

  it('put a visitor under the list, and file them when a tab is pressed', async () => {
    const user = userEvent.setup();
    open();
    expect(listed()).toEqual(['ada']);

    act(() => live.attendance.publish([here('grace')]));
    expect(listed()).toEqual(['ada']);
    expect(justAdded()).toEqual(['grace']);
    expect(named('Just added')).toMatchObject({ downward: false });
    expect(tab(REGULARS)).toHaveTextContent('Regulars2');

    // The tab that is already open counts as asking.
    live.handed.length = 0;
    await user.click(tab(REGULARS));
    expect(listed()).toEqual(['ada', 'grace']);
    expect(justAdded()).toBeUndefined();
  });

  it('fill Here from empty as one list, in the order people came', async () => {
    const user = userEvent.setup();
    open();
    await user.click(tab(HERE));
    live.handed.length = 0;
    act(() => live.attendance.publish([here('grace')]));
    act(() => live.attendance.publish([here('grace'), here('ada')]));
    expect(listed()).toEqual(['grace', 'ada']);
    expect(handed()).toMatchObject({ title: 'Checked in', downward: false });
  });

  it('lead out of a search, which is on none of them', async () => {
    const user = userEvent.setup();
    open();
    await user.type(searchBox(), 'gra');
    expect(listed()).toEqual(['grace']);
    expect(tab(REGULARS)).toHaveAttribute('aria-pressed', 'false');

    await user.click(tab(REGULARS));
    expect(searchBox()).toHaveValue('');
    expect(listed()).toEqual(['ada']);
    expect(tab(REGULARS)).toHaveAttribute('aria-pressed', 'true');
  });

  it('do not ask who is to come on a night nobody is expected yet', () => {
    live.history = { events: live.nothing, snapshots: live.nothing };
    open();

    expect(tab('Show this gathering’s whole roster')).toHaveTextContent('Roster2');
    expect(screen.queryByRole('button', { name: TO_COME })).toBeNull();
  });
});

describe('quick add', () => {
  it('is not in the document until somebody asks for it', async () => {
    const user = userEvent.setup();
    open();

    // Mounted shut, this dialog was a reconciliation of the whole visitor form
    // on every keystroke — it and the search box share a parent.
    expect(document.querySelector('dialog')).toBeNull();

    await user.click(screen.getByRole('button', { name: 'Quick add a visitor' }));

    expect(document.querySelector('dialog')).not.toBeNull();
    expect(screen.getByLabelText(/^first name/i)).toBeInTheDocument();
  });
});

/**
 * A viewer's register: the same screen, read. The rules refuse every write a
 * viewer could make; this is the screen not offering one.
 */
describe('a viewer', () => {
  function asViewer() {
    auth.profile = { role: 'viewer', active: true } as UserProfile;
    auth.can = (required: Role) => required === 'viewer';
  }

  it('hands the roster over read-only, with the profile still one tap away', () => {
    asViewer();
    open();

    expect(handed().readOnly).toBe(true);
    expect(handed().canOpenProfile).toBe(true);
  });

  it('checks nobody in when a row is pressed', async () => {
    asViewer();
    open();

    const ada = handed().entries.find((row) => row.student.id === 'ada')!;
    await act(async () => {
      handed().onPress(ada);
    });

    expect(services.checkIn).not.toHaveBeenCalled();
  });

  it('offers no quick add, and brings no gathering into existence', () => {
    asViewer();
    // Tonight's projection, with its window open: a counselor opening this
    // would materialise it.
    live.now = new Date('2026-02-13T19:30:00');
    open({ ...FRIDAY, materialized: false });

    expect(screen.queryByRole('button', { name: 'Quick add a visitor' })).not.toBeInTheDocument();
    expect(services.ensureMaterialized).not.toHaveBeenCalled();
  });
});

/**
 * Every write on a gathering from an earlier day asks first.
 *
 * Friday the 13th, looked at from the Friday after — the night a counselor
 * lands on by picking the wrong row, and forty taps into the wrong register is
 * the worst thing this screen can do.
 */
describe('a past gathering', () => {
  const NEXT_FRIDAY = new Date('2026-02-20T19:30:00');

  function adaRow(): Parameters<RosterListProps['onPress']>[0] {
    const entry = handed().entries.find((row) => row.student.id === 'ada');
    if (!entry) throw new Error('Ada is not on the roster');
    return entry;
  }

  it('asks before a check-in, and writes it once confirmed', async () => {
    const user = userEvent.setup();
    live.now = NEXT_FRIDAY;
    open();

    await act(async () => {
      handed().onPress(adaRow());
    });

    expect(services.checkIn).not.toHaveBeenCalled();
    expect(
      screen.getByRole('heading', { name: 'Check Ada Byron in to a past gathering?' }),
    ).toBeInTheDocument();
    // The confirm is where the caret is, so Enter answers it on a laptop.
    expect(screen.getByRole('button', { name: 'Check in' })).toHaveFocus();

    await user.click(screen.getByRole('button', { name: 'Check in' }));

    expect(services.checkIn).toHaveBeenCalledTimes(1);
    expect(document.querySelector('dialog')).toBeNull();
  });

  it('writes nothing when the question is cancelled', async () => {
    const user = userEvent.setup();
    live.now = NEXT_FRIDAY;
    open();

    await act(async () => {
      handed().onPress(adaRow());
    });
    await user.click(screen.getByRole('button', { name: 'Cancel' }));

    expect(services.checkIn).not.toHaveBeenCalled();
    expect(document.querySelector('dialog')).toBeNull();
  });

  it('takes the move question down when the other phone undoes the check-in', async () => {
    const user = userEvent.setup();
    live.now = NEXT_FRIDAY;
    open(FRIDAY, [makeAttendance({ studentId: 'ada', eventId: FRIDAY.id })]);

    await act(async () => {
      handed().onSwap?.(adaRow());
    });
    // The right name, found the way a counselor finds it.
    await user.type(searchBox(), 'Grace');
    const grace = handed().entries.find((row) => row.student.id === 'grace');
    if (!grace) throw new Error('Grace is not on the roster');
    await act(async () => {
      handed().onPress(grace);
    });
    expect(
      screen.getByRole('heading', { name: 'Move a past check-in from Ada Byron to Grace Hopper?' }),
    ).toBeInTheDocument();

    // The other counselor undoes Ada while the question is up. Confirming it
    // would have moved a record that no longer exists — which creates one.
    await act(async () => {
      live.attendance.publish([]);
    });

    expect(document.querySelector('dialog')).toBeNull();
    expect(services.swapCheckIn).not.toHaveBeenCalled();
  });

  it('asks before an undo, too', async () => {
    const user = userEvent.setup();
    live.now = NEXT_FRIDAY;
    open(FRIDAY, [makeAttendance({ studentId: 'ada', eventId: FRIDAY.id })]);

    await act(async () => {
      handed().onUndo?.(adaRow());
    });

    expect(services.undoCheckIn).not.toHaveBeenCalled();
    await user.click(screen.getByRole('button', { name: 'Remove' }));
    expect(services.undoCheckIn).toHaveBeenCalledWith(FRIDAY.id, 'ada');
  });

  it('does not ask on the night itself', async () => {
    open();

    await act(async () => {
      handed().onPress(adaRow());
    });

    expect(document.querySelector('dialog')).toBeNull();
    expect(services.checkIn).toHaveBeenCalledTimes(1);
  });

  it('asks before a quick-added visitor is written, too', async () => {
    // The one write that also creates a student. It is a deliberate form
    // rather than a mis-tap, but it is still a record on last Friday's
    // register, and that is exactly what the question exists to stop.
    const user = userEvent.setup();
    live.now = NEXT_FRIDAY;
    open();

    await user.click(screen.getByRole('button', { name: 'Quick add a visitor' }));
    await user.type(screen.getByLabelText(/^first name/i), 'Robin');
    await user.type(screen.getByLabelText(/^last name/i), 'Fields');
    await user.click(screen.getByRole('button', { name: 'Save & check in' }));

    expect(services.quickAddAndCheckIn).not.toHaveBeenCalled();
    expect(
      screen.getByRole('heading', { name: 'Check Robin Fields in to a past gathering?' }),
    ).toBeInTheDocument();
    // The form waits behind the question with the name still in it, so a
    // "no" costs nothing typed.
    expect(screen.getByLabelText(/^first name/i)).toHaveValue('Robin');

    await user.click(screen.getByRole('button', { name: 'Check in' }));

    expect(services.quickAddAndCheckIn).toHaveBeenCalledTimes(1);
    expect(services.quickAddAndCheckIn).toHaveBeenCalledWith(
      expect.objectContaining({
        draft: expect.objectContaining({ firstName: 'Robin', lastName: 'Fields' }),
        event: expect.objectContaining({ id: FRIDAY.id }),
      }),
    );
    expect(document.querySelector('dialog')).toBeNull();
  });

  it('leaves the skipped-night entry alone when a quick-added visitor is refused', async () => {
    const user = userEvent.setup();
    services.quickAddAndCheckIn.mockImplementationOnce(async () => {
      throw new Error('refused');
    });
    live.now = NEXT_FRIDAY;
    open();

    await user.click(screen.getByRole('button', { name: 'Quick add a visitor' }));
    await user.type(screen.getByLabelText(/^first name/i), 'Robin');
    await user.type(screen.getByLabelText(/^last name/i), 'Fields');
    await user.click(screen.getByRole('button', { name: 'Save & check in' }));
    await user.click(screen.getByRole('button', { name: 'Check in' }));

    expect(services.quickAddAndCheckIn).toHaveBeenCalledTimes(1);
    expect(services.clearSkippedNight).not.toHaveBeenCalled();
  });

  /*
   * A finished night with nobody in it is written down as skipped, and every
   * profile reads it from that one entry. Back-filling the register has to
   * remove the entry — but only a write that landed has proved the night
   * happened. Nothing ever puts the entry back: a night missing from it is
   * read as held, so removing it for a tap that failed turns a night nobody
   * attended into an absence for every student, with no screen to repair it.
   */
  it('clears the skipped-night entry once a confirmed check-in lands', async () => {
    const user = userEvent.setup();
    live.now = NEXT_FRIDAY;
    open();

    await act(async () => {
      handed().onPress(adaRow());
    });
    await user.click(screen.getByRole('button', { name: 'Check in' }));

    await waitFor(() =>
      expect(services.clearSkippedNight).toHaveBeenCalledWith('friday-fellowship', FRIDAY.id),
    );
  });

  it('leaves the skipped-night entry alone when the write is refused', async () => {
    const user = userEvent.setup();
    live.now = NEXT_FRIDAY;
    services.checkIn.mockImplementation(async () => {
      throw new Error('refused');
    });
    open();

    await act(async () => {
      handed().onPress(adaRow());
    });
    await user.click(screen.getByRole('button', { name: 'Check in' }));

    // The failure has been announced, so the write has run its whole course.
    expect(await screen.findByText('Couldn’t check in Ada Byron. Try again.')).toBeInTheDocument();
    expect(services.checkIn).toHaveBeenCalledTimes(1);
    expect(services.clearSkippedNight).not.toHaveBeenCalled();
  });

  it('leaves the skipped-night entry alone when the gathering could not be materialized', async () => {
    // The commoner refusal: a projected past night offline. The callable
    // rejects before the check-in is even attempted, while the entry's own
    // removal would have queued and landed later.
    const user = userEvent.setup();
    live.now = NEXT_FRIDAY;
    services.ensureMaterialized.mockImplementation(async () => {
      throw new Error('offline');
    });
    open();

    await act(async () => {
      handed().onPress(adaRow());
    });
    await user.click(screen.getByRole('button', { name: 'Check in' }));

    expect(await screen.findByText('Couldn’t check in Ada Byron. Try again.')).toBeInTheDocument();
    expect(services.checkIn).not.toHaveBeenCalled();
    expect(services.clearSkippedNight).not.toHaveBeenCalled();
  });
});

/*
 * A line that appears above the list moves every name on it. What the page has
 * to say unasked goes in the bar, which is as tall with it as without.
 */
describe('what the page says without being asked', () => {
  const here = () => makeAttendance({ studentId: 'ada', eventId: FRIDAY.id });
  /** The page round the list, but for the search box's words and the button beside it. */
  const page = () =>
    screen
      .getByRole('main')
      .innerHTML.replace(/placeholder="[^"]*"/g, '')
      .replace(/<button type="button" aria-label="Quick add.*?<\/button>/, '');

  it('puts moving a check-in in the bar, and nothing on the page', async () => {
    open(FRIDAY, [here()]);
    const before = page();
    const row = handed().entries.find((entry) => entry.student.id === 'ada')!;

    act(() => handed().onSwap!(row));
    expect(bar().getByText('Who should this be?')).toBeVisible();
    expect(handed().mode).toBe('swap');
    expect(page()).toBe(before);
    // Typing the right name is what comes next.
    expect(searchBox()).toHaveFocus();

    await userEvent.click(bar().getByRole('button', { name: 'Cancel' }));
    expect(bar().queryByRole('status')).toBeNull();
    expect(handed().mode).toBe('checkin');
    expect(page()).toBe(before);
  });

  it('changes the hint over the list while a check-in is moved, and adds none', () => {
    open(FRIDAY, [here()], { focus: 'checkedIn' });
    expect(handed().description).toBe('tap the check mark to undo');
    act(() => handed().onSwap!(handed().entries[0]!));
    expect(handed().description).toBe('tap the right student');
  });

  it('says in the bar that check-ins keep being refused, on the third', async () => {
    const said = vi.spyOn(toast, 'show');
    services.checkIn.mockImplementation(async () => {
      throw Object.assign(new Error('no'), { code: 'permission-denied' });
    });
    open();
    const before = page();
    const row = () => handed().entries.find((entry) => entry.student.id === 'ada')!;
    for (let tap = 1; tap <= 3; tap += 1) {
      expect(bar().queryByRole('status')).toBeNull();
      await act(async () => handed().onPress(row()));
    }

    expect(bar().getByRole('status')).toHaveTextContent(/can’t check students in here/);
    // Each of them as it happened as well, for somebody not looking at the bar.
    expect(said).toHaveBeenCalledTimes(3);
    expect(page().replace('Couldn’t check in Ada Byron. Try again.', '')).toBe(before);
    said.mockRestore();
  });

  describe('after refusals', () => {
    const refuse = async () => {
      throw Object.assign(new Error('no'), { code: 'permission-denied' });
    };
    const land = async () => {};
    const tap = async (answer: () => Promise<void>) => {
      services.checkIn.mockImplementation(answer);
      const row = handed().entries.find((entry) => entry.student.id === 'ada')!;
      await act(async () => handed().onPress(row));
    };

    it('stops saying so once a check-in lands', async () => {
      open();
      for (let refused = 0; refused < 3; refused += 1) await tap(refuse);
      expect(bar().getByRole('status')).toHaveTextContent(/can’t check students in here/);

      // Somebody added them, and the next tap works.
      await tap(land);
      expect(bar().queryByRole('status')).toBeNull();
    });

    it('counts a visitor it refused to add', async () => {
      const user = userEvent.setup();
      open();
      await tap(refuse);
      await tap(refuse);
      services.quickAddAndCheckIn.mockImplementationOnce(refuse as () => Promise<never>);
      await user.click(screen.getByRole('button', { name: 'Quick add a visitor' }));
      await user.type(screen.getByLabelText(/^first name/i), 'Robin');
      await user.type(screen.getByLabelText(/^last name/i), 'Fields');
      await user.click(screen.getByRole('button', { name: 'Save & check in' }));
      expect(bar().getByRole('status')).toHaveTextContent(/can’t check students in here/);
    });

    it('does not add up refusals with check-ins landing between them', async () => {
      open();
      await tap(refuse);
      await tap(refuse);
      await tap(land);
      await tap(refuse);
      expect(bar().queryByRole('status')).toBeNull();
    });
  });

  it('puts a dead attendance read in the bar while there are names to keep still', () => {
    live.attendanceError = 'Could not load check-ins.';
    open();
    expect(bar().getByRole('status')).toHaveTextContent('Could not load check-ins.');
    expect(screen.queryByRole('alert')).toBeNull();
    expect(holdsError).toHaveBeenLastCalledWith(true);
  });

  it('explains an empty screen on the screen', () => {
    data.students = [];
    live.attendanceError = 'Could not load check-ins.';
    open();
    expect(bar().queryByRole('status')).toBeNull();
    expect(screen.getByRole('alert')).toHaveTextContent('Could not load check-ins.');
    data.students = STUDENTS;
  });
});

describe('a night from before the loaded calendar', () => {
  afterEach(() => {
    data.canWork = () => true;
    data.access = new Map();
  });

  it('is the locked page for somebody who is not on the gathering', () => {
    live.fromArchive = true;
    data.canWork = () => false;
    data.access = new Map();
    open(FRIDAY);

    expect(screen.getByText('Only people added to this gathering can take attendance for it.', { exact: false })).toBeInTheDocument();
    // Its register was never read, so there is nothing to say about who came.
    expect(screen.queryByText('Nobody was checked in')).not.toBeInTheDocument();
  });
});

describe('coming back from a profile', () => {
  it('hands each row the filter on screen, to be given back', () => {
    open();
    expect(handed().profileRestore).toEqual({ focus: live.builds.at(-1)?.filters?.focus });
  });

  it('opens on the filter the profile handed back', () => {
    open(FRIDAY, [], { focus: 'checkedIn' });
    expect(live.builds.at(-1)?.filters?.focus).toBe('checkedIn');
    expect(handed().profileRestore).toEqual({ focus: 'checkedIn' });
  });

  it('ignores a filter it does not have', () => {
    open(FRIDAY, [], { focus: 'nonsense' });
    expect(live.builds.at(-1)?.filters?.focus).not.toBe('nonsense');
  });
});

describe('a gathering that says which grades it is for', () => {
  const KIDS = makeEvent({
    id: 'kids-2026-02-13',
    title: 'Children’s Friday',
    seriesId: 'kids-friday',
    gradeRange: { from: 0, to: 5, includeNoGrade: false },
  });
  const students = [
    makeStudent({ id: 'ada', firstName: 'Ada', lastName: 'Byron', grade: 3 }),
    makeStudent({ id: 'grace', firstName: 'Grace', lastName: 'Hopper', grade: 10 }),
  ];
  const listed = () => handed().entries.map((entry) => entry.student.id);

  beforeEach(() => {
    data.students = students;
  });
  afterEach(() => {
    data.students = STUDENTS;
  });

  it('opens on those grades and says so', () => {
    open(KIDS);
    expect(listed()).toEqual(['ada']);
    expect(handed().description).toBe('K to 5th, plus anyone who has been here');
  });

  it('reaches the whole church and comes back', async () => {
    const user = userEvent.setup();
    open(KIDS);

    await user.click(screen.getByRole('button', { name: 'Show all 2 students' }));
    expect(listed()).toEqual(['ada', 'grace']);
    expect(screen.queryByRole('button', { name: /^Show all/ })).not.toBeInTheDocument();

    // Drawn once for a phone and once for a laptop; only one is ever visible.
    await user.click(screen.getAllByRole('button', { name: 'Show this gathering’s whole roster' })[0]!);
    expect(listed()).toEqual(['ada']);
  });

  it('does not carry "everyone" to the next gathering', async () => {
    const user = userEvent.setup();
    open(KIDS);
    await user.click(screen.getByRole('button', { name: 'Show all 2 students' }));

    act(() => {
      live.event.publish({ ...KIDS, id: 'kids-sunday', seriesId: 'kids-sunday' });
    });
    expect(listed()).toEqual(['ada']);
  });

  it('checks in somebody outside the grades, found by name', async () => {
    const user = userEvent.setup();
    open(KIDS);
    await user.type(searchBox(), 'Grace');
    expect(listed()).toEqual(['grace']);
  });

  it('steps from who is here, to the gathering, to the church', async () => {
    const user = userEvent.setup();
    open(KIDS, [], { focus: 'checkedIn' });

    await user.click(screen.getByRole('button', { name: 'Show all 1 on this gathering’s list' }));
    expect(listed()).toEqual(['ada']);
    expect(screen.getByRole('button', { name: 'Show all 2 students' })).toBeInTheDocument();
  });

  it('leaves a way out when nobody is in those grades', async () => {
    const user = userEvent.setup();
    open({ ...KIDS, gradeRange: { from: -1, to: -1, includeNoGrade: false } });
    expect(handed().emptyLabel).toBe('Nobody in these grades yet.');

    await user.click(screen.getByRole('button', { name: 'Show all 2 students' }));
    expect(listed()).toEqual(['ada', 'grace']);
  });
});
