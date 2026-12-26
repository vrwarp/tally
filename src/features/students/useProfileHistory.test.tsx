/**
 * What a year of a student's history is allowed to cost, and what it must still
 * get right.
 *
 * Two claims, and they pull against each other. The cheap one: when the registry
 * already covers a chain, no night's register is read at all — that is the whole
 * reason the registry exists. The careful one: a night nobody has examined is
 * never guessed at, because guessing "held" turns it into an absence and
 * absences are what this app phones families about.
 *
 * `outcomeOf` is deliberately not mocked. It is the rule under test; only the
 * reads and writes around it are stubbed.
 */
import { act, renderHook, waitFor } from '@/test/rtl';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useProfileHistory } from '@/features/students/useProfileHistory';
import type * as SkippedNights from '@/services/skippedNights';
import type { Student } from '@/types';
import { makeEvent, makeStudent } from '../../../tests/factories';

const fetchAttendanceByEvent = vi.hoisted(() => vi.fn());
const fetchStudentAttendanceSince = vi.hoisted(() => vi.fn());
const fetchSkippedNights = vi.hoisted(() => vi.fn());
const recordExamination = vi.hoisted(() => vi.fn(async () => {}));

vi.mock('@/services/attendance', () => ({ fetchAttendanceByEvent, fetchStudentAttendanceSince }));

// `importActual` below reaches the real skippedNights module, which opens a
// Firestore handle at import time. Only `outcomeOf` — pure — is wanted from it.
vi.mock('@/lib/firebase', () => ({ db: {} }));

vi.mock('@/services/skippedNights', async (importActual) => {
  const actual = await importActual<typeof SkippedNights>();
  return { ...actual, fetchSkippedNights, recordExamination };
});

const STUDENT = makeStudent({ id: 'ada' });
const WINDOW_START = new Date('2025-08-02T00:00:00');

/** A finished night of `seriesId`, on the given date. */
const night = (id: string, date: string, seriesId = 'friday') =>
  makeEvent({ id, seriesId, startAt: new Date(`${date}T19:00:00`) });

const CAME = night('came', '2026-01-09');
const MISSED = night('missed', '2026-01-16');
const NOBODY = night('nobody', '2026-01-23');

beforeEach(() => {
  fetchAttendanceByEvent.mockReset();
  fetchAttendanceByEvent.mockResolvedValue({ byEvent: new Map(), denied: new Set() });
  fetchStudentAttendanceSince.mockReset();
  // The callable's shape: which nights, plus which chains it refused.
  fetchStudentAttendanceSince.mockResolvedValue({
    eventIds: new Set(['came']),
    withheld: new Set<string>(),
  });
  fetchSkippedNights.mockReset();
  recordExamination.mockClear();
});

/**
 * What the registry read hands back: the chains it could read, and the chains
 * it was refused. Refusals are a channel of their own — see `SkippedNightsRead`
 * — so a mock that returns a bare map is a mock of something that cannot happen.
 */
const read = (
  byChain: Map<string, unknown> = new Map(),
  denied: string[] = [],
): { byChain: Map<string, unknown>; denied: Set<string> } => ({
  byChain,
  denied: new Set(denied),
});

/** A registry that has examined the whole window and found `skipped` empty. */
const covering = (skipped: string[] = []) =>
  new Map([
    [
      'friday',
      { chainKey: 'friday', skipped: new Set(skipped), examinedFrom: WINDOW_START },
    ],
  ]);

describe('useProfileHistory, when the registry covers the chain', () => {
  it('reads no registers at all', async () => {
    fetchSkippedNights.mockResolvedValue(read(covering(['nobody'])));

    const { result } = renderHook(() =>
      useProfileHistory(STUDENT, [CAME, MISSED, NOBODY], WINDOW_START),
    );

    await waitFor(() => expect(result.current.snapshots).toHaveLength(3));
    // The point of the whole design: one document per chain and one query for
    // the student, instead of one read per night.
    expect(fetchAttendanceByEvent).not.toHaveBeenCalled();
    expect(fetchStudentAttendanceSince).toHaveBeenCalledTimes(1);
  });

  it('tells the three kinds of night apart', async () => {
    fetchSkippedNights.mockResolvedValue(read(covering(['nobody'])));

    const { result } = renderHook(() =>
      useProfileHistory(STUDENT, [CAME, MISSED, NOBODY], WINDOW_START),
    );

    await waitFor(() => expect(result.current.snapshots).toHaveLength(3));
    const [came, missed, nobody] = result.current.snapshots;

    expect(came.presentStudentIds.has('ada')).toBe(true);
    expect(came.held).toBe(true);

    // Absent from a night that happened. The distinction below is the one that
    // decides whether this counts against them.
    expect(missed.presentStudentIds.has('ada')).toBe(false);
    expect(missed.held).toBe(true);

    expect(nobody.presentStudentIds.has('ada')).toBe(false);
    expect(nobody.held).toBe(false);
  });

  it('writes nothing back when it learned nothing new', async () => {
    fetchSkippedNights.mockResolvedValue(read(covering(['nobody'])));

    const { result } = renderHook(() => useProfileHistory(STUDENT, [CAME, MISSED], WINDOW_START));

    await waitFor(() => expect(result.current.snapshots).toHaveLength(2));
    expect(recordExamination).not.toHaveBeenCalled();
  });
});

describe('useProfileHistory, for a student with a duplicate folded in', () => {
  it('counts the nights recorded against the duplicate as theirs', async () => {
    /*
     * The merge keeps the duplicate's attendance documents under its own id,
     * and the data model promises the profile unions the two at read time —
     * the list below the grid already did, so the same night read as present
     * there and as Missed in the grid and the streak tile above it.
     */
    fetchSkippedNights.mockResolvedValue(read(covering([])));
    fetchStudentAttendanceSince.mockImplementation(async (id: string) => ({
      eventIds: new Set(id === 'tally-dupe' ? ['missed'] : ['came']),
      withheld: new Set<string>(),
    }));

    const { result } = renderHook(() =>
      useProfileHistory(
        { ...STUDENT, mergedFromStudentIds: ['tally-dupe'] },
        [CAME, MISSED],
        WINDOW_START,
      ),
    );

    await waitFor(() => expect(result.current.snapshots).toHaveLength(2));
    expect(fetchStudentAttendanceSince).toHaveBeenCalledWith('ada', WINDOW_START);
    expect(fetchStudentAttendanceSince).toHaveBeenCalledWith('tally-dupe', WINDOW_START);
    const [came, missed] = result.current.snapshots;
    expect(came.presentStudentIds.has('ada')).toBe(true);
    // The folded night, as the keeper's.
    expect(missed.presentStudentIds.has('ada')).toBe(true);
  });
});

describe('useProfileHistory, when the registry has not examined a night', () => {
  it('reads the nights it does not know, and only those', async () => {
    // Covered from January, so December is beyond the watermark.
    fetchSkippedNights.mockResolvedValue(
      read(
        new Map([
          [
            'friday',
            {
              chainKey: 'friday',
              skipped: new Set<string>(),
              examinedFrom: new Date('2026-01-01T00:00:00'),
            },
          ],
        ]),
      ),
    );
    const december = night('december', '2025-12-12');
    fetchAttendanceByEvent.mockResolvedValue({
      byEvent: new Map([['december', { present: new Set(['bo']), checkedOut: new Set() }]]),
      denied: new Set(),
    });

    const { result } = renderHook(() =>
      useProfileHistory(STUDENT, [CAME, december], WINDOW_START),
    );

    await waitFor(() => expect(result.current.snapshots).toHaveLength(2));
    expect(fetchAttendanceByEvent).toHaveBeenCalledWith(['december']);
  });

  it('writes down what it found so nobody pays for it again', async () => {
    fetchSkippedNights.mockResolvedValue(read());
    fetchAttendanceByEvent.mockResolvedValue({
      byEvent: new Map([
        ['came', { present: new Set(['ada']), checkedOut: new Set() }],
        ['nobody', { present: new Set(), checkedOut: new Set() }],
      ]),
      denied: new Set(),
    });

    const { result } = renderHook(() => useProfileHistory(STUDENT, [CAME, NOBODY], WINDOW_START));

    await waitFor(() => expect(result.current.snapshots).toHaveLength(2));
    expect(recordExamination).toHaveBeenCalledWith(
      expect.objectContaining({
        chainKey: 'friday',
        examinedFrom: WINDOW_START,
        skipped: ['nobody'],
        held: ['came'],
      }),
    );
  });

  it('does not read the register of a night the student was at', async () => {
    // Their own record is proof the night happened, which is all a register is
    // read for here. It is still written down as held.
    fetchSkippedNights.mockResolvedValue(read());
    fetchStudentAttendanceSince.mockResolvedValue({
      eventIds: new Set(['came', 'retreat']),
      withheld: new Set<string>(),
    });
    fetchAttendanceByEvent.mockResolvedValue({
      byEvent: new Map([['nobody', { present: new Set(), checkedOut: new Set() }]]),
      denied: new Set(),
    });
    const retreat = makeEvent({
      id: 'retreat',
      mode: 'oneoff',
      seriesId: null,
      startAt: new Date('2026-01-30T19:00:00'),
    });

    const { result } = renderHook(() =>
      useProfileHistory(STUDENT, [CAME, NOBODY, retreat], WINDOW_START),
    );

    await waitFor(() => expect(result.current.snapshots).toHaveLength(3));
    expect(fetchAttendanceByEvent).toHaveBeenCalledTimes(1);
    expect(fetchAttendanceByEvent).toHaveBeenCalledWith(['nobody']);
    expect(result.current.snapshots.map((snapshot) => snapshot.held)).toEqual([true, false, true]);
    expect(recordExamination).toHaveBeenCalledWith(
      expect.objectContaining({ chainKey: 'friday', skipped: ['nobody'], held: ['came'] }),
    );
  });

  it('claims nothing about a chain with a refused night, even one they were at', async () => {
    fetchSkippedNights.mockResolvedValue(read());
    fetchAttendanceByEvent.mockResolvedValue({ byEvent: new Map(), denied: new Set(['missed']) });

    const { result } = renderHook(() => useProfileHistory(STUDENT, [CAME, MISSED], WINDOW_START));

    await waitFor(() => expect(result.current.snapshots).toHaveLength(1));
    expect(recordExamination).not.toHaveBeenCalled();
  });

  it('shows the history without waiting for the write to be acknowledged', async () => {
    // A Firestore write settles when a server says so, which on a phone with no
    // signal is never. The answer is already known by the time it is issued.
    fetchSkippedNights.mockResolvedValue(read());
    fetchAttendanceByEvent.mockResolvedValue({
      byEvent: new Map([['came', { present: new Set(['ada']), checkedOut: new Set() }]]),
      denied: new Set(),
    });
    recordExamination.mockImplementationOnce(() => new Promise<void>(() => {}));

    const { result } = renderHook(() => useProfileHistory(STUDENT, [CAME], WINDOW_START));

    await waitFor(() => expect(result.current.snapshots).toHaveLength(1));
    expect(result.current.loading).toBe(false);
    expect(recordExamination).toHaveBeenCalledTimes(1);
  });

  it('does not let a failed write break a page whose numbers are right', async () => {
    fetchSkippedNights.mockResolvedValue(read());
    fetchAttendanceByEvent.mockResolvedValue({
      byEvent: new Map([['came', { present: new Set(['ada']), checkedOut: new Set() }]]),
      denied: new Set(),
    });
    recordExamination.mockRejectedValueOnce(new Error('offline'));

    const { result } = renderHook(() => useProfileHistory(STUDENT, [CAME], WINDOW_START));

    await waitFor(() => expect(result.current.snapshots).toHaveLength(1));
    expect(result.current.error).toBeNull();
    expect(result.current.snapshots[0].held).toBe(true);
  });
});

describe('useProfileHistory, when the read fails', () => {
  it('reports an Error rejection by its message', async () => {
    fetchSkippedNights.mockRejectedValue(new Error('offline'));

    const { result } = renderHook(() => useProfileHistory(STUDENT, [CAME], WINDOW_START));

    await waitFor(() => expect(result.current.error).toBe('offline'));
    expect(result.current.loading).toBe(false);
  });

  it('still reports a rejection that is not an Error', async () => {
    fetchSkippedNights.mockRejectedValue('quota exceeded');

    const { result } = renderHook(() => useProfileHistory(STUDENT, [CAME], WINDOW_START));

    // A bare string has no `.message`; the banner is keyed on a truthy error.
    await waitFor(() => expect(result.current.error).toBe('quota exceeded'));
  });
});

describe('useProfileHistory, when a gathering is not the reader’s', () => {
  /** Sunday School, which this reader is not on. Friday is theirs. */
  const SUNDAY = night('sunday', '2026-01-11', 'sunday-school');

  it('leaves the night out of the history rather than calling it cancelled', async () => {
    /*
     * "Not held" is not a neutral absence on this page — it means the gathering
     * was cancelled, and a cancelled night is nobody's absence. Handing a
     * refusal through as `held: false` would tell the reader a Sunday School
     * that ran perfectly well never happened, and would quietly stop counting
     * it against anybody's attendance.
     */
    fetchSkippedNights.mockResolvedValue(read());
    fetchAttendanceByEvent.mockResolvedValue({
      byEvent: new Map([['came', { present: new Set(['ada']), checkedOut: new Set() }]]),
      denied: new Set(['sunday']),
    });

    const { result } = renderHook(() =>
      useProfileHistory(STUDENT, [CAME, SUNDAY], WINDOW_START),
    );

    await waitFor(() => expect(result.current.snapshots).toHaveLength(1));
    expect(result.current.snapshots[0].event.id).toBe('came');
    expect(result.current.snapshots.map((s) => s.event.id)).not.toContain('sunday');
    // And says so, so the page can tell the reader something is missing rather
    // than showing them a shorter history that looks complete.
    expect(result.current.withheld).toEqual(new Set(['sunday']));
  });

  it('never writes a watermark over a chain it could not read', async () => {
    /*
     * The one that would outlive the session. `recordExamination` writes "every
     * night of this chain from here on has been looked at, and anything not in
     * `skipped` was held" — and that claim is *shared*. Written from a reader
     * who was refused, the next person to open any profile, including somebody
     * who is on the gathering, would read it, trust it, and be told a term of
     * Sunday Schools was cancelled.
     *
     * One reader's missing permission becomes everybody's wrong history.
     */
    fetchSkippedNights.mockResolvedValue(read());
    fetchAttendanceByEvent.mockResolvedValue({
      byEvent: new Map([['came', { present: new Set(['ada']), checkedOut: new Set() }]]),
      denied: new Set(['sunday']),
    });

    renderHook(() => useProfileHistory(STUDENT, [CAME, SUNDAY], WINDOW_START));

    await waitFor(() => expect(recordExamination).toHaveBeenCalled());

    const chains = (recordExamination.mock.calls as unknown as Array<[{ chainKey: string }]>).map(
      ([args]) => args.chainKey,
    );
    expect(chains).toContain('friday');
    expect(chains).not.toContain('sunday-school');
  });

  /*
   * The registry read is refused by the same rule as the register — `allow get:
   * if isActive() && onChain(chainKey)` — and it happens first, in the same
   * `Promise.all` as the callable. So this is the refusal a real profile meets,
   * and until it was given a channel of its own it rejected the whole resolve:
   * a core member off one restricted gathering got "Could not load attendance
   * history" over "No gatherings on record yet", on every student, including the
   * ones they had checked in that morning.
   */
  it('loses the gathering it was refused, not the year around it', async () => {
    fetchSkippedNights.mockResolvedValue(read(covering(), ['sunday-school']));

    const { result } = renderHook(() =>
      useProfileHistory(STUDENT, [CAME, MISSED, SUNDAY], WINDOW_START),
    );

    await waitFor(() => expect(result.current.snapshots).toHaveLength(2));
    expect(result.current.error).toBeNull();
    expect(result.current.snapshots.map((snapshot) => snapshot.event.id)).toEqual([
      'came',
      'missed',
    ]);
    expect(result.current.withheld).toEqual(new Set(['sunday']));
  });

  it('does not go on to read the registers of a chain it was just refused', async () => {
    // Every one of those nights is gated by the rule that refused the registry,
    // so reading them is a few hundred round trips to be told the same thing.
    fetchSkippedNights.mockResolvedValue(read(covering(), ['sunday-school']));

    const { result } = renderHook(() =>
      useProfileHistory(STUDENT, [CAME, SUNDAY], WINDOW_START),
    );

    await waitFor(() => expect(result.current.snapshots).toHaveLength(1));
    expect(fetchAttendanceByEvent).not.toHaveBeenCalled();
    // And the watermark stays unwritten for it, for the reason above.
    const chains = (recordExamination.mock.calls as unknown as Array<[{ chainKey: string }]>).map(
      ([args]) => args.chainKey,
    );
    expect(chains).not.toContain('sunday-school');
  });

  it('drops the nights of a chain the callable withheld without reading them', async () => {
    // The other half's refusal, which the callable states outright. Same
    // gathering, same rule, same conclusion — so it takes the same path.
    fetchSkippedNights.mockResolvedValue(read(covering()));
    fetchStudentAttendanceSince.mockResolvedValue({
      eventIds: new Set(['came']),
      withheld: new Set(['sunday-school']),
    });

    const { result } = renderHook(() =>
      useProfileHistory(STUDENT, [CAME, SUNDAY], WINDOW_START),
    );

    await waitFor(() => expect(result.current.snapshots).toHaveLength(1));
    expect(result.current.withheld).toEqual(new Set(['sunday']));
    expect(fetchAttendanceByEvent).not.toHaveBeenCalled();
  });
});

describe('useProfileHistory, when the profile is closed mid-read', () => {
  it('reads it again when the same student is opened straight back up', async () => {
    /*
     * The sentinel that stops two identical reads going out at once is released
     * in the `finally`, and the `finally` returns early for a read whose caller
     * has moved on. So a profile closed while its year was still out kept the
     * sentinel for the rest of the session, and opening that same student again
     * — the ordinary thing to do after a mis-tap — was silently ignored: no
     * read, no spinner, and a history that stays empty while claiming to have
     * finished loading.
     */
    let land: (value: unknown) => void = () => {};
    fetchSkippedNights.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          land = resolve;
        }),
    );
    fetchSkippedNights.mockResolvedValue(read(covering()));

    const { result, rerender } = renderHook(
      ({ student }: { student: Student | null }) =>
        useProfileHistory(student, [CAME, MISSED], WINDOW_START),
      { initialProps: { student: STUDENT as Student | null } },
    );
    await waitFor(() => expect(fetchSkippedNights).toHaveBeenCalledTimes(1));

    rerender({ student: null });

    await act(async () => {
      land(read(covering()));
      await Promise.resolve();
    });

    rerender({ student: STUDENT });

    await waitFor(() => expect(fetchSkippedNights).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(result.current.snapshots).toHaveLength(2));
  });
});

describe('useProfileHistory, on a one-off', () => {
  it('reads it directly rather than inventing a chain for it', async () => {
    // `chainKey` falls back to the event's own id for a one-off, so a registry
    // would be one document per event and would save nothing.
    fetchSkippedNights.mockResolvedValue(read());
    const retreat = makeEvent({
      id: 'retreat',
      mode: 'oneoff',
      seriesId: null,
      startAt: new Date('2026-01-30T19:00:00'),
    });
    fetchAttendanceByEvent.mockResolvedValue({
      byEvent: new Map([['retreat', { present: new Set(['ada']), checkedOut: new Set() }]]),
      denied: new Set(),
    });

    const { result } = renderHook(() => useProfileHistory(STUDENT, [retreat], WINDOW_START));

    await waitFor(() => expect(result.current.snapshots).toHaveLength(1));
    expect(fetchAttendanceByEvent).toHaveBeenCalledWith(['retreat']);
    expect(recordExamination).not.toHaveBeenCalled();
  });
});

describe('useProfileHistory, before it has an answer', () => {
  it('is not settled from the first render until the read lands', async () => {
    fetchSkippedNights.mockResolvedValue(read(covering()));
    const seen: boolean[] = [];
    const { result } = renderHook(() => {
      const history = useProfileHistory(STUDENT, [CAME, MISSED], WINDOW_START);
      seen.push(history.settled);
      return history;
    });

    expect(seen[0]).toBe(false);
    await waitFor(() => expect(result.current.settled).toBe(true));
    expect(result.current.snapshots).toHaveLength(2);
  });

  it('does not lend one student’s nights to the next', async () => {
    fetchSkippedNights.mockResolvedValue(read(covering()));
    const { result, rerender } = renderHook(
      ({ student }: { student: Student }) =>
        useProfileHistory(student, [CAME, MISSED], WINDOW_START),
      { initialProps: { student: STUDENT } },
    );
    await waitFor(() => expect(result.current.settled).toBe(true));

    fetchSkippedNights.mockReturnValue(new Promise(() => {}));
    rerender({ student: { ...STUDENT, id: 'ben' } });
    expect(result.current.settled).toBe(false);
    expect(result.current.snapshots).toEqual([]);
  });

  it('is settled when there is nothing to read', () => {
    const { result } = renderHook(() => useProfileHistory(STUDENT, [], WINDOW_START));
    expect(result.current.settled).toBe(true);
  });
});
