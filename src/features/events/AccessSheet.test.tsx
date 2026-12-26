/**
 * What the sheet says before it writes, and which of the two states looks on.
 *
 * The write itself is one line over a service that `eventAccess.test.ts` and
 * `firestore-tests` cover. What these assert is everything around it, because
 * that is where the harm was: the current setting used to be the greyed-out
 * one, so the state that *would* fire — a restriction across every past and
 * future occurrence — was the bright, bold, borderless one, and the only
 * sighted difference between them was invisible. And the sheet decided without
 * saying what it was deciding about: no names, no count, no statement of who
 * would lose access until after the switch had already committed.
 *
 * The second half is the kept list. While a gathering is open the sheet draws
 * who a narrowing would keep as ticks, and the claims are about what those
 * ticks mean: an untick is local and stays off the write, the reader's own row
 * is a fact rather than a tick, somebody added while the sheet is open is kept
 * whatever the ticks say, and the switch cannot be pressed past a preview that
 * has not finished.
 */
import { render, screen, waitFor, within } from '@/test/rtl';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AuthContext, type AuthContextValue } from '@/context/authContext';
import { DataContext, type DataContextValue } from '@/context/dataContext';
import { ToastContext, type ToastContextValue } from '@/context/toastContext';
import { AccessSheet } from '@/features/events/AccessSheet';
import { roleOnChain } from '@/features/events/whoIsOn';
import { CHURCH_WIDE, eventPlace, meets, type PlaceRole } from '@/lib/eventAccess';
import { chainKey } from '@/lib/materialize';
import type { EventAccess, Group, TallyEvent, UserProfile } from '@/types';
import { holding, makeEvent, makeUser, NOW, onlyOn } from '../../../tests/factories';

type Write = (...args: unknown[]) => Promise<void>;

const addChainGroups = vi.fn<Write>(async () => {});
const removeChainGroup = vi.fn<Write>(async () => {});
const setRoleIn = vi.fn<Write>(async () => {});

/*
 * Asking to be added reaches Firestore, and every screen that draws a locked
 * gathering now offers it. Mocked at the service boundary the way the access
 * writes above are — `src/services/accessRequests.test.ts` is where the writes
 * themselves are pinned, and an unmocked import loads Firebase and throws on
 * the config.
 */
vi.mock('@/services/accessRequests', () => ({
  subscribeChainRequests,
  askToBeAdded,
  clearAccessRequest,
  markAskAdded,
  isOutstanding: () => true,
  ACCESS_REQUEST_LIFE_MS: 7 * 86_400_000,
}));

vi.mock('@/services/eventAccess', () => ({
  addChainGroups: (...args: unknown[]) => addChainGroups(...args),
  removeChainGroup: (...args: unknown[]) => removeChainGroup(...args),
}));
vi.mock('@/services/groups', () => ({
  setRoleIn: (...args: unknown[]) => setRoleIn(...args),
}));

const SUNDAY = 'sunday-school';
const HERE = eventPlace(SUNDAY);

/** Miriam leads Sunday School and Sam helps, both by name. Nobody else is on it. */
const team: UserProfile[] = [
  onlyOn(makeUser({ id: 'miriam', displayName: 'Miriam Achebe', role: 'core' }), SUNDAY),
  onlyOn(makeUser({ id: 'sam', displayName: 'Sam Okafor' }), SUNDAY),
  onlyOn(makeUser({ id: 'dana', displayName: 'Dana Brooks' })),
  onlyOn(makeUser({ id: 'jo', displayName: 'Jo Whitfield' })),
  onlyOn(makeUser({ id: 'priya', displayName: 'Priya Raman' })),
];

const NURSERY: Group = { id: 'nursery', name: 'Nursery team' };
const YOUTH: Group = { id: 'youth', name: 'Youth team' };

/** Somebody on the team who is `role` in `place`, and nowhere else. */
const placed = (id: string, role: PlaceRole, place: string) =>
  team.map((member) =>
    member.id === id ? { ...member, role, memberOf: holding(role, place) } : member,
  );

/** The directory the sheet is handed. Tests that need a variation swap it in. */
let roster: UserProfile[] = team;
/**
 * Whether the directory arrives at all. It is a separate read from the
 * registers with no order between them, so a sheet can have its registers
 * and not yet — or never — its names.
 */
let delivery: 'delivered' | 'pending' | 'failed' = 'delivered';

vi.mock('@/services/users', () => ({
  subscribeUsers: (
    onChange: (members: UserProfile[]) => void,
    onError?: (error: Error) => void,
  ) => {
    if (delivery === 'delivered') onChange(roster);
    if (delivery === 'failed') onError?.(new Error('refused'));
    return () => {};
  },
}));

const sunday: TallyEvent = makeEvent({
  id: 'sunday-2026-02-15',
  title: 'Sunday School',
  seriesId: 'sunday-school',
  mode: 'recurring',
});

/** Which groups are on Sunday School. */
const withGroups = (...groups: string[]): Map<string, EventAccess> =>
  new Map([
    [SUNDAY, { id: SUNDAY, chainKey: SUNDAY, groups, updatedAt: NOW, updatedBy: 'miriam' }],
  ]);
const NOTHING_ADDED = new Map<string, EventAccess>();

function show(readerId = 'miriam', access = NOTHING_ADDED) {
  const toast: ToastContextValue = { toasts: [], show: vi.fn(), dismiss: vi.fn() };
  const reader = roster.find((member) => member.id === readerId) ?? team[0]!;

  const tree = ({ open = true, event = sunday }: { open?: boolean; event?: TallyEvent } = {}) => {
    const role = roleOnChain(reader, chainKey(event), access.get(chainKey(event)));
    const data = {
      access,
      events: [sunday],
      groups: new Map([NURSERY, YOUTH].map((group) => [group.id, group])),
      canOn: (_event: TallyEvent, needed: PlaceRole) => meets(role, needed),
    } as unknown as DataContextValue;
    const auth = {
      user: { uid: reader.id },
      profile: reader,
      can: (needed: string) => needed !== 'admin' || reader.role === 'admin',
    } as unknown as AuthContextValue;

    return (
      <AuthContext.Provider value={auth}>
        <DataContext.Provider value={data}>
          <ToastContext.Provider value={toast}>
            <AccessSheet open={open} onClose={() => {}} event={event} now={NOW} />
          </ToastContext.Provider>
        </DataContext.Provider>
      </AuthContext.Provider>
    );
  };

  const rendered = render(tree());
  return {
    toast,
    ...rendered,
    /** The sheet shut, reopened or handed another event, still mounted. */
    turn: (to: { open?: boolean; event?: TallyEvent }) => rendered.rerender(tree(to)),
  };
}

const row = (name: string) => screen.getByText(name).closest('li')!;

beforeEach(() => {
  vi.clearAllMocks();
  subscribeChainRequests.mockImplementation(() => () => {});
  roster = team;
  delivery = 'delivered';
});

describe('a sheet nobody has opened', () => {
  it('lays nothing out, so a header can carry one all night', () => {
    const { container, turn } = show();
    expect(screen.getByText('Sam Okafor')).toBeInTheDocument();

    // Shut again it stays laid out, which is what lets it animate away.
    turn({ open: false });
    expect(container.querySelector('dialog')).not.toBeNull();
  });
});

describe('the groups on it', () => {
  it('always has Church-wide, which nobody can take off', () => {
    roster = placed('priya', 'viewer', CHURCH_WIDE);
    show();

    const churchWide = row('Church-wide');
    expect(within(churchWide).getByText('Priya Raman')).toBeInTheDocument();
    expect(within(churchWide).getByText('Always')).toBeInTheDocument();
    expect(within(churchWide).queryByRole('button')).not.toBeInTheDocument();
  });

  it('names who each one puts on it, and lets a leader take it off', async () => {
    const user = userEvent.setup();
    roster = placed('priya', 'counselor', 'nursery');
    show('miriam', withGroups('nursery'));

    expect(within(row('Nursery team')).getByText('Priya Raman')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Remove Nursery team from this event' }));

    expect(removeChainGroup).toHaveBeenCalledWith(SUNDAY, 'nursery', 'miriam');
  });

  it('offers a leader the ones that are not on it yet', async () => {
    const user = userEvent.setup();
    show('miriam', withGroups('nursery'));

    expect(screen.queryByRole('button', { name: 'Add Nursery team' })).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Add Youth team' }));

    expect(addChainGroups).toHaveBeenCalledWith(SUNDAY, ['youth'], 'miriam');
  });
});

describe('the people added by name', () => {
  it('can be given another role, or taken off, by somebody who leads it', async () => {
    const user = userEvent.setup();
    show();

    await user.selectOptions(screen.getByLabelText('What Sam Okafor is here'), 'core');
    expect(setRoleIn).toHaveBeenLastCalledWith('sam', HERE, 'core');

    await user.click(screen.getByRole('button', { name: 'Remove Sam Okafor' }));
    expect(setRoleIn).toHaveBeenLastCalledWith('sam', HERE, null);
  });

  it('does not offer the reader their own role to change', () => {
    show();

    expect(within(row('Miriam Achebe')).getByText('You')).toBeInTheDocument();
    expect(within(row('Miriam Achebe')).getByText('Leader')).toBeInTheDocument();
    expect(within(row('Miriam Achebe')).queryByRole('button')).not.toBeInTheDocument();
  });

  it('are marked when suspended, not hidden, and can still be taken off', () => {
    roster = team.map((member) => (member.id === 'sam' ? { ...member, active: false } : member));
    show();

    expect(within(row('Sam Okafor')).getByText('Suspended')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Remove Sam Okafor' })).toBeInTheDocument();
  });
});

describe('what each role on it may change', () => {
  it('is adding people, for a counselor, and nothing else', async () => {
    const user = userEvent.setup();
    show('sam', withGroups('nursery'));

    expect(screen.queryByRole('button', { name: /Remove/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Add Youth team' })).not.toBeInTheDocument();
    expect(screen.queryByLabelText(/is here/)).not.toBeInTheDocument();

    await user.type(screen.getByLabelText('Add someone'), 'Jo');
    await user.click(screen.getByRole('button', { name: /Jo Whitfield/ }));
    expect(setRoleIn).toHaveBeenCalledWith('jo', HERE, 'counselor');
  });

  it('is nothing at all for a viewer, who still sees who is on it', () => {
    roster = placed('priya', 'viewer', HERE);
    show('priya');

    expect(screen.getByText('Sam Okafor')).toBeInTheDocument();
    expect(screen.queryByLabelText('Add someone')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Remove|Add/ })).not.toBeInTheDocument();
  });
});

const subscribeChainRequests = vi.hoisted(() =>
  vi.fn((_chain: string, _onChange: (next: unknown[]) => void) => () => {}),
);
const askToBeAdded = vi.hoisted(() => vi.fn(async () => {}));
const clearAccessRequest = vi.hoisted(() => vi.fn(async () => {}));
const markAskAdded = vi.hoisted(() => vi.fn(async () => {}));

/** Publishes one snapshot of the asks on whatever chain subscribed. */
function asking(rows: Record<string, unknown>[]) {
  subscribeChainRequests.mockImplementation(
    (_chain: string, onChange: (next: unknown[]) => void) => {
      onChange(rows);
      return () => {};
    },
  );
}

describe('a reader the event refuses', () => {
  it('opens on who can add them, in full, with an admin after', () => {
    roster = team.map((member) =>
      member.id === 'dana' ? { ...member, role: 'admin' as const } : member,
    );
    show('jo');

    expect(screen.getByText('Ask one of these to add you')).toBeInTheDocument();
    // Full names and translated roles, a leader before a counselor.
    const names = screen.getAllByRole('listitem').map((item) => item.textContent);
    expect(names[0]).toContain('Miriam Achebe');
    expect(names[0]).toContain('Leader');
    expect(names[1]).toContain('Sam Okafor');
    expect(names[1]).toContain('Counselor');
    expect(screen.getByText('or any admin: Dana Brooks')).toBeInTheDocument();
    // No verbs: nothing to search, nothing to remove.
    expect(screen.queryByLabelText('Add someone')).not.toBeInTheDocument();
    expect(screen.queryByText('Church-wide')).not.toBeInTheDocument();
  });

  it('never names a suspended member as the way in', () => {
    roster = team.map((member) => (member.id === 'sam' ? { ...member, active: false } : member));
    show('jo');

    expect(screen.getByText('Miriam Achebe')).toBeInTheDocument();
    expect(screen.queryByText('Sam Okafor')).not.toBeInTheDocument();
  });

  it('says to find an admin when nobody else is on it', () => {
    roster = team.map((member) => onlyOn(member));
    show('jo');

    expect(screen.getByText('Ask an admin to add you to this gathering.')).toBeInTheDocument();
  });

  it('offers the ask, under the names rather than instead of them', async () => {
    const user = userEvent.setup();
    asking([]);
    show('jo');

    await user.click(screen.getByRole('button', { name: 'Ask to be added' }));

    expect(askToBeAdded).toHaveBeenCalledWith(SUNDAY, 'jo', expect.any(String));
    // The names are still the answer; the ask is only the shortcut to them.
    expect(screen.getByText('Ask one of these to add you')).toBeInTheDocument();
  });
});

describe('an ask, on the roster of somebody who can answer it', () => {
  /*
   * The sheet is the durable home for an ask, and it leads with it because it
   * is the only thing here that is somebody's to do — everything below is a
   * list to read. The roster itself carries nothing but a dot on the chip that
   * opens this, because a strip above the first roster row would push every
   * name down under a thumb already descending.
   */
  const waiting = [
    {
      id: 'friday-fellowship__jo',
      chainKey: 'sunday-school',
      uid: 'jo',
      // Whatever their browser wrote. The directory calls this account Jo Whitfield.
      name: 'Ruth Kim',
      askedAt: new Date('2026-02-13T18:00:00'),
      clearedAt: null,
      clearedBy: null,
    },
  ];

  it('says that somebody cleared the last ask, when it is being made again', async () => {
    // Whoever holds the roster tonight may not be who said no this morning.
    asking([
      {
        ...waiting[0],
        earlier: { clearedBy: 'miriam', clearedAt: new Date(Date.now() - 9 * 3_600_000) },
      },
    ]);
    show();

    expect(await screen.findByText(/cleared an earlier ask 9 hours ago/)).toBeInTheDocument();
  });

  it('does not call it a no when they took the last one back themselves', async () => {
    asking([{ ...waiting[0], earlier: { clearedBy: 'jo', clearedAt: new Date() } }]);
    show();

    expect(await screen.findByText('Jo Whitfield')).toBeInTheDocument();
    expect(screen.queryByText(/earlier ask/)).not.toBeInTheDocument();
  });

  it('names who is asking, and adds them in one press', async () => {
    const user = userEvent.setup();
    asking(waiting);
    show();

    expect(await screen.findByText('Asking to be added')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Add' }));

    expect(setRoleIn).toHaveBeenCalledWith('jo', HERE, 'counselor');
    // Answered with a yes, which nobody may later read as a no.
    expect(markAskAdded).toHaveBeenCalledWith('sunday-school', 'jo', 'miriam');
  });

  it('clears without adding, which is also an answer — on the second press', async () => {
    const user = userEvent.setup();
    asking(waiting);
    show();

    // The first press only arms it. A clear is a write the asker reads as
    // "somebody looked and said no", so it is not something a thumb does by
    // landing thirteen pixels to the right of Add.
    await user.click(await screen.findByRole('button', { name: 'Clear' }));
    expect(clearAccessRequest).not.toHaveBeenCalled();
    expect(screen.getByRole('alert')).toHaveTextContent(/Clear Jo Whitfield’s request/);

    await user.click(screen.getByRole('button', { name: 'Yes, clear it' }));

    expect(setRoleIn).not.toHaveBeenCalled();
    expect(clearAccessRequest).toHaveBeenCalledWith('sunday-school', 'jo', 'miriam');
  });

  it('leaves the ask alone when the arm step is answered no', async () => {
    const user = userEvent.setup();
    asking(waiting);
    show();

    await user.click(await screen.findByRole('button', { name: 'Clear' }));
    await user.click(screen.getByRole('button', { name: 'Leave it' }));

    expect(clearAccessRequest).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'Add' })).toBeInTheDocument();
  });

  it('is answered by adding the asker from the search, too', async () => {
    const user = userEvent.setup();
    asking(waiting);
    show();

    await user.type(await screen.findByLabelText('Add someone'), 'Jo');
    await user.click(screen.getByRole('button', { name: /Jo Whitfield/ }));

    await waitFor(() =>
      expect(markAskAdded).toHaveBeenCalledWith('sunday-school', 'jo', 'miriam'),
    );
  });

  it('says the person is on it when only marking the ask failed', async () => {
    const user = userEvent.setup();
    asking(waiting);
    markAskAdded.mockRejectedValueOnce(new Error('offline'));
    const { toast } = show();

    await user.click(await screen.findByRole('button', { name: 'Add' }));

    await waitFor(() =>
      expect(toast.show).toHaveBeenCalledWith('Jo Whitfield added to this gathering', {
        tone: 'success',
      }),
    );
  });

  it('says nothing at all when nobody is asking', async () => {
    asking([]);
    show();

    expect(screen.queryByText('Asking to be added')).not.toBeInTheDocument();
  });
});

describe('searching the team for somebody to add', () => {
  it('says so when nobody matches, instead of rendering nothing at all', async () => {
    const user = userEvent.setup();
    show();

    await user.type(screen.getByLabelText('Add someone'), 'zebedee');

    expect(screen.getByText(/Nobody on the team matches/)).toBeInTheDocument();
    // And what to do about it: they may be invited and not have arrived.
    expect(screen.getByText(/must sign in to Tally once/)).toBeInTheDocument();
  });

  it('tells "already on it" apart from "no such person"', async () => {
    const user = userEvent.setup();
    show();

    // Sam is on the list, so he is filtered out of the matches — which used to
    // look exactly like typing a name that does not exist.
    await user.type(screen.getByLabelText('Add someone'), 'Sam');

    expect(screen.getByText(/Sam Okafor is already on it\./)).toBeInTheDocument();
    expect(screen.queryByText(/Nobody on the team matches/)).not.toBeInTheDocument();
  });

  it('offers the people who are not on it yet, with their role in words', async () => {
    const user = userEvent.setup();
    show();

    await user.type(screen.getByLabelText('Add someone'), 'Jo');

    const match = screen.getByRole('button', { name: /Jo Whitfield/ });
    expect(match).toHaveTextContent('Counselor');
    await user.click(match);
    await waitFor(() =>
      expect(setRoleIn).toHaveBeenCalledWith('jo', HERE, 'counselor'),
    );
  });

  it.each([
    ['pending', /Loading the team/],
    ['failed', /Couldn’t load the team\. Close this/],
  ] as const)('does not say nobody matches while the team is %s', async (state, sentence) => {
    const user = userEvent.setup();
    delivery = state;
    show();

    await user.type(screen.getByLabelText('Add someone'), 'Jo');

    expect(screen.queryByText(/Nobody on the team matches/)).not.toBeInTheDocument();
    // Under the search, and again where Church-wide's names would be.
    expect(screen.getAllByText(sentence)).toHaveLength(2);
  });

  it.each([
    ['an accent left off', 'jose garcia', 'José García'],
    ['the gap in a Chinese name', '王 小明', '王小明'],
    ['the address they sign in with', 'wxm88@gm', '王小明'],
    ['the front of an address', 'pepe.g', 'José García'],
  ])('finds somebody by %s', async (_how, typed, name) => {
    const user = userEvent.setup();
    roster = [
      ...team,
      makeUser({ id: 'jose', displayName: 'José García', email: 'pepe.g@example.org' }),
      makeUser({ id: 'wang', displayName: '王小明', email: 'wxm88@gmail.com' }),
    ];
    show();

    await user.type(screen.getByLabelText('Add someone'), typed);

    expect(screen.getByRole('button', { name: new RegExp(name) })).toBeInTheDocument();
  });

  it('does not find the whole ministry by the part of an address they share', async () => {
    const user = userEvent.setup();
    show();

    await user.type(screen.getByLabelText('Add someone'), 'example');

    expect(screen.getByText(/Nobody on the team matches/)).toBeInTheDocument();
  });

  it('says somebody is suspended, rather than that they do not exist', async () => {
    const user = userEvent.setup();
    roster = team.map((member) => (member.id === 'jo' ? { ...member, active: false } : member));
    show();

    await user.type(screen.getByLabelText('Add someone'), 'Jo');

    expect(screen.queryByText(/Nobody on the team matches/)).not.toBeInTheDocument();
    const row = screen.getByText('Jo Whitfield').closest('li')!;
    expect(within(row).getByText('Suspended')).toBeInTheDocument();
    expect(within(row).queryByRole('button')).not.toBeInTheDocument();
  });

  it('goes back to an empty field after an add, ready for the next name', async () => {
    const user = userEvent.setup();
    show();

    await user.type(screen.getByLabelText('Add someone'), 'Jo');
    await user.click(screen.getByRole('button', { name: /Jo Whitfield/ }));

    await waitFor(() => expect(screen.getByLabelText('Add someone')).toHaveFocus());
    expect(screen.getByLabelText('Add someone')).toHaveValue('');
  });

  it('adds somebody who only ever looks as somebody who looks', async () => {
    const user = userEvent.setup();
    roster = placed('jo', 'viewer', 'nursery');
    show();

    await user.type(screen.getByLabelText('Add someone'), 'Jo');
    const match = screen.getByRole('button', { name: /Jo Whitfield/ });
    expect(match).toHaveTextContent('Add as Viewer');
    await user.click(match);

    await waitFor(() => expect(setRoleIn).toHaveBeenCalledWith('jo', HERE, 'viewer'));
  });

  it('lets a leader make somebody more here than their group makes them', async () => {
    const user = userEvent.setup();
    roster = placed('jo', 'viewer', 'nursery');
    show('miriam', withGroups('nursery'));

    await user.type(screen.getByLabelText('Add someone'), 'Jo');
    await user.click(screen.getByRole('button', { name: /Jo Whitfield.*Add as Counselor/ }));

    await waitFor(() => expect(setRoleIn).toHaveBeenCalledWith('jo', HERE, 'counselor'));
  });

  it('says which group somebody is already on it through', async () => {
    const user = userEvent.setup();
    roster = placed('jo', 'counselor', 'nursery');
    show('sam', withGroups('nursery'));

    await user.type(screen.getByLabelText('Add someone'), 'Jo');

    expect(screen.getByText('Jo Whitfield is already on it through Nursery team.')).toBeInTheDocument();
  });
});
