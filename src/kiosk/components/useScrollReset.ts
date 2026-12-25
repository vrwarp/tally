/**
 * A results list that starts again from the top whenever the search changes.
 *
 * Without this, a parent who scrolled down a broad match and then typed one more
 * letter would be looking at the bottom of a list short enough to have no
 * bottom — an empty box, under a buffer that says their name is being searched
 * for.
 *
 * Behind a flag, and the flag is the finding. Writing `scrollTop` makes the
 * engine bring layout up to date first — the write has to clamp against the
 * scrollable extent — and this effect runs off a keystroke that has just
 * dirtied that layout, so the reset was a forced synchronous reflow inside
 * every letter typed. The profiler priced it at more per keystroke than the
 * search itself, at every throttle (see docs/kiosk-performance.md). Almost
 * nobody scrolls mid-word, so the write now happens only when there is a
 * scroll to undo: the listener is one ref write on an event that fires only
 * while somebody is actually dragging the list.
 *
 * One hook because three screens type into a scrolling list, and the flag was
 * on only one of them.
 */
import { useCallback, useEffect, type RefObject, type UIEvent, useRef } from 'react';

export function useScrollReset(
  regionRef: RefObject<HTMLElement | null>,
  buffer: string,
): (event: UIEvent<HTMLElement>) => void {
  const scrolledRef = useRef(false);
  useEffect(() => {
    if (!scrolledRef.current) return;
    const region = regionRef.current;
    if (region) {
      region.scrollTop = 0;
      scrolledRef.current = false;
    }
  }, [buffer, regionRef]);
  return useCallback((event: UIEvent<HTMLElement>) => {
    // The programmatic reset above lands here too, with scrollTop back at 0 —
    // one handler keeps the flag honest in both directions.
    scrolledRef.current = event.currentTarget.scrollTop > 0;
  }, []);
}
