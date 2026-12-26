/**
 * How much of a long history is redrawn when one end of it changes.
 *
 * Rows are counted by the icon each one draws, which is the one thing every
 * row renders exactly once.
 */
import { act, render, screen } from '@/test/rtl';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { PastGatherings } from '@/features/events/PastGatherings';
import { invalidateSnapshotCache } from '@/hooks/useEventSnapshots';
import type { TallyEvent } from '@/types';
import { makeEvent } from '../../../tests/factories';

const { fetchPastEvents, fetchAttendanceByEvent, drawn } = vi.hoisted(() => ({
  fetchPastEvents: vi.fn(),
  fetchAttendanceByEvent: vi.fn(),
  drawn: vi.fn(),
}));

vi.mock('@/services/events', () => ({ fetchPastEvents, PAST_EVENTS_PAGE_SIZE: 12 }));
vi.mock('@/services/attendance', () => ({ fetchAttendanceByEvent }));
vi.mock('@/components/ui/EventIcon', () => ({
  EventIcon: ({ name }: { name: string }) => {
    drawn(name);
    return null;
  },
}));
vi.mock('@/context/dataContext', () => {
  const data = { canWork: () => true, canOn: () => true, groups: new Map() };
  return { useData: () => data };
});

const before = new Date(2026, 6, 29);

const night = (month: number, day: number): TallyEvent =>
  makeEvent({
    id: `night-${month}-${day}`,
    icon: `night-${month}-${day}`,
    title: `Night ${month}-${day}`,
    startAt: new Date(2026, month, day, 19),
    endAt: new Date(2026, month, day, 21),
    checkInOpensAt: new Date(2026, month, day, 18),
    checkInClosesAt: new Date(2026, month, day, 21),
  });

beforeEach(() => {
  drawn.mockClear();
  invalidateSnapshotCache();
  vi.useFakeTimers({ shouldAdvanceTime: true });
  vi.setSystemTime(new Date(2026, 6, 29, 12));
  fetchAttendanceByEvent.mockImplementation(async (ids: string[]) => ({
    byEvent: new Map(ids.map((id) => [id, { present: new Set(['ada']), checkedOut: new Set() }])),
    denied: new Set(),
  }));
});

describe('PastGatherings, over a long history', () => {
  it('leaves the months already drawn alone when an older page lands', async () => {
    fetchPastEvents
      .mockResolvedValueOnce({ events: [night(6, 24), night(6, 17)], cursor: 'one', hasMore: true })
      .mockResolvedValueOnce({ events: [night(5, 26)], cursor: null, hasMore: false });

    render(<PastGatherings before={before} />, { wrapper: MemoryRouter });
    await screen.findAllByText('1 students checked in');
    drawn.mockClear();

    await act(async () => screen.getByRole('button', { name: /older/i }).click());
    await screen.findByText('Night 5-26');
    expect((await screen.findAllByText('1 students checked in')).length).toBe(3);

    expect(drawn.mock.calls.map(([name]) => name)).not.toContain('night-6-24');
    expect(drawn).toHaveBeenCalledWith('night-5-26');
  });

  it('draws nothing again on a minute tick that moves nothing', async () => {
    fetchPastEvents.mockResolvedValue({ events: [night(6, 24)], cursor: null, hasMore: false });

    render(<PastGatherings before={before} />, { wrapper: MemoryRouter });
    await screen.findByText('1 students checked in');
    drawn.mockClear();

    await act(async () => vi.advanceTimersByTimeAsync(180_000));

    expect(drawn).not.toHaveBeenCalled();
  });
});
