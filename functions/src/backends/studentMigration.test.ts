/**
 * Moving a membership: what lands on the two documents, and how many trips to
 * the database it takes — this runs inside a roster read, once per student
 * whose backend merged them.
 */
import { describe, expect, it } from 'vitest';
import { FakeFirestore } from '../testing/fakeFirestore.js';
import { migrateStudentMemberships } from './studentMigration.js';

describe('migrateStudentMemberships', () => {
  it('moves a prefixed membership in one read of the pair and one commit', async () => {
    const db = new FakeFirestore();
    db.seed('students/a32_old', { status: 'active', createdAt: 1, addedToRosterAt: 2 });

    let inFlight = 0;
    let peak = 0;
    let commits = 0;
    const watched = {
      doc: (path: string) => {
        const ref = db.doc(path);
        return {
          ...ref,
          get: async () => {
            inFlight += 1;
            peak = Math.max(peak, inFlight);
            await new Promise((resolve) => setTimeout(resolve, 0));
            inFlight -= 1;
            return ref.get();
          },
        };
      },
      batch: () => {
        commits += 1;
        return db.batch();
      },
    };

    const moved = await migrateStudentMemberships(watched as unknown as FakeFirestore, 'a32_old', {
      backendId: 'a32',
      personId: 'new',
    });

    expect(moved).toEqual({ studentId: 'a32_new' });
    expect(db.get('students/a32_new')).toEqual({
      upstreamBackend: 'a32',
      upstreamPersonId: 'new',
      status: 'active',
      upstreamRecordMissing: false,
      mergedFromStudentId: 'a32_old',
      createdAt: 1,
      addedToRosterAt: 2,
    });
    expect(db.get('students/a32_old')).toMatchObject({
      status: 'inactive',
      mergedIntoStudentId: 'a32_new',
    });
    expect(peak).toBe(2);
    expect(commits).toBe(1);
  });

  it('leaves the keeper’s own dates alone when it was already on the roster', async () => {
    const db = new FakeFirestore();
    db.seed('students/a32_old', { status: 'active', createdAt: 1 });
    db.seed('students/a32_new', { status: 'inactive', createdAt: 9 });

    await migrateStudentMemberships(db, 'a32_old', { backendId: 'a32', personId: 'new' });

    expect(db.get('students/a32_new')).toMatchObject({ status: 'active', createdAt: 9 });
  });
});
