/**
 * What this screen is allowed to claim, and what it makes you do before it
 * deletes something.
 *
 * Three things, all wrong by omission rather than by decision:
 *
 * 1. A failed read is not an empty collection. The invitations subscription
 *    answered its error callback with `[]`, so a dropped connection produced a
 *    count badge reading `0` and an empty state asserting that everybody
 *    invited had already signed in — about access to a roster of minors.
 * 2. Withdrawing is a hard delete and wore the quietest variant in the system,
 *    and fired on one tap. It now costs a confirming tap and the toast that
 *    follows offers the way back.
 * 3. The loading skeletons are hidden from assistive tech, so without a
 *    sentence beside them a slow read and an empty list sound identical.
 * 4. "Addresses that may sign in but have not yet" listed the ones who had.
 *    Nothing consumes an invitation, so anybody who ever signed in stayed in
 *    both columns of this screen at once — and the invited row's controls, on
 *    the card about people who are not here, governed nobody.
 *
 * The read-only screen — a core member checking who is on the team — is
 * asserted on directly: every fix above adds something to the admin's view and
 * none of them may leak into theirs.
 *
 * Two later additions, both about where the truth lives. A row the deployment
 * pins as admin loses its role select and its toggle, because a change made
 * here would revert at their next sign-in — and that fact is *read* from the
 * server when the screen draws, never remembered on a profile, so the failure
 * to read it has to be drawn as a failure. And "already on the team" is asked
 * on the canonical address: an invitation typed `josmith@gmail.com` is the
 * profile that signed in as `jo.smith@gmail.com`.
 *
 * Then the screen learned to answer for people rather than only about them, and
 * four more things became assertable:
 *
 * 5. The leavers fold. A suspended profile is not deleted — deleting one
 *    orphans the attribution on every register that person took — so it moves
 *    under a collapsed heading at the foot, which opens itself when there is
 *    nothing above it.
 * 6. The find field searches that fold too, and opens it on a match, because
 *    the name a director most often types is the leaver's.
 * 7. Ending access is armed and says what it costs, computed from the
 *    gatherings somebody is on; un-suspending is armed for the mirror reason.
 *    A role change is neither, and both carry Undo.
 * 8. A row opens into the person rather than navigating to them.
 */
import { act, fireEvent, render, screen, waitFor, within } from '@/test/rtl';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ToastProvider } from '@/context/ToastProvider';
import { TeamPage } from '@/features/team/TeamPage';
import { eventPlace } from '@/lib/eventAccess';
import { renameGroup } from '@/services/groups';
import { holding, makeUser, onlyOn } from '../../../tests/factories';

import type { AccessRequest, Invitation, Role, UserProfile, KioskDevice} from '@/types';

const useAuth = vi.hoisted(() => vi.fn());
const subscribeUsers = vi.hoisted(() => vi.fn());
const setAccessActive = vi.hoisted(() => vi.fn());
const subscribeInvitations = vi.hoisted(() => vi.fn());
const inviteToTally = vi.hoisted(() => vi.fn());
const withdrawInvitation = vi.hoisted(() => vi.fn());
const listPinnedAdmins = vi.hoisted(() => vi.fn());
const setRoleIn = vi.hoisted(() => vi.fn());
const setAdmin = vi.hoisted(() => vi.fn());
const subscribeKioskDevices = vi.hoisted(() => vi.fn());
const retireKioskDevice = vi.hoisted(() => vi.fn());
const subscribeChainRequests = vi.hoisted(() => vi.fn());
const createInvitationLink = vi.hoisted(() => vi.fn());

vi.mock('@/context/authContext', () => ({
  useAuth,
  useCanSee: () => {
    const auth = useAuth() as { can?: (r: string) => boolean; profile?: { role?: string } | null };
    return (required: 'viewer' | 'counselor' | 'core' | 'admin') =>
      auth.can?.(required) === true || (auth.profile?.role === 'viewer' && required !== 'admin');
  },
  useChurchLeader: () => {
    const auth = useAuth() as { can?: (r: string) => boolean; profile?: UserProfile | null };
    return (
      auth.can?.('admin') === true || auth.profile?.memberOf?.core.includes('church-wide') === true
    );
  },
  useReadOnly: () =>
    (useAuth() as { profile?: { role?: string; active?: boolean } | null }).profile?.role === 'viewer',
}));
/*
 * Two writes, in two services. Suspension leaves the stamps a safeguarding
 * question is asked of, and a role change leaves none — so the tests below
 * assert which call was made as much as that one was.
 */
vi.mock('@/services/users', () => ({ subscribeUsers, setAccessActive }));
vi.mock('@/services/groups', () => ({
  setRoleIn,
  setAdmin,
  createGroup: vi.fn(),
  renameGroup: vi.fn(),
  deleteGroup: vi.fn(),
  GROUP_NAME_MAX: 60,
}));
vi.mock('@/services/access', () => ({
  subscribeInvitations,
  inviteToTally,
  withdrawInvitation,
}));
/*
 * The invite card is its own component now, and it reaches further than this
 * screen does: a link is minted through a callable and a skipped placement is
 * repaired through the access service. Mocked rather than exercised here —
 * `InviteCard` has its own tests — but they have to be mocked at all, because
 * an unmocked `@/services/functions` loads Firebase and throws on the config.
 */
vi.mock('@/services/functions', () => ({
  listPinnedAdmins,
  createInvitationLink,
  refreshInvitationLink: vi.fn(),
}));
/*
 * Firebase is never initialised in this suite, and the two modules below are
 * imported for real — for their pure predicates — which means the bootstrap
 * they pull in at module load has to answer with something. `db` is never
 * touched: every call that would reach it is mocked.
 */
vi.mock('@/lib/firebase', () => ({ db: {} }));
/*
 * The person page reaches two collections this screen never used to touch: the
 * device rows behind "kiosks they paired", and the week's unanswered asks on
 * the gatherings somebody is on. Both are live subscriptions, so both are
 * mocked as ones that deliver nothing unless a test hands them something.
 */
vi.mock('@/services/kioskDevices', async () => {
  // `isKioskLive` is the real predicate: whether Retire arms is the behaviour
  // under test, and a stub of it would be the test asserting its own answer.
  const real = (await vi.importActual('@/services/kioskDevices')) as Record<string, unknown>;
  return { ...real, subscribeKioskDevices, retireKioskDevice };
});
vi.mock('@/services/accessRequests', async () => {
  const real = (await vi.importActual('@/services/accessRequests')) as Record<string, unknown>;
  return { ...real, subscribeChainRequests };
});
/*
 * The calendar the app already holds, which the groups card, the invite card and
 * the person panel all name places out of. Most of this file's tests are about
 * the roster and get an empty one; the ones about places call `church()`.
 */
const calendar = vi.hoisted(
  () => ({ events: [], series: [], access: new Map(), groups: new Map() }) as {
    events: unknown[];
    series: { id: string; title: string }[];
    access: Map<string, { id: string; groups: string[] }>;
    groups: Map<string, { id: string; name: string }>;
    streamErrors?: Record<string, string>;
  },
);
vi.mock('@/context/dataContext', () => ({
  useData: () => calendar,
}));

type UsersListener = (users: UserProfile[]) => void;
type InvitationsListener = (invitations: Invitation[]) => void;
type Fail = (cause: Error) => void;

let usersListener: UsersListener = () => {};
let usersFailed: Fail = () => {};
let invitationsListener: InvitationsListener = () => {};
let invitationsFailed: Fail = () => {};

const ADMIN = makeUser({
  id: 'admin-1',
  email: 'ada@example.org',
  displayName: 'Ada Admin',
  role: 'admin',
});

const MATE = makeUser({
  id: 'user-2',
  email: 'sam@example.org',
  displayName: 'Sam Counselor',
});

function makeInvitation(overrides: Partial<Invitation> = {}): Invitation {
  return {
    id: 'volunteer,example,org',
    email: 'volunteer@example.org',
    role: 'counselor',
    invitedAt: new Date('2026-08-01T12:00:00'),
    invitedBy: ADMIN.id,
    // The link half of the shape, empty on an address invitation nobody has
    // redeemed — the state every row starts in.
    tokenExpiresAt: null,
    resolvedAt: null,
    gatherings: [],
    placed: [],
    skipped: [],
    ...overrides,
  };
}

/** A laptop, or with `false` a phone. */
function useViewport(wide: boolean) {
  Object.defineProperty(window, 'matchMedia', {
    writable: true,
    value: (query: string) => ({
      matches: wide && query.includes('min-width'),
      media: query,
      onchange: null,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      addListener: vi.fn(),
      removeListener: vi.fn(),
      dispatchEvent: vi.fn(),
    }),
  });
}

beforeEach(() => {
  useViewport(true);

  subscribeUsers.mockImplementation((next: UsersListener, onError: Fail) => {
    usersListener = next;
    usersFailed = onError;
    return () => {};
  });
  subscribeInvitations.mockImplementation((next: InvitationsListener, onError: Fail) => {
    invitationsListener = next;
    invitationsFailed = onError;
    return () => {};
  });

  setAccessActive.mockResolvedValue(undefined);
  setRoleIn.mockReset().mockResolvedValue(undefined);
  setAdmin.mockReset().mockResolvedValue(undefined);
  retireKioskDevice.mockResolvedValue(undefined);
  inviteToTally.mockResolvedValue(undefined);
  withdrawInvitation.mockResolvedValue(undefined);
  listPinnedAdmins.mockResolvedValue({ data: { emails: [] } });
  createInvitationLink.mockResolvedValue({
    data: { id: 'link_abc', token: 'tok_abcdefghijklmnop', expiresAt: Date.now() + 86_400_000 },
  });

  subscribeKioskDevices.mockImplementation((next: (devices: KioskDevice[]) => void) => {
    next([]);
    return () => {};
  });
  subscribeChainRequests.mockImplementation(
    (_chain: string, next: (requests: AccessRequest[]) => void) => {
      next([]);
      return () => {};
    },
  );

  calendar.events = [];
  calendar.series = [];
  calendar.access = new Map();
  calendar.groups = new Map();
  calendar.streamErrors = undefined;

  useAuth.mockReturnValue({ profile: ADMIN, can: () => true });
});

/** The screen, on the tab a test is about. Most of them are about the list of everybody. */
function renderTeam(tab: 'Groups' | 'Everyone' | 'Invited' = 'Everyone') {
  render(
    <ToastProvider>
      <TeamPage />
    </ToastProvider>,
  );
  if (tab !== 'Groups') goTo(tab);
}

const tabButton = (name: string) =>
  within(screen.getByRole('group', { name: 'Show' })).getByRole('button', {
    name: new RegExp(`^${name}`),
  });

function goTo(tab: 'Groups' | 'Everyone' | 'Invited') {
  // A press, and not only its click: a window closed by the test before this one
  // is still waiting to swallow a click that no press began.
  fireEvent.pointerDown(tabButton(tab));
  fireEvent.click(tabButton(tab));
}

const openInvite = () => fireEvent.click(screen.getByRole('button', { name: 'Invite someone' }));

/** The team list, delivered, so what follows is about invitations. */
function settleUsers(others: UserProfile[] = []) {
  act(() => usersListener([ADMIN, MATE, ...others]));
}

function deliverInvitations(invitations: Invitation[]) {
  act(() => invitationsListener(invitations));
}

function failInvitations(message = 'Missing or insufficient permissions.') {
  act(() => invitationsFailed(new Error(message)));
}

describe('TeamPage — "Show their row" has a row to go to', () => {
  it('gives each person the anchor the invite form links to', () => {
    renderTeam();
    settleUsers();

    // The link was there and went nowhere: no row had ever carried the id.
    expect(document.getElementById(`member-${MATE.id}`)).toHaveTextContent(MATE.email);
  });
});

describe('TeamPage — a failed read is not an empty list', () => {
  it('shows the failure rather than "No pending invitations."', () => {
    renderTeam('Invited');
    settleUsers();
    failInvitations();

    expect(screen.getByText('Missing or insufficient permissions.')).toBeInTheDocument();
    expect(screen.queryByText('No pending invitations.')).not.toBeInTheDocument();
    expect(
      screen.queryByText('Everybody who has been invited has signed in.'),
    ).not.toBeInTheDocument();
  });

  it('draws no count from a read that failed', () => {
    renderTeam('Invited');
    settleUsers();
    failInvitations();

    // The bug rendered `0` here — a number an admin reads as "none outstanding".
    expect(screen.queryByText('0')).not.toBeInTheDocument();
  });

  it('still trusts a snapshot that genuinely arrived empty', () => {
    renderTeam('Invited');
    settleUsers();
    deliverInvitations([]);

    expect(screen.getByText('No pending invitations')).toBeInTheDocument();
    expect(screen.getByText('0')).toBeInTheDocument();
  });
});

describe('TeamPage — invited means invited, not arrived', () => {
  /*
   * The invitation is not consumed when somebody uses it: `provisionAccess`
   * reads the document, writes the profile, and leaves the invitation where it
   * was. So the address stayed under "Addresses that may sign in but have not
   * yet" for as long as the deployment lived, counted in the badge, wearing the
   * role it was invited with rather than the one the profile beside it now
   * holds.
   */
  const arrived = makeInvitation({ id: 'sam,example,org', email: MATE.email, role: 'core' });

  it('leaves out an address that already has a profile', () => {
    renderTeam('Invited');
    settleUsers();
    deliverInvitations([arrived, makeInvitation()]);

    expect(screen.getByText('volunteer@example.org')).toBeInTheDocument();
    // Under Everyone, where their access is decided, and not here as well.
    expect(screen.queryByText(MATE.email)).not.toBeInTheDocument();
  });

  it('matches however the address was typed into the invite box', () => {
    renderTeam('Invited');
    settleUsers();
    deliverInvitations([makeInvitation({ id: 'sam,example,org', email: 'Sam@Example.org' })]);

    expect(screen.getByText('No pending invitations')).toBeInTheDocument();
  });

  it('counts what it lists', () => {
    renderTeam('Invited');
    settleUsers();
    deliverInvitations([arrived, makeInvitation()]);

    // The badge read `2` beside a list of one.
    expect(tabButton('Invited')).toHaveTextContent('Invited1');
  });

  it('says nobody is waiting when everybody invited has arrived', () => {
    renderTeam('Invited');
    settleUsers();
    deliverInvitations([arrived]);

    expect(screen.getByText('Everyone who was invited has signed in.')).toBeInTheDocument();
  });

  it('waits for the roster before claiming anything is outstanding', () => {
    // Invitations first, roster still in flight: until it lands the screen does
    // not know which of these are pending, and a count is a claim.
    renderTeam('Invited');
    deliverInvitations([arrived]);

    expect(screen.getByText('Loading invitations')).toBeInTheDocument();
    expect(screen.queryByText('No pending invitations')).not.toBeInTheDocument();
  });

  it('lists them unfiltered rather than emptied when the roster read fails', () => {
    // The card beside this one is already carrying that error. A stale row here
    // is a better answer than a card that has gone silent about who may arrive.
    renderTeam('Invited');
    act(() => usersFailed(new Error('Missing or insufficient permissions.')));
    deliverInvitations([arrived]);

    expect(screen.getByText(MATE.email)).toBeInTheDocument();
  });

  it('matches a Gmail invitation to the mailbox however Google spelled it', () => {
    // Gmail ignores dots and `+tags`; Google's token carries the address the
    // account registered. Typed without dots on Tuesday, signed in with them
    // on Sunday — one mailbox, and it has arrived.
    const jo = makeUser({ id: 'user-3', email: 'jo.smith@gmail.com', displayName: 'Jo Smith' });
    renderTeam('Invited');
    act(() => usersListener([ADMIN, MATE, jo]));
    deliverInvitations([
      makeInvitation({ id: 'josmith@gmail,com', email: 'josmith+tally@googlemail.com' }),
    ]);

    expect(screen.getByText('No pending invitations')).toBeInTheDocument();
  });

  it('does not merge two Workspace addresses that differ by a dot', () => {
    // Everywhere but consumer Gmail the dot is significant; a filter that
    // dropped it would hide a real outstanding invitation behind a colleague.
    renderTeam('Invited');
    settleUsers();
    deliverInvitations([makeInvitation({ id: 'sa,m@example,org', email: 'sa.m@example.org' })]);

    expect(screen.getByText('sa.m@example.org')).toBeInTheDocument();
  });
});

describe('TeamPage — the rows the deployment pins', () => {
  const JO = makeUser({
    id: 'user-3',
    email: 'jo.smith@gmail.com',
    displayName: 'Jo Smith',
    role: 'admin',
  });

  function row(name: string) {
    const item = screen.getByText(name).closest('li');
    if (!item) throw new Error(`no row for ${name}`);
    return within(item);
  }

  it('takes the toggle off a pinned row, and says why', async () => {
    listPinnedAdmins.mockResolvedValue({ data: { emails: ['jo.smith@gmail.com'] } });
    renderTeam();
    act(() => usersListener([ADMIN, MATE, JO]));

    expect(await screen.findByText('Set during installation')).toBeInTheDocument();
    expect(screen.getByText('Managed by whoever hosts Tally, not here.')).toBeInTheDocument();
    expect(
      screen.queryByRole('checkbox', { name: 'Jo Smith can sign in' }),
    ).not.toBeInTheDocument();
    // The role still reads: between a deploy and the next sign-in it can be
    // something other than admin, and the row says what it is.
    expect(row('Jo Smith').getByText('Admin')).toBeInTheDocument();

    await userEvent.setup().click(screen.getByRole('button', { name: /Jo Smith/ }));
    expect(screen.queryByRole('button', { name: 'Stop being admin' })).not.toBeInTheDocument();
  });

  it('leaves every other row editable', async () => {
    listPinnedAdmins.mockResolvedValue({ data: { emails: ['jo.smith@gmail.com'] } });
    renderTeam();
    act(() => usersListener([ADMIN, MATE, JO]));
    await screen.findByText('Set during installation');

    expect(screen.getByRole('checkbox', { name: 'Sam Counselor can sign in' })).toBeInTheDocument();
  });

  it('matches a pinned Gmail address however the variable spelled it', async () => {
    listPinnedAdmins.mockResolvedValue({ data: { emails: ['JoSmith+admin@googlemail.com'] } });
    renderTeam();
    act(() => usersListener([ADMIN, JO]));

    expect(await screen.findByText('Set during installation')).toBeInTheDocument();
  });

  it('does not merge a Workspace address that differs by a dot', async () => {
    listPinnedAdmins.mockResolvedValue({ data: { emails: ['s.am@example.org'] } });
    renderTeam();
    settleUsers();
    await waitFor(() => expect(listPinnedAdmins).toHaveBeenCalled());

    expect(screen.queryByText('Set during installation')).not.toBeInTheDocument();
  });

  it('draws the controls while the answer is still in flight', () => {
    // A slow callable must not withhold the team.
    listPinnedAdmins.mockReturnValue(new Promise(() => {}));
    renderTeam();
    act(() => usersListener([ADMIN, JO]));

    expect(screen.getByRole('checkbox', { name: 'Jo Smith can sign in' })).toBeInTheDocument();
    expect(screen.queryByText('Set during installation')).not.toBeInTheDocument();
  });

  it('says what it could not check, keeps the controls, and offers Retry', async () => {
    listPinnedAdmins.mockRejectedValue(new Error('unavailable'));
    const user = userEvent.setup();
    renderTeam();
    act(() => usersListener([ADMIN, JO]));

    expect(
      await screen.findByText(
        'Couldn’t check which admins are fixed in setup. Changes to those admins revert the next time they sign in.',
      ),
    ).toBeInTheDocument();
    // The failure is the line, not a missing row or a missing control.
    expect(screen.getByRole('checkbox', { name: 'Jo Smith can sign in' })).toBeInTheDocument();
    expect(screen.getByRole('checkbox', { name: 'Jo Smith can sign in' })).toBeInTheDocument();

    listPinnedAdmins.mockResolvedValue({ data: { emails: ['jo.smith@gmail.com'] } });
    await user.click(screen.getByRole('button', { name: 'Retry' }));

    expect(await screen.findByText('Set during installation')).toBeInTheDocument();
    expect(screen.queryByText(/Couldn’t check which admins are fixed in setup/)).not.toBeInTheDocument();
    expect(listPinnedAdmins).toHaveBeenCalledTimes(2);
  });

  it('asks once when the screen draws', async () => {
    renderTeam();
    settleUsers();
    await waitFor(() => expect(listPinnedAdmins).toHaveBeenCalled());

    deliverInvitations([makeInvitation()]);

    expect(listPinnedAdmins).toHaveBeenCalledTimes(1);
  });
});

describe('TeamPage — the skeletons say something', () => {
  it.each([
    ['Groups', 'Loading the team'],
    ['Everyone', 'Loading the team'],
    ['Invited', 'Loading invitations'],
  ] as const)('says %s is loading, and says it once', (tab, sentence) => {
    renderTeam(tab);

    // The skeleton component announces for itself at every other call site, so a
    // second "Loading" here would be this screen talking over it — filtered by
    // text rather than counted outright, since the always-mounted toast stack is
    // a `status` with nothing in it.
    const announcements = screen
      .getAllByRole('status')
      .filter((node) => /Loading/.test(node.textContent ?? ''));
    expect(announcements.map((node) => node.textContent)).toEqual([sentence]);
  });

  it('stops announcing once the rows arrive', () => {
    renderTeam();
    settleUsers();
    deliverInvitations([makeInvitation()]);

    for (const tab of ['Groups', 'Everyone', 'Invited'] as const) {
      goTo(tab);
      expect(screen.queryByText(/^Loading/)).not.toBeInTheDocument();
    }
  });
});

describe('TeamPage — withdrawing an invitation', () => {
  function arrive(invitation = makeInvitation()) {
    const user = userEvent.setup();
    renderTeam('Invited');
    settleUsers();
    deliverInvitations([invitation]);
    return { user, invitation };
  }

  it('does not delete on the first press', async () => {
    const { user } = arrive();

    await user.click(screen.getByRole('button', { name: 'Withdraw' }));

    expect(withdrawInvitation).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'Yes, withdraw' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Keep it' })).toBeInTheDocument();
  });

  it('names the link it is about to withdraw', async () => {
    // The warning takes the link's label; without it the sentence rendered
    // as its own key path in development and as "for undefined" in the build.
    const { user } = arrive(
      makeInvitation({
        id: 'link_abc',
        kind: 'link',
        label: 'Wednesday night volunteer',
        email: undefined,
      }),
    );

    await user.click(screen.getByRole('button', { name: 'Withdraw' }));

    expect(screen.getByRole('alert')).toHaveTextContent(
      'Withdraws the link for Wednesday night volunteer.',
    );
  });

  it('lets the second press be "Keep it"', async () => {
    const { user } = arrive();

    await user.click(screen.getByRole('button', { name: 'Withdraw' }));
    await user.click(screen.getByRole('button', { name: 'Keep it' }));

    expect(withdrawInvitation).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'Withdraw' })).toBeInTheDocument();
  });

  it('deletes only on the confirming press', async () => {
    const { user, invitation } = arrive();

    await user.click(screen.getByRole('button', { name: 'Withdraw' }));
    await user.click(screen.getByRole('button', { name: 'Yes, withdraw' }));

    await waitFor(() => expect(withdrawInvitation).toHaveBeenCalledWith(invitation.id));
  });

  it('is not the quietest control in the row', async () => {
    const { user } = arrive();

    // It used to be `ghost`, softer than the reversible toggle beside it.
    const resting = screen.getByRole('button', { name: 'Withdraw' });
    expect(resting.className).not.toMatch(/bg-transparent/);

    await user.click(resting);
    expect(screen.getByRole('button', { name: 'Yes, withdraw' }).className).toMatch(/danger/);
  });

  it('offers no other control on the row', () => {
    // The access checkbox that used to sit beside this one is gone: it wrote a
    // flag that could only refuse a first sign-in, so on the rows this card
    // used to carry — everybody who had already arrived — it was a switch over
    // access to a roster of minors that did nothing.
    const { invitation } = arrive();

    expect(
      screen.queryByRole('checkbox', { name: `${invitation.email} can sign in` }),
    ).not.toBeInTheDocument();
  });
});

describe('TeamPage — the way back from a delete', () => {
  async function withdraw(invitation: Invitation) {
    const user = userEvent.setup();
    renderTeam('Invited');
    settleUsers();
    deliverInvitations([invitation]);

    await user.click(screen.getByRole('button', { name: 'Withdraw' }));
    await user.click(screen.getByRole('button', { name: 'Yes, withdraw' }));
    await screen.findByText(`${invitation.email} withdrawn`);
    return user;
  }

  it('offers Undo, and re-issues the same address and role', async () => {
    const invitation = makeInvitation({ role: 'core' });
    const user = await withdraw(invitation);

    await user.click(screen.getByRole('button', { name: 'Undo' }));

    await waitFor(() =>
      expect(inviteToTally).toHaveBeenCalledWith(invitation.email, 'core', ADMIN.id, undefined, [], [], ADMIN.id),
    );
    expect(await screen.findByText(`${invitation.email} invited again`)).toBeInTheDocument();
  });

  it('offers no Undo on one that had stopped, which putting back would start again', async () => {
    const gone = makeUser({ id: 'gone-1', email: 'gone@example.org', active: false });
    const user = userEvent.setup();
    renderTeam('Invited');
    settleUsers([gone]);
    const invitation = makeInvitation({ invitedBy: gone.id });
    deliverInvitations([invitation]);
    await user.click(screen.getByRole('button', { name: 'Withdraw' }));
    await user.click(screen.getByRole('button', { name: 'Yes, withdraw' }));

    expect(await screen.findByText(`${invitation.email} withdrawn`)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Undo' })).not.toBeInTheDocument();
  });

  it('says so when the restore fails, rather than nothing', async () => {
    inviteToTally.mockRejectedValue(new Error('offline'));
    const user = await withdraw(makeInvitation());

    await user.click(screen.getByRole('button', { name: 'Undo' }));

    expect(await screen.findByText('Couldn’t restore that invitation. Try again.')).toBeInTheDocument();
  });
});

/*
 * A leader's screen. Ending somebody's access is still an admin's, and roles are
 * changed in the groups or under a name — but the invite card is *theirs*, because a children's
 * director recruiting her own nursery team used to need an admin over
 * everyone's access to a roster of minors to add one nineteen-year-old.
 */
describe('TeamPage — what a leader may do', () => {
  beforeEach(() => {
    const core = makeUser({
      id: 'core-1',
      email: 'cal@example.org',
      displayName: 'Cal Core',
      role: 'core',
    });
    useAuth.mockReturnValue({ profile: core, can: (required: Role) => required !== 'admin' });
  });

  it('leaves the roster read-only, and never asks the admin-only question', () => {
    renderTeam();
    settleUsers();

    expect(screen.getByText('Sam Counselor')).toBeInTheDocument();
    // A list of the people who control access to a roster of minors, and a
    // question the server would refuse: this view never asks it.
    expect(listPinnedAdmins).not.toHaveBeenCalled();
    expect(screen.queryByText('Set during installation')).not.toBeInTheDocument();
    // The roster's own control: an Active toggle per row.
    expect(screen.queryByRole('checkbox', { name: /can sign in/ })).not.toBeInTheDocument();
  });

  it('lets them invite', async () => {
    renderTeam();
    settleUsers();

    // The link door — the default — is the one a core member reaches for: they
    // know the person, not the account.
    expect(subscribeInvitations).toHaveBeenCalled();
    openInvite();
    expect(screen.getByRole('button', { name: 'Create link' })).toBeInTheDocument();
  });

  it('lets them invite as anything but an admin', async () => {
    renderTeam();
    settleUsers();

    openInvite();
    const create = await screen.findByRole('button', { name: 'Create link' });
    const role = within(create.closest('form')!).getByLabelText('Role');
    expect(role).toHaveValue('counselor');
    // The server would refuse it, and a control that produces a permission
    // error is worse than no control.
    expect(within(role).getAllByRole('option').map((option) => option.textContent)).toEqual([
      'Viewer',
      'Counselor',
      'Leader',
    ]);
  });

  it('still announces the roster\u2019s own loading region', () => {
    renderTeam();

    expect(screen.getByText('Loading the team')).toBeInTheDocument();
  });
});

/*
 * The leavers, folded.
 *
 * A ministry's roster accumulates the people who left, and they used to be
 * scattered through it in alphabetical order wearing a red badge — so the list
 * every core member reads was a memorial as much as a working team. They move
 * to a collapsed section at the foot, in the "Not yours" idiom the chooser
 * already uses, and nothing is ever deleted: a deleted profile orphans the
 * attribution on every register that person took, and the next sign-in would
 * re-provision them from an invitation nothing consumes.
 */
/*
 * An admin chooses what an invitation grants, by either door. Counselor is the
 * default on both: anything above it is a choice made on purpose.
 */
describe('TeamPage — an admin picks the role an invitation grants', () => {
  it('mints a link for the role chosen', async () => {
    const user = userEvent.setup();
    renderTeam();
    settleUsers();

    openInvite();
    const create = await screen.findByRole('button', { name: 'Create link' });
    const form = within(create.closest('form')!);
    expect(form.getByLabelText('Role')).toHaveValue('counselor');

    await user.type(form.getByLabelText(/Who is this for/), 'Jo, new coordinator');
    await user.selectOptions(form.getByLabelText('Role'), 'core');
    await user.click(create);

    await waitFor(() =>
      expect(createInvitationLink).toHaveBeenCalledWith(
        expect.objectContaining({ label: 'Jo, new coordinator', role: 'core' }),
      ),
    );
  });

  it('invites an address at the role chosen', async () => {
    const user = userEvent.setup();
    renderTeam();
    settleUsers();

    openInvite();
    await user.click(await screen.findByRole('button', { name: 'By email address' }));
    const submit = screen.getByRole('button', { name: 'Invite' });
    const form = within(submit.closest('form')!);
    await user.type(form.getByLabelText(/Google address/), 'viv@example.org');
    await user.selectOptions(form.getByLabelText('Role'), 'viewer');
    await user.click(submit);

    await waitFor(() =>
      expect(inviteToTally).toHaveBeenCalledWith(
        'viv@example.org',
        'viewer',
        ADMIN.id,
        undefined,
        [],
        [],
      ),
    );
  });
});

describe('TeamPage — the list folds its leavers', () => {
  const GONE = makeUser({
    id: 'user-9',
    email: 'marcus@example.org',
    displayName: 'Marcus Webb',
    active: false,
  });

  function arrive(members: UserProfile[] = [ADMIN, MATE, GONE]) {
    const user = userEvent.setup();
    renderTeam();
    act(() => usersListener(members));
    deliverInvitations([]);
    return user;
  }

  it('takes a suspended row out of the working list and folds it', () => {
    arrive();

    const fold = screen.getByText('No longer on the team · 1');
    expect(fold).toBeInTheDocument();
    // Still on the screen, and still under the reader's own control — folded is
    // not hidden. `details` keeps its contents in the DOM either way, so what
    // the assertion is about is which list holds the row.
    const section = fold.closest('details');
    expect(within(section as HTMLElement).getByText('Marcus Webb')).toBeInTheDocument();
    expect(within(section as HTMLElement).queryByText('Sam Counselor')).not.toBeInTheDocument();
  });

  it('stays shut while there is a working team above it', () => {
    arrive();

    expect(screen.getByText('No longer on the team · 1').closest('details')).not.toHaveAttribute(
      'open',
    );
  });

  it('opens itself when there is nothing above it', () => {
    // The moment somebody needs to understand what they are looking at: a card
    // that drew a heading and no rows would read as a roster that failed.
    arrive([GONE]);

    expect(screen.getByText('No longer on the team · 1').closest('details')).toHaveAttribute(
      'open',
    );
    // And nothing above it claiming nobody matched: no search is running, so
    // there is no query for a sentence to quote back.
    expect(screen.queryByText(/Nobody on the team matches/)).not.toBeInTheDocument();
  });

  it('offers no way to delete anybody, and says why on the screen', async () => {
    const user = arrive();

    expect(screen.queryByRole('button', { name: /delete/i })).not.toBeInTheDocument();

    await user.click(screen.getByText('How it works'));
    expect(screen.getByText(/without losing past attendance/)).toBeInTheDocument();
  });
});

/*
 * Nobody may change their own role, so the only way out of being the last
 * admin is somebody else's row — and the person it matters to is the one told.
 */
describe('TeamPage — the only admin', () => {
  const LINE =
    'You’re the only admin who can manage the team. Make someone else an admin before stepping back.';
  const KIM = makeUser({
    id: 'user-4',
    email: 'kim@example.org',
    displayName: 'Kim Park',
    role: 'admin',
  });

  it('tells the only admin, and not before the list has arrived', () => {
    renderTeam();
    expect(screen.queryByText(LINE)).not.toBeInTheDocument();
    settleUsers();
    expect(screen.getByText(LINE)).toBeInTheDocument();
  });

  it('does not count an admin whose access has ended', () => {
    renderTeam();
    act(() => usersListener([ADMIN, MATE, { ...KIM, active: false }]));
    expect(screen.getByText(LINE)).toBeInTheDocument();
    act(() => usersListener([ADMIN, MATE, KIM]));
    expect(screen.queryByText(LINE)).not.toBeInTheDocument();
  });

  it('says nothing about it to a core reader', () => {
    useAuth.mockReturnValue({
      profile: { ...MATE, role: 'core' },
      can: (role: Role) => role !== 'admin',
    });
    renderTeam();
    settleUsers();
    expect(screen.queryByText(LINE)).not.toBeInTheDocument();
  });
});

/*
 * Find by name — and the fold is part of what it searches, because the person a
 * director most often looks for by name is the one who left in June.
 */
describe('TeamPage — finding somebody', () => {
  const GONE = makeUser({
    id: 'user-9',
    email: 'marcus@example.org',
    displayName: 'Marcus Webb',
    active: false,
  });

  /** Nine profiles: enough that the screen offers to search them. */
  function crowd(): UserProfile[] {
    const filler = Array.from({ length: 6 }, (_, index) =>
      makeUser({
        id: `filler-${index}`,
        email: `volunteer${index}@example.org`,
        displayName: `Volunteer ${index}`,
      }),
    );
    return [ADMIN, MATE, GONE, ...filler];
  }

  function arrive(members = crowd()) {
    const user = userEvent.setup();
    renderTeam();
    act(() => usersListener(members));
    deliverInvitations([]);
    return user;
  }

  it('is not offered to a ministry small enough to read', () => {
    arrive([ADMIN, MATE]);

    expect(screen.queryByPlaceholderText('Find by name')).not.toBeInTheDocument();
  });

  it('narrows the list to the name typed', async () => {
    const user = arrive();

    await user.type(screen.getByPlaceholderText('Find by name'), 'Sam');

    expect(screen.getByText('Sam Counselor')).toBeInTheDocument();
    expect(screen.queryByText('Volunteer 1')).not.toBeInTheDocument();
  });

  it('searches the fold and opens it on a match', async () => {
    const user = arrive();

    await user.type(screen.getByPlaceholderText('Find by name'), 'Marcus');

    const fold = screen.getByText('No longer on the team · 1').closest('details');
    expect(fold).toHaveAttribute('open');
    expect(within(fold as HTMLElement).getByText('Marcus Webb')).toBeInTheDocument();
    // Nobody active matches, so the working list says so rather than going
    // silent above an answer sitting folded underneath.
    expect(screen.getByText('Nobody on the team matches “Marcus”.')).toBeInTheDocument();
  });

  it('folds the leavers away again when the search is cleared', async () => {
    const user = arrive();
    const field = screen.getByPlaceholderText('Find by name');
    const fold = () => screen.getByText('No longer on the team · 1').closest('details');

    await user.type(field, 'Marcus');
    expect(fold()).toHaveAttribute('open');
    // The browser reports the opening a task later, as it would a press.
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 20));
    });

    await user.clear(field);
    expect(fold()).not.toHaveAttribute('open');

    // A press is still a choice, and survives a search.
    await user.click(screen.getByText('No longer on the team · 1'));
    await waitFor(() => expect(fold()).toHaveAttribute('open'));
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    await user.type(field, 'Marcus');
    await user.clear(field);
    expect(fold()).toHaveAttribute('open');
  });

  it('does not find everybody because the church is in their address', async () => {
    const at = (id: string, email: string, displayName: string) =>
      makeUser({ id, email, displayName });
    const user = arrive([
      ...crowd(),
      at('g-1', 'gwong@gracechurch.org', 'Grace Wong'),
      at('g-2', 'ben@gracechurch.org', 'Ben Ortiz'),
      at('g-3', 'gail.price@example.org', 'Gail Price'),
      at('g-4', 'tomas@gmail.com', 'Tomas Reyes'),
    ]);
    const field = screen.getByPlaceholderText('Find by name');

    await user.type(field, 'Grace');
    expect(screen.getByText('Grace Wong')).toBeInTheDocument();
    expect(screen.queryByText('Ben Ortiz')).not.toBeInTheDocument();

    // One slip from "gmail", which is not a reason to list everybody on it.
    await user.clear(field);
    await user.type(field, 'Gail');
    expect(screen.getByText('Gail Price')).toBeInTheDocument();
    expect(screen.queryByText('Tomas Reyes')).not.toBeInTheDocument();
  });

  it('still finds somebody by their mailbox, or by the whole address', async () => {
    const user = arrive([
      ...crowd(),
      makeUser({ id: 'g-5', email: 'jo.smith@gmail.com', displayName: 'Joanna S' }),
    ]);
    const field = screen.getByPlaceholderText('Find by name');

    for (const typed of ['jo.smith', 'smith@gmail', 'josmith@googlemail.com']) {
      await user.clear(field);
      await user.type(field, typed);
      expect(screen.getByText('Joanna S')).toBeInTheDocument();
      expect(screen.queryByText('Sam Counselor')).not.toBeInTheDocument();
    }
  });

  it('says so when the name is on neither list', async () => {
    const user = arrive();

    await user.type(screen.getByPlaceholderText('Find by name'), 'Quentin');

    expect(screen.getByText('Nobody on the team matches “Quentin”.')).toBeInTheDocument();
    expect(screen.queryByText('No longer on the team · 1')).not.toBeInTheDocument();
  });
});

/*
 * Ending access is the one act on this screen that takes something away from
 * somebody who may be standing at a door, so it is armed: a press, a sentence
 * computed from what the app knows, a second press. Un-suspending is armed for
 * the mirror reason — membership survives suspension by design, so one tap on a
 * folded row would otherwise return a former leader to Nursery in silence.
 */
describe('TeamPage — ending and restoring access', () => {
  const MARCUS = makeUser({
    id: 'user-9',
    email: 'marcus@example.org',
    displayName: 'Marcus Webb',
    memberOf: {
      ...holding('core', eventPlace('sunday-school'), eventPlace('nursery')),
      counselor: ['youth'],
    },
    role: 'core',
  });

  function church() {
    calendar.series = [
      { id: 'sunday-school', title: 'Sunday School' },
      { id: 'nursery', title: 'Nursery' },
    ];
    calendar.groups = new Map([['youth', { id: 'youth', name: 'Youth team' }]]);
  }

  function arrive(member: UserProfile = MARCUS) {
    const user = userEvent.setup();
    renderTeam();
    act(() => usersListener([ADMIN, MATE, member]));
    deliverInvitations([]);
    return user;
  }

  it('writes nothing on the first press, and says what the second would do', async () => {
    church();
    const user = arrive();

    await user.click(screen.getByRole('checkbox', { name: 'Marcus Webb can sign in' }));

    expect(setAccessActive).not.toHaveBeenCalled();
    // "On every phone they have signed in on", not "on every device": a kiosk
    // holds its own identity, and the wider claim told an admin they had just
    // stopped a tablet that goes on recording.
    expect(
      screen.getByText(/Ends Marcus Webb’s access now, on every phone they have signed in on\./),
    ).toBeInTheDocument();
    expect(screen.getByText(/They have a role in Youth team, Nursery, and Sunday School\./)).toBeInTheDocument();
  });

  it('names the invitation links that stop with them, and only those that still open', async () => {
    const user = arrive();
    const made = (id: string, overrides: Partial<Invitation> = {}) =>
      makeInvitation({
        id,
        kind: 'link',
        email: undefined,
        label: id,
        invitedBy: MARCUS.id,
        tokenExpiresAt: new Date(Date.now() + 86_400_000),
        ...overrides,
      });
    deliverInvitations([
      made('one'),
      made('two', { invitedBy: ADMIN.id, mintedBy: MARCUS.id }),
      made('taken-over', { mintedBy: ADMIN.id }),
      made('expired', { tokenExpiresAt: new Date(Date.now() - 86_400_000) }),
      made('used', { resolvedAt: new Date() }),
      makeInvitation({ email: 'second@example.org', invitedBy: MARCUS.id }),
    ]);

    await user.click(screen.getByRole('checkbox', { name: 'Marcus Webb can sign in' }));

    // Named, because the next thing to do is send those people another.
    expect(
      screen.getByText(/Their invitation links for “one” and “two” will stop working\./),
    ).toBeInTheDocument();
    // Named as well: it may be this person's own second address.
    expect(
      screen.getByText(/Their email invitation to second@example\.org will stop working\./),
    ).toBeInTheDocument();
  });

  it('names the kiosks that stay connected, and how to disconnect one', async () => {
    const device = (id: string, overrides: Partial<KioskDevice> = {}) =>
      ({ id, name: null, approvedBy: MARCUS.id, retiredAt: null, ...overrides }) as KioskDevice;
    subscribeKioskDevices.mockImplementation((next: (devices: KioskDevice[]) => void) => {
      next([
        device('kiosk-1', { name: 'Marcus’s iPad' }),
        device('kiosk-2', { name: 'Lobby' }),
        device('kiosk-3', { name: 'Old', retiredAt: new Date() }),
        device('kiosk-4', { name: 'Hall', approvedBy: ADMIN.id }),
      ]);
      return () => {};
    });
    const user = arrive();
    await user.click(screen.getByRole('checkbox', { name: 'Marcus Webb can sign in' }));

    expect(
      screen.getByText(/The kiosks they paired \(Lobby and Marcus’s iPad\) will stay connected/),
    ).toBeInTheDocument();
  });

  it('says so when the kiosks could not be read, rather than nothing', async () => {
    subscribeKioskDevices.mockImplementation((_next: unknown, onError: () => void) => {
      onError();
      return () => {};
    });
    const user = arrive();
    await user.click(screen.getByRole('checkbox', { name: 'Marcus Webb can sign in' }));

    expect(screen.getByText(/The kiosks they paired could not be checked\./)).toBeInTheDocument();
  });

  it('says a restored person’s link opens again', async () => {
    const user = arrive({ ...MARCUS, active: false });
    deliverInvitations([
      makeInvitation({
        id: 'link_one',
        kind: 'link',
        label: 'Jo',
        invitedBy: MARCUS.id,
        tokenExpiresAt: new Date(Date.now() + 86_400_000),
      }),
      makeInvitation({ email: 'ben@example.org', invitedBy: ADMIN.id, sentBy: MARCUS.id }),
    ]);
    await user.click(screen.getByRole('checkbox', { name: 'Marcus Webb can sign in' }));

    expect(screen.getByText(/Their invitation link for “Jo” will work again\./)).toBeInTheDocument();
    expect(
      screen.getByText(/Their email invitation to ben@example\.org will work again\./),
    ).toBeInTheDocument();
  });

  it('never reads out a document id for events that have left the calendar', async () => {
    church();
    const user = arrive({
      ...MARCUS,
      memberOf: holding('core', ...['nursery', '8f2c1ade', '03bb77e1'].map(eventPlace)),
    });

    await user.click(screen.getByRole('checkbox', { name: 'Marcus Webb can sign in' }));

    // Two of them, said once.
    expect(screen.getByText(/They have a role in a gathering and Nursery\./)).toBeInTheDocument();
    expect(screen.queryByText(/8f2c1ade|03bb77e1/)).not.toBeInTheDocument();
  });

  it('says nothing about kiosks, because suspending stops none of them', async () => {
    church();
    const user = arrive();

    await user.click(screen.getByRole('checkbox', { name: 'Marcus Webb can sign in' }));

    // A kiosk holds its own identity; the clause that used to be here was
    // frightening admins out of a correct act.
    expect(screen.queryByText(/kiosk/i)).not.toBeInTheDocument();
  });

  it('leaves the row alone on "Leave it"', async () => {
    const user = arrive();

    await user.click(screen.getByRole('checkbox', { name: 'Marcus Webb can sign in' }));
    await user.click(screen.getByRole('button', { name: 'Leave it' }));

    expect(setAccessActive).not.toHaveBeenCalled();
    expect(screen.getByRole('checkbox', { name: 'Marcus Webb can sign in' })).toBeChecked();
    // The button that was focused has gone; the reader keeps their place.
    expect(screen.getByRole('checkbox', { name: 'Marcus Webb can sign in' })).toHaveFocus();
  });

  it('ends access on the confirming press, and stamps who did it', async () => {
    const user = arrive();

    await user.click(screen.getByRole('checkbox', { name: 'Marcus Webb can sign in' }));
    await user.click(screen.getByRole('button', { name: 'Yes, end access' }));

    await waitFor(() =>
      expect(setAccessActive).toHaveBeenCalledWith(MARCUS.id, false, ADMIN.id),
    );
  });

  it('offers Undo on the toast, which puts the access back', async () => {
    const user = arrive();

    await user.click(screen.getByRole('checkbox', { name: 'Marcus Webb can sign in' }));
    await user.click(screen.getByRole('button', { name: 'Yes, end access' }));
    await screen.findByText('Marcus Webb’s access has ended');

    await user.click(screen.getByRole('button', { name: 'Undo' }));

    await waitFor(() => expect(setAccessActive).toHaveBeenLastCalledWith(MARCUS.id, true, ADMIN.id));
  });

  it('arms the way back too, with the mirror sentence', async () => {
    // Roles survive suspension, so one tap on a folded row would return a
    // former leader to Nursery with nothing on screen saying so.
    church();
    const user = arrive({ ...MARCUS, active: false });

    await user.click(screen.getByRole('checkbox', { name: 'Marcus Webb can sign in' }));

    expect(setAccessActive).not.toHaveBeenCalled();
    expect(
      screen.getByText(
        'Restores Marcus Webb’s access, with the roles they had in Youth team, Nursery, and Sunday School.',
      ),
    ).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Yes, restore' }));
    await waitFor(() => expect(setAccessActive).toHaveBeenCalledWith(MARCUS.id, true, ADMIN.id));
  });

  it('takes the question back when the row turns out to be pinned', async () => {
    // The lookup is a callable and can be slower than a thumb.
    let answer: (response: unknown) => void = () => {};
    listPinnedAdmins.mockReturnValue(new Promise((resolve) => (answer = resolve)));
    const user = arrive();
    await user.click(screen.getByRole('checkbox', { name: 'Marcus Webb can sign in' }));
    expect(screen.getByRole('button', { name: 'Yes, end access' })).toBeInTheDocument();

    await act(async () => answer({ data: { emails: [MARCUS.email] } }));

    expect(screen.getByText('Set during installation')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Yes, end access' })).not.toBeInTheDocument();
  });

  it('takes the question back when another admin has already answered it', async () => {
    const user = arrive();
    const toggle = () => screen.getByRole('checkbox', { name: 'Marcus Webb can sign in' });
    await user.click(toggle());

    act(() => usersListener([ADMIN, MATE, { ...MARCUS, active: false }]));
    expect(screen.queryByRole('button', { name: 'Yes, end access' })).not.toBeInTheDocument();

    // And the next press asks the question that now makes sense.
    await user.click(toggle());
    expect(screen.getByRole('button', { name: 'Yes, restore' })).toBeInTheDocument();
  });

  it('says so when the write fails, rather than nothing', async () => {
    setAccessActive.mockRejectedValue(new Error('offline'));
    const user = arrive();

    await user.click(screen.getByRole('checkbox', { name: 'Marcus Webb can sign in' }));
    await user.click(screen.getByRole('button', { name: 'Yes, end access' }));

    expect(await screen.findByText('Couldn’t save that change. Try again.')).toBeInTheDocument();
  });
});

/*
 * A role is changed under the name, or in the group, and not on the row: the row
 * says the most they are anywhere, and there is no one place to change that.
 */
describe('TeamPage — the role a row says', () => {
  const tagOf = (name: string) =>
    within(screen.getByRole('button', { name: new RegExp(name) }).closest('li')!);

  it('is the highest they hold anywhere', () => {
    renderTeam();
    act(() =>
      usersListener([
        ADMIN,
        { ...MATE, role: 'core', memberOf: { ...holding('core', 'youth'), viewer: ['church-wide'] } },
      ]),
    );

    expect(tagOf('Sam Counselor').getByText('Leader')).toBeInTheDocument();
    expect(tagOf('Sam Counselor').queryByRole('combobox')).not.toBeInTheDocument();
  });

  it('is said to be missing for somebody in nothing, who can see no event', () => {
    renderTeam();
    act(() => usersListener([ADMIN, { ...MATE, memberOf: holding('counselor') }]));

    expect(tagOf('Sam Counselor').getByText('No role yet')).toBeInTheDocument();
  });

  it('keeps one Undo per person and place, for the change just made', async () => {
    calendar.groups = new Map([['youth', { id: 'youth', name: 'Youth team' }]]);
    const user = userEvent.setup();
    const sam = (role: 'counselor' | 'viewer') => ({ ...MATE, role, memberOf: holding(role, 'youth') });
    renderTeam();
    act(() => usersListener([ADMIN, sam('counselor')]));
    await user.click(screen.getByRole('button', { name: /Sam Counselor/ }));
    const select = () => screen.getByLabelText('What Sam Counselor is in Youth team');

    await user.selectOptions(select(), 'viewer');
    await screen.findByText('Sam Counselor is now Viewer in Youth team');
    act(() => usersListener([ADMIN, sam('viewer')]));
    await user.selectOptions(select(), 'core');
    await screen.findByText('Sam Counselor is now Leader in Youth team');

    expect(screen.queryByText('Sam Counselor is now Viewer in Youth team')).not.toBeInTheDocument();
    expect(screen.getAllByRole('button', { name: 'Undo' })).toHaveLength(1);
  });
});

/*
 * The row opens rather than navigating. What is inside it is `PersonPanel`'s
 * own business and has its own tests; what matters here is that the name is the
 * door, that one row opens at a time, and that the list is still under it.
 */
describe('TeamPage — a row opens into the person', () => {
  it('opens on the name and closes on the same press', async () => {
    const user = userEvent.setup();
    renderTeam();
    settleUsers();

    const name = screen.getByRole('button', { name: /^▸?\s*Sam Counselor/ });
    expect(name).toHaveAttribute('aria-expanded', 'false');

    await user.click(name);
    expect(screen.getByRole('button', { name: /^▸?\s*Sam Counselor/ })).toHaveAttribute(
      'aria-expanded',
      'true',
    );
    expect(screen.getByText('Invited by')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: /^▸?\s*Sam Counselor/ }));
    expect(screen.queryByText('Invited by')).not.toBeInTheDocument();
  });

  it('keeps one open at a time', async () => {
    const user = userEvent.setup();
    renderTeam();
    settleUsers();

    await user.click(screen.getByRole('button', { name: /^▸?\s*Sam Counselor/ }));
    await user.click(screen.getByRole('button', { name: /^▸?\s*Ada Admin/ }));

    expect(screen.getByRole('button', { name: /^▸?\s*Sam Counselor/ })).toHaveAttribute(
      'aria-expanded',
      'false',
    );
    expect(screen.getAllByText('Invited by')).toHaveLength(1);
  });
});

/*
 * The first tab: every group with everybody in it, and beside them whoever is
 * waiting on somebody.
 */
describe('TeamPage — the groups', () => {
  const SAM = makeUser({
    id: 'sam',
    email: 'sam.ok@example.org',
    displayName: 'Sam Okafor',
    memberOf: holding('counselor', 'youth', 'nursery'),
  });
  const LOOSE = (id: string, overrides: Partial<UserProfile> = {}) =>
    makeUser({ id, displayName: `Loose ${id}`, memberOf: holding('counselor'), ...overrides });

  beforeEach(() => {
    calendar.series = [{ id: 'friday', title: 'Friday Fellowship' }];
    calendar.groups = new Map([
      ['youth', { id: 'youth', name: 'Youth team' }],
      ['nursery', { id: 'nursery', name: 'Nursery team' }],
    ]);
    calendar.access = new Map([['friday', { id: 'friday', groups: ['youth'] }]]);
  });

  function arrive(others: UserProfile[] = [SAM], invitations: Invitation[] = []) {
    const user = userEvent.setup();
    renderTeam('Groups');
    act(() => usersListener([ADMIN, ...others]));
    deliverInvitations(invitations);
    return user;
  }
  const card = () => screen.queryByRole('dialog');
  const names = (label: RegExp) => screen.getAllByRole('button', { name: label });

  it('is the tab the screen opens on', () => {
    arrive();

    expect(tabButton('Groups')).toHaveAttribute('aria-pressed', 'true');
    expect(tabButton('Groups')).toHaveTextContent('Groups3');
    expect(tabButton('Everyone')).toHaveTextContent('Everyone2');
  });

  it('waits for the invitations before drawing any of it, so that nothing is moved by them', () => {
    renderTeam('Groups');
    act(() => usersListener([ADMIN, SAM]));
    expect(screen.queryByRole('heading', { name: /^Youth team/ })).not.toBeInTheDocument();

    deliverInvitations([]);
    expect(screen.getByRole('heading', { name: /^Youth team/ })).toBeInTheDocument();
  });

  it('says the groups could not be read, rather than that nobody is in one', () => {
    calendar.streamErrors = { groups: 'Could not load groups.' };
    arrive();

    expect(screen.getByText('Could not load groups.')).toBeInTheDocument();
    expect(screen.queryByText('In no group')).not.toBeInTheDocument();
  });

  it('opens one card on somebody, and lights them up everywhere they are', async () => {
    const user = arrive();
    const [nursery, youth] = names(/^Sam Okafor/);
    await user.click(nursery!);

    expect(card()).toHaveAccessibleName('Sam Okafor');
    for (const one of [nursery!, youth!]) expect(one.className).toMatch(/bg-brand-500/);

    // From the other box: still one card, opened from there now.
    await user.click(youth!);
    expect(screen.getAllByRole('dialog')).toHaveLength(1);
    expect(youth).toHaveAttribute('aria-expanded', 'true');
    expect(nursery).toHaveAttribute('aria-expanded', 'false');

    await user.click(youth!);
    expect(card()).not.toBeInTheDocument();
  });

  it('closes the card on Escape and gives the keyboard back to the name', async () => {
    const user = arrive();
    const [first] = names(/^Sam Okafor/);
    await user.click(first!);
    expect(card()).toHaveFocus();

    await user.keyboard('{Escape}');
    expect(card()).not.toBeInTheDocument();
    expect(first).toHaveFocus();
  });

  it('closes the card on a press outside it, but not on the Undo it led to', async () => {
    const user = arrive();
    await user.click(names(/^Sam Okafor/)[0]!);
    await user.selectOptions(screen.getByLabelText('What Sam Okafor is in Youth team'), 'core');

    await user.click(await screen.findByRole('button', { name: 'Undo' }));
    expect(setRoleIn).toHaveBeenLastCalledWith('sam', 'youth', 'counselor');
    expect(card()).toBeInTheDocument();

    await user.click(screen.getByRole('heading', { level: 1 }));
    expect(card()).not.toBeInTheDocument();
  });

  it('ends somebody’s access from their card, on the second press', async () => {
    const user = arrive();
    await user.click(names(/^Sam Okafor/)[0]!);
    await user.click(screen.getByRole('checkbox', { name: 'Sam Okafor can sign in' }));
    expect(setAccessActive).not.toHaveBeenCalled();
    expect(within(card()!).getByRole('alert')).toHaveTextContent(/Ends Sam Okafor’s access/);

    await user.click(screen.getByRole('button', { name: 'Yes, end access' }));
    expect(setAccessActive).toHaveBeenCalledWith('sam', false, ADMIN.id);
  });

  it('comes up over the page on a phone, and a press on the page puts it away', async () => {
    useViewport(false);
    const user = arrive();
    await user.click(names(/^Sam Okafor/)[0]!);
    expect(card()!.className).toMatch(/fixed/);

    await user.click(card()!.previousElementSibling!);
    expect(card()).not.toBeInTheDocument();
  });

  it('goes from the + on a group to an invitation for that group', async () => {
    const user = arrive();
    await user.click(screen.getByRole('button', { name: 'Add someone to Youth team' }));
    await user.click(screen.getByRole('button', { name: /Invite them to Youth team/ }));

    const form = within(screen.getByRole('dialog', { name: 'Invite someone' }));
    expect(form.getByRole('checkbox', { name: 'Youth team' })).toBeChecked();
    expect(form.getByRole('checkbox', { name: 'Nursery team' })).not.toBeChecked();
  });

  it('puts somebody in no group in one from beside the groups', async () => {
    const user = arrive([SAM, LOOSE('a'), LOOSE('b', { memberOf: onlyOn(SAM, 'friday').memberOf })]);
    const waiting = within(screen.getByRole('complementary'));
    expect(waiting.getByRole('heading', { name: /^In no group\s?2$/ })).toBeInTheDocument();
    expect(waiting.getByText('No role yet')).toBeInTheDocument();
    expect(waiting.getByText('Only on Friday Fellowship')).toBeInTheDocument();

    await user.selectOptions(waiting.getByLabelText('Choose a group for Loose a'), 'nursery');
    expect(setRoleIn).toHaveBeenCalledWith('a', 'nursery', 'counselor');
  });

  it('counts an admin as placed, and leaves out somebody whose access has ended', () => {
    arrive([SAM, LOOSE('gone', { active: false })]);

    expect(screen.queryByRole('complementary')).not.toBeInTheDocument();
  });

  it('keeps the column until the reader leaves, once it has been there', () => {
    arrive([SAM, LOOSE('a')]);
    act(() => usersListener([ADMIN, SAM, LOOSE('a', { memberOf: holding('counselor', 'youth') })]));

    expect(
      within(screen.getByRole('complementary')).getByText('Everyone is in a group.'),
    ).toBeInTheDocument();
  });

  it('shows four people in no group, and the rest when asked', async () => {
    const user = arrive(['a', 'b', 'c', 'd', 'e'].map((id) => LOOSE(id)));
    expect(screen.queryByText('Loose e')).not.toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Show all 5' }));
    expect(screen.getByText('Loose e')).toBeInTheDocument();
  });

  it('says who is on their way and where to, and goes to the tab that can do something', async () => {
    const user = arrive([SAM], [makeInvitation({ groups: ['youth'] })]);
    const waiting = within(screen.getByRole('complementary'));
    expect(waiting.getByText('volunteer@example.org').closest('li')).toHaveTextContent('Youth team');

    await user.click(waiting.getByRole('button', { name: 'Extend or withdraw' }));
    expect(tabButton('Invited')).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByRole('button', { name: 'Withdraw' })).toBeInTheDocument();
  });

  it('shows a leader without a say in a group who is in it, and offers nothing to do', () => {
    const reader = makeUser({ id: 'viv', displayName: 'Viv Tan', role: 'viewer', memberOf: holding('viewer', 'church-wide') });
    useAuth.mockReturnValue({ profile: reader, can: () => false });
    renderTeam('Groups');
    act(() => usersListener([ADMIN, SAM, reader, LOOSE('a')]));

    expect(names(/^Sam Okafor/)).toHaveLength(2);
    expect(screen.queryByRole('button', { name: /^Add someone|^Rename or delete|^New group|^Invite/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('combobox')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^Invited/ })).not.toBeInTheDocument();
  });

  it('leaves the next card open when a save made on the last one is done', async () => {
    let saved = () => {};
    vi.mocked(renameGroup).mockImplementationOnce(() => new Promise((done) => (saved = done)));
    const user = arrive();
    await user.click(screen.getByRole('button', { name: 'Rename or delete Youth team' }));
    await user.type(within(card()!).getByLabelText('Group name'), ' two');
    await user.click(within(card()!).getByRole('button', { name: 'Save' }));
    await user.click(names(/^Sam Okafor/)[0]!);
    expect(card()).toHaveAccessibleName('Sam Okafor');

    await act(async () => saved());
    expect(card()).toHaveAccessibleName('Sam Okafor');
  });

  it('closes the card a save was made on once it is done', async () => {
    const user = arrive();
    await user.click(screen.getByRole('button', { name: 'Rename or delete Youth team' }));
    await user.type(within(card()!).getByLabelText('Group name'), ' two');
    await user.click(within(card()!).getByRole('button', { name: 'Save' }));

    await waitFor(() => expect(card()).not.toBeInTheDocument());
  });

  it('looks for a name among everybody, and goes back to the groups when it is cleared', async () => {
    const user = arrive(Array.from({ length: 9 }, (_, at) => LOOSE(`${at}`)));
    const field = screen.getByPlaceholderText('Find by name');
    await user.type(field, 'Loose 3');
    expect(tabButton('Everyone')).toHaveAttribute('aria-pressed', 'true');

    await user.clear(field);
    expect(tabButton('Groups')).toHaveAttribute('aria-pressed', 'true');
  });

  it('goes to somebody’s row from the invitation they did not need', async () => {
    const user = arrive([SAM, LOOSE('gone', { email: 'gone@example.org', active: false })]);
    openInvite();
    await user.click(screen.getByRole('button', { name: 'By email address' }));
    await user.type(screen.getByLabelText(/Google address/), 'gone@example.org');
    await user.click(screen.getByRole('button', { name: 'Invite' }));
    await user.click(screen.getByRole('button', { name: 'Show their row' }));

    const row = screen.getByRole('button', { name: /^Loose gone/ });
    expect(row).toHaveFocus();
    expect(row.closest('details')).toHaveAttribute('open');
  });
});
