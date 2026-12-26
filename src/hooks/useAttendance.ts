import { useEffect, useState } from 'react';
import { subscribeAttendance } from '@/services/attendance';
import { subscribeRsvps } from '@/services/rsvps';
import type { AttendanceRecord, Rsvp } from '@/types';

/*
 * One empty register and one empty guest list, not a new array per clear.
 *
 * The effects below clear on mount, when there is nothing to clear, and a fresh
 * `[]` there is a state change: the check-in screen rendered a second time and
 * rebuilt its whole roster from an attendance list that said what the last one
 * did. The same array is a no-op.
 */
const NO_ATTENDANCE: AttendanceRecord[] = [];
const NO_RSVPS: Rsvp[] = [];

/**
 * Live check-in state for one event (PRD 4.1).
 *
 * This is the stream that makes multi-counselor check-in work: when Counselor A
 * taps a student, Counselor B's roster updates from this listener without a
 * refresh.
 */
export function useAttendance(eventId: string | null): {
  attendance: AttendanceRecord[];
  loading: boolean;
  error: string | null;
} {
  const [attendance, setAttendance] = useState<AttendanceRecord[]>(NO_ATTENDANCE);
  const [loading, setLoading] = useState(Boolean(eventId));
  const [error, setError] = useState<string | null>(null);
  /*
   * Which gathering the three above are about. The effect that starts a read
   * runs after the paint, so a page whose event has just arrived drew one frame
   * of "nobody came, and that is all of it" — or of the last gathering's names.
   */
  const [about, setAbout] = useState(eventId);

  useEffect(() => {
    // A refusal is a fact about one gathering. Dropped with its register, so
    // it does not sit as a banner over the next one until that listener has
    // answered — or, with no gathering chosen, forever.
    setError(null);
    setAbout(eventId);
    if (!eventId) {
      setAttendance(NO_ATTENDANCE);
      setLoading(false);
      return;
    }

    setLoading(true);
    // Clearing here prevents the previous event's check-ins from flashing on
    // screen while the new listener warms up.
    setAttendance(NO_ATTENDANCE);

    const unsubscribe = subscribeAttendance(
      eventId,
      (records) => {
        setAttendance(records);
        setLoading(false);
        setError(null);
      },
      (cause) => {
        setError(cause.message);
        setLoading(false);
      },
    );

    return unsubscribe;
  }, [eventId]);

  if (about !== eventId) return { attendance: NO_ATTENDANCE, loading: Boolean(eventId), error: null };
  return { attendance, loading, error };
}

/** Live RSVP list for one event — the check-in roster when `requiresRsvp` is set. */
export function useRsvps(eventId: string | null, enabled = true): {
  rsvps: Rsvp[];
  loading: boolean;
  error: string | null;
} {
  const [rsvps, setRsvps] = useState<Rsvp[]>(NO_RSVPS);
  const [loading, setLoading] = useState(Boolean(eventId) && enabled);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    // As above: the failure goes with the list it was about.
    setError(null);
    if (!eventId || !enabled) {
      setRsvps(NO_RSVPS);
      setLoading(false);
      return;
    }

    setLoading(true);
    setRsvps(NO_RSVPS);

    const unsubscribe = subscribeRsvps(
      eventId,
      (records) => {
        setRsvps(records);
        setLoading(false);
        setError(null);
      },
      (cause) => {
        setError(cause.message);
        setLoading(false);
      },
    );

    return unsubscribe;
  }, [eventId, enabled]);

  return { rsvps, loading, error };
}
