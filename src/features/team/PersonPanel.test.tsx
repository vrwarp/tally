/**
 * What the panel under a name is allowed to say, and what it must admit it
 * does not know.
 *
 * Five things it would be easy to get wrong, and each one costs something real:
 *
 * 1. **An absent stamp is not an unknown person.** Every profile written before
 *    `invitedBy` existed has none, and a page that drew a blank there — or
 *    worse, guessed — would be answering a safeguarding question with a shrug
 *    dressed as a fact. It names the boundary instead.
 * 2. **Rights are per place, not per rank.** Whoever leads the Nursery team may
 *    say what somebody is in it, and has no say over the youth team. The control
 *    is simply absent there rather than present and refused.
 * 3. **Nobody may change what they are themselves.** A leader who stepped down
 *    by mistake could not step back up.
 * 4. **Retire arms for a kiosk that may be holding records.** Retiring a
 *    working lobby screen mid-morning takes something away from a parent
 *    standing in front of it; so does retiring one last heard from while set to
 *    a gathering, which is almost always still recording in a lobby whose
 *    internet went. An installed tablet leaves duplicate rows for a thumb to
 *    miss. A kiosk standing idle is one press, because it takes nothing away.
 * 5. **Tally keeps no history of roles.** The panel draws access dates beside
 *    a list of groups and events, which reads as a history unless
 *    it says outright that it is not one.
 */
import { render, screen, waitFor, within } from '@/test/rtl';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ToastProvider } from '@/context/ToastProvider';
import { PersonPanel } from '@/features/team/PersonPanel';
import { CHURCH_WIDE, eventPlace, highestRole, NOWHERE, type MemberOf } from '@/lib/eventAccess';
import { makeEvent, makeUser } from '../../../tests/factories';

import type { AccessRequest, Role, UserProfile, KioskDevice} from '@/types';

const useAuth = vi.hoisted(() => vi.fn());
const setRoleIn = vi.hoisted(() => vi.fn());
const setAdmin = vi.hoisted(() => vi.fn());
const subscribeKioskDevices = vi.hoisted(() => vi.fn());
const retireKioskDevice = vi.hoisted(() => vi.fn());
const subscribeChainRequests = vi.hoisted(() => vi.fn());
const markAskAdded = vi.hoisted(() => vi.fn());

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
vi.mock('@/lib/firebase', () => ({ db: {} }));
vi.mock('@/services/groups', () => ({ setRoleIn, setAdmin }));
vi.mock('@/services/kioskDevices', async () => {
  // The liveness predicate is the real one: whether Retire arms *is* the
  // behaviour under test, and a stubbed answer would be the test agreeing with
  // itself.
  const real = (await vi.importActual('@/services/kioskDevices')) as Record<string, unknown>;
  return { ...real, subscribeKioskDevices, retireKioskDevice };
});
vi.mock('@/services/accessRequests', async () => {
  const real = (await vi.importActual('@/services/accessRequests')) as Record<string, unknown>;
  return { ...real, subscribeChainRequests, markAskAdded };
});

const calendar = vi.hoisted(
  () => ({ events: [], series: [], access: new Map(), groups: new Map() }) as {
    events: unknown[];
    series: { id: string; title: string }[];
    access: Map<string, { id: string; groups: string[] }>;
    groups: Map<string, { id: string; name: string }>;
  },
);
vi.mock('@/context/dataContext', () => ({ useData: () => calendar }));

const NOW = new Date('2026-09-06T09:21:00Z');

const MIRIAM = makeUser({
  id: 'uid-miriam',
  email: 'miriam@example.org',
  displayName: 'Miriam Achebe',
  role: 'core',
});

const SAM = makeUser({
  id: 'uid-sam',
  email: 'sam@example.org',
  displayName: 'Sam Whitfield',
  createdAt: new Date('2026-02-03T10:00:00Z'),
});

function device(overrides: Partial<KioskDevice> = {}): KioskDevice {
  return {
    id: 'lobby-tablet',
    name: null,
    approvedBy: SAM.id,
    approvedByName: 'Sam Whitfield',
    pairedAt: new Date('2026-09-01T09:00:00Z'),
    lastSeenAt: new Date('2026-09-06T09:20:30Z'),
    boundTo: 'Sunday School',
    boundChain: 'sunday-school',
    retiredAt: null,
    retiredBy: null,
    ...overrides,
  };
}

/** Two groups and two events, with the youth team on Sunday School. */
function church() {
  calendar.series = [
    { id: 'nursery', title: 'Nursery' },
    { id: 'sunday-school', title: 'Sunday School' },
  ];
  calendar.groups = new Map([
    ['toddlers', { id: 'toddlers', name: 'Toddlers team' }],
    ['youth', { id: 'youth', name: 'Youth team' }],
  ]);
  calendar.access = new Map([['sunday-school', { id: 'sunday-school', groups: ['youth'] }]]);
}

/** Somebody who is each of these, and nothing else. */
function being(member: UserProfile, memberOf: Partial<MemberOf>): UserProfile {
  const all = { ...NOWHERE, ...memberOf };
  return { ...member, memberOf: all, role: highestRole(all) ?? 'counselor' };
}

/** The reader, who is Miriam unless a test says who. */
function readAs(profile: UserProfile) {
  useAuth.mockReturnValue({
    profile,
    can: (needed: Role) => profile.role === 'admin' || needed !== 'admin',
  });
}

const addSelect = () => screen.queryByLabelText('Add Sam Whitfield to');
const offered = () =>
  within(addSelect()!)
    .getAllByRole('option')
    .map((option) => option.textContent)
    .slice(1);

beforeEach(() => {
  calendar.events = [];
  calendar.series = [];
  calendar.access = new Map();
  calendar.groups = new Map();

  setRoleIn.mockReset().mockResolvedValue(undefined);
  setAdmin.mockReset().mockResolvedValue(undefined);
  markAskAdded.mockReset().mockResolvedValue(undefined);
  retireKioskDevice.mockResolvedValue(undefined);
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

  readAs(MIRIAM);
});

function show(member: UserProfile, team: UserProfile[] = [MIRIAM, SAM]) {
  const user = userEvent.setup();
  render(
    <ToastProvider>
      <PersonPanel
        member={member}
        byUid={new Map(team.map((person) => [person.id, person]))}
        now={NOW}
      />
    </ToastProvider>,
  );
  return user;
}

describe('PersonPanel — how access began and ended', () => {
  it('names the inviter when there is one', () => {
    show({ ...SAM, invitedBy: MIRIAM.id });

    expect(screen.getByText('Miriam Achebe')).toBeInTheDocument();
  });

  it('names whoever extended the link beside whoever sent it', () => {
    // Asked months later who let Sam in, the page must not answer only with
    // somebody whose own access had ended by then.
    show({ ...SAM, invitedBy: MIRIAM.id, extendedBy: 'somebody-gone' });

    expect(
      screen.getByText(/^Miriam .* · invited again by someone no longer on the team$/),
    ).toBeInTheDocument();
  });

  it('says "Not recorded" for a profile older than the stamp, with the boundary', () => {
    // Not a blank and not a guess: a record that fills its own gaps is worse
    // than one whose holes are visible.
    show(SAM);

    expect(screen.getByText(/Not recorded \(before /)).toBeInTheDocument();
  });

  it('names the deployment for an address nobody could have invited', () => {
    show({ ...SAM, invitedBy: 'deployment' });

    expect(screen.getByText('Initial setup')).toBeInTheDocument();
  });

  it('draws the ending and the restoration side by side', () => {
    // The restoration sits beside the ending rather than clearing it: a
    // suspension that vanishes when it is lifted leaves a record saying the
    // person was never suspended.
    show({
      ...SAM,
      active: true,
      accessEndedAt: new Date('2026-06-14T12:00:00Z'),
      accessEndedBy: MIRIAM.id,
      accessRestoredAt: new Date('2026-08-30T12:00:00Z'),
    });

    expect(screen.getByText('Access ended')).toBeInTheDocument();
    expect(screen.getByText(/by Miriam Achebe/)).toBeInTheDocument();
    expect(screen.getByText('Access restored')).toBeInTheDocument();
  });

  it('writes the year on every access date', () => {
    // Read years later, by somebody asking who could see the children when.
    show({
      ...SAM,
      createdAt: new Date('2022-02-03T12:00:00Z'),
      accessEndedAt: new Date('2024-06-14T12:00:00Z'),
      accessRestoredAt: new Date('2025-08-30T12:00:00Z'),
    });

    expect(screen.getByText('Feb 3, 2022')).toBeInTheDocument();
    expect(screen.getByText('Jun 14, 2024')).toBeInTheDocument();
    expect(screen.getByText('Aug 30, 2025')).toBeInTheDocument();
  });

  it('says an ending from before the stamp is not recorded, rather than nothing', () => {
    show({ ...SAM, active: false, invitedBy: MIRIAM.id, accessEndedAt: null });

    expect(screen.getByText('Access ended')).toBeInTheDocument();
    expect(screen.getByText(/Not recorded \(before .*2026\)/)).toBeInTheDocument();
  });

  it('says outright that there is no history of roles', () => {
    show(SAM);

    expect(screen.getByText(/not past roles/)).toBeInTheDocument();
  });
});

describe('PersonPanel — what they are, and where', () => {
  it('lists Church-wide, then groups, then events they were added to by name', () => {
    church();
    show(
      being(SAM, {
        viewer: [CHURCH_WIDE],
        counselor: ['youth', eventPlace('nursery')],
        core: ['toddlers'],
      }),
    );

    const rows = screen.getAllByRole('listitem').map((row) => row.textContent);
    expect(rows[0]).toMatch(/^Church-wideOn every event/);
    expect(rows[1]).toMatch(/^Toddlers teamGroup/);
    expect(rows[2]).toMatch(/^Youth teamGroup/);
    expect(rows[3]).toMatch(/^NurseryAdded by name/);
    expect(screen.getByLabelText('What Sam Whitfield is in Toddlers team')).toHaveValue('core');
    expect(screen.getByLabelText('What Sam Whitfield is in Youth team')).toHaveValue('counselor');
  });

  it('calls a repeat by its own name, not by the extra date added to it', () => {
    calendar.events = [
      makeEvent({ id: 'friday-root', title: 'Friday Fellowship', seriesId: null }),
      makeEvent({
        id: 'party',
        title: 'Christmas Party',
        extra: true,
        seriesId: null,
        recurrenceRootId: 'friday-root',
      }),
    ];
    show(being(SAM, { counselor: [eventPlace('friday-root')] }));

    expect(screen.getByText('Friday Fellowship')).toBeInTheDocument();
    expect(screen.queryByText('Christmas Party')).not.toBeInTheDocument();
  });

  it('says somebody in nothing is in nothing, and what that means', () => {
    church();
    show(being(SAM, {}));

    expect(
      screen.getByText(
        'Sam Whitfield isn’t in any group or on any event yet, so every event is locked for them.',
      ),
    ).toBeInTheDocument();
  });

  it('is the 9:22 rescue: they are put on the event from here', async () => {
    church();
    const user = show(being(SAM, {}));

    await user.selectOptions(addSelect()!, 'Nursery');
    await user.click(screen.getByRole('button', { name: 'Add' }));

    expect(setRoleIn).toHaveBeenCalledWith(SAM.id, eventPlace('nursery'), 'counselor');
    expect(await screen.findByText('Sam Whitfield is now Counselor in Nursery')).toBeInTheDocument();
  });

  it('changes what they are in a place, and gives it back on Undo', async () => {
    church();
    const user = show(being(SAM, { counselor: ['youth'] }));

    await user.selectOptions(screen.getByLabelText('What Sam Whitfield is in Youth team'), 'core');
    expect(setRoleIn).toHaveBeenLastCalledWith(SAM.id, 'youth', 'core');

    await user.click(await screen.findByRole('button', { name: 'Undo' }));
    await waitFor(() => expect(setRoleIn).toHaveBeenLastCalledWith(SAM.id, 'youth', 'counselor'));
  });

  it('takes them out of a group, and puts them back on Undo as what they were', async () => {
    church();
    const user = show(being(SAM, { viewer: ['youth'] }));

    await user.click(screen.getByRole('button', { name: 'Remove Sam Whitfield from Youth team' }));
    expect(setRoleIn).toHaveBeenLastCalledWith(SAM.id, 'youth', null);

    await user.click(await screen.findByRole('button', { name: 'Undo' }));
    await waitFor(() => expect(setRoleIn).toHaveBeenLastCalledWith(SAM.id, 'youth', 'viewer'));
  });

  it('gives somebody who leads one group a say over that group and nothing else', () => {
    church();
    readAs(being(MIRIAM, { core: ['toddlers'] }));
    show(being(SAM, { counselor: ['toddlers', 'youth'] }));

    expect(screen.getByLabelText('What Sam Whitfield is in Toddlers team')).toBeInTheDocument();
    expect(screen.queryByLabelText('What Sam Whitfield is in Youth team')).not.toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: 'Remove Sam Whitfield from Youth team' }),
    ).not.toBeInTheDocument();
  });

  it('offers only the places the reader has a say in', () => {
    church();
    // On Sunday School through the youth team, so they may add people to both.
    readAs(being(MIRIAM, { counselor: ['youth'] }));
    show(being(SAM, {}));

    expect(offered()).toEqual(['Youth team', 'Sunday School']);
  });

  it('leaves out a place they already have a role in', () => {
    church();
    show(being(SAM, { counselor: ['youth'], viewer: [eventPlace('nursery')] }));

    expect(offered()).toEqual(['Church-wide', 'Toddlers team', 'Sunday School']);
  });

  it('offers a viewer nothing to change', () => {
    church();
    readAs(being(MIRIAM, { viewer: [CHURCH_WIDE] }));
    show(being(SAM, { counselor: ['youth'] }));

    expect(addSelect()).not.toBeInTheDocument();
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
  });

  it('lets nobody change what they are themselves', () => {
    church();
    show(MIRIAM);

    expect(screen.queryByRole('button', { name: /^Remove/ })).not.toBeInTheDocument();
    expect(screen.queryByLabelText(/^What Miriam Achebe is/)).not.toBeInTheDocument();
  });

  it('says so when the change could not be saved, and offers no Undo', async () => {
    church();
    // What the SDK throws with no connection.
    setRoleIn.mockRejectedValue(
      Object.assign(new Error('internal'), { code: 'functions/internal' }),
    );
    const user = show(being(SAM, { counselor: ['youth'] }));

    await user.selectOptions(screen.getByLabelText('What Sam Whitfield is in Youth team'), 'core');

    expect(await screen.findByText('Couldn’t save that change. Try again.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Undo' })).not.toBeInTheDocument();
  });

  it('adds nobody suspended to anything, and still lets a leader take them off', () => {
    church();
    show({ ...being(SAM, { counselor: ['youth'] }), active: false });

    expect(addSelect()).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: /^Remove/ })).toBeInTheDocument();
    expect(screen.getByText(/access has ended, so none of this applies/)).toBeInTheDocument();
  });
});

describe('PersonPanel — admins', () => {
  const ADA = makeUser({ id: 'uid-ada', displayName: 'Ada Admin', role: 'admin' });

  it('says an admin is on everything, beside whatever else they are', () => {
    church();
    show({ ...being(SAM, { counselor: ['youth'] }), role: 'admin' });

    expect(screen.getByText('Every event, and who’s on the team')).toBeInTheDocument();
    expect(screen.getByText('Youth team')).toBeInTheDocument();
    // Miriam leads Church-wide, and may still not touch an admin's being one.
    expect(screen.queryByRole('button', { name: 'Stop being admin' })).not.toBeInTheDocument();
  });

  it('lets an admin make another, and stop one', async () => {
    readAs(ADA);
    const user = show(SAM);
    await user.click(screen.getByRole('button', { name: 'Make admin' }));
    expect(setAdmin).toHaveBeenLastCalledWith(SAM.id, true);

    await user.click(await screen.findByRole('button', { name: 'Undo' }));
    await waitFor(() => expect(setAdmin).toHaveBeenLastCalledWith(SAM.id, false));
  });

  it('offers it to no leader, and not on an admin’s own row', () => {
    show(SAM);
    expect(screen.queryByRole('button', { name: 'Make admin' })).not.toBeInTheDocument();

    readAs(ADA);
    show(ADA);
    expect(screen.queryByRole('button', { name: 'Stop being admin' })).not.toBeInTheDocument();
  });
});

describe('PersonPanel — the kiosks they paired', () => {
  it('lists only the devices this person approved', () => {
    subscribeKioskDevices.mockImplementation((next: (devices: KioskDevice[]) => void) => {
      next([device(), device({ id: 'other-tablet', approvedBy: MIRIAM.id })]);
      return () => {};
    });
    show(SAM);

    expect(screen.getByText('lobby-tablet')).toBeInTheDocument();
    expect(screen.queryByText('other-tablet')).not.toBeInTheDocument();
  });

  it('arms Retire while the kiosk is recording, and says what stops', async () => {
    subscribeKioskDevices.mockImplementation((next: (devices: KioskDevice[]) => void) => {
      next([device()]);
      return () => {};
    });
    const user = show(SAM);

    expect(screen.getByText('Recording Sunday School right now')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Retire' }));

    expect(retireKioskDevice).not.toHaveBeenCalled();
    expect(screen.getByText(/^This kiosk is currently checking people in for Sunday School\./)).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Yes, retire' }));
    await waitFor(() => expect(retireKioskDevice).toHaveBeenCalledWith('lobby-tablet', MIRIAM.id));
  });

  it('says a kiosk that went quiet while set to a gathering is out of touch, not idle', () => {
    // Heard from at 9:41 while at Sunday School, and nothing since: the lobby's
    // internet, almost always, and the tablet is still taking check-ins.
    subscribeKioskDevices.mockImplementation((next: (devices: KioskDevice[]) => void) => {
      next([device({ lastSeenAt: new Date(NOW.getTime() - 40 * 60_000) })]);
      return () => {};
    });
    show(SAM);

    expect(
      screen.getByText(
        /^No update since .+ at Sunday School\. Probably a connection issue; it’s still saving check-ins locally\.$/,
      ),
    ).toBeInTheDocument();
    expect(screen.queryByText(/not recording/)).not.toBeInTheDocument();
  });

  it('asks before retiring a kiosk that may still hold check-ins, and says what waits', async () => {
    subscribeKioskDevices.mockImplementation((next: (devices: KioskDevice[]) => void) => {
      next([device({ lastSeenAt: new Date(NOW.getTime() - 40 * 60_000) })]);
      return () => {};
    });
    const user = show(SAM);

    await user.click(screen.getByRole('button', { name: 'Retire' }));
    expect(retireKioskDevice).not.toHaveBeenCalled();
    expect(
      screen.getByText(/^It may still hold check-ins from Sunday School\./),
    ).toBeInTheDocument();
    expect(screen.getByText(/they wait on it until it’s paired again\.$/)).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Yes, retire' }));
    await waitFor(() => expect(retireKioskDevice).toHaveBeenCalledWith('lobby-tablet', MIRIAM.id));
  });

  it('asks before retiring an idle kiosk that still holds check-ins, and says how many', async () => {
    subscribeKioskDevices.mockImplementation((next: (devices: KioskDevice[]) => void) => {
      next([device({ boundTo: null, boundChain: null, waitingCount: 2 })]);
      return () => {};
    });
    const user = show(SAM);

    await user.click(screen.getByRole('button', { name: 'Retire' }));
    expect(retireKioskDevice).not.toHaveBeenCalled();
    expect(
      screen.getByText(/^2 check-ins are still on it\./),
    ).toBeInTheDocument();
  });

  it('counts a kiosk as recording between its five-minute reports', () => {
    // Nine minutes since the last report is one missed poll, not a dead tablet.
    subscribeKioskDevices.mockImplementation((next: (devices: KioskDevice[]) => void) => {
      next([device({ lastSeenAt: new Date(NOW.getTime() - 9 * 60_000) })]);
      return () => {};
    });
    show(SAM);

    expect(screen.getByText('Recording Sunday School right now')).toBeInTheDocument();
  });

  it('retires an idle kiosk on one press, because it takes nothing away', async () => {
    subscribeKioskDevices.mockImplementation((next: (devices: KioskDevice[]) => void) => {
      next([device({ boundTo: null, boundChain: null })]);
      return () => {};
    });
    const user = show(SAM);

    await user.click(screen.getByRole('button', { name: 'Retire' }));

    await waitFor(() => expect(retireKioskDevice).toHaveBeenCalledWith('lobby-tablet', MIRIAM.id));
  });

  it('keeps a retired row, and offers nothing on it', () => {
    // The row is the provenance of every morning that kiosk recorded, so it is
    // never deleted and never un-retired.
    subscribeKioskDevices.mockImplementation((next: (devices: KioskDevice[]) => void) => {
      next([device({ retiredAt: new Date('2026-09-02T12:00:00Z'), retiredBy: MIRIAM.id })]);
      return () => {};
    });
    show(SAM);

    expect(screen.getByText(/Retired /)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Retire' })).not.toBeInTheDocument();
  });

  it('says when a shelf tablet is running on its battery', () => {
    // Somebody unplugged it. That is worth finding out before Sunday rather
    // than during, and it is the whole reason the kiosk reports its charge.
    subscribeKioskDevices.mockImplementation((next: (devices: KioskDevice[]) => void) => {
      next([device({ batteryLevel: 0.37, charging: false })]);
      return () => {};
    });
    show(SAM);

    expect(screen.getByText('On battery · 37%')).toBeInTheDocument();
  });

  it('says nothing about a tablet that is plugged in, however full', () => {
    // A shelf tablet lives on mains, so "87%, charging" is a fact nobody can
    // act on and one more line on a screen that is already dense.
    subscribeKioskDevices.mockImplementation((next: (devices: KioskDevice[]) => void) => {
      next([device({ batteryLevel: 0.87, charging: true })]);
      return () => {};
    });
    show(SAM);

    expect(screen.queryByText(/On battery/)).not.toBeInTheDocument();
  });

  it('says nothing about a tablet that does not report a battery at all', () => {
    // Every engine that dropped the API, and every row written before the
    // kiosk started reporting one. Absent is not flat.
    subscribeKioskDevices.mockImplementation((next: (devices: KioskDevice[]) => void) => {
      next([device()]);
      return () => {};
    });
    show(SAM);

    expect(screen.queryByText(/On battery/)).not.toBeInTheDocument();
  });

  it('says nothing about a retired tablet, which is not expected to be anywhere', () => {
    subscribeKioskDevices.mockImplementation((next: (devices: KioskDevice[]) => void) => {
      next([
        device({
          retiredAt: new Date('2026-09-02T12:00:00Z'),
          retiredBy: MIRIAM.id,
          batteryLevel: 0.05,
          charging: false,
        }),
      ]);
      return () => {};
    });
    show(SAM);

    expect(screen.queryByText(/On battery/)).not.toBeInTheDocument();
  });

  it('does not claim there are none before the kiosks have been read', () => {
    subscribeKioskDevices.mockImplementation(() => () => {});
    show(SAM);

    expect(screen.queryByText('None.')).not.toBeInTheDocument();
    expect(screen.getByText('Loading…')).toBeInTheDocument();
  });

  it('says the read failed rather than claiming there are none', () => {
    subscribeKioskDevices.mockImplementation(
      (_next: unknown, onError: (error: Error) => void) => {
        onError(new Error('Missing or insufficient permissions.'));
        return () => {};
      },
    );
    show(SAM);

    expect(screen.getByText('Couldn’t check the kiosks.')).toBeInTheDocument();
    expect(screen.queryByText('None.')).not.toBeInTheDocument();
  });
});

describe('PersonPanel — the week’s unanswered asks', () => {
  const ask: AccessRequest = {
    id: 'nursery__uid-jo',
    chainKey: 'nursery',
    uid: 'uid-jo',
    name: 'Jo Smith',
    askedAt: new Date('2026-09-04T18:00:00Z'),
    clearedBy: null,
    clearedAt: null,
  };

  it('leaves out one somebody has already answered', () => {
    church();
    asksOn([{ ...samsAsk, clearedBy: MIRIAM.id, clearedAt: new Date('2026-09-04T19:00:00Z') }]);
    show(being(SAM, {}));

    expect(screen.queryByText('Asked to be added this week')).not.toBeInTheDocument();
  });

  /** Hands each chain its own rows, the way one listener per chain would. */
  const asksOn = (rows: AccessRequest[]) =>
    subscribeChainRequests.mockImplementation(
      (chain: string, next: (requests: AccessRequest[]) => void) => {
        next(rows.filter((row) => row.chainKey === chain));
        return () => {};
      },
    );
  const samsAsk = { ...ask, id: 'nursery__uid-sam', uid: SAM.id, name: 'Sam Whitfield' };

  it('leaves out what somebody else asked for', () => {
    church();
    asksOn([ask]);
    show(being(SAM, {}));

    expect(screen.queryByText(/Jo Smith/)).not.toBeInTheDocument();
  });

  it('shows what they asked for themselves, which is an event they are not on', () => {
    church();
    asksOn([samsAsk]);
    show(being(SAM, {}));

    expect(screen.getByText(/Sam Whitfield · Nursery/)).toBeInTheDocument();
  });

  it('answers their ask when it adds them, so the roster stops saying they are asking', async () => {
    church();
    asksOn([samsAsk]);
    const user = show(being(SAM, {}));

    await user.selectOptions(addSelect()!, 'Nursery');
    await user.click(screen.getByRole('button', { name: 'Add' }));

    await waitFor(() => expect(markAskAdded).toHaveBeenCalledWith('nursery', SAM.id, MIRIAM.id));
  });

  it('answers nothing when what they were added to is not what they asked for', async () => {
    church();
    asksOn([samsAsk]);
    const user = show(being(SAM, {}));

    await user.selectOptions(addSelect()!, 'Sunday School');
    await user.click(screen.getByRole('button', { name: 'Add' }));

    expect(await screen.findByText(/is now Counselor in Sunday School/)).toBeInTheDocument();
    expect(markAskAdded).not.toHaveBeenCalled();
  });

  it('does not go on listing the ask of somebody a group has put on it since', () => {
    church();
    asksOn([{ ...samsAsk, id: 'sunday-school__uid-sam', chainKey: 'sunday-school' }]);
    show(being(SAM, { counselor: ['youth'] }));

    expect(screen.queryByText('Asked to be added this week')).not.toBeInTheDocument();
  });
});

describe('PersonPanel — the shared-mailbox note', () => {
  it('warns where the address is one, and stays quiet where it is not', () => {
    show({ ...SAM, email: 'nursery@example.org' });
    expect(screen.getByText(/looks like a shared email address/)).toBeInTheDocument();
  });

  it('says nothing about an ordinary address', () => {
    show(SAM);
    expect(screen.queryByText(/looks like a shared email address/)).not.toBeInTheDocument();
  });
});
