/**
 * Route guards.
 *
 * `AuthGate` turns `useAuth().status` into one of four screens, and owns the
 * handoff from "signed in to Google" to "allowed in": a counselor who has just
 * signed in has a Firebase uid but no `users/{uid}` document, and rules forbid
 * them creating one. The `provisionAccess` callable matches their verified
 * address against Tally's own records server-side — the invitations an admin
 * wrote and the addresses the deployment pins — which is the only way out of
 * the `pending` state.
 *
 * The four screens a stranded person reads are worded for the person reading
 * them, not for the system that refused them. Nothing here names where the
 * allowlist lives or who administers it beyond what they can act on: the
 * exact address to send somebody, the Team page a leader adds it on, and the
 * way to try a different Google account — which is the commonest reason a
 * volunteer is standing on this screen at all.
 *
 * `RequireRole` is the second, cheaper gate: it hides core-team screens from
 * counselors. It is a UX affordance only — Firestore rules are the real fence.
 */
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { Link, Navigate, useLocation, useNavigate } from 'react-router-dom';
import { useAuth, useCanSee, useChurchLeader, useReadOnly, type AuthStage } from '@/context/authContext';
import { provisionAccess, type ProvisionAccessResult } from '@/services/functions';
import { Button, ErrorBanner, LoadingScreen, Spinner } from '@/components/ui';
import { loginPathFor } from '@/features/auth/loginNext';
import { PlacementNotes } from '@/features/auth/placement';
import type { Role } from '@/types';
import { useTranslations } from 'use-intl';

export function AuthGate({ children }: { children: ReactNode }): ReactNode {
  const t = useTranslations('Auth');
  const { status, stage } = useAuth();
  const location = useLocation();

  /*
   * Whether anybody has been signed in under this gate. The page somebody
   * signed out on is not where the next person to use the device was going, so
   * only an arrival with no session carries its address through sign-in.
   */
  const hadSession = useRef(false);
  useEffect(() => {
    if (status === 'ready' || status === 'pending') hadSession.current = true;
  }, [status]);

  /*
   * Whether the pending screen still has something to say after the profile
   * lands.
   *
   * `provisionAccess` writes `users/{uid}` first and answers last, so the live
   * listener lets a new counselor in *before* the screen has been told which
   * gatherings their invitation could not put them on — and that answer is
   * given once. Without this it went to an unmounted component, and the person
   * found out at a door on Sunday.
   */
  const [held, setHeld] = useState(false);
  if (held && (status === 'signedOut' || status === 'loading')) setHeld(false);

  // One return for both statuses, so the screen that asked is the one that
  // hears the answer rather than a fresh one that would ask again.
  if (status === 'pending' || (status === 'ready' && held)) {
    return <PendingScreen admitted={status === 'ready'} onHold={setHeld} />;
  }

  switch (status) {
    case 'loading':
      return <RestoringSession stage={stage} message={t('signingIn')} />;
    case 'signedOut':
      return <Navigate to={hadSession.current ? '/login' : loginPathFor(location)} replace />;
    case 'ready':
      return children;
  }
}

/** How long to wait before admitting that restoring the session is not going well. */
const SLOW_RESTORE_MS = 8000;

/**
 * The "am I signed in?" screen, with a way out.
 *
 * Restoring a Firebase session normally takes a moment, but it can stall
 * indefinitely — a network that blocks Google's auth endpoints (school and
 * church filtering does this), a wedged service worker, an IndexedDB the
 * browser will not open in private mode. Left alone the app shows a spinner
 * forever, which is the single worst thing to hand a volunteer with a queue at
 * the door: nothing to read, nothing to press, no way to tell broken from slow.
 */
export function RestoringSession({ stage, message }: { stage: AuthStage; message: string }) {
  const t = useTranslations('Auth');
  const { signOut } = useAuth();
  const [slow, setSlow] = useState(false);

  useEffect(() => {
    const timer = setTimeout(() => setSlow(true), SLOW_RESTORE_MS);
    return () => clearTimeout(timer);
  }, []);

  if (!slow) return <LoadingScreen message={message} />;

  /*
   * Two different waits, two different pieces of advice.
   *
   * `session` is Firebase deciding whether there is a sign-in at all — a
   * network problem, and "check the wifi" is the right thing to say. `profile`
   * means the session is fine and Firestore has not delivered the document that
   * says what this person may do, which reloading rarely fixes.
   *
   * "Sign in again" is a sign-out, and only offered on `profile`. It used to be
   * a link to /login, which waits on this same status — a second spinner with
   * nothing to press. On `session` a sign-out would queue behind the very
   * restore that is stuck, so reloading is the only honest offer.
   *
   * The `data-stage` attribute is not decoration: a stuck app is the hardest
   * thing to diagnose from a volunteer's description, and it is what a failing
   * test report shows too.
   */

  return (
    <div
      data-stage={stage ?? 'unknown'}
      className="flex min-h-dvh flex-col items-center justify-center gap-4 px-6 text-center"
    >
      <Spinner className="size-8" />
      <div>
        <p className="font-medium text-ink-200">{t('slowTitle')}</p>
        <p className="mt-1 max-w-sm text-sm text-ink-500">{stage === 'profile' ? t('slowBody') : t('slowBodySession')}</p>
      </div>
      <div className="flex flex-wrap items-center justify-center gap-2">
        <Button variant="secondary" onClick={() => window.location.reload()}>
          {t('reload')}
        </Button>
        {stage === 'profile' ? (
          <Button onClick={() => void signOut()}>{t('signInAgain')}</Button>
        ) : null}
      </div>
    </div>
  );
}

export function RequireRole({
  role,
  viewers = false,
  churchWide = false,
  children,
}: {
  role: Role;
  /**
   * Open to a viewer as well — a screen that reads, whose controls that write
   * are withheld from them where they are drawn. Off by default, so a screen
   * nobody has checked for a viewer stays closed to one: Review holds parents'
   * phone numbers and Settings the church's integration config, and neither is
   * a viewer's.
   */
  viewers?: boolean;
  /** For what every event shares: a leader of one group is not enough. */
  churchWide?: boolean;
  children: ReactNode;
}): ReactNode {
  const t = useTranslations('Auth');
  const tAccount = useTranslations('Account');
  const tErrors = useTranslations('Errors');
  const { can } = useAuth();
  const canSee = useCanSee();
  // "Checking students in is all yours" is the one thing untrue of a viewer.
  const readOnly = useReadOnly();
  const churchLeader = useChurchLeader();
  const allowed = (viewers ? canSee(role) : can(role)) && (!churchWide || churchLeader);

  /*
   * Whether this screen was open to the reader a moment ago.
   *
   * The profile is a live subscription, so an admin changing somebody's role
   * on a Tuesday replaces whatever they were looking at with the refusal
   * below, mid-edit. "Core team only" is a true sentence and the wrong one
   * there: it reads as though they had wandered somewhere they never belonged,
   * when what actually happened is that their access changed under them a
   * second ago. The app knows which, because it rendered the screen.
   */
  const { pathname } = useLocation();
  const [openedAt, setOpenedAt] = useState(allowed ? pathname : null);
  // Kept while the path is: the profile stream delivers again a moment after
  // the change, and the explanation has to outlive that. Kept per path because
  // the router reuses this component from one guarded screen to the next, and
  // having had the dashboard is not having had Settings.
  if (allowed && openedAt !== pathname) setOpenedAt(pathname);
  const demoted = !allowed && openedAt === pathname;

  if (allowed) return children;

  /*
   * A screen open to every counselor refuses one kind of person, and "core
   * team only" would send a viewer to ask for more than the screen needs.
   */
  const viewOnly = readOnly && role === 'counselor';

  return (
    <div className="px-4 py-10">
      <div className="mx-auto flex max-w-sm flex-col items-center gap-3 rounded-2xl bg-ink-900 px-6 py-8 text-center ring-1 ring-ink-800">
        <p className="text-base font-semibold text-ink-100">
          {demoted
            ? t('roleChangedTitle')
            : viewOnly
              ? tAccount('viewOnlyBadge')
              : t(churchWide ? 'churchLeadersOnlyTitle' : 'coreOnlyTitle')}
        </p>
        <p className="text-sm text-ink-500">
          {viewOnly
            ? tErrors('auth.readOnly')
            : readOnly
              ? t('coreOnlyBodyViewer')
              : demoted
                ? t('roleChangedBody')
                : t(churchWide ? 'churchLeadersOnlyBody' : 'coreOnlyBody')}
        </p>
        <Link
          to="/"
          className="mt-2 inline-flex min-h-11 items-center justify-center rounded-xl bg-ink-800 px-4 text-sm font-semibold text-ink-100 ring-1 ring-ink-700 hover:bg-ink-700"
        >
          {t('backToCheckIn')}
        </Link>
      </div>
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/* Pending — the handoff from a Google session to a Tally profile              */
/* -------------------------------------------------------------------------- */

/** A role's stored value against the word a person reads. */
const ROLE_LABEL = {
  viewer: 'roleViewer',
  counselor: 'roleCounselor',
  core: 'roleCore',
  admin: 'roleAdmin',
} as const;

type ProvisionPhase =
  | { kind: 'checking' }
  | { kind: 'result'; result: ProvisionAccessResult }
  | { kind: 'error'; error: ReturnType<typeof describeProvisionError> };

/**
 * A callable's failure, as an `Errors.*` key rather than a sentence.
 *
 * The one case that is not a key is a server message we did not write: an
 * `HttpsError` whose text came back from the function itself. That is passed
 * through as-is — English, but true — which is the same fallback Numbers'
 * `useApiErrorMessage` makes for a code it does not recognise.
 */
type ProvisionErrorKey =
  | 'provisionUnauthenticated'
  | 'provisionPermissionDenied'
  | 'provisionUnavailable'
  | 'provisionUnknown';

function describeProvisionError(error: unknown): { key: ProvisionErrorKey; raw?: string } {
  const code = (error as { code?: string })?.code ?? '';
  switch (code) {
    case 'functions/unauthenticated':
      return { key: 'provisionUnauthenticated' };
    case 'functions/permission-denied':
      return { key: 'provisionPermissionDenied' };
    case 'functions/not-found':
    case 'functions/internal':
    case 'functions/unavailable':
      return { key: 'provisionUnavailable' };
    default: {
      const raw = (error as { message?: string })?.message;
      return raw ? { key: 'provisionUnknown', raw } : { key: 'provisionUnknown' };
    }
  }
}

/**
 * When to look again for the document `provisionAccess` has just written, in ms
 * after the grant. Four tries over six seconds, then the screen stops pretending
 * and hands over a button.
 */
const OPENING_RETRIES = [300, 1200, 3000, 6000];

/** Grace after the last retry for its answer to land before the screen gives up. */
const OPENING_GRACE_MS = 3000;
const OPENING_GIVE_UP_MS = Math.max(...OPENING_RETRIES) + OPENING_GRACE_MS;

/** How long somebody already let in waits to hear what their invitation did. */
const ADMITTED_WAIT_MS = 4000;

/** How long the Copy button reads "Copied" before it is a Copy button again. */
const COPIED_FEEDBACK_MS = 2000;

function PendingScreen({
  admitted,
  onHold,
}: {
  /** The profile has landed; the app is open behind this screen. */
  admitted: boolean;
  /** Keep this screen up past that moment, or stop keeping it. */
  onHold: (held: boolean) => void;
}) {
  const t = useTranslations('Auth');
  const tErrors = useTranslations('Errors');
  const tAccount = useTranslations('Account');
  const tJoin = useTranslations('Join');
  const tPco = useTranslations('Pco');
  const { user, signOut, refreshProfile } = useAuth();
  const navigate = useNavigate();
  const [phase, setPhase] = useState<ProvisionPhase>({ kind: 'checking' });
  const [stuck, setStuck] = useState(false);
  const [copied, setCopied] = useState(false);
  const [copyBlocked, setCopyBlocked] = useState(false);
  const addressRef = useRef<HTMLSpanElement>(null);
  const copyTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  // Provisioning is a server-side write, so it must not fire twice on the
  // double mount React StrictMode performs in development.
  const requested = useRef(false);

  useEffect(() => {
    return () => {
      if (copyTimer.current) clearTimeout(copyTimer.current);
    };
  }, []);

  const check = useCallback(async () => {
    setPhase({ kind: 'checking' });
    onHold(true);
    try {
      const { data } = await provisionAccess();
      setPhase({ kind: 'result', result: data });
      // Only a skip is worth a press: it is the one thing here somebody has
      // to act on. Everybody else goes straight in, as they always did.
      onHold(data.status === 'granted' && (data.skipped?.length ?? 0) > 0);
    } catch (cause) {
      setPhase({ kind: 'error', error: describeProvisionError(cause) });
      onHold(false);
    }
  }, [onHold]);

  useEffect(() => {
    if (requested.current) return;
    requested.current = true;
    void check();
  }, [check]);

  // Let in, and the answer is not coming. The queue at the door matters more.
  const waiting = admitted && phase.kind === 'checking';
  useEffect(() => {
    if (!waiting) return;
    const timer = setTimeout(() => onHold(false), ADMITTED_WAIT_MS);
    return () => clearTimeout(timer);
  }, [waiting, onHold]);

  const granted = phase.kind === 'result' && phase.result.status === 'granted';

  /*
   * A grant is not the same as being let in.
   *
   * `provisionAccess` writes `users/{uid}` with the Admin SDK, and the live
   * listener in AuthProvider is what notices. It usually does — but it is one
   * Firestore stream, and if that stream is the thing having a bad night
   * (a phone that changed networks between the sign-in and the write, a
   * half-open connection Safari has not yet given up on) then nothing will ever
   * wake this screen, and a counselor stands under "Opening Tally…" with a
   * queue at the door.
   *
   * So the screen asks instead of waiting. Each attempt re-reads the document
   * from the server and restarts the listener; if the app is let in, this whole
   * component unmounts and the timers go with it.
   */
  useEffect(() => {
    if (!granted || admitted) return;

    const timers = OPENING_RETRIES.map((delay) =>
      setTimeout(() => void refreshProfile(), delay),
    );
    const giveUp = setTimeout(() => setStuck(true), OPENING_GIVE_UP_MS);

    return () => {
      for (const timer of timers) clearTimeout(timer);
      clearTimeout(giveUp);
    };
  }, [granted, admitted, refreshProfile]);

  const email = user?.email ?? null;
  const signOutButton = (
    <Button variant="ghost" fullWidth onClick={() => void signOut()}>
      {tAccount('signOut')}
    </Button>
  );

  /*
   * The address, onto the clipboard.
   *
   * The only useful next act on the refusal screen is telling somebody the
   * exact address, and until now it was read off the glass into a text message
   * — where `jo.smith` becomes `josmith` and the leader adds the wrong one. A
   * clipboard that refuses (http origins, some in-app browsers) says so and
   * selects the address, so the next press is the phone's own Copy.
   */
  const copyAddress = async () => {
    if (!email) return;
    try {
      await navigator.clipboard.writeText(email);
      setCopied(true);
      setCopyBlocked(false);
      if (copyTimer.current) clearTimeout(copyTimer.current);
      copyTimer.current = setTimeout(() => setCopied(false), COPIED_FEEDBACK_MS);
    } catch {
      setCopyBlocked(true);
      if (addressRef.current) window.getSelection()?.selectAllChildren(addressRef.current);
    }
  };

  /*
   * Out, and back to the chooser.
   *
   * The personal-instead-of-church account is the commonest reason anybody is
   * standing on this screen, and its fix used to be a grey line under a "Try
   * again" that asked the same question of the same account. The provider
   * already sets `prompt: 'select_account'`; signing out is what makes Google
   * honour it rather than silently re-using the session it has. The `switch`
   * flag lets the login screen say which account to pick this time.
   */
  const switchAccount = async () => {
    await signOut();
    navigate('/login?switch=1', { replace: true });
  };

  /* Which account this is about. A phone holds more than one, and a church that
     moved everybody to new addresses switches the old ones off. */
  const addressCard = email ? (
    <>
      <div className="flex items-center gap-3 rounded-xl bg-ink-900 px-4 py-3 text-sm ring-1 ring-ink-800">
        <p className="min-w-0 flex-1">
          <span className="block text-xs uppercase tracking-wide text-ink-500">
            {t('signedInAs')}
          </span>
          {/* `select-text` opts back out of the app-wide selection lock
              in src/index.css: this is the one string on the screen that
              exists to be carried somewhere else. */}
          <span ref={addressRef} className="mt-0.5 block select-text break-all font-medium text-ink-100">
            {email}
          </span>
        </p>
        <Button variant="secondary" size="sm" onClick={() => void copyAddress()}>
          {copied ? t('copied') : t('copy')}
        </Button>
      </div>
      {copyBlocked ? <p className="text-sm text-warn-400">{tPco('copyBlocked')}</p> : null}
    </>
  ) : null;

  let title = t('checkingTitle');
  let body: ReactNode = (
    <div className="flex items-center gap-3 text-sm text-ink-400">
      <Spinner label={t('checkingAria')} />
      <span>{t('checkingBody')}</span>
    </div>
  );

  if (phase.kind === 'error') {
    title = t('errorTitle');
    body = (
      <>
        <ErrorBanner message={phase.error.raw ?? tErrors(phase.error.key)} />
        <Button fullWidth onClick={() => void check()}>
          {tErrors('tryAgain')}
        </Button>
        {signOutButton}
      </>
    );
  } else if (phase.kind === 'result') {
    /*
     * The server's `message` is not read for a result the client has words
     * for. It was, once, as small print under the big text — and the two were
     * written at different times by different people, so the refusal screen
     * could say one thing in the heading and another underneath. The error
     * branch above is the one place it still shows, because there the client
     * has no key of its own.
     */
    const { status, role } = phase.result;

    if (status === 'granted') {
      title = t('grantedTitle');
      body = (
        <>
          {/* Two whole sentences rather than one with a clause spliced into
              it: the role sits in a different place in a Chinese clause, and a
              fragment appended mid-sentence cannot be moved by a translator. */}
          <p className="text-sm text-ink-300">
            {role ? t('grantedBodyWithRole', { role: tAccount(ROLE_LABEL[role]) }) : t('grantedBody')}
          </p>
          {/* What the invitation this sign-in consumed asked for, and what
              became of it. Absent on every sign-in that redeemed nothing,
              which is every sign-in after the first. */}
          <PlacementNotes
            placed={phase.result.placed}
            skipped={phase.result.skipped}
            placedGroups={phase.result.placedGroups}
            skippedGroups={phase.result.skippedGroups}
          />
          {admitted ? (
            <Button fullWidth onClick={() => onHold(false)}>
              {tJoin('openTally')}
            </Button>
          ) : stuck ? (
            <>
              {/* Access exists; only this tab has failed to see it. Reloading
                  rebuilds the Firestore client from nothing, which is the one
                  thing a stuck stream reliably survives. */}
              <p className="text-sm text-ink-500">{t('stuckBody')}</p>
              <Button fullWidth onClick={() => window.location.reload()}>
                {tErrors('reload')}
              </Button>
              {signOutButton}
            </>
          ) : (
            <div className="flex items-center gap-3 text-sm text-ink-400">
              <Spinner label={t('openingAria')} />
              <span>{t('opening')}</span>
            </div>
          )}
        </>
      );
    } else if (status === 'not-on-roster') {
      title = t('notFoundTitle');
      body = (
        <>
          <p className="text-sm text-ink-300">{t('notFoundBody')}</p>
          {addressCard}
          <p className="text-sm text-ink-500">{t('notFoundHelp')}</p>
          <p className="text-xs text-ink-500">{t('notFoundLinkHint')}</p>
          {/* The wrong-account fix is the primary act; "Try again" is for the
              person who has just been added and is standing here already. */}
          <Button fullWidth onClick={() => void switchAccount()}>
            {t('useDifferentAccount')}
          </Button>
          <Button variant="ghost" fullWidth onClick={() => void check()}>
            {tErrors('tryAgain')}
          </Button>
          {/* For whoever inherits the install: the way back in when nobody is
              left who can open Team. It lives here because the Team screen's
              empty state cannot render for a person with no access. */}
          <p className="text-xs text-ink-500">{t('notFoundPinned')}</p>
        </>
      );
    } else {
      title = t('inactiveTitle');
      body = (
        <>
          <p className="text-sm text-ink-300">{t('inactiveBody')}</p>
          {addressCard}
          <p className="text-sm text-ink-500">{t('inactiveHelp')}</p>
          <Button variant="secondary" fullWidth onClick={() => void switchAccount()}>
            {t('useDifferentAccount')}
          </Button>
          {signOutButton}
        </>
      );
    }
  }

  return (
    <div className="flex min-h-dvh items-center justify-center bg-ink-950 px-6 py-12 pt-safe pb-safe">
      <div className="w-full max-w-sm">
        <p className="text-sm font-bold uppercase tracking-widest text-brand-400">Tally</p>
        <h1 className="mt-2 text-xl font-semibold text-ink-50">{title}</h1>
        {/* Stable node across phases so the outcome is announced, not silently swapped. */}
        <div className="mt-5 flex flex-col gap-3" aria-live="polite">
          {body}
        </div>
      </div>
    </div>
  );
}
