/**
 * The groups, asked as each reader: who is drawn in one, as what, and who may
 * put people in it, make one, rename it or delete it.
 */
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ToastProvider } from '@/context/ToastProvider';
import { GroupBoxes } from '@/features/team/GroupBoxes';
import { AddToGroupCard, ManageGroupCard, NewGroupCard } from '@/features/team/GroupCards';
import type { OpenCard } from '@/features/team/openCard';
import { CHURCH_WIDE } from '@/lib/eventAccess';
import { render, screen, within } from '@/test/rtl';
import type { Role, UserProfile } from '@/types';
import { holding, makeUser } from '../../../tests/factories';

const useAuth = vi.hoisted(() => vi.fn());
const setRoleIn = vi.hoisted(() => vi.fn());
const createGroup = vi.hoisted(() => vi.fn());
const renameGroup = vi.hoisted(() => vi.fn());
const deleteGroup = vi.hoisted(() => vi.fn());
const data = vi.hoisted(
  () => ({ events: [], series: [], access: new Map(), groups: new Map() }) as {
    events: unknown[];
    series: { id: string; title: string }[];
    access: Map<string, { id: string; groups: string[] }>;
    groups: Map<string, { id: string; name: string }>;
  },
);

vi.mock('@/context/authContext', () => ({
  useAuth,
  useChurchLeader: () => {
    const { profile } = useAuth() as { profile: UserProfile };
    return profile.role === 'admin' || profile.memberOf.core.includes('church-wide');
  },
}));
vi.mock('@/lib/firebase', () => ({ db: {} }));
vi.mock('@/context/dataContext', () => ({ useData: () => data }));
vi.mock('@/services/groups', () => ({
  setRoleIn,
  setAdmin: vi.fn(),
  createGroup,
  renameGroup,
  deleteGroup,
  GROUP_NAME_MAX: 60,
}));

const SEEN = new Date('2026-12-20T12:00:00Z');
const person = (id: string, displayName: string, role: Exclude<Role, 'admin'>, ...places: string[]) =>
  makeUser({ id, displayName, role, lastSeenAt: SEEN, memberOf: holding(role, ...places) });

const ADA = makeUser({ id: 'ada', displayName: 'Ada Admin', role: 'admin', lastSeenAt: SEEN, memberOf: holding('counselor') });
/** Leads the whole church. */
const RUTH = person('ruth', 'Ruth Kim', 'core', CHURCH_WIDE);
/** Leads the youth team and nothing else. */
const MIRIAM = person('miriam', 'Miriam Achebe', 'core', 'youth');
const SAM = person('sam', 'Sam Okafor', 'counselor', 'youth');
const VIV = person('viv', 'Viv Tan', 'viewer', 'nursery');
const JO = person('jo', 'Jo Whitfield', 'counselor');
const TEAM = [ADA, RUTH, MIRIAM, SAM, VIV, JO];

const onOpen = vi.fn();

function draw(reader: UserProfile, members: readonly UserProfile[] = TEAM, columns = 2) {
  useAuth.mockReturnValue({
    profile: reader,
    can: (needed: Role) => needed !== 'admin' || reader.role === 'admin',
  });
  const boxes = (team: readonly UserProfile[]) => (
    <ToastProvider>
      <GroupBoxes members={team} columns={columns} open={null} onOpen={onOpen} />
    </ToastProvider>
  );
  const { rerender } = render(boxes(members));
  return (team: readonly UserProfile[]) => rerender(boxes(team));
}

const box = (group: string) =>
  within(screen.getByRole('heading', { level: 2, name: new RegExp(`^${group}`) }).closest('section')!);
const peopleIn = (group: string) =>
  box(group)
    .queryAllByRole('listitem')
    .map((row) => row.textContent);
const groups = () =>
  screen.getAllByRole('heading', { level: 2 }).map((heading) => heading.firstChild!.textContent);

beforeEach(() => {
  vi.clearAllMocks();
  data.series = [
    { id: 'friday', title: 'Friday Fellowship' },
    { id: 'camp', title: 'Camp' },
  ];
  data.groups = new Map([
    ['youth', { id: 'youth', name: 'Youth team' }],
    ['nursery', { id: 'nursery', name: 'Nursery team' }],
    ['crew', { id: 'crew', name: 'Crew' }],
  ]);
  data.access = new Map([
    ['friday', { id: 'friday', groups: ['youth'] }],
    ['camp', { id: 'camp', groups: ['youth', 'nursery'] }],
  ]);
  for (const write of [setRoleIn, renameGroup, deleteGroup]) write.mockResolvedValue(undefined);
  createGroup.mockResolvedValue('new-group');
});

describe('GroupBoxes', () => {
  it('draws every group with everybody in it, leaders first', () => {
    draw(RUTH, [...TEAM, person('ben', 'Ben Ortiz', 'counselor', 'youth')]);

    expect(peopleIn('Youth team')).toEqual(['Miriam Achebe', 'Ben Ortiz', 'Sam Okafor']);
    expect(box('Youth team').getAllByRole('heading', { level: 3 }).map((one) => one.textContent)).toEqual([
      'Leader',
      'Counselors',
    ]);
    expect(box('Crew').getByText('Nobody is in this group yet.')).toBeInTheDocument();
  });

  it('has Church-wide first, then the rest by name', () => {
    draw(RUTH, TEAM, 1);

    expect(groups()).toEqual(['Church-wide', 'Crew', 'Nursery team', 'Youth team']);
  });

  it('puts admins in Church-wide, which covers no more than they do', () => {
    draw(RUTH);

    expect(peopleIn('Church-wide')).toEqual(['Ada Admin', 'Ruth Kim(you)']);
    expect(box('Church-wide').getByRole('heading', { name: 'Admin' })).toBeInTheDocument();
  });

  it('says which events each is on', () => {
    data.access.set('long-gone', { id: 'long-gone', groups: ['nursery'] });
    draw(RUTH);

    expect(box('Church-wide').getByText('on every event')).toBeInTheDocument();
    expect(box('Youth team').getByText('on Camp, Friday Fellowship')).toBeInTheDocument();
    // One the calendar has no name for is left off, not read out by its key.
    expect(box('Nursery team').getByText('on Camp')).toBeInTheDocument();
    expect(box('Crew').getByText('on no event yet')).toBeInTheDocument();
  });

  it('says what else somebody is in, and who has never signed in', () => {
    const lee = makeUser({
      id: 'lee',
      displayName: 'Lee Park',
      lastSeenAt: null,
      memberOf: { ...holding('counselor', 'youth'), core: ['nursery'] },
    });
    draw(RUTH, [RUTH, lee]);

    expect(peopleIn('Youth team')).toEqual(['Lee Parknever signed inalso Nursery team']);
    expect(peopleIn('Nursery team')).toEqual(['Lee Parknever signed inalso Youth team']);
  });

  it('leaves out somebody whose access has ended', () => {
    draw(RUTH, [RUTH, MIRIAM, { ...SAM, active: false }]);

    expect(peopleIn('Youth team')).toEqual(['Miriam Achebe']);
  });

  it('opens a person from the box they were pressed in', async () => {
    draw(RUTH);
    await userEvent.setup().click(box('Youth team').getByRole('button', { name: 'Sam Okafor' }));

    expect(onOpen).toHaveBeenCalledWith({ kind: 'person', id: 'sam', anchor: 'in-youth-sam' });
  });

  it('gives a group of more than ten the whole width, and moves nothing until the screen is left', () => {
    const many = (count: number) =>
      Array.from({ length: count }, (_, at) => person(`v${at}`, `Volunteer ${at}`, 'counselor', 'crew'));
    const redraw = draw(RUTH, [RUTH, ...many(10)]);
    expect(groups()).toEqual(['Church-wide', 'Nursery team', 'Youth team', 'Crew']);

    // An eleventh, added while they are looking at it, moves nothing.
    redraw([RUTH, ...many(11)]);
    expect(document.querySelector('.flex-1 #group-crew')).not.toBeNull();
    expect(groups()).toEqual(['Church-wide', 'Nursery team', 'Youth team', 'Crew']);
  });

  it('puts the next box in the shorter column when its own turn is well past it', () => {
    const some = (group: string, count: number) =>
      Array.from({ length: count }, (_, at) => person(`${group}${at}`, `V ${group}${at}`, 'counselor', group));
    // Church-wide is one, and Crew beside it is nine: Nursery's turn is under
    // Church-wide, and Youth team's would be under Crew.
    draw(RUTH, [RUTH, ...some('crew', 9)]);

    expect(groups()).toEqual(['Church-wide', 'Nursery team', 'Youth team', 'Crew']);
  });

  it('draws that wide one under the others', () => {
    draw(RUTH, [
      RUTH,
      ...Array.from({ length: 11 }, (_, at) => person(`v${at}`, `Volunteer ${at}`, 'counselor', 'crew')),
    ]);

    expect(groups()).toEqual(['Church-wide', 'Youth team', 'Nursery team', 'Crew']);
  });
});

describe('GroupBoxes — what each reader is offered', () => {
  const offered = (group: string) =>
    box(group)
      .queryAllByRole('button', { name: /^(Add someone|Rename)/ })
      .map((one) => one.getAttribute('aria-label'));

  it('is everything for a Church-wide leader, except to rename or delete Church-wide', () => {
    draw(RUTH);

    expect(offered('Church-wide')).toEqual(['Add someone to Church-wide']);
    expect(offered('Youth team')).toEqual([
      'Add someone to Youth team',
      'Rename or delete Youth team',
    ]);
  });

  it('is their own group for whoever leads one, or helps in it', () => {
    draw(MIRIAM);
    // Not the group itself: that is shared by every event it is on.
    expect(offered('Youth team')).toEqual(['Add someone to Youth team']);
    expect(offered('Nursery team')).toEqual([]);
  });

  it('is the same for a counselor, who may add the volunteer at the door', () => {
    draw(SAM);
    expect(offered('Youth team')).toEqual(['Add someone to Youth team']);
    expect(offered('Church-wide')).toEqual([]);
  });

  it('is nothing for a viewer', () => {
    draw(VIV);
    expect(screen.queryByRole('button', { name: /^(Add someone|Rename)/ })).not.toBeInTheDocument();
  });
});

describe('the cards a group opens', () => {
  const onClose = vi.fn();
  const onMade = vi.fn();
  const onInvite = vi.fn();

  function open(card: OpenCard['kind'], reader = RUTH) {
    useAuth.mockReturnValue({ profile: reader, can: () => true });
    const shared = { anchor: 'somewhere', onClose };
    render(
      <ToastProvider>
        {card === 'new' ? <NewGroupCard {...shared} onMade={onMade} /> : null}
        {card === 'manage' ? <ManageGroupCard {...shared} id="youth" /> : null}
        {card === 'add' ? (
          <AddToGroupCard {...shared} id="youth" members={TEAM} onInvite={onInvite} />
        ) : null}
      </ToastProvider>,
    );
    return userEvent.setup();
  }

  it('finds somebody who is not in it, says where they are, and adds them as what they are', async () => {
    const user = open('add');
    const field = screen.getByLabelText('Add someone to Youth team');
    expect(field).toHaveFocus();

    await user.type(field, 'sam');
    expect(screen.getByText(/Nobody else on the team matches/)).toBeInTheDocument();

    // Somebody who only ever looks goes in as somebody who looks.
    await user.clear(field);
    await user.type(field, 'viv');
    await user.click(screen.getByRole('button', { name: /Viv Tan.*in Nursery team.*Add as Viewer/ }));
    expect(setRoleIn).toHaveBeenCalledWith('viv', 'youth', 'viewer');
    // Still open and empty, for the next one.
    expect(field).toHaveValue('');
    expect(onClose).not.toHaveBeenCalled();
  });

  it('makes a group, and hands it over for people to be put in', async () => {
    const user = open('new');
    await user.type(screen.getByLabelText('Group name'), 'Camp team');
    await user.click(screen.getByRole('button', { name: 'Create' }));

    expect(createGroup).toHaveBeenCalledWith('Camp team', 'ruth');
    expect(onMade).toHaveBeenCalledWith('new-group');
  });

  it('says so when a group could not be made, and keeps what was typed', async () => {
    createGroup.mockRejectedValue(new Error('offline'));
    const user = open('new');
    await user.type(screen.getByLabelText('Group name'), 'Camp team');
    await user.click(screen.getByRole('button', { name: 'Create' }));

    expect(await screen.findByRole('status')).not.toBeEmptyDOMElement();
    expect(screen.getByLabelText('Group name')).toHaveValue('Camp team');
    expect(onMade).not.toHaveBeenCalled();
  });

  it('renames one, once there is another name to give it', async () => {
    const user = open('manage');
    const field = screen.getByLabelText('Group name');
    expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled();
    await user.clear(field);
    await user.type(field, 'Teens');
    await user.click(screen.getByRole('button', { name: 'Save' }));

    expect(renameGroup).toHaveBeenCalledWith('youth', 'Teens', 'ruth');
    expect(onClose).toHaveBeenCalled();
  });

  it('asks before deleting one, and says how many events it is on', async () => {
    const user = open('manage');
    await user.click(screen.getByRole('button', { name: 'Delete group' }));

    expect(deleteGroup).not.toHaveBeenCalled();
    expect(screen.getByRole('alert')).toHaveTextContent(/2 events/);
    await user.click(screen.getByRole('button', { name: 'Yes, delete' }));
    expect(deleteGroup).toHaveBeenCalledWith('youth');
  });
});
