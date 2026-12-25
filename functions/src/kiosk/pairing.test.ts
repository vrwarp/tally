/**
 * The pairing handshake's claims, driven against the in-memory Firestore.
 *
 * What matters here is the shape of the trust: the code is public, the secret
 * is what collects the token, expiry is enforced everywhere, and a lost claim
 * response can be retried without bricking the pairing.
 */
import { describe, expect, it } from 'vitest';
import { FakeFirestore } from '../testing/fakeFirestore.js';
import {
  approvePairing,
  claimPairing,
  startPairing,
  CODE_ALPHABET,
  CODE_LENGTH,
  MAX_LIVE_PAIRINGS,
  PAIRING_LINK_TTL_MS,
  PAIRING_TTL_MS,
  type StartPairingResult,
} from './pairing.js';

const NOW = new Date('2026-08-07T18:00:00Z');
const TABLET = 'kiosk-lobby-0001';
const LATER = new Date(NOW.getTime() + PAIRING_TTL_MS + 1);

/** A database holding the people who approve things in here. */
function team(): FakeFirestore {
  const db = new FakeFirestore();
  for (const uid of ['leader-1', 'staff-1', 'staff-2']) {
    db.seed(`users/${uid}`, { active: true, role: 'counselor' });
  }
  return db;
}

async function started(db: FakeFirestore, now = NOW): Promise<StartPairingResult> {
  const result = await startPairing(db, now);
  if (result === 'busy') throw new Error('unexpected busy');
  return result;
}

describe('startPairing', () => {
  it('issues a code from the confusion-free alphabet and stores only a hash', async () => {
    const db = team();
    const { code, secret } = await started(db);

    expect(code).toHaveLength(CODE_LENGTH);
    for (const char of code) expect(CODE_ALPHABET).toContain(char);

    const stored = db.get(`kioskPairings/${code}`)!;
    expect(stored.status).toBe('pending');
    expect(stored.secretHash).not.toContain(secret);
    expect(JSON.stringify(stored)).not.toContain(secret);
  });

  it('sweeps expired pairings and refuses past the live cap', async () => {
    const db = team();
    const stale = await started(db);

    for (let i = 0; i < MAX_LIVE_PAIRINGS; i += 1) await started(db, LATER);
    // The stale one was swept by the first later call rather than counted.
    expect(db.get(`kioskPairings/${stale.code}`)).toBeUndefined();

    expect(await startPairing(db, LATER)).toBe('busy');
  });
});

describe('startPairing, pre-approved for a staging link', () => {
  /*
   * The managed-tablet shape: nobody is standing at the device, so the pairing
   * is minted already vouched for and the two halves go into the tablet's start
   * URL. It has to be the same handshake entered at its last step rather than a
   * second way in, or the rules have two doors to reason about.
   */

  it('is born approved, so the kiosk can claim it without anybody typing a code', async () => {
    const db = team();
    const result = await startPairing(db, NOW, 'leader-1');
    if (result === 'busy') throw new Error('unexpected busy');

    const stored = db.get(`kioskPairings/${result.code}`)!;
    expect(stored.status).toBe('approved');
    expect(stored.approvedBy).toBe('leader-1');
    expect(stored.approvedAt).not.toBeNull();

    // And it really does claim, in one step, to the approver's uid.
    expect(await claimPairing(db, result.code, result.secret, TABLET, NOW)).toEqual({
      status: 'ready',
      uid: 'leader-1',
      deviceName: null,
      claimedAt: NOW,
    });
  });

  it('carries the name the link was made with, and none for a pairing nobody approved', async () => {
    const db = team();
    const named = await startPairing(db, NOW, 'leader-1', ' Welcome desk ');
    if (named === 'busy') throw new Error('unexpected busy');
    expect(await claimPairing(db, named.code, named.secret, TABLET, NOW)).toMatchObject({
      deviceName: 'Welcome desk',
    });

    // An ordinary code has nobody to name it yet: the name comes with approval.
    const plain = await startPairing(db, NOW, null, 'Ignored');
    if (plain === 'busy') throw new Error('unexpected busy');
    expect(db.get(`kioskPairings/${plain.code}`)!.deviceName).toBeNull();
  });

  it('still stores only a hash of the secret', async () => {
    // The link is a credential that travels in a URL and sits in a management
    // console. What is at rest here must not be the thing that opens it.
    const db = team();
    const result = await startPairing(db, NOW, 'leader-1');
    if (result === 'busy') throw new Error('unexpected busy');

    expect(JSON.stringify(db.get(`kioskPairings/${result.code}`))).not.toContain(result.secret);
  });

  it('lives an hour, because a factory reset happens in between', async () => {
    const db = team();
    const result = await startPairing(db, NOW, 'leader-1');
    if (result === 'busy') throw new Error('unexpected busy');
    expect(result.expiresInSeconds).toBe(Math.floor(PAIRING_LINK_TTL_MS / 1000));

    // Well past the ordinary ten minutes, and still good.
    const halfway = new Date(NOW.getTime() + PAIRING_TTL_MS * 3);
    expect(await claimPairing(db, result.code, result.secret, TABLET, halfway)).toMatchObject({
      status: 'ready',
    });

    // And stale by the afternoon, so one left in somebody's notes is no use.
    const tomorrow = new Date(NOW.getTime() + PAIRING_LINK_TTL_MS + 1);
    expect(await claimPairing(db, result.code, result.secret, TABLET, tomorrow)).toEqual({
      status: 'expired',
    });
  });

  it('pairs one tablet: the same link on a second one collects nothing', async () => {
    const db = team();
    const link = await startPairing(db, NOW, 'leader-1');
    if (link === 'busy') throw new Error('unexpected busy');

    // Both at once, which is what two tablets staged from one policy do.
    const claims = await Promise.all([
      claimPairing(db, link.code, link.secret, TABLET, NOW),
      claimPairing(db, link.code, link.secret, 'kiosk-other-0002', NOW),
    ]);
    expect(claims.map((claim) => claim.status).sort()).toEqual(['not-found', 'ready']);

    const paired = claims[0].status === 'ready' ? TABLET : 'kiosk-other-0002';
    const refused = paired === TABLET ? 'kiosk-other-0002' : TABLET;
    expect(await claimPairing(db, link.code, link.secret, refused, NOW)).toEqual({
      status: 'not-found',
    });
    // The one that has it may still retry a claim whose answer it never saw.
    expect(await claimPairing(db, link.code, link.secret, paired, NOW)).toMatchObject({
      status: 'ready',
    });
  });

  it('is no use once the leader who made it may no longer pair a kiosk', async () => {
    for (const since of [{ active: false }, { role: 'viewer' }]) {
      const db = team();
      const link = await startPairing(db, NOW, 'leader-1');
      if (link === 'busy') throw new Error('unexpected busy');
      await db.doc('users/leader-1').set(since, { merge: true });

      expect(await claimPairing(db, link.code, link.secret, TABLET, NOW)).toEqual({
        status: 'expired',
      });
    }
  });

  it('keeps answering the kiosk that claimed it, whatever became of the leader since', async () => {
    const db = team();
    const link = await startPairing(db, NOW, 'leader-1');
    if (link === 'busy') throw new Error('unexpected busy');
    await claimPairing(db, link.code, link.secret, TABLET, NOW);
    await db.doc('users/leader-1').set({ active: false }, { merge: true });

    expect(await claimPairing(db, link.code, link.secret, TABLET, NOW)).toMatchObject({
      status: 'ready',
    });
  });

  it('leaves the ordinary pairing exactly as it was', async () => {
    const db = team();
    const plain = await started(db);
    expect(db.get(`kioskPairings/${plain.code}`)!.status).toBe('pending');
    expect(plain.expiresInSeconds).toBe(Math.floor(PAIRING_TTL_MS / 1000));
    expect(await claimPairing(db, plain.code, plain.secret, TABLET, NOW)).toEqual({ status: 'pending' });
  });

  it('can be made however many strangers are holding codes, and the other way about', async () => {
    // Anybody may load /kiosk; only somebody on the team may make a link.
    const db = team();
    for (let i = 0; i < MAX_LIVE_PAIRINGS; i += 1) await started(db);
    expect(await startPairing(db, NOW)).toBe('busy');

    for (let i = 0; i < MAX_LIVE_PAIRINGS; i += 1) {
      expect(await startPairing(db, NOW, 'leader-1')).not.toBe('busy');
    }
    expect(await startPairing(db, NOW, 'leader-1')).toBe('busy');
  });

  it('leaves the lobby its codes while twenty links are out', async () => {
    const db = team();
    for (let i = 0; i < MAX_LIVE_PAIRINGS; i += 1) await startPairing(db, NOW, 'leader-1');
    expect(await startPairing(db, NOW)).not.toBe('busy');
  });

  it('gives its place back once a tablet has used it', async () => {
    // A day of setting tablets up, one after another, inside the one hour.
    const db = team();
    for (let i = 0; i < MAX_LIVE_PAIRINGS + 5; i += 1) {
      const link = await startPairing(db, NOW, 'leader-1');
      if (link === 'busy') throw new Error(`refused at ${i}`);
      expect(
        await claimPairing(db, link.code, link.secret, `kiosk-hall-${i}`, NOW),
      ).toMatchObject({ status: 'ready' });
    }
  });

  it('does not let an approval move a code out of the strangers’ twenty', async () => {
    const db = team();
    const { code } = await started(db);
    await approvePairing(db, code, 'leader-1', NOW);
    for (let i = 1; i < MAX_LIVE_PAIRINGS; i += 1) await started(db);
    expect(await startPairing(db, NOW)).toBe('busy');
  });
});

describe('approvePairing', () => {
  it('records the approver and normalizes what they typed', async () => {
    const db = team();
    const { code } = await started(db);

    expect(await approvePairing(db, ` ${code.toLowerCase()} `, 'staff-1', NOW)).toBe('approved');
    expect(db.get(`kioskPairings/${code}`)).toMatchObject({
      status: 'approved',
      approvedBy: 'staff-1',
    });
  });

  it('answers not-found and expired as statuses, not throws', async () => {
    const db = team();
    const { code } = await started(db);

    expect(await approvePairing(db, 'AAAAAA', 'staff-1', NOW)).toBe('not-found');
    expect(await approvePairing(db, 'short', 'staff-1', NOW)).toBe('not-found');
    expect(await approvePairing(db, code, 'staff-1', LATER)).toBe('expired');
  });

  it('carries the name the approver gave to the claim, tidied', async () => {
    const db = team();
    const { code, secret } = await started(db);

    await approvePairing(db, code, 'staff-1', NOW, '  Nursery   door ');
    expect(await claimPairing(db, code, secret, TABLET, NOW)).toEqual({
      status: 'ready',
      uid: 'staff-1',
      deviceName: 'Nursery door',
      claimedAt: NOW,
    });
  });

  it('keeps the first approver\u2019s name when a second approves without one', async () => {
    const db = team();
    const { code, secret } = await started(db);

    await approvePairing(db, code, 'staff-1', NOW, 'Lobby');
    await approvePairing(db, code, 'staff-2', NOW, '   ');
    expect(await claimPairing(db, code, secret, TABLET, NOW)).toEqual({
      status: 'ready',
      uid: 'staff-2',
      deviceName: 'Lobby',
      claimedAt: NOW,
    });
  });
});

describe('approvePairing, once a kiosk has collected the code', () => {
  it('tells somebody else no kiosk is showing it, and keeps who really approved', async () => {
    const db = team();
    const { code, secret } = await started(db);
    await approvePairing(db, code, 'staff-1', NOW, 'Lobby');
    await claimPairing(db, code, secret, TABLET, NOW);

    expect(await approvePairing(db, code, 'staff-2', NOW, 'Nursery door')).toBe('not-found');
    expect(db.get(`kioskPairings/${code}`)).toMatchObject({
      approvedBy: 'staff-1',
      deviceName: 'Lobby',
    });
    // A double tap that lost the race with the kiosk's own poll.
    expect(await approvePairing(db, code, 'staff-1', NOW)).toBe('approved');
  });
});

describe('claimPairing', () => {
  it('is pending before approval, ready after, and repeatable — the lost-response retry', async () => {
    const db = team();
    const { code, secret } = await started(db);

    expect(await claimPairing(db, code, secret, TABLET, NOW)).toEqual({ status: 'pending' });

    await approvePairing(db, code, 'staff-1', NOW);
    const ready = { status: 'ready', uid: 'staff-1', deviceName: null, claimedAt: NOW };
    expect(await claimPairing(db, code, secret, TABLET, NOW)).toEqual(ready);
    // The kiosk's first claim response fell on the floor; the retry succeeds.
    // It says when the first one was, which is how a retry is told from a pairing again.
    const aMinuteOn = new Date(NOW.getTime() + 60_000);
    expect(await claimPairing(db, code, secret, TABLET, aMinuteOn)).toEqual(ready);
  });

  it('treats a wrong secret exactly like an unknown code', async () => {
    const db = team();
    const { code } = await started(db);
    await approvePairing(db, code, 'staff-1', NOW);

    expect(await claimPairing(db, code, 'wrong-secret', TABLET, NOW)).toEqual({ status: 'not-found' });
  });

  it('refuses an expired pairing even with the right secret', async () => {
    const db = team();
    const { code, secret } = await started(db);
    await approvePairing(db, code, 'staff-1', NOW);

    expect(await claimPairing(db, code, secret, TABLET, LATER)).toEqual({ status: 'expired' });
  });
});
