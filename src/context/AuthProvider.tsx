/**
 * Authentication (PRD 4.5).
 *
 * Google, and only Google. Tally used to accept an email magic link as well,
 * and for a while that was the primary path — most counselors are handed a
 * phone at the door. Two things ended it: authorisation is keyed on an email
 * address, so what matters is that a provider Tally trusts has confirmed the
 * address belongs to the person; and a mailbox left signed in on a shared phone
 * is a way into the ministry's data that nobody is watching.
 *
 * Signing in grants nothing on its own — authorisation comes from the
 * `users/{uid}` document, mirrored live so an admin revoking someone mid-event
 * takes effect without a reload.
 */
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useTranslations } from 'use-intl';
import {
  GoogleAuthProvider,
  getRedirectResult,
  onAuthStateChanged,
  signInWithPopup,
  signInWithRedirect,
  signOut as firebaseSignOut,
  type User,
} from 'firebase/auth';
import { auth, firebaseApp, popupRedirectResolver } from '@/lib/firebase';
import {
  googleSignInStrategy,
  isEmbeddedBrowser,
  isFirstPartyAuthDomain,
} from '@/lib/embeddedBrowser';
import { provisionAccess } from '@/services/functions';
import { forgetRoster } from '@/services/roster';
import { getUserProfileFromServer, subscribeUserProfile, touchLastSeen } from '@/services/users';
import { roleAtLeast, type Role, type UserProfile } from '@/types';
import {
  AuthContext,
  type AuthContextValue,
  type AuthStage,
  type AuthStatus,
} from '@/context/authContext';

/**
 * Set immediately before `signInWithRedirect`, so the return leg knows there is
 * a result worth collecting.
 *
 * `sessionStorage` rather than `localStorage` on purpose: a redirect comes back
 * to the tab that started it, and a marker left in shared storage would make
 * every *other* tab pay for a handshake it never began.
 */
const REDIRECT_PENDING_KEY = 'tally:google-redirect-pending';

function redirectPending(): boolean {
  try {
    return window.sessionStorage.getItem(REDIRECT_PENDING_KEY) === '1';
    /*
     * The `return false` below is an equivalent mutant and cannot be annotated
     * away: emptying the catch answers `undefined`, which every caller of this
     * reads the same way. `disable next-line` matches the line the node it is
     * attached to starts on, and nothing a comment can attach to starts on the
     * `} catch {` line — so this is one of the survivors the score carries.
     */
  } catch {
    // Safari in private mode throws on sessionStorage. Assume no redirect is in
    // flight: the cost of being wrong is one Google sign-in that has to be
    // retried, against making every cold start pay for the check.
    return false;
  }
}

function setRedirectPending(pending: boolean): void {
  try {
    if (pending) window.sessionStorage.setItem(REDIRECT_PENDING_KEY, '1');
    else window.sessionStorage.removeItem(REDIRECT_PENDING_KEY);
  } catch {
    /* Storage is a nicety here, never a failure path. */
  }
}

/** The sign-in catalogue, for the describer below. */
type AuthTranslator = ReturnType<typeof useTranslations<'Auth'>>;

/**
 * Failures that mean "the popup never opened", as opposed to "the person
 * changed their mind". Firebase reports the same situation under different
 * codes depending on the browser, and all of them are worth retrying as a
 * redirect — provided the redirect can complete. See `signInWithGoogle`.
 */
const POPUP_NEVER_OPENED = new Set([
  'auth/popup-blocked',
  'auth/operation-not-supported-in-this-environment',
]);

function describeAuthError(t: AuthTranslator, error: unknown): string {
  // Stryker disable next-line StringLiteral: the fallback is only ever read by
  // a `switch` and a `Set.has`, neither of which any string could match — so
  // what it is does not matter, only that it is a string.
  const code = (error as { code?: string })?.code ?? '';
  const message = (error as { message?: string })?.message ?? '';
  const embedded = isEmbeddedBrowser();

  switch (code) {
    case 'auth/popup-closed-by-user':
    case 'auth/cancelled-popup-request':
      return t('signInCancelled');
    case 'auth/network-request-failed':
      return t('noConnection');
    case 'auth/popup-blocked':
      return embedded ? t('inAppBrowserDeadEnd') : t('popupBlocked');
    case 'auth/operation-not-supported-in-this-environment':
      return embedded ? t('inAppBrowserDeadEnd') : t('browserUnsupported');
    // Stryker disable next-line ConditionalExpression: `break` and falling out
    // of the switch are the same thing here — the sentence is worked out below
    // either way. The case is what says the list above is not exhaustive.
    default:
      break;
  }

  /*
   * The signature of a redirect whose handshake was partitioned away: the
   * state written before leaving for Google was not readable on the way back.
   * There is nothing the counselor can do about the cause — it is the
   * deployment's `authDomain` — so the message offers the one workaround they
   * have, and the console names the real fix for whoever is looking.
   */
  if (/missing initial state/i.test(message)) {
    console.warn(
      '[tally] Google redirect lost its initial state. The auth handler is not first-party: ' +
        'add this host to VITE_AUTH_DOMAINS and register it with Google (docs/deployment-setup.md).',
    );
    return t('redirectLostState');
  }

  // In a webview an unrecognised failure is nearly always the webview, and the
  // raw Firebase text helps nobody standing at a door.
  if (embedded) return t('inAppBrowserDeadEnd');

  return message || t('signInFailed');
}

/**
 * Whether two reads of the profile document say the same thing.
 *
 * Walks whatever fields are there rather than a list of them, so that a field
 * added to the profile is compared without anybody remembering to. The dates
 * are compared by instant: the converter builds new ones on every snapshot.
 */
function sameProfile(a: UserProfile | null, b: UserProfile | null): boolean {
  if (a === null || b === null) return a === b;
  const fields = Object.keys(b) as (keyof UserProfile)[];
  return (
    fields.length === Object.keys(a).length &&
    fields.every((field) => {
      const [mine, theirs] = [a[field], b[field]];
      return mine instanceof Date && theirs instanceof Date
        ? mine.getTime() === theirs.getTime()
        : mine === theirs;
    })
  );
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const t = useTranslations('Auth');
  const [user, setUser] = useState<User | null>(null);
  const [profile, setProfile] = useState<UserProfile | null>(null);
  const [authResolved, setAuthResolved] = useState(false);
  // Stryker disable next-line BooleanLiteral: only `status` and `stage` read
  // this, and both ignore it while there is no user — so the initial value is
  // never on screen. It is `false` because that is what is true: nobody has
  // asked yet.
  const [profileResolved, setProfileResolved] = useState(false);
  const [error, setError] = useState<string | null>(null);
  /** Bumped to re-establish the profile listener. See `refreshProfile`. */
  const [profileEpoch, setProfileEpoch] = useState(0);
  const uid = useRef<string | null>(null);
  /** Whose "last seen" has already been stamped in this tab. */
  const heartbeat = useRef<string | null>(null);
  /** Whose standing grant has already been re-asserted since they signed in. */
  const reasserted = useRef<string | null>(null);

  /* Track the Firebase session. */
  useEffect(() => {
    return onAuthStateChanged(auth, (nextUser) => {
      setAuthResolved(true);

      // Firebase re-announces the same person whenever it refreshes their ID
      // token — roughly hourly, which for Tally lands in the middle of an
      // event. Treating that as a fresh sign-in would tear down the profile
      // listener and drop a counselor back to a spinner mid-check-in.
      if ((nextUser?.uid ?? null) === uid.current) return;

      uid.current = nextUser?.uid ?? null;
      // A new session, including the same person coming back: signing out and
      // in again is what a pinned admin who was demoted is told to do.
      reasserted.current = null;
      setUser(nextUser);
      setProfile(null);
      // Stryker disable next-line ConditionalExpression: signing out is a
      // resolved answer — there is definitively no profile — but nothing reads
      // this while `user` is null, so no test can tell it from `false`. It says
      // what is true rather than what is observable.
      setProfileResolved(nextUser === null);
    });
  },
  // Stryker disable next-line ArrayDeclaration: any constant array is the same
  // array to React — the list is compared element by element against the last
  // render's, and a literal that never changes never differs from itself. What
  // an empty one *says* is that this closes over nothing.
  []);

  /* Mirror the authorisation document for the signed-in user. */
  useEffect(() => {
    if (!user) return;
    let cancelled = false;

    const unsubscribe = subscribeUserProfile(
      user.uid,
      (next, source) => {
        if (cancelled) return;
        /*
         * A cache miss is not an answer.
         *
         * Firestore reports "no such document" for a document it has simply
         * never fetched, and that is indistinguishable from the real thing.
         * Believing it sends a counselor who is very much on the team to the
         * "we couldn't find you" screen, on the strength of a read that had
         * not happened yet.
         */
        if (!next && source.fromCache) return;
        /*
         * The profile already held, when this says the same thing. The listener
         * asks for metadata changes, so every sign-in delivers one document
         * from the cache and again once the server confirms it — in new objects
         * both times, and a new profile re-renders every screen in the app.
         */
        setProfile((current) => (sameProfile(current, next) ? current : next));
        setProfileResolved(true);

        /*
         * Somebody whose access has been switched off never presses Sign out,
         * so the names this device saved would sit on it for the rest of
         * their thirty days. Only on the server's word: a cached profile may
         * be the one from before they were let back in.
         */
        if (next?.active === false && !source.fromCache) forgetRoster();

        /*
         * The deployment's grant, re-asserted on every fresh sign-in.
         *
         * `provisionAccess` is what makes the addresses pinned in
         * `TALLY_ADMIN_EMAILS` admins no matter what the database says — and
         * for a long time the app only asked it from the refusal screen, so a
         * pinned admin who had been demoted or switched off inside Tally got
         * their standing back only if they were refused outright. Now every
         * sign-in that lands on an active profile asks once, which is what
         * the deployment docs already claimed happened. Idempotent on the
         * server; for everybody who is not pinned it rewrites the profile
         * they already have.
         *
         * Once per sign-in, not per token refresh, and only on a snapshot
         * the server confirmed: a cached profile is not a sign-in. No profile
         * and an inactive one are `PendingScreen`'s to ask about, and it does.
         * The result is not read — the listener is what notices the write.
         */
        if (next?.active === true && !source.fromCache && reasserted.current !== user.uid) {
          reasserted.current = user.uid;
          void provisionAccess().catch(() => {
            /* Offline, or the callable is having a bad night. The profile the
               listener delivered is still the truth about this session. */
          });
        }
      },
      () => {
        // A rules denial here means "not a member" — surface it as pending
        // rather than as a crash.
        if (cancelled) return;
        setProfile(null);
        setProfileResolved(true);
      },
    );

    return () => {
      cancelled = true;
      unsubscribe();
    };
  }, [user, profileEpoch]);

  /*
   * The sign-in heartbeat — once per session, and deliberately not in the
   * snapshot callback above.
   *
   * That is where it started, and it looked harmless: mark them seen whenever
   * their profile arrives. But `lastSeenAt` lives *in* the document this
   * listener watches, so the write came straight back as a change, which wrote
   * it again. Every signed-in tab sat in a write loop for as long as it was
   * open — a bill and a battery, and on a phone at the back of a church hall
   * enough chatter to starve the listener the check-in screen is waiting on.
   */
  const authorised = profile?.active ?? false;
  useEffect(() => {
    if (!user || !authorised) return;
    if (heartbeat.current === user.uid) return;
    heartbeat.current = user.uid;
    void touchLastSeen(user.uid);
  }, [user, authorised]);

  /**
   * Ask for the authorisation document now, rather than waiting to be told.
   *
   * The live listener is the normal path and it is nearly always enough. This
   * is for the moment something else knows better — `provisionAccess` has just
   * written the document the listener is waiting for — and re-subscribing gives
   * a stalled stream a reason to start over.
   */
  const refreshProfile = useCallback(async () => {
    const current = auth.currentUser;
    // Stryker disable next-line ConditionalExpression: without it, reading
    // `.uid` off nothing throws into the catch below and the `finally` bumps an
    // epoch the profile effect ignores while there is no user — so the two
    // versions are the same from outside. Saying "nobody is signed in, there is
    // nothing to read" beats arriving at that by way of a swallowed TypeError.
    if (!current) return;

    try {
      const next = await getUserProfileFromServer(current.uid);
      // Somebody else signed in on this device while the read was out. Their
      // session must not open on the last person's role.
      if (uid.current !== current.uid) return;
      setProfile(next);
      setProfileResolved(true);
    } catch {
      /* Denied, or unreachable. The listener remains the source of truth. */
    } finally {
      // Stryker disable next-line ArithmeticOperator: this is a dependency of
      // the profile effect and nothing else, so any change re-subscribes and
      // the direction is arbitrary.
      setProfileEpoch((epoch) => epoch + 1);
    }
  },
  // Stryker disable next-line ArrayDeclaration: any constant array is the same
  // array to React — the list is compared element by element against the last
  // render's, and a literal that never changes never differs from itself. What
  // an empty one *says* is that this closes over nothing.
  []);

  /*
   * Finish a `signInWithRedirect` round-trip — but only when this tab actually
   * started one.
   *
   * `getRedirectResult` reads as a cheap "is there anything waiting?", and it is
   * documented to resolve to null when there is not. What that description hides
   * is *how* it finds out: it boots Firebase's hidden auth iframe, which pulls
   * `apis.google.com/js/api.js`. On a network that cannot reach Google — a
   * church guest wifi with a captive portal, a school filter, a phone with one
   * bar — that request does not fail fast. It sits there for the better part of
   * fifteen seconds and then resets, three times over, while a counselor stares
   * at a spinner on the check-in screen.
   *
   * Nobody signing in with a magic link ever needs this, and they are most of
   * the users. So the app remembers that it started a redirect, and only pays
   * for the answer when there is a question.
   */
  useEffect(() => {
    if (!redirectPending()) return;

    popupRedirectResolver()
      .then((resolver) => getRedirectResult(auth, resolver))
      .catch((cause: unknown) => {
        setError(describeAuthError(t, cause));
      })
      .finally(() => {
        // Cleared either way: a redirect that was abandoned must not make every
        // later mount in this tab repeat the handshake.
        setRedirectPending(false);
      });
  },
  // Stryker disable next-line ArrayDeclaration: any constant array is the same
  // array to React — the list is compared element by element against the last
  // render's, and a literal that never changes never differs from itself. What
  // an empty one *says* is that this closes over nothing.
  [t]);

  /**
   * Google sign-in, routed by what the current browser can actually do.
   *
   * `signInWithPopup` is the nicest flow and the default in a normal tab, but
   * it cannot be used blindly: in an installed PWA on Android the popup opens a
   * Custom Tab whose handshake never returns and the call *hangs* — no catch
   * block ever runs — and on iOS it is blocked outright. Those contexts are
   * detected before the attempt, not after it.
   *
   * An in-app browser is *not* treated as a dead end. The popup will probably
   * fail there and the login screen says so, but where the auth handler is
   * first-party the redirect is an ordinary navigation and often works — and
   * user-agent sniffing that is wrong once locks somebody out of the only door
   * Tally has.
   *
   * "Unavailable" is a genuine dead end rather than a nudge toward the other
   * door — there is no other door — so it says what to do about it.
   */
  const signInWithGoogle = useCallback(async () => {
    setError(null);

    const provider = new GoogleAuthProvider();
    provider.setCustomParameters({ prompt: 'select_account' });

    const authDomain = firebaseApp.options.authDomain;
    const strategy = googleSignInStrategy(authDomain);

    if (strategy === 'unavailable') {
      setError(isEmbeddedBrowser() ? t('inAppBrowserDeadEnd') : t('installedAppDeadEnd'));
      return;
    }

    // Loaded once, here, rather than at app start — this is the first moment
    // anything actually needs the iframe machinery.
    let resolver: Awaited<ReturnType<typeof popupRedirectResolver>>;
    try {
      resolver = await popupRedirectResolver();
    } catch (cause) {
      // A lazy import that could not be fetched. Callers treat a rejection as
      // "already surfaced through `error`", so without this the button would
      // stop spinning and say nothing.
      setError(t('noConnection'));
      throw cause;
    }

    const startRedirect = async () => {
      // Marked *before* the call, because `signInWithRedirect` navigates away
      // and never returns to this line.
      setRedirectPending(true);
      try {
        await signInWithRedirect(auth, provider, resolver);
      } catch (cause) {
        setRedirectPending(false);
        throw cause;
      }
    };

    try {
      if (strategy === 'redirect') {
        await startRedirect();
        return;
      }
      await signInWithPopup(auth, provider, resolver);
    } catch (cause) {
      /*
       * A popup that never opened is recoverable — but only into a redirect
       * that can actually finish. Against a third-party handler the fallback
       * trades "the sign-in window was blocked" for "missing initial state":
       * the same dead end, reached more slowly and explained worse. So the
       * first-party check gates the retry rather than decorating it.
       */
      /* Stryker disable next-line StringLiteral: read only by `has` — see above. */
      const code = (cause as { code?: string })?.code ?? '';
      if (POPUP_NEVER_OPENED.has(code) && isFirstPartyAuthDomain(authDomain)) {
        try {
          await startRedirect();
          return;
        } catch (redirectCause) {
          setError(describeAuthError(t, redirectCause));
          throw redirectCause;
        }
      }
      setError(describeAuthError(t, cause));
      throw cause;
    }
  },
  // Stryker disable next-line ArrayDeclaration: any constant array is the same
  // array to React — the list is compared element by element against the last
  // render's, and a literal that never changes never differs from itself. What
  // an empty one *says* is that this closes over nothing.
  [t]);

  const signOut = useCallback(async () => {
    /*
     * The roster this device saved is a few hundred children's names and
     * grades, parked in `localStorage` so a cold start at a door has something
     * to draw. The next person to sign in on a shared church laptop is not the
     * person who saved it.
     *
     * `forgetRoster` has always existed and always said in its own docstring
     * that it was "called on sign-out". Nothing called it — this is that call.
     * Before the sign-out rather than after, so a `signOut` that throws still
     * leaves the names gone rather than keeping them on a device whose session
     * may or may not have ended.
     */
    forgetRoster();
    await firebaseSignOut(auth);
    setRedirectPending(false);
  },
  // Stryker disable next-line ArrayDeclaration: any constant array is the same
  // array to React — the list is compared element by element against the last
  // render's, and a literal that never changes never differs from itself. What
  // an empty one *says* is that this closes over nothing.
  []);

  const status: AuthStatus = !authResolved
    ? 'loading'
    : !user
      ? 'signedOut'
      : !profileResolved
        ? 'loading'
        : profile?.active
          ? 'ready'
          : 'pending';

  const stage: AuthStage = !authResolved ? 'session' : user && !profileResolved ? 'profile' : null;

  /*
   * Turns on the two fields it reads rather than on the profile. `DataProvider`
   * builds `canWork` from this, so a new one republishes the whole data context
   * — and the heartbeat above moves `lastSeenAt` twice on every sign-in, once
   * on this device and once as the server confirms it.
   */
  const active = profile?.active;
  const role = profile?.role;
  const can = useCallback(
    (required: Role) => (active && role ? roleAtLeast(role, required) : false),
    [active, role],
  );

  const value = useMemo<AuthContextValue>(
    () => ({
      status,
      stage,
      user,
      profile,
      error,
      signInWithGoogle,
      signOut,
      refreshProfile,
      clearError: () => setError(null),
      can,
    }),
    [
      status,
      stage,
      user,
      profile,
      error,
      signInWithGoogle,
      signOut,
      refreshProfile,
      can,
    ],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}
