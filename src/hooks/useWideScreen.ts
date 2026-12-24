import { useSyncExternalStore } from 'react';

/** Tailwind's `lg`, which is where the rail appears and check-in turns into tiles. */
const WIDE = '(min-width: 64rem)';

function query(): MediaQueryList | null {
  return typeof window !== 'undefined' && typeof window.matchMedia === 'function'
    ? window.matchMedia(WIDE)
    : null;
}

/** Asked once, for something that happens on a tap rather than on screen. */
export function isWideScreen(): boolean {
  return query()?.matches === true;
}

function subscribe(onChange: () => void): () => void {
  const list = query();
  list?.addEventListener?.('change', onChange);
  return () => list?.removeEventListener?.('change', onChange);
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
  return useSyncExternalStore(subscribe, isWideScreen, () => false);
}
