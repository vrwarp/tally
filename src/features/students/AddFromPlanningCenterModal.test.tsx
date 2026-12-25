/**
 * What typing a name costs Planning Center.
 *
 * Every search here is a Cloud Function call that becomes requests against a
 * rate-limited API the whole church shares, so the number of them is the
 * property worth pinning down.
 */
import { act, fireEvent, render, screen } from '@/test/rtl';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AddFromPlanningCenterModal } from '@/features/students/AddFromPlanningCenterModal';

const searchPlanningCenterPeople = vi.hoisted(() => vi.fn());

vi.mock('@/context/dataContext', () => ({
  useData: () => ({ refreshRoster: vi.fn(async () => {}), rosterBackends: [] }),
}));
vi.mock('@/context/toastContext', () => ({ useToast: () => ({ show: vi.fn() }) }));
vi.mock('@/services/functions', () => ({
  addRosterMember: vi.fn(),
  importPlanningCenterList: vi.fn(),
  searchPlanningCenterPeople,
}));
vi.mock('@/services/planningCenter', () => ({ fetchPlanningCenterLists: vi.fn() }));

const NOBODY: ReadonlySet<string> = new Set();

beforeEach(() => {
  vi.useFakeTimers();
  searchPlanningCenterPeople.mockReset();
  searchPlanningCenterPeople.mockResolvedValue({ data: { people: [] } });
});
afterEach(() => {
  vi.useRealTimers();
});

const type = async (value: string) => {
  fireEvent.change(screen.getByRole('searchbox'), { target: { value } });
  await act(async () => {
    await vi.advanceTimersByTimeAsync(400);
  });
};

describe('AddFromPlanningCenterModal', () => {
  it('asks once per name, not again for the space after it', async () => {
    render(<AddFromPlanningCenterModal open onClose={() => {}} onRoster={NOBODY} />);

    await type('Mary');
    await type('Mary ');
    expect(searchPlanningCenterPeople).toHaveBeenCalledTimes(1);

    await type('Mary S');
    expect(searchPlanningCenterPeople.mock.calls).toEqual([
      [{ query: 'Mary' }],
      [{ query: 'Mary S' }],
    ]);
  });
});
