/**
 * The screens a stranded person reads.
 *
 * Somebody on the `pending` screen has signed in to Google and been told no,
 * and the words on the screen are the whole of what they have to act on. The
 * assertions here are on those words and on the two acts the refusal offers:
 * putting the exact address on the clipboard, and getting out to a different
 * Google account — which is the commonest reason anybody is standing here.
 *
 * `provisionAccess` is mocked at the service boundary and answers whatever a
 * test says the server decided; `useAuth` is a stub the way the Team screen's
 * tests stub it, so nothing here touches Firebase.
 */
import { Link, MemoryRouter, Route, Routes } from 'react-router-dom';
import { render, screen, waitFor } from '@/test/rtl';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AuthGate, RequireRole } from '@/features/auth/AuthGate';
import type { ProvisionAccessResult } from '@/services/functions';

const useAuth = vi.hoisted(() => vi.fn());
const provisionAccess = vi.hoisted(() => vi.fn());
const navigate = vi.hoisted(() => vi.fn());

vi.mock('@/context/authContext', () => ({
  useAuth,
  useCanSee: () => {
    const auth = useAuth() as { can?: (r: string) => boolean; profile?: { role?: string } | null };
    return (required: 'viewer' | 'counselor' | 'core' | 'admin') =>
      auth.can?.(required) === true || (auth.profile?.role === 'viewer' && required !== 'admin');
  },
  useChurchLeader: () => (useAuth() as { churchLeader?: boolean }).churchLeader === true,
  useReadOnly: () =>
    (useAuth() as { profile?: { role?: string; active?: boolean } | null }).profile?.role === 'viewer',
}));
vi.mock('@/services/functions', () => ({ provisionAccess }));
// The router is real — `Navigate` and `Link` need its context — and only the
// hook the switch-account button navigates with is replaced, so the test can
// read where it went without a second route to land on.
vi.mock('react-router-dom', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useNavigate: () => navigate,
}));

const signOut = vi.fn(async () => undefined);
const refreshProfile = vi.fn(async () => undefined);

const NOT_ON_ROSTER: ProvisionAccessResult = {
  status: 'not-on-roster',
  role: null,
  message: 'jo.smith@gmail.com has not been given access to Tally. Ask an admin to add you, then sign in again.',
};

const INACTIVE: ProvisionAccessResult = {
  status: 'inactive',
  role: null,
  message: 'Your access to Tally has been paused. Ask an admin to turn it back on.',
};

beforeEach(() => {
  signOut.mockClear().mockResolvedValue(undefined);
  refreshProfile.mockClear().mockResolvedValue(undefined);
  useAuth.mockReturnValue({
    status: 'pending',
    stage: null,
    user: { uid: 'uid-jo', email: 'jo.smith@gmail.com' },
    profile: null,
    error: null,
    signOut,
    refreshProfile,
    can: () => false,
  });
});

afterEach(() => {
  Reflect.deleteProperty(navigator, 'clipboard');
});

function renderPending(result: ProvisionAccessResult) {
  provisionAccess.mockResolvedValue({ data: result });
  render(
    <MemoryRouter>
      <AuthGate>
        <p>the app</p>
      </AuthGate>
    </MemoryRouter>,
  );
}

/**
 * A gathering as the server names one: a title, and a date only when it is a
 * one-off. Every case here is a chain, which is what an invitation usually
 * names — the dated shape is exercised where it is rendered, in the join page.
 */
function gathering(title: string) {
  return { title, oneOffAt: null };
}

describe('AuthGate — not on the team', () => {
  it('says the true thing, and names nothing the person cannot act on', async () => {
    renderPending(NOT_ON_ROSTER);

    expect(
      await screen.findByRole('heading', { name: 'This address isn’t on the team yet' }),
    ).toBeInTheDocument();
    expect(
      screen.getByText('This Google address hasn’t been added to Tally.'),
    ).toBeInTheDocument();
    expect(screen.getByText('jo.smith@gmail.com')).toBeInTheDocument();
    expect(screen.getByText(/add this address on the Team page/)).toBeInTheDocument();
    expect(screen.getByText(/open that link instead of signing in here/)).toBeInTheDocument();
    expect(screen.getByText(/admin addresses set up during installation always can/)).toBeInTheDocument();

    // Not the server's sentence: the big text and the small print can never
    // disagree if only one of them is written.
    expect(screen.queryByText(NOT_ON_ROSTER.message)).not.toBeInTheDocument();
    expect(screen.queryByText(/Planning Center/)).not.toBeInTheDocument();
    expect(screen.queryByText(/Settings/)).not.toBeInTheDocument();
  });

  it('puts the exact address on the clipboard', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    renderPending(NOT_ON_ROSTER);

    await userEvent.click(await screen.findByRole('button', { name: 'Copy' }));

    // Read off the glass into a text message, `jo.smith` becomes `josmith`.
    expect(writeText).toHaveBeenCalledWith('jo.smith@gmail.com');
    expect(await screen.findByRole('button', { name: 'Copied' })).toBeInTheDocument();
  });

  it('stays a Copy button when there is no clipboard to write to', async () => {
    renderPending(NOT_ON_ROSTER);

    await userEvent.click(await screen.findByRole('button', { name: 'Copy' }));

    expect(screen.getByRole('button', { name: 'Copy' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Copied' })).not.toBeInTheDocument();
  });

  it('says the clipboard refused, with the address selected for them', async () => {
    renderPending(NOT_ON_ROSTER);
    const copy = await screen.findByRole('button', { name: 'Copy' });
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText: vi.fn().mockRejectedValue(new Error('denied')) },
    });

    await userEvent.click(copy);

    expect(await screen.findByText(/Copying is blocked on this device/)).toBeInTheDocument();
    expect(window.getSelection()?.toString()).toBe('jo.smith@gmail.com');
  });

  it('makes switching Google account the primary act', async () => {
    renderPending(NOT_ON_ROSTER);

    const primary = await screen.findByRole('button', { name: 'Use a different Google account' });
    expect(primary.className).toMatch(/bg-brand-fill/);
    // "Try again" stays, for the person who has just been added — but it is
    // no longer the button that repeats the same question of the same account.
    expect(screen.getByRole('button', { name: 'Try again' }).className).toMatch(/bg-transparent/);
  });

  it('signs out, then sends the person to the login screen flagged for a different account', async () => {
    renderPending(NOT_ON_ROSTER);

    await userEvent.click(await screen.findByRole('button', { name: 'Use a different Google account' }));

    // Signing out is what makes Google honour `select_account` rather than
    // silently re-using the session it has.
    expect(signOut).toHaveBeenCalledTimes(1);
    expect(navigate).toHaveBeenCalledWith('/login?switch=1', { replace: true });
  });

  it('asks the server again on "Try again"', async () => {
    renderPending(NOT_ON_ROSTER);
    await screen.findByRole('button', { name: 'Try again' });
    expect(provisionAccess).toHaveBeenCalledTimes(1);

    await userEvent.click(screen.getByRole('button', { name: 'Try again' }));

    expect(provisionAccess).toHaveBeenCalledTimes(2);
  });
});

describe('AuthGate — switched off', () => {
  it('states the fact and the recovery, and takes no position on why', async () => {
    renderPending(INACTIVE);

    expect(
      await screen.findByRole('heading', { name: 'Your access has been switched off' }),
    ).toBeInTheDocument();
    expect(screen.getByText('An admin turned off this account’s access.')).toBeInTheDocument();
    expect(screen.getByText(/Any admin can turn it back on from Team/)).toBeInTheDocument();
    expect(screen.queryByText(INACTIVE.message)).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Sign out' })).toBeInTheDocument();
  });
});

describe('AuthGate — switched off, on the wrong account', () => {
  it('says which account it is about, and offers another', async () => {
    // Jo's church moved to new addresses; this is the old one, switched off.
    renderPending(INACTIVE);

    expect(await screen.findByText('jo.smith@gmail.com')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Use a different Google account' }));

    await waitFor(() => expect(navigate).toHaveBeenCalledWith('/login?switch=1', { replace: true }));
    expect(signOut).toHaveBeenCalled();
  });
});

describe('AuthGate — let in', () => {
  it('names the role and nothing about where the team is kept', async () => {
    renderPending({ status: 'granted', role: 'counselor', message: 'Welcome to Tally.' });

    expect(await screen.findByRole('heading', { name: 'You’re on the team' })).toBeInTheDocument();
    expect(
      screen.getByText('You’re on the team as counselor. Your access is set up.'),
    ).toBeInTheDocument();
    expect(screen.queryByText(/Planning Center/)).not.toBeInTheDocument();
  });

  /*
   * The other half of what a first sign-in did (P5).
   *
   * An invitation can carry the gatherings it is for, and `provisionAccess`
   * acts on them the first time somebody signs in. A placement confirmed here
   * is the one moment Tally can confirm the text message the volunteer is
   * holding; a skip is a fact nobody else will ever mention, because the
   * inviter does not know it happened.
   */
  it('names the gatherings the sign-in put them on', async () => {
    renderPending({
      status: 'granted',
      role: 'counselor',
      message: 'Welcome to Tally.',
      placed: [gathering('Sunday School'), gathering('Nursery')],
      skipped: [],
    });

    expect(await screen.findByText('You’ve been added to Sunday School and Nursery.')).toBeInTheDocument();
  });

  it('says a gathering it could not add, and what to do about it', async () => {
    renderPending({
      status: 'granted',
      role: 'counselor',
      message: 'Welcome to Tally.',
      placed: [gathering('Nursery')],
      skipped: [gathering('Sunday School')],
    });

    expect(await screen.findByText('You’ve been added to Nursery.')).toBeInTheDocument();
    // No name here: `provisionAccess` answers an address, not an invitation, so
    // this screen cannot name the inviter the way the join screen can.
    expect(
      screen.getByText(
        'Couldn’t add you to Sunday School because the leader who invited you can no longer add people to it. ' +
          'Ask an admin or someone on it to add you.',
      ),
    ).toBeInTheDocument();
  });

  it('keeps the sentence grammatical when more than one gathering was skipped', async () => {
    renderPending({
      status: 'granted',
      role: 'counselor',
      message: 'Welcome to Tally.',
      placed: [],
      skipped: [gathering('Sunday School'), gathering('Nursery')],
    });

    expect(
      await screen.findByText(
        'Couldn’t add you to Sunday School and Nursery because the leader who invited you can no longer ' +
          'add people to them. Ask an admin or someone on them to add you.',
      ),
    ).toBeInTheDocument();
  });

  it('says nothing about gatherings on a sign-in that redeemed nothing', async () => {
    renderPending({ status: 'granted', role: 'counselor', message: 'Welcome to Tally.' });

    await screen.findByRole('heading', { name: 'You’re on the team' });
    expect(screen.queryByText(/been added to/)).not.toBeInTheDocument();
    expect(screen.queryByText(/Couldn’t add you to/)).not.toBeInTheDocument();
  });

  it('asks for the profile the grant has just written', async () => {
    renderPending({ status: 'granted', role: null, message: 'Welcome to Tally.' });

    expect(await screen.findByText('Your access is set up.')).toBeInTheDocument();
    // The listener usually notices the write on its own; this screen asks
    // anyway, because one stalled stream must not strand somebody under
    // "Opening Tally…" with a queue at the door.
    await waitFor(() => expect(refreshProfile).toHaveBeenCalled());
  });
});

describe('AuthGate — let in before the answer arrives', () => {
  /*
   * `provisionAccess` writes the profile and only then answers, so the live
   * listener usually flips the status to `ready` first. The answer is the only
   * time anybody is told their invitation left a gathering out.
   */
  const gate = () => (
    <MemoryRouter>
      <AuthGate>
        <p>the app</p>
      </AuthGate>
    </MemoryRouter>
  );
  function admit() {
    useAuth.mockReturnValue({
      status: 'ready',
      stage: null,
      user: { uid: 'uid-jo', email: 'jo.smith@gmail.com' },
      signOut,
      refreshProfile,
      can: () => true,
    });
  }

  it('still says which gathering was skipped, and opens on a press', async () => {
    let answer: (value: unknown) => void = () => {};
    provisionAccess.mockReturnValue(new Promise((resolve) => (answer = resolve)));
    const view = render(gate());

    admit();
    view.rerender(gate());
    answer({
      data: { status: 'granted', role: 'counselor', message: '', skipped: [gathering('Friday Night')] },
    });

    expect(await screen.findByText(/Couldn’t add you to Friday Night/)).toBeInTheDocument();
    expect(screen.queryByText('the app')).not.toBeInTheDocument();

    await userEvent.click(screen.getByRole('button', { name: 'Open Tally' }));
    expect(screen.getByText('the app')).toBeInTheDocument();
  });

  it('goes straight in when nothing was skipped', async () => {
    let answer: (value: unknown) => void = () => {};
    provisionAccess.mockReturnValue(new Promise((resolve) => (answer = resolve)));
    const view = render(gate());

    admit();
    view.rerender(gate());
    answer({ data: { status: 'granted', role: 'counselor', message: '' } });

    expect(await screen.findByText('the app')).toBeInTheDocument();
  });
});

describe('a screen that stops being yours while you are on it', () => {
  /*
   * The profile is a live subscription, so an admin changing somebody's role on
   * a Tuesday replaces whatever they were looking at with this refusal,
   * mid-edit. "Leaders only" is true and is the wrong sentence there: it
   * reads as though they had wandered somewhere they never belonged, when what
   * happened is that their access changed under them a second ago.
   */
  function allow(allowed: boolean) {
    useAuth.mockReturnValue({ can: () => allowed });
  }

  it('says "leaders only" to somebody who was never let in', () => {
    allow(false);
    render(
      <MemoryRouter>
        <RequireRole role="core">
          <p>The settings</p>
        </RequireRole>
      </MemoryRouter>,
    );

    expect(screen.getByText('Leaders only')).toBeInTheDocument();
  });

  it('opens a reading screen to a viewer, and keeps every other one shut', () => {
    useAuth.mockReturnValue({
      can: (required: string) => required === 'viewer',
      profile: { role: 'viewer', active: true },
    });
    render(
      <MemoryRouter>
        <RequireRole role="core" viewers>
          <p>The register</p>
        </RequireRole>
        <RequireRole role="core">
          <p>The settings</p>
        </RequireRole>
      </MemoryRouter>,
    );

    expect(screen.getByText('The register')).toBeInTheDocument();
    expect(screen.queryByText('The settings')).not.toBeInTheDocument();
    // Refused without promising the one thing a viewer cannot do.
    expect(screen.getByText('This part of Tally is for leaders.')).toBeInTheDocument();
    expect(screen.queryByText(/You can still check students in/)).not.toBeInTheDocument();
  });

  it('does not promise check-in to somebody just made a viewer', () => {
    const tree = () => (
      <MemoryRouter>
        <RequireRole role="core">
          <p>The settings</p>
        </RequireRole>
      </MemoryRouter>
    );
    allow(true);
    const view = render(tree());

    useAuth.mockReturnValue({ can: () => false, profile: { role: 'viewer', active: true } });
    view.rerender(tree());

    expect(screen.getByText('You no longer have access to this page')).toBeInTheDocument();
    expect(screen.queryByText(/You can still check students in/)).not.toBeInTheDocument();
  });

  it('tells a viewer a counselor screen is closed because they only read', () => {
    useAuth.mockReturnValue({
      can: (required: string) => required === 'viewer',
      profile: { role: 'viewer', active: true },
    });
    render(
      <MemoryRouter>
        <RequireRole role="counselor">
          <p>The pairing form</p>
        </RequireRole>
      </MemoryRouter>,
    );

    expect(screen.queryByText('The pairing form')).not.toBeInTheDocument();
    expect(
      screen.getByText('This account is view-only.'),
    ).toBeInTheDocument();
    // Not true of this screen: every counselor may open it.
    expect(screen.queryByText(/leaders/i)).not.toBeInTheDocument();
  });

  it('says the role changed to somebody who had the screen open', () => {
    allow(true);
    const view = render(
      <MemoryRouter>
        <RequireRole role="core">
          <p>The settings</p>
        </RequireRole>
      </MemoryRouter>,
    );
    expect(screen.getByText('The settings')).toBeInTheDocument();

    allow(false);
    view.rerender(
      <MemoryRouter>
        <RequireRole role="core">
          <p>The settings</p>
        </RequireRole>
      </MemoryRouter>,
    );

    expect(screen.getByText('You no longer have access to this page')).toBeInTheDocument();
    expect(screen.getByText(/Your role changed\./)).toBeInTheDocument();
    expect(screen.queryByText('Leaders only')).not.toBeInTheDocument();
  });

  const settings = () => (
    <MemoryRouter>
      <RequireRole role="core">
        <p>The settings</p>
      </RequireRole>
    </MemoryRouter>
  );

  it('keeps saying so when the profile is delivered again', () => {
    allow(true);
    const view = render(settings());
    allow(false);
    view.rerender(settings());
    view.rerender(settings());

    expect(screen.getByText('You no longer have access to this page')).toBeInTheDocument();
    expect(screen.queryByText('Leaders only')).not.toBeInTheDocument();
  });

  it('does not claim a change when they walk on to a screen they never had', async () => {
    // One guard is reused from route to route: somebody goes from a screen they
    // may open to one they may not, and nothing about their role has moved.
    useAuth.mockReturnValue({ can: (role: string) => role === 'viewer' });
    render(
      <MemoryRouter initialEntries={['/events']}>
        <Routes>
          <Route
            path="/events"
            element={
              <RequireRole role="viewer">
                <Link to="/review">Review</Link>
              </RequireRole>
            }
          />
          <Route
            path="/review"
            element={
              <RequireRole role="core">
                <p>The families</p>
              </RequireRole>
            }
          />
        </Routes>
      </MemoryRouter>,
    );

    await userEvent.click(screen.getByRole('link', { name: 'Review' }));

    expect(screen.getByText('Leaders only')).toBeInTheDocument();
    expect(screen.queryByText('You no longer have access to this page')).not.toBeInTheDocument();
  });
});

