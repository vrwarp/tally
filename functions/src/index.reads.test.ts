/**
 * How many round trips the entry points make before they can answer.
 *
 * Everything a handler *does* is tested where it lives. What is only visible
 * here is the wiring: which Firestore reads wait for which. The double below
 * settles nothing until every read that could already have been issued has
 * been, so a read that waits for another it does not need shows up as a wave.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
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
    return { ...ref, get: () => this.arrive([path]).then(() => ref.get()) };
  }

  override collection(path: string) {
    const collection = super.collection(path);
    return { ...collection, get: () => this.arrive([path]).then(() => collection.get()) };
  }

  async getAll(...refs: DocumentRefLike[]) {
    if (refs.length === 0) throw new Error('getAll needs at least one document.');
    await this.arrive([`getAll(${refs.length})`]);
    return Promise.all(refs.map((ref) => super.doc(ref.path).get()));
  }

  /** The waves after the caller's own standing was established. */
  wavesAfterGate(): string[][] {
    return this.waves.filter((wave) => !wave.some((label) => label.startsWith('users/')));
  }
}

const state = vi.hoisted(() => ({
  firestore: null as unknown,
  backend: {} as Record<string, unknown>,
}));

vi.mock('firebase-admin/app', () => ({ initializeApp: () => ({}) }));
vi.mock('firebase-admin/firestore', async (original) => ({
  ...(await original<typeof import('firebase-admin/firestore')>()),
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
  firestore.seed(`users/${uid}`, { active: true, role: 'core' });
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
