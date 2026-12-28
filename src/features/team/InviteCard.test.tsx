/**
 * The invite card, asked as each reader: which controls a row offers, what
 * pressing one does to the token on screen, and what it says when somebody
 * types an address that is already here or already invited.
 *
 * The withdrawal and the failed reads are asserted on in `TeamPage.test.tsx`,
 * which draws this card inside the screen it lives on.
 */
import { useState } from 'react';
import { act, render, screen, waitFor, within } from '@/test/rtl';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ToastProvider } from '@/context/ToastProvider';
import { InviteCard } from '@/features/team/InviteCard';
import { useInvitationLists } from '@/features/team/invitationLists';
import { eventPlace } from '@/lib/eventAccess';
import { holding, makeUser, onlyOn } from '../../../tests/factories';
import type { Invitation, Role, UserProfile } from '@/types';

const useAuth = vi.hoisted(() => vi.fn());
const inviteToTally = vi.hoisted(() => vi.fn());
const withdrawInvitation = vi.hoisted(() => vi.fn());
const createInvitationLink = vi.hoisted(() => vi.fn());
const refreshInvitationLink = vi.hoisted(() => vi.fn());
const setRoleIn = vi.hoisted(() => vi.fn());
const data = vi.hoisted(
  () => ({ events: [], series: [], access: new Map(), groups: new Map() }) as {
    events: unknown[];
    series: { id: string; title: string }[];
    access: Map<string, { id: string; groups: string[] }>;
    groups: Map<string, { id: string; name: string }>;
  },
);

vi.mock('@/context/authContext', () => ({ useAuth }));
vi.mock('@/context/dataContext', () => ({ useData: () => data }));
vi.mock('@/services/access', () => ({ inviteToTally, withdrawInvitation }));
vi.mock('@/services/functions', () => ({ createInvitationLink, refreshInvitationLink }));
vi.mock('@/services/groups', () => ({ setRoleIn }));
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

const onShowPerson = vi.fn();

/** The Invited tab, with the form open over it when a test is about the form. */
function draw(
  invitations: Invitation[],
  members: UserProfile[] = [ADMIN, CORE],
  inviting: readonly string[] | null = null,
) {
  function Card() {
    const [held, setHeld] = useState(invitations);
    const [form, setForm] = useState(inviting);
    const { lists, dismissSkip } = useInvitationLists(held, members, null);
    deliver = setHeld;
    return (
      <>
        <p data-testid="to-do">{lists?.toDo}</p>
        <button type="button" onClick={() => setForm([])}>
          Open the form
        </button>
        <InviteCard
          members={members}
          invitations={held}
          invitationsError={null}
          lists={lists}
          dismissSkip={dismissSkip}
          listed
          inviting={form}
          onInvitingDone={() => setForm(null)}
          onShowPerson={onShowPerson}
        />
      </>
    );
  }
  render(
    <ToastProvider>
      <Card />
    </ToastProvider>,
  );
}

const row = (text: string) => screen.getByText(text).closest('li')!;

beforeEach(() => {
  vi.clearAllMocks();
  window.localStorage.clear();
  data.events = [];
  data.series = [];
  data.access = new Map();
  data.groups = new Map([['youth', { id: 'youth', name: 'Youth team' }]]);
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

  it('counts as something to do, which the Groups tab says beside it', () => {
    draw(
      [
        link({ invitedBy: GONE.id }),
        link({ id: 'link_old', invitedBy: GONE.id, tokenExpiresAt: new Date(0) }),
        link({ id: 'link_sam', label: 'Sam' }),
      ],
      [ADMIN, CORE, GONE],
    );

    expect(screen.getByTestId('to-do')).toHaveTextContent('1');
  });

  it('sends a leader to an admin for it', () => {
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
    expect(screen.getByTestId('to-do')).toHaveTextContent('1');
  });

  it('sends a leader to an admin for an address invited as one', () => {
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
    draw([address({ role: 'core', gatherings: ['nursery'], groups: ['youth'] })], [ADMIN, CORE], []);
    const user = await typeAddress('Jo@Example.org');

    expect(inviteToTally).not.toHaveBeenCalled();
    expect(
      screen.getByText(/already invited as Leader.*Puts them on Youth team, Nursery/),
    ).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Replace the invitation' }));
    expect(inviteToTally).toHaveBeenCalledWith('Jo@Example.org', 'counselor', ADMIN.id, undefined, [], []);
  });

  it('sends a leader to an admin when it is for an admin', async () => {
    signInAs(CORE);
    draw([address({ role: 'admin' })], [ADMIN, CORE], []);
    await typeAddress('jo@example.org');

    expect(inviteToTally).not.toHaveBeenCalled();
    expect(screen.getByText(/Only an admin can change/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Replace the invitation' })).not.toBeInTheDocument();
  });

  it('forgets the answer once the address is edited', async () => {
    draw([address()], [ADMIN, CORE], []);
    const user = await typeAddress('jo@example.org');
    expect(screen.getByText(/already invited as/)).toBeInTheDocument();

    await user.type(screen.getByLabelText(/Google address/), 'x');
    expect(screen.queryByText(/already invited as/)).not.toBeInTheDocument();
  });
});

describe('inviting an address that is already on the team', () => {
  it('does not claim somebody suspended has access', async () => {
    const gone = makeUser({ id: 'sam', email: 'sam@example.org', displayName: 'Sam', active: false });
    draw([], [ADMIN, gone], []);
    await typeAddress('sam@example.org');

    expect(inviteToTally).not.toHaveBeenCalled();
    expect(screen.queryByText(/already has access/)).not.toBeInTheDocument();
    expect(screen.getByText(/Sam’s access has ended/)).toBeInTheDocument();
    await userEvent.setup().click(screen.getByRole('button', { name: 'Show their row' }));
    expect(onShowPerson).toHaveBeenCalledWith('sam');
  });
});

describe('a placement that was skipped', () => {
  const skipped = (overrides: Partial<Invitation> = {}) =>
    link({
      resolvedAt: new Date(),
      redeemedBy: 'jo',
      redeemedName: 'Jo Smith',
      gatherings: ['nursery'],
      skipped: ['nursery'],
      ...overrides,
    });
  const jo = (...places: string[]) =>
    makeUser({ id: 'jo', displayName: 'Jo Smith', memberOf: holding('counselor', ...places) });

  it('stops asking once somebody has put them there', () => {
    draw([skipped()], [ADMIN, CORE, jo(eventPlace('nursery'))]);

    expect(screen.queryByText('Still to do')).not.toBeInTheDocument();
  });

  it('names whoever the invitation had come to stand on, whose place it was to add them', () => {
    draw([skipped({ mintedBy: CORE.id })]);

    expect(screen.getByText(/Cal could no longer add people to it/)).toBeInTheDocument();
  });

  it('keeps asking while they are not on it', () => {
    draw([skipped()], [ADMIN, CORE, jo('youth')]);

    expect(screen.getByText('Still to do')).toBeInTheDocument();
  });

  it('puts them in the group as what they were invited to be', async () => {
    const user = userEvent.setup();
    setRoleIn.mockResolvedValue(undefined);
    draw(
      [skipped({ role: 'core', gatherings: [], skipped: [], groups: ['youth'], skippedGroups: ['youth'] })],
      [ADMIN, CORE, jo()],
    );

    await user.click(screen.getByRole('button', { name: /^Add/ }));

    expect(setRoleIn).toHaveBeenCalledWith('jo', 'youth', 'core');
    expect(await screen.findByText('Jo Smith added to Youth team')).toBeInTheDocument();
  });

  it('sends somebody who has no say there to somebody who has', () => {
    signInAs(makeUser({ id: 'core-1', role: 'core', memberOf: holding('core', 'toddlers') }));
    draw([skipped({ gatherings: [], skipped: [], groups: ['youth'], skippedGroups: ['youth'] })], [
      ADMIN,
      jo(),
    ]);

    expect(screen.queryByRole('button', { name: /^Add/ })).not.toBeInTheDocument();
    expect(screen.getByText('Ask someone on Youth team to add them.')).toBeInTheDocument();
  });
});

describe('what an invitation may be for', () => {
  const ticks = () => screen.getAllByRole('checkbox').map((box) => (box as HTMLInputElement).labels?.[0]?.textContent);

  it('sends the groups, and the one event, that were ticked', async () => {
    const user = userEvent.setup();
    data.series = [{ id: 'nursery', title: 'Nursery' }];
    createInvitationLink.mockResolvedValue({
      data: { id: 'link_new', token: 'tok_abcdefghijklmnop', expiresAt: Date.now() + 86_400_000 },
    });
    draw([], [ADMIN, CORE], []);

    await user.click(screen.getByRole('checkbox', { name: 'Youth team' }));
    await user.click(screen.getByText('Or just one event'));
    await user.click(screen.getByRole('checkbox', { name: 'Nursery' }));
    await user.type(screen.getByLabelText(/Who is this for/), 'Jo');
    await user.click(screen.getByRole('button', { name: 'Create link' }));

    expect(createInvitationLink).toHaveBeenCalledWith(
      expect.objectContaining({ role: 'counselor', groups: ['youth'], gatherings: ['nursery'] }),
    );
    expect(await screen.findByText('Puts them on Youth team and Nursery.')).toBeInTheDocument();
  });

  it('is only what the reader could make somebody by hand', async () => {
    const user = userEvent.setup();
    data.groups = new Map([
      ['toddlers', { id: 'toddlers', name: 'Toddlers team' }],
      ['youth', { id: 'youth', name: 'Youth team' }],
    ]);
    signInAs(
      makeUser({
        id: 'core-1',
        role: 'core',
        memberOf: { ...holding('core', 'toddlers'), counselor: ['youth'] },
      }),
    );
    draw([], [ADMIN, CORE], []);
    expect(ticks()).toEqual(['Toddlers team', 'Youth team']);

    // They help with the youth, and cannot make anybody a leader there.
    await user.selectOptions(screen.getByLabelText('Role'), 'core');
    expect(ticks()).toEqual(['Toddlers team']);
  });

  it('is nothing in particular for an admin, who is everywhere', async () => {
    const user = userEvent.setup();
    draw([], [ADMIN, CORE], []);
    await user.selectOptions(screen.getByLabelText('Role'), 'admin');

    expect(screen.queryByRole('checkbox')).not.toBeInTheDocument();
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

    await waitFor(() =>
      expect(screen.queryByRole('button', { name: 'Copy' })).not.toBeInTheDocument(),
    );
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

describe('a link made in the form', () => {
  const mint = async () => {
    const user = userEvent.setup();
    createInvitationLink.mockResolvedValue({
      data: { id: 'link_new', token: 'tok_abcdefghijklmnop', expiresAt: Date.now() + 86_400_000 },
    });
    draw([], [ADMIN, CORE], ['youth']);
    await user.type(screen.getByLabelText(/Who is this for/), 'Jo');
    await user.click(screen.getByRole('button', { name: 'Create link' }));
    await screen.findByRole('heading', { name: /A link for Jo/ });
    return user;
  };

  it('is for the group somebody was being added to, which starts out ticked', async () => {
    await mint();

    expect(createInvitationLink).toHaveBeenCalledWith(
      expect.objectContaining({ groups: ['youth'], gatherings: [] }),
    );
  });

  it('is kept when its window is closed, because it cannot be shown again', async () => {
    const user = await mint();
    await user.click(screen.getByRole('button', { name: 'Close' }));

    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(screen.getByLabelText('Invitation link')).toBeInTheDocument();

    // Nor is it lost to the next press of Invite someone.
    await user.click(screen.getByRole('button', { name: 'Open the form' }));
    expect(within(screen.getByRole('dialog')).getByLabelText('Invitation link')).toBeInTheDocument();
  });

  it('goes, and its window with it, on Done', async () => {
    const user = await mint();
    await user.click(screen.getByRole('button', { name: 'Done' }));

    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(screen.queryByLabelText('Invitation link')).not.toBeInTheDocument();
  });
});

describe('an event ticked and then lost', () => {
  it('is not sent once its box has gone, which the server would refuse', async () => {
    const user = userEvent.setup();
    data.series = [{ id: 'nursery', title: 'Nursery' }];
    signInAs(onlyOn(CORE, 'nursery'));
    createInvitationLink.mockResolvedValue({
      data: { id: 'link_new', token: 'tok_abcdefghijklmnop', expiresAt: Date.now() + 86_400_000 },
    });
    draw([], [ADMIN, CORE], []);
    await user.click(screen.getByRole('checkbox', { name: 'Nursery' }));

    signInAs({ ...onlyOn(CORE, 'nursery'), memberOf: holding('core', 'youth') });
    act(() => deliver([]));
    await user.type(screen.getByLabelText(/Who is this for/), 'Jo');
    await user.click(screen.getByRole('button', { name: 'Create link' }));

    expect(createInvitationLink).toHaveBeenCalledWith({
      label: 'Jo',
      gatherings: [],
      groups: [],
      life: 'link',
      role: 'counselor',
    });
    expect(await screen.findByText(/Doesn’t add them to any group or event/)).toBeInTheDocument();
  });
});
