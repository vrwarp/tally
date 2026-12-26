/**
 * What Insights works out again, and what it leaves alone.
 *
 * The page listens to a clock that ticks once a minute and to a roster that
 * moves with every check-in, and is left open on a desk for hours. These count
 * the derivations and the rows each of those costs.
 */
import { act, render, screen } from '@/test/rtl';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { DashboardPage } from '@/features/dashboard/DashboardPage';
import * as insights from '@/features/dashboard/insights';
import type { Transition } from '@/types';
import { NOW, makeSettings, makeSnapshot, makeStudent, makeWeeklyEvents } from '../../../tests/factories';

const clock = vi.hoisted(() => ({ tick: (_: Date) => {}, start: new Date(0) }));
const data = vi.hoisted(() => ({ current: {} as Record<string, unknown> }));
const history = vi.hoisted(() => ({ current: {} as Record<string, unknown> }));
const contact = vi.hoisted(() => ({
  reachable: new Map(),
  loading: false,
  loaded: true,
  error: null,
  refresh: () => {},
}));
const releases = vi.hoisted(() => ({ current: [] as Transition[] }));
const rowRendered = vi.hoisted(() => vi.fn());

vi.mock('@/hooks/useNow', async () => {
  const { useState } = await import('react');
  return {
    useNow: () => {
      const [now, setNow] = useState(clock.start);
      clock.tick = setNow;
      return now;
    },
  };
});
vi.mock('@/context/dataContext', () => ({ useData: () => data.current }));
vi.mock('@/hooks/useEventSnapshots', () => ({ useEventSnapshots: () => history.current }));
vi.mock('@/hooks/useAdultContact', () => ({ useAdultContact: () => contact }));
vi.mock('@/context/toastContext', () => {
  const show = () => {};
  return { useToast: () => ({ show }) };
});
vi.mock('@/context/authContext', () => ({
  useAuth: () => ({ user: { uid: 'uid-core' }, profile: { displayName: 'Dana Ruiz' } }),
  useReadOnly: () => false,
}));
vi.mock('@/services/transitions', () => ({
  subscribeTransitions: (onChange: (transitions: Transition[]) => void) => {
    onChange(releases.current);
    return () => {};
  },
  releaseStudent: vi.fn(),
  undoRelease: vi.fn(),
}));
vi.mock('@/features/dashboard/FollowUpActions', () => ({
  FollowUpActions: ({ student }: { student: { id: string } }) => {
    rowRendered(student.id);
    return null;
  },
  CopyContactsButton: () => null,
}));
vi.mock('@/features/dashboard/insights', async (importOriginal) => {
  const real = await importOriginal<typeof insights>();
  return {
    ...real,
    nameArrivals: vi.fn(real.nameArrivals),
    computeMiaByGathering: vi.fn(real.computeMiaByGathering),
    computeOneOffOnly: vi.fn(real.computeOneOffOnly),
  };
});

const FRIDAYS = makeWeeklyEvents({ count: 4 });
const SUNDAYS = makeWeeklyEvents({
  count: 4,
  seriesId: 'sunday-school',
  title: 'Sunday School',
  endingBefore: new Date(NOW.getTime() - 5 * 86_400_000),
});
const person = (id: string, firstName: string, firstAttendedAt: Date | null = null) =>
  makeStudent({
    id,
    firstName,
    lastName: 'Reed',
    createdAt: new Date('2025-09-01T12:00:00'),
    firstAttendedAt,
  });
/** Bo stopped coming after the first Friday; Cal came to the second and stayed. */
const STUDENTS = [person('bo', 'Bo'), person('cal', 'Cal', FRIDAYS[1]!.startAt)];
const START = new Date(NOW.getTime() + 3 * 60 * 60_000);
const minutes = (count: number) => new Date(START.getTime() + count * 60_000);

function mount(path: string) {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <DashboardPage />
    </MemoryRouter>,
  );
}

describe('DashboardPage, left open', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    clock.start = START;
    releases.current = [];
    data.current = {
      students: STUDENTS,
      events: [...FRIDAYS, ...SUNDAYS],
      series: [],
      settings: makeSettings({ miaConsecutiveMisses: 3 }),
      loading: false,
      rosterLoading: false,
      rosterSettled: true,
      rosterBackends: [],
      canWork: () => true, canOn: () => true, groups: new Map(),
    };
    history.current = {
      snapshots: [
        makeSnapshot(FRIDAYS[0]!, ['bo']),
        ...FRIDAYS.slice(1).map((event) => makeSnapshot(event, ['cal'])),
        ...SUNDAYS.map((event) => makeSnapshot(event, ['cal'])),
      ],
      denied: new Set(),
      loading: false,
      error: null,
    };
  });

  it('names its first-timers once, however long the clock runs', () => {
    mount('/dashboard');
    expect(screen.getByText('Cal Reed')).toBeInTheDocument();
    const before = vi.mocked(insights.nameArrivals).mock.calls.length;

    act(() => clock.tick(minutes(1)));
    act(() => clock.tick(minutes(2)));

    expect(insights.nameArrivals).toHaveBeenCalledTimes(before);
  });

  it('still lets a first-timer go when their eight weeks run out', () => {
    mount('/dashboard');

    const leaves = FRIDAYS[1]!.startAt.getTime() + 8 * 7 * 86_400_000;

    act(() => clock.tick(new Date(leaves)));
    expect(vi.mocked(insights.nameArrivals).mock.lastCall![0]).toHaveLength(1);

    act(() => clock.tick(new Date(leaves + 1)));
    expect(vi.mocked(insights.nameArrivals).mock.lastCall![0]).toHaveLength(0);
  });

  it('works out no call list for the list of gatherings, which shows none', () => {
    mount('/dashboard');

    expect(insights.computeMiaByGathering).not.toHaveBeenCalled();
    expect(insights.computeOneOffOnly).not.toHaveBeenCalled();
  });

  it('works out the unclaimed only where they are shown', () => {
    const { unmount } = mount('/dashboard?gathering=friday-fellowship');
    expect(insights.computeMiaByGathering).toHaveBeenCalled();
    expect(insights.computeOneOffOnly).not.toHaveBeenCalled();
    unmount();

    mount('/dashboard?show=others');
    expect(insights.computeOneOffOnly).toHaveBeenCalled();
  });

  it('names a release by whichever student answers to its id, merged ids included', async () => {
    const release = (studentId: string, days: number) =>
      ({
        id: `release-${studentId}`,
        chainKey: 'friday-fellowship',
        studentId,
        reason: 'moved-on',
        note: '',
        releasedAt: new Date(NOW.getTime() - days * 86_400_000),
        releasedByName: 'Dana',
      }) as unknown as Transition;
    releases.current = [release('bo', 1), release('old-cal', 2), release('nobody', 3)];
    data.current.students = [
      STUDENTS[0]!,
      { ...STUDENTS[1]!, mergedFromStudentIds: ['old-cal', 'bo'] },
      { ...person('dee', 'Dee'), mergedFromStudentIds: ['old-cal'] },
    ];
    const user = userEvent.setup();
    mount('/dashboard?gathering=friday-fellowship');

    await user.click(screen.getByRole('button', { name: /3 / }));
    const rows = screen
      .getAllByRole('button', { name: 'Undo' })
      .map((button) => button.closest('li')!.querySelector('p')!.textContent);
    expect(rows).toEqual(['Bo Reed', 'Cal Reed', 'Someone no longer on the roster']);
  });

  it('draws no row again for a minute passing or a release being composed', async () => {
    const user = userEvent.setup();
    mount('/dashboard?gathering=friday-fellowship');
    expect(rowRendered.mock.calls.flat()).toEqual(expect.arrayContaining(['bo', 'cal']));

    rowRendered.mockClear();
    act(() => clock.tick(minutes(1)));
    expect(rowRendered).not.toHaveBeenCalled();

    await user.click(screen.getByRole('button', { name: 'Stop expecting someone' }));
    rowRendered.mockClear();
    await user.click(screen.getByRole('button', { name: /Bo Reed/ }));
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    expect(rowRendered).not.toHaveBeenCalled();
  });

  it('draws nobody seen at nothing again for a minute passing', () => {
    data.current.students = [
      ...STUDENTS,
      { ...person('dee', 'Dee'), lastAttendedAt: new Date(NOW.getTime() - 70 * 86_400_000) },
    ];
    mount('/dashboard?show=others');
    expect(rowRendered).toHaveBeenCalledWith('dee');

    rowRendered.mockClear();
    act(() => clock.tick(minutes(1)));
    expect(rowRendered).not.toHaveBeenCalled();
  });
});
