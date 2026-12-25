/**
 * What an entry point asks Firestore for, and how many times it waits.
 *
 * `index.ts` reaches for the raw Admin SDK handle, so these drive the real
 * handlers over a small double of that handle rather than `FakeFirestore`,
 * which deliberately offers neither `getAll` nor `collectionGroup`. It counts
 * round trips — one per `get`, one per `getAll` however many documents it
 * names — because that is the cost each of these handlers was changed to avoid.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

type Data = Record<string, unknown>;

interface FakeRef {
  id: string;
  path: string;
  parent: { parent: FakeRef | null };
  get(): Promise<FakeSnapshot>;
}

interface FakeSnapshot {
  id: string;
  exists: boolean;
  ref: FakeRef;
  data(): Data | undefined;
}

const store = vi.hoisted(() => ({
  documents: new Map<string, Record<string, unknown>>(),
  /** One entry per round trip, each naming the documents it asked for. */
  trips: [] as string[][],
  /** Every field a query or a `getAll` brought back. */
  fields: new Set<string>(),
}));

vi.mock('firebase-admin/app', () => ({ initializeApp: () => ({}) }));

vi.mock('firebase-admin/firestore', async (importActual) => {
  const actual = await importActual<object>();

  const refOf = (path: string): FakeRef => {
    const parts = path.split('/');
    return {
      id: parts[parts.length - 1]!,
      path,
      parent: { parent: parts.length > 2 ? refOf(parts.slice(0, -2).join('/')) : null },
      get: async () => {
        store.trips.push([path]);
        return snapshotOf(path);
      },
    };
  };
  const snapshotOf = (path: string): FakeSnapshot => ({
    id: refOf(path).id,
    exists: store.documents.has(path),
    ref: refOf(path),
    data: () => store.documents.get(path),
  });

  /** A snapshot holding only the fields asked for, and a note of what it carried. */
  const masked = (snapshot: FakeSnapshot, fields: string[] | undefined): FakeSnapshot => {
    const whole = snapshot.data();
    const data =
      whole && fields
        ? Object.fromEntries(Object.entries(whole).filter(([key]) => fields.includes(key)))
        : whole;
    for (const key of Object.keys(data ?? {})) store.fields.add(key);
    return { ...snapshot, data: () => data };
  };

  /** Just the queries `getStudentAttendance` makes: newest first, by cursor. */
  const attendance = (
    after: string | null,
    limit: number,
    since: number,
    fields?: string[],
  ) => ({
    where: (field: string, _op: string, value: { toMillis(): number }) =>
      attendance(after, limit, field === 'checkedInAt' ? value.toMillis() : since, fields),
    orderBy: () => attendance(after, limit, since, fields),
    startAfter: (_at: unknown, ref: FakeRef) => attendance(ref.path, limit, since, fields),
    limit: (count: number) => attendance(after, count, since, fields),
    select: (...only: string[]) => attendance(after, limit, since, only),
    get: async () => {
      const at = (path: string) =>
        (store.documents.get(path)!.checkedInAt as { toMillis(): number }).toMillis();
      const rows = [...store.documents.keys()]
        .filter((path) => path.includes('/attendance/') && at(path) >= since)
        .sort((a, b) => at(b) - at(a));
      const page = rows.slice(after === null ? 0 : rows.indexOf(after) + 1).slice(0, limit);
      store.trips.push(['attendance']);
      return { empty: page.length === 0, docs: page.map((path) => masked(snapshotOf(path), fields)) };
    },
  });

  const firestore = {
    doc: refOf,
    collectionGroup: () => attendance(null, Infinity, 0),
    getAll: async (...asked: Array<FakeRef | { fieldMask: string[] }>) => {
      const refs = asked.filter((entry): entry is FakeRef => 'path' in entry);
      const mask = asked.find((entry) => 'fieldMask' in entry)?.fieldMask;
      store.trips.push(refs.map((ref) => ref.path));
      return refs.map((ref) => masked(snapshotOf(ref.path), mask));
    },
  };
  return { ...actual, getFirestore: () => firestore };
});

const { Timestamp } = await import('firebase-admin/firestore');
const { getStudentAttendance } = await import('./index.js');

/** Every trip that touched a path under `prefix`. */
const tripsTo = (prefix: string) =>
  store.trips.filter((paths) => paths.some((path) => path.startsWith(prefix)));

beforeEach(() => {
  store.documents.clear();
  store.trips.length = 0;
  store.fields.clear();
});

describe('getStudentAttendance', () => {
  /** Newest first: night 0 is the latest, and every third one is restricted. */
  const NIGHTS = 50;
  const isNursery = (night: number) => night % 3 === 0;

  function seedHistory(uid: string, role: string): void {
    store.documents.set(`users/${uid}`, { active: true, role });
    store.documents.set('eventAccess/nursery', { restricted: true, members: ['somebody-else'] });
    for (let night = 0; night < NIGHTS; night += 1) {
      const eventId = `night-${night}`;
      store.documents.set(`events/${eventId}`, {
        title: 'A gathering',
        seriesId: isNursery(night) ? 'nursery' : 'friday',
      });
      store.documents.set(`events/${eventId}/attendance/kid`, {
        studentId: 'kid',
        // Forged on purpose: the event's own chain is the one that counts.
        seriesId: 'friday',
        checkedInAt: Timestamp.fromMillis(1_000_000 - night),
      });
    }
  }

  const ask = (uid: string, data: Data) =>
    getStudentAttendance.run({ auth: { uid, token: {} }, data } as never);

  it('looks a page of nights up in waves, not one after another', async () => {
    seedHistory('counselor', 'counselor');

    const page = await ask('counselor', { studentId: 'kid', pageSize: 20 });

    const open = [...Array(NIGHTS).keys()].filter((night) => !isNursery(night));
    expect(page.records!.map((record) => record.eventId)).toEqual(
      open.slice(0, 20).map((night) => `night-${night}`),
    );
    expect(page.withheld).toEqual(['nursery']);
    expect(page.hasMore).toBe(true);
    expect(page.cursor!.path).toBe(`events/night-${open[19]}/attendance/kid`);

    // The same events the row-at-a-time version read, each of them once, and
    // nothing past the row the page stopped on.
    expect(tripsTo('events/').flat()).toEqual(
      [...Array(open[19]! + 1).keys()].map((night) => `events/night-${night}`),
    );
    // Twenty-nine trips before.
    expect(tripsTo('events/').length).toBeLessThanOrEqual(5);
  });

  it('carries on from its own cursor without dropping or repeating a night', async () => {
    seedHistory('counselor', 'counselor');

    const seen: string[] = [];
    let cursor: { checkedInAt: number; path: string } | null | undefined = null;
    for (;;) {
      const page = await ask('counselor', { studentId: 'kid', pageSize: 7, cursor });
      seen.push(...page.records!.map((record) => record.eventId));
      if (page.records!.length === 0 || !page.hasMore) break;
      cursor = page.cursor;
    }

    expect(new Set(seen).size).toBe(seen.length);
    expect(seen).not.toContain('night-0');
    expect(seen.slice(0, 3)).toEqual(['night-1', 'night-2', 'night-4']);
  });

  it('fetches only what decides a chain when all it needs is which nights', async () => {
    seedHistory('counselor', 'counselor');

    const history = await ask('counselor', { studentId: 'kid', since: 0 });

    const open = [...Array(NIGHTS).keys()].filter((night) => !isNursery(night));
    expect(history).toEqual({
      eventIds: open.map((night) => `night-${night}`),
      withheld: ['nursery'],
    });
    // Not the register rows, and not the titles, places and times of a year.
    expect([...store.fields]).toEqual(['seriesId']);
    expect(tripsTo('events/')).toHaveLength(1);
  });

  it('looks up no events for an admin, who is on every gathering', async () => {
    seedHistory('admin', 'admin');

    const page = await ask('admin', { studentId: 'kid', pageSize: 20 });

    expect(page.records!.map((record) => record.eventId)).toEqual(
      [...Array(20).keys()].map((night) => `night-${night}`),
    );
    expect(page.withheld).toEqual([]);
    expect(tripsTo('events/')).toEqual([]);
    expect(tripsTo('eventAccess/')).toEqual([]);
  });
});
