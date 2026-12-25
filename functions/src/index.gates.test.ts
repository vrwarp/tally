/**
 * The gates on the callables, driven through the callables themselves.
 *
 * The Admin SDK skips the security rules, so for everything a client asks a
 * server to do these checks are the only ones there are. The modules behind
 * them are tested on their own and know nothing about who is asking; this file
 * holds the wiring in `index.ts` to the same answers the rules give.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { FakeFirestore } from './testing/fakeFirestore.js';

const held = vi.hoisted(() => ({ db: null as unknown, registry: null as unknown }));

vi.mock('firebase-admin/app', () => ({ initializeApp: () => ({}) }));
vi.mock('firebase-admin/firestore', async (original) => ({
  ...(await original<typeof import('firebase-admin/firestore')>()),
  getFirestore: () => held.db,
}));
vi.mock('./backends/registry.js', async (original) => ({
  ...(await original<typeof import('./backends/registry.js')>()),
  createRegistry: async () => held.registry,
}));

const callables = await import('./index.js');

let db: FakeFirestore;
let people = 0;

/** A fresh uid each time: roles are remembered for ten seconds per uid. */
function person(role: string, active = true): string {
  const uid = `${role}-${(people += 1)}`;
  db.seed(`users/${uid}`, { role, active });
  return uid;
}

function call(name: keyof typeof callables, uid: string, data: unknown, token = {}): Promise<unknown> {
  const callable = callables[name] as unknown as {
    run: (request: unknown) => Promise<unknown>;
  };
  // `async`, so a refusal is a rejection whichever way it was thrown.
  return (async () => callable.run({ data, auth: { uid, token } }))();
}

function refusedAs(code: string): unknown {
  return expect.objectContaining({ details: expect.objectContaining({ code }) });
}

beforeEach(() => {
  db = new FakeFirestore();
  held.db = db;
  held.registry = null;
});

describe('importCheckInsEvent', () => {
  const importHistory = vi.fn();

  beforeEach(() => {
    importHistory.mockResolvedValue({ status: 'ok' });
    held.registry = {
      get: (id: string) => (id === 'pco' ? null : { displayName: 'Attendees', importHistory }),
      configErrorOf: () => null,
    };
  });

  it('refuses an Attendees import into a narrowed gathering the caller is not on', async () => {
    db.seed('eventAccess/a32-meet-youth', { restricted: true, members: ['somebody-else'] });

    await expect(
      call('importCheckInsEvent', person('core'), { pcoEventId: 'youth', backendId: 'a32' }),
    ).rejects.toEqual(refusedAs('auth.notOnGathering'));
    expect(importHistory).not.toHaveBeenCalled();
  });

  it('lets somebody on that gathering import into it', async () => {
    const uid = person('core');
    db.seed('eventAccess/a32-meet-youth', { restricted: true, members: [uid] });

    await call('importCheckInsEvent', uid, { pcoEventId: 'youth', backendId: 'a32' });
    expect(importHistory).toHaveBeenCalledOnce();
  });
});

describe('deleteEvents', () => {
  it('will not take one check-in out of a narrowed gathering by its path', async () => {
    db.seed('events/nursery', { title: 'Nursery', seriesId: null, recurrenceRootId: null });
    db.seed('eventAccess/nursery', { restricted: true, members: ['somebody-else'] });
    db.seed('events/nursery/attendance/child', { studentId: 'child', seriesId: null });
    const uid = person('core');

    for (const preview of [true, false]) {
      await expect(
        call('deleteEvents', uid, { scope: 'event', eventId: 'nursery/attendance/child', preview }),
      ).rejects.toMatchObject({ code: 'invalid-argument' });
    }
    expect(db.get('events/nursery/attendance/child')).toBeDefined();
  });
});
