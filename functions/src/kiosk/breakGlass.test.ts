import { Timestamp } from 'firebase-admin/firestore';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { FakeFirestore } from '../testing/fakeFirestore.js';
import {
  BREAK_GLASS_MS,
  changeBreakGlass,
  enterBreakGlass,
  parseBreakGlassRequest,
  runBreakGlass,
} from './breakGlass.js';

const DEVICE = 'kiosk-lobby-00000001';
const KIOSK = { uid: `kiosk_${DEVICE}`, token: { kiosk: true, deviceId: DEVICE } };
const NOW = new Date('2027-01-03T17:00:00Z');
const LOG = { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() };
const note = (db: FakeFirestore, use: string) => db.get(`kioskBreakGlassUses/${DEVICE}__${use}`);

let db: FakeFirestore;
beforeEach(async () => {
  vi.clearAllMocks();
  db = new FakeFirestore();
  db.seed(`kioskDevices/${DEVICE}`, { name: 'Lobby', approvedBy: 'miriam', retiredAt: null });
  await changeBreakGlass(db, 'open', 'dana', NOW);
});

describe('break glass', () => {
  it('lets a refused kiosk through, and writes down each time it did', async () => {
    expect(await enterBreakGlass(db, KIOSK, 'records', NOW, LOG)).toMatchObject({
      status: 'open',
      deviceId: DEVICE,
      approvedBy: 'miriam',
    });
    await enterBreakGlass(db, KIOSK, 'records', NOW, LOG);
    expect(note(db, 'records')).toMatchObject({ name: 'Lobby', letThrough: true, count: 2 });
    expect(LOG.error).toHaveBeenCalledTimes(2);
  });

  it('closes by itself after a day, and still says a kiosk is being refused', async () => {
    const last = new Date(NOW.getTime() + BREAK_GLASS_MS - 1);
    const after = new Date(NOW.getTime() + BREAK_GLASS_MS);
    expect((await enterBreakGlass(db, KIOSK, 'records', last, LOG)).status).toBe('open');
    expect((await enterBreakGlass(db, KIOSK, 'records', after, LOG)).status).toBe('closed');
    expect(note(db, 'records')).toMatchObject({ letThrough: false });
  });

  it('is closed until somebody has opened it, and when they close it', async () => {
    await changeBreakGlass(db, 'close', 'dana', NOW);
    expect((await enterBreakGlass(db, KIOSK, 'records', NOW, LOG)).status).toBe('closed');
    const fresh = new FakeFirestore();
    fresh.seed(`kioskDevices/${DEVICE}`, { retiredAt: null });
    expect((await enterBreakGlass(fresh, KIOSK, 'records', NOW, LOG)).status).toBe('closed');
  });

  it('lets a kiosk through whose row has gone, and sends it to pair again once closed', async () => {
    const lost = new FakeFirestore();
    await changeBreakGlass(lost, 'open', 'dana', NOW);
    expect((await enterBreakGlass(lost, KIOSK, 'records', NOW, LOG)).status).toBe('open');
    await changeBreakGlass(lost, 'close', 'dana', NOW);
    expect((await enterBreakGlass(lost, KIOSK, 'records', NOW, LOG)).status).toBe('retired');
  });

  it('opens nothing to a retired kiosk, a person, or a borrowed claim', async () => {
    const claim = { kiosk: true, deviceId: DEVICE };
    for (const session of [
      undefined,
      { uid: 'sam', token: {} },
      { uid: 'sam', token: claim },
      { uid: KIOSK.uid, token: { deviceId: DEVICE } },
      { uid: 'kiosk_other', token: claim },
    ]) {
      expect(await enterBreakGlass(db, session, 'records', NOW, LOG)).toEqual({
        status: 'not-a-kiosk',
      });
    }
    db.seed(`kioskDevices/${DEVICE}`, { retiredAt: Timestamp.fromDate(NOW) });
    expect(await enterBreakGlass(db, KIOSK, 'records', NOW, LOG)).toEqual({ status: 'retired' });
    expect(note(db, 'records')).toBeUndefined();
  });

  it('does not let a log that cannot be written stop a check-in', async () => {
    db.runTransaction = () => Promise.reject(new Error('no'));
    expect((await enterBreakGlass(db, KIOSK, 'records', NOW, LOG)).status).toBe('open');
  });

  it('answers the register with who is here and nothing else about them', async () => {
    db.seed('events/e1/attendance/ada', { checkedInBy: 'sam', arrivalId: 'a1', checkedOutAt: null });
    db.seed('events/e1/attendance/ben', { checkedInBy: 'sam', checkedOutAt: NOW });
    const answer = await runBreakGlass(db, KIOSK, { ask: 'register', eventId: 'e1' }, NOW, LOG);
    expect(answer).toEqual({
      status: 'ok',
      data: [
        { id: 'ada', arrivalId: 'a1', checkedOut: false },
        { id: 'ben', arrivalId: null, checkedOut: true },
      ],
    });
  });

  it('answers the roster with active children and only the fields the kiosk uses', async () => {
    db.seed('students/ada', { status: 'active', firstName: 'Ada', lastName: 'L', notes: 'private' });
    db.seed('students/ben', { status: 'inactive', firstName: 'Ben', lastName: 'M' });
    expect(await runBreakGlass(db, KIOSK, { ask: 'students' }, NOW, LOG)).toEqual({
      status: 'ok',
      data: [{ id: 'ada', data: { firstName: 'Ada', lastName: 'L' } }],
    });
  });

  it('answers the search index with a date the kiosk can read', async () => {
    db.seed('kioskIndex/phones', { last4: { '1234': ['ada'] }, builtAt: Timestamp.fromDate(NOW) });
    expect(await runBreakGlass(db, KIOSK, { ask: 'phones' }, NOW, LOG)).toEqual({
      status: 'ok',
      data: { last4: { '1234': ['ada'] }, builtAt: NOW.getTime() },
    });
    expect(await runBreakGlass(db, KIOSK, { ask: 'pulse' }, NOW, LOG)).toEqual({
      status: 'ok',
      data: null,
    });
  });

  it('takes a report of where the kiosk stands, and nothing else into its row', async () => {
    await runBreakGlass(
      db,
      KIOSK,
      { ask: 'standing', report: { boundTo: 'Nursery', boundChain: 'c1', approvedBy: 'me' } },
      NOW,
      LOG,
    );
    expect(db.get(`kioskDevices/${DEVICE}`)).toMatchObject({
      boundTo: 'Nursery',
      boundChain: 'c1',
      approvedBy: 'miriam',
    });
  });

  it('answers only what it knows', () => {
    for (const data of [null, {}, { ask: 'users' }, { ask: 'register', eventId: 'a/b' }]) {
      expect(() => parseBreakGlassRequest(data)).toThrow();
    }
  });
});
