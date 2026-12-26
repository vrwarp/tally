/**
 * "Which gathering are you at?"
 *
 * The claim under test is that Tally no longer answers this itself. It used to
 * pick from the clock and open straight into a roster, and the failure that
 * bought — forty students filed against the wrong night, silently — is worse
 * than the tap it saved. So these assert what a counselor is offered: today's
 * gatherings and nothing else, the live one first, and a short catch-up tail
 * that is the only route a counselor has to a Friday nobody took the register
 * for (the Events tab is core-team only).
 *
 * Firestore is mocked at the service boundary: `fetchPastEvents` and
 * `fetchAttendanceByEvent` are the only two calls anything here makes.
 */
import type { ReactNode } from 'react';
import { MemoryRouter } from 'react-router-dom';
import { act, render, screen, within } from '@/test/rtl';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AuthContext, type AuthContextValue } from '@/context/authContext';
import { DataContext, type DataContextValue } from '@/context/dataContext';
import { ChooseEvent } from '@/features/checkin/ChooseEvent';
import { invalidateSnapshotCache } from '@/hooks/useEventSnapshots';
import { makeEvent } from '../../../tests/factories';
import type { TallyEvent } from '@/types';

const fetchPastEvents = vi.fn();
const fetchAttendanceByEvent = vi.fn();

vi.mock('@/services/events', () => ({
  PAST_EVENTS_PAGE_SIZE: 12,
  fetchPastEvents: (...args: unknown[]) => fetchPastEvents(...args),
}));

vi.mock('@/services/attendance', () => ({
  fetchAttendanceByEvent: (...args: unknown[]) => fetchAttendanceByEvent(...args),
}));

// The locked section names who can let you in, which is the only thing on this
// screen that needs the team directory. Nobody here has a name to look up.
vi.mock('@/services/users', () => ({
  subscribeUsers: (next: (value: never[]) => void) => {
    next([]);
    return () => {};
  },
}));

/** Wednesday 29 July 2026, quarter past four in the afternoon. */
const NOW = new Date(2026, 6, 29, 16, 15);

function at(day: number, hour: number, minutes = 0): Date {
  return new Date(2026, 6, day, hour, minutes);
}

/** An event with its check-in window an hour either side, like the house default. */
function event(overrides: Partial<TallyEvent> & { startAt: Date; endAt: Date }): TallyEvent {
  return makeEvent({
    checkInOpensAt: new Date(overrides.startAt.getTime() - 3_600_000),
    checkInClosesAt: new Date(overrides.endAt.getTime() + 3_600_000),
    ...overrides,
  });
}

type Who = 'viewer' | 'counselor' | 'core';

function auth(role: Who): AuthContextValue {
  return {
    status: 'ready',
    stage: null,
    user: null,
    profile: role === 'viewer' ? ({ role: 'viewer', active: true } as never) : null,
    error: null,
    signInWithGoogle: async () => {},
    signOut: async () => {},
    refreshProfile: async () => {},
    clearError: () => {},
    can: (required) =>
      role === 'viewer' ? required === 'viewer' : required === 'counselor' || role === 'core',
  } as AuthContextValue;
}

/**
 * Which gatherings are this counselor's.
 *
 * Everything is, unless a test says otherwise — that is the state Tally ships
 * in, and the thing most of this file is about.
 */
function data(
  role: Who,
  canWork: (event: TallyEvent) => boolean = () => true,
): DataContextValue {
  const canOn = (event: TallyEvent) => role !== 'viewer' && canWork(event);
  return { access: new Map(), students: [], canWork, canOn } as unknown as DataContextValue;
}

function wrap(
  children: ReactNode,
  role: Who,
  canWork?: (event: TallyEvent) => boolean,
) {
  return (
    <AuthContext.Provider value={auth(role)}>
      <DataContext.Provider value={data(role, canWork)}>
        <MemoryRouter>{children}</MemoryRouter>
      </DataContext.Provider>
    </AuthContext.Provider>
  );
}

function show(
  events: readonly TallyEvent[],
  role: Who = 'core',
  canWork?: (event: TallyEvent) => boolean,
) {
  return render(wrap(<ChooseEvent events={events} now={NOW} />, role, canWork));
}

/** The same, at an hour of the caller's choosing — for the night that runs late. */
function showAt(events: readonly TallyEvent[], now: Date, role: Who = 'core') {
  return render(wrap(<ChooseEvent events={events} now={now} />, role));
}

/**
 * Let the catch-up read land.
 *
 * The tail at the bottom reads Firestore on mount, and a test that asserts only
 * on the cards above it would otherwise finish with that read in flight — which
 * React reports as an update outside `act` rather than as a failure, and so
 * hides in the noise.
 */
async function settle() {
  await act(async () => {});
}

/** The hero cards, in the order they are painted. */
function cardLinks() {
  return screen
    .getAllByRole('link')
    .filter((node) => /check-in|attendance/i.test(node.textContent ?? ''));
}

beforeEach(() => {
  invalidateSnapshotCache();
  fetchPastEvents.mockResolvedValue({ events: [], cursor: null, hasMore: false });
  fetchAttendanceByEvent.mockResolvedValue({ byEvent: new Map(), denied: new Set() });
});

afterEach(() => {
  vi.clearAllMocks();
});

/* -------------------------------------------------------------------------- */
/* The choice                                                                  */
/* -------------------------------------------------------------------------- */

describe('choosing a gathering', () => {
  it('offers today’s gathering as a card, icon and description and all', async () => {
    show([
      event({
        id: 'tonight',
        title: 'Friday Fellowship',
        description: 'Games, a talk and pizza.',
        icon: 'groups',
        startAt: at(29, 19),
        endAt: at(29, 21),
      }),
    ]);

    expect(screen.getByText('Friday Fellowship')).toBeInTheDocument();
    expect(screen.getByText('Games, a talk and pizza.')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /friday fellowship/i })).toHaveAttribute(
      'href',
      '/event/tonight',
    );

    await settle();
  });

  it('opens nothing on its own — a live gathering is offered, not entered', async () => {
    // The whole point of the screen. A gathering whose window is open used to
    // be selected silently; now it is a card somebody has to tap.
    show([event({ id: 'live', startAt: at(29, 16), endAt: at(29, 18) })]);

    expect(screen.getByText('Check-in open')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /start check-in/i })).toHaveAttribute(
      'href',
      '/event/live',
    );

    await settle();
  });

  it('says when check-in opens, so nobody has to work it out against a clock', async () => {
    show([event({ startAt: at(29, 19), endAt: at(29, 21) })]);

    expect(screen.getByText(/check-in opens at 6:00 PM/i)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /take attendance/i })).toBeInTheDocument();
    await settle();
  });

  it('puts the gathering that is actually happening first', async () => {
    show([
      event({ id: 'evening', title: 'Evening prayer', startAt: at(29, 19), endAt: at(29, 20) }),
      event({ id: 'now', title: 'Afternoon club', startAt: at(29, 16), endAt: at(29, 18) }),
    ]);

    expect(cardLinks()[0]).toHaveTextContent('Afternoon club');
    await settle();
  });

  it('phrases the heading as a question only when there is a choice to make', async () => {
    const { unmount } = show([event({ startAt: at(29, 19), endAt: at(29, 21) })]);
    expect(screen.getByRole('heading', { name: 'On today' })).toBeInTheDocument();
    await settle();
    unmount();

    show([
      event({ title: 'Morning class', startAt: at(29, 9), endAt: at(29, 11) }),
      event({ title: 'Evening prayer', startAt: at(29, 19), endAt: at(29, 20) }),
    ]);
    expect(screen.getByRole('heading', { name: 'Which gathering?' })).toBeInTheDocument();
    await settle();
  });

  it('keeps a gathering that finished this afternoon on the list', async () => {
    // "Today" is a day, not an instant. A counselor catching up at teatime
    // should find the event they were at three hours ago right here.
    show([event({ id: 'earlier', title: 'Morning class', startAt: at(29, 9), endAt: at(29, 11) })]);

    expect(screen.getByRole('link', { name: /morning class/i })).toHaveAttribute(
      'href',
      '/event/earlier',
    );
    await settle();
  });

  it('keeps a gathering that started before midnight and is still open', async () => {
    /*
     * The lock-in at half eleven, twenty past midnight.
     *
     * By the calendar it began yesterday, so a screen that slices on the day a
     * gathering starts drops it — and the counselor on the door, checking
     * people in right now, gets "Nothing on today" instead of the thing they
     * are standing at. This is also what took CI down: the seed's synthetic
     * live gathering starts half an hour ago, which before half past midnight
     * is yesterday, so every end-to-end run in that window found no card.
     */
    showAt(
      [
        event({
          id: 'lock-in',
          title: 'Fall Lock-In',
          startAt: new Date(2026, 6, 28, 23, 30),
          endAt: new Date(2026, 6, 29, 8, 0),
        }),
      ],
      new Date(2026, 6, 29, 0, 20),
    );

    expect(screen.getByRole('link', { name: /start check-in/i })).toHaveAttribute(
      'href',
      '/event/lock-in',
    );
    expect(screen.queryByText('Nothing on today')).not.toBeInTheDocument();
    await settle();
  });

  it('still drops a gathering that started yesterday and has closed', async () => {
    // The rule is "open", not "recent" — last night's finished Friday belongs
    // in the catch-up tail, not at the top of the screen.
    showAt(
      [
        event({
          id: 'last-night',
          title: 'Friday Fellowship',
          startAt: new Date(2026, 6, 28, 19, 0),
          endAt: new Date(2026, 6, 28, 21, 0),
        }),
      ],
      new Date(2026, 6, 29, 0, 20),
    );

    expect(screen.getByText('Nothing on today')).toBeInTheDocument();
    await settle();
  });

  it('shows nothing from tomorrow, or from next month', async () => {
    show([
      event({ title: 'Sunday School', startAt: at(31, 9, 30), endAt: at(31, 10, 45) }),
      event({ title: 'Winter Retreat', startAt: at(31 + 21, 17), endAt: at(31 + 23, 15) }),
    ]);

    expect(screen.queryByText('Sunday School')).not.toBeInTheDocument();
    expect(screen.queryByText('Winter Retreat')).not.toBeInTheDocument();
    expect(screen.getByText('Nothing on today')).toBeInTheDocument();
    await settle();
  });
});

/* -------------------------------------------------------------------------- */
/* Nothing on                                                                  */
/* -------------------------------------------------------------------------- */

describe('a gathering the counselor is not on', () => {
  /*
   * The whole feature, from the door. `mine` is what they came for; `locked` is
   * demoted below a divider rather than removed, because a counselor at 6:59pm
   * looking at an empty screen concludes the app is broken and files forty
   * check-ins against the wrong thing.
   */
  const FRIDAY = event({
    id: 'friday',
    title: 'Friday Fellowship',
    startAt: at(29, 19),
    endAt: at(29, 21),
  });
  const SUNDAY = event({
    id: 'sunday',
    title: 'Sunday School',
    startAt: at(29, 9),
    endAt: at(29, 10, 30),
  });

  const mineOnly = (e: TallyEvent) => e.id !== 'sunday';

  it('keeps it on the screen, below the divider, and off the cards', async () => {
    show([FRIDAY, SUNDAY], 'counselor', mineOnly);

    // Theirs is still a hero card with a route into the register.
    expect(screen.getByRole('link', { name: /friday fellowship/i })).toBeInTheDocument();

    const notYours = screen.getByRole('region', { name: /not yours/i });
    expect(within(notYours).getByText('Sunday School')).toBeInTheDocument();
    /*
     * Demoted, not hidden — and it goes somewhere. The page it opens is not a
     * refusal but the one screen that can help: who can add you, in full names,
     * and the button that puts your name on their list. It was inert for a
     * round, and on a touch screen a tap with no response is indistinguishable
     * from a tap that missed.
     */
    const row = within(notYours).getByRole('link', { name: /sunday school/i });
    expect(row).toHaveAttribute('href', `/event/${SUNDAY.id}`);

    await settle();
  });

  it('says nothing is *yours*, rather than nothing is on', async () => {
    // The difference between an app that is empty and one that is refusing.
    // A counselor who reads the first goes and asks somebody.
    show([SUNDAY], 'counselor', mineOnly);

    expect(screen.getByText(/nothing you’re on today|nothing you're on today/i)).toBeInTheDocument();
    expect(screen.queryByText(/^nothing on today$/i)).not.toBeInTheDocument();

    await settle();
  });

  it('leaves it out of the picture entirely when nothing is restricted', async () => {
    // The state Tally ships in, and the one that must look exactly like before.
    show([FRIDAY, SUNDAY], 'counselor');

    expect(screen.queryByRole('region', { name: /not yours/i })).not.toBeInTheDocument();
    expect(cardLinks()).toHaveLength(2);

    await settle();
  });
});

describe('when nothing is on', () => {
  it.each(['viewer', 'counselor', 'core'] as const)(
    'does not tell a %s nothing is on when the calendar could not be read',
    async (role) => {
      render(
        <AuthContext.Provider value={auth(role)}>
          <DataContext.Provider
            value={{ ...data(role), streamErrors: { events: 'Could not load events: refused' } }}
          >
            <MemoryRouter>
              <ChooseEvent events={[]} now={NOW} />
            </MemoryRouter>
          </DataContext.Provider>
        </AuthContext.Provider>,
      );

      expect(screen.getByText('Couldn’t load the calendar')).toBeInTheDocument();
      expect(screen.queryByText('Nothing on today')).not.toBeInTheDocument();
      expect(screen.queryByText(/nothing is scheduled/i)).not.toBeInTheDocument();
      await settle();
    },
  );

  it('walks whoever set Tally up through what comes first', async () => {
    show([], 'core');
    await settle();

    const steps = within(screen.getByRole('list', { name: 'Set Tally up' }));
    expect(steps.getAllByRole('link').map((link) => link.getAttribute('href'))).toEqual([
      '/events',
      '/students',
      '/team',
      '/pair-kiosk',
    ]);
  });

  it.each(['viewer', 'counselor'] as const)('offers a %s none of those steps', async (role) => {
    show([], role);
    await settle();

    expect(screen.queryByRole('list', { name: 'Set Tally up' })).not.toBeInTheDocument();
  });

  it('does not take a history it could not read for a new install', async () => {
    fetchPastEvents.mockRejectedValue(new Error('offline'));
    show([], 'core');
    await settle();

    expect(screen.queryByRole('list', { name: 'Set Tally up' })).not.toBeInTheDocument();
    expect(screen.getByRole('link', { name: /go to events/i })).toBeInTheDocument();
  });

  it('points a leader of a ministry between seasons at the calendar', async () => {
    fetchPastEvents.mockResolvedValue({
      events: [event({ startAt: at(1, 19), endAt: at(1, 21) })],
      cursor: null,
      hasMore: false,
    });
    show([], 'core');
    await settle();

    expect(screen.getByText('Nothing on today')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /go to events/i })).toHaveAttribute('href', '/events');
    await settle();
  });

  it('tells a counselor who to ask, since they have no events tab', async () => {
    show([], 'counselor');

    expect(screen.getByText(/ask a leader/i)).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: /go to events/i })).not.toBeInTheDocument();
    await settle();
  });
});

/* -------------------------------------------------------------------------- */
/* Catching up                                                                 */
/* -------------------------------------------------------------------------- */

describe('the catch-up tail', () => {
  it('reads back from midnight, so today is never offered twice', async () => {
    show([event({ startAt: at(29, 9), endAt: at(29, 11) })]);

    await settle();
    expect(fetchPastEvents).toHaveBeenCalledWith(new Date(2026, 6, 29), null, 5);
  });

  it('does not repeat last night’s gathering while it is still open', async () => {
    /*
     * The tail reads back from midnight, so a gathering that began before it is
     * in *both* lists the moment the one above stops slicing by calendar day.
     * Catching up is for gatherings nobody can still be standing at.
     */
    const lockIn = event({
      id: 'lock-in',
      title: 'Fall Lock-In',
      startAt: new Date(2026, 6, 28, 23, 30),
      endAt: new Date(2026, 6, 29, 8, 0),
    });
    fetchPastEvents.mockResolvedValue({ events: [lockIn], cursor: null, hasMore: false });

    showAt([lockIn], new Date(2026, 6, 29, 0, 20));
    await settle();

    expect(screen.getByRole('link', { name: /start check-in/i })).toBeInTheDocument();
    expect(screen.queryByRole('region', { name: /catch up/i })).not.toBeInTheDocument();
  });

  it('offers a short tail with head counts, not the whole history', async () => {
    fetchPastEvents.mockResolvedValue({
      events: [
        event({
          id: 'last-friday',
          title: 'Friday Fellowship',
          startAt: at(24, 19),
          endAt: at(24, 21),
        }),
      ],
      cursor: null,
      hasMore: false,
    });
    fetchAttendanceByEvent.mockResolvedValue({
      byEvent: new Map([
        ['last-friday', { present: new Set(['a', 'b', 'c', 'd']), checkedOut: new Set() }],
      ]),
      denied: new Set(),
    });

    show([]);

    const tail = await screen.findByRole('region', { name: /catch up/i });
    expect(await within(tail).findByText('4')).toBeInTheDocument();
    expect(within(tail).getByText('4 students checked in')).toBeInTheDocument();
    // No paging controls: the full history is the Events tab's job.
    expect(screen.queryByRole('button', { name: /load older/i })).not.toBeInTheDocument();

    /*
     * Straight to the register, still.
     *
     * The same row on the events calendar now goes to the event page instead —
     * a leader paging back through history came to change something about the
     * night, not to take it. Here the errand is the opposite one: the heading
     * above says "Open one of these and add them now", and a counselor who
     * landed on an event page would have to find the button that finally opens
     * the list they were promised.
     */
    expect(within(tail).getByRole('link', { name: /friday fellowship/i })).toHaveAttribute(
      'href',
      '/event/last-friday',
    );
  });

  it('stays out of the way entirely when there is no history', async () => {
    show([event({ startAt: at(29, 19), endAt: at(29, 21) })]);

    await settle();
    expect(screen.queryByRole('region', { name: /catch up/i })).not.toBeInTheDocument();
  });
});

/*
 * A viewer lands on the same question and is offered the same gatherings — as
 * registers to open, not doors to work.
 */
describe('a viewer', () => {
  it('opens a gathering as a register, not a check-in', async () => {
    show(
      [event({ id: 'tonight', title: 'Friday Fellowship', startAt: at(29, 19), endAt: at(29, 21) })],
      'viewer',
    );

    expect(screen.getByText('View attendance')).toBeInTheDocument();
    expect(screen.queryByText('Start check-in')).not.toBeInTheDocument();
    expect(screen.queryByText('Take attendance')).not.toBeInTheDocument();

    await settle();
  });

  it('is not asked to add check-ins to the recent registers', async () => {
    fetchPastEvents.mockResolvedValue({
      events: [
        event({ id: 'last-friday', title: 'Friday Fellowship', startAt: at(24, 19), endAt: at(24, 21) }),
      ],
      cursor: null,
      hasMore: false,
    });

    show([], 'viewer');

    const tail = await screen.findByRole('region', { name: /catch up/i });
    expect(within(tail).getByText('Recent gatherings and how many were checked in.')).toBeInTheDocument();
    expect(within(tail).queryByText(/add them now/)).not.toBeInTheDocument();
  });
});
