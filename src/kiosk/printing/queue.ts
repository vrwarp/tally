/**
 * One label at a time, and never at the cost of the screen.
 *
 * A printer has one endpoint and prints one thing at a time — `sendRaw` throws
 * `BusyError` if asked to overlap — so something has to serialise. That is most
 * of what this is. The rest is the two decisions that make it a *kiosk's* queue
 * rather than a general one.
 *
 * **It is speculative.** `warm` starts rasterising when the confirm screen
 * opens, not when the button is pressed, so by the time a thumb lands the bytes
 * already exist and the only work left is the USB write. That is the whole of
 * why a label comes out quickly.
 *
 * **It is not durable.** Deliberately, and unlike the kiosk's journal of taps
 * (`journal.ts`), which persists to localStorage and is sent for as long as it
 * takes. A check-in is a fact about the evening and is worth landing late. A
 * label is worth nothing late: a sticker for a child who was checked out twenty
 * minutes ago is litter on the floor, and one queued before a reboot is a
 * mystery in a stack of unclaimed badges. So the queue lives in memory, is
 * bounded, and drops anything that has gone stale on the way to the head.
 *
 * Rasterising and sending are injected. There is a Web Worker and a WebUSB
 * device behind them in real life, and neither belongs in the reasoning about
 * ordering, staleness and failure — which is what there is to get wrong here,
 * and what the tests are about.
 */
import type { LabelTemplate, LabelTokenValues } from '@/lib/labelTemplate';

/** One sticker, described. */
export interface LabelJob {
  /**
   * Who it is for — the warm cache's key.
   *
   * A parent checking in three children taps three rows, and each opens the
   * confirm screen and warms its own label. The student id is what keeps those
   * from being each other.
   */
  studentId: string;
  /**
   * Who it is for, in words, for the evening's log.
   *
   * The printer screen lists what has been printed so somebody can print one
   * again, and a list of student ids is a list nobody can read. Omitted, the job
   * is not logged at all — which is what a test label wants: it is a sticker
   * about the printer rather than about a child.
   */
  name?: string;
  /**
   * When this label's moment was: the check-in it belongs to, near enough.
   *
   * The queue never reads it — it is carried for the two readers downstream.
   * `index.ts` writes it into the owed set so a tag that finally comes out
   * twenty minutes late still prints the time the child arrived, and the owed
   * confirm sorts its rows by it so a stack reads in arrival order.
   */
  atMs?: number;
  /**
   * Whether a failure here leaves a child owed a name tag.
   *
   * True for the labels a check-in or a registration produces, which is what
   * "owed" means: this kiosk took an arrival and no sticker came out. False
   * for a reprint, where somebody is standing at the screen that just told
   * them it failed, and absent for a test label, which is about the printer
   * rather than about a child.
   */
  owable?: boolean;
  /**
   * Work to do at the moment this label is rasterised, if any.
   *
   * The owed batch starts its allergy lookup here rather than before it is
   * queued. The lookup's cache holds eight notes, oldest out first — sized for
   * a family at the glass — and a batch is as long as the outage was: lookups
   * started for all of it at once evicted the first children's notes before
   * their stickers were drawn, and the line came out blank. Started as each
   * one is drawn, a note is read before the next can push it out. The queue
   * never calls this; the rasteriser in `index.ts` does, just before it waits
   * on the note.
   */
  prepare?: () => void;
  template: LabelTemplate;
  values: LabelTokenValues;
}

/**
 * One attempt, as the printer screen lists it.
 *
 * Attempts rather than successes, because the row a volunteer is most often
 * looking for is the one that did not come out. `failed` covers every way a
 * label fails to reach the tape — the send threw, the queue dropped it as stale,
 * the queue dropped it to keep the spool short — because from the far side of
 * the glass those are one fact: there is a child with no sticker.
 */
export interface PrintedLabel {
  /** This attempt, so a row is addressable and React has a key. */
  id: string;
  studentId: string;
  name: string;
  atMs: number;
  failed: boolean;
}

/** A built job, ready for the wire. */
export interface RasterResult {
  job: Uint8Array;
  pageCount: number;
}

/**
 * Whose label this is: somebody at the glass, or a tag owed from earlier.
 *
 * Told to the rasteriser as well as kept here, because there is one worker and
 * it draws in the order it is asked — so the promise that a family never waits
 * behind a batch has to hold there too. See `OwedLabel`. Unsaid reads as live.
 */
export type LabelLane = 'live' | 'owed';

export type RasterFn = (job: LabelJob, lane?: LabelLane) => Promise<RasterResult>;
export type SendFn = (result: RasterResult) => Promise<void>;

/**
 * How late a label may be and still worth printing.
 *
 * Two minutes covers a printer waking up, a roll being changed, or a short
 * queue at the door. Past that the person it is for has walked away and a
 * sticker with their name on it is worse than none.
 */
export const MAX_LABEL_AGE_MS = 120_000;

/**
 * How many may be waiting.
 *
 * A door does not queue eight deep unless the printer has stopped, and when it
 * has, the right behaviour is to drop the oldest rather than to accumulate a
 * spool that will all come out at once when it recovers.
 */
export const MAX_QUEUED_LABELS = 8;

/**
 * How much of the evening the printer screen can show.
 *
 * Long enough to cover the family who arrived while the roll was out and the one
 * whose sticker fell off on the way to the room; short enough that it is a list
 * somebody reads rather than scrolls. It is also memory on a device that runs
 * for weeks — names, not rasters, but a lobby with three hundred children
 * through it is still a list nobody wants held.
 */
export const MAX_PRINTED_HISTORY = 8;

/** How many warm-but-unprinted rasters to hold before evicting the oldest. */
const MAX_WARM_LABELS = 8;


interface QueuedLabel {
  job: LabelJob;
  result: Promise<RasterResult>;
  queuedAtMs: number;
  /**
   * Whether this one is a tag the printer owes from earlier — see `printOwed`.
   *
   * The flag rides on the queued label rather than on the job because it is a
   * fact about *this* sending of it: the same job description, printed at
   * check-in, is an ordinary label.
   */
  owed?: boolean;
}

/**
 * The second lane: name tags that missed an outage, sent after the fact.
 *
 * Everything about the first lane is built for a label whose child is standing
 * at the kiosk — it is speculative, it is bounded, and it throws away whatever
 * has gone stale on the way to the head. A tag the printer owes from twenty
 * minutes ago is the opposite of all three: somebody asked for it on purpose,
 * it is late by construction, and the count they pressed is a promise about how
 * many come out. So it travels in its own lane, under two rules.
 *
 * **A family at the glass never waits behind it.** `takeNext` prefers the live
 * lane on every pass, so a batch of nine goes out in the gaps between the
 * stickers of whoever is checking in now.
 *
 * **Nothing in it is dropped.** No staleness test — lateness is the point —
 * and no overflow, because dropping one would quietly turn a printed count into
 * a wrong one and re-owe the label behind the volunteer's back.
 */
interface OwedLabel extends QueuedLabel {
  owed: true;
}

export interface QueueOptions {
  raster: RasterFn;
  send: SendFn;
  /** Injectable so staleness can be tested without waiting two minutes. */
  now?: () => number;
  /**
   * Called when a label does not come out, with the reason.
   *
   * Never surfaced to a parent — see the note in `printLabel` — so this is for
   * the staff-facing state and nothing else.
   */
  onFailure?: (error: unknown, job: LabelJob) => void;
  /** Called when a label is dropped rather than attempted, and why. */
  onDropped?: (reason: 'stale' | 'overflow', job: LabelJob) => void;
  /**
   * Called when one actually reached the tape.
   *
   * The counterpart to `onFailure`, and it exists for one reader: the owed set
   * in `index.ts`, which is a list of children whose sticker never came out and
   * so has to be told when one does. Everything else about a label that worked
   * is already said by the log.
   */
  onPrinted?: (job: LabelJob) => void;
}

export interface LabelQueue {
  warm(job: LabelJob): void;
  print(job: LabelJob): void;
  /**
   * Print name tags the printer owes from earlier, in the order given.
   *
   * A second lane, for the reasons on `OwedLabel`: a family standing at the
   * glass never waits behind the batch, and nothing in the batch is dropped —
   * not as stale, because being late is what these are, and not as overflow,
   * because the count somebody pressed is a promise about how many come out.
   */
  printOwed(jobs: readonly LabelJob[]): void;
  forget(studentId: string): void;
  /**
   * The child this label was for turns out to have a different id than the one
   * it was queued under.
   *
   * Exactly one caller: a registration whose stickers went to the printer
   * before the callable answered, so they were keyed by the run they belong to
   * rather than by children who did not have ids yet. Everything downstream of
   * a printed label looks the child back up on the roster by this id — the
   * printer screen's log reprints a row that way, and the confirm's "last
   * printed at" reads it — so a label left under the temporary key is a row
   * that silently does nothing for the one family whose label is newest.
   *
   * Whichever side of the drain the answer lands on is covered: one already in
   * the log is re-keyed there, and one still on its way to the wire is recorded
   * through the alias when it lands.
   */
  rekey(from: string, to: string): void;
  /**
   * The evening's attempts, most recent first, for the printer screen.
   *
   * This replaces a `lastPrinted`/`reprintLast` pair, and the reason is the
   * whole of why the reprint work happened: *the last label* is a guess about
   * which label anybody wants, and by the time a volunteer has walked to the
   * kiosk it is whoever checked in behind them.
   */
  printedTonight(): readonly PrintedLabel[];
  /** A kiosk that has left a gathering keeps no list of who was at it. */
  forgetPrinted(): void;
  /** Waiting labels, for tests and for the printer screen. */
  depth(): number;
  /** Resolves when nothing is in flight. Tests only; nothing awaits printing. */
  idle(): Promise<void>;
}

export function createLabelQueue(options: QueueOptions): LabelQueue {
  const { raster, send } = options;
  const now = options.now ?? (() => Date.now());

  const warm = new Map<string, Promise<RasterResult>>();
  const pending: QueuedLabel[] = [];
  /** The second lane — see `OwedLabel`. Taken only when `pending` is empty. */
  const owedPending: OwedLabel[] = [];
  let pumping: Promise<void> | null = null;
  const printed: PrintedLabel[] = [];
  let nextRecordId = 0;
  /** Temporary key → the id its child turned out to have. See `rekey`. */
  const aliases = new Map<string, string>();
  /**
   * A job as the callbacks should see it: under the id its child turned out
   * to have. The record already reads it this way; the owed ledger reads what
   * `onFailure` is handed, and a debt filed under a key nobody answers to is
   * a sticker nobody is offered.
   */
  const seen = (job: LabelJob): LabelJob => {
    const id = aliases.get(job.studentId);
    return id ? { ...job, studentId: id } : job;
  };

  /** Newest first, bounded, and only for jobs that are about a child. */
  function record(job: LabelJob, failed: boolean): void {
    if (!job.name) return;
    printed.unshift({
      id: `p${(nextRecordId += 1)}`,
      studentId: aliases.get(job.studentId) ?? job.studentId,
      name: job.name,
      atMs: now(),
      failed,
    });
    // Stryker disable next-line EqualityOperator: truncating a list that is
    // already exactly this long is a no-op, so `>=` behaves the same. The
    // comparison is here to say when the list grows past the bound.
    if (printed.length > MAX_PRINTED_HISTORY) printed.length = MAX_PRINTED_HISTORY;
  }

  /**
   * Start rasterising, or hand back the raster already under way.
   *
   * The rejection is swallowed here and re-read at the point of use: a warm
   * that fails and is never printed must not become an unhandled rejection on a
   * screen that runs for weeks.
   */
  function rasterFor(job: LabelJob): Promise<RasterResult> {
    const existing = warm.get(job.studentId);
    if (existing) return existing;

    const result = raster(job, 'live');
    result.catch(() => {});

    if (warm.size >= MAX_WARM_LABELS) {
      // Oldest first. Map iteration is insertion-ordered, which is exactly the
      // order wanted and is why this is not a sort.
      const oldest = warm.keys().next();
      // Stryker disable next-line ConditionalExpression: the map is at its
      // limit to have got here, so the iterator always has a key. The check is
      // here because the type says it might not.
      if (!oldest.done) warm.delete(oldest.value);
    }
    warm.set(job.studentId, result);
    return result;
  }

  /**
   * The next label to send: a live one if there is one, else an owed one.
   *
   * Asked again after every `await`, which is the whole of the promise that a
   * family at the glass never waits behind a batch — a sticker queued while
   * the third owed tag is on the wire goes out fourth, not tenth.
   */
  function takeNext(): QueuedLabel | undefined {
    return pending.shift() ?? owedPending.shift();
  }

  async function drain(): Promise<void> {
    // Draining *is* shifting until there is nothing left, so the emptiness test
    // and the shift are one thing. Written as two — `while (length > 0)` and
    // then `if (!next) break` — each covered for the other, and neither could
    // have been wrong.
    for (let next = takeNext(); next; next = takeNext()) {
      // An owed tag is late by construction — that is what it is — so the one
      // lane that measures lateness does not measure this one.
      if (!next.owed && now() - next.queuedAtMs > MAX_LABEL_AGE_MS) {
        // Logged as an attempt that failed, because that is what it is from the
        // far side of the glass: a child with no sticker, and somebody who can
        // now see so and print it again.
        record(next.job, true);
        options.onDropped?.('stale', seen(next.job));
        continue;
      }

      try {
        const result = await next.result;
        await send(result);
        record(next.job, false);
        options.onPrinted?.(seen(next.job));
      } catch (error) {
        // One label failing must not stall the ones behind it. A jam usually
        // means the next will fail too, and the state the controller keeps is
        // what stops that being silent — but the loop keeps going either way,
        // because the alternative is a queue that never recovers on its own.
        record(next.job, true);
        options.onFailure?.(error, seen(next.job));
      }
    }
  }

  function pump(): void {
    if (pumping) return;
    pumping = drain().finally(() => {
      pumping = null;
      // A label enqueued during the last `await` of a drain would otherwise sit
      // here until the next tap.
      if (pending.length > 0 || owedPending.length > 0) pump();
    });
  }

  return {
    warm(job) {
      rasterFor(job);
    },

    print(job) {
      const result = rasterFor(job);
      // Printed once: a second sticker for the same child is a staff reprint,
      // not a consequence of the row being tapped again.
      warm.delete(job.studentId);

      const dropped = pending.length >= MAX_QUEUED_LABELS ? pending.shift() : undefined;
      if (dropped) {
        // An attempt that failed, because that is what it is from the far side
        // of the glass: a child with no sticker.
        record(dropped.job, true);
        options.onDropped?.('overflow', seen(dropped.job));
      }
      pending.push({ job, result, queuedAtMs: now() });
      pump();
    },

    printOwed(jobs) {
      for (const job of jobs) {
        /*
         * Rasterised afresh rather than through the warm cache, and never
         * cached: these are drawn from the roster as it reads now, with the
         * child's own arrival time in `{{time}}` (see `tokenValuesFor`), and a
         * warm raster for the same child would be either the one that already
         * failed or one built for a different moment.
         */
        const result = raster(job, 'owed');
        result.catch(() => {});
        owedPending.push({ job, result, queuedAtMs: now(), owed: true });
      }
      pump();
    },

    forget(studentId) {
      warm.delete(studentId);
    },

    rekey(from, to) {
      if (from === to) return;
      /*
       * Recorded through the alias rather than by patching what is queued,
       * because the label most likely to be re-keyed is not in `pending` at
       * all: `print` pumps immediately, so a single sticker is usually already
       * shifted out and sitting in `drain`'s own local, awaiting the wire. The
       * alias is read at the moment the row is written, which is the one place
       * every path — sent, failed, dropped — passes through.
       */
      aliases.set(from, to);
      for (let index = 0; index < printed.length; index += 1) {
        const row = printed[index]!;
        if (row.studentId === from) printed[index] = { ...row, studentId: to };
      }
      const warmed = warm.get(from);
      if (warmed) {
        warm.delete(from);
        warm.set(to, warmed);
      }
    },

    printedTonight() {
      return printed;
    },

    forgetPrinted() {
      printed.length = 0;
      aliases.clear();
      // A kiosk that has left the gathering must not go on printing its tags.
      // Whatever is already on the wire finishes; nothing else starts.
      owedPending.length = 0;
    },

    depth() {
      return pending.length;
    },

    async idle() {
      while (pumping) await pumping;
    },
  };
}
