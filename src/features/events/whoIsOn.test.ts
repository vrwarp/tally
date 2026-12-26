/** Who is on an event, as what, and which group put them there. */
import { describe, expect, it } from 'vitest';
import { peopleOn, roleWhenAdded } from '@/features/events/whoIsOn';
import { CHURCH_WIDE, eventPlace, NOWHERE, type MemberOf } from '@/lib/eventAccess';
import type { EventAccess } from '@/types';
import { makeUser } from '../../../tests/factories';

const FRIDAY = 'friday-fellowship';
const LIST: EventAccess = {
  id: FRIDAY,
  chainKey: FRIDAY,
  groups: ['youth', 'welcome'],
  updatedAt: null,
  updatedBy: '',
};

function on(memberOf: Partial<MemberOf>, list: EventAccess | null = LIST) {
  const sam = makeUser({ id: 'sam', memberOf: { ...NOWHERE, ...memberOf } });
  const [person] = peopleOn(FRIDAY, list ?? undefined, [sam]);
  return person ? { role: person.role, named: person.named, through: person.through } : null;
}

describe('peopleOn', () => {
  it('leaves out somebody whose groups are on something else', () => {
    expect(on({ core: ['nursery'] })).toBeNull();
    expect(on({ core: ['youth'] }, null)).toBeNull();
  });

  it('says which group somebody is on it through', () => {
    expect(on({ counselor: ['youth'] })).toEqual({
      role: 'counselor',
      named: null,
      through: 'youth',
    });
  });

  it('counts the highest of several ways on, and says them apart', () => {
    expect(on({ core: ['welcome'], viewer: ['youth'], counselor: [eventPlace(FRIDAY)] })).toEqual({
      role: 'core',
      named: 'counselor',
      through: 'welcome',
    });
  });

  it('has Church-wide on an event nobody has added a group to', () => {
    expect(on({ viewer: [CHURCH_WIDE] }, null)?.through).toBe(CHURCH_WIDE);
  });

  it('has an admin on everything', () => {
    const admin = makeUser({ role: 'admin' });
    expect(peopleOn(FRIDAY, undefined, [admin])[0]?.role).toBe('admin');
  });
});

describe('roleWhenAdded', () => {
  it('is a counselor, unless they only ever look', () => {
    expect(roleWhenAdded(makeUser({ role: 'core' }))).toBe('counselor');
    expect(roleWhenAdded(makeUser({ role: 'viewer' }))).toBe('viewer');
    expect(roleWhenAdded(undefined)).toBe('counselor');
  });
});
