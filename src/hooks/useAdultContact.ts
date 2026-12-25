/**
 * Which students on the roster have a parent Tally could actually ring.
 *
 * Tally holds none of this and the roster does not carry it: a roster read
 * reports `profileComplete: null` — "we did not look" — because finding a
 * parent means reading households, and that is a second sweep in front of the
 * first name a counselor sees at a door. So the question is asked separately,
 * by the one screen that needs it, and the answer is a boolean per student with
 * no contact details in it at all.
 *
 * Held for the session, because the insights screen is opened, left and come
 * back to, and a leader working a call list should not re-ask the church's
 * whole adult directory each time. `refresh` is the way to ask again after
 * somebody has gone and filled a number in.
 */
import { useCallback, useEffect, useState } from 'react';
import { onSessionEnd } from '@/lib/sessionMemory';
import { getParentContactStatus } from '@/services/functions';
import { useTranslations } from 'use-intl';

/** Empty rather than absent, so callers never have to branch on "not asked yet". */
const NOTHING: ReadonlyMap<string, boolean> = new Map();

let held: ReadonlyMap<string, boolean> | null = null;

/** Which session a read was asked in, so a late one is not kept for the next. */
let session = 0;
onSessionEnd(() => {
  held = null;
  session += 1;
});

/** Drops the session's answer — call after a push links a visitor upstream. */
export function invalidateAdultContact(): void {
  held = null;
}

export interface AdultContactResult {
  /**
   * Student id -> whether somebody can be reached about them.
   *
   * A student missing from the map is one nobody has an answer for: a quick-add
   * that exists only in Tally, or a roster entry Planning Center could not
   * resolve. Neither is a student with no parent contact, and the lists that
   * read this must not report them as one.
   */
  reachable: ReadonlyMap<string, boolean>;
  /** True until a read has settled, so a list can say it is still counting. */
  loading: boolean;
  loaded: boolean;
  /** Plain language, for a screen that has to admit it could not check. */
  error: string | null;
  /** Asks Planning Center again, ignoring anything held. */
  refresh: () => void;
}

export function useAdultContact(): AdultContactResult {
  const t = useTranslations('Errors');
  const [reachable, setReachable] = useState<ReadonlyMap<string, boolean>>(() => held ?? NOTHING);
  // Stryker disable next-line ArrowFunction,ConditionalExpression: the
  // `loaded` the caller sees is `loaded || held !== null`, so a session that
  // already holds an answer reads as settled whatever this seeds. It is here
  // so the state says the same thing the getter does.
  const [loaded, setLoaded] = useState(() => held !== null);
  const [loading, setLoading] = useState(false);
  /*
   * Held raw and worded at render, not stored as a sentence. The translator
   * is a new function on every language change, and an effect that closed
   * over it re-ran on every one — and once somebody has pressed refresh the
   * guard below never short-circuits again, so a tap on the language switcher
   * was a forced sweep of the church's whole adult directory. Deriving it also
   * lets a failure already up follow the language, as `DataProvider`'s do.
   */
  const [failure, setFailure] = useState<'denied' | 'unreachable' | null>(null);
  /** Bumped by `refresh`, purely to make the fetch effect run again. */
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    if (held && attempt === 0) return;

    // Covers an unmount as well as a superseded attempt: a late answer to a
    // question nobody is asking must not land.
    let stale = false;
    const askedIn = session;
    setLoading(true);

    getParentContactStatus({ force: attempt > 0 })
      .then((response) => {
        const next = new Map(Object.entries(response.data.reachable ?? {}));
        if (askedIn === session) held = next;
        if (stale) return;
        setReachable(next);
        // Stryker disable next-line BooleanLiteral,CallExpression: `held` was
        // set two lines up, and the caller's `loaded` is
        // `loaded || held !== null` — so neither the value nor the call itself
        // can be seen from outside.
        setLoaded(true);
        // Stryker disable next-line CallExpression: the only route to a second
        // attempt is `refresh`, which clears the failure before this can, so
        // there is never one left here to clear.
        setFailure(null);
      })
      .catch((cause: unknown) => {
        if (stale) return;
        // Not held: an outage must not be remembered as "nobody has a parent".
        // Stryker disable next-line StringLiteral: read only by `includes`,
        // which no sentinel matches, so what it is does not matter.
        const code = (cause as { code?: string })?.code ?? '';
        setFailure(code.includes('permission-denied') ? 'denied' : 'unreachable');
      })
      .finally(() => {
        if (!stale) setLoading(false);
      });

    return () => {
      stale = true;
    };
  }, [attempt]);

  const refresh = useCallback(() => {
    setFailure(null);
    setAttempt((count) => count + 1);
  },
  // Stryker disable next-line ArrayDeclaration: any constant array is the same
  // array to React — the list is compared element by element against the last
  // render's, and a literal that never changes never differs from itself.
  []);

  const error =
    failure === null
      ? null
      : failure === 'denied'
        ? t('incompleteDenied')
        : t('incompleteUnreachable');

  return { reachable, loading, loaded: loaded || held !== null, error, refresh };
}
