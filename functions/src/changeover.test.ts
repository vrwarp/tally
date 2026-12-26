/** Moving to groups: nobody loses anything, and only leaders gain. */
import { describe, expect, it } from 'vitest';
import type { Timestamp } from 'firebase-admin/firestore';
import { CHANGEOVER_DOC, VOLUNTEERS, changeOver } from './changeover.js';
import { ChainAccessReader } from './eventAccess.js';
import type { MemberOf } from './generated/eventAccess.js';
import { FakeFirestore } from './testing/fakeFirestore.js';

const NOW = new Date('2026-12-26T12:00:00Z');

function before(): FakeFirestore {
  const db = new FakeFirestore();
  db.seed('users/ada', { role: 'admin', active: true });
  db.seed('users/miriam', { role: 'core', active: true });
  db.seed('users/tom', { role: 'core', active: true });
  db.seed('users/jo', { role: 'counselor', active: true });
  db.seed('users/lee', { role: 'viewer', active: true });
  db.seed('users/sam', { role: 'counselor', active: false });
  db.seed('eventSeries/friday', { title: 'Friday' });
  db.seed('events/friday-1', { seriesId: 'friday', recurrenceRootId: null });
  db.seed('events/potluck', { seriesId: null, recurrenceRootId: null });
  db.seed('events/care', { seriesId: null, recurrenceRootId: null });
  db.seed('eventAccess/care', { restricted: true, members: ['miriam', 'jo', 'lee'] });
  // Limited once and opened again, and one whose gathering is only projected.
  db.seed('eventAccess/friday', { restricted: false, members: ['jo'] });
  db.seed('invitations/new', { role: 'counselor', gatherings: ['care'], invitedBy: 'miriam' });
  db.seed('invitations/lead', { role: 'core', invitedBy: 'ada' });
  db.seed('invitations/used', { role: 'core', resolvedAt: NOW });
  return db;
}

const run = (db: FakeFirestore, apply = true) => changeOver(db, { apply, now: NOW });

/** What everybody is on each gathering, asked the way the callables ask. */
async function standing(db: FakeFirestore) {
  const answer: Record<string, Record<string, string | null>> = {};
  for (const uid of ['ada', 'miriam', 'tom', 'jo', 'lee']) {
    const reader = new ChainAccessReader(db as never, uid, db.get(`users/${uid}`)!.role === 'admin');
    answer[uid] = {};
    for (const chain of ['friday', 'potluck', 'care']) {
      answer[uid]![chain] = await reader.roleOn(chain);
    }
  }
  return answer;
}

describe('changing over to groups', () => {
  it('leaves everybody what they were, on every gathering they were on', async () => {
    const db = before();
    const plan = await run(db);

    expect(await standing(db)).toEqual({
      ada: { friday: 'admin', potluck: 'admin', care: 'admin' },
      miriam: { friday: 'core', potluck: 'core', care: 'core' },
      // The one thing anybody gains: Tom leads, and had been left off Care.
      tom: { friday: 'core', potluck: 'core', care: 'core' },
      jo: { friday: 'counselor', potluck: 'counselor', care: 'counselor' },
      lee: { friday: 'viewer', potluck: 'viewer', care: 'viewer' },
    });
    expect(plan.gains).toEqual([{ uid: 'tom', chain: 'care' }]);
    expect(db.get(`groups/${VOLUNTEERS}`)).toMatchObject({ name: 'Volunteers' });
  });

  it('keeps somebody not on a limited gathering off it, and a suspension on', async () => {
    const db = before();
    db.seed('users/pat', { role: 'counselor', active: true });
    await run(db);

    expect(await new ChainAccessReader(db as never, 'pat', false).roleOn('care')).toBeNull();
    expect(await new ChainAccessReader(db as never, 'pat', false).roleOn('potluck')).toBe(
      'counselor',
    );
    expect(db.get('users/sam')!.active).toBe(false);
  });

  it('keeps the highest role each of them had', async () => {
    const db = before();
    await run(db);
    const roles = ['ada', 'miriam', 'jo', 'lee'].map((uid) => db.get(`users/${uid}`)!.role);
    expect(roles).toEqual(['admin', 'core', 'counselor', 'viewer']);
  });

  it('carries over an invitation nobody has used, with what it was for', async () => {
    const db = before();
    await run(db);
    expect(db.get('invitations/new')).toMatchObject({ groups: [VOLUNTEERS], gatherings: ['care'] });
    expect(db.get('invitations/lead')).toMatchObject({ groups: ['church-wide'] });
    expect(db.get('invitations/used')).not.toHaveProperty('groups');
  });

  it('leaves the old fields, which are what putting it back would read', async () => {
    const db = before();
    await run(db);
    expect(db.get('eventAccess/care')).toMatchObject({
      restricted: true,
      members: ['miriam', 'jo', 'lee'],
    });
  });

  it('only reports until it is told to', async () => {
    const db = before();
    const plan = await run(db, false);
    expect(db.writes).toEqual([]);
    expect(plan.volunteers).toEqual(['jo', 'lee', 'sam']);
    expect(plan.limited).toEqual(['care']);
  });

  it('opens break glass for the kiosks for a day, once', async () => {
    const db = before();
    await run(db);
    const until = db.get('config/kioskBreakGlass')!.until as Timestamp;
    expect(until.toMillis()).toBe(NOW.getTime() + 24 * 3_600_000);
    db.seed('config/kioskBreakGlass', { until: null });
    await run(db);
    expect(db.get('config/kioskBreakGlass')!.until).toBeNull();
  });

  it('changes nothing the second time, whatever has been done since', async () => {
    const db = before();
    await run(db);
    // A leader has made an event for Church-wide only, and taken Volunteers
    // off one. Neither is an old one waiting to be converted.
    db.seed('events/planning', { seriesId: null, recurrenceRootId: null });
    db.seed('eventAccess/potluck', { groups: [] });
    const already = db.writes.length;

    const again = await run(db);
    expect(again.writes).toEqual([]);
    expect(db.writes).toHaveLength(already);
  });

  it('catches somebody the old version let in between the two runs', async () => {
    const db = before();
    await run(db);
    db.seed('users/new', { role: 'counselor', active: true });

    await run(db);
    expect((db.get('users/new')!.memberOf as MemberOf).counselor).toEqual([VOLUNTEERS]);
  });

  it('is run again from the start when it stopped half way', async () => {
    const db = before();
    const plan = await run(db, false);
    expect(plan.writes.at(-1)!.path).toBe(CHANGEOVER_DOC);
    expect(plan.writes[0]!.path).toBe(`groups/${VOLUNTEERS}`);
  });
});
