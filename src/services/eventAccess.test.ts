/**
 * Which groups are on each event.
 *
 * Both writes are Firestore transforms, and that is the claim most worth
 * pinning. Two leaders plausibly hold this sheet at once; a rewrite of the
 * whole list would have whichever phone saved second undo the other, and
 * nobody would see it happen.
 *
 * Firestore is mocked at the SDK boundary; `firestore-tests` is where the rules
 * these writes have to satisfy are checked.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { addChainGroups, removeChainGroup, subscribeEventAccess } from '@/services/eventAccess';
import type { EventAccess } from '@/types';

const updateDoc = vi.hoisted(() => vi.fn<(...args: unknown[]) => Promise<void>>(async () => {}));
const setDoc = vi.hoisted(() => vi.fn<(...args: unknown[]) => Promise<void>>(async () => {}));
const onSnapshot = vi.hoisted(() => vi.fn(() => () => {}));

vi.mock('@/lib/firebase', () => ({ db: {} }));
vi.mock('firebase/firestore', () => ({
  Timestamp: class {},
  doc: (_db: unknown, path: string) => ({ path }),
  collection: (_db: unknown, path: string) => ({ path }),
  onSnapshot,
  serverTimestamp: () => 'server-timestamp',
  setDoc,
  updateDoc,
  arrayUnion: (...values: string[]) => ({ union: values }),
  arrayRemove: (...values: string[]) => ({ remove: values }),
}));

/** Runs the subscription and hands back the map it published. */
function published(docs: { id: string; data: Record<string, unknown> | undefined }[]) {
  let held = new Map<string, EventAccess>();
  subscribeEventAccess((next) => {
    held = next;
  });
  const [, onNext] = onSnapshot.mock.calls.at(-1) as unknown as [
    unknown,
    (snapshot: unknown) => void,
  ];
  onNext({ docs: docs.map((entry) => ({ id: entry.id, data: () => entry.data })) });
  return held;
}

beforeEach(() => {
  setDoc.mockClear();
  updateDoc.mockClear();
  onSnapshot.mockClear();
});

describe('reading the lists', () => {
  it('watches the whole collection rather than a query', () => {
    // The client has to know about an event it is *not* on in order to draw the
    // locked row, so "only mine" would be exactly the wrong selection.
    subscribeEventAccess(() => {});

    const [source] = onSnapshot.mock.calls.at(-1) as unknown as [{ path: string }];
    expect(source.path).toBe('eventAccess');
  });

  it('keys the map by chain, and keeps the groups in the order they were added', () => {
    const access = published([{ id: 'friday', data: { groups: ['youth', 'nursery'] } }]);

    expect([...access.keys()]).toEqual(['friday']);
    expect(access.get('friday')?.groups).toEqual(['youth', 'nursery']);
  });

  it('reads a list from before there were groups as having none', () => {
    // The people it named are on their own profiles since the changeover, and
    // reading the old field too would let somebody taken off since back in.
    const access = published([
      { id: 'friday', data: { restricted: true, members: ['uid-priya'], updatedBy: 7 } },
    ]);

    expect(access.get('friday')).toEqual({
      id: 'friday',
      chainKey: 'friday',
      groups: [],
      updatedAt: null,
      updatedBy: '',
    });
  });

  it('drops what is not a group’s id, and survives a missing document', () => {
    const access = published([
      { id: 'friday', data: { groups: ['youth', 42, null] } },
      { id: 'sunday', data: undefined },
    ]);

    expect(access.get('friday')?.groups).toEqual(['youth']);
    expect(access.get('sunday')?.groups).toEqual([]);
  });

  it('forwards a refused read to the caller', () => {
    const onError = vi.fn();
    subscribeEventAccess(() => {}, onError);

    expect((onSnapshot.mock.calls.at(-1) as unknown as unknown[])[2]).toBe(onError);
  });
});

describe('changing which groups are on it', () => {
  it('adds without rewriting the list, and starts one where there is none', async () => {
    await addChainGroups('friday', ['youth', 'nursery'], 'uid-miriam');

    expect(setDoc).toHaveBeenCalledWith(
      { path: 'eventAccess/friday' },
      {
        chainKey: 'friday',
        groups: { union: ['youth', 'nursery'] },
        updatedAt: 'server-timestamp',
        updatedBy: 'uid-miriam',
      },
      { merge: true },
    );
  });

  it('writes nothing for no groups, so an event nobody chose for has no list', async () => {
    await addChainGroups('friday', [], 'uid-miriam');

    expect(setDoc).not.toHaveBeenCalled();
  });

  it('takes one off without rewriting the rest', async () => {
    await removeChainGroup('friday', 'youth', 'uid-miriam');

    expect(updateDoc).toHaveBeenCalledWith(
      { path: 'eventAccess/friday' },
      { groups: { remove: ['youth'] }, updatedAt: 'server-timestamp', updatedBy: 'uid-miriam' },
    );
  });
});
