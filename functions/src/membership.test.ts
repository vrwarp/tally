/** Who may put whom where, as what. */
import { describe, expect, it } from 'vitest';
import { NOWHERE, eventPlace, type PlaceRole } from './generated/eventAccess.js';
import { deleteGroup, setAdmin, setMembership } from './membership.js';
import { FakeFirestore } from './testing/fakeFirestore.js';
import { holding } from './testing/people.js';

const CREW = 'NurseryCrew1';
const NURSERY = eventPlace('nursery');

function church(): FakeFirestore {
  const db = new FakeFirestore();
  db.seed('users/ada', { role: 'admin', active: true });
  db.seed('users/miriam', { ...holding('core'), active: true });
  db.seed('users/ruth', { ...holding('core', CREW), active: true });
  db.seed('users/carl', { ...holding('counselor', CREW), active: true });
  db.seed('users/vera', { ...holding('viewer', CREW), active: true });
  db.seed('users/jo', { role: 'none', memberOf: NOWHERE, active: true });
  db.seed(`groups/${CREW}`, { name: 'Nursery crew' });
  db.seed('eventAccess/nursery', { groups: [CREW] });
  db.seed('eventAccess/youth', { groups: ['YouthTeam1'] });
  return db;
}
const set = (db: FakeFirestore, by: string, uid: string, place: string, role: PlaceRole | null) =>
  setMembership(db, { by, uid, place, role });

describe('setMembership', () => {
  it.each([
    ['ada', 'church-wide', 'core', 'ok'],
    ['miriam', 'church-wide', 'core', 'ok'],
    ['miriam', CREW, 'core', 'ok'],
    ['miriam', NURSERY, 'core', 'ok'],
    ['ruth', CREW, 'core', 'ok'],
    ['ruth', NURSERY, 'core', 'ok'],
    ['ruth', 'church-wide', 'viewer', 'refused'],
    ['ruth', eventPlace('youth'), 'viewer', 'refused'],
    ['carl', NURSERY, 'counselor', 'ok'],
    ['carl', NURSERY, 'core', 'refused'],
    ['vera', NURSERY, 'viewer', 'refused'],
  ] as const)('%s, putting Jo on %s as %s: %s', async (by, place, role, answer) => {
    const db = church();
    expect(await set(db, by, 'jo', place, role)).toBe(answer);
    expect(db.get('users/jo')!.role).toBe(answer === 'ok' ? role : 'none');
  });

  it('lets a counselor add somebody, and not change or remove them after', async () => {
    const db = church();
    await set(db, 'ada', 'jo', NURSERY, 'viewer');
    expect(await set(db, 'carl', 'jo', NURSERY, 'counselor')).toBe('refused');
    expect(await set(db, 'carl', 'jo', NURSERY, null)).toBe('refused');
    expect(await set(db, 'ruth', 'jo', NURSERY, null)).toBe('ok');
  });

  it('lets whoever leads a repeat start the people of a night that is leaving it', async () => {
    // Making one night a one-off gives it its own list first, while the night
    // still belongs to the repeat.
    const db = church();
    db.seed('events/night-1', { seriesId: 'nursery', recurrenceRootId: null });
    db.seed('events/night-2', { seriesId: 'youth', recurrenceRootId: null });

    expect(await set(db, 'ruth', 'jo', eventPlace('night-1'), 'counselor')).toBe('ok');
    expect(await set(db, 'ruth', 'jo', eventPlace('night-2'), 'counselor')).toBe('refused');
    // And once it has left, the repeat has no say.
    db.seed('events/night-1', { seriesId: null, recurrenceRootId: null });
    expect(await set(db, 'ruth', 'jo', eventPlace('night-1'), null)).toBe('refused');
  });

  it('keeps the highest role up to date, both ways', async () => {
    const db = church();
    await set(db, 'ada', 'jo', CREW, 'viewer');
    await set(db, 'ada', 'jo', NURSERY, 'core');
    expect(db.get('users/jo')!.role).toBe('core');
    await set(db, 'ada', 'jo', NURSERY, null);
    expect(db.get('users/jo')!.role).toBe('viewer');
    await set(db, 'ada', 'jo', CREW, null);
    expect(db.get('users/jo')!.role).toBe('none');
  });

  it('leaves an admin an admin, whatever else they are', async () => {
    const db = church();
    await set(db, 'miriam', 'ada', CREW, 'viewer');
    expect(db.get('users/ada')!.role).toBe('admin');
  });

  it('gives nothing to do to somebody suspended', async () => {
    const db = church();
    await db.doc('users/miriam').update({ active: false });
    expect(await set(db, 'miriam', 'jo', CREW, 'viewer')).toBe('refused');
  });

  it('puts nobody in a group that is gone, and still takes them out of one', async () => {
    const db = church();
    await db.doc(`groups/${CREW}`).delete();
    expect(await set(db, 'ada', 'jo', CREW, 'viewer')).toBe('no-place');
    expect(await set(db, 'ada', 'carl', CREW, null)).toBe('ok');
  });
});

describe('setAdmin', () => {
  it('is an admin’s to do, and gives back what they were when it is undone', async () => {
    const db = church();
    expect(await setAdmin(db, { by: 'miriam', uid: 'carl', admin: true })).toBe('refused');
    expect(await setAdmin(db, { by: 'ada', uid: 'carl', admin: true })).toBe('ok');
    expect(db.get('users/carl')!.role).toBe('admin');
    expect(await setAdmin(db, { by: 'carl', uid: 'ada', admin: false })).toBe('ok');
    expect(await setAdmin(db, { by: 'carl', uid: 'carl', admin: false })).toBe('refused');
  });
});

describe('deleteGroup', () => {
  it('takes it off every gathering and everybody out of it', async () => {
    const db = church();
    expect(await deleteGroup(db, { by: 'miriam', group: CREW })).toBe('ok');
    expect(db.get(`groups/${CREW}`)).toBeUndefined();
    expect(db.get('eventAccess/nursery')!.groups).toEqual([]);
    expect(db.get('eventAccess/youth')!.groups).toEqual(['YouthTeam1']);
    for (const uid of ['ruth', 'carl', 'vera']) {
      expect(db.get(`users/${uid}`)).toMatchObject({ role: 'none', memberOf: NOWHERE });
    }
    expect(db.get('users/miriam')!.role).toBe('core');
  });

  it('is not for somebody who leads only that group', async () => {
    const db = church();
    expect(await deleteGroup(db, { by: 'ruth', group: CREW })).toBe('refused');
    expect(db.get(`groups/${CREW}`)).toBeDefined();
  });
});
