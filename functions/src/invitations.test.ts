/**
 * Invitations, and the four things about them that must not drift.
 *
 * The token is a bearer credential: whoever holds it becomes a counselor. So
 * these are less about shapes than about the properties that make a link safe
 * to send in a text message — the plaintext is never stored, re-minting takes
 * the old one out, a spent one stays spent, and an inviter who has since been
 * taken off a gathering cannot still seed people onto it.
 */
import { describe, expect, it, vi } from 'vitest';
import { Timestamp } from 'firebase-admin/firestore';
import { FakeFirestore } from './testing/fakeFirestore.js';
import { redeemLinkForCaller } from './access.js';
import type { TransactionLike } from './firestore.js';
import {
  ACCESS_REQUEST_LIFE_MS,
  asToken,
  backfillInvitedBy,
  CLAIM_LIFE_MS,
  countLiveLinks,
  createLink,
  extendingExceedsCap,
  hashToken,
  isChainKey,
  linkId,
  MAX_GATHERINGS,
  MAX_LIVE_LINKS,
  mintToken,
  placeOnGatherings,
  QR_LIFE_MS,
  readLink,
  recordRedemption,
  redeemOnce,
  refreshLink,
  resolveChainNames,
  sanitizeGatherings,
  sanitizeLabel,
  sweepAccessRequests,
} from './invitations.js';

const NOW = new Date('2026-09-06T14:00:00Z');
const MIRIAM = 'uid-miriam';
const RUTH = 'uid-ruth';

/** Miriam on the core team and Ruth an admin, since a link stands on its maker. */
function team(): FakeFirestore {
  const db = new FakeFirestore();
  db.seed(`users/${MIRIAM}`, { role: 'core', active: true });
  db.seed(`users/${RUTH}`, { role: 'admin', active: true });
  return db;
}

/** What the Team screen writes: the flag and nothing on their invitations. */
function setActive(db: FakeFirestore, uid: string, active: boolean): Promise<unknown> {
  return db.doc(`users/${uid}`).update({ active });
}

function stamp(at: Date): Timestamp {
  return Timestamp.fromDate(at);
}

/** The same database with reads that take a moment, counting how many overlap. */
function overlapping(db: FakeFirestore): { db: FakeFirestore; peak: () => number } {
  let inFlight = 0;
  let peak = 0;
  const slowly = async <T>(read: () => Promise<T>): Promise<T> => {
    inFlight += 1;
    peak = Math.max(peak, inFlight);
    await new Promise((resolve) => setTimeout(resolve, 0));
    inFlight -= 1;
    return read();
  };
  const watched = {
    doc: (path: string) => {
      const ref = db.doc(path);
      return { ...ref, get: () => slowly(() => ref.get()) };
    },
    runTransaction: <T>(update: (transaction: TransactionLike) => Promise<T>) =>
      db.runTransaction((tx) => update({ ...tx, get: (ref) => slowly(() => tx.get(ref)) })),
  };
  return { db: watched as unknown as FakeFirestore, peak: () => peak };
}

describe('tokens', () => {
  it('mints something long, url-safe and never the same twice', () => {
    const first = mintToken();
    expect(asToken(first)).toBe(first);
    expect(first).not.toBe(mintToken());
  });

  it('refuses anything that could be a path, a paste or a probe', () => {
    expect(asToken('a/b')).toBeNull();
    expect(asToken('short')).toBeNull();
    expect(asToken('x'.repeat(65))).toBeNull();
    expect(asToken(42)).toBeNull();
    expect(asToken(null)).toBeNull();
  });

  it('keys the document by the hash, so the token itself is never written', async () => {
    const db = new FakeFirestore();
    const { token, id } = await createLink(db, {
      invitedBy: MIRIAM,
      label: 'Jo, nursery',
      gatherings: [],
      life: 'link',
      now: NOW,
    });

    expect(id).toBe(`link_${hashToken(token)}`);
    const stored = JSON.stringify([...db.data.entries()]);
    expect(stored).not.toContain(token);
  });
});

describe('a row somebody wrote by hand', () => {
  // Firestore throws on a path with a slash too many. An admin who left one of
  // these behind would have stopped the whole team making links.
  it.each(['link_zzz', `link_${'a'.repeat(64)}`])('does not stop anybody making links: %s', async (id) => {
    const db = new FakeFirestore();
    db.seed(`invitations/${id}`, { kind: 'link', invitedBy: 'x/y', role: 'counselor' });
    const doc = db.doc.bind(db);
    vi.spyOn(db, 'doc').mockImplementation((path) => {
      if (path.split('/').length !== 2) throw new Error(`"${path}" is not a document`);
      return doc(path);
    });

    // The count every Create and Extend starts with.
    await expect(countLiveLinks(db, NOW)).resolves.toBe(0);
  });

  it('is not extended into a link', async () => {
    const db = new FakeFirestore();
    db.seed('invitations/link_zzz', { kind: 'link', invitedBy: MIRIAM, role: 'counselor' });

    expect(
      await refreshLink(db, { id: 'link_zzz', mintedBy: MIRIAM, life: 'link', now: NOW }),
    ).toBeNull();
  });
});

describe('sanitising what an inviter typed', () => {
  it('keeps a label as words and refuses an empty one', () => {
    expect(sanitizeLabel('  Jo, nursery, Marie’s daughter  ')).toBe('Jo, nursery, Marie’s daughter');
    expect(sanitizeLabel('   ')).toBeNull();
    expect(sanitizeLabel(undefined)).toBeNull();
    expect(sanitizeLabel('x'.repeat(200))).toHaveLength(80);
  });

  it('refuses a chain key that would address a different collection', () => {
    expect(isChainKey('sunday-school')).toBe(true);
    expect(isChainKey('a/b')).toBe(false);
    expect(isChainKey('..')).toBe(false);
    expect(isChainKey('')).toBe(false);
    // Reserved: the join would put somebody on the team, then fail, and leave
    // the link unused for the next person.
    expect(isChainKey('__x__')).toBe(false);
  });

  it('dedupes gatherings and caps the list', () => {
    expect(sanitizeGatherings(['a', 'a', 'b'])).toEqual(['a', 'b']);
    expect(sanitizeGatherings(['ok', 'bad/key'])).toEqual(['ok']);
    expect(sanitizeGatherings(Array.from({ length: 40 }, (_, i) => `c${i}`))).toHaveLength(
      MAX_GATHERINGS,
    );
    expect(sanitizeGatherings('not a list')).toEqual([]);
  });
});

describe('reading a link', () => {
  it('opens for a live token and says which kind of no for every other', async () => {
    const db = team();
    const { token, id } = await createLink(db, {
      invitedBy: MIRIAM,
      label: 'Jo',
      gatherings: ['sunday-school'],
      life: 'link',
      now: NOW,
    });

    expect((await readLink(db, token, NOW)).status).toBe('ok');

    // Ten minutes is the QR's whole safety property, so an expiry has to bite.
    const qr = await createLink(db, {
      invitedBy: MIRIAM,
      label: 'Jo at the door',
      gatherings: [],
      life: 'qr',
      now: NOW,
    });
    const afterwards = new Date(NOW.getTime() + QR_LIFE_MS + 1);
    expect((await readLink(db, qr.token, afterwards)).status).toBe('expired');

    await recordRedemption(db, {
      id,
      uid: 'uid-jo',
      email: 'jo@example.org',
      name: 'Jo Smith',
      placement: { placed: ['sunday-school'], skipped: [] },
      now: NOW,
    });
    expect((await readLink(db, token, NOW)).status).toBe('spent');

    expect((await readLink(db, mintToken(), NOW)).status).toBe('not-found');
  });
});

describe('a link stands on whoever made it', () => {
  const link = (db: FakeFirestore, invitedBy = MIRIAM) =>
    createLink(db, { invitedBy, label: 'Jo, nursery', gatherings: [], life: 'link', now: NOW });
  const status = async (db: FakeFirestore, token: string, at = NOW) =>
    (await readLink(db, token, at)).status;

  it('stops opening when its maker is suspended, and opens again when they are let back in', async () => {
    const db = team();
    const { token, id } = await link(db);
    const before = db.get(`invitations/${id}`);

    await setActive(db, MIRIAM, false);
    expect(await status(db, token)).toBe('stopped');

    // Nothing was written on the link, so there is nothing for a restore, or
    // the Undo on the toast, to put back.
    expect(db.get(`invitations/${id}`)).toEqual(before);
    await setActive(db, MIRIAM, true);
    expect(await status(db, token)).toBe('ok');
  });

  it('leaves everybody else’s links alone', async () => {
    const db = team();
    const ruths = await link(db, RUTH);

    await setActive(db, MIRIAM, false);

    expect(await status(db, ruths.token)).toBe('ok');
  });

  it('does not open for a maker whose profile is not there', async () => {
    const db = new FakeFirestore();
    const { token } = await link(db);
    expect(await status(db, token)).toBe('stopped');
  });

  it('says a used link was used, and not that it stopped, to whoever used it', async () => {
    const db = team();
    const { token, id } = await link(db);
    await recordRedemption(db, {
      id,
      uid: 'uid-jo',
      email: 'jo@example.org',
      name: 'Jo Smith',
      placement: { placed: [], skipped: [] },
      now: NOW,
    });

    await setActive(db, MIRIAM, false);

    expect(await status(db, token)).toBe('spent');
  });

  it('says it stopped even once it would have run out, and that it ran out once they are back', async () => {
    // "Ask whoever sent it" is the expired answer, and the wrong one here.
    const db = team();
    const { token } = await link(db);
    const october = new Date(NOW.getTime() + 30 * 86_400_000);

    await setActive(db, MIRIAM, false);
    expect(await status(db, token, october)).toBe('stopped');

    await setActive(db, MIRIAM, true);
    expect(await status(db, token, october)).toBe('expired');
  });

  it('is the admin’s once an admin extends it, whoever the invitation came from', async () => {
    const db = team();
    const miriams = await link(db);
    await setActive(db, MIRIAM, false);

    const extended = await refreshLink(db, {
      id: miriams.id,
      mintedBy: RUTH,
      life: 'link',
      now: NOW,
    });

    expect(await status(db, extended!.token)).toBe('ok');
    // The row still says whose idea it was.
    expect(db.get(`invitations/${extended!.id}`)).toMatchObject({
      invitedBy: MIRIAM,
      mintedBy: RUTH,
    });

    await setActive(db, RUTH, false);
    expect(await status(db, extended!.token)).toBe('stopped');
  });

  it('stands on the inviter where it was made before the maker was kept', async () => {
    const db = team();
    const { token, id } = await link(db);
    const { mintedBy: _, ...older } = db.get(`invitations/${id}`)!;
    db.seed(`invitations/${id}`, older);

    expect(await status(db, token)).toBe('ok');
    await setActive(db, MIRIAM, false);
    expect(await status(db, token)).toBe('stopped');
  });
});

describe('re-minting', () => {
  it('carries the invitation across and takes the old token out with it', async () => {
    const db = team();
    const first = await createLink(db, {
      invitedBy: MIRIAM,
      label: 'Jo, nursery',
      gatherings: ['sunday-school'],
      life: 'link',
      now: NOW,
    });

    const later = new Date(NOW.getTime() + 86_400_000);
    const second = await refreshLink(db, {
      id: first.id,
      mintedBy: MIRIAM,
      life: 'qr',
      now: later,
    });

    expect(second).not.toBeNull();
    expect(second!.token).not.toBe(first.token);
    // The row moved, and there is never a moment when two tokens open it.
    expect((await readLink(db, first.token, later)).status).toBe('not-found');
    expect((await readLink(db, second!.token, later)).status).toBe('ok');

    const row = db.get(`invitations/${second!.id}`)!;
    expect(row.label).toBe('Jo, nursery');
    expect(row.gatherings).toEqual(['sunday-school']);
    expect(row.invitedBy).toBe(MIRIAM);
    expect(row.role).toBe('counselor');
    // Extending a link is not inviting somebody again.
    expect(row.invitedAt).toEqual(stamp(NOW));
    expect((row.tokenExpiresAt as Timestamp).toMillis()).toBe(later.getTime() + QR_LIFE_MS);
  });

  it('leaves one live token when it is extended twice at once', async () => {
    const db = team();
    const first = await createLink(db, {
      invitedBy: MIRIAM,
      label: 'Jo, nursery',
      gatherings: [],
      life: 'link',
      now: NOW,
    });

    // The inviter on her phone, and an admin on theirs.
    const minted = await Promise.all([
      refreshLink(db, { id: first.id, mintedBy: MIRIAM, life: 'link', now: NOW }),
      refreshLink(db, { id: first.id, mintedBy: RUTH, life: 'qr', now: NOW }),
    ]);

    expect(minted.filter((each) => each !== null)).toHaveLength(1);
    expect(await countLiveLinks(db, NOW)).toBe(1);
  });

  it('carries the role a link was minted for', async () => {
    const db = new FakeFirestore();
    const first = await createLink(db, {
      invitedBy: MIRIAM,
      label: 'Sam, new coordinator',
      gatherings: [],
      life: 'link',
      now: NOW,
      role: 'core',
    });
    expect(db.get(`invitations/${first.id}`)!.role).toBe('core');

    const second = await refreshLink(db, {
      id: first.id,
      mintedBy: MIRIAM,
      life: 'link',
      now: NOW,
    });
    expect(db.get(`invitations/${second!.id}`)!.role).toBe('core');
  });

  it('refuses to reissue a redeemed invitation — that record is not a credential', async () => {
    const db = new FakeFirestore();
    const { id } = await createLink(db, {
      invitedBy: MIRIAM,
      label: 'Jo',
      gatherings: [],
      life: 'link',
      now: NOW,
    });
    await recordRedemption(db, {
      id,
      uid: 'uid-jo',
      email: 'jo@example.org',
      name: null,
      placement: { placed: [], skipped: [] },
      now: NOW,
    });

    expect(await refreshLink(db, { id, mintedBy: MIRIAM, life: 'link', now: NOW })).toBeNull();
  });

  it('refuses an id that is not a link at all', async () => {
    const db = new FakeFirestore();
    db.seed('invitations/sam@example,org', { email: 'sam@example.org', role: 'counselor' });
    expect(
      await refreshLink(db, { id: 'sam@example,org', mintedBy: MIRIAM, life: 'link', now: NOW }),
    ).toBeNull();
  });
});

describe('the live-link cap', () => {
  it('counts unredeemed links and nothing else', async () => {
    const db = team();
    db.seed('invitations/sam@example,org', { email: 'sam@example.org', role: 'counselor' });

    const first = await createLink(db, {
      invitedBy: MIRIAM,
      label: 'One',
      gatherings: [],
      life: 'link',
      now: NOW,
    });
    await createLink(db, {
      invitedBy: MIRIAM,
      label: 'Two',
      gatherings: [],
      life: 'link',
      now: NOW,
    });
    expect(await countLiveLinks(db, NOW)).toBe(2);

    await recordRedemption(db, {
      id: first.id,
      uid: 'uid-jo',
      email: 'jo@example.org',
      name: null,
      placement: { placed: [], skipped: [] },
      now: NOW,
    });
    expect(await countLiveLinks(db, NOW)).toBe(1);
  });

  it('does not count an expired one, so a cap cannot become a trap', async () => {
    const db = team();
    await createLink(db, {
      invitedBy: MIRIAM,
      label: 'March, never sent',
      gatherings: [],
      life: 'link',
      now: NOW,
    });

    const april = new Date(NOW.getTime() + 40 * 86_400_000);
    expect(await countLiveLinks(db, NOW)).toBe(1);
    expect(await countLiveLinks(db, april)).toBe(0);
  });

  it('does not count the links of somebody who has been suspended', async () => {
    const db = team();
    for (const [label, invitedBy] of [
      ['Jo', MIRIAM],
      ['Sam', MIRIAM],
      ['Lee', RUTH],
    ] as const) {
      await createLink(db, { invitedBy, label, gatherings: [], life: 'link', now: NOW });
    }
    expect(await countLiveLinks(db, NOW)).toBe(3);

    await setActive(db, MIRIAM, false);
    expect(await countLiveLinks(db, NOW)).toBe(1);
  });
});

describe('one link, one person', () => {
  const caller = (name: string) => ({
    uid: `uid-${name}`,
    email: `${name}@example.org`,
    displayName: name,
  });

  async function invited() {
    const db = new FakeFirestore();
    db.seed(`users/${MIRIAM}`, { role: 'core', active: true });
    db.seed('eventSeries/sunday-school', { title: 'Sunday School' });
    const link = await createLink(db, {
      invitedBy: MIRIAM,
      label: 'Jo, nursery',
      gatherings: ['sunday-school'],
      life: 'link',
      now: NOW,
    });
    const join = (name: string) =>
      redeemOnce(db, { token: link.token, uid: `uid-${name}`, now: NOW }, () =>
        redeemLinkForCaller(db, caller(name), link.token, NOW, []),
      );
    return { db, link, join };
  }

  it('admits one of two people who press Join at the same moment', async () => {
    const { db, join } = await invited();

    const results = await Promise.all([join('jo'), join('sam')]);

    expect(results.map((each) => each.linkStatus).sort()).toEqual(['ok', 'spent']);
    expect(['uid-jo', 'uid-sam'].filter((uid) => db.get(`users/${uid}`))).toHaveLength(1);
  });

  it('tells the person it admitted the same thing again when the first answer was lost', async () => {
    const { join } = await invited();
    const first = await join('jo');
    const again = await join('jo');

    expect(again).toEqual(first);
    expect(again).toMatchObject({
      status: 'granted',
      linkStatus: 'ok',
      placed: [{ title: 'Sunday School', oneOffAt: null }],
    });
    // Single-use is still single-use for everybody else.
    expect((await join('sam')).linkStatus).toBe('spent');
  });

  it('is not used up by a suspended person it refused', async () => {
    const { db, join } = await invited();
    db.seed('users/uid-lee', { role: 'counselor', active: false });

    expect((await join('lee')).status).toBe('inactive');
    expect((await join('jo')).status).toBe('granted');
  });

  it('is not used up by somebody who tried it while its maker was suspended', async () => {
    const { db, join } = await invited();
    await setActive(db, MIRIAM, false);

    expect(await join('jo')).toMatchObject({ status: 'not-on-roster', linkStatus: 'stopped' });
    expect(db.get('users/uid-jo')).toBeUndefined();

    // Let back in, and the link is anybody's again, not held by the first try.
    await setActive(db, MIRIAM, true);
    expect((await join('sam')).status).toBe('granted');
  });

  it('cannot be extended while somebody is joining on it, and is free again if they never finish', async () => {
    const { db, link } = await invited();
    const died = redeemOnce(db, { token: link.token, uid: 'uid-jo', now: NOW }, () =>
      Promise.reject(new Error('the connection to Firestore dropped')),
    );
    await expect(died).rejects.toThrow();

    // Extending now would put out a second token for somebody half-way in.
    const extend = (now: Date) =>
      refreshLink(db, { id: link.id, mintedBy: MIRIAM, life: 'link', now });
    expect(await extend(NOW)).toBeNull();
    const later = new Date(NOW.getTime() + CLAIM_LIFE_MS);
    expect(await extend(later)).not.toBeNull();
  });
});

describe('extending against the cap', () => {
  it('takes a place for a link that had run out, and none for one still open', async () => {
    const db = team();
    const mint = (label: string, now: Date) =>
      createLink(db, { invitedBy: MIRIAM, label, gatherings: [], life: 'link', now });
    const held = (id: string) => db.get(`invitations/${id}`)!;

    const dead = await mint('March, never sent', new Date(NOW.getTime() - 40 * 86_400_000));
    const live = await mint('One', NOW);
    for (let i = 1; i < MAX_LIVE_LINKS - 1; i += 1) await mint(`More ${i}`, NOW);
    expect(await extendingExceedsCap(db, held(dead.id), NOW)).toBe(false);

    await mint('The twentieth', NOW);
    expect(await extendingExceedsCap(db, held(dead.id), NOW)).toBe(true);
    // Extending or showing a QR for a link that still works replaces it.
    expect(await extendingExceedsCap(db, held(live.id), NOW)).toBe(false);
  });

  it('takes a place for a link whose maker has been suspended, too', async () => {
    const db = team();
    const miriams = await createLink(db, {
      invitedBy: MIRIAM,
      label: 'Jo',
      gatherings: [],
      life: 'link',
      now: NOW,
    });
    const held = db.get(`invitations/${miriams.id}`)!;
    for (let i = 0; i < MAX_LIVE_LINKS; i += 1) {
      await createLink(db, {
        invitedBy: RUTH,
        label: `More ${i}`,
        gatherings: [],
        life: 'link',
        now: NOW,
      });
    }
    // It still opens, so replacing it puts out nothing more.
    expect(await extendingExceedsCap(db, held, NOW)).toBe(false);

    await setActive(db, MIRIAM, false);
    expect(await extendingExceedsCap(db, held, NOW)).toBe(true);
  });
});

describe('placing somebody on the gatherings their invitation named', () => {
  function withInviter(role: string, active = true): FakeFirestore {
    const db = new FakeFirestore();
    db.seed(`users/${MIRIAM}`, { role, active, email: 'miriam@example.org' });
    return db;
  }

  it('adds them to a restricted chain the inviter is on', async () => {
    const db = withInviter('core');
    db.seed('eventAccess/sunday-school', {
      chainKey: 'sunday-school',
      restricted: true,
      members: [MIRIAM],
    });

    const outcome = await placeOnGatherings(db, {
      uid: 'uid-jo',
      invitedBy: MIRIAM,
      gatherings: ['sunday-school'],
      now: NOW,
    });

    expect(outcome).toEqual({ placed: ['sunday-school'], skipped: [] });
    expect(db.get('eventAccess/sunday-school')!.members).toEqual([MIRIAM, 'uid-jo']);
  });

  it('skips a chain the inviter has since been taken off — the one way this could escalate', async () => {
    const db = withInviter('core');
    db.seed('eventAccess/sunday-school', {
      chainKey: 'sunday-school',
      restricted: true,
      members: ['uid-dana'],
    });

    const outcome = await placeOnGatherings(db, {
      uid: 'uid-jo',
      invitedBy: MIRIAM,
      gatherings: ['sunday-school'],
      now: NOW,
    });

    expect(outcome).toEqual({ placed: [], skipped: ['sunday-school'] });
    expect(db.get('eventAccess/sunday-school')!.members).toEqual(['uid-dana']);
  });

  it('skips it for a suspended inviter too, however senior they were', async () => {
    const db = withInviter('admin', false);
    db.seed('eventAccess/sunday-school', { restricted: true, members: [] });

    const outcome = await placeOnGatherings(db, {
      uid: 'uid-jo',
      invitedBy: MIRIAM,
      gatherings: ['sunday-school'],
      now: NOW,
    });
    expect(outcome.skipped).toEqual(['sunday-school']);
  });

  it('skips it for an inviter since made a viewer, who may add nobody', async () => {
    const seat = { chainKey: 'sunday-school', restricted: true, members: [MIRIAM] };
    const place = (db: FakeFirestore) =>
      placeOnGatherings(db, {
        uid: 'uid-jo',
        invitedBy: MIRIAM,
        gatherings: ['sunday-school'],
        now: NOW,
      });

    const viewer = withInviter('viewer');
    viewer.seed('eventAccess/sunday-school', seat);
    expect(await place(viewer)).toEqual({ placed: [], skipped: ['sunday-school'] });
    expect(viewer.get('eventAccess/sunday-school')!.members).toEqual([MIRIAM]);

    // A counselor on the gathering may add somebody by hand, so also this way.
    const counselor = withInviter('counselor');
    counselor.seed('eventAccess/sunday-school', seat);
    expect((await place(counselor)).placed).toEqual(['sunday-school']);
  });

  it('lets an admin place on a chain they are not on — the break-glass, as everywhere else', async () => {
    const db = withInviter('admin');
    db.seed('eventAccess/sunday-school', { restricted: true, members: ['uid-dana'] });

    const outcome = await placeOnGatherings(db, {
      uid: 'uid-jo',
      invitedBy: MIRIAM,
      gatherings: ['sunday-school'],
      now: NOW,
    });
    expect(outcome.placed).toEqual(['sunday-school']);
  });

  it('counts an unrestricted gathering as placed, because "you are on it" is true', async () => {
    const db = withInviter('core');
    // No document at all, and a document that was reopened: both are open.
    db.seed('eventAccess/friday', { restricted: false, members: [] });

    const outcome = await placeOnGatherings(db, {
      uid: 'uid-jo',
      invitedBy: MIRIAM,
      gatherings: ['nursery', 'friday'],
      now: NOW,
    });

    expect(outcome).toEqual({ placed: ['nursery', 'friday'], skipped: [] });
    // Nothing is written to a fence that is not there.
    expect(db.writtenPaths('eventAccess')).toEqual([]);
  });

  it('writes nothing when they are already on it', async () => {
    const db = withInviter('core');
    db.seed('eventAccess/sunday-school', { restricted: true, members: [MIRIAM, 'uid-jo'] });

    const outcome = await placeOnGatherings(db, {
      uid: 'uid-jo',
      invitedBy: MIRIAM,
      gatherings: ['sunday-school'],
      now: NOW,
    });

    expect(outcome.placed).toEqual(['sunday-school']);
    expect(db.writtenPaths('eventAccess')).toEqual([]);
  });

  it('keeps everybody when several people redeem for one gathering in the same second', async () => {
    const db = withInviter('core');
    db.seed('eventAccess/sunday-school', {
      chainKey: 'sunday-school',
      restricted: true,
      members: [MIRIAM],
    });

    const arrivals = ['uid-jo', 'uid-sam', 'uid-pat'];
    const outcomes = await Promise.all(
      arrivals.map((uid) =>
        placeOnGatherings(db, {
          uid,
          invitedBy: MIRIAM,
          gatherings: ['sunday-school'],
          now: NOW,
        }),
      ),
    );

    for (const outcome of outcomes) expect(outcome.placed).toEqual(['sunday-school']);
    expect([...(db.get('eventAccess/sunday-school')!.members as string[])].sort()).toEqual(
      [MIRIAM, ...arrivals].sort(),
    );
  });

  it('asks about every chain at once and still answers in the order they were named', async () => {
    const db = withInviter('core');
    db.seed('eventAccess/a', { restricted: true, members: ['uid-dana'] });
    db.seed('eventAccess/b', { restricted: true, members: [MIRIAM] });
    db.seed('eventAccess/d', { restricted: true, members: [] });
    const watched = overlapping(db);

    const outcome = await placeOnGatherings(watched.db, {
      uid: 'uid-jo',
      invitedBy: MIRIAM,
      gatherings: ['a', 'b', 'c', 'd'],
      now: NOW,
    });

    expect(outcome).toEqual({ placed: ['b', 'c'], skipped: ['a', 'd'] });
    expect(db.writtenPaths('eventAccess')).toEqual(['eventAccess/b']);
    expect(watched.peak()).toBe(4);
  });

  it('never turns a chain key into a path', async () => {
    const db = withInviter('admin');
    const outcome = await placeOnGatherings(db, {
      uid: 'uid-jo',
      invitedBy: MIRIAM,
      gatherings: ['../users/uid-jo'],
      now: NOW,
    });
    expect(outcome).toEqual({ placed: [], skipped: [] });
    expect(db.writes).toEqual([]);
  });
});

describe('naming a gathering on the grant screen', () => {
  it('reads a series title, an event title, and falls back to the key', async () => {
    const db = new FakeFirestore();
    db.seed('eventSeries/sunday-school', { title: 'Sunday School' });
    db.seed('events/youth-root', { title: 'Youth night', mode: 'recurring' });

    expect(await resolveChainNames(db, ['sunday-school', 'youth-root', 'mystery'])).toEqual({
      'sunday-school': { title: 'Sunday School', oneOffAt: null },
      'youth-root': { title: 'Youth night', oneOffAt: null },
      // An unnamed gathering on a grant screen is better than a blank.
      mystery: { title: 'mystery', oneOffAt: null },
    });
  });

  it('asks about every gathering at once', async () => {
    const db = new FakeFirestore();
    db.seed('eventSeries/a', { title: 'A' });
    db.seed('events/b', { title: 'B' });
    const watched = overlapping(db);

    const names = await resolveChainNames(watched.db, ['a', 'b', 'c', 'a']);

    expect(Object.keys(names)).toEqual(['a', 'b', 'c']);
    expect(watched.peak()).toBe(3);
  });

  it('dates a one-off, because "the retreat" and "the retreat on the 12th" are different grants', async () => {
    const db = new FakeFirestore();
    const when = new Date('2026-09-12T16:00:00Z');
    db.seed('events/retreat-2026', {
      title: 'Autumn retreat',
      mode: 'oneoff',
      startAt: stamp(when),
    });

    expect(await resolveChainNames(db, ['retreat-2026'])).toEqual({
      'retreat-2026': { title: 'Autumn retreat', oneOffAt: when.getTime() },
    });
  });
});

describe('what a redemption leaves behind', () => {
  it('stamps who arrived, under which address, and what they were put on', async () => {
    const db = new FakeFirestore();
    const { id } = await createLink(db, {
      invitedBy: MIRIAM,
      label: 'Jo, nursery',
      gatherings: ['sunday-school', 'nursery'],
      life: 'link',
      now: NOW,
    });

    await recordRedemption(db, {
      id,
      uid: 'uid-jo',
      email: 'jo.smith84@gmail.com',
      name: 'Jo Smith',
      placement: { placed: ['nursery'], skipped: ['sunday-school'] },
      now: NOW,
    });

    expect(db.get(`invitations/${id}`)).toMatchObject({
      resolvedAt: stamp(NOW),
      redeemedBy: 'uid-jo',
      redeemedEmail: 'jo.smith84@gmail.com',
      redeemedName: 'Jo Smith',
      placed: ['nursery'],
      skipped: ['sunday-school'],
      // The invitation is still the invitation: the label survives, so the row
      // in Arrived this week is the one the inviter recognises.
      label: 'Jo, nursery',
    });
  });
});

describe('linkId', () => {
  it('is stable for a token and unguessable from the id', () => {
    const token = mintToken();
    expect(linkId(token)).toBe(linkId(token));
    expect(linkId(token)).toContain('link_');
    expect(linkId(token)).not.toContain(token);
  });
});

describe('sweeping old asks to be added', () => {
  it('takes week-old ones, cleared or not, and leaves this week’s alone', async () => {
    const db = new FakeFirestore();
    const old = new Date(NOW.getTime() - ACCESS_REQUEST_LIFE_MS - 1);
    db.seed('accessRequests/sunday-school__uid-sam', {
      chainKey: 'sunday-school',
      uid: 'uid-sam',
      askedAt: stamp(old),
    });
    db.seed('accessRequests/sunday-school__uid-pat', {
      chainKey: 'sunday-school',
      uid: 'uid-pat',
      askedAt: stamp(old),
      clearedBy: 'uid-miriam',
      clearedAt: stamp(old),
    });
    db.seed('accessRequests/nursery__uid-jo', {
      chainKey: 'nursery',
      uid: 'uid-jo',
      askedAt: stamp(NOW),
    });

    const { swept } = await sweepAccessRequests(db, NOW);

    expect(swept.sort()).toEqual(['sunday-school__uid-pat', 'sunday-school__uid-sam']);
    expect(db.get('accessRequests/nursery__uid-jo')).toBeDefined();
  });

  it('leaves a row with no moment on it where it lies, rather than guessing', async () => {
    // Nothing writes one — the rules require the field — so its existence means
    // something has gone wrong, and deleting the evidence is the wrong reflex
    // for a job that runs unattended at ten past three.
    const db = new FakeFirestore();
    db.seed('accessRequests/broken__uid-sam', { chainKey: 'broken', uid: 'uid-sam' });

    expect((await sweepAccessRequests(db, NOW)).swept).toEqual([]);
    expect(db.get('accessRequests/broken__uid-sam')).toBeDefined();
  });
});

describe('backfilling how the team arrived', () => {
  function tally(): FakeFirestore {
    const db = new FakeFirestore();
    db.seed('users/uid-sam', { email: 'sam.smith@example.org' });
    db.seed('users/uid-jo', { email: 'Jo.Smith84+tally@googlemail.com' });
    db.seed('users/uid-dana', { email: 'dana@example.org', invitedBy: 'deployment' });
    db.seed('users/uid-ghost', { email: 'ghost@example.org' });

    db.seed('invitations/sam,smith@example,org', {
      email: 'sam.smith@example.org',
      invitedBy: MIRIAM,
    });
    // Spelled differently from the profile: the whole reason the canonical
    // address exists is that these two are the same mailbox.
    db.seed('invitations/josmith84@gmail,com', {
      email: 'josmith84@gmail.com',
      invitedBy: 'uid-dana',
    });
    return db;
  }

  it('reports without writing, which is the mode to run first', async () => {
    const db = tally();
    const result = await backfillInvitedBy(db, { apply: false });

    expect([...result.stamped].sort((a, b) => a.uid.localeCompare(b.uid))).toEqual([
      { uid: 'uid-jo', invitedBy: 'uid-dana' },
      { uid: 'uid-sam', invitedBy: MIRIAM },
    ]);
    expect(db.writtenPaths('users')).toEqual([]);
  });

  it('stamps from a surviving invitation, however the Gmail address was spelled', async () => {
    const db = tally();
    await backfillInvitedBy(db, { apply: true });

    expect(db.get('users/uid-sam')).toMatchObject({ invitedBy: MIRIAM });
    expect(db.get('users/uid-jo')).toMatchObject({ invitedBy: 'uid-dana' });
  });

  it('leaves a profile with no surviving invitation unrecorded rather than guessing', async () => {
    const db = tally();
    const result = await backfillInvitedBy(db, { apply: true });

    expect(result.unrecorded).toEqual(['uid-ghost']);
    expect(db.get('users/uid-ghost')).not.toHaveProperty('invitedBy');
  });

  it('skips anybody who already carries the stamp, so a second run is a no-op', async () => {
    const db = tally();
    await backfillInvitedBy(db, { apply: true });
    const after = await backfillInvitedBy(db, { apply: true });

    expect(after.stamped).toEqual([]);
    expect(db.get('users/uid-dana')).toMatchObject({ invitedBy: 'deployment' });
  });

  it('reads a link’s redeemer, so somebody who arrived on one is covered too', async () => {
    const db = new FakeFirestore();
    db.seed('users/uid-pat', { email: 'pat@example.org' });
    db.seed('invitations/link_abc', {
      kind: 'link',
      label: 'Pat',
      invitedBy: MIRIAM,
      redeemedEmail: 'pat@example.org',
      resolvedAt: stamp(NOW),
    });

    await backfillInvitedBy(db, { apply: true });
    expect(db.get('users/uid-pat')).toMatchObject({ invitedBy: MIRIAM });
  });

  it('passes over a link they followed once they were already here', async () => {
    const db = new FakeFirestore();
    const joined = stamp(new Date(NOW.getTime() - 90 * 86_400_000));
    db.seed('users/uid-pat', { email: 'pat@example.org', createdAt: joined });
    db.seed('users/uid-lee', { email: 'lee@example.org', createdAt: joined });
    db.seed('invitations/pat@example,org', { email: 'pat@example.org', invitedBy: 'uid-dana' });
    for (const who of ['pat', 'lee']) {
      db.seed(`invitations/link_${who}`, {
        kind: 'link',
        invitedBy: MIRIAM,
        redeemedBy: `uid-${who}`,
        redeemedEmail: `${who}@example.org`,
        resolvedAt: stamp(NOW),
      });
    }

    const result = await backfillInvitedBy(db, { apply: true });

    expect(result.stamped).toEqual([{ uid: 'uid-pat', invitedBy: 'uid-dana' }]);
    expect(result.unrecorded).toEqual(['uid-lee']);
  });
});

