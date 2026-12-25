/**
 * Parent contact and allergies for one student, fetched as soon as a screen
 * that shows them mounts.
 *
 * Tally holds none of this. It lives in Planning Center, and it is read one
 * person at a time — a follow-up list of twenty students is twenty reads. That
 * used to be a reason to put each read behind a tap, on the grounds that a
 * leader only calls one or two of the twenty. It is not any more: the reads are
 * absorbed by a cache in front of Planning Center, so a screen whose whole job
 * is "who do I call, and how" can simply say so without asking first.
 *
 * Twenty reads are no longer twenty *calls*, either. `getPersonDetails`
 * collects the reads of one frame and sends them together — see the note on it
 * in src/services/functions.ts — so this hook asks about its own student, once,
 * and the transport underneath decides how many requests that costs. Nothing
 * here needs to know, which is why none of it appears below.
 *
 * Results are also memoised for the session, because a leader working down the
 * MIA list opens the same student more than once.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { onSessionEnd } from '@/lib/sessionMemory';
import { getPersonDetails } from '@/services/functions';
import { backendLabelOf, personIdOfStudent, type PcoPersonDetails, type Student } from '@/types';
import { useTranslations } from 'use-intl';

const cache = new Map<string, PcoPersonDetails | null>();

/**
 * Counts the times this session has been told to forget what it read.
 *
 * A read that set out before a write must not put the answer from before it
 * back into the memo. One number for everybody: the cost of discarding an
 * answer about somebody else is one more read, if they are opened again.
 */
let epoch = 0;

/** Drops memoised details — call after a push links a visitor upstream. */
export function invalidatePersonDetails(studentId?: string): void {
  if (studentId) cache.delete(studentId);
  else cache.clear();
  /* Stryker disable next-line AssignmentOperator: which way the number moves
   * does not matter, only whether it is still the one a read set out under. */
  epoch += 1;
}

onSessionEnd(() => invalidatePersonDetails());

export interface PersonDetailsResult {
  details: PcoPersonDetails | null;
  loading: boolean;
  error: string | null;
  /**
   * True once a read has settled.
   *
   * This is what separates "nobody has asked yet" from "we asked, and Planning
   * Center has no such person" — both of which leave `details` null, and only
   * one of which is worth putting on a screen. Without it, a person deleted or
   * merged upstream renders as a blank waiting-to-happen forever.
   */
  loaded: boolean;
  /**
   * True when there is nothing to fetch: a quick-added visitor who does not
   * exist in Planning Center yet has no details to look up, and saying so is
   * more useful than an empty result that looks like a failure.
   */
  unavailable: boolean;
  /** Asks again after a failure. Does nothing once an answer is held. */
  retry: () => void;
  /**
   * Drops the held answer and asks again — for after something has *changed*
   * upstream, which `retry` deliberately will not do.
   *
   * The distinction matters because the two are used in opposite situations. A
   * retry follows a failure, where the memo holds nothing and re-asking is free.
   * This follows a write, where the memo holds an answer that was true a second
   * ago and is now the one thing on screen that is wrong.
   */
  refresh: () => void;
}

export function usePersonDetails(student: Student | null): PersonDetailsResult {
  const t = useTranslations('Errors');
  // Whichever backend holds them, not just Planning Center: the callable
  // dispatches on `studentId` and reads either, and gating on a Planning
  // Center person id told every Attendees student's screen there was nothing
  // to look up.
  const personId = student ? personIdOfStudent(student) : null;
  // Stryker disable next-line StringLiteral: with no student there is nobody
  // to look up, so this key is never handed to the cache or to the server. It
  // is a placeholder for a hook that is standing by.
  const key = student?.id ?? '';
  // Stryker disable next-line StringLiteral: only ever read into the failure
  // sentence, which needs a read, which needs a student.
  const backendLabel = student ? backendLabelOf(student) : t('theBackend');

  // Stryker disable next-line ArrowFunction,LogicalOperator: what the caller
  // reads is `details ?? cache.get(key)`, so a session that already holds this
  // student answers from the memo whatever the state seeds. Seeding it anyway
  // is what stops the first frame being a render behind.
  const [details, setDetails] = useState<PcoPersonDetails | null>(() => cache.get(key) ?? null);
  /* Stryker disable next-line ArrowFunction: `loaded || cache.has(key)`, as above. */
  const [loaded, setLoaded] = useState(() => cache.has(key));
  const [loading, setLoading] = useState(false);
  /*
   * Held raw and worded at render, not stored as a sentence. The translator is
   * a new function on every language change, and with it in the fetch effect's
   * list a tap on the language switcher read Planning Center again for every
   * row on a call list whose answer was still out or had failed.
   */
  const [failure, setFailure] = useState<'denied' | 'unreachable' | null>(null);
  /** Bumped by `retry`, purely to make the fetch effect run again. */
  const [attempt, setAttempt] = useState(0);
  /*
   * Whether the next read must skip the server's held answer too.
   *
   * Set only by `refresh`, and that asymmetry is the point: a retry follows a
   * failure, where a few-seconds-old answer is a perfectly good one and cheaper
   * than asking again. A refresh follows a *write*, where the held answer is
   * the state from before the write and is the one thing on screen that is now
   * wrong. Dropping the browser's memo alone is not enough — the answer is held
   * on both sides of the wire.
   */
  const forceNext = useRef(false);

  // A different student means a different answer; anything held is not it.
  useEffect(() => {
    // Stryker disable next-line LogicalOperator: the getters below read the
    // memo too, so what this puts in state for a cached student is invisible.
    // It matters for the *uncached* one, where it is what clears the previous
    // student's answer off the screen.
    setDetails(cache.get(key) ?? null);
    setLoaded(cache.has(key));
    setFailure(null);
  }, [key]);

  useEffect(() => {
    if (!personId || cache.has(key)) {
      // Lowered here because nothing else will: the previous student's read
      // is told not to touch the spinner once it is stale, which is right when
      // the next student's read raises it again — and wrong when there is no
      // next read, for a student already held or no student at all.
      setLoading(false);
      return;
    }

    // Covers both a superseded student and an unmount; the cleanup runs for
    // either, and a late answer to a question nobody is asking must not land.
    let stale = false;
    setLoading(true);

    const force = forceNext.current;
    forceNext.current = false;
    const startedAt = epoch;

    // `studentId` is the shape the server dispatches on — it reads the
    // linkage and asks whichever backend holds the person. The bare id rides
    // along for compatibility; a server predating `studentId` reads only it,
    // and has always taken it to mean Planning Center.
    getPersonDetails({ studentId: key, pcoPersonId: personId, ...(force ? { force: true } : {}) })
      .then((response) => {
        /*
         * Kept even when the screen has moved on. It is a true answer about a
         * child a leader working down a list is likely to come back to, and
         * dropping it was a second Planning Center read for the same thing.
         * What makes it untrue is a write since, which is what the epoch says.
         * An answer the screen is still waiting for is written down whatever
         * the epoch, as it always was: only its own `refresh` supersedes it,
         * and that makes it stale. A late one only fills a gap: the linkage can
         * move with nothing written here, and the newer person's answer wins.
         */
        if (!stale || (epoch === startedAt && !cache.has(key))) cache.set(key, response.data);
        if (stale) return;
        /*
         * The memo was filled on the line above and both getters read it, so
         * neither of the two annotated lines can be seen on its own. They are
         * here because state is what re-renders, and because a reader of this
         * function should not have to know that the getters cover for it.
         *
         * Two directives rather than one: `next-line` means the next line.
         */
        // Stryker disable next-line CallExpression: see above.
        setDetails(response.data);
        setLoaded(true);
        // Stryker disable next-line CallExpression: see above — and the only
        // route to a second attempt is `retry` or `refresh`, both of which
        // clear the error before this can, so there is never one left to clear.
        setFailure(null);
      })
      .catch((cause: unknown) => {
        if (stale) return;
        // Not cached: an outage must not become a permanent "no contact".
        // Stryker disable next-line StringLiteral,OptionalChaining: read only
        // by `includes`, which no sentinel matches.
        const code = (cause as { code?: string })?.code ?? '';
        setFailure(code.includes('permission-denied') ? 'denied' : 'unreachable');
      })
      .finally(() => {
        if (!stale) setLoading(false);
      });

    return () => {
      stale = true;
    };
  }, [personId, key, attempt]);

  const retry = useCallback(() => {
    // Clearing the error here rather than in the effect is what lets the screen
    // show a spinner on the retry instead of the failure it is retrying.
    setFailure(null);
    // Stryker disable next-line ArithmeticOperator: a dependency of the fetch
    // effect and nothing else, so any change re-runs it.
    setAttempt((count) => count + 1);
  },
  // Stryker disable next-line ArrayDeclaration: any constant array is the same
  // array to React — the list is compared element by element against the last
  // render's, and a literal that never changes never differs from itself.
  []);

  const refresh = useCallback(() => {
    // The memo is what the fetch effect checks before asking, so dropping it is
    // what turns the attempt bump below into a real read rather than a no-op.
    invalidatePersonDetails(key);
    forceNext.current = true;
    setFailure(null);
    /* Stryker disable next-line ArithmeticOperator: any change, as above. */
    setAttempt((count) => count + 1);
  }, [key]);

  const error =
    failure === null
      ? null
      : failure === 'denied'
        ? t('contactDetailsDenied')
        : t('contactDetailsUnreachable', { backend: backendLabel });

  return {
    details: details ?? cache.get(key) ?? null,
    loading,
    error,
    loaded: loaded || cache.has(key),
    unavailable: student !== null && personId === null,
    retry,
    refresh,
  };
}
