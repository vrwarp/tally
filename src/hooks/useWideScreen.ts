import { useSyncExternalStore } from 'react';

/** Whether the window is at least this wide, and how to hear when that changes. */
function widthOf(minimum: string) {
  const query = (): MediaQueryList | null =>
    typeof window.matchMedia === 'function' ? window.matchMedia(minimum) : null;
  return {
    matches: () => query()?.matches === true,
    subscribe: (onChange: () => void) => {
      const list = query();
      list?.addEventListener('change', onChange);
      return () => list?.removeEventListener('change', onChange);
    },
  };
}

/** Tailwind's `lg`, which is where the rail appears and check-in turns into tiles. */
const WIDE = widthOf('(min-width: 64rem)');

/** Tailwind's `xl`, where the rail has words in it and Team has room for more groups abreast. */
const WIDER = widthOf('(min-width: 80rem)');

/** Asked once, for something that happens on a tap rather than on screen. */
export function isWideScreen(): boolean {
  return WIDE.matches();
}

/**
 * Whether the window is at least `lg` wide, kept up to date as it is resized or
 * a tablet is turned.
 *
 * For the few places a class cannot do it, because the two widths draw different
 * things rather than the same thing differently. Everything else belongs in an
 * `lg:` variant.
 */
export function useWideScreen(): boolean {
  return useSyncExternalStore(WIDE.subscribe, WIDE.matches);
}

/** The same, one step up. */
export function useWiderScreen(): boolean {
  return useSyncExternalStore(WIDER.subscribe, WIDER.matches);
}
