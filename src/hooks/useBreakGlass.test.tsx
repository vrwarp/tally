/** Break glass is an admin's to read, and nobody else asks for it. */
import { act, renderHook } from '@/test/rtl';
import { beforeEach, expect, it, vi } from 'vitest';
import type { BreakGlass } from '@/services/kioskBreakGlass';

const subscribe = vi.hoisted(() => vi.fn());
const unsubscribe = vi.hoisted(() => vi.fn());
vi.mock('@/services/kioskBreakGlass', () => ({ subscribeBreakGlass: subscribe }));

const { useBreakGlass } = await import('@/hooks/useBreakGlass');

const STATE: BreakGlass = { until: null, rows: [], unseen: [] };

beforeEach(() => {
  vi.clearAllMocks();
  subscribe.mockReturnValue(unsubscribe);
});

it('asks for nothing when it is not wanted', () => {
  const { result } = renderHook(() => useBreakGlass(false));
  expect(subscribe).not.toHaveBeenCalled();
  expect(result.current).toBeNull();
});

it('says what it is told, and nothing once the read is refused', () => {
  const { result } = renderHook(() => useBreakGlass(true));
  expect(result.current).toBeNull();
  const [onChange, onError] = subscribe.mock.calls[0]!;
  act(() => onChange(STATE));
  expect(result.current).toBe(STATE);
  act(() => onError(new Error('refused')));
  expect(result.current).toBeNull();
});

it('starts when somebody becomes an admin, and forgets when they stop', () => {
  const { result, rerender } = renderHook(({ admin }) => useBreakGlass(admin), {
    initialProps: { admin: false },
  });
  rerender({ admin: true });
  expect(subscribe).toHaveBeenCalledOnce();
  act(() => subscribe.mock.calls[0]![0](STATE));
  rerender({ admin: false });
  expect(unsubscribe).toHaveBeenCalledOnce();
  expect(result.current).toBeNull();
});
