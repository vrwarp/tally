/**
 * What Insights opens on, and what it says before it knows.
 *
 * The page is a list of gatherings and a page for each, so half of what is here
 * is about which of the two somebody gets. The other half is about confidence: a
 * ministry that had just installed Tally used to get tiles of zeros about people
 * it had never counted, and a leader arriving mid-read got names computed from
 * half the registers.
 */
import { render, screen, within } from '@/test/rtl';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { DashboardPage } from '@/features/dashboard/DashboardPage';
import type { Student } from '@/types';
import {
  NOW,
  makeEvent,
  makeSettings,
  makeSnapshot,
  makeStudent,
  makeWeeklyEvents,
} from '../../../tests/factories';

const useData = vi.hoisted(() => vi.fn());
const useEventSnapshots = vi.hoisted(() => vi.fn());
const useAdultContact = vi.hoisted(() => vi.fn());

vi.mock('@/context/dataContext', () => ({ useData }));
// The night the factories are set on, once it is over. On the real clock every
// gathering here stopped meeting long ago, which is a different screen.
vi.mock('@/hooks/useNow', () => ({ useNow: () => LATER_THAT_NIGHT }));
vi.mock('@/hooks/useEventSnapshots', () => ({ useEventSnapshots }));
vi.mock('@/hooks/useAdultContact', () => ({ useAdultContact }));
vi.mock('@/context/toastContext', () => ({ useToast: () => ({ show: vi.fn() }) }));
vi.mock('@/context/authContext', () => ({
  useAuth: () => ({
    user: { uid: 'uid-core', email: 'core@example.org' },
    profile: { displayName: 'Dana Ruiz' },
  }),
  useReadOnly: () => false,
}));
vi.mock('@/services/functions', () => ({
  getPersonDetails: vi.fn().mockResolvedValue({ data: null }),
  setParentContact: vi.fn(),
  addParent: vi.fn(),
}));
// The record streams from Firestore in the real page; these tests are about
// the screen's empty and loading shapes, so the stream answers "none".
vi.mock('@/services/transitions', () => ({
  subscribeTransitions: (onChange: (transitions: never[]) => void) => {
    onChange([]);
    return () => {};
  },
  releaseStudent: vi.fn(),
  undoRelease: vi.fn(),
}));

const LATER_THAT_NIGHT = new Date(NOW.getTime() + 3 * 60 * 60_000);

/** A ministry with nothing on record: no calendar, no history, a settled roster. */
function emptyMinistry(overrides: Record<string, unknown> = {}) {
  useData.mockReturnValue({
    students: [],
    events: [],
    series: [],
    settings: makeSettings(),
    loading: false,
    error: null,
    rosterLoading: false,
    rosterSettled: true,
    rosterBackends: [],
    canWork: () => true, canOn: () => true, groups: new Map(),
    ...overrides,
  });
  useAdultContact.mockReturnValue({
    reachable: new Map(),
    loading: false,
    loaded: true,
    error: null,
    refresh: vi.fn(),
  });
}

function mount(path = '/dashboard') {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <DashboardPage />
    </MemoryRouter>,
  );
}

/** A list card, by its heading. */
function card(title: string): HTMLElement {
  return screen.getByRole('heading', { name: new RegExp(`^${title}`) }).closest('section')!;
}

/** What the register read answered with. */
function registers(
  snapshots: ReturnType<typeof makeSnapshot>[],
  overrides: { loading?: boolean } = {},
) {
  useEventSnapshots.mockReturnValue({
    snapshots,
    denied: new Set(),
    loading: overrides.loading ?? false,
    error: null,
  });
}

describe('DashboardPage', () => {
  beforeEach(() => {
    useData.mockReset();
    useEventSnapshots.mockReset();
    useAdultContact.mockReset();
  });

  it('says nothing has been recorded rather than answering with zeros', () => {
    emptyMinistry();
    useEventSnapshots.mockReturnValue({
      snapshots: [],
      denied: new Set(),
      loading: false,
      error: null,
    });

    mount();

    expect(screen.getByText('No gatherings on record yet')).toBeInTheDocument();
    expect(screen.queryByText(/to call/)).not.toBeInTheDocument();
    expect(screen.queryByText('0')).not.toBeInTheDocument();
  });

  it('does not call a calendar it could not read an empty one', () => {
    emptyMinistry({ streamErrors: { events: 'Could not load events: refused' } });
    registers([]);

    mount();

    expect(screen.getByText('Couldn’t load the calendar')).toBeInTheDocument();
    expect(screen.queryByText('No gatherings on record yet')).not.toBeInTheDocument();
  });

  it('sends somebody on none of the gatherings to who can add them', () => {
    emptyMinistry({
      events: [makeEvent({ title: 'Nursery' })],
      canWork: () => false, canOn: () => false, groups: new Map(),
    });
    registers([]);

    mount();

    expect(screen.queryByText('No gatherings on record yet')).not.toBeInTheDocument();
    expect(screen.getByText('Nothing on record for your gatherings yet')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Go to events' })).toHaveAttribute('href', '/events');
  });

  it('holds both columns while the history is in flight, and announces once', () => {
    emptyMinistry();
    useEventSnapshots.mockReturnValue({
      snapshots: [],
      denied: new Set(),
      loading: true,
      error: null,
    });

    const { container } = mount();

    /*
     * One live region for the whole screen.
     *
     * Several cards wait on the same two reads, and three interleaved
     * "loading" announcements name no more than one does. This is the half of
     * the assertion that is about this file; holding the columns' footprint
     * while they wait is drawn by the cards themselves now and is covered
     * where it can actually be measured, in e2e/layout-shift.spec.ts.
     */
    expect(screen.getAllByRole('status')).toHaveLength(1);
    expect(screen.getByRole('status')).toHaveTextContent('Loading attendance history');

    // And nothing claims a number it has not read yet: a ministry with no
    // gatherings on record gets the empty state rather than four confident
    // zeros above it.
    expect(container.querySelectorAll('.animate-pulse')).toHaveLength(0);
    expect(screen.getByText(/No gatherings on record yet/i)).toBeInTheDocument();
  });

  /*
   * The list of gatherings, which is the first thing on the screen and so must
   * not arrive late.
   *
   * `useEventSnapshots` starts its read from an effect, so the render that first
   * hands it a window reports no snapshots *and* no read in flight, which is the
   * shape of "asked, and there were none". Naming the gatherings from the
   * calendar is what keeps that frame from drawing an empty screen.
   */
  function twoGatherings(overrides: Record<string, unknown> = {}) {
    emptyMinistry({
      events: [
        makeEvent({ id: 'friday', seriesId: 'friday-fellowship', title: 'Friday Fellowship' }),
        makeEvent({ id: 'sunday', seriesId: 'sunday-school', title: 'Sunday School' }),
      ],
      ...overrides,
    });
  }

  it('lists the gatherings from the calendar before the registers have said anything', () => {
    twoGatherings();
    // No snapshots and no read in flight: the frame between the calendar
    // landing and the history read being started.
    useEventSnapshots.mockReturnValue({
      snapshots: [],
      denied: new Set(),
      loading: false,
      error: null,
    });

    mount();

    expect(screen.getByRole('link', { name: /^Friday Fellowship/ })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /^Sunday School/ })).toBeInTheDocument();
  });

  it('keeps them while the history read is out', () => {
    twoGatherings();
    useEventSnapshots.mockReturnValue({
      snapshots: [],
      denied: new Set(),
      loading: true,
      error: null,
    });

    mount();

    expect(screen.getByRole('link', { name: /^Friday Fellowship/ })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /^Sunday School/ })).toBeInTheDocument();
  });

  it('hands them to the history, which drops a gathering nobody checked into', () => {
    twoGatherings();
    // One chain was held; the other was scheduled and nobody came, which is
    // the disagreement the handover exists for.
    useEventSnapshots.mockReturnValue({
      snapshots: [
        {
          event: makeEvent({ id: 'friday', seriesId: 'friday-fellowship', title: 'Friday Fellowship' }),
          presentStudentIds: new Set(['student-1']),
          checkedOutStudentIds: new Set<string>(),
          held: true,
        },
      ],
      denied: new Set(),
      loading: false,
      error: null,
    });

    mount();

    expect(screen.queryByText('Sunday School')).not.toBeInTheDocument();
  });

  /*
   * Registers are cached for the session, so arriving from a Friday roster
   * means Friday is in hand and Sunday is still being read. Naming people from
   * that half said nobody had seen any of the Sunday children anywhere.
   */
  it('names nobody while only some of the registers are in', () => {
    twoGatherings({
      students: [
        makeStudent({
          id: 'sunday-child',
          firstName: 'Ava',
          lastName: 'Ito',
          createdAt: new Date('2025-09-01T12:00:00'),
          lastAttendedAt: new Date('2026-01-01T10:00:00'),
        }),
      ],
      settings: makeSettings({ miaConsecutiveMisses: 1 }),
    });
    const friday = {
      event: makeEvent({ id: 'friday', seriesId: 'friday-fellowship', title: 'Friday Fellowship' }),
      presentStudentIds: new Set(['student-1']),
      checkedOutStudentIds: new Set<string>(),
      held: true,
    };
    useEventSnapshots.mockReturnValue({
      snapshots: [friday],
      denied: new Set(),
      loading: true,
      error: null,
    });

    mount();

    expect(screen.getByRole('status')).toHaveTextContent('Loading attendance history');
    expect(screen.queryByText('Not coming to anything')).not.toBeInTheDocument();
    // Nor a head count, which with one night in would read as the first ever.
    expect(screen.queryByText('first one')).not.toBeInTheDocument();
  });

  /* ---- The list, and a page behind each line of it ----------------------- */

  const FRIDAYS = makeWeeklyEvents({ count: 4 });
  const SUNDAYS = makeWeeklyEvents({
    count: 4,
    seriesId: 'sunday-school',
    title: 'Sunday School',
    endingBefore: new Date(NOW.getTime() - 5 * 86_400_000),
  });
  const LONG_AGO = new Date('2025-09-01T12:00:00');
  const person = (id: string, firstName: string, extra: Partial<Student> = {}) =>
    makeStudent({ id, firstName, lastName: 'Reed', createdAt: LONG_AGO, ...extra });
  const ADA = person('ada', 'Ada');
  const BO = person('bo', 'Bo');
  const CAL = person('cal', 'Cal');

  /**
   * Four Fridays and four Sundays. Ada missed last Friday, Bo stopped Fridays
   * and still comes on Sundays, and Cal has been to everything.
   */
  function twoCrowds(overrides: Record<string, unknown> = {}) {
    emptyMinistry({
      events: [...FRIDAYS, ...SUNDAYS],
      students: [ADA, BO, CAL],
      settings: makeSettings({ miaConsecutiveMisses: 3 }),
      ...overrides,
    });
    registers([
      makeSnapshot(FRIDAYS[0]!, ['ada', 'bo', 'cal']),
      makeSnapshot(FRIDAYS[1]!, ['ada', 'cal']),
      makeSnapshot(FRIDAYS[2]!, ['ada', 'cal']),
      makeSnapshot(FRIDAYS[3]!, ['cal']),
      ...SUNDAYS.map((event) => makeSnapshot(event, ['bo', 'cal'])),
    ]);
  }

  it('gives each gathering its last count and who is new', () => {
    // Bo's first time was four weeks ago, not last week: still new.
    twoCrowds({ students: [ADA, { ...BO, firstAttendedAt: FRIDAYS[0]!.startAt }, CAL] });
    mount();

    const friday = screen.getByRole('link', { name: /^Friday Fellowship/ });
    expect(within(friday).getByText('1')).toBeInTheDocument();
    // The chart is a drawing, so its numbers are said once, in order.
    expect(friday).toHaveTextContent('Before that, newest first: 2, 2, 3.');
    expect(friday).toHaveTextContent('New Bo Reed');
    expect(friday).not.toHaveTextContent(/usually|%|to call/);
    expect(screen.getByRole('link', { name: /^Sunday School/ })).toHaveTextContent('Nobody new');
    // Calls live on the gathering's own page.
    expect(screen.queryByText('Stopped coming')).not.toBeInTheDocument();
  });

  it('does not list a room full of names for a gathering that has just begun', () => {
    const starters = ['x', 'y', 'z'].map((id) =>
      person(id, id.toUpperCase(), { firstAttendedAt: SUNDAYS[0]!.startAt }),
    );
    const later = person('later', 'Lou', { firstAttendedAt: SUNDAYS[1]!.startAt });
    twoCrowds({ students: [ADA, BO, CAL, ...starters, later] });
    registers([
      ...FRIDAYS.map((event) => makeSnapshot(event, ['ada', 'bo', 'cal'])),
      ...SUNDAYS.map((event, index) =>
        makeSnapshot(event, index === 0 ? ['x', 'y', 'z'] : ['x', 'y', 'z', 'later']),
      ),
    ]);
    mount();

    const sunday = screen.getByRole('link', { name: /^Sunday School/ });
    expect(sunday).toHaveTextContent('New Lou Reed');
    expect(sunday).not.toHaveTextContent('X Reed');
  });

  it('opens a gathering on who came, who stopped and who missed the last one', async () => {
    twoCrowds();
    mount();
    await userEvent.setup().click(screen.getByRole('link', { name: /^Friday Fellowship/ }));

    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('Friday Fellowship');
    expect(screen.getByRole('heading', { name: '1 came' })).toBeInTheDocument();

    const stopped = card('Stopped coming');
    expect(stopped).toHaveTextContent('Bo Reed');
    expect(stopped).toHaveTextContent(/seen at Sunday School on/);
    expect(stopped).not.toHaveTextContent('Ada Reed');

    // One line until it is asked for.
    expect(screen.queryByText('Ada Reed')).not.toBeInTheDocument();
    await userEvent
      .setup()
      .click(screen.getByRole('button', { name: /1 regular missed the last one/ }));
    const missed = card('1 regular missed the last one');
    expect(missed).toHaveTextContent('Ada Reed');
    expect(missed).toHaveTextContent('Came to the 3 before it');
    expect(missed).not.toHaveTextContent('Bo Reed');
  });

  it('opens each night from its bar, and goes back to the list', async () => {
    twoCrowds();
    mount('/dashboard?gathering=friday-fellowship');

    const nights = screen.getAllByRole('link', { name: /^Open / });
    expect(nights.map((night) => night.getAttribute('href'))).toEqual(
      FRIDAYS.map((event) => `/events/${event.id}`),
    );

    await userEvent.setup().click(screen.getByRole('link', { name: '‹ Insights' }));
    expect(screen.getByRole('link', { name: /^Sunday School/ })).toBeInTheDocument();
  });

  it('exports the attendance of the gathering it is open on', async () => {
    twoCrowds();
    mount('/dashboard?gathering=friday-fellowship');
    await userEvent.setup().click(screen.getByRole('button', { name: 'Export attendance' }));

    expect(screen.getByLabelText('Gathering')).toHaveValue('friday-fellowship');
  });

  it('lands on the list when the link names a gathering that is not here', () => {
    twoCrowds();
    mount('/dashboard?gathering=long-gone');
    expect(screen.getByRole('link', { name: /^Friday Fellowship/ })).toBeInTheDocument();
  });

  it('skips the list for a ministry with one gathering', () => {
    emptyMinistry({ events: FRIDAYS, students: [CAL] });
    registers(FRIDAYS.map((event) => makeSnapshot(event, ['cal'])));
    mount();

    expect(screen.getByRole('heading', { name: '1 came' })).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: '‹ Insights' })).not.toBeInTheDocument();
  });

  /*
   * They are on no gathering's page, so the list is the only place that can say
   * so. Splitting the screen must not be how somebody is lost.
   */
  it('keeps the people no gathering can claim on a page of their own', async () => {
    const gone = person('gone', 'Dee', { lastAttendedAt: new Date('2025-11-01T19:00:00') });
    const friend = person('friend', 'Eli', {
      firstAttendedAt: new Date(FRIDAYS[0]!.startAt.getTime() + 86_400_000),
    });
    const retreat = {
      ...makeEvent({
        id: 'retreat',
        mode: 'oneoff',
        title: 'Winter Retreat',
        startAt: new Date(FRIDAYS[0]!.startAt.getTime() + 86_400_000),
        endAt: new Date(FRIDAYS[0]!.startAt.getTime() + 2 * 86_400_000),
      }),
      seriesId: null,
    };
    twoCrowds({ events: [...FRIDAYS, ...SUNDAYS, retreat], students: [ADA, BO, CAL, gone, friend] });
    registers([
      ...FRIDAYS.map((event) => makeSnapshot(event, ['ada', 'bo', 'cal'])),
      ...SUNDAYS.map((event) => makeSnapshot(event, ['cal'])),
      makeSnapshot(retreat, ['friend']),
    ]);
    mount();

    expect(screen.queryByRole('heading', { name: /^Not coming to anything/ })).toBeNull();
    const others = screen.getByRole('link', { name: /^Everything else/ });
    expect(others).toHaveTextContent('1 new at other events');
    await userEvent.setup().click(others);

    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('Everything else');
    expect(card('New faces')).toHaveTextContent('Eli Reed');
    expect(card('Not coming to anything')).toHaveTextContent('Dee Reed');
    // Met once as well, and already named above.
    expect(screen.queryByText('Met once, never since')).not.toBeInTheDocument();
    await userEvent.setup().click(screen.getByRole('link', { name: '‹ Insights' }));
    expect(screen.getByRole('link', { name: /^Friday Fellowship/ })).toBeInTheDocument();
  });

  /* ---- Years of records behind it ---------------------------------------- */

  const daysAgo = (days: number) => new Date(NOW.getTime() - days * 86_400_000);
  /** Seen at nothing in the window, and last seen `days` ago. */
  const lapsed = (count: number, days: number, prefix: string) =>
    Array.from({ length: count }, (_, index) =>
      person(`${prefix}-${index}`, `${prefix}${index}`, {
        createdAt: new Date('2020-01-01T12:00:00'),
        lastAttendedAt: daysAgo(days + index),
      }),
    );

  it('keeps hundreds of people who left years ago out of the call list, and in reach', async () => {
    twoCrowds({ students: [ADA, BO, CAL, ...lapsed(300, 200, 'Old'), ...lapsed(14, 60, 'New')] });
    mount();
    expect(document.body).not.toHaveTextContent('New0');
    const user = userEvent.setup();
    await user.click(screen.getByRole('link', { name: /^Everything else/ }));

    const list = card('Not coming to anything');
    expect(screen.getByRole('heading', { name: /^Not coming to anything/ })).toHaveTextContent('14');
    // The newest first, a handful of them, and nobody from years ago.
    const names = () =>
      [...list.querySelectorAll('a[href^="/students/"]')].map((link) => link.getAttribute('href'));
    expect(names()).toHaveLength(10);
    expect(names()[0]).toBe('/students/New-0');
    expect(list).not.toHaveTextContent('Old0');

    await user.click(screen.getByRole('button', { name: 'Show all 14' }));
    expect(names()).toHaveLength(14);

    await user.click(
      screen.getByRole('button', { name: /300 people last came more than 6 months ago/ }),
    );
    expect(names()).toHaveLength(14 + 60);
    expect(list).toHaveTextContent('Old0');
    await user.click(screen.getByRole('button', { name: 'Show 60 more' }));
    expect(names()).toHaveLength(14 + 120);
  });

  it('says so when everybody on it left long ago', () => {
    twoCrowds({ students: [ADA, BO, CAL, ...lapsed(3, 400, 'Old')] });
    mount('/dashboard?show=others');
    expect(card('Not coming to anything')).toHaveTextContent(
      'Everyone who came in the last 6 months is still attending.',
    );
  });

  /** Sunday School stopped four months ago; Bo and Cal were its regulars. */
  function sundaysStopped(overrides: Record<string, unknown> = {}) {
    const old = makeWeeklyEvents({
      count: 4,
      seriesId: 'sunday-school',
      title: 'Sunday School',
      endingBefore: daysAgo(120),
    });
    twoCrowds({ events: [...FRIDAYS, ...old], ...overrides });
    registers([
      ...FRIDAYS.map((event) => makeSnapshot(event, ['ada', 'cal'])),
      makeSnapshot(old[0]!, ['cal']),
      ...old.slice(1).map((event) => makeSnapshot(event, ['bo', 'cal'])),
    ]);
    return old;
  }

  it('asks for no calls about a gathering that has stopped meeting', async () => {
    sundaysStopped();
    mount();

    expect(screen.getByRole('link', { name: /^Friday Fellowship/ })).toBeInTheDocument();
    expect(screen.queryByText('Sunday School')).not.toBeInTheDocument();
    const user = userEvent.setup();
    await user.click(screen.getByRole('link', { name: /^Everything else/ }));
    expect(card('Not meeting now')).toHaveTextContent(/Sunday Schoollast met/);
    // Bo went with it and landed nowhere; Cal comes on Fridays.
    expect(card('Not coming to anything')).toHaveTextContent('Bo Reed');
    expect(card('Not coming to anything')).toHaveTextContent(/at Sunday School/);
    expect(card('Not coming to anything')).not.toHaveTextContent('Cal Reed');

    // Its history is a tap away, with nothing asked about it.
    await user.click(screen.getByRole('link', { name: /^Sunday School/ }));
    expect(screen.getByText(/^Hasn’t met since/)).toBeInTheDocument();
    expect(screen.getAllByRole('link', { name: /^Open / })).toHaveLength(4);
    expect(screen.queryByRole('heading', { name: /Stopped coming/ })).not.toBeInTheDocument();
  });

  it('links to the profiles with nobody to ring instead of listing them', () => {
    // `null` is a roster row nobody has looked up, which is where the answer
    // from the contact read counts.
    twoCrowds({ students: [ADA, BO, CAL].map((one) => ({ ...one, profileComplete: null })) });
    useAdultContact.mockReturnValue({
      reachable: new Map([
        ['ada', false],
        ['bo', false],
        ['cal', true],
      ]),
      loading: false,
      loaded: true,
      error: null,
      refresh: vi.fn(),
    });
    mount('/dashboard?show=others');

    expect(screen.getByRole('link', { name: '2 students have no contact on file' })).toHaveAttribute(
      'href',
      '/students',
    );
  });

  it('records check-out only on a gathering that uses it', () => {
    const nursery = makeWeeklyEvents({
      count: 1,
      seriesId: 'nursery',
      title: 'Nursery',
      requiresCheckOut: true,
    });
    emptyMinistry({ events: [...nursery, ...FRIDAYS], students: [CAL] });
    registers([
      makeSnapshot(nursery[0]!, ['x', 'y'], true, ['x']),
      ...FRIDAYS.map((event) => makeSnapshot(event, ['cal'])),
    ]);

    const { unmount } = mount('/dashboard?gathering=nursery');
    expect(screen.getByText(/check-out recorded for 50%/i)).toBeInTheDocument();
    unmount();

    mount('/dashboard?gathering=friday-fellowship');
    expect(screen.queryByText(/check-out recorded/i)).not.toBeInTheDocument();
  });
});
