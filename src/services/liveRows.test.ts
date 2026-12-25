import type { DocumentData, QueryDocumentSnapshot, QuerySnapshot } from 'firebase/firestore';
import { describe, expect, it, vi } from 'vitest';
import { liveRows } from './liveRows';

interface Stored {
  id: string;
  name: string;
  pending?: boolean;
}

/** A query snapshot, down to the parts the mapper reads. */
function snapshotOf(documents: Stored[], changed: string[]) {
  const docChanges = vi.fn(() => changed.map((id) => ({ doc: { id } })));
  return {
    docChanges,
    snapshot: {
      docs: documents.map((stored) => ({
        id: stored.id,
        data: () => ({ name: stored.name }),
        metadata: { hasPendingWrites: stored.pending === true, fromCache: false },
      })),
      docChanges,
    } as unknown as QuerySnapshot<DocumentData>,
  };
}

const convert = (document: QueryDocumentSnapshot<DocumentData>) => ({
  id: document.id,
  name: document.data().name as string,
});

describe('liveRows', () => {
  it('converts one document when one document changed', () => {
    const converter = vi.fn(convert);
    const toRows = liveRows(converter);
    const room = Array.from({ length: 300 }, (_, i) => ({ id: `s${i}`, name: `Name ${i}` }));

    const first = toRows(snapshotOf(room, room.map((row) => row.id)).snapshot);
    expect(converter).toHaveBeenCalledTimes(300);

    converter.mockClear();
    const moved = room.map((row) => (row.id === 's7' ? { ...row, name: 'Renamed' } : row));
    const second = toRows(snapshotOf(moved, ['s7']).snapshot);

    expect(converter).toHaveBeenCalledTimes(1);
    expect(second.map((row) => row.name)).toEqual(moved.map((row) => row.name));
    // The rows that did not move are the same objects, in a new array.
    expect(second).not.toBe(first);
    expect(second[7]).not.toBe(first[7]);
    expect(second.filter((row, i) => row === first[i])).toHaveLength(299);
  });

  it('does not ask for the changes when it holds nothing', () => {
    const toRows = liveRows(convert);
    const { snapshot, docChanges } = snapshotOf([{ id: 'a', name: 'A' }], ['a']);

    toRows(snapshot);

    expect(docChanges).not.toHaveBeenCalled();
  });

  it('follows the order, the arrivals and the departures of the snapshot', () => {
    const toRows = liveRows(convert);
    toRows(
      snapshotOf(
        [
          { id: 'a', name: 'A' },
          { id: 'b', name: 'B' },
          { id: 'c', name: 'C' },
        ],
        ['a', 'b', 'c'],
      ).snapshot,
    );

    const rows = toRows(
      snapshotOf(
        [
          { id: 'd', name: 'D' },
          { id: 'c', name: 'C' },
          { id: 'a', name: 'A' },
        ],
        ['b', 'd'],
      ).snapshot,
    );

    expect(rows.map((row) => row.id)).toEqual(['d', 'c', 'a']);
  });

  it('reads a document afresh when it comes back after leaving', () => {
    const toRows = liveRows(convert);
    toRows(snapshotOf([{ id: 'a', name: 'Old' }, { id: 'b', name: 'B' }], ['a', 'b']).snapshot);
    toRows(snapshotOf([{ id: 'b', name: 'B' }], ['a']).snapshot);

    const rows = toRows(
      snapshotOf([{ id: 'a', name: 'New' }, { id: 'b', name: 'B' }], ['a']).snapshot,
    );

    expect(rows[0]).toEqual({ id: 'a', name: 'New' });
  });

  it('never holds a row whose write is pending, on either side of it', () => {
    const converter = vi.fn(convert);
    const toRows = liveRows(converter);
    const other = { id: 'b', name: 'B' };

    toRows(snapshotOf([{ id: 'a', name: 'A' }, other], ['a', 'b']).snapshot);
    converter.mockClear();

    // Pending with no change named: the held row was read from a settled one.
    toRows(snapshotOf([{ id: 'a', name: 'A', pending: true }, other], []).snapshot);
    toRows(snapshotOf([{ id: 'a', name: 'A', pending: true }, other], []).snapshot);
    // And acknowledged, which `docChanges` does not name either.
    toRows(snapshotOf([{ id: 'a', name: 'A' }, other], []).snapshot);

    expect(converter.mock.calls.map(([document]) => document.id)).toEqual(['a', 'a', 'a']);
  });
});
