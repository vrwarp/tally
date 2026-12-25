/**
 * The adapter's own logic, which is little: most of what it does is delegation
 * tested beside the thing it delegates to. `checkPerson` is the exception.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_APP_ID,
  DEFAULT_SECRET,
  SIMULATOR_ORIGIN,
  SimulatorStore,
  createSimulatorFetch,
} from '../../../tools/pco-simulator/src/index.js';
import type { BackendContext } from '../backends/types.js';
import { FakeFirestore } from '../testing/fakeFirestore.js';
import { createPcoBackend } from './backend.js';
import { resetSharedCache } from './sharedCache.js';

describe('checkPerson (pco)', () => {
  let store: SimulatorStore;
  let reads: string[];

  beforeEach(() => {
    resetSharedCache();
    store = new SimulatorStore({});
    reads = [];
    const simulator = createSimulatorFetch(store);
    vi.stubGlobal('fetch', (async (input, init) => {
      const path = new URL(String(input)).pathname;
      if (path.includes('/v2/people/')) reads.push(path.split('/').pop()!);
      return simulator(input, init);
    }) as typeof fetch);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    resetSharedCache();
  });

  it('reads a merged person’s keeper once when there is no alias to collect', async () => {
    const dup = store.createPerson({ first_name: 'Rowan', last_name: 'Vasquez-Old', child: true });
    const kept = store.createPerson({ first_name: 'Rowan', last_name: 'Vasquez', child: true });
    store.buryPerson(dup.id, kept.id);

    const backend = createPcoBackend({
      db: new FakeFirestore() as unknown as BackendContext['db'],
      config: {
        appId: DEFAULT_APP_ID,
        secret: DEFAULT_SECRET,
        baseUrl: SIMULATOR_ORIGIN,
        baseUrlOverridden: true,
        minGrade: 6,
        maxGrade: 12,
        writeBack: 'full',
        cacheTtlSeconds: 30,
        managedInApp: false,
        configError: null,
      },
    } as Parameters<typeof createPcoBackend>[0]);

    expect(await backend.checkPerson({ personId: dup.id })).toEqual({
      outcome: 'relinked',
      personId: kept.id,
    });
    expect(reads).toEqual([dup.id, kept.id]);
  });
});
