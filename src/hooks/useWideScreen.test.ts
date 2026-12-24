import { afterEach, describe, expect, it, vi } from 'vitest';
import { isWideScreen, useWideScreen } from '@/hooks/useWideScreen';
import { act, renderHook } from '@/test/rtl';

const original = Object.getOwnPropertyDescriptor(window, 'matchMedia');

/** A window whose width is a yes or no, and which says when that changes. */
function windowThatIs(wide: boolean) {
  let matches = wide;
  const listeners = new Set<() => void>();
  const matchMedia = vi.fn((query: string) => ({
    media: query,
    get matches() {
      return matches && query === '(min-width: 64rem)';
    },
    addEventListener: (type: string, listener: () => void) => {
      if (type === 'change') listeners.add(listener);
    },
    removeEventListener: (type: string, listener: () => void) => {
      if (type === 'change') listeners.delete(listener);
    },
  }));
  Object.defineProperty(window, 'matchMedia', { configurable: true, value: matchMedia });
  return {
    listeners,
    turn(next: boolean) {
      matches = next;
      for (const listener of listeners) listener();
    },
  };
}

function without(value?: unknown) {
  Object.defineProperty(window, 'matchMedia', { configurable: true, value });
}

afterEach(() => {
  if (original) Object.defineProperty(window, 'matchMedia', original);
  else Reflect.deleteProperty(window, 'matchMedia');
});

describe('isWideScreen', () => {
  it('is the answer to one question, asked now', () => {
    windowThatIs(true);
    expect(isWideScreen()).toBe(true);
    windowThatIs(false);
    expect(isWideScreen()).toBe(false);
  });

  it('is no where the browser cannot say', () => {
    without();
    expect(isWideScreen()).toBe(false);
  });
});

describe('useWideScreen', () => {
  it('follows a tablet as it is turned', () => {
    const screen = windowThatIs(false);
    const { result } = renderHook(() => useWideScreen());
    expect(result.current).toBe(false);
    act(() => screen.turn(true));
    expect(result.current).toBe(true);
    act(() => screen.turn(false));
    expect(result.current).toBe(false);
  });

  it('stops listening when nobody is asking', () => {
    const screen = windowThatIs(true);
    const { unmount } = renderHook(() => useWideScreen());
    expect(screen.listeners.size).toBe(1);
    unmount();
    expect(screen.listeners.size).toBe(0);
  });

  it('is no, and does not fall over, where the browser cannot say', () => {
    without();
    const { result, unmount } = renderHook(() => useWideScreen());
    expect(result.current).toBe(false);
    unmount();
  });
});
