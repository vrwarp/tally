import { describe, expect, it } from 'vitest';
import {
  CHURCH_WIDE,
  chainOfPlace,
  eventPlace,
  highestRole,
  highestRoleIn,
  maySetRole,
  meets,
  NOWHERE,
  placesOn,
  PLACE_ROLES,
  readMemberOf,
  roleIn,
  withPlace,
  type MemberOf,
  type PlaceRole,
} from '@/lib/eventAccess';

const FRIDAY = 'friday-fellowship';
const holds = (held: Partial<MemberOf>): MemberOf => ({ ...NOWHERE, ...held });

/** What somebody is on Friday, which has the youth group on it. */
const onFriday = (held: Partial<MemberOf>) =>
  highestRoleIn(holds(held), placesOn(FRIDAY, ['youth']));

describe('what somebody is on an event', () => {
  it('is nothing for somebody in no place that is on it', () => {
    expect(onFriday({})).toBeNull();
    expect(onFriday({ core: ['nursery', eventPlace('sunday')] })).toBeNull();
  });

  it('comes from Church-wide on every event, even one with nothing added', () => {
    expect(highestRoleIn(holds({ counselor: [CHURCH_WIDE] }), placesOn(FRIDAY, undefined))).toBe(
      'counselor',
    );
  });

  /*
   * Every pair of roles in every pair of places. Written out rather than
   * sampled: "the highest wins" is the one sentence a leader is told about all
   * of this, and it has to be true whichever way round the two are.
   */
  const places = { 'Church-wide': CHURCH_WIDE, 'a group': 'youth', 'by name': eventPlace(FRIDAY) };
  for (const [firstName, first] of Object.entries(places)) {
    for (const [secondName, second] of Object.entries(places)) {
      if (first === second) continue;
      for (const [high, higher] of PLACE_ROLES.entries()) {
        for (const lower of PLACE_ROLES.slice(high + 1)) {
          it(`is ${higher} for ${higher} in ${firstName} and ${lower} ${secondName}`, () => {
            expect(onFriday({ [higher]: [first], [lower]: [second] })).toBe(higher);
          });
        }
      }
    }
  }
});

describe('reading what is stored', () => {
  it('is nowhere for a profile that has never been given a place', () => {
    expect(readMemberOf(undefined)).toEqual(NOWHERE);
    expect(highestRole(readMemberOf(null))).toBeNull();
  });

  it('drops what is not a list of places', () => {
    expect(readMemberOf({ core: 'church-wide', counselor: ['youth', 7, null] })).toEqual(
      holds({ counselor: ['youth'] }),
    );
  });
});

describe('places', () => {
  it('tells an event from a group and from Church-wide', () => {
    expect(chainOfPlace(eventPlace(FRIDAY))).toBe(FRIDAY);
    expect(chainOfPlace('youth')).toBeNull();
    expect(chainOfPlace(CHURCH_WIDE)).toBeNull();
  });

  it('holds one role in one place, whatever it was before', () => {
    const before = holds({ core: ['youth'], viewer: [CHURCH_WIDE] });
    const after = withPlace(before, 'youth', 'viewer');

    expect(roleIn(after, 'youth')).toBe('viewer');
    expect(after).toEqual(holds({ viewer: [CHURCH_WIDE, 'youth'] }));
    expect(withPlace(after, 'youth', null)).toEqual(holds({ viewer: [CHURCH_WIDE] }));
  });
});

describe('what a role is enough for', () => {
  it('is itself and everything under it', () => {
    const enough = PLACE_ROLES.map((role) => PLACE_ROLES.filter((need) => meets(role, need)));
    expect(enough).toEqual([['core', 'counselor', 'viewer'], ['counselor', 'viewer'], ['viewer']]);
    expect(meets('admin', 'core')).toBe(true);
    expect(meets(null, 'viewer')).toBe(false);
  });
});

describe('who may set a role', () => {
  const every: (PlaceRole | null)[] = [...PLACE_ROLES, null];

  it('is a leader there, or an admin, for any change', () => {
    for (const actor of ['core', 'admin'] as const) {
      for (const held of every) {
        for (const next of every) expect(maySetRole(actor, held, next)).toBe(true);
      }
    }
  });

  it('is a counselor only for somebody new, and never above themselves', () => {
    const allowed = every.flatMap((held) =>
      every.filter((next) => maySetRole('counselor', held, next)).map((next) => [held, next]),
    );
    expect(allowed).toEqual([
      [null, 'counselor'],
      [null, 'viewer'],
    ]);
  });

  it('is never a viewer, or somebody not there at all', () => {
    for (const actor of ['viewer', null] as const) {
      for (const held of every) {
        for (const next of every) expect(maySetRole(actor, held, next)).toBe(false);
      }
    }
  });
});
