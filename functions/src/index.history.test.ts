/**
 * What an entry point asks Firestore for, and how many times it waits.
 *
 * `index.ts` reaches for the raw Admin SDK handle, so these drive the real
 * handlers over a small double of that handle rather than `FakeFirestore`,
 * which deliberately offers neither `getAll` nor `collectionGroup`. It counts
 * round trips — one per `get`, one per `getAll` however many documents it
 * names — and waits, where requests in flight together are one wait, because
 * those are the costs each of these handlers was changed to avoid.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { FirestoreLike } from './firestore.js';

type Data = Record<string, unknown>;

interface FakeRef {
  id: string;
  path: string;
  parent: { parent: FakeRef | null };
  get(): Promise<FakeSnapshot>;
  create(value: Data): Promise<void>;
  set(value: Data): Promise<void>;
  delete(): Promise<void>;
}

interface FakeSnapshot {
  id: string;
  exists: boolean;
  ref: FakeRef;
  data(): Data | undefined;
}

import { holding } from './testing/people.js';

const store = vi.hoisted(() => ({
  documents: new Map<string, Record<string, unknown>>(),
  /** One entry per round trip, each naming the documents it asked for. */
  trips: [] as string[][],
  /** Every field a query or a `getAll` brought back. */
  fields: new Set<string>(),
  waits: 0,
  mintFails: false,
  inFlight: [] as Array<() => void>,
}));

/** Answers everything asked for together at once, and counts that as one wait. */
function answered(): Promise<void> {
  return new Promise((resolve) => {
    if (store.inFlight.push(resolve) > 1) return;
    setImmediate(() => {
      store.waits += 1;
      for (const answer of store.inFlight.splice(0)) answer();
    });
  });
}

vi.mock('firebase-admin/app', () => ({ initializeApp: () => ({}) }));

vi.mock('firebase-admin/auth', () => ({
  getAuth: () => ({
    createCustomToken: async (uid: string) => {
      await answered();
      if (store.mintFails) throw new Error('no permission to sign');
      return `token for ${uid}`;
    },
  }),
}));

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
        await answered();
        return snapshotOf(path);
      },
      create: async (value) => {
        await answered();
        store.documents.set(path, { ...value });
      },
      set: async (value) => {
        await answered();
        store.documents.set(path, { ...store.documents.get(path), ...value });
      },
      delete: async () => {
        await answered();
        store.documents.delete(path);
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
      await answered();
      return { empty: page.length === 0, docs: page.map((path) => masked(snapshotOf(path), fields)) };
    },
  });

  const firestore = {
    doc: refOf,
    collection: (name: string) => {
      const read = async (fields?: string[]) => {
        store.trips.push([name]);
        await answered();
        const inside = (path: string) =>
          path.startsWith(`${name}/`) && !path.slice(name.length + 1).includes('/');
        const rows = [...store.documents.keys()].filter(inside).map(snapshotOf);
        return { docs: rows.map((row) => masked(row, fields)) };
      };
      return {
        get: () => read(),
        select: (...fields: string[]) => ({ get: () => read(fields) }),
      };
    },
    collectionGroup: () => attendance(null, Infinity, 0),
    getAll: async (...asked: Array<FakeRef | { fieldMask: string[] }>) => {
      const refs = asked.filter((entry): entry is FakeRef => 'path' in entry);
      const mask = asked.find((entry) => 'fieldMask' in entry)?.fieldMask;
      store.trips.push(refs.map((ref) => ref.path));
      await answered();
      return refs.map((ref) => masked(snapshotOf(ref.path), mask));
    },
    /** Each read is a wait of its own, and so is the commit of one that wrote. */
    runTransaction: async <T>(update: (transaction: unknown) => Promise<T>): Promise<T> => {
      const writes: Array<() => void> = [];
      const answer = await update({
        get: (ref: FakeRef) => ref.get(),
        set: (ref: FakeRef, value: Data, options?: { merge?: boolean }) => {
          const held = () => (options?.merge ? store.documents.get(ref.path) : undefined);
          writes.push(() => store.documents.set(ref.path, { ...held(), ...value }));
        },
        delete: (ref: FakeRef) => writes.push(() => store.documents.delete(ref.path)),
      });
      if (writes.length > 0) {
        await answered();
        for (const write of writes) write();
      }
      return answer;
    },
  };
  return { ...actual, getFirestore: () => firestore };
});

const { getFirestore, Timestamp } = await import('firebase-admin/firestore');
const {
  claimKioskToken,
  createInvitationLink,
  getKioskEvents,
  getStudentAttendance,
  listPendingRegistrations,
  readInvitation,
  refreshInvitationLink,
} = await import('./index.js');
const { startPairing } = await import('./kiosk/pairing.js');
const { linkId, MAX_LIVE_LINKS, mintToken } = await import('./invitations.js');

/** Every trip that touched a path under `prefix`. */
const tripsTo = (prefix: string) =>
  store.trips.filter((paths) => paths.some((path) => path.startsWith(prefix)));

beforeEach(() => {
  store.documents.clear();
  store.trips.length = 0;
  store.fields.clear();
  store.waits = 0;
  store.mintFails = false;
});

afterEach(() => vi.unstubAllEnvs());

describe('getStudentAttendance', () => {
  /** Newest first: night 0 is the latest, and every third one is not theirs. */
  const NIGHTS = 50;
  const isNursery = (night: number) => night % 3 === 0;

  function seedHistory(uid: string, role: 'counselor' | 'admin'): void {
    store.documents.set(
      `users/${uid}`,
      role === 'admin'
        ? { active: true, role }
        : { active: true, ...holding(role, 'volunteers') },
    );
    store.documents.set('eventAccess/friday', { groups: ['volunteers'] });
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
    // Thirty trips before.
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

  it('offers the nights left in a short last batch once the page has filled', async () => {
    seedHistory('counselor', 'counselor');

    for (const pageSize of [4, 6, 7, 8, 11, 20]) {
      const seen: string[] = [];
      let cursor: { checkedInAt: number; path: string } | null | undefined = null;
      for (;;) {
        const page = await ask('counselor', { studentId: 'kid', pageSize, cursor });
        seen.push(...page.records!.map((record) => record.eventId));
        if (!page.hasMore) break;
        cursor = page.cursor;
      }
      expect(seen).toEqual(
        [...Array(NIGHTS).keys()].filter((night) => !isNursery(night)).map((n) => `night-${n}`),
      );
    }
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

describe('getKioskEvents', () => {
  const deviceId = 'lobbytablet0001';
  const kiosk = { uid: `kiosk_${deviceId}`, token: { kiosk: true, deviceId } };

  function seedGathering(id: string, startsInHours: number): void {
    const at = (hours: number) => Timestamp.fromMillis(Date.now() + hours * 3_600_000);
    store.documents.set(`events/${id}`, {
      title: id,
      mode: 'oneoff',
      status: 'scheduled',
      startAt: at(startsInHours),
      endAt: at(startsInHours + 1),
      checkInOpensAt: at(startsInHours - 1),
      checkInClosesAt: at(startsInHours + 1),
    });
  }

  beforeEach(() => {
    vi.stubEnv('PCO_APP_ID', 'app');
    vi.stubEnv('PCO_SECRET', 'secret');
    store.documents.set('config/planningCenter', { writeBack: 'full' });
    store.documents.set('config/printServer', { url: 'https://printer.example', rev: 7 });
    store.documents.set('private/printServer', { token: 'key' });
    store.documents.set(`kioskDevices/${deviceId}`, { approvedBy: 'pairer', retiredAt: null });
    store.documents.set('eventAccess/nursery', { groups: ['volunteers'] });
    seedGathering('youth', 2);
    seedGathering('nursery', 3);
  });

  it('asks its independent questions together', async () => {
    store.documents.set('users/pairer', { active: true, ...holding('core', 'volunteers') });

    const answer = await getKioskEvents.run({ auth: kiosk, data: undefined } as never);

    // The pairer's own gathering first, though the other starts sooner.
    expect(answer.events.map((entry) => [entry.id, entry.yours, entry.allergiesSupported])).toEqual(
      [
        ['nursery', true, true],
        ['youth', false, true],
      ],
    );
    expect(answer.printServer).toEqual({ url: 'https://printer.example', token: 'key', rev: 7 });
    // Whether the kiosk is live, then the four questions, then whose gathering
    // each one is. Six before.
    expect(store.waits).toBe(3);
  });

  it('reads nothing past the device row for a kiosk that has been retired', async () => {
    store.documents.set(`kioskDevices/${deviceId}`, {
      approvedBy: 'pairer',
      retiredAt: Timestamp.fromMillis(1),
    });

    await expect(
      getKioskEvents.run({ auth: kiosk, data: undefined } as never),
    ).rejects.toMatchObject({ code: 'permission-denied' });
    expect(store.trips).toEqual([[`kioskDevices/${deviceId}`]]);
  });

  it('never reads the print server for a person', async () => {
    store.documents.set('users/greeter', { active: true, ...holding('counselor') });

    const answer = await getKioskEvents.run({
      auth: { uid: 'greeter', token: {} },
      data: undefined,
    } as never);

    expect(answer.printServer).toBeNull();
    expect(tripsTo('private/')).toEqual([]);
  });
});

describe('readInvitation', () => {
  function seedLink(extra: Data): string {
    const token = mintToken();
    store.documents.set(`invitations/${linkId(token)}`, {
      kind: 'link',
      invitedBy: 'inviter',
      gatherings: ['nursery'],
      tokenExpiresAt: Timestamp.fromMillis(Date.now() + 60_000),
      ...extra,
    });
    store.documents.set('users/inviter', { displayName: 'Ruth', active: true });
    store.documents.set('eventSeries/nursery', { title: 'Nursery' });
    return token;
  }

  const open = (token: string) => readInvitation.run({ data: { token } } as never);

  it('looks up who invited them and what for at the same time', async () => {
    const token = seedLink({});

    expect(await open(token)).toEqual({
      status: 'ok',
      invitedByName: 'Ruth',
      gatherings: [{ title: 'Nursery', oneOffAt: null }],
      groups: [],
    });
    // The link itself, then the two together. Three before.
    expect(store.waits).toBe(2);
  });

  it('names the groups it puts them in, and leaves out one deleted since', async () => {
    const token = seedLink({ groups: ['church-wide', 'NurseryCrew1', 'DeletedGroup'] });
    store.documents.set('groups/NurseryCrew1', { name: 'Nursery crew' });

    // Church-wide has no name of its own here: the screen says it in the
    // reader's language.
    expect(await open(token)).toMatchObject({ groups: ['church-wide', 'Nursery crew'] });
  });

  it('still reads no gathering for a link that no longer opens', async () => {
    const token = seedLink({ tokenExpiresAt: Timestamp.fromMillis(Date.now() - 1) });

    expect(await open(token)).toEqual({ status: 'expired', invitedByName: 'Ruth', gatherings: [], groups: [] });
    expect(tripsTo('eventSeries/')).toEqual([]);
  });

  it('says only that it stopped, for a link whose maker has been suspended', async () => {
    const live = seedLink({});
    const used = seedLink({ resolvedAt: Timestamp.now() });
    store.documents.set('users/inviter', { displayName: 'Ruth', active: false });
    store.waits = 0;

    // Neither who sent it, nor what it was for, nor that anybody was suspended.
    expect(await open(live)).toEqual({ status: 'stopped', invitedByName: null, gatherings: [], groups: [] });
    expect(store.waits).toBe(2);
    // A used one still says so, without sending its holder to somebody who
    // cannot make another.
    expect(await open(used)).toEqual({ status: 'spent', invitedByName: null, gatherings: [], groups: [] });
  });

  it('names the inviter on a link somebody else has extended, while they are on the team', async () => {
    const token = seedLink({ mintedBy: 'extender' });
    store.documents.set('users/extender', { displayName: 'Dana', active: true });
    store.documents.set('users/inviter', { displayName: 'Ruth', active: true });

    expect(await open(token)).toMatchObject({ status: 'ok', invitedByName: 'Ruth' });

    store.documents.set('users/inviter', { displayName: 'Ruth', active: false });
    expect(await open(token)).toMatchObject({ status: 'ok', invitedByName: 'Dana' });
  });
});

describe('refreshInvitationLink', () => {
  it('puts the link in the name of whoever pressed Extend', async () => {
    const id = linkId(mintToken());
    store.documents.set(`invitations/${id}`, {
      kind: 'link',
      label: 'Jo, nursery',
      invitedBy: 'leaver',
      mintedBy: 'leaver',
      tokenExpiresAt: Timestamp.fromMillis(Date.now() + 60_000),
    });
    store.documents.set('users/leaver', { active: false, role: 'core' });
    store.documents.set('users/admin', { active: true, role: 'admin' });
    const extend = (uid: string) =>
      refreshInvitationLink.run({ auth: { uid, token: {} }, data: { id, life: 'link' } } as never);

    // Not by the person whose access ended: that would be Extend undoing it.
    await expect(extend('leaver')).rejects.toMatchObject({ code: 'permission-denied' });

    const extended = await extend('admin');
    expect(store.documents.has(`invitations/${id}`)).toBe(false);
    expect(store.documents.get(`invitations/${extended.id}`)).toMatchObject({
      label: 'Jo, nursery',
      invitedBy: 'leaver',
      mintedBy: 'admin',
    });
  });
});

describe('claimKioskToken', () => {
  const deviceId = 'lobbytablet0001';

  /** A pairing somebody has already vouched for. */
  async function approvedPairing(): Promise<{ code: string; secret: string }> {
    const database = getFirestore() as unknown as FirestoreLike;
    const started = await startPairing(database, new Date(), 'approver');
    if (started === 'busy') throw new Error('unreachable');
    store.documents.set('users/approver', { displayName: 'Ruth', active: true, ...holding('core') });
    return { code: started.code, secret: started.secret };
  }

  it('mints while the device row is being written, not after', async () => {
    const pairing = await approvedPairing();
    const claim = () => claimKioskToken.run({ data: { ...pairing, deviceId } } as never);
    // The first claim also stamps the pairing; a retry is the plain path.
    await claim();
    store.waits = 0;

    expect(await claim()).toEqual({ status: 'ready', token: `token for kiosk_${deviceId}` });
    expect(store.documents.get(`kioskDevices/${deviceId}`)).toMatchObject({
      approvedBy: 'approver',
      approvedByName: 'Ruth',
    });
    // The pairing, the approver's name beside the mint, the row read and then
    // written. Five one after another.
    expect(store.waits).toBe(4);
  });

  it('has written the row by the time a failed mint is heard of', async () => {
    const pairing = await approvedPairing();
    store.mintFails = true;

    await expect(
      claimKioskToken.run({ data: { ...pairing, deviceId } } as never),
    ).rejects.toThrow('no permission to sign');
    expect(store.documents.get(`kioskDevices/${deviceId}`)).toMatchObject({
      approvedBy: 'approver',
    });
  });
});

describe('listPendingRegistrations', () => {
  it('resolves the backends while it sweeps, and lists only after both', async () => {
    store.documents.set('users/reviewer', { active: true, ...holding('core') });
    // No creation date is the sweep's oldest case, so this one is on its way out.
    store.documents.set('kioskRegistrations/expired', { children: [], studentIds: [] });

    const rows = await listPendingRegistrations.run({
      auth: { uid: 'reviewer', token: {} },
      data: undefined,
    } as never);

    expect(rows).toEqual([]);
    expect(store.documents.has('kioskRegistrations/expired')).toBe(false);
    // The registry's own reads leave with the sweep's, not after its deletes.
    const swept = store.trips.findIndex(([path]) => path === 'kioskRegistrations');
    const resolved = store.trips.findIndex(([path]) => path === 'config/planningCenter');
    const listed = store.trips.findLastIndex(([path]) => path === 'kioskRegistrations');
    expect(resolved).toBeLessThan(swept);
    expect(listed).toBeGreaterThan(swept);
  });
});

describe('createInvitationLink', () => {
  const invite = (uid: string) =>
    createInvitationLink.run({
      auth: { uid, token: {} },
      data: { label: 'Grace', gatherings: ['nursery'] },
    } as never);

  const links = () =>
    [...store.documents.keys()].filter((path) => path.startsWith('invitations/'));

  it('counts the live links while it checks the gatherings', async () => {
    store.documents.set('users/leader', { active: true, ...holding('core') });

    const minted = await invite('leader');

    expect(links()).toEqual([`invitations/${minted.id}`]);
    // Who is asking, the two questions together, the link. Four before.
    expect(store.waits).toBe(3);
  });

  it("refuses somebody else's gathering before it says there are too many links", async () => {
    store.documents.set('users/outsider', { active: true, ...holding('core', 'volunteers') });
    for (let index = 0; index < MAX_LIVE_LINKS; index += 1) {
      store.documents.set(`invitations/${linkId(mintToken())}`, {
        kind: 'link',
        invitedBy: 'outsider',
      });
    }

    await expect(invite('outsider')).rejects.toMatchObject({ code: 'permission-denied' });
    expect(links()).toHaveLength(MAX_LIVE_LINKS);
  });
});
