import { useEffect, useRef, useState } from 'react';

/**
 * How close together two resyncs are one return to the tab. Well under every
 * cadence here, so nothing that reads this clock could tell the two apart.
 */
const SAME_RETURN_MS = 1_000;

/**
 * A clock that ticks, so temporal awareness (PRD 4.3) actually happens.
 *
 * Without this, a counselor who opens Tally at 6:45pm and leaves it on the
 * lock screen would still be looking at "no active event" when the doors open
 * at 7:00. The default minute cadence is plenty for event-window boundaries and
 * costs one re-render per minute.
 */
export function useNow(intervalMs = 30_000): Date {
  const [now, setNow] = useState(() => new Date());
  /** The instant last handed out, for the resync below to measure from. */
  const shown = useRef(now);

  useEffect(() => {
    const show = (next: Date) => {
      shown.current = next;
      setNow(next);
    };
    const timer = setInterval(() => show(new Date()), intervalMs);

    /*
     * Phones aggressively throttle timers in background tabs; re-sync the
     * moment the counselor comes back to the app.
     *
     * Once per return. Coming back to a tab fires both events below, a few
     * milliseconds apart, and a second instant that close to the first told
     * every screen on a clock to re-project the calendar and render again.
     */
    const resync = () => {
      if (document.visibilityState !== 'visible') return;
      const next = new Date();
      if (Math.abs(next.getTime() - shown.current.getTime()) < SAME_RETURN_MS) return;
      show(next);
    };
    document.addEventListener('visibilitychange', resync);
    window.addEventListener('focus', resync);

    return () => {
      clearInterval(timer);
      document.removeEventListener('visibilitychange', resync);
      window.removeEventListener('focus', resync);
    };
  }, [intervalMs]);

  return now;
}
