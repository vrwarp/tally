/**
 * A year of one student's attendance, without reading a year of registers.
 *
 * The profile asks two different questions of every night, and they have
 * different shapes. "Was this student here?" is a fact about the student, and
 * their own attendance documents answer it for a whole year in one indexed
 * query. "Did this gathering happen at all?" is a fact about the gathering, and
 * `skippedNights` answers it for a whole chain in one document.
 *
 * Neither of those is per-night, which is the point: the old path read every
 * finished night's register to derive both, so a year across a few gatherings
 * cost a few hundred reads on every profile, on every device, to learn a handful
 * of dates that never change.
 *
 * What is left over is nights no registry covers yet — a chain nobody has
 * examined, or one examined over a shorter window than this one. Those are read
 * directly, exactly as before, and then written down so the next person does not
 * pay for them. The first profile opened after a deploy pays; nobody else does.
 *
 * The snapshots this produces are projections: `presentStudentIds` holds at most
 * the subject student, and `held` — not the size of that set — is what says
 * whether the night happened. See the note on `EventAttendanceSnapshot`.
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { fetchAttendanceByEvent, fetchStudentAttendanceSince } from '@/services/attendance';
import {
  fetchSkippedNights,
  outcomeOf,
  recordExamination,
  type SkippedNights,
} from '@/services/skippedNights';
import { chainKey } from '@/lib/materialize';
import type { EventAttendanceSnapshot, Student, TallyEvent } from '@/types';

export interface ProfileHistoryResult {
  snapshots: EventAttendanceSnapshot[];
  /**
   * Nights left out because the reader may not work their gathering.
   *
   * Surfaced rather than swallowed, because a profile that quietly drops a
   * gathering is a profile that under-reports somebody's attendance to the
   * person deciding whether to ring their family. There is no snapshot for any
   * of these — see the note in `resolve`.
   */
  withheld: ReadonlySet<string>;
  loading: boolean;
  /**
   * Whether `snapshots` is an answer about this student rather than the empty
   * list everything starts from.
   *
   * Not the opposite of `loading`, which an effect raises after the first paint
   * and a failed read lowers again. A page deciding whether "0 missed in a row"
   * is a fact has to ask this one.
   */
  settled: boolean;
  error: string | null;
}

/**
 * A one-off has no chain to summarise — `chainKey` falls back to its own id, so
 * a registry for it would be one document per event and save nothing. The few
 * of them in a year are read directly.
 */
function isChained(event: TallyEvent): boolean {
  return event.mode !== 'oneoff';
}

/** Shared, so the ordinary case allocates nothing. */
const EMPTY: ReadonlySet<string> = new Set<string>();

interface Resolved {
  /** Whose nights these are, so the next profile opened never borrows them. */
  studentId: string;
  /** Nights the student was checked into. */
  attended: ReadonlySet<string>;
  /** Nights known to have happened, whatever this student did. */
  held: ReadonlySet<string>;
  /**
   * Nights this reader was refused.
   *
   * A third answer, and it has to be third. "Not held" already means something
   * specific and load-bearing on this page — the gathering was cancelled, so
   * the night is nobody's absence — and folding a refusal into it would tell
   * the reader a Sunday School that ran perfectly well never happened.
   */
  withheld: ReadonlySet<string>;
}

/**
 * Works out, for every night in `events`, whether it happened and whether the
 * student was there — reading as little as it can get away with.
 */
async function resolve(
  student: Student,
  events: readonly TallyEvent[],
  windowStart: Date,
): Promise<Resolved> {
  const chained = events.filter(isChained);
  const chains = [...new Set(chained.map(chainKey))];

  /*
   * A duplicate folded into this student keeps its own attendance documents —
   * the merge never re-keys history — so the profile unions the two at read
   * time, as the attendance grid and the earlier-attendance list already do.
   * Without this the folded nights read as misses on the same page that
   * lists them as present below.
   */
  const ids = [student.id, ...(student.mergedFromStudentIds ?? [])];
  const [registries, reads] = await Promise.all([
    chains.length > 0
      ? fetchSkippedNights(chains)
      : Promise.resolve({ byChain: new Map<string, SkippedNights>(), denied: new Set<string>() }),
    Promise.all(ids.map((id) => fetchStudentAttendanceSince(id, windowStart))),
  ]);
  const since =
    reads.length === 1
      ? reads[0]!
      : {
          eventIds: new Set(reads.flatMap((read) => [...read.eventIds])),
          withheld: new Set(reads.flatMap((read) => [...read.withheld])),
        };

  const attended = since.eventIds;
  /*
   * Chains this reader is not on, from both halves at once.
   *
   * The callable knows exactly what it withheld — it read the parent events to
   * decide — which is better than the client reconstructing it from an absence.
   * The registry read knows the chains its own documents were refused for, which
   * is a wider set: it covers a restricted gathering this student never attended,
   * and the callable has nothing to say about those because there was no record
   * of theirs to withhold.
   *
   * Both belong in one set, because the two reads disagree about nothing — they
   * are refused by the same rule over the same gathering — and a night of either
   * is a night dropped from the history rather than shown empty.
   */
  const refusedChains =
    registries.denied.size === 0
      ? since.withheld
      : new Set([...since.withheld, ...registries.denied]);

  const held = new Set<string>();
  const unexamined: TallyEvent[] = [];
  const fromChains = new Set<string>();

  for (const event of events) {
    /*
     * Refused first, and nothing else asked about it.
     *
     * Not `unexamined`: a night of a gathering the reader is not on is one
     * whose register is gated by the same rule that just refused its registry,
     * so reading it is a round trip to be told the same thing again — a few
     * hundred of them on a year's profile. And not `held` or `skipped` either,
     * because both of those are claims, and the honest answer here is that this
     * reader was not shown the night at all.
     *
     * `chainKey` rather than the chained-only key: it falls back to the event's
     * own id for a one-off, which is exactly the key a restricted one-off is
     * keyed on and exactly what the callable would name in `withheld`.
     */
    if (refusedChains.has(chainKey(event))) {
      fromChains.add(event.id);
      continue;
    }

    if (!isChained(event)) {
      unexamined.push(event);
      continue;
    }

    switch (outcomeOf(registries.byChain.get(chainKey(event)), event)) {
      case 'held':
        held.add(event.id);
        break;
      case 'skipped':
        break;
      case 'unknown':
        unexamined.push(event);
        break;
    }
  }

  if (unexamined.length === 0) {
    return { studentId: student.id, attended, held, withheld: fromChains };
  }

  // The nights nobody has looked at yet. Read as they always were, then written
  // down so this is the last time anybody pays for them.
  //
  // Except the ones this student was at. Their own record of the night is what
  // a register would be read to find — somebody was there, so it happened — and
  // for a regular that is most of the list, one whole register apiece.
  const unproven: string[] = [];
  for (const event of unexamined) {
    if (attended.has(event.id)) held.add(event.id);
    else unproven.push(event.id);
  }

  const registers = await fetchAttendanceByEvent(unproven);
  for (const [eventId, ids] of registers.byEvent) {
    if (ids.present.size > 0) held.add(eventId);
  }

  /*
   * A refused night is never examined, and that is the whole reason this
   * distinction is threaded through.
   *
   * `recordExamination` writes a watermark meaning "every night of this chain
   * from here on has been looked at, and anything not in `skipped` was held".
   * Handed a chain this reader could not read, it would write that claim about
   * nights it never saw — and the claim is shared. The next person to open any
   * profile, including somebody who *is* on the gathering, would read the
   * watermark, trust it, and be told a term of Sunday Schools was cancelled.
   *
   * One reader's missing permission would have become everybody's wrong
   * history, stored, with nothing left to say it was ever in doubt.
   */
  // By chain rather than by night, because a night the student was at is no
  // longer read: on its own it would claim the watermark for refused neighbours.
  const deniedChains = new Set(
    unexamined.filter((event) => registers.denied.has(event.id)).map(chainKey),
  );
  const examined =
    deniedChains.size === 0
      ? unexamined
      : unexamined.filter((event) => !deniedChains.has(chainKey(event)));

  /*
   * Not awaited. A Firestore write settles when a server acknowledges it, so
   * waiting here held a finished answer behind a skeleton for a round trip per
   * chain — and on a phone with no signal, for as long as there was none. The
   * writes are issued before this returns, and it reports nothing: see below.
   */
  void recordExaminations(examined, held, registries.byChain, windowStart);

  return {
    studentId: student.id,
    attended,
    held,
    withheld: fromChains.size === 0 ? registers.denied : new Set([...fromChains, ...registers.denied]),
  };
}

/**
 * Writes down what the direct reads found, one document write per chain.
 *
 * The watermark claims `windowStart`, and that claim is sound because every
 * night of the window is known by the time this runs: the ones the registry
 * already covered, plus the ones just read. A failure here is deliberately
 * swallowed — the answer on screen is already correct, and a profile must not
 * break because a derived cache could not be updated.
 */
async function recordExaminations(
  unexamined: readonly TallyEvent[],
  heldNights: ReadonlySet<string>,
  registries: ReadonlyMap<string, SkippedNights>,
  windowStart: Date,
): Promise<void> {
  const byChain = new Map<string, { skipped: string[]; held: string[] }>();

  for (const event of unexamined) {
    if (!isChained(event)) continue;
    const key = chainKey(event);
    const bucket = byChain.get(key) ?? { skipped: [], held: [] };
    (heldNights.has(event.id) ? bucket.held : bucket.skipped).push(event.id);
    byChain.set(key, bucket);
  }

  await Promise.all(
    [...byChain].map(async ([key, { skipped, held }]) => {
      try {
        await recordExamination({
          chainKey: key,
          examinedFrom: windowStart,
          skipped,
          held,
          known: registries.get(key),
        });
      } catch {
        // Derived data. Worth retrying next time somebody looks, not worth a
        // banner on a page whose numbers are already right.
      }
    }),
  );
}

export function useProfileHistory(
  student: Student | null,
  events: readonly TallyEvent[],
  windowStart: Date,
): ProfileHistoryResult {
  const [answer, setResolved] = useState<Resolved | null>(null);
  const resolved = answer !== null && answer.studentId === student?.id ? answer : null;
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const inFlight = useRef('');

  // The stable identity of the question, so a ticking clock does not re-ask it.
  // `windowStart` moves every minute by construction and is deliberately absent:
  // a year's worth of history does not change because the far edge slid by sixty
  // seconds, and including it would re-read everything once a minute.
  // The folded duplicates are part of the question too: a merge that lands
  // while the profile is open changes whose nights these are.
  const key = useMemo(
    () =>
      student
        ? `${[student.id, ...(student.mergedFromStudentIds ?? [])].join('+')}:${events
            .map((event) => event.id)
            .sort()
            .join(',')}`
        : '',
    [student, events],
  );

  const latestWindowStart = useRef(windowStart);
  latestWindowStart.current = windowStart;

  useEffect(() => {
    if (!student || events.length === 0) {
      setResolved(null);
      setLoading(false);
      setError(null);
      return;
    }

    if (inFlight.current === key) return;
    inFlight.current = key;

    let cancelled = false;
    setLoading(true);

    resolve(student, events, latestWindowStart.current)
      .then((next) => {
        if (cancelled) return;
        setResolved(next);
        setError(null);
      })
      .catch((cause: unknown) => {
        // A rejection need not be an `Error`; without a fallback the banner's
        // `error` would be undefined and the failure would go unreported.
        if (!cancelled) setError(cause instanceof Error && cause.message ? cause.message : String(cause));
      })
      .finally(() => {
        if (cancelled) return;
        inFlight.current = '';
        setLoading(false);
      });

    return () => {
      cancelled = true;
      // Released here as well as in the `finally`, which never runs for a
      // cancelled read: without this, a profile closed mid-read keeps the
      // sentinel forever and opening the same student again is silently
      // ignored — a page that loads nothing and never stops saying so.
      //
      // Releasing it *here* rather than in the `finally`, as
      // `useEventSnapshots` does, because this effect depends on `key` alone:
      // there is no `version` to bump, so a cleanup only ever runs because the
      // question itself changed. What it costs is the case where the question
      // changes and changes back while the first read is still out — closing a
      // student and opening the same one again — which sends a second
      // identical read. Both land, the later one wins, and the page is right
      // either way; the same doubling happens on every mount in development,
      // where StrictMode runs the effect twice on purpose.
      inFlight.current = '';
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);

  /*
   * The previous answer, handed back whenever the new one says the same thing —
   * the same reason `useEventSnapshots` does it. The events arrive from a
   * ticking clock, so this array is rebuilt once a minute out of unchanged
   * parts, and republishing it makes the whole page recompute its groups.
   */
  const last = useRef<EventAttendanceSnapshot[]>([]);

  const snapshots = useMemo(() => {
    if (!student || !resolved) return last.current.length === 0 ? last.current : (last.current = []);

    const next = events
      /*
       * No snapshot at all for a night the reader was refused.
       *
       * Not one with `held: false`, which this page reads as "cancelled", and
       * not one with an empty `presentStudentIds`, which every derivation
       * downstream reads as "they were not there". Absent is the only honest
       * shape: the page can say what it left out, and nothing can accidentally
       * believe a claim that was never made.
       */
      .filter((event) => !resolved.withheld.has(event.id))
      .map<EventAttendanceSnapshot>((event) => ({
        event,
        // At most the subject student. This is a projection, not a register.
        presentStudentIds: resolved.attended.has(event.id) ? new Set([student.id]) : new Set(),
        // This projection answers "was this student here" and nothing else; it
        // never reads the registers, so it has no pickup to report.
        checkedOutStudentIds: new Set<string>(),
        held: resolved.held.has(event.id),
      }));

    const unchanged =
      next.length === last.current.length &&
      next.every(
        (entry, index) =>
          entry.event === last.current[index].event &&
          entry.held === last.current[index].held &&
          entry.presentStudentIds.has(student.id) ===
            last.current[index].presentStudentIds.has(student.id),
      );

    if (!unchanged) last.current = next;
    return last.current;
  }, [events, resolved, student]);

  return {
    snapshots,
    withheld: resolved?.withheld ?? EMPTY,
    loading,
    settled: resolved !== null || events.length === 0,
    error,
  };
}
