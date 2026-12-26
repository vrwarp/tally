/**
 * The order the cards answer in.
 *
 * This page used to lead with Attendance whatever the night was, and on an
 * event that has not happened Attendance has nothing to say: the count is zero
 * by definition, the tile says "still ahead", and a line under it said nobody
 * had been checked in — three ways of saying nothing, above the RSVP list,
 * which is the only card on the page with names in it. So the assertions here
 * are about *sequence* and about what the empty Attendance card is allowed to
 * say, not about pixels.
 *
 * Everything below the page is mocked at its own boundary; what this drives is
 * the page's own branching.
 */
import type { ReactNode } from 'react';
import { fireEvent, render, screen, within } from '@/test/rtl';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AuthContext, type AuthContextValue } from '@/context/authContext';
import { DataContext, type DataContextValue } from '@/context/dataContext';
import { ToastContext, type ToastContextValue } from '@/context/toastContext';
import { EventDetailPage } from '@/features/events/EventDetailPage';
import type * as Grades from '@/lib/grades';
import type { AttendanceRecord, TallyEvent } from '@/types';
import { makeAttendance, makeEvent, makeStudent } from '../../../tests/factories';

/** Frozen well before and well after the gatherings below. */
const NOW = new Date('2026-02-13T12:00:00');

let event: TallyEvent = makeEvent();
let attendance: AttendanceRecord[] = [];
let attendanceError: string | null = null;
let attendanceLoading = false;

vi.mock('@/hooks/useEvent', () => ({
  useEvent: () => ({ event, loading: false }),
}));

vi.mock('@/hooks/useAttendance', () => ({
  useAttendance: () => ({ attendance, loading: attendanceLoading, error: attendanceError }),
  useRsvps: () => ({ rsvps: [], loading: attendanceLoading, error: attendanceError }),
}));

vi.mock('@/hooks/useNow', () => ({ useNow: () => NOW }));

/*
 * Asking to be added reaches Firestore, and every screen that draws a locked
 * gathering now offers it. Mocked at the service boundary the way the access
 * writes above are — `src/services/accessRequests.test.ts` is where the writes
 * themselves are pinned, and an unmocked import loads Firebase and throws on
 * the config.
 */
vi.mock('@/services/accessRequests', () => ({
  subscribeChainRequests: vi.fn(() => () => {}),
  askToBeAdded: vi.fn(async () => {}),
  clearAccessRequest: vi.fn(async () => {}),
  isOutstanding: () => true,
  ACCESS_REQUEST_LIFE_MS: 7 * 86_400_000,
}));

vi.mock('@/services/events', () => ({
  ensureMaterialized: async () => 'event-1',
  setEventStatus: async () => {},
  deleteEvents: async () => {},
  previewEventDeletion: async () => ({ events: 1, attendance: 0, rsvps: 0 }),
  subscribeEvent: () => () => {},
}));

vi.mock('@/services/rsvps', () => ({
  addRsvps: async () => {},
  removeRsvp: async () => {},
  setRsvpStatus: async () => {},
}));

// The past-dates export reads its own registers; AttendanceGridModal.test.tsx has those.
vi.mock('@/hooks/useEventSnapshots', () => ({
  useEventSnapshots: () => ({ snapshots: [], denied: new Set(), loading: false }),
}));

vi.mock('@/services/users', () => ({ subscribeUsers: () => () => {} }));
// The kiosk line has its own tests (KioskEventLine.test.tsx); here, no kiosk and nothing parked.
vi.mock('@/lib/firebase', () => ({ db: {} }));
vi.mock('@/services/kioskDevices', () => ({
  subscribeKioskDevices: () => () => {},
  kioskWaitingCount: () => 0,
}));
vi.mock('@/services/kioskParkedRecords', async () => {
  const real = (await vi.importActual('@/services/kioskParkedRecords')) as Record<string, unknown>;
  return { ...real, subscribeUnsettledParkedRecords: () => () => {} };
});

vi.mock('@/services/kioskBackdrops', () => ({
  putKioskBackdrop: vi.fn(async () => 'b0123456789abcdef'),
  fetchKioskBackdrop: vi.fn(async () => null),
}));

vi.mock('@/services/eventAccess', () => ({
  restrictChain: async () => {},
  reopenChain: async () => {},
  addChainMembers: async () => {},
  removeChainMember: async () => {},
  recentRegisterTakers: async () => new Set<string>(),
}));

/** Every name on the register prints one grade, so this counts the names drawn. */
const gradeLabel = vi.hoisted(() => vi.fn());
vi.mock('@/lib/grades', async (importOriginal) => {
  const actual = await importOriginal<typeof Grades>();
  gradeLabel.mockImplementation(actual.gradeLabel);
  return { ...actual, gradeLabel };
});

const ada = makeStudent({ id: 'student-ada', firstName: 'Ada', lastName: 'Lovelace' });
const ben = makeStudent({ id: 'student-ben', firstName: 'Ben', lastName: 'Okafor' });

function show(target: TallyEvent, records: AttendanceRecord[] = []) {
  event = target;
  attendance = records;

  const data = {
    events: [target],
    series: [],
    students: [ada, ben],
    loading: false,
    canWork: () => true,
    access: new Map(),
    rosterBackends: [],
  } as unknown as DataContextValue;

  const auth = { user: { uid: 'core-1' }, can: () => true } as unknown as AuthContextValue;
  const toast: ToastContextValue = { toasts: [], show: vi.fn(), dismiss: vi.fn() };

  const tree: ReactNode = (
    <MemoryRouter>
      <AuthContext.Provider value={auth}>
        <DataContext.Provider value={data}>
          <ToastContext.Provider value={toast}>
            <EventDetailPage />
          </ToastContext.Provider>
        </DataContext.Provider>
      </AuthContext.Provider>
    </MemoryRouter>
  );

  return render(tree);
}

/** The retreat, three weeks out, with the guest list as its roster. */
const retreat = makeEvent({
  id: 'winter-retreat',
  title: 'Winter Retreat',
  mode: 'oneoff',
  seriesId: null,
  requiresRsvp: true,
  startAt: new Date('2026-03-06T17:00:00'),
  endAt: new Date('2026-03-08T15:00:00'),
});

/** The same trip, after it happened, with a register behind it. */
const finished = makeEvent({
  id: 'autumn-retreat',
  title: 'Autumn Retreat',
  mode: 'oneoff',
  seriesId: null,
  requiresRsvp: true,
  startAt: new Date('2026-01-09T17:00:00'),
  endAt: new Date('2026-01-11T15:00:00'),
});

function precedes(first: HTMLElement, second: HTMLElement): boolean {
  return Boolean(
    first.compareDocumentPosition(second) & Node.DOCUMENT_POSITION_FOLLOWING,
  );
}

beforeEach(() => gradeLabel.mockClear());

describe('a gathering that has not happened yet', () => {
  it('puts the RSVP list above Attendance, which has nothing to report', () => {
    show(retreat);

    const rsvps = screen.getByRole('heading', { name: /RSVPs/ });
    const register = screen.getByRole('heading', { name: /Attendance/ });
    expect(precedes(rsvps, register)).toBe(true);
  });

  it('collapses Attendance to the one sentence that is news', () => {
    show(retreat);

    expect(
      screen.getByText('Nothing recorded yet. This event hasn’t started.'),
    ).toBeInTheDocument();
    // The tile and the bare "Nobody has been checked in." were the second and
    // third copies of the same nothing.
    expect(screen.queryByText('Checked in')).not.toBeInTheDocument();
    expect(screen.queryByText('Nobody has been checked in.')).not.toBeInTheDocument();
  });
});

describe('a gathering that has happened', () => {
  it('leads with the register, which is now the thing with names in it', () => {
    show(finished, [makeAttendance({ studentId: ada.id, eventId: finished.id })]);

    const rsvps = screen.getByRole('heading', { name: /RSVPs/ });
    const register = screen.getByRole('heading', { name: /Attendance/ });
    expect(precedes(register, rsvps)).toBe(true);
    expect(screen.getByText('Checked in')).toBeInTheDocument();
    // Scoped to the register on purpose: the same name is also a candidate in
    // the RSVP card's add-students dialog, so asking the page as a whole would
    // stop saying anything about which card the name turned up in.
    const card = register.closest('section') as HTMLElement;
    expect(within(card).getByText('Ada Lovelace')).toBeInTheDocument();
  });

  it('does not call a register it was refused an empty one', () => {
    attendanceError = 'Missing or insufficient permissions.';
    try {
      show(finished);

      expect(screen.queryByText('Counted as a canceled gathering.')).not.toBeInTheDocument();
      // The one-tap delete is for a gathering nobody came to, which this may not be.
      expect(screen.queryByText(/Nobody has been checked in/)).not.toBeInTheDocument();
      // Nor is nought its number.
      expect(screen.queryByText('0')).not.toBeInTheDocument();
      expect(screen.getByText('Checked in').parentElement).toHaveTextContent('Checked in—');
    } finally {
      attendanceError = null;
    }
  });

  it('still says why an empty finished gathering reads as cancelled', () => {
    show(finished);

    // Said once. The tile's hint names what it counts as; the panel under it
    // carries the consequence, and used to open by repeating the tile.
    expect(screen.getByText('Counted as a canceled gathering.')).toBeInTheDocument();
    expect(screen.getByText('Not counted as a miss for anybody.')).toBeInTheDocument();
  });
});

describe('a register that is still filling', () => {
  it('draws only the child who just arrived', () => {
    const friday = makeEvent({
      ...finished,
      id: 'friday-2026-01-09',
      mode: 'recurring',
      requiresRsvp: false,
    });
    const first = makeAttendance({ studentId: ada.id, eventId: friday.id });
    show(friday, [first]);
    expect(gradeLabel.mock.calls.map(([, student]) => student)).toEqual([ada]);
    gradeLabel.mockClear();

    // A snapshot decodes the whole register again, so Ada's record is new too.
    attendance = [
      { ...first, checkedInAt: new Date(first.checkedInAt) },
      makeAttendance({ studentId: ben.id, eventId: friday.id }),
    ];
    fireEvent.click(screen.getByRole('button', { name: 'Cancel event' }));

    expect(screen.getByText('Ben Okafor')).toBeInTheDocument();
    expect(gradeLabel.mock.calls.map(([, student]) => student)).toEqual([ben]);
  });
});

describe('a register that is still being read', () => {
  const morning = makeEvent({ ...finished, id: 'nursery-2026-01-11', requiresCheckOut: true });

  it('says no number, rather than nought, until there is one', () => {
    attendanceLoading = true;
    try {
      show(morning);
      expect(screen.queryByText('0')).not.toBeInTheDocument();
      for (const label of ['Checked in', 'Checked out', 'Going', 'Maybe', 'Declined']) {
        expect(screen.getByText(label).parentElement).toHaveAttribute('aria-busy', 'true');
      }
      // The guest list waits below, where a night that was held keeps it.
      expect(precedes(screen.getByText('Attendance'), screen.getByText('RSVPs'))).toBe(true);
    } finally {
      attendanceLoading = false;
    }
  });

  it('says nought once the register has been read and is empty', () => {
    show(morning);
    expect(screen.getAllByText('0').length).toBeGreaterThan(0);
    expect(screen.getByText('Checked in').parentElement).not.toHaveAttribute('aria-busy');
  });
});

describe('exporting from here', () => {
  const friday = makeEvent({
    ...finished,
    id: 'friday-2026-01-09',
    title: 'Friday Fellowship',
    mode: 'recurring',
    recurrenceRootId: 'friday',
    requiresRsvp: false,
  });

  it('offers a repeating gathering its past dates, already set to it', () => {
    show(friday, [makeAttendance({ studentId: ada.id, eventId: friday.id })]);
    expect(screen.getByRole('button', { name: /^Export this date/ })).toBeEnabled();

    fireEvent.click(screen.getByRole('button', { name: 'Export past dates' }));
    const dialog = screen.getByRole('dialog', { name: 'Export attendance' });
    expect(within(dialog).getByLabelText('Gathering')).toHaveDisplayValue('Friday Fellowship');
  });

  it('keeps the one file a one-off has under its plain name', () => {
    show(finished, [makeAttendance({ studentId: ada.id, eventId: finished.id })]);
    expect(screen.getByRole('button', { name: /^Export CSV/ })).toBeEnabled();
    expect(screen.queryByRole('button', { name: 'Export past dates' })).not.toBeInTheDocument();
  });
});

describe('the editor', () => {
  it('is not drawn until somebody presses Edit', () => {
    const { container } = show(finished);
    expect(container.querySelectorAll('dialog form')).toHaveLength(0);

    fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
    expect(container.querySelector('dialog[open] form')).toBeInTheDocument();
  });
});
