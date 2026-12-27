/** What the break glass notice is told: which refusals count, and which are news. */
import { Timestamp } from 'firebase/firestore';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { subscribeBreakGlass, type BreakGlass } from '@/services/kioskBreakGlass';

type Listener = { next: (snapshot: unknown) => void; error: (error: Error) => void; stop: () => void };
const listeners = vi.hoisted(() => new Map<string, Listener>());

vi.mock('@/lib/firebase', () => ({ db: {} }));
vi.mock('firebase/firestore', () => ({
  Timestamp: class {
    constructor(readonly seconds: number) {}
    toDate() {
      return new Date(this.seconds * 1000);
    }
  },
  doc: (_db: unknown, path: string) => path,
  collection: (_db: unknown, path: string) => path,
  onSnapshot: (path: string, next: Listener['next'], error: Listener['error']) => {
    const stop = vi.fn();
    listeners.set(path, { next, error, stop });
    return stop;
  },
}));

const CONFIG = 'config/kioskBreakGlass';
const USES = 'kioskBreakGlassUses';
const at = (seconds: number) => new Timestamp(seconds, 0);
const date = (seconds: number) => new Date(seconds * 1000);

const config = (data?: Record<string, unknown>) => listeners.get(CONFIG)!.next({ data: () => data });
const uses = (...rows: Record<string, unknown>[]) =>
  listeners.get(USES)!.next({
    docs: rows.map((data, index) => ({ id: `row-${index}`, data: () => data })),
  });
const use = (over: Record<string, unknown> = {}) => ({
  deviceId: 'kiosk-1',
  name: 'Lobby',
  use: 'records',
  letThrough: true,
  count: 3,
  lastAt: at(100),
  ...over,
});

let said: BreakGlass[];
const failed = vi.fn();
let stop: () => void;

beforeEach(() => {
  listeners.clear();
  failed.mockClear();
  said = [];
  stop = subscribeBreakGlass((state) => said.push(state), failed);
});
const last = () => said[said.length - 1]!;

describe('subscribeBreakGlass', () => {
  it('says nothing until it has both halves, whichever lands first', () => {
    uses(use());
    expect(said).toHaveLength(0);
    config({ until: at(500) });
    expect(said).toHaveLength(1);

    said = [];
    listeners.clear();
    subscribeBreakGlass((state) => said.push(state), failed);
    config({ until: at(500) });
    expect(said).toHaveLength(0);
    uses(use());
    expect(said).toHaveLength(1);
  });

  it('reads a refusal whole', () => {
    config({ until: at(500) });
    uses(use());
    const row = {
      id: 'row-0',
      deviceId: 'kiosk-1',
      name: 'Lobby',
      use: 'records',
      letThrough: true,
      count: 3,
      lastAt: date(100),
    };
    expect(last()).toEqual({ until: date(500), rows: [row], unseen: [row] });
  });

  it.each([
    'records',
    'register',
    'standing',
    'roster',
    'search',
    'gatherings',
    'registration',
    'allergies',
  ])('knows the use %s', (name) => {
    config();
    uses(use({ use: name }));
    expect(last().rows.map((row) => row.use)).toEqual([name]);
  });

  it('says a kiosk was stopped unless it was plainly let through', () => {
    config();
    uses(use({ letThrough: false }), use({ letThrough: 'yes' }), use({ letThrough: undefined }));
    expect(last().rows.map((row) => row.letThrough)).toEqual([false, false, false]);
  });

  it('counts one where no count was kept, and has no name for a kiosk without one', () => {
    config();
    uses(use({ count: 'many', name: null }));
    expect(last().rows[0]).toMatchObject({ count: 1, name: null });
  });

  it('leaves out what it cannot read, and keeps the rest', () => {
    config();
    uses(use({ use: 'something-new' }), use({ lastAt: null }), use({ deviceId: 7 }), use({ name: 'Nursery' }));
    expect(last().rows.map((row) => row.name)).toEqual(['Nursery']);
  });

  it('puts the latest first', () => {
    config();
    uses(use({ name: 'A', lastAt: at(1) }), use({ name: 'B', lastAt: at(3) }), use({ name: 'C', lastAt: at(2) }));
    expect(last().rows.map((row) => row.name)).toEqual(['B', 'C', 'A']);
  });

  it('is news only since an admin last said they had seen it', () => {
    config({ seenAt: at(200) });
    uses(use({ name: 'before', lastAt: at(199) }), use({ name: 'at', lastAt: at(200) }), use({ name: 'after', lastAt: at(201) }));
    expect(last().rows).toHaveLength(3);
    expect(last().unseen.map((row) => row.name)).toEqual(['after']);
    config({ seenAt: at(201) });
    expect(last().unseen).toEqual([]);
  });

  it('is shut, with everything unseen, before anything has been written', () => {
    config(undefined);
    uses(use());
    expect(last().until).toBeNull();
    expect(last().unseen).toHaveLength(1);
  });

  it('passes on a refusal from either half, and stops both', () => {
    for (const path of [CONFIG, USES]) listeners.get(path)!.error(new Error(path));
    expect(failed.mock.calls.map(([error]) => (error as Error).message)).toEqual([CONFIG, USES]);
    stop();
    for (const path of [CONFIG, USES]) expect(listeners.get(path)!.stop).toHaveBeenCalledOnce();
  });
});
