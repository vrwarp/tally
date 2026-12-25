/**
 * The events calendar, read from where the leader is standing.
 *
 * The claim is about which band a gathering lands in, and the boundaries are
 * where the bugs are: an event that finished this afternoon is still today's,
 * one that finished yesterday is history, and a retreat four weeks out has to
 * be *somewhere* rather than falling off the end of "next seven days". These
 * assert the bands and their edges; the row and card internals are covered by
 * `ChooseEvent.test.tsx` and the shared `EventHeroCard`.
 *
 * Firestore is mocked at the service boundary. `fetchPastEvents` and
 * `fetchAttendanceByEvent` are the only reads the history band makes; the rest
 * of the screen renders from the `DataContext` these tests supply directly.
 */
import type { ReactNode } from 'react';
import { MemoryRouter } from 'react-router-dom';
import { act, fireEvent, render, screen, within } from '@/test/rtl';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AuthContext, type AuthContextValue } from '@/context/authContext';
import { DataContext, type DataContextValue } from '@/context/dataContext';
import { ToastContext, type ToastContextValue } from '@/context/toastContext';
import { EventsPage } from '@/features/events/EventsPage';
import { invalidateSnapshotCache } from '@/hooks/useEventSnapshots';
import { makeEvent, makeSettings } from '../../../tests/factories';
import type * as NarrowedCount from '@/hooks/useNarrowedCount';
import type { EventAccess, TallyEvent, UserProfile } from '@/types';

const fetchPastEvents = vi.fn();
const fetchAttendanceByEvent = vi.fn();
const setEventStatus = vi.fn();

vi.mock('@/services/events', () => ({
  PAST_EVENTS_PAGE_SIZE: 12,
  fetchPastEvents: (...args: unknown[]) => fetchPastEvents(...args),
  setEventStatus: (...args: unknown[]) => setEventStatus(...args),
}));

vi.mock('@/services/attendance', () => ({
  fetchAttendanceByEvent: (...args: unknown[]) => fetchAttendanceByEvent(...args),
}));

/** Every row ahead asks this once as it is drawn, so it counts the rows drawn. */
const rowDrawn = vi.hoisted(() => vi.fn());
vi.mock('@/hooks/useNarrowedCount', async (importOriginal) => {
  const actual = await importOriginal<typeof NarrowedCount>();
  return {
    useNarrowedCount: (target: TallyEvent) => {
      rowDrawn(target.id);
      return actual.useNarrowedCount(target);
    },
  };
});

// The editor is a modal full of date pickers and its own Firestore writes.
// This screen's job is to open it; what it does then is its own test.
vi.mock('@/features/events/EventEditorModal', () => ({
  EventEditorModal: ({ open }: { open: boolean }) =>
    open ? <div role="dialog" aria-label="Event editor" /> : null,
}));

// Same reasoning: the Check-Ins import modal calls Cloud Functions through the
// Firebase SDK, which cannot even be imported without a config. Its behaviour
// is covered by ImportCheckInsModal.test.tsx.
vi.mock('@/features/events/ImportCheckInsModal', () => ({
  ImportCheckInsModal: ({ open }: { open: boolean }) =>
    open ? <div role="dialog" aria-label="Import from Planning Center" /> : null,
}));

// The not-yours notice names who can let you in, which is the only thing on this
// screen that needs the team directory. The access tests below supply their own
// members through `useTeam`'s subscription.
const teamMembers = vi.fn(() => [] as UserProfile[]);
vi.mock('@/services/users', () => ({
  subscribeUsers: (next: (value: UserProfile[]) => void) => {
    next(teamMembers());
    return () => {};
  },
}));

/** Wednesday 29 July 2026, quarter past four in the afternoon. */
const NOW = new Date(2026, 6, 29, 16, 15);

function at(day: number, hour: number, minutes = 0): Date {
  return new Date(2026, 6, day, hour, minutes);
}

function event(overrides: Partial<TallyEvent> & { startAt: Date; endAt: Date }): TallyEvent {
  return makeEvent({
    checkInOpensAt: new Date(overrides.startAt.getTime() - 3_600_000),
    checkInClosesAt: new Date(overrides.endAt.getTime() + 3_600_000),
    ...overrides,
  });
}

interface ShowOptions {
  series?: DataContextValue['series'];
  access?: DataContextValue['access'];
  /** Which gatherings are this reader's. Everything, unless a test says otherwise. */
  canWork?: DataContextValue['canWork'];
  /** Streams the rules or the network refused. */
  streamErrors?: DataContextValue['streamErrors'];
  /** `can('admin')`, which passes the access gate unconditionally. */
  admin?: boolean;
  /** The reader's language; English unless a test is about another. */
  locale?: 'zh-Hant';
}

function show(events: readonly TallyEvent[], options: ShowOptions = {}) {
  const data: DataContextValue = {
    students: [],
    events: [...events],
    // No series by default: the quick-add card is a separate concern and an
    // empty list keeps these assertions about the bands.
    series: options.series ?? [],
    settings: makeSettings(),
    loading: false,
    error: null,
    rosterLoading: false,
    rosterSettled: true,
    rosterError: null,
    rosterOffline: false,
    rosterFetchedAt: null,
    rosterBackends: [],
    // Nothing restricted, which is the state every screen has to keep working in.
    access: options.access ?? new Map(),
    canWork: options.canWork ?? (() => true),
    streamErrors: options.streamErrors ?? {},
    refreshRoster: async () => {},
    applyRosterPerson: () => {},
    upstreamEdits: [],
  };

  const auth = {
    status: 'ready',
    stage: null,
    user: null,
    profile: null,
    error: null,
    signInWithGoogle: async () => {},
    signOut: async () => {},
    refreshProfile: async () => {},
    clearError: () => {},
    can: (role: string) => (role === 'admin' ? options.admin === true : true),
  } as AuthContextValue;

  const toast: ToastContextValue = { toasts: [], show: vi.fn(), dismiss: vi.fn() };

  const tree: ReactNode = (
    <AuthContext.Provider value={auth}>
      <DataContext.Provider value={data}>
        <ToastContext.Provider value={toast}>
          <MemoryRouter>
            <EventsPage />
          </MemoryRouter>
        </ToastContext.Provider>
      </DataContext.Provider>
    </AuthContext.Provider>
  );

  return render(tree, options.locale ? { locale: options.locale } : undefined);
}

describe('what an admin can see that nobody else needs to', () => {
  const FRIDAY = 'friday-fellowship';

  /*
   * An admin passes every fence, so a narrowed gathering looked exactly like an
   * open one on their calendar — and the one person who can fix a fence was the
   * one person who could not see it. Everybody else already learns it the way
   * the app has always said it, under "Not yours", so the tag is theirs alone.
   */
  it('tags a narrowed gathering with how many people are on it', async () => {
    show(
      [event({ id: 'next-friday', title: 'Friday Fellowship', seriesId: FRIDAY, startAt: at(31, 19), endAt: at(31, 21) })],
      {
        admin: true,
        access: new Map([[FRIDAY, restricted(FRIDAY, ['miriam', 'dana'])]]),
      },
    );
    await settle();

    // A padlock and a count, and nothing to read: this tag is only ever seen
    // by the two or three people per church who set the fences, and they meet
    // it the first time they press Limit.
    expect(screen.getByText('🔐 2')).toBeInTheDocument();
  });

  /*
   * What a trained eye does not need, a screen reader still does — the glyph
   * is `aria-hidden`, so without this sentence the tag would announce as
   * "closed lock, 2" and the count would have no noun.
   */
  it('says the whole sentence to a screen reader', async () => {
    show(
      [event({ id: 'next-friday', title: 'Friday Fellowship', seriesId: FRIDAY, startAt: at(31, 19), endAt: at(31, 21) })],
      {
        admin: true,
        access: new Map([[FRIDAY, restricted(FRIDAY, ['miriam', 'dana'])]]),
      },
    );
    await settle();

    expect(
      screen.getByText('Limited to 2 people — everybody else sees it locked'),
    ).toBeInTheDocument();
  });

  it('says nothing of the kind to anybody else', async () => {
    show(
      [event({ id: 'next-friday', title: 'Friday Fellowship', seriesId: FRIDAY, startAt: at(31, 19), endAt: at(31, 21) })],
      { access: new Map([[FRIDAY, restricted(FRIDAY, ['miriam', 'dana'])]]) },
    );
    await settle();

    expect(screen.queryByText(/^🔐 \d+$/)).not.toBeInTheDocument();
    expect(screen.queryByText(/Limited to/)).not.toBeInTheDocument();
  });

  it('tags nothing on a gathering nobody has narrowed', async () => {
    show([event({ id: 'next-friday', title: 'Friday Fellowship', seriesId: FRIDAY, startAt: at(31, 19), endAt: at(31, 21) })], {
      admin: true,
    });
    await settle();

    expect(screen.queryByText(/^🔐 \d+$/)).not.toBeInTheDocument();
    expect(screen.queryByText(/Limited to/)).not.toBeInTheDocument();
  });
});

/** The `<section>` a heading names, so assertions can be scoped to one band. */
function band(name: RegExp) {
  return screen.getByRole('region', { name });
}

/** Let the first page of history land. See the note in `ChooseEvent.test.tsx`. */
async function settle() {
  await act(async () => {});
}

/** A chain closed to everybody but `members`, as `subscribeEventAccess` hydrates it. */
function restricted(chainKey: string, members: string[] = []): EventAccess {
  return {
    id: chainKey,
    chainKey,
    restricted: true,
    members: new Set(members),
    updatedAt: null,
    updatedBy: '',
  };
}

function profile(id: string, displayName: string, role: UserProfile['role']): UserProfile {
  return {
    id,
    email: `${id}@example.org`,
    displayName,
    role,
    active: true,
  } as UserProfile;
}

beforeEach(() => {
  teamMembers.mockReturnValue([]);
  invalidateSnapshotCache();
  vi.useFakeTimers({ shouldAdvanceTime: true });
  vi.setSystemTime(NOW);
  fetchPastEvents.mockResolvedValue({ events: [], cursor: null, hasMore: false });
  fetchAttendanceByEvent.mockResolvedValue({ byEvent: new Map(), denied: new Set() });
});

afterEach(() => {
  vi.useRealTimers();
  vi.clearAllMocks();
});

/* -------------------------------------------------------------------------- */

describe('a long calendar', () => {
  it('leaves the rows alone on a minute tick and when a dialog opens', async () => {
    show(
      [30, 31].map((day) =>
        event({ id: `night-${day}`, title: 'Friday Fellowship', startAt: at(day, 19), endAt: at(day, 21) }),
      ),
    );
    await settle();
    expect(rowDrawn).toHaveBeenCalled();
    rowDrawn.mockClear();

    await act(async () => vi.advanceTimersByTimeAsync(180_000));
    await act(async () => screen.getByRole('button', { name: 'New event' }).click());

    expect(screen.getByRole('dialog', { name: 'Event editor' })).toBeInTheDocument();
    expect(rowDrawn).not.toHaveBeenCalled();
  });
});

describe('the bands', () => {
  it('leads with today, as a card rather than a row', async () => {
    show([
      event({
        id: 'tonight',
        title: 'Friday Fellowship',
        description: 'Games, a talk and pizza.',
        startAt: at(29, 19),
        endAt: at(29, 21),
      }),
    ]);

    const today = band(/^today$/i);
    expect(within(today).getByText('Friday Fellowship')).toBeInTheDocument();
    // The description only appears on the hero. That is what makes it a hero.
    expect(within(today).getByText('Games, a talk and pizza.')).toBeInTheDocument();
    expect(within(today).getByRole('link', { name: /friday fellowship/i })).toHaveAttribute(
      'href',
      '/events/tonight',
    );

    await settle();
  });

  it('keeps a gathering that finished this afternoon in today', async () => {
    show([event({ title: 'Morning class', startAt: at(29, 9), endAt: at(29, 11) })]);

    expect(within(band(/^today$/i)).getByText('Morning class')).toBeInTheDocument();
    await settle();
  });

  it('keeps a gathering that started before midnight and is still open in today', async () => {
    /*
     * The lock-in at half eleven, twenty past midnight. By the calendar it
     * began yesterday, so it was filed in the history below and the top of
     * the page said nothing was on — while the counselor on the door was
     * checking people into it.
     */
    const lockIn = event({
      id: 'lock-in',
      title: 'Fall Lock-In',
      startAt: new Date(2026, 6, 28, 23, 30),
      endAt: new Date(2026, 6, 29, 8, 0),
    });
    vi.setSystemTime(new Date(2026, 6, 29, 0, 20));
    fetchPastEvents.mockResolvedValue({ events: [lockIn], cursor: null, hasMore: false });
    show([lockIn]);

    expect(within(band(/^today$/i)).getByText('Fall Lock-In')).toBeInTheDocument();
    const past = await screen.findByRole('region', { name: /past gatherings/i });
    expect(within(past).queryByText('Fall Lock-In')).not.toBeInTheDocument();
    await settle();
  });

  it('puts the coming week in the middle band', async () => {
    show([event({ title: 'Sunday School', startAt: at(31, 9, 30), endAt: at(31, 10, 45) })]);

    expect(within(band(/next seven days/i)).getByText('Sunday School')).toBeInTheDocument();
    await settle();
  });

  it('does not drop a retreat that falls past the week', async () => {
    // The band the redesign did not ask for, and the reason it exists: without
    // it, everything beyond seven days would simply be missing from the events
    // screen.
    show([event({ title: 'Winter Retreat', startAt: at(31 + 21, 17), endAt: at(31 + 23, 15) })]);

    expect(within(band(/^later$/i)).getByText('Winter Retreat')).toBeInTheDocument();
    expect(screen.queryByRole('region', { name: /next seven days/i })).not.toBeInTheDocument();
    await settle();
  });

  /*
   * The same claim, one step further out. "Later" asks before it lists past
   * the end of next month, and the control it asks with lived inside the band
   * — so a retreat past that horizon with nothing nearer took the band, the
   * control and itself off the screen, and the page said nothing was scheduled.
   */
  it('keeps a retreat past the horizon reachable when nothing is nearer', async () => {
    // Today is 29 July, so the horizon is 1 September; November is past it.
    show([
      event({
        title: 'Winter Retreat',
        startAt: new Date(2026, 10, 20, 17),
        endAt: new Date(2026, 10, 22, 15),
      }),
    ]);
    await settle();

    expect(screen.queryByText('Nothing scheduled yet')).not.toBeInTheDocument();
    const later = band(/^later$/i);
    fireEvent.click(within(later).getByRole('button', { name: 'Show 1 later gathering' }));
    expect(within(later).getByText('Winter Retreat')).toBeInTheDocument();
  });

  it('claims no band it has nothing to put in', async () => {
    show([event({ startAt: at(29, 19), endAt: at(29, 21) })]);

    expect(screen.queryByRole('region', { name: /next seven days/i })).not.toBeInTheDocument();
    expect(screen.queryByRole('region', { name: /^later$/i })).not.toBeInTheDocument();
    await settle();
  });

  it('says so when the calendar ahead is empty', async () => {
    show([]);

    expect(screen.getByText('Nothing scheduled yet')).toBeInTheDocument();
    await settle();
  });

  /*
   * The empty state has to point at something that is on the screen.
   *
   * Quick actions are built from `eventSeries` documents, which only a seeded
   * database has — so on a fresh install the section above this one does not
   * render at all, and "use a quick action above" named a shortcut that was not
   * there. The header's "New event" always is.
   */
  it('sends a reader with no quick actions to the button that is there', async () => {
    show([]);

    expect(screen.getByText(/use “new event” above/i)).toBeInTheDocument();
    expect(screen.queryByText(/use a quick action above/i)).not.toBeInTheDocument();
    await settle();
  });

  it('does not say nothing is scheduled over a calendar it could not read', async () => {
    show([], { streamErrors: { events: 'Could not load events: refused' } });

    expect(screen.getByText('The calendar did not load')).toBeInTheDocument();
    expect(screen.queryByText('Nothing scheduled yet')).not.toBeInTheDocument();
    await settle();
  });

  it('names the quick actions once there are some', async () => {
    show([], {
      series: [
        {
          id: 'friday-fellowship',
          title: 'Friday Fellowship',
          dayOfWeek: 5,
          startTime: '19:00',
          endTime: '21:00',
          checkInOpensMinutesBefore: 60,
          checkInClosesMinutesAfter: 60,
          active: true,
          order: 0,
        },
      ],
    });

    expect(screen.getByText(/use a quick action above/i)).toBeInTheDocument();
    await settle();
  });
});

/* -------------------------------------------------------------------------- */

describe('the history', () => {
  it('reads back from midnight this morning, so today is never in it twice', async () => {
    show([event({ startAt: at(29, 9), endAt: at(29, 11) })]);

    await settle();
    expect(fetchPastEvents).toHaveBeenCalledWith(new Date(2026, 6, 29), null, 12);
  });

  it('carries a head count per gathering, which is what makes one recognisable', async () => {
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

    const past = await screen.findByRole('region', { name: /past gatherings/i });
    expect(await within(past).findByText('4')).toBeInTheDocument();
    expect(within(past).getByText('4 students checked in')).toBeInTheDocument();
    expect(within(past).getByRole('heading', { name: /july 2026/i })).toBeInTheDocument();
  });

  /*
   * A ministry on its first week, on the screen where "New event" is the thing
   * to find.
   *
   * This half used to render nothing at all when there was no history — and the
   * column it sits in carries the divider rule, which deliberately runs the
   * height of the taller column. So a fresh install got a full-height hairline
   * down the side of a void, which reads as a broken screen rather than a new
   * one. The half states itself instead.
   */
  it('says so on a first run rather than leaving a ruled void', async () => {
    show([]);

    const past = await screen.findByRole('region', { name: /past gatherings/i });
    expect(within(past).getByText('Nothing has happened yet')).toBeInTheDocument();
  });

  it('will not print a bold nought for a gathering that never happened', async () => {
    // Tally reads a finished event with no attendance as one that did not run.
    fetchPastEvents.mockResolvedValue({
      events: [event({ id: 'snowed-off', startAt: at(24, 19), endAt: at(24, 21) })],
      cursor: null,
      hasMore: false,
    });
    fetchAttendanceByEvent.mockResolvedValue({
      byEvent: new Map([['snowed-off', { present: new Set(), checkedOut: new Set() }]]),
      denied: new Set(),
    });

    show([]);

    const past = await screen.findByRole('region', { name: /past gatherings/i });
    expect(await within(past).findByText('Nobody')).toBeInTheDocument();
    expect(within(past).queryByText('0')).not.toBeInTheDocument();
  });
});

/* -------------------------------------------------------------------------- */

/**
 * The calendar as a core member who has been added to almost nothing sees it.
 *
 * These are the claims the refinement loop settled — see `docs/refinements.md` — and
 * every one of them was a defect on the shipping screen: the state was stated
 * once per row instead of once per chain, it named nobody, and the page went on
 * offering writes the rules refuse.
 */
describe('a gathering somebody else owns', () => {
  const FRIDAY = 'friday-fellowship';

  /** Ben is on nothing; Miriam and Dana are on Friday. */
  function locked() {
    teamMembers.mockReturnValue([
      profile('miriam', 'Miriam Achebe', 'admin'),
      profile('dana', 'Dana Whitfield', 'core'),
    ]);
    return {
      access: new Map([[FRIDAY, restricted(FRIDAY, ['miriam', 'dana'])]]),
      canWork: (candidate: { seriesId: string | null }) => candidate.seriesId !== FRIDAY,
    };
  }

  function friday(day: number, id = `friday-${day}`): TallyEvent {
    return event({
      id,
      title: 'Friday Fellowship',
      seriesId: FRIDAY,
      startAt: at(day, 19),
      endAt: at(day, 21),
    });
  }

  it('says once, at the top, what the rows used to say each', async () => {
    show([friday(31), friday(31 + 7, 'friday-next')], locked());

    const notice = screen.getByRole('region', { name: /you are not on/i });
    expect(within(notice).getByText(/you are not on friday fellowship/i)).toBeInTheDocument();
    // The move the reader actually has. `approvers()` ranks whoever opened
    // Tally today first, then core, then admins — the person likeliest to be
    // in the building before the person likeliest to be on the list.
    expect(within(notice).getByText('Dana or Miriam can add you')).toBeInTheDocument();

    await settle();
  });

  it('names people per chain, because the answer differs per chain', async () => {
    teamMembers.mockReturnValue([
      profile('miriam', 'Miriam Achebe', 'admin'),
      profile('sam', 'Sam Okonjo', 'core'),
    ]);

    show(
      [
        friday(31),
        event({
          id: 'sunday',
          title: 'Sunday School',
          seriesId: 'sunday-school',
          startAt: at(31 + 2, 9),
          endAt: at(31 + 2, 11),
        }),
      ],
      {
        access: new Map([
          [FRIDAY, restricted(FRIDAY, ['miriam'])],
          ['sunday-school', restricted('sunday-school', ['sam'])],
        ]),
        canWork: () => false,
      },
    );

    const notice = screen.getByRole('region', { name: /you are not on/i });
    expect(within(notice).getByText('Miriam can add you')).toBeInTheDocument();
    expect(within(notice).getByText('Sam can add you')).toBeInTheDocument();

    await settle();
  });

  it('keeps every gathering on the screen — demotion, not disappearance', async () => {
    show([friday(31 + 7, 'friday-a'), friday(31 + 14, 'friday-b'), friday(31 + 21, 'friday-c')],
      locked());

    // All three are past the week, so they collapse into one group under Later.
    // The group states the chain once; the nights themselves are still here, one
    // disclosure away, and each is still its own link.
    const later = band(/^later$/i);
    // One head for the chain, naming it once and counting its nights…
    expect(later.querySelectorAll('summary')).toHaveLength(1);
    expect(within(later).getAllByText(/3 gatherings/).length).toBeGreaterThan(0);
    // …and all three nights still reachable underneath it.
    for (const id of ['friday-a', 'friday-b', 'friday-c']) {
      expect(later.querySelector(`a[href="/events/${id}"]`)).not.toBeNull();
    }

    await settle();
  });

  it('does not draw a hero card for a gathering it cannot open', async () => {
    show([friday(29)], locked());

    const today = band(/^today$/i);
    // The row is there; the full-width call to action that led to a wall is not.
    expect(within(today).getByText(/Friday Fellowship/)).toBeInTheDocument();
    expect(within(today).queryByText('Open this gathering')).not.toBeInTheDocument();

    await settle();
  });

  it('will not offer to schedule a series the rules would refuse', async () => {
    // The quick action opens a pre-filled editor and the write is refused at
    // save, which costs a form. The calendar still lists every Friday.
    show([], {
      ...locked(),
      series: [
        {
          id: FRIDAY,
          title: 'Friday Fellowship',
          active: true,
          dayOfWeek: 5,
          startTime: '19:00',
          endTime: '21:00',
        } as never,
      ],
    });

    expect(screen.queryByRole('region', { name: /next in each series/i })).not.toBeInTheDocument();
    expect(screen.queryByText(/schedule next friday fellowship/i)).not.toBeInTheDocument();

    await settle();
  });

  it('says nothing at all when nothing is restricted', async () => {
    show([friday(31)]);

    expect(screen.queryByRole('region', { name: /you are not on/i })).not.toBeInTheDocument();

    await settle();
  });

  it('says nothing to an admin, who passes the gate unconditionally', async () => {
    show([friday(31)], { ...locked(), canWork: () => true, admin: true });

    expect(screen.queryByRole('region', { name: /you are not on/i })).not.toBeInTheDocument();

    await settle();
  });

  it('sends a locked past night to the calendar’s wall, not the check-in screen', async () => {
    fetchPastEvents.mockResolvedValue({
      events: [friday(24, 'last-friday'), friday(17, 'friday-before')],
      cursor: null,
      hasMore: false,
    });

    show([], locked());

    const past = await screen.findByRole('region', { name: /past gatherings/i });
    /*
     * `findAllByRole`, because finding the region does not mean finding the
     * links. `PastGatherings` renders its `<section>` and heading while the
     * read is still in flight — it only returns null once it knows there is
     * nothing to show — so the region resolves against a body of loading
     * skeletons that contains no links at all. A synchronous `getAllByRole`
     * here therefore threw "unable to find role" whenever the mock's promise
     * settled a tick later than the render, which is never on a quiet machine
     * and occasionally on a loaded CI runner.
     */
    const links = (await within(past).findAllByRole('link')).map((link) =>
      link.getAttribute('href'),
    );

    // `/event/` is the check-in route, whose refusal page offers a way back to
    // the counselor screen. Nobody reading the calendar came from there.
    expect(links.every((href) => href?.startsWith('/events/'))).toBe(true);
  });
});

/* -------------------------------------------------------------------------- */

describe('reaching a gathering that has already happened', () => {
  /*
   * The same destination as the locked band above, for the rows the reader
   * *can* work — which is where this was wrong.
   *
   * Every other row on this page goes to the event page: today's hero, the week
   * ahead, a locked chain's head. Only the history band went to the register,
   * and for a one-off already held there is no other row anywhere pointing at
   * it — no future occurrence, nothing in the chain the projection still draws.
   * So editing it, cancelling it, or deleting the Friday somebody recorded
   * twice was reachable only by typing the address.
   */
  it('sends a past one-off to the event page, where the danger zone is', async () => {
    fetchPastEvents.mockResolvedValue({
      events: [
        event({
          id: 'summer-trip',
          title: 'Summer Trip',
          mode: 'oneoff',
          startAt: at(18, 9),
          endAt: at(18, 17),
        }),
      ],
      cursor: null,
      hasMore: false,
    });

    show([]);

    const past = await screen.findByRole('region', { name: /past gatherings/i });
    const link = await within(past).findByRole('link', { name: /summer trip/i });

    expect(link).toHaveAttribute('href', '/events/summer-trip');
  });
});

/* -------------------------------------------------------------------------- */

describe('the week boundary', () => {
  it('counts the seventh day as part of the next seven', async () => {
    // Today is Wednesday 29 July. Wednesday 5 August is seven days out, and a
    // band called "next seven days" that excluded it left a leader reading a
    // complete-looking week with their own gathering missing from it.
    show([event({ title: 'Day seven', startAt: at(29 + 7, 19), endAt: at(29 + 7, 21) })]);

    expect(within(band(/next seven days/i)).getByText('Day seven')).toBeInTheDocument();
    expect(screen.queryByRole('region', { name: /^later$/i })).not.toBeInTheDocument();

    await settle();
  });
});

/**
 * The calendar in another language.
 *
 * Three things on this screen were English literals beside translated
 * neighbours: the button that unfolds gatherings past the two-month horizon,
 * the count on a locked chain's heading, and the badge on a cancelled night
 * in the history.
 */
describe('the calendar, in another language', () => {
  it('unfolds the far gatherings in the reader’s language', async () => {
    show([event({ title: 'Winter Retreat', startAt: at(31 + 120, 17), endAt: at(31 + 122, 15) })], {
      locale: 'zh-Hant',
    });

    expect(screen.queryByRole('button', { name: /later gathering/ })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: '顯示之後的 1 次聚會' })).toBeInTheDocument();
    await settle();
  });

  it('counts a locked chain’s nights in the reader’s language', async () => {
    const chain = (day: number) =>
      event({
        id: `friday-${day}`,
        title: 'Friday Fellowship',
        seriesId: 'friday-fellowship',
        startAt: at(day, 19),
        endAt: at(day, 21),
      });
    // Two nights in one band, so the band draws them as one group with a count.
    show([chain(30), chain(31)], {
      canWork: (candidate: { seriesId: string | null }) => candidate.seriesId !== 'friday-fellowship',
      locale: 'zh-Hant',
    } as ShowOptions);

    expect(screen.queryByText(/\d+ gatherings/)).not.toBeInTheDocument();
    expect(screen.getAllByText('2 次聚會').length).toBeGreaterThan(0);
    await settle();
  });

  it('marks a cancelled night in the history in the reader’s language', async () => {
    fetchPastEvents.mockResolvedValue({
      events: [
        event({
          id: 'snowed-off',
          title: 'Friday Fellowship',
          status: 'cancelled',
          startAt: at(24, 19),
          endAt: at(24, 21),
        }),
      ],
      cursor: null,
      hasMore: false,
    });

    show([], { locale: 'zh-Hant' });

    const past = await screen.findByRole('region', { name: '過去的聚會' });
    expect(within(past).queryByText('Cancelled')).not.toBeInTheDocument();
    expect(await within(past).findByText('已取消')).toBeInTheDocument();
  });
});
