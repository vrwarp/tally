/**
 * The gates on the callables, driven through the callables themselves.
 *
 * The Admin SDK skips the security rules, so for everything a client asks a
 * server to do these checks are the only ones there are. The modules behind
 * them are tested on their own and know nothing about who is asking; this file
 * holds the wiring in `index.ts` to the same answers the rules give.
 */
import { Timestamp } from 'firebase-admin/firestore';
import type * as AdminFirestore from 'firebase-admin/firestore';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type * as Registry from './backends/registry.js';
import { FakeFirestore } from './testing/fakeFirestore.js';

const held = vi.hoisted(() => ({ db: null as unknown, registry: null as unknown }));

vi.mock('firebase-admin/app', () => ({ initializeApp: () => ({}) }));
vi.mock('firebase-admin/firestore', async (original) => ({
  ...(await original<typeof AdminFirestore>()),
  getFirestore: () => held.db,
}));
vi.mock('./backends/registry.js', async (original) => ({
  ...(await original<typeof Registry>()),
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

describe('getStudentAttendance', () => {
  /** Enough of a collection-group query to page one student's nights. */
  function serveHistory(nights: { eventId: string; at: number }[]): void {
    const docs = nights.map(({ eventId, at }) => ({
      id: 'child',
      ref: { path: `events/${eventId}/attendance/child`, parent: { parent: { id: eventId } } },
      data: () => ({ studentId: 'child', checkedInAt: Timestamp.fromMillis(at) }),
    }));
    const query = (from: number, size: number): unknown => ({
      where: () => query(from, size),
      orderBy: () => query(from, size),
      limit: (count: number) => query(from, count),
      startAfter: (_at: unknown, ref: { path: string }) =>
        query(docs.findIndex((entry) => entry.ref.path === ref.path) + 1, size),
      get: async () => {
        const page = docs.slice(from, from + size);
        return { empty: page.length === 0, docs: page };
      },
    });
    Object.assign(db, {
      collectionGroup: () => query(0, docs.length),
      // The events a page's rows sit on, asked for together.
      getAll: (...asked: { path?: string; get: () => Promise<unknown> }[]) =>
        Promise.all(asked.filter((entry) => entry.path !== undefined).map((ref) => ref.get())),
    });
  }

  it('pages every night a counselor may see, past the ones held back', async () => {
    db.seed('eventAccess/locked', { restricted: true, members: ['somebody-else'] });
    // The newest two are on a narrowed gathering, so the first page has to
    // read on, and fills partway through the last, short read.
    const nights = ['l1', 'l2', 'o1', 'o2', 'o3', 'o4', 'o5'].map((eventId, index) => {
      db.seed(`events/${eventId}`, { seriesId: eventId.startsWith('l') ? 'locked' : 'open' });
      return { eventId, at: 1_000 - index };
    });
    serveHistory(nights);
    const uid = person('counselor');

    const seen: string[] = [];
    let cursor: unknown = null;
    for (let page = 0; page < 5; page += 1) {
      const answer = (await call('getStudentAttendance', uid, {
        studentId: 'child',
        cursor,
        pageSize: 4,
      })) as { records: { eventId: string }[]; cursor: unknown; hasMore: boolean };
      seen.push(...answer.records.map((record) => record.eventId));
      if (!answer.hasMore) break;
      cursor = answer.cursor;
    }

    expect(seen).toEqual(['o1', 'o2', 'o3', 'o4', 'o5']);
  });

  it('does not hand back where a night held back is', async () => {
    db.seed('eventAccess/locked', { restricted: true, members: ['somebody-else'] });
    db.seed('events/o1', { seriesId: 'open' });
    db.seed('events/l1', { seriesId: 'locked' });
    serveHistory([
      { eventId: 'o1', at: 2 },
      { eventId: 'l1', at: 1 },
    ]);

    await expect(
      call('getStudentAttendance', person('counselor'), { studentId: 'child', cursor: null }),
    ).resolves.toMatchObject({ hasMore: false, cursor: null, withheld: ['locked'] });
  });
});

describe('materializeOccurrence', () => {
  const DAY = 86_400_000;
  let next: Date;

  beforeEach(() => {
    // The callable reads the calendar on the ministry's clock; so must this.
    process.env.TZ = 'America/Los_Angeles';
    // Last week at noon, weekly, so next week's is a night the rule describes.
    const startAt = new Date(Date.now() - 7 * DAY);
    startAt.setHours(12, 0, 0, 0);
    next = new Date(startAt);
    next.setDate(next.getDate() + 14);
    db.seed('events/friday', {
      title: 'Friday Fellowship',
      mode: 'recurring',
      seriesId: null,
      recurrenceRootId: null,
      recurrence: { frequency: 'weekly', interval: 1, weekdays: [startAt.getDay()] },
      status: 'scheduled',
      startAt,
      endAt: new Date(startAt.getTime() + 3_600_000),
      checkInOpensAt: startAt,
      checkInClosesAt: new Date(startAt.getTime() + 3_600_000),
    });
  });

  it('writes nothing for a viewer', async () => {
    await expect(
      call('materializeOccurrence', person('viewer'), { chain: 'friday', startAt: next.getTime() }),
    ).rejects.toEqual(refusedAs('auth.readOnly'));
    expect(db.writtenPaths('events/')).toEqual([]);
  });

  it('still brings the night into being for a counselor', async () => {
    await expect(
      call('materializeOccurrence', person('counselor'), {
        chain: 'friday',
        startAt: next.getTime(),
      }),
    ).resolves.toMatchObject({ created: true });
  });
});

describe('a kiosk session from before kiosks had identities', () => {
  it('is not the leader who paired it', async () => {
    db.seed('events/friday', { title: 'Friday Fellowship' });
    const uid = person('admin');

    await expect(
      call('deleteEvents', uid, { scope: 'event', eventId: 'friday' }, { kiosk: true }),
    ).rejects.toEqual(refusedAs('auth.coreOnly'));
    await expect(
      call('getStudentAttendance', uid, { studentId: 'child' }, { kiosk: true }),
    ).rejects.toEqual(refusedAs('auth.notActive'));
    expect(db.get('events/friday')).toBeDefined();

    // The same leader on their own phone is still themselves.
    await expect(
      call('deleteEvents', uid, { scope: 'event', eventId: 'friday' }),
    ).resolves.toMatchObject({ events: 1 });
  });

  it('can still ask for a code to pair again', async () => {
    await expect(
      call('startKioskPairing', person('admin'), undefined, { kiosk: true }),
    ).resolves.toMatchObject({ code: expect.any(String) });
  });
});
