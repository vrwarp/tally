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
 * 2. **Rights are per chain, not per rank.** A counselor on Nursery may put
 *    somebody on Nursery; that is the whole of the 9:22 journey. A counselor
 *    who is not on it may not, and the control is simply absent rather than
 *    present and refused.
 * 3. **Nobody may take themselves off a gathering.** `writerStays()` refuses
 *    it, so a Remove on your own row could only ever fail.
 * 4. **Retire arms for a kiosk that may be holding records.** Retiring a
 *    working lobby screen mid-morning takes something away from a parent
 *    standing in front of it; so does retiring one last heard from while set to
 *    a gathering, which is almost always still recording in a lobby whose
 *    internet went. An installed tablet leaves duplicate rows for a thumb to
 *    miss. A kiosk standing idle is one press, because it takes nothing away.
 * 5. **Tally keeps no per-gathering membership history.** The panel draws
 *    access dates beside a list of gatherings, which reads as a history unless
 *    it says outright that it is not one.
 */
import { render, screen, waitFor } from '@/test/rtl';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ToastProvider } from '@/context/ToastProvider';
import { PersonPanel } from '@/features/team/PersonPanel';
import { makeEvent, makeUser } from '../../../tests/factories';

import type { AccessRequest, Role, UserProfile, KioskDevice} from '@/types';

const useAuth = vi.hoisted(() => vi.fn());
const addChainMembers = vi.hoisted(() => vi.fn());
const removeChainMember = vi.hoisted(() => vi.fn());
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
  useReadOnly: () =>
    (useAuth() as { profile?: { role?: string; active?: boolean } | null }).profile?.role === 'viewer',
}));
vi.mock('@/lib/firebase', () => ({ db: {} }));
vi.mock('@/services/eventAccess', () => ({ addChainMembers, removeChainMember }));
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
  () => ({ events: [], series: [], access: new Map() }) as {
    events: unknown[];
    series: { id: string; title: string }[];
    access: Map<string, { id: string; restricted: boolean; members: Set<string> }>;
    loading?: boolean;
    streamErrors?: { access?: string };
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

/** Two narrowed gatherings, with whoever is named on each. */
function narrow(lists: Record<string, string[]>) {
  calendar.series = Object.keys(lists).map((id) => ({
    id,
    title: id === 'nursery' ? 'Nursery' : 'Sunday School',
  }));
  calendar.access = new Map(
    Object.entries(lists).map(([id, members]) => [
      id,
      { id, restricted: true, members: new Set(members) },
    ]),
  );
}

beforeEach(() => {
  calendar.events = [];
  calendar.series = [];
  calendar.access = new Map();
  calendar.loading = false;
  calendar.streamErrors = {};

  addChainMembers.mockResolvedValue(undefined);
  removeChainMember.mockResolvedValue(undefined);
  markAskAdded.mockResolvedValue(undefined);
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

  useAuth.mockReturnValue({ profile: MIRIAM, can: (needed: Role) => needed !== 'admin' });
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

  it('says outright that there is no membership history', () => {
    show(SAM);

    expect(screen.getByText(/not past gathering assignments/)).toBeInTheDocument();
  });
});

describe('PersonPanel — the gatherings, drawn per chain', () => {
  it('lists every narrowed gathering, on it or not', () => {
    narrow({ 'sunday-school': [MIRIAM.id, SAM.id], nursery: [MIRIAM.id] });
    show(SAM);

    expect(screen.getByText('Sunday School')).toBeInTheDocument();
    expect(screen.getByText('Nursery')).toBeInTheDocument();
    expect(screen.getByText('On it')).toBeInTheDocument();
    expect(screen.getByText('Not on it')).toBeInTheDocument();
  });

  it('calls a repeat by its own name, not by the extra date added to it', () => {
    narrow({ 'friday-root': [MIRIAM.id] });
    calendar.series = [];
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
    show(SAM);

    expect(screen.getByText('Friday Fellowship')).toBeInTheDocument();
    expect(screen.queryByText('Christmas Party')).not.toBeInTheDocument();
  });

  it('says so rather than drawing an empty list when nothing is narrowed', () => {
    show(SAM);

    expect(screen.getByText(/No gatherings are limited/)).toBeInTheDocument();
  });

  it('does not say nothing is limited when the lists could not be read', () => {
    calendar.streamErrors = { access: 'Could not load access' };
    show(SAM);

    expect(screen.queryByText(/No gatherings are limited/)).not.toBeInTheDocument();
    expect(screen.getByText('Couldn’t check which gatherings are limited.')).toBeInTheDocument();
  });

  it('does not say nothing is limited before the lists have arrived', () => {
    calendar.loading = true;
    show(SAM);

    expect(screen.queryByText(/No gatherings are limited/)).not.toBeInTheDocument();
  });

  it('is the 9:22 rescue: one press puts them on the gathering', async () => {
    narrow({ nursery: [MIRIAM.id] });
    const user = show(SAM);

    await user.click(screen.getByRole('button', { name: /^Add/ }));

    await waitFor(() =>
      expect(addChainMembers).toHaveBeenCalledWith('nursery', [SAM.id], MIRIAM.id),
    );
    expect(await screen.findByText('Sam Whitfield added to Nursery')).toBeInTheDocument();
  });

  it('offers nothing on a gathering the reader is not on themselves', () => {
    // Handing out the access you hold is one thing; handing out access you do
    // not have is another, and the rules refuse it.
    narrow({ nursery: ['somebody-else'] });
    show(SAM);

    expect(screen.queryByRole('button', { name: /^Add/ })).not.toBeInTheDocument();
    // And says who can, rather than leaving a row with no button and no reason.
    expect(screen.getByText('Ask someone on Nursery to add them.')).toBeInTheDocument();
  });

  it('does not say to try again when the add was refused', async () => {
    // Taken off Nursery on another phone a second ago: no second press lands.
    addChainMembers.mockRejectedValue(
      Object.assign(new Error('refused'), { code: 'permission-denied' }),
    );
    narrow({ nursery: [MIRIAM.id] });
    const user = show(SAM);

    await user.click(screen.getByRole('button', { name: /^Add/ }));

    expect(
      await screen.findByText('You don’t have permission to change who’s on this gathering.'),
    ).toBeInTheDocument();
    expect(screen.queryByText(/Try again in a moment/)).not.toBeInTheDocument();
  });

  it('says to try again when the add only failed', async () => {
    addChainMembers.mockRejectedValue(new Error('offline'));
    narrow({ nursery: [MIRIAM.id] });
    const user = show(SAM);

    await user.click(screen.getByRole('button', { name: /^Add/ }));

    expect(await screen.findByText(/Try again in a moment/)).toBeInTheDocument();
  });

  it('lets core on the chain take somebody off it', async () => {
    narrow({ nursery: [MIRIAM.id, SAM.id] });
    const user = show(SAM);

    await user.click(screen.getByRole('button', { name: /^Remove/ }));

    await waitFor(() =>
      expect(removeChainMember).toHaveBeenCalledWith('nursery', SAM.id, MIRIAM.id),
    );
  });

  it('never offers Remove on the reader’s own row', () => {
    // `writerStays()` refuses it, so the control could only ever fail — and
    // nobody should be able to lock the door behind themselves.
    narrow({ nursery: [MIRIAM.id] });
    show(MIRIAM);

    expect(screen.queryByRole('button', { name: /^Remove/ })).not.toBeInTheDocument();
  });

  it('names the person and the gathering on each button', () => {
    // Heard out of context, five buttons called "Add" are five guesses about
    // which children somebody is about to be shown.
    narrow({ nursery: [MIRIAM.id], 'sunday-school': [MIRIAM.id, SAM.id] });
    show(SAM);

    expect(
      screen.getByRole('button', { name: 'Add Sam Whitfield to Nursery' }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: 'Remove Sam Whitfield from Sunday School' }),
    ).toBeInTheDocument();
  });

  it('offers a counselor Add on their own gathering, and no Remove', () => {
    useAuth.mockReturnValue({ profile: SAM, can: (needed: Role) => needed === 'counselor' });
    narrow({ nursery: [SAM.id] });
    show(MIRIAM, [MIRIAM, SAM]);

    expect(screen.getByRole('button', { name: /^Add/ })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^Remove/ })).not.toBeInTheDocument();
  });

  it('draws no controls at all beside an admin, who passes anyway', () => {
    useAuth.mockReturnValue({ profile: MIRIAM, can: () => true });
    narrow({ nursery: [MIRIAM.id] });
    show({ ...SAM, role: 'admin' });

    expect(screen.getByText('Always')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^Add/ })).not.toBeInTheDocument();
  });
});

describe('PersonPanel — somebody who cannot work what the lists say', () => {
  it('offers no Add for somebody suspended, and still lets core take them off', () => {
    narrow({ nursery: [MIRIAM.id], 'sunday-school': [MIRIAM.id, SAM.id] });
    show({ ...SAM, active: false });

    expect(screen.queryByRole('button', { name: /^Add/ })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: /^Remove/ })).toBeInTheDocument();
    expect(screen.queryByText(/can take attendance at all other gatherings/)).not.toBeInTheDocument();
    expect(screen.getByText(/can’t take attendance at any gathering/)).toBeInTheDocument();
  });

  it('does not say a suspended admin is always on', () => {
    narrow({ nursery: [MIRIAM.id, SAM.id] });
    show({ ...SAM, role: 'admin', active: false });

    expect(screen.queryByText('Always')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: /^Remove/ })).toBeInTheDocument();
  });

  it('does not say a viewer can work the gatherings nobody limited', () => {
    narrow({ nursery: [MIRIAM.id] });
    show({ ...SAM, role: 'viewer' });

    expect(screen.queryByText(/can take attendance at all other gatherings/)).not.toBeInTheDocument();
    expect(screen.getByText(/is a viewer/)).toBeInTheDocument();
  });

  it('says so for a viewer and somebody suspended when nothing is limited too', () => {
    show({ ...SAM, active: false });

    expect(screen.queryByText(/everyone on the team can take attendance/)).not.toBeInTheDocument();
    expect(screen.getByText(/can’t take attendance at any gathering/)).toBeInTheDocument();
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

  it('names who asked, for a gathering this person could act on', () => {
    narrow({ nursery: [MIRIAM.id, SAM.id] });
    subscribeChainRequests.mockImplementation(
      (_chain: string, next: (requests: AccessRequest[]) => void) => {
        // The name on the ask is what the asker's own browser wrote.
        next([{ ...ask, name: 'Ruth Kim' }]);
        return () => {};
      },
    );
    show(SAM, [MIRIAM, SAM, makeUser({ id: ask.uid, displayName: 'Jo Smith' })]);

    expect(screen.getByText(/Jo Smith · Nursery/)).toBeInTheDocument();
  });

  it('leaves out one somebody has already answered', () => {
    narrow({ nursery: [MIRIAM.id, SAM.id] });
    subscribeChainRequests.mockImplementation(
      (_chain: string, next: (requests: AccessRequest[]) => void) => {
        next([{ ...ask, clearedBy: MIRIAM.id, clearedAt: new Date('2026-09-04T19:00:00Z') }]);
        return () => {};
      },
    );
    show(SAM);

    expect(screen.queryByText(/Jo Smith/)).not.toBeInTheDocument();
    expect(screen.queryByText('Asked to be added this week')).not.toBeInTheDocument();
  });

  it('leaves out one whose asker has been added by another route', () => {
    narrow({ nursery: [MIRIAM.id, SAM.id, ask.uid] });
    subscribeChainRequests.mockImplementation(
      (_chain: string, next: (requests: AccessRequest[]) => void) => {
        next([ask]);
        return () => {};
      },
    );
    show(SAM);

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

  it('leaves out somebody else’s ask on a gathering this person is not on', () => {
    narrow({ nursery: [MIRIAM.id], 'sunday-school': [MIRIAM.id, SAM.id] });
    asksOn([ask]);
    show(SAM);

    expect(screen.queryByText(/Jo Smith/)).not.toBeInTheDocument();
  });

  it('shows what they asked for themselves, which is a gathering they are not on', () => {
    narrow({ nursery: [MIRIAM.id] });
    asksOn([samsAsk]);
    show(SAM);

    expect(screen.getByText(/Sam Whitfield · Nursery/)).toBeInTheDocument();
  });

  it('answers their ask when it adds them, so the roster stops saying they are asking', async () => {
    narrow({ nursery: [MIRIAM.id] });
    asksOn([samsAsk]);
    const user = show(SAM);

    await user.click(screen.getByRole('button', { name: /^Add/ }));

    await waitFor(() =>
      expect(markAskAdded).toHaveBeenCalledWith('nursery', SAM.id, MIRIAM.id),
    );
  });

  it('clears nothing when they had not asked', async () => {
    narrow({ nursery: [MIRIAM.id] });
    const user = show(SAM);

    await user.click(screen.getByRole('button', { name: /^Add/ }));

    expect(await screen.findByText('Sam Whitfield added to Nursery')).toBeInTheDocument();
    expect(markAskAdded).not.toHaveBeenCalled();
  });

  it('does not go on listing the ask of somebody who is on it now', () => {
    narrow({ nursery: [MIRIAM.id, SAM.id] });
    asksOn([samsAsk]);
    show(SAM);

    expect(screen.queryByText(/Sam Whitfield · Nursery/)).not.toBeInTheDocument();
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
