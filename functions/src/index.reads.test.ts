/**
 * How many round trips the entry points make before they can answer.
 *
 * Everything a handler *does* is tested where it lives. What is only visible
 * here is the wiring: which Firestore reads wait for which. The double below
 * settles nothing until every read that could already have been issued has
 * been, so a read that waits for another it does not need shows up as a wave.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type * as AdminFirestore from 'firebase-admin/firestore';
import type { DocumentRefLike } from './firestore.js';
import { FakeFirestore } from './testing/fakeFirestore.js';

/** `FakeFirestore`, counting reads and the waves they arrive in. */
class CountingFirestore extends FakeFirestore {
  readonly waves: string[][] = [];
  private open: { labels: string[]; settled: Promise<void> } | null = null;

  private arrive(labels: string[]): Promise<void> {
    if (!this.open) {
      const wave = {
        labels: [] as string[],
        settled: new Promise<void>((resolve) => {
          setTimeout(() => {
            this.open = null;
            resolve();
          }, 0);
        }),
      };
      this.open = wave;
      this.waves.push(wave.labels);
    }
    this.open.labels.push(...labels);
    return this.open.settled;
  }

  override doc(path: string): DocumentRefLike {
    const ref = super.doc(path);
    return {
      ...ref,
      get: () => this.arrive([path]).then(() => ref.get()),
      set: async (value, options) => {
        this.writing += 1;
        this.mostWriting = Math.max(this.mostWriting, this.writing);
        await new Promise((resolve) => setTimeout(resolve, 0));
        this.writing -= 1;
        return ref.set(value, options);
      },
    };
  }

  override collection(path: string) {
    const collection = super.collection(path);
    return {
      ...collection,
      // Through `this`, so a document named by its collection is counted too.
      doc: (id?: string) => (id === undefined ? collection.doc() : this.doc(`${path}/${id}`)),
      get: () => this.arrive([path]).then(() => collection.get()),
      select: (...fields: string[]) => ({
        get: () => this.arrive([path]).then(() => collection.select(...fields).get()),
      }),
      where: (field: string, _operator: '==', value: unknown) => ({
        get: async () => {
          await this.arrive([`${path} where ${field}`]);
          const { docs } = await collection.get();
          return { docs: docs.filter((document) => document.data()?.[field] === value) };
        },
      }),
    };
  }

  async getAll(...refs: DocumentRefLike[]) {
    if (refs.length === 0) throw new Error('getAll needs at least one document.');
    await this.arrive([`getAll(${refs.length})`]);
    return Promise.all(refs.map((ref) => super.doc(ref.path).get()));
  }

  commits = 0;
  private writing = 0;
  /** The most writes, single or batched, in flight at once. */
  mostWriting = 0;

  override batch() {
    const batch = super.batch();
    return {
      ...batch,
      commit: async () => {
        this.commits += 1;
        this.writing += 1;
        this.mostWriting = Math.max(this.mostWriting, this.writing);
        await new Promise((resolve) => setTimeout(resolve, 0));
        this.writing -= 1;
        return batch.commit();
      },
    };
  }

  /** The waves after the caller's own standing was established. */
  wavesAfterGate(): string[][] {
    return this.waves.filter((wave) => !wave.some((label) => label.startsWith('users/')));
  }
}

import { holding } from './testing/people.js';

const state = vi.hoisted(() => ({
  firestore: null as unknown,
  backend: {} as Record<string, unknown>,
}));

vi.mock('firebase-admin/app', () => ({ initializeApp: () => ({}) }));
vi.mock('firebase-admin/firestore', async (original) => ({
  ...(await original<typeof AdminFirestore>()),
  getFirestore: () => state.firestore,
}));
vi.mock('./pco/backend.js', () => ({
  PCO_DISPLAY_NAME: 'Planning Center',
  createPcoBackend: () => state.backend,
}));

const entry = await import('./index.js');

let firestore: CountingFirestore;
let caller = 0;

/** Runs a callable as a signed-in core-team member nobody has seen before. */
async function call(name: keyof typeof entry, data: unknown): Promise<unknown> {
  // A fresh uid each time, because `readCaller` holds the last few.
  const uid = `leader-${(caller += 1)}`;
  firestore.seed(`users/${uid}`, { active: true, ...holding('core') });
  const callable = entry[name] as unknown as { run: (request: unknown) => Promise<unknown> };
  return callable.run({ auth: { uid, token: {} }, data });
}

beforeEach(() => {
  vi.stubEnv('PCO_APP_ID', 'app');
  vi.stubEnv('PCO_SECRET', 'secret');
  firestore = new CountingFirestore();
  state.firestore = firestore;
  state.backend = {
    id: 'pco',
    displayName: 'Planning Center',
    capabilities: { writeBack: 'full', adultCreatable: true },
    resetCache: () => {},
    fetchRoster: async () => ({
      people: [],
      unresolved: [],
      relinks: [],
      missing: [],
      cached: false,
      fetchedAt: '2026-01-01T00:00:00.000Z',
    }),
  };
});

describe('the connection status', () => {
  it.each(['getPlanningCenterStatus', 'getBackendStatuses'] as const)(
    '%s reads the configuration and the roster in one wave',
    async (name) => {
      firestore.seed('students/visitor', { status: 'active' });

      expect(await call(name, undefined)).toMatchObject({ queued: 1 });

      expect(firestore.wavesAfterGate()).toHaveLength(1);
      expect(firestore.wavesAfterGate()[0]).toContain('students');
    },
  );
});

describe('importing a Planning Center list', () => {
  it('asks which rows exist in chunks, not one person at a time', async () => {
    const personIds = Array.from({ length: 400 }, (_, index) => String(index));
    state.backend.fetchListMemberIds = async () => personIds;
    firestore.seed('students/pco_0', { status: 'active' });
    firestore.seed('students/pco_399', { status: 'inactive', createdAt: 'kept' });

    expect(await call('importPlanningCenterList', { listId: '7' })).toEqual({
      added: 398,
      restored: 1,
      alreadyOnRoster: 1,
      total: 400,
    });

    expect(firestore.waves.flat().filter((label) => label.startsWith('getAll'))).toEqual([
      'getAll(300)',
      'getAll(100)',
    ]);
    expect(firestore.get('students/pco_0')).toEqual({ status: 'active' });
    expect(firestore.get('students/pco_399')).toMatchObject({
      status: 'active',
      pcoPersonId: '399',
      createdAt: 'kept',
    });
    expect(firestore.get('students/pco_1')).toMatchObject({ pcoPersonId: '1', status: 'active' });
  });

  it('writes nothing for an empty list', async () => {
    state.backend.fetchListMemberIds = async () => [];
    expect(await call('importPlanningCenterList', { listId: '7' })).toMatchObject({ total: 0 });
    expect(firestore.writes).toEqual([]);
  });
});

describe('a visitor whose own document says who holds them', () => {
  const linked = { status: 'active', upstreamBackend: 'pco', upstreamPersonId: '42' };

  it.each([
    ['pushStudentToPlanningCenter', 'pushStudent', 'skipped'],
    ['setParentContact', 'setParentContact', 'unchanged'],
    ['updateStudentProfile', 'updateStudentProfile', 'unchanged'],
    ['addParent', 'addParent', 'unchanged'],
    ['recreatePlanningCenterPerson', 'recreateStudent', 'unchanged'],
  ] as const)('%s reads them beside the configuration', async (name, method, status) => {
    firestore.seed('students/visitor', linked);
    state.backend[method] = async () => ({ status });

    expect(await call(name, { studentId: 'visitor' })).toEqual({ status });

    expect(firestore.wavesAfterGate()).toHaveLength(1);
    expect(firestore.wavesAfterGate()[0]).toContain('students/visitor');
  });

  it('leaves their document alone when the push names its backend', async () => {
    state.backend.pushStudent = async () => ({ status: 'skipped' });
    await call('pushStudentToPlanningCenter', { studentId: 'visitor', backendId: 'pco' });
    expect(firestore.waves.flat()).not.toContain('students/visitor');
  });

  it('reads their details beside the configuration, alone and in a batch', async () => {
    firestore.seed('students/visitor', linked);
    state.backend.fetchPersonDetails = async ({ personId }: { personId: string }) => ({
      personId,
      householdAdult: true,
    });

    expect(await call('getPersonDetails', { studentId: 'visitor' })).toMatchObject({
      personId: '42',
      backendId: 'pco',
    });
    expect(firestore.wavesAfterGate()).toHaveLength(1);

    expect(
      await call('getPersonDetailsBatch', { students: [{ studentId: 'visitor' }] }),
    ).toMatchObject({ details: { visitor: { personId: '42' } }, errors: {} });
    expect(firestore.wavesAfterGate()).toHaveLength(2);
  });

  it('still refuses somebody no backend holds, and a backend that is not there', async () => {
    firestore.seed('students/nobody', { status: 'active' });
    await expect(call('getPersonDetails', { studentId: 'nobody' })).rejects.toMatchObject({
      code: 'not-found',
    });
    await expect(call('getPersonDetails', { studentId: 'a32_x' })).rejects.toMatchObject({
      code: 'failed-precondition',
    });
    await expect(call('getPersonDetails', {})).rejects.toMatchObject({ code: 'invalid-argument' });
  });
});

describe('adding somebody who is also an Attendees person', () => {
  const uuid = '9f0c';
  beforeEach(() => {
    state.backend.checkPerson = async () => ({ outcome: 'exists', personId: '42', a32PersonId: uuid });
    for (const id of ['one', 'two', 'three']) firestore.seed(`students/${id}`, { status: 'active' });
  });
  const add = () => call('addRosterMember', { pcoPersonId: '42' });
  const linked = { status: 'active', upstreamBackend: 'a32', upstreamPersonId: uuid };

  it('folds the prefixed membership without reading the whole roster', async () => {
    firestore.seed(`students/a32_${uuid}`, { status: 'active' });
    expect(await add()).toEqual({ status: 'added', studentId: 'pco_42' });
    expect(firestore.get(`students/a32_${uuid}`)).toEqual({
      status: 'inactive',
      mergedIntoStudentId: 'pco_42',
    });
    expect(firestore.waves.flat()).not.toContain('students');
  });

  it('folds a visitor linked through their fields', async () => {
    firestore.seed('students/visitor', linked);
    await add();
    expect(firestore.get('students/visitor')).toMatchObject({ status: 'inactive' });
  });

  it('leaves alone an inactive one, and the same id held by another backend', async () => {
    firestore.seed(`students/a32_${uuid}`, { status: 'inactive' });
    firestore.seed('students/left', { ...linked, status: 'inactive' });
    firestore.seed('students/other', { ...linked, upstreamBackend: 'pco' });
    await add();
    expect(firestore.writtenPaths('students/')).toEqual(['students/pco_42']);
  });
});

describe('loading the roster', () => {
  const answering = (answer: Record<string, unknown>) => {
    const settled = { people: [], unresolved: [], relinks: [], missing: [], cached: false };
    state.backend.fetchRoster = async () => ({
      ...settled,
      fetchedAt: '2026-01-01T00:00:00.000Z',
      ...answer,
    });
  };

  it('scans beside the configuration, except where nothing is connected', async () => {
    answering({});
    state.backend.fetchAdultContactStatus = async () => ({
      reachable: {},
      unresolved: [],
      cached: false,
      fetchedAt: '',
    });
    const scans = () => firestore.waves.flat().filter((label) => label === 'students').length;

    await call('getRoster', undefined);
    for (const name of ['getRoster', 'getParentContactStatus'] as const) {
      firestore.waves.length = 0;
      await call(name, undefined);
      expect(firestore.wavesAfterGate()).toHaveLength(1);
      expect(scans()).toBe(1);
    }

    // Disconnected since: refused as ever, and from the second time on without
    // reading a roster nobody will be shown.
    vi.stubEnv('PCO_SECRET', '');
    await expect(call('getRoster', undefined)).rejects.toThrow('PCO_SECRET is not set');
    firestore.waves.length = 0;
    await expect(call('getRoster', undefined)).rejects.toThrow('PCO_SECRET is not set');
    expect(scans()).toBe(0);
  });

  it('freezes and thaws everybody who changed in one commit', async () => {
    for (const id of ['1', '2', '3']) firestore.seed(`students/pco_${id}`, { status: 'active' });
    for (const id of ['4', '5']) {
      firestore.seed(`students/pco_${id}`, { status: 'active', upstreamRecordMissing: true });
    }
    answering({
      missing: ['1', '2', '5'],
      people: [{ pcoPersonId: '3' }, { pcoPersonId: '4' }],
    });

    await call('getRoster', undefined);

    expect(firestore.writes).toEqual([
      { path: 'students/pco_1', data: { upstreamRecordMissing: true } },
      { path: 'students/pco_2', data: { upstreamRecordMissing: true } },
      { path: 'students/pco_4', data: { upstreamRecordMissing: false } },
    ]);
    expect(firestore.commits).toBe(1);
  });

  it('splits a freeze too big for one batch', async () => {
    const missing = Array.from({ length: 501 }, (_, index) => String(index));
    for (const id of missing) firestore.seed(`students/pco_${id}`, { status: 'active' });
    answering({ missing });

    await call('getRoster', undefined);

    expect(firestore.commits).toBe(2);
    expect(firestore.writes).toHaveLength(501);
  });

  it('folds the pairs a second backend brings side by side', async () => {
    const a32Aliases: Record<string, string> = {};
    for (let index = 0; index < 50; index += 1) {
      a32Aliases[index] = `uuid-${index}`;
      firestore.seed(`students/pco_${index}`, { status: 'active' });
      firestore.seed(`students/a32_uuid-${index}`, { status: 'active' });
    }
    // Two people upstream pointing at one Attendees record: the last one wins.
    a32Aliases[1] = 'uuid-0';
    answering({ a32Aliases });

    await call('getRoster', undefined);

    expect(firestore.get('students/a32_uuid-0')).toEqual({
      status: 'inactive',
      mergedIntoStudentId: 'pco_1',
    });
    expect(firestore.get('students/a32_uuid-1')).toEqual({ status: 'active' });
    expect(firestore.get('students/a32_uuid-49')).toEqual({
      status: 'inactive',
      mergedIntoStudentId: 'pco_49',
    });
    expect(firestore.writes).toHaveLength(100);
    expect(firestore.mostWriting).toBe(20);
  });

  it('writes nothing when nothing changed', async () => {
    firestore.seed('students/pco_1', { status: 'active' });
    answering({ people: [{ pcoPersonId: '1' }] });
    await call('getRoster', undefined);
    expect(firestore.commits).toBe(0);
    expect(firestore.writes).toEqual([]);
  });
});
