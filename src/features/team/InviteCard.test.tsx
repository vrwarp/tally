/**
 * The invite card, asked as each reader: which controls a row offers, what
 * pressing one does to the token on screen, and what it says when somebody
 * types an address that is already here or already invited.
 *
 * The withdrawal and the failed reads are asserted on in `TeamPage.test.tsx`,
 * which draws this card inside the screen it lives on.
 */
import { useState } from 'react';
import { act, render, screen, within } from '@/test/rtl';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ToastProvider } from '@/context/ToastProvider';
import { InviteCard } from '@/features/team/InviteCard';
import { makeUser } from '../../../tests/factories';
import type { Invitation, Role, UserProfile } from '@/types';

const useAuth = vi.hoisted(() => vi.fn());
const inviteToTally = vi.hoisted(() => vi.fn());
const withdrawInvitation = vi.hoisted(() => vi.fn());
const createInvitationLink = vi.hoisted(() => vi.fn());
const refreshInvitationLink = vi.hoisted(() => vi.fn());
const addChainMembers = vi.hoisted(() => vi.fn());
const data = vi.hoisted(
  () => ({ events: [], series: [], access: new Map() }) as {
    events: unknown[];
    series: { id: string; title: string }[];
    access: Map<string, { id: string; restricted: boolean; members: Set<string> }>;
  },
);

vi.mock('@/context/authContext', () => ({ useAuth }));
vi.mock('@/context/dataContext', () => ({ useData: () => data }));
vi.mock('@/services/access', () => ({ inviteToTally, withdrawInvitation }));
vi.mock('@/services/functions', () => ({ createInvitationLink, refreshInvitationLink }));
vi.mock('@/services/eventAccess', () => ({ addChainMembers }));
vi.mock('@/lib/firebase', () => ({ db: {} }));

const ADMIN = makeUser({ id: 'admin-1', email: 'ada@example.org', displayName: 'Ada', role: 'admin' });
const CORE = makeUser({ id: 'core-1', email: 'cal@example.org', displayName: 'Cal', role: 'core' });

let deliver: (invitations: Invitation[]) => void = () => {};

function signInAs(profile: UserProfile) {
  useAuth.mockReturnValue({
    profile,
    can: (required: Role) => profile.role === 'admin' || required !== 'admin',
  });
}

function link(overrides: Partial<Invitation> = {}): Invitation {
  return {
    id: 'link_jo',
    kind: 'link',
    label: 'Jo, nursery',
    role: 'counselor',
    invitedAt: new Date(),
    invitedBy: ADMIN.id,
    tokenExpiresAt: new Date(Date.now() + 86_400_000),
    resolvedAt: null,
    gatherings: [],
    placed: [],
    skipped: [],
    ...overrides,
  };
}

function address(overrides: Partial<Invitation> = {}): Invitation {
  const { kind: _kind, label: _label, ...rest } = link();
  return {
    ...rest,
    id: 'jo@example,org',
    email: 'jo@example.org',
    tokenExpiresAt: null,
    ...overrides,
  };
}

function draw(invitations: Invitation[], members: UserProfile[] = [ADMIN, CORE]) {
  function Screen() {
    const [held, setHeld] = useState(invitations);
    deliver = setHeld;
    return (
      <ToastProvider>
        <InviteCard
          members={members}
          membersError={null}
          invitations={held}
          invitationsError={null}
        />
      </ToastProvider>
    );
  }
  render(<Screen />);
}

const row = (text: string) => screen.getByText(text).closest('li')!;

beforeEach(() => {
  vi.clearAllMocks();
  // A laptop: the card is open without a press.
  Object.defineProperty(window, 'matchMedia', {
    writable: true,
    value: () => ({ matches: true, addEventListener: vi.fn(), removeEventListener: vi.fn() }),
  });
  window.localStorage.clear();
  data.events = [];
  data.series = [];
  data.access = new Map();
  signInAs(ADMIN);
  inviteToTally.mockResolvedValue(undefined);
  withdrawInvitation.mockResolvedValue(undefined);
  refreshInvitationLink.mockResolvedValue({
    data: { id: 'link_new', token: 'tok_abcdefghijklmnop', expiresAt: Date.now() + 86_400_000 },
  });
});

describe('a link whose maker is no longer on the team', () => {
  const GONE = makeUser({
    id: 'marcus',
    email: 'marcus@example.org',
    displayName: 'Marcus Webb',
    role: 'core',
    active: false,
  });

  it('says it stopped rather than when it expires, and that extending brings it back', () => {
    draw([link({ invitedBy: GONE.id })], [ADMIN, CORE, GONE]);

    const jo = within(row('Jo, nursery'));
    expect(
      jo.getByText(
        'Stopped working when Marcus Webb’s access ended. Extend it for a new link.',
      ),
    ).toBeInTheDocument();
    expect(jo.queryByText(/Not used yet/)).not.toBeInTheDocument();
    expect(jo.getByRole('button', { name: 'Extend' })).toBeInTheDocument();
  });

  it('counts as something to do, on a phone where the card is shut', () => {
    draw(
      [
        link({ invitedBy: GONE.id }),
        link({ id: 'link_old', invitedBy: GONE.id, tokenExpiresAt: new Date(0) }),
        link({ id: 'link_sam', label: 'Sam' }),
      ],
      [ADMIN, CORE, GONE],
    );

    expect(screen.getByText('1 to do')).toBeInTheDocument();
  });

  it('sends a core member to an admin for it', () => {
    signInAs(CORE);
    draw([link({ invitedBy: GONE.id })], [ADMIN, CORE, GONE]);

    expect(screen.getByText(/Create a new one above, or ask an admin to extend it/)).toBeInTheDocument();
  });

  it('stands on whoever extended it, and names them beside whoever invited', () => {
    draw([link({ invitedBy: GONE.id, mintedBy: CORE.id })], [ADMIN, CORE, GONE]);

    const jo = within(row('Jo, nursery'));
    expect(jo.getByText(/Not used yet/)).toBeInTheDocument();
    expect(jo.getByText('Invited by Marcus Webb')).toBeInTheDocument();
    expect(jo.getByText('· new link from Cal')).toBeInTheDocument();
  });

  it('goes on saying expired of one that had run out anyway', () => {
    draw(
      [link({ invitedBy: GONE.id, tokenExpiresAt: new Date(Date.now() - 86_400_000) })],
      [ADMIN, CORE, GONE],
    );

    expect(screen.getByText(/^Expired /)).toBeInTheDocument();
    expect(screen.queryByText(/Stopped working/)).not.toBeInTheDocument();
  });

  it('says it of an address too, which waits on nothing else', () => {
    draw([address({ invitedBy: GONE.id })], [ADMIN, CORE, GONE]);

    expect(
      screen.getByText(
        'Stopped working when Marcus Webb’s access ended. Invite them again above.',
      ),
    ).toBeInTheDocument();
    expect(screen.getByText('1 to do')).toBeInTheDocument();
  });

  it('sends a core member to an admin for an address invited above counselor', () => {
    signInAs(CORE);
    draw([address({ invitedBy: GONE.id, role: 'admin' })], [ADMIN, CORE, GONE]);

    expect(screen.getByText(/Ask an admin to invite them again/)).toBeInTheDocument();
  });

  it('lets an address stand on whoever invited it again', () => {
    draw([address({ invitedBy: GONE.id, sentBy: CORE.id })], [ADMIN, CORE, GONE]);

    expect(screen.queryByText(/Stopped working/)).not.toBeInTheDocument();
    expect(screen.getByText('· invited again by Cal')).toBeInTheDocument();
  });

  it('says nothing of an address whose writer it has no record of', () => {
    draw([address({ invitedBy: 'from-before' })], [ADMIN, CORE, GONE]);

    expect(screen.queryByText(/Stopped working/)).not.toBeInTheDocument();
  });
});

describe('who may extend a link', () => {
  it('is not offered on a link somebody else made, which the server would refuse', () => {
    signInAs(CORE);
    draw([link(), link({ id: 'link_sam', label: 'Sam', invitedBy: CORE.id })]);

    expect(within(row('Jo, nursery')).queryByRole('button')).not.toBeInTheDocument();
    expect(within(row('Sam')).getByRole('button', { name: 'Extend' })).toBeInTheDocument();
    expect(within(row('Sam')).getByRole('button', { name: 'QR' })).toBeInTheDocument();
  });

  it('does not tell them to extend an expired one they cannot', () => {
    signInAs(CORE);
    draw([link({ tokenExpiresAt: new Date(Date.now() - 86_400_000) })]);

    expect(screen.getByText(/Whoever created it, or an admin, can extend it/)).toBeInTheDocument();
  });

  it('is offered to an admin on anybody’s', () => {
    draw([link({ invitedBy: CORE.id })]);

    expect(within(row('Jo, nursery')).getByRole('button', { name: 'Extend' })).toBeInTheDocument();
  });
});

const typeAddress = async (value: string) => {
  const user = userEvent.setup();
  await user.click(screen.getByRole('button', { name: 'By email address' }));
  await user.type(screen.getByLabelText(/Google address/), value);
  await user.click(screen.getByRole('button', { name: 'Invite' }));
  return user;
};

describe('inviting an address that is already invited', () => {
  it('says what they were invited as before writing over it', async () => {
    data.series = [{ id: 'nursery', title: 'Nursery' }];
    draw([address({ role: 'core', gatherings: ['nursery'] })]);
    const user = await typeAddress('Jo@Example.org');

    expect(inviteToTally).not.toHaveBeenCalled();
    expect(
      screen.getByText(/already invited as Core team.*Puts them on Nursery/),
    ).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Replace the invitation' }));
    expect(inviteToTally).toHaveBeenCalledWith('Jo@Example.org', 'counselor', ADMIN.id, undefined, []);
  });

  it('sends a core member to an admin when it is above counselor', async () => {
    signInAs(CORE);
    draw([address({ role: 'core' })]);
    await typeAddress('jo@example.org');

    expect(inviteToTally).not.toHaveBeenCalled();
    expect(screen.getByText(/Only an admin can change/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Replace the invitation' })).not.toBeInTheDocument();
  });

  it('forgets the answer once the address is edited', async () => {
    draw([address()]);
    const user = await typeAddress('jo@example.org');
    expect(screen.getByText(/already invited as/)).toBeInTheDocument();

    await user.type(screen.getByLabelText(/Google address/), 'x');
    expect(screen.queryByText(/already invited as/)).not.toBeInTheDocument();
  });
});

describe('inviting an address that is already on the team', () => {
  it('does not claim somebody suspended has access', async () => {
    const gone = makeUser({ id: 'sam', email: 'sam@example.org', displayName: 'Sam', active: false });
    draw([], [ADMIN, gone]);
    await typeAddress('sam@example.org');

    expect(inviteToTally).not.toHaveBeenCalled();
    expect(screen.queryByText(/already has access/)).not.toBeInTheDocument();
    expect(screen.getByText(/Sam’s access has ended/)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Show their row' })).toBeInTheDocument();
  });
});

describe('a placement that was skipped', () => {
  const skipped = () =>
    link({
      resolvedAt: new Date(),
      redeemedBy: 'jo',
      redeemedName: 'Jo Smith',
      gatherings: ['nursery'],
      skipped: ['nursery'],
    });

  it('stops asking once the gathering is open to everybody', () => {
    data.series = [{ id: 'nursery', title: 'Nursery' }];
    data.access = new Map([
      ['nursery', { id: 'nursery', restricted: false, members: new Set<string>() }],
    ]);
    draw([skipped()]);

    expect(screen.queryByText('Still to do')).not.toBeInTheDocument();
  });

  it('names whoever the invitation had come to stand on, whose place it was to add them', () => {
    draw([{ ...skipped(), mintedBy: CORE.id }]);

    expect(screen.getByText(/Cal could no longer add people to it/)).toBeInTheDocument();
  });

  it('keeps asking while it is limited, and before the lists have arrived', () => {
    draw([skipped()]);

    expect(screen.getByText('Still to do')).toBeInTheDocument();
  });
});

describe('the token in hand', () => {
  it('is moved to when Extend is pressed on a row further down', async () => {
    const user = userEvent.setup();
    draw([link()]);
    await user.click(within(row('Jo, nursery')).getByRole('button', { name: 'Extend' }));

    expect(await screen.findByRole('heading', { name: /A link for Jo/ })).toHaveFocus();
  });

  it('is not replaced by another row while it is still on screen', async () => {
    const user = userEvent.setup();
    draw([link(), link({ id: 'link_sam', label: 'Sam' })]);
    await user.click(within(row('Jo, nursery')).getByRole('button', { name: 'Extend' }));
    await screen.findByRole('heading', { name: /A link for Jo/ });
    act(() => deliver([link({ id: 'link_new' }), link({ id: 'link_sam', label: 'Sam' })]));

    expect(within(row('Sam')).getByRole('button', { name: 'Extend' })).toBeDisabled();
    expect(within(row('Sam')).getByRole('button', { name: 'QR' })).toHaveAccessibleDescription(
      /Tap “Done” on the link above/,
    );
    // Its own row still may: that is the same person's link, asked for again.
    expect(within(row('Jo, nursery')).getByRole('button', { name: 'QR' })).toBeEnabled();

    await user.click(screen.getByRole('button', { name: 'Done' }));
    expect(within(row('Sam')).getByRole('button', { name: 'Extend' })).toBeEnabled();
  });

  it('goes away with the invitation when that is withdrawn', async () => {
    const user = userEvent.setup();
    draw([link()]);
    await user.click(within(row('Jo, nursery')).getByRole('button', { name: 'Extend' }));
    await screen.findByRole('heading', { name: /A link for Jo/ });
    act(() => deliver([link({ id: 'link_new' })]));

    await user.click(within(row('Jo, nursery')).getByRole('button', { name: 'Withdraw' }));
    await user.click(screen.getByRole('button', { name: 'Yes, withdraw' }));

    expect(await screen.findByRole('button', { name: 'Create link' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Copy' })).not.toBeInTheDocument();
  });

  it('says who joined with it, and stops offering it', async () => {
    const user = userEvent.setup();
    draw([link()]);
    await user.click(within(row('Jo, nursery')).getByRole('button', { name: 'QR' }));
    await screen.findByRole('heading', { name: /A link for Jo/ });
    act(() =>
      deliver([link({ id: 'link_new', resolvedAt: new Date(), redeemedName: 'Jo Smith' })]),
    );

    expect(screen.getByText(/Jo Smith joined with this link/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Copy' })).not.toBeInTheDocument();
  });

  it('says that the link sent earlier has stopped working', async () => {
    const user = userEvent.setup();
    draw([link()]);
    await user.click(within(row('Jo, nursery')).getByRole('button', { name: 'QR' }));

    expect(
      await screen.findByText(/Any link they were sent before has stopped working/),
    ).toBeInTheDocument();
  });

  it('never reads out a document id for a gathering the calendar has dropped', async () => {
    const user = userEvent.setup();
    draw([link({ gatherings: ['8f2c1ade'] })]);
    await user.click(within(row('Jo, nursery')).getByRole('button', { name: 'Extend' }));

    expect(await screen.findByText('Puts them on a gathering.')).toBeInTheDocument();
    expect(screen.queryByText(/8f2c1ade/)).not.toBeInTheDocument();
  });
});

describe('a gathering ticked and then lost', () => {
  it('is not sent once its box has gone, which the server would refuse', async () => {
    const user = userEvent.setup();
    signInAs(CORE);
    data.series = [{ id: 'nursery', title: 'Nursery' }];
    data.access = new Map([
      ['nursery', { id: 'nursery', restricted: true, members: new Set([CORE.id]) }],
    ]);
    createInvitationLink.mockResolvedValue({
      data: { id: 'link_new', token: 'tok_abcdefghijklmnop', expiresAt: Date.now() + 86_400_000 },
    });
    draw([]);
    await user.click(screen.getByRole('checkbox', { name: 'Nursery' }));

    data.access = new Map([
      ['nursery', { id: 'nursery', restricted: true, members: new Set(['somebody-else']) }],
    ]);
    act(() => deliver([]));
    await user.type(screen.getByLabelText(/Who is this for/), 'Jo');
    await user.click(screen.getByRole('button', { name: 'Create link' }));

    expect(createInvitationLink).toHaveBeenCalledWith({
      label: 'Jo',
      gatherings: [],
      life: 'link',
    });
    expect(await screen.findByText(/Doesn’t add them to any limited gatherings/)).toBeInTheDocument();
  });
});
