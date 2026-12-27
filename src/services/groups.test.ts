/** What each act on a group writes, and which of them only the server may make. */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  createGroup,
  deleteGroup,
  renameGroup,
  setAdmin,
  setRoleIn,
  subscribeGroups,
} from '@/services/groups';
import type { Group } from '@/types';

const sdk = vi.hoisted(() => ({
  setDoc: vi.fn(async () => {}),
  updateDoc: vi.fn(async () => {}),
  onSnapshot: vi.fn(),
}));
const server = vi.hoisted(() => ({
  setMembership: vi.fn(async () => {}),
  deleteGroup: vi.fn(async () => {}),
}));

vi.mock('@/lib/firebase', () => ({ db: {} }));
vi.mock('@/services/functions', () => server);
vi.mock('firebase/firestore', () => ({
  ...sdk,
  collection: (_db: unknown, path: string) => ({ path }),
  // One argument is a new document in a collection; two is a named one.
  doc: (source: { path?: string }, path?: string) =>
    path === undefined ? { id: 'new-id', path: `${source.path}/new-id` } : { path },
  serverTimestamp: () => 'server-timestamp',
}));

beforeEach(() => vi.clearAllMocks());

describe('groups', () => {
  it('are read by name, with an id standing in for a name that is missing', () => {
    let held = new Map<string, Group>();
    sdk.onSnapshot.mockImplementation((_source: unknown, next: (snapshot: unknown) => void) => {
      next({
        docs: [
          { id: 'youth', data: () => ({ name: 'Youth team' }) },
          { id: 'odd', data: () => ({}) },
        ],
      });
      return () => {};
    });
    subscribeGroups((groups) => (held = groups));

    expect([...held.values()]).toEqual([
      { id: 'youth', name: 'Youth team' },
      { id: 'odd', name: 'odd' },
    ]);
  });

  it('are made and renamed without the spaces a phone leaves on the end', async () => {
    await expect(createGroup('  Nursery team ', 'uid-miriam')).resolves.toBe('new-id');
    await renameGroup('youth', ' Youth ', 'uid-miriam');

    const stamp = { updatedAt: 'server-timestamp', updatedBy: 'uid-miriam' };
    expect(sdk.setDoc).toHaveBeenCalledWith(
      { id: 'new-id', path: 'groups/new-id' },
      { name: 'Nursery team', ...stamp },
    );
    expect(sdk.updateDoc).toHaveBeenCalledWith({ path: 'groups/youth' }, { name: 'Youth', ...stamp });
  });

  it('leave who is in one, and deleting one, to the server', async () => {
    await setRoleIn('uid-sam', 'youth', 'counselor');
    await setRoleIn('uid-sam', 'youth', null);
    await setAdmin('uid-sam', true);
    await setAdmin('uid-sam', false);
    await deleteGroup('youth');

    expect(server.setMembership.mock.calls).toEqual([
      [{ uid: 'uid-sam', place: 'youth', role: 'counselor' }],
      [{ uid: 'uid-sam', place: 'youth', role: null }],
      [{ uid: 'uid-sam', place: 'admins', role: 'admin' }],
      [{ uid: 'uid-sam', place: 'admins', role: null }],
    ]);
    expect(server.deleteGroup).toHaveBeenCalledWith({ group: 'youth' });
    expect(sdk.setDoc).not.toHaveBeenCalled();
    expect(sdk.updateDoc).not.toHaveBeenCalled();
  });
});
