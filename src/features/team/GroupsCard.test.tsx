/**
 * The groups card, asked as each reader: who may put people in a group, say what
 * they are there, and make, rename or delete the group itself.
 */
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ToastProvider } from '@/context/ToastProvider';
import { GroupsCard } from '@/features/team/GroupsCard';
import { CHURCH_WIDE } from '@/lib/eventAccess';
import { render, screen, within } from '@/test/rtl';
import type { Role, UserProfile } from '@/types';
import { holding, makeUser } from '../../../tests/factories';

const useAuth = vi.hoisted(() => vi.fn());
const setRoleIn = vi.hoisted(() => vi.fn());
const createGroup = vi.hoisted(() => vi.fn());
const renameGroup = vi.hoisted(() => vi.fn());
const deleteGroup = vi.hoisted(() => vi.fn());
const data = vi.hoisted(() => ({ events: [], series: [], access: new Map(), groups: new Map() }));

vi.mock('@/context/authContext', () => ({
  useAuth,
  useChurchLeader: () => {
    const { profile } = useAuth() as { profile: UserProfile };
    return profile.role === 'admin' || profile.memberOf.core.includes('church-wide');
  },
}));
vi.mock('@/lib/firebase', () => ({ db: {} }));
vi.mock('@/services/accessRequests', () => ({}));
vi.mock('@/context/dataContext', () => ({ useData: () => data }));
vi.mock('@/services/groups', () => ({
  setRoleIn,
  setAdmin: vi.fn(),
  createGroup,
  renameGroup,
  deleteGroup,
  GROUP_NAME_MAX: 60,
}));

const person = (id: string, displayName: string, role: Exclude<Role, 'admin'>, ...places: string[]) =>
  makeUser({ id, displayName, role, memberOf: holding(role, ...places) });

/** Leads the whole church. */
const RUTH = person('ruth', 'Ruth Kim', 'core', CHURCH_WIDE);
/** Leads the youth team and nothing else. */
const MIRIAM = person('miriam', 'Miriam Achebe', 'core', 'youth');
const SAM = person('sam', 'Sam Okafor', 'counselor', 'youth');
const VIV = person('viv', 'Viv Tan', 'viewer', 'nursery');
const JO = person('jo', 'Jo Whitfield', 'counselor');
const TEAM = [RUTH, MIRIAM, SAM, VIV, JO];

async function open(reader: UserProfile, group: string, members = TEAM) {
  useAuth.mockReturnValue({
    profile: reader,
    can: (needed: Role) => needed !== 'admin' || reader.role === 'admin',
  });
  const user = userEvent.setup();
  render(
    <ToastProvider>
      <GroupsCard members={members} />
    </ToastProvider>,
  );
  await user.click(screen.getByRole('button', { name: new RegExp(group) }));
  return user;
}

const peopleIn = (group: string) =>
  within(screen.getByRole('list', { name: `People in ${group}` }))
    .getAllByRole('listitem')
    .map((row) => row.textContent);

beforeEach(() => {
  vi.clearAllMocks();
  data.groups = new Map([
    ['nursery', { id: 'nursery', name: 'Nursery team' }],
    ['youth', { id: 'youth', name: 'Youth team' }],
  ]);
  data.access = new Map([
    ['friday', { id: 'friday', groups: ['youth'] }],
    ['camp', { id: 'camp', groups: ['youth', 'nursery'] }],
  ]);
  for (const write of [setRoleIn, renameGroup, deleteGroup]) write.mockResolvedValue(undefined);
  createGroup.mockResolvedValue('new-group');
});

describe('GroupsCard', () => {
  it('has Church-wide first, says it is on every event, and lets nobody delete it', async () => {
    await open(RUTH, 'Church-wide');

    const rows = screen.getAllByRole('button', { expanded: false });
    expect(rows.map((row) => row.textContent)).toEqual([
      expect.stringMatching(/Nursery team1 person$/),
      expect.stringMatching(/Youth team2 people$/),
    ]);
    expect(screen.getByRole('button', { expanded: true })).toHaveTextContent(
      /Church-wide1 person · on every event/i,
    );
    expect(screen.queryByRole('button', { name: 'Delete group' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Rename' })).not.toBeInTheDocument();
  });

  it('lets whoever leads a group say what each person in it is, but not themselves', async () => {
    const user = await open(MIRIAM, 'Youth team');

    await user.selectOptions(screen.getByLabelText('What Sam Okafor is here'), 'core');
    expect(setRoleIn).toHaveBeenLastCalledWith('sam', 'youth', 'core');
    await user.click(screen.getByRole('button', { name: 'Remove Sam Okafor' }));
    expect(setRoleIn).toHaveBeenLastCalledWith('sam', 'youth', null);

    expect(screen.queryByLabelText('What Miriam Achebe is here')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Remove Miriam Achebe' })).not.toBeInTheDocument();
  });

  it('shows that leader every other group, and nothing to change in it', async () => {
    await open(MIRIAM, 'Nursery team');

    expect(peopleIn('Nursery team')).toEqual(['Viv TanViewer']);
    expect(screen.queryByLabelText(/^Add someone to/)).not.toBeInTheDocument();
    // Nor the group itself, nor a new one: those are shared by every event.
    expect(screen.queryByRole('button', { name: 'Delete group' })).not.toBeInTheDocument();
    expect(screen.queryByLabelText('New group')).not.toBeInTheDocument();
  });

  it('lets a counselor add people to their group, and change nobody already in it', async () => {
    const user = await open(SAM, 'Youth team');
    expect(screen.queryByLabelText(/is here$/)).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^Remove/ })).not.toBeInTheDocument();

    await user.type(screen.getByRole('textbox'), 'jo');
    await user.click(screen.getByRole('button', { name: /Jo Whitfield/ }));

    expect(setRoleIn).toHaveBeenCalledWith('jo', 'youth', 'counselor');
  });

  it('adds somebody who only ever looks as somebody who looks', async () => {
    const user = await open(RUTH, 'Youth team');
    await user.type(screen.getByLabelText('Add someone to Youth team'), 'viv');
    await user.click(screen.getByRole('button', { name: /Viv Tan.*Add as Viewer/ }));

    expect(setRoleIn).toHaveBeenCalledWith('viv', 'youth', 'viewer');
  });

  it('says a suspended person is suspended, and does not count them', async () => {
    await open(RUTH, 'Youth team', [RUTH, MIRIAM, { ...SAM, active: false }]);

    expect(screen.getByRole('button', { expanded: true })).toHaveTextContent('1 person');
    expect(peopleIn('Youth team')[1]).toMatch(/^Sam OkaforSuspended/);
  });

  it('makes a group, and opens it for people to be put in', async () => {
    const user = await open(RUTH, 'Church-wide');
    createGroup.mockImplementation(async (name: string) => {
      data.groups = new Map([...data.groups, ['new-group', { id: 'new-group', name }]]);
      return 'new-group';
    });

    await user.type(screen.getByLabelText('New group'), 'Camp team');
    await user.click(screen.getByRole('button', { name: 'Create' }));

    expect(createGroup).toHaveBeenCalledWith('Camp team', 'ruth');
    expect(await screen.findByRole('button', { expanded: true })).toHaveTextContent('Camp team');
  });

  it('renames one', async () => {
    const user = await open(RUTH, 'Youth team');
    await user.click(screen.getByRole('button', { name: 'Rename' }));
    const field = screen.getByDisplayValue('Youth team');
    await user.clear(field);
    await user.type(field, 'Teens');
    await user.click(screen.getByRole('button', { name: 'Save' }));

    expect(renameGroup).toHaveBeenCalledWith('youth', 'Teens', 'ruth');
  });

  it('asks before deleting one, and says how many events it is on', async () => {
    const user = await open(RUTH, 'Youth team');
    await user.click(screen.getByRole('button', { name: 'Delete group' }));

    expect(deleteGroup).not.toHaveBeenCalled();
    expect(screen.getByRole('alert')).toHaveTextContent(/2 events/);
    await user.click(screen.getByRole('button', { name: 'Yes, delete' }));
    expect(deleteGroup).toHaveBeenCalledWith('youth');
  });
});
