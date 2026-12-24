/**
 * The two states of Insights that have nothing to report yet.
 *
 * Both used to answer with something more confident than the truth. A ministry
 * that has just installed Tally got four tiles of zeros — "MIA 0 · 3+ missed in
 * a row", and a "Last gathering 0 · first one in this window" delta about a
 * gathering that does not exist — printed directly above a card saying there
 * are no gatherings on record. And while the reads were in flight the left
 * column held a skeleton while every branch of the right one rendered nothing,
 * so half the screen was blank for the length of the load and then three cards
 * arrived at once.
 */
import { render, screen } from '@/test/rtl';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { DashboardPage } from '@/features/dashboard/DashboardPage';
import { makeEvent, makeSettings, makeStudent } from '../../../tests/factories';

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

function mount() {
  return render(
    <MemoryRouter>
      <DashboardPage />
    </MemoryRouter>,
  );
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

    expect(screen.getAllByText('No gatherings on record yet.').length).toBeGreaterThan(0);
    // The tiles are the claim: four zeros about a ministry read as "you have
    // nobody" rather than "nobody has been counted yet".
    expect(screen.queryByText('Last gathering')).not.toBeInTheDocument();
    expect(screen.queryByText('MIA')).not.toBeInTheDocument();
    // And the delta about the gathering that never happened, which is the line
    // that gave the zeros their authority.
    expect(screen.queryByText(/first one in this window/)).not.toBeInTheDocument();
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
   * The row of tabs, which sits above everything else on the screen and so is
   * the one thing here that must not arrive late.
   *
   * It used to ask `awaitingHistory` — a read-in-flight flag — whether the
   * registers had spoken. That flag is false for one render longer than it
   * looks: `useEventSnapshots` starts its read from an effect, so the render
   * that first hands it a window reports no snapshots *and* no read in flight,
   * which is the shape of "asked, and there were none". The row agreed with
   * that silence, drew nothing, and came back a paint later 60px further up
   * the screen than everything under it. The first case below is that exact
   * frame; the second is the handover it must not break.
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

  it('draws the tabs from the calendar before the registers have said anything', () => {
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

    expect(screen.getByRole('button', { name: 'Friday Fellowship' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Sunday School' })).toBeInTheDocument();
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

    expect(screen.getByRole('button', { name: 'Friday Fellowship' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Sunday School' })).toBeInTheDocument();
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

    expect(screen.queryByRole('button', { name: 'Sunday School' })).not.toBeInTheDocument();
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
    expect(screen.queryByText('Not seen at any gathering')).not.toBeInTheDocument();
  });

  /*
   * The one tile that is a record rather than a head count.
   *
   * Head counts come from whichever gathering met last, on purpose — Sunday
   * School measured against Friday Fellowship is a collapse every week. The
   * check-out rate is a different kind of number: a record across every
   * gathering that asked for check-out. Read from the head-count nights, it
   * vanished under "All" whenever a gathering that never used the feature was
   * the last to meet, and came back a week later showing one chain's rate.
   */
  it('keeps the Checked out tile under All when the last gathering to meet does not track check-out', () => {
    const sunday = makeEvent({
      id: 'sunday',
      seriesId: 'sunday-school',
      title: 'Sunday Kids',
      startAt: new Date('2026-02-08T10:00:00'),
      endAt: new Date('2026-02-08T12:00:00'),
      requiresCheckOut: true,
    });
    // Met since, and never used check-out.
    const friday = makeEvent({ id: 'friday', seriesId: 'friday-fellowship', title: 'Friday Fellowship' });
    emptyMinistry({ events: [sunday, friday] });
    useEventSnapshots.mockReturnValue({
      snapshots: [
        {
          event: friday,
          presentStudentIds: new Set(['student-1']),
          checkedOutStudentIds: new Set<string>(),
          held: true,
        },
        {
          event: sunday,
          presentStudentIds: new Set(['student-2', 'student-3']),
          checkedOutStudentIds: new Set(['student-2']),
          held: true,
        },
      ],
      denied: new Set(),
      loading: false,
      error: null,
    });

    mount();

    // The window holds Sunday — the tab is there — so the tile has to be too.
    expect(screen.getByRole('button', { name: 'Sunday Kids' })).toBeInTheDocument();
    expect(screen.getByText('Checked out')).toBeInTheDocument();
    expect(screen.getByText('50%')).toBeInTheDocument();
  });
});
