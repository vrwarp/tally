/**
 * What Insights opens on, and what it says before it knows.
 *
 * The page is a list of gatherings and a page for each, so half of what is here
 * is about which of the two somebody gets. The other half is about confidence: a
 * ministry that had just installed Tally used to get tiles of zeros about people
 * it had never counted, and a leader arriving mid-read got names computed from
 * half the registers.
 */
import { render, screen } from '@/test/rtl';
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
    canWork: () => true,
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

    expect(screen.getByText('No gatherings on record yet.')).toBeInTheDocument();
    expect(screen.queryByText(/to call/)).not.toBeInTheDocument();
    expect(screen.queryByText('0')).not.toBeInTheDocument();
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

  it('gives each gathering a line with its last night and who it left to call', () => {
    twoCrowds();
    mount();

    const friday = screen.getByRole('link', { name: /^Friday Fellowship/ });
    expect(friday).toHaveTextContent('1 to call, nobody new');
    expect(friday).toHaveTextContent('usually 2');
    expect(screen.getByRole('link', { name: /^Sunday School/ })).toHaveTextContent(
      'nobody to call, nobody new',
    );
    // One line each. The lists live on the gathering's own page.
    expect(screen.queryByText('Stopped coming')).not.toBeInTheDocument();
  });

  it('opens a gathering on who came, who stopped and who missed the last one', async () => {
    twoCrowds();
    mount();
    await userEvent.setup().click(screen.getByRole('link', { name: /^Friday Fellowship/ }));

    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('Friday Fellowship');
    expect(screen.getByRole('heading', { name: '1 came' })).toBeInTheDocument();

    const stopped = card('Stopped coming');
    expect(stopped).toHaveTextContent('Bo Reed');
    expect(stopped).toHaveTextContent(/Seen since at Sunday School/);
    expect(stopped).not.toHaveTextContent('Ada Reed');

    const missed = card('Usually here, missed last time');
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
  it('keeps the people no gathering can claim under the list', () => {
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

    expect(card('Not coming to anything')).toHaveTextContent('Dee Reed');
    expect(card('Met once, never since')).toHaveTextContent('Eli Reed');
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
    mount();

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
    expect(screen.getByText(/check-out recorded for 50%/)).toBeInTheDocument();
    unmount();

    mount('/dashboard?gathering=friday-fellowship');
    expect(screen.queryByText(/check-out recorded/)).not.toBeInTheDocument();
  });
});
