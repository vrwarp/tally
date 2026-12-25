/**
 * The property the check-in screen leans on: an equivalent question gets the
 * *same* answer, not a fresh copy of it.
 *
 * The list of history events this hook is asked about is derived from a ticking
 * clock, so its identity changes once a minute while its members do not. The
 * snapshots' identity is what decides whether `buildRoster` reruns and the
 * whole roster repaints — republishing an equal answer repainted two hundred
 * rows a minute for as long as a counselor had the screen open.
 */
import { act, renderHook, waitFor } from '@/test/rtl';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { forgetSnapshots, invalidateSnapshotCache, useEventSnapshots } from '@/hooks/useEventSnapshots';
import { endSessionMemory } from '@/lib/sessionMemory';
import type { TallyEvent } from '@/types';
import { makeEvent } from '../../tests/factories';

const fetchAttendanceByEvent = vi.hoisted(() => vi.fn());

vi.mock('@/services/attendance', () => ({ fetchAttendanceByEvent }));

describe('useEventSnapshots', () => {
  beforeEach(() => {
    invalidateSnapshotCache();
    fetchAttendanceByEvent.mockReset();
    fetchAttendanceByEvent.mockImplementation((ids: string[]) =>
      Promise.resolve({
        byEvent: new Map(
          ids.map((id) => [
            id,
            { present: new Set([`student-of-${id}`]), checkedOut: new Set<string>() },
          ]),
        ),
        denied: new Set<string>(),
      }),
    );
  });

  it('keeps the same answer while the same instances are asked about', async () => {
    const friday = makeEvent({ id: 'evt_1' });
    const sunday = makeEvent({ id: 'evt_2' });

    const { result, rerender } = renderHook(
      ({ events }: { events: TallyEvent[] }) => useEventSnapshots(events),
      { initialProps: { events: [friday, sunday] } },
    );

    await waitFor(() => expect(result.current.snapshots).toHaveLength(2));
    const settled = result.current.snapshots;

    // The same instances in a new array — exactly what a clock tick hands over.
    rerender({ events: [friday, sunday] });

    expect(result.current.snapshots).toBe(settled);
    // And no second read either: the cache already holds both nights.
    expect(fetchAttendanceByEvent).toHaveBeenCalledTimes(1);
  });

  it('asks again on an open screen once a refusal has been lifted', async () => {
    fetchAttendanceByEvent.mockResolvedValueOnce({
      byEvent: new Map(),
      denied: new Set(['evt_1']),
    });
    const events = [makeEvent({ id: 'evt_1' })];
    const { result } = renderHook(() => useEventSnapshots(events));
    await waitFor(() => expect(result.current.denied.has('evt_1')).toBe(true));

    act(() => forgetSnapshots());

    await waitFor(() => expect(result.current.snapshots).toHaveLength(1));
    expect(result.current.denied.size).toBe(0);
  });

  it('hands the next person to sign in nothing the last one read', async () => {
    const events = [makeEvent({ id: 'evt_1' })];
    const first = renderHook(() => useEventSnapshots(events));
    await waitFor(() => expect(first.result.current.snapshots).toHaveLength(1));
    first.unmount();

    endSessionMemory();
    fetchAttendanceByEvent.mockResolvedValue({ byEvent: new Map(), denied: new Set(['evt_1']) });

    const next = renderHook(() => useEventSnapshots(events));
    expect(next.result.current.snapshots).toHaveLength(0);
    await waitFor(() => expect(next.result.current.denied.has('evt_1')).toBe(true));
  });

  it('publishes a new answer when the window actually moves', async () => {
    const friday = makeEvent({ id: 'evt_1' });
    const sunday = makeEvent({ id: 'evt_2' });

    const { result, rerender } = renderHook(
      ({ events }: { events: TallyEvent[] }) => useEventSnapshots(events),
      { initialProps: { events: [friday, sunday] } },
    );

    await waitFor(() => expect(result.current.snapshots).toHaveLength(2));
    const settled = result.current.snapshots;

    rerender({ events: [friday] });

    expect(result.current.snapshots).not.toBe(settled);
    expect(result.current.snapshots).toHaveLength(1);
    expect(result.current.snapshots[0].event).toBe(friday);
  });

  it('publishes a second gathering it had to go and read', async () => {
    /*
     * The window moving to something the session does not hold: the render
     * that changed the list draws what is in the cache, which is nothing, and
     * the only thing that publishes the answer when it lands is the bump the
     * read does on its way out. A screen scrolling back through a term does
     * this on every step.
     */
    const friday = makeEvent({ id: 'evt_1' });
    const sunday = makeEvent({ id: 'evt_2' });

    const { result, rerender } = renderHook(
      ({ events }: { events: TallyEvent[] }) => useEventSnapshots(events),
      { initialProps: { events: [friday] } },
    );
    await waitFor(() => expect(result.current.snapshots).toHaveLength(1));

    rerender({ events: [sunday] });

    await waitFor(() => expect(result.current.snapshots).toHaveLength(1));
    expect(result.current.snapshots[0]!.event).toBe(sunday);
    expect(result.current.snapshots[0]!.presentStudentIds.size).toBeGreaterThan(0);
  });

  describe('a gathering the reader is not on', () => {
    const denyingSunday = (ids: string[]) =>
      Promise.resolve({
        byEvent: new Map(
          ids
            .filter((id) => id !== 'evt_2')
            .map((id) => [
              id,
              { present: new Set([`student-of-${id}`]), checkedOut: new Set<string>() },
            ]),
        ),
        denied: new Set(ids.filter((id) => id === 'evt_2')),
      });

    it('builds no snapshot for it, and still builds the others', async () => {
      /*
       * The single most important assertion in the feature. A snapshot with an
       * empty `presentStudentIds` is read by `sessionOutcome` as
       * `presumed-cancelled`, which drops the night out of `buildChainHistory`,
       * inflates the dashboard's skipped count, and counts as an absence for
       * every student in `computeMiaByGathering` — a phone call to a family
       * about a gathering the reader was merely not allowed to look at.
       *
       * So: absent, not empty.
       */
      fetchAttendanceByEvent.mockImplementation(denyingSunday);

      const friday = makeEvent({ id: 'evt_1' });
      const sunday = makeEvent({ id: 'evt_2' });

      const { result } = renderHook(
        ({ events }: { events: TallyEvent[] }) => useEventSnapshots(events),
        { initialProps: { events: [friday, sunday] } },
      );

      await waitFor(() => expect(result.current.snapshots).toHaveLength(1));
      expect(result.current.snapshots[0].event).toBe(friday);
      expect(result.current.denied).toEqual(new Set(['evt_2']));
    });

    it('stops asking, because the answer will not change', async () => {
      // A refusal is a settled fact about who the reader is. Nothing is written
      // to the cache for it, so without a memory of its own the hook would
      // re-ask on every render for the rest of the session.
      fetchAttendanceByEvent.mockImplementation(denyingSunday);

      const friday = makeEvent({ id: 'evt_1' });
      const sunday = makeEvent({ id: 'evt_2' });

      const { result, rerender } = renderHook(
        ({ events }: { events: TallyEvent[] }) => useEventSnapshots(events),
        { initialProps: { events: [friday, sunday] } },
      );

      await waitFor(() => expect(result.current.denied.size).toBe(1));
      rerender({ events: [friday, sunday] });

      expect(fetchAttendanceByEvent).toHaveBeenCalledTimes(1);
    });

    it('reports only the refusals this caller asked about', async () => {
      // A screen showing Friday must not be handed a refusal about Sunday it
      // has no way to interpret or explain.
      fetchAttendanceByEvent.mockImplementation(denyingSunday);

      const friday = makeEvent({ id: 'evt_1' });
      const sunday = makeEvent({ id: 'evt_2' });

      const { result, rerender } = renderHook(
        ({ events }: { events: TallyEvent[] }) => useEventSnapshots(events),
        { initialProps: { events: [friday, sunday] } },
      );

      await waitFor(() => expect(result.current.denied.size).toBe(1));
      rerender({ events: [friday] });

      expect(result.current.denied.size).toBe(0);
    });
  });

  it('retries a second window that failed, having already retried the first', async () => {
    /*
     * The retry is armed by the same bump that publishes an answer, so a hook
     * that has already used it once has to arm it again for the next question.
     * A phone walking into a hall drops a request per window, and the second
     * window is the one somebody is actually waiting on.
     */
    const friday = makeEvent({ id: 'evt_1' });
    const sunday = makeEvent({ id: 'evt_2' });
    fetchAttendanceByEvent.mockRejectedValue(new Error('offline'));

    const { result, rerender } = renderHook(
      ({ events }: { events: TallyEvent[] }) => useEventSnapshots(events),
      { initialProps: { events: [friday] } },
    );
    await waitFor(() => expect(fetchAttendanceByEvent).toHaveBeenCalledTimes(2));

    fetchAttendanceByEvent.mockClear();
    rerender({ events: [sunday] });

    // Once, and then once more: the same allowance the first window had.
    await waitFor(() => expect(fetchAttendanceByEvent).toHaveBeenCalledTimes(2));
    expect(result.current.error).toBe('offline');
  });

  it('retries a failed read once, and then leaves it alone', async () => {
    /*
     * This used to be no retries at all, by accident: `version` was bumped only
     * on success and the effect depends on `[key, version]`, so one dropped
     * request wedged the hook for the rest of the session with no path back.
     * On a phone walking into a church hall that is an ordinary event.
     *
     * One, not more — bumping unconditionally is a hot loop against Firestore
     * on a screen nobody is watching.
     */
    fetchAttendanceByEvent.mockRejectedValue(new Error('network request failed'));

    const friday = makeEvent({ id: 'evt_1' });

    const { result } = renderHook(
      ({ events }: { events: TallyEvent[] }) => useEventSnapshots(events),
      { initialProps: { events: [friday] } },
    );

    await waitFor(() => expect(fetchAttendanceByEvent).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(result.current.error).toBe('network request failed'));

    // Settle, and confirm it stayed settled rather than spinning.
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(fetchAttendanceByEvent).toHaveBeenCalledTimes(2);
  });

  it('stops asking about a night the read came back silent on', async () => {
    /*
     * The same hot loop as the retry above, reached from the happy path.
     *
     * The bump a successful read does on its way out is a dependency of the
     * effect, and `missing` is worked out from the cache — so an answer that
     * moved neither the cache nor the refusals puts the hook straight back on
     * the same question and holds it there, reading as fast as Firestore will
     * answer, on a screen nobody is watching.
     *
     * `fetchAttendanceByEvent` answers every id with a register or a refusal,
     * so nothing in this app produces that answer — a stub does. The loop is
     * real all the same: this exact test against the code before the guard
     * went in reads five hundred times in fifty milliseconds.
     */
    fetchAttendanceByEvent.mockResolvedValue({ byEvent: new Map(), denied: new Set<string>() });

    const { result } = renderHook(() => useEventSnapshots([makeEvent({ id: 'evt_1' })]));
    await waitFor(() => expect(result.current.loading).toBe(false));

    // Settle, and confirm it stayed settled rather than spinning.
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(fetchAttendanceByEvent).toHaveBeenCalledTimes(1);
    expect(result.current.snapshots).toEqual([]);
  });

  describe('what counts as the same answer', () => {
    /**
     * The three fields the identity check compares, moved one at a time.
     *
     * A field left out of that comparison is an edit to a past register that
     * the check-in screen never repaints for — the predictive roster goes on
     * predicting from what it read the first time.
     */
    function stableFetch(present: Set<string>, checkedOut: Set<string>) {
      return (ids: string[]) =>
        Promise.resolve({
          byEvent: new Map(ids.map((id) => [id, { present, checkedOut }])),
          denied: new Set<string>(),
        });
    }

    it('is the same array when only the caller’s event objects are new', async () => {
      // The list is derived from a ticking clock, so this happens once a
      // minute for as long as the screen is open.
      const friday = makeEvent({ id: 'evt_1' });
      const { result, rerender } = renderHook(
        ({ events }: { events: TallyEvent[] }) => useEventSnapshots(events),
        { initialProps: { events: [friday] } },
      );
      await waitFor(() => expect(result.current.snapshots).toHaveLength(1));
      const first = result.current.snapshots;

      rerender({ events: [friday] });

      expect(result.current.snapshots).toBe(first);
    });

    it('is a new array when one gathering of several changed', async () => {
      /*
       * Every entry has to match, not any of them. A comparison satisfied by
       * one unchanged row would hold the whole list still while a register
       * beside it moved — and this list is what a dashboard counts.
       */
      const friday = makeEvent({ id: 'evt_1', title: 'Friday' });
      const sunday = makeEvent({ id: 'evt_2', title: 'Sunday' });
      const { result, rerender } = renderHook(
        ({ events }: { events: TallyEvent[] }) => useEventSnapshots(events),
        { initialProps: { events: [friday, sunday] } },
      );
      await waitFor(() => expect(result.current.snapshots).toHaveLength(2));
      const first = result.current.snapshots;

      // The first is the same object; only the second was edited.
      rerender({ events: [friday, makeEvent({ id: 'evt_2', title: 'Sunday morning' })] });

      expect(result.current.snapshots).not.toBe(first);
      expect(result.current.snapshots[1]?.event.title).toBe('Sunday morning');
    });

    it('is a new array when the gathering itself was edited', async () => {
      const friday = makeEvent({ id: 'evt_1', title: 'Footprints' });
      const { result, rerender } = renderHook(
        ({ events }: { events: TallyEvent[] }) => useEventSnapshots(events),
        { initialProps: { events: [friday] } },
      );
      await waitFor(() => expect(result.current.snapshots).toHaveLength(1));
      const first = result.current.snapshots;

      // Same id, same register, different gathering — a title corrected on
      // another device. The snapshot wraps the event, so it has to be re-wrapped.
      rerender({ events: [makeEvent({ id: 'evt_1', title: 'Footprints (moved)' })] });

      expect(result.current.snapshots).not.toBe(first);
      expect(result.current.snapshots[0]?.event.title).toBe('Footprints (moved)');
    });

    /*
     * The cache is module-wide, so the way one hook's register changes under
     * it is another screen re-reading the same night — the dashboard and the
     * check-in roster ask for overlapping windows all evening. The list here
     * never changes and neither does the event object, so the two set fields
     * are the only thing left that can decide.
     */
    async function reReadElsewhere(present: Set<string>, checkedOut: Set<string>) {
      invalidateSnapshotCache('evt_1');
      fetchAttendanceByEvent.mockImplementation(stableFetch(present, checkedOut));
      const elsewhere = renderHook(() => useEventSnapshots([makeEvent({ id: 'evt_1' })]));
      await waitFor(() => expect(elsewhere.result.current.snapshots).toHaveLength(1));
      elsewhere.unmount();
    }

    it('is a new array when the register of who came changed', async () => {
      const checkedOut = new Set<string>();
      fetchAttendanceByEvent.mockImplementation(stableFetch(new Set(['pco_1']), checkedOut));

      const friday = makeEvent({ id: 'evt_1' });
      const { result, rerender } = renderHook(
        ({ events }: { events: TallyEvent[] }) => useEventSnapshots(events),
        { initialProps: { events: [friday] } },
      );
      await waitFor(() => expect(result.current.snapshots).toHaveLength(1));
      const first = result.current.snapshots;

      // Somebody was added to a past register. `checkedOut` is the very same
      // object, so this is the "present" field on its own.
      await reReadElsewhere(new Set(['pco_1', 'pco_2']), checkedOut);
      rerender({ events: [friday] });

      expect(result.current.snapshots).not.toBe(first);
      expect(result.current.snapshots[0]?.presentStudentIds.has('pco_2')).toBe(true);
    });

    it('is a new array when only who was checked out changed', async () => {
      const present = new Set(['pco_1']);
      fetchAttendanceByEvent.mockImplementation(stableFetch(present, new Set<string>()));

      const friday = makeEvent({ id: 'evt_1' });
      const { result, rerender } = renderHook(
        ({ events }: { events: TallyEvent[] }) => useEventSnapshots(events),
        { initialProps: { events: [friday] } },
      );
      await waitFor(() => expect(result.current.snapshots).toHaveLength(1));
      const first = result.current.snapshots;

      // `present` is the same object; only the pickup register moved.
      await reReadElsewhere(present, new Set(['pco_1']));
      rerender({ events: [friday] });

      expect(result.current.snapshots).not.toBe(first);
      expect(result.current.snapshots[0]?.checkedOutStudentIds.has('pco_1')).toBe(true);
      expect(result.current.snapshots[0]?.presentStudentIds).toBe(present);
    });
  });

  describe('an answer that arrives after the question changed', () => {
    /** A fetch this test decides the fate of. */
    function held() {
      let settle: { resolve: (value: unknown) => void; reject: (cause: Error) => void } = {
        resolve: () => {},
        reject: () => {},
      };
      fetchAttendanceByEvent.mockImplementationOnce(
        () => new Promise((resolve, reject) => (settle = { resolve, reject })),
      );
      return { settle: () => settle };
    }

    it('does not report a failure the screen has already moved on from', async () => {
      /*
       * A window scrolled past while its read was still out. The error belongs
       * to a question nobody is asking any more, and putting it on screen would
       * cover the window that *is* being read with the last one's bad news.
       */
      const first = held();
      const friday = makeEvent({ id: 'evt_1' });
      const sunday = makeEvent({ id: 'evt_2' });

      const { result, rerender } = renderHook(
        ({ events }: { events: TallyEvent[] }) => useEventSnapshots(events),
        { initialProps: { events: [friday] } },
      );
      await waitFor(() => expect(fetchAttendanceByEvent).toHaveBeenCalledTimes(1));

      rerender({ events: [sunday] });
      await waitFor(() => expect(result.current.snapshots).toHaveLength(1));

      await act(async () => {
        first.settle().reject(new Error('offline'));
        await Promise.resolve();
      });

      expect(result.current.error).toBeNull();
      expect(result.current.snapshots[0]!.event).toBe(sunday);
    });

    it('does not clear a failure with an answer nobody was waiting for', async () => {
      /*
       * The mirror of the test above, and the more dangerous direction. The
       * window on screen failed and is saying so; the read for the window
       * before it then lands, successfully. Taking the banner down on the
       * strength of that tells a counselor the window in front of them has
       * loaded and has nobody on it — which is the one reading this hook must
       * never produce by accident.
       */
      const first = held();
      fetchAttendanceByEvent.mockRejectedValue(new Error('offline'));
      const friday = makeEvent({ id: 'evt_1' });
      const sunday = makeEvent({ id: 'evt_2' });

      // Every frame, not just the last one: the banner coming back a render
      // later is still a banner that blinked off under somebody's thumb.
      const seen: (string | null)[] = [];
      const { result, rerender } = renderHook(
        ({ events }: { events: TallyEvent[] }) => {
          const state = useEventSnapshots(events);
          seen.push(state.error);
          return state;
        },
        { initialProps: { events: [friday] } },
      );
      await waitFor(() => expect(fetchAttendanceByEvent).toHaveBeenCalledTimes(1));

      rerender({ events: [sunday] });
      await waitFor(() => expect(result.current.error).toBe('offline'));
      const failed = seen.length;

      await act(async () => {
        first.settle().resolve({
          byEvent: new Map([['evt_1', { present: new Set(['pco_1']), checkedOut: new Set() }]]),
          denied: new Set<string>(),
        });
        await Promise.resolve();
      });

      expect(result.current.error).toBe('offline');
      expect(seen.slice(failed)).not.toContain(null);
    });

    it('does not take the spinner down for a read nobody is waiting on', async () => {
      // The same shape, one step earlier: the abandoned read settling must not
      // announce that the window on screen has finished loading.
      const first = held();
      const second = held();
      const friday = makeEvent({ id: 'evt_1' });
      const sunday = makeEvent({ id: 'evt_2' });

      const { result, rerender } = renderHook(
        ({ events }: { events: TallyEvent[] }) => useEventSnapshots(events),
        { initialProps: { events: [friday] } },
      );
      await waitFor(() => expect(fetchAttendanceByEvent).toHaveBeenCalledTimes(1));

      rerender({ events: [sunday] });
      await waitFor(() => expect(fetchAttendanceByEvent).toHaveBeenCalledTimes(2));
      expect(result.current.loading).toBe(true);

      await act(async () => {
        first.settle().resolve({ byEvent: new Map(), denied: new Set<string>() });
        await Promise.resolve();
      });

      expect(result.current.loading).toBe(true);

      await act(async () => {
        second.settle().resolve({
          byEvent: new Map([['evt_2', { present: new Set(['pco_1']), checkedOut: new Set() }]]),
          denied: new Set<string>(),
        });
        await Promise.resolve();
      });

      await waitFor(() => expect(result.current.loading).toBe(false));
    });

    describe('a question abandoned and asked again', () => {
      /*
       * The sentinel that stops two identical reads going out at once is
       * released in the `finally`, and the `finally` returns early for a read
       * whose caller moved on. So a question abandoned mid-read kept it for the
       * rest of the session, and asking that same question again was dropped on
       * the floor. On CheckInPage the tell is `loading: false` with no snapshots
       * at all, which leaves the predictive roster pending for as long as the
       * counselor has the screen open.
       */
      it('goes and reads it, rather than sitting on a sentinel nobody released', async () => {
        const first = held();
        const friday = makeEvent({ id: 'evt_1' });

        const { result, rerender } = renderHook(
          ({ events }: { events: TallyEvent[] }) => useEventSnapshots(events),
          { initialProps: { events: [friday] } },
        );
        await waitFor(() => expect(fetchAttendanceByEvent).toHaveBeenCalledTimes(1));

        rerender({ events: [] });

        // It lands carrying nothing for that night, so there is no register in
        // the session to answer the question with when it comes back — this is
        // the shape where the hook really does have to go and ask again.
        await act(async () => {
          first.settle().resolve({ byEvent: new Map(), denied: new Set<string>() });
          await Promise.resolve();
        });

        rerender({ events: [friday] });

        // The spinner, first: `loading: false` over an empty list is the wedge
        // as the screen shows it.
        expect(result.current.loading).toBe(true);
        await waitFor(() => expect(fetchAttendanceByEvent).toHaveBeenCalledTimes(2));
        await waitFor(() => expect(result.current.snapshots).toHaveLength(1));
      });

      it('goes and reads it after a detour through a window it already holds', async () => {
        // The same sentinel reached the other way round. The detour is a window
        // the session holds outright, so the effect returns at the cache check,
        // above the sentinel — nothing on that path was ever going to release
        // it, and the dropped read is the only thing that can.
        const friday = makeEvent({ id: 'evt_1' });
        const sunday = makeEvent({ id: 'evt_2' });

        const { result, rerender } = renderHook(
          ({ events }: { events: TallyEvent[] }) => useEventSnapshots(events),
          { initialProps: { events: [friday] } },
        );
        await waitFor(() => expect(result.current.loading).toBe(false));

        const dropped = held();
        rerender({ events: [sunday] });
        await waitFor(() => expect(fetchAttendanceByEvent).toHaveBeenCalledTimes(2));

        rerender({ events: [friday] });
        expect(fetchAttendanceByEvent).toHaveBeenCalledTimes(2);

        // The phone loses it on the way back in. Nobody is waiting for that
        // answer any more, so it is not news — but it is the end of the read.
        await act(async () => {
          dropped.settle().reject(new Error('offline'));
          await Promise.resolve();
        });

        rerender({ events: [sunday] });

        await waitFor(() => expect(fetchAttendanceByEvent).toHaveBeenCalledTimes(3));
        expect(fetchAttendanceByEvent).toHaveBeenLastCalledWith(['evt_2']);
        await waitFor(() => expect(result.current.snapshots).toHaveLength(1));
      });

      it('goes and reads it when the grid is shut mid-read and opened again', async () => {
        /*
         * `AttendanceGridModal` asks with `open ? occurrences : EMPTY`, so
         * shutting it hands this hook the same shared empty array every time and
         * opening it hands back the very same `occurrences` array it had before.
         * Shut and open is one mis-tap, and until the sentinel was released it
         * left the grid empty for the rest of the session.
         */
        const CLOSED: TallyEvent[] = [];
        const occurrences = [makeEvent({ id: 'evt_1' })];
        const dropped = held();

        const { result, rerender } = renderHook(
          ({ events }: { events: TallyEvent[] }) => useEventSnapshots(events),
          { initialProps: { events: occurrences } },
        );
        await waitFor(() => expect(fetchAttendanceByEvent).toHaveBeenCalledTimes(1));

        // Shut on the read, which is left out there, and opened again while it
        // still is. The grid is asking the question again by the time its
        // first read dies on the way back in.
        rerender({ events: CLOSED });
        rerender({ events: occurrences });
        await act(async () => {
          dropped.settle().reject(new Error('offline'));
          await Promise.resolve();
        });

        await waitFor(() => expect(fetchAttendanceByEvent).toHaveBeenCalledTimes(2));
        await waitFor(() => expect(result.current.snapshots).toHaveLength(1));
      });
    });
  });

  describe('the identity of the question', () => {
    it('is the same however the caller ordered the list', async () => {
      // Reordered while the first read is still out — a screen flipping from
      // newest-first to oldest-first mid-request. Two reads for the same two
      // gatherings is the thing the sort is there to prevent.
      let land: (value: unknown) => void = () => {};
      fetchAttendanceByEvent.mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            land = resolve;
          }),
      );

      const friday = makeEvent({ id: 'evt_1' });
      const sunday = makeEvent({ id: 'evt_2' });
      const { result, rerender } = renderHook(
        ({ events }: { events: TallyEvent[] }) => useEventSnapshots(events),
        { initialProps: { events: [friday, sunday] } },
      );
      await waitFor(() => expect(fetchAttendanceByEvent).toHaveBeenCalledTimes(1));

      rerender({ events: [sunday, friday] });
      await act(async () => {});

      expect(fetchAttendanceByEvent).toHaveBeenCalledTimes(1);

      await act(async () => {
        land({
          byEvent: new Map([
            ['evt_1', { present: new Set<string>(), checkedOut: new Set<string>() }],
            ['evt_2', { present: new Set<string>(), checkedOut: new Set<string>() }],
          ]),
          denied: new Set<string>(),
        });
      });
      await waitFor(() => expect(result.current.loading).toBe(false));
      expect(fetchAttendanceByEvent).toHaveBeenCalledTimes(1);
    });

    it('tells two gatherings from one whose id runs them together', async () => {
      const { result, rerender } = renderHook(
        ({ events }: { events: TallyEvent[] }) => useEventSnapshots(events),
        { initialProps: { events: [makeEvent({ id: 'a' }), makeEvent({ id: 'b' })] } },
      );
      await waitFor(() => expect(result.current.loading).toBe(false));

      rerender({ events: [makeEvent({ id: 'ab' })] });

      await waitFor(() => expect(fetchAttendanceByEvent).toHaveBeenCalledTimes(2));
    });
  });

  describe('a read the caller stopped waiting for', () => {
    it('is still written down, because the register it carries is true', async () => {
      /*
       * The list moving on says nobody is waiting for this answer. It does not
       * say the answer is wrong — the register landed, it was paid for, and
       * nothing has happened to the night it describes. Throwing it away made
       * the hook ask for it all over again the moment the screen scrolled back,
       * which on a term of Fridays is a read per step in each direction.
       *
       * What really would make it stale is the cache having been dropped while
       * it was out, and that is the epoch's job, not `cancelled`'s.
       */
      let land: (value: unknown) => void = () => {};
      fetchAttendanceByEvent.mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            land = resolve;
          }),
      );

      const { result, rerender } = renderHook(
        ({ events }: { events: TallyEvent[] }) => useEventSnapshots(events),
        { initialProps: { events: [makeEvent({ id: 'evt_1' })] } },
      );
      rerender({ events: [makeEvent({ id: 'evt_2' })] });

      await act(async () => {
        land({
          byEvent: new Map([['evt_1', { present: new Set(['pco_1']), checkedOut: new Set() }]]),
          denied: new Set<string>(),
        });
      });
      await waitFor(() => expect(result.current.loading).toBe(false));

      // Only the gathering that is still being asked about.
      expect(result.current.snapshots.map((snapshot) => snapshot.event.id)).toEqual(['evt_2']);

      // And coming back to that night is answered out of the session rather
      // than paid for a second time.
      const before = fetchAttendanceByEvent.mock.calls.length;
      rerender({ events: [makeEvent({ id: 'evt_1' })] });
      await waitFor(() => expect(result.current.snapshots).toHaveLength(1));
      expect(result.current.snapshots[0]!.presentStudentIds.has('pco_1')).toBe(true);
      expect(fetchAttendanceByEvent.mock.calls.length).toBe(before);
    });

    it('is thrown away when the cache was dropped while it was out', async () => {
      /*
       * The other half of the same rule, and the reason `cancelled` could not
       * be the one enforcing it. Somebody edits a past register on another
       * device, the access stream clears that night out of the session — and a
       * read issued before any of that lands holding the register as it was.
       * Writing it back would restore exactly the rows the invalidation existed
       * to drop, and every screen for the rest of the session would believe
       * them.
       */
      let land: (value: unknown) => void = () => {};
      fetchAttendanceByEvent.mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            land = resolve;
          }),
      );

      const first = renderHook(() => useEventSnapshots([makeEvent({ id: 'evt_1' })]));
      await waitFor(() => expect(fetchAttendanceByEvent).toHaveBeenCalledTimes(1));

      invalidateSnapshotCache('evt_1');

      await act(async () => {
        land({
          byEvent: new Map([['evt_1', { present: new Set(['stale_1']), checkedOut: new Set() }]]),
          denied: new Set<string>(),
        });
      });

      /*
       * The hook that asked is still on screen, and this is the half that was
       * missed: dropping the answer leaves the night unread, and nothing else
       * is going to ask on its behalf — the list has not changed, so the effect
       * has no reason to run again. It has to go back for it itself, or it sits
       * at `loading: false` with nothing to show for the rest of the session.
       */
      await waitFor(() => expect(fetchAttendanceByEvent).toHaveBeenCalledTimes(2));
      await waitFor(() => expect(first.result.current.snapshots).toHaveLength(1));
      expect(first.result.current.snapshots[0]!.presentStudentIds.has('stale_1')).toBe(false);
      first.unmount();

      // And nothing of the discarded read survived into the cache, so a screen
      // arriving later is shown the register as it is now rather than the one
      // the invalidation existed to throw away.
      const { result } = renderHook(() => useEventSnapshots([makeEvent({ id: 'evt_1' })]));

      await waitFor(() => expect(result.current.snapshots).toHaveLength(1));
      expect(result.current.snapshots[0]!.presentStudentIds.has('stale_1')).toBe(false);
      expect(result.current.snapshots[0]!.presentStudentIds.has('student-of-evt_1')).toBe(true);
    });

    it('goes back for a night dropped by an invalidation about some other one', async () => {
      /*
       * The realistic shape, and the one that makes the case above more than a
       * curiosity. The epoch is one number for the whole cache, but
       * `invalidateSnapshotCache` is called with a single id: a counselor
       * tapping a name fires `forgetCachedHistory` for *tonight*, and any
       * history read for past nights that happens to be in the air is thrown
       * away with it. Those nights are still wanted, so the hook has to ask
       * again rather than quietly give up on them.
       */
      let land: (value: unknown) => void = () => {};
      fetchAttendanceByEvent.mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            land = resolve;
          }),
      );

      const { result } = renderHook(() => useEventSnapshots([makeEvent({ id: 'evt_1' })]));
      await waitFor(() => expect(fetchAttendanceByEvent).toHaveBeenCalledTimes(1));

      invalidateSnapshotCache('evt_tonight');

      await act(async () => {
        land({
          byEvent: new Map([['evt_1', { present: new Set(['stale_1']), checkedOut: new Set() }]]),
          denied: new Set<string>(),
        });
      });

      await waitFor(() => expect(result.current.snapshots).toHaveLength(1));
      expect(fetchAttendanceByEvent).toHaveBeenCalledTimes(2);
      expect(result.current.loading).toBe(false);
    });

    it('shows what it wrote to a hook that has come back to that night', async () => {
      /*
       * Nothing re-renders when a read nobody is waiting for lands, so the
       * registers it just wrote would sit in the cache unseen. The grid shut
       * mid-read and opened again is exactly that shape: by the time the first
       * read lands the hook is asking the same question a second time, and
       * without a nudge it draws an empty night until something unrelated
       * repaints it.
       */
      let land: (value: unknown) => void = () => {};
      fetchAttendanceByEvent.mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            land = resolve;
          }),
      );

      const friday = makeEvent({ id: 'evt_1' });
      const { result, rerender } = renderHook(
        ({ events }: { events: TallyEvent[] }) => useEventSnapshots(events),
        { initialProps: { events: [friday] } },
      );
      await waitFor(() => expect(fetchAttendanceByEvent).toHaveBeenCalledTimes(1));

      // Away and straight back, while the read is still out.
      rerender({ events: [] });
      rerender({ events: [friday] });

      await act(async () => {
        land({
          byEvent: new Map([['evt_1', { present: new Set(['pco_1']), checkedOut: new Set() }]]),
          denied: new Set<string>(),
        });
        await Promise.resolve();
      });

      await waitFor(() => expect(result.current.snapshots).toHaveLength(1));
      expect(result.current.snapshots[0]!.presentStudentIds.has('pco_1')).toBe(true);
      // And the night was answered by the read that was already out: nobody
      // was sent back to Firestore for a register the session had in hand.
      expect(fetchAttendanceByEvent).toHaveBeenCalledTimes(1);
      expect(result.current.loading).toBe(false);
    });
  });

  describe('loading, after the first answer', () => {
    it('goes back up while a wider window is being read', async () => {
      const friday = makeEvent({ id: 'evt_1' });
      let land: (value: unknown) => void = () => {};

      const { result, rerender } = renderHook(
        ({ events }: { events: TallyEvent[] }) => useEventSnapshots(events),
        { initialProps: { events: [friday] } },
      );
      await waitFor(() => expect(result.current.loading).toBe(false));

      fetchAttendanceByEvent.mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            land = resolve;
          }),
      );
      rerender({ events: [friday, makeEvent({ id: 'evt_2' })] });

      // The insights screen shows a skeleton off this; without it the tiles sit
      // on last window's numbers while a wider one is being read.
      await waitFor(() => expect(result.current.loading).toBe(true));

      await act(async () => {
        land({ byEvent: new Map(), denied: new Set<string>() });
      });
    });
  });

  describe('asking about nothing at all', () => {
    it('takes the previous failure down with the question', async () => {
      fetchAttendanceByEvent.mockRejectedValue(new Error('network request failed'));

      const { result, rerender } = renderHook(
        ({ events }: { events: TallyEvent[] }) => useEventSnapshots(events),
        { initialProps: { events: [makeEvent({ id: 'evt_1' })] } },
      );
      await waitFor(() => expect(result.current.error).toBe('network request failed'));

      // Navigating to a gathering with no history behind it. The banner was
      // about a question nobody is asking any more.
      rerender({ events: [] });

      await waitFor(() => expect(result.current.error).toBeNull());
      expect(result.current.loading).toBe(false);
    });
  });

  describe('asking again about nights it already holds', () => {
    it('takes the previous failure down with the question', async () => {
      const friday = makeEvent({ id: 'evt_1' });
      const sunday = makeEvent({ id: 'evt_2' });

      const { result, rerender } = renderHook(
        ({ events }: { events: TallyEvent[] }) => useEventSnapshots(events),
        { initialProps: { events: [friday] } },
      );
      await waitFor(() => expect(result.current.snapshots).toHaveLength(1));

      // The next window fails, and spends its one retry failing.
      fetchAttendanceByEvent.mockRejectedValue(new Error('offline'));
      rerender({ events: [sunday] });
      await waitFor(() => expect(fetchAttendanceByEvent).toHaveBeenCalledTimes(3));
      await waitFor(() => expect(result.current.error).toBe('offline'));

      // Back to the night already read. Nothing is asked, so nothing can
      // succeed — and a failure that belonged to Sunday's question was left
      // standing over Friday's answer.
      rerender({ events: [friday] });

      await waitFor(() => expect(result.current.error).toBeNull());
      expect(result.current.loading).toBe(false);
      expect(result.current.snapshots).toHaveLength(1);
    });
  });

  describe('a refusal that belongs to somebody else’s screen', () => {
    it('hands back the shared empty set rather than a fresh one', async () => {
      fetchAttendanceByEvent.mockImplementation((ids: string[]) =>
        Promise.resolve({
          byEvent: new Map(),
          denied: new Set(ids),
        }),
      );

      const restricted = renderHook(() => useEventSnapshots([makeEvent({ id: 'evt_secret' })]));
      await waitFor(() => expect(restricted.result.current.denied.size).toBe(1));
      restricted.unmount();

      // Two other screens, neither of which asked about the refused gathering.
      fetchAttendanceByEvent.mockImplementation((ids: string[]) =>
        Promise.resolve({
          byEvent: new Map(
            ids.map((id) => [id, { present: new Set<string>(), checkedOut: new Set<string>() }]),
          ),
          denied: new Set<string>(),
        }),
      );
      const one = renderHook(() => useEventSnapshots([makeEvent({ id: 'evt_1' })]));
      const two = renderHook(() => useEventSnapshots([makeEvent({ id: 'evt_2' })]));
      await waitFor(() => expect(one.result.current.loading).toBe(false));
      await waitFor(() => expect(two.result.current.loading).toBe(false));

      expect(one.result.current.denied).toBe(two.result.current.denied);
      expect(one.result.current.denied.size).toBe(0);
    });
  });

  it('is not loading when there is nothing to ask about', () => {
    // Every screen with no history to read renders this, and a spinner over an
    // empty list is a screen that never finishes.
    const { result } = renderHook(() => useEventSnapshots([]));

    expect(result.current.loading).toBe(false);
    expect(result.current.snapshots).toEqual([]);
    expect(fetchAttendanceByEvent).not.toHaveBeenCalled();
  });

  it('is not loading on the very first frame either', () => {
    /*
     * Not just by the time the effect has run: a screen with no history to
     * read paints once before that, and a spinner in that frame is a flicker
     * on every profile of a student who has never been checked in.
     */
    const seen: boolean[] = [];
    renderHook(() => {
      const state = useEventSnapshots([]);
      seen.push(state.loading);
      return state;
    });

    expect(seen[0]).toBe(false);
  });

  it('is loading from the first render when there is', () => {
    const seen: boolean[] = [];
    renderHook(() => {
      const state = useEventSnapshots([makeEvent({ id: 'evt_1' })]);
      seen.push(state.loading);
      return state;
    });

    expect(seen[0]).toBe(true);
  });

  it('settles without asking again when the session already holds the answer', async () => {
    const friday = makeEvent({ id: 'evt_1' });
    const first = renderHook(() => useEventSnapshots([friday]));
    await waitFor(() => expect(first.result.current.loading).toBe(false));
    first.unmount();

    const { result } = renderHook(() => useEventSnapshots([friday]));

    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(fetchAttendanceByEvent).toHaveBeenCalledTimes(1);
    expect(result.current.snapshots).toHaveLength(1);
  });

  it('asks only about the instances it does not hold', async () => {
    const friday = makeEvent({ id: 'evt_1' });
    const sunday = makeEvent({ id: 'evt_2' });
    const first = renderHook(() => useEventSnapshots([friday]));
    await waitFor(() => expect(first.result.current.loading).toBe(false));

    renderHook(() => useEventSnapshots([friday, sunday]));

    await waitFor(() => expect(fetchAttendanceByEvent).toHaveBeenCalledTimes(2));
    expect(fetchAttendanceByEvent).toHaveBeenLastCalledWith(['evt_2']);
  });

  it('reads a gathering with nobody checked in as one that did not happen', async () => {
    // The set here is the whole register, so empty really does mean nobody
    // came — which is the reading every window over history depends on.
    fetchAttendanceByEvent.mockResolvedValue({
      byEvent: new Map([['evt_1', { present: new Set<string>(), checkedOut: new Set<string>() }]]),
      denied: new Set<string>(),
    });

    const { result } = renderHook(() => useEventSnapshots([makeEvent({ id: 'evt_1' })]));

    await waitFor(() => expect(result.current.snapshots).toHaveLength(1));
    expect(result.current.snapshots[0]?.held).toBe(false);
  });

  it('reads a gathering with somebody checked in as held', async () => {
    const { result } = renderHook(() => useEventSnapshots([makeEvent({ id: 'evt_1' })]));

    await waitFor(() => expect(result.current.snapshots).toHaveLength(1));
    expect(result.current.snapshots[0]?.held).toBe(true);
  });

  it('keeps who was checked out apart from who was checked in', async () => {
    // A gathering nobody remembered to check out of still happened.
    fetchAttendanceByEvent.mockResolvedValue({
      byEvent: new Map([
        ['evt_1', { present: new Set(['pco_1', 'pco_2']), checkedOut: new Set(['pco_1']) }],
      ]),
      denied: new Set<string>(),
    });

    const { result } = renderHook(() => useEventSnapshots([makeEvent({ id: 'evt_1' })]));

    await waitFor(() => expect(result.current.snapshots).toHaveLength(1));
    expect([...(result.current.snapshots[0]?.presentStudentIds ?? [])]).toEqual(['pco_1', 'pco_2']);
    expect([...(result.current.snapshots[0]?.checkedOutStudentIds ?? [])]).toEqual(['pco_1']);
  });

  it('hands back the same empty set of refusals on every screen that has none', async () => {
    const friday = makeEvent({ id: 'evt_1' });
    const first = renderHook(() => useEventSnapshots([friday]));
    await waitFor(() => expect(first.result.current.loading).toBe(false));

    const second = renderHook(() => useEventSnapshots([makeEvent({ id: 'evt_2' })]));
    await waitFor(() => expect(second.result.current.loading).toBe(false));

    expect(first.result.current.denied).toBe(second.result.current.denied);
  });

  it('reports the failure and stops loading', async () => {
    fetchAttendanceByEvent.mockRejectedValue(new Error('unavailable'));

    const { result } = renderHook(() => useEventSnapshots([makeEvent({ id: 'evt_1' })]));

    await waitFor(() => expect(result.current.error).toBe('unavailable'));
    expect(result.current.loading).toBe(false);
  });

  it('publishes what the retry read, not just the fact that it worked', async () => {
    // The version bump on success is what makes the memo look at the cache
    // again. Clearing the error re-renders on its own, so a hook that stopped
    // bumping would look recovered and go on showing nothing.
    fetchAttendanceByEvent.mockRejectedValueOnce(new Error('network request failed'));

    const { result } = renderHook(() => useEventSnapshots([makeEvent({ id: 'evt_1' })]));

    await waitFor(() => expect(result.current.error).toBeNull());
    await waitFor(() => expect(result.current.snapshots).toHaveLength(1));
    expect(result.current.snapshots[0]?.presentStudentIds.has('student-of-evt_1')).toBe(true);
  });

  it('clears the failure once the one retry lands', async () => {
    // One dropped request is ordinary on a phone walking into a church hall,
    // and the retry is what stops that wedging the hook for the session.
    fetchAttendanceByEvent.mockRejectedValueOnce(new Error('unavailable'));

    const { result } = renderHook(() => useEventSnapshots([makeEvent({ id: 'evt_1' })]));

    await waitFor(() => expect(result.current.snapshots).toHaveLength(1));
    expect(fetchAttendanceByEvent).toHaveBeenCalledTimes(2);
    expect(result.current.error).toBeNull();
  });

  it('forgets one gathering without forgetting the rest', async () => {
    const friday = makeEvent({ id: 'evt_1' });
    const sunday = makeEvent({ id: 'evt_2' });
    const first = renderHook(() => useEventSnapshots([friday, sunday]));
    await waitFor(() => expect(first.result.current.loading).toBe(false));

    invalidateSnapshotCache('evt_1');
    renderHook(() => useEventSnapshots([friday, sunday]));

    await waitFor(() => expect(fetchAttendanceByEvent).toHaveBeenCalledTimes(2));
    expect(fetchAttendanceByEvent).toHaveBeenLastCalledWith(['evt_1']);
  });

  it('forgets a refusal when the one thing that changes it happens', async () => {
    // Somebody adding you to the gathering; the access stream firing is what
    // clears it.
    fetchAttendanceByEvent.mockResolvedValueOnce({
      byEvent: new Map(),
      denied: new Set(['evt_1']),
    });
    const friday = makeEvent({ id: 'evt_1' });
    const first = renderHook(() => useEventSnapshots([friday]));
    await waitFor(() => expect(first.result.current.denied.has('evt_1')).toBe(true));

    invalidateSnapshotCache('evt_1');
    const second = renderHook(() => useEventSnapshots([friday]));

    await waitFor(() => expect(second.result.current.snapshots).toHaveLength(1));
    expect(second.result.current.denied.has('evt_1')).toBe(false);
  });
});

describe('a register that is already being read', () => {
  /** Reads the test lands by hand, in the order they were asked for. */
  const out: { ids: string[]; land: () => void }[] = [];

  beforeEach(() => {
    out.length = 0;
    invalidateSnapshotCache();
    fetchAttendanceByEvent.mockReset();
    fetchAttendanceByEvent.mockImplementation(
      (ids: string[]) =>
        new Promise((resolve) => {
          const byEvent = new Map(
            ids.map((id) => [id, { present: new Set([`${id}#${out.length}`]), checkedOut: new Set() }]),
          );
          out.push({ ids, land: () => resolve({ byEvent, denied: new Set<string>() }) });
        }),
    );
  });

  it('is waited for by a longer list, not read a second time', async () => {
    // Scrolling the past: page two lands while the registers of page one are
    // still out, and every one of them is a whole collection.
    const [first, second] = [makeEvent({ id: 'evt_1' }), makeEvent({ id: 'evt_2' })];
    const { result, rerender } = renderHook(
      ({ events }: { events: TallyEvent[] }) => useEventSnapshots(events),
      { initialProps: { events: [first] } },
    );

    rerender({ events: [first, second] });
    expect(out.map((read) => read.ids)).toEqual([['evt_1'], ['evt_2']]);

    await act(async () => out.forEach((read) => read.land()));

    expect(result.current.snapshots.map((s) => s.event.id)).toEqual(['evt_1', 'evt_2']);
    expect(result.current.loading).toBe(false);
    expect(fetchAttendanceByEvent).toHaveBeenCalledTimes(2);
  });

  it('is shared by two screens asking about the same night', async () => {
    const night = makeEvent({ id: 'evt_1' });
    const one = renderHook(() => useEventSnapshots([night]));
    const other = renderHook(() => useEventSnapshots([night]));

    await act(async () => out.forEach((read) => read.land()));

    expect(one.result.current.snapshots).toHaveLength(1);
    expect(other.result.current.snapshots).toHaveLength(1);
    expect(fetchAttendanceByEvent).toHaveBeenCalledTimes(1);
  });

  it('is not joined by a question asked after the register was edited', async () => {
    const night = makeEvent({ id: 'evt_1' });
    renderHook(() => useEventSnapshots([night]));

    // What is in the air is from before the edit, so it answers nobody new.
    invalidateSnapshotCache('evt_1');
    const later = renderHook(() => useEventSnapshots([night]));
    expect(out).toHaveLength(2);

    await act(async () => out[1]!.land());
    expect([...later.result.current.snapshots[0]!.presentStudentIds]).toEqual(['evt_1#1']);

    await act(async () => out[0]!.land());
    expect([...later.result.current.snapshots[0]!.presentStudentIds]).toEqual(['evt_1#1']);
  });

  it('does not spend its retry on a joined read that failed', async () => {
    const night = makeEvent({ id: 'evt_1' });
    fetchAttendanceByEvent.mockReset();
    let fail = () => {};
    fetchAttendanceByEvent.mockImplementationOnce(
      () =>
        new Promise((_, reject) => {
          fail = () => reject(new Error('unavailable'));
        }),
    );
    // Its own first read fails as well, so it needs the retry it still has.
    fetchAttendanceByEvent.mockRejectedValueOnce(new Error('unavailable'));
    fetchAttendanceByEvent.mockResolvedValue({
      byEvent: new Map([['evt_1', { present: new Set(['stu_1']), checkedOut: new Set() }]]),
      denied: new Set<string>(),
    });

    renderHook(() => useEventSnapshots([night])).unmount();
    const later = renderHook(() => useEventSnapshots([night]));
    await act(async () => fail());

    await waitFor(() => expect(later.result.current.snapshots).toHaveLength(1));
    expect(later.result.current.error).toBeNull();
    expect(fetchAttendanceByEvent).toHaveBeenCalledTimes(3);
  });
});
