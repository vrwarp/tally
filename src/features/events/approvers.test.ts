/**
 * Who the locked row names, and in what order.
 *
 * The sentence under a locked gathering is the whole of what a counselor can
 * do about it, so the claims here are about who gets named: somebody who
 * opened Tally today before anybody's title, a leader before a counselor, and
 * never a suspended profile — a name that cannot add you is worse than no name,
 * because the reader walks across the lobby to ask. And the admin fallback is
 * a separate sentence that is always available, not one that appears only when
 * the list is empty.
 */
import { describe, expect, it, vi } from 'vitest';
import { approvers, approversFallback, rankApprovers } from '@/features/events/approvers';
import type { PersonOn } from '@/features/events/whoIsOn';
import type { EventAccess, UserProfile } from '@/types';
import { makeEvent, makeUser, onlyOn } from '../../../tests/factories';

// `useTeam` is imported for its name helpers; the directory itself is handed
// in below, so the listener behind it is never opened.
vi.mock('@/services/users', () => ({ subscribeUsers: () => () => {} }));

/** Friday 13 February 2026, half past seven in the evening. */
const NOW = new Date(2026, 1, 13, 19, 30);

const t = (key: string, values: Record<string, string> = {}) =>
  key === 'oneApprover'
    ? `${values.name} can add you`
    : key === 'twoApprovers'
      ? `${values.first} or ${values.second} can add you`
      : `or any admin: ${values.name}`;

const friday = makeEvent({ id: 'friday-2026-02-13', seriesId: 'friday-fellowship' });

/**
 * The team, of whom only `uids` are on Friday. By name, the simplest of the ways
 * to be on an event; `whoIsOn.test.ts` has the rest.
 */
const team = (uids: string[], ...members: UserProfile[]) =>
  members.map((member) =>
    uids.includes(member.id) ? onlyOn(member, 'friday-fellowship') : onlyOn(member),
  );

const NO_GROUPS: ReadonlyMap<string, EventAccess> = new Map();

const miriam = makeUser({ id: 'miriam', displayName: 'Miriam Achebe', role: 'admin' });
const dana = makeUser({ id: 'dana', displayName: 'Dana Ruiz', role: 'core' });
const sam = makeUser({ id: 'sam', displayName: 'Sam Okafor', role: 'counselor' });
const jo = makeUser({ id: 'jo', displayName: 'Jo Whitfield', role: 'counselor' });

describe('who is named', () => {
  it('names nobody when nobody is on it but an admin', () => {
    expect(approvers(t, friday, NO_GROUPS, [miriam], { now: NOW })).toBeNull();
  });

  it('names a leader of it before a counselor, and leaves admins to the fallback', () => {
    const who = approvers(t, friday, NO_GROUPS, team(['sam', 'dana'], miriam, sam, dana), {
      now: NOW,
    });

    expect(who).toBe('Dana or Sam can add you');
  });

  it('goes by what somebody is here, not by the most they are anywhere', () => {
    // Dana leads something else, and only looks in on this one.
    const looksIn = {
      ...dana,
      memberOf: { core: ['worship'], counselor: [], viewer: ['event:friday-fellowship'] },
    };

    expect(
      approvers(t, friday, NO_GROUPS, [looksIn, ...team(['sam'], sam)], { now: NOW }),
    ).toBe('Sam can add you');
  });

  it('puts somebody who opened Tally today before anybody with a title', () => {
    const here = { ...sam, lastSeenAt: new Date(2026, 1, 13, 18, 5) };

    const who = approvers(
      t,
      friday,
      NO_GROUPS,
      team(['miriam', 'dana', 'sam'], miriam, dana, here),
      { now: NOW },
    );

    expect(who).toBe('Sam or Dana can add you');
  });

  it('measures "today" by the calendar day, not the last twenty-four hours', () => {
    // Signed in at five to midnight yesterday: not here today, whatever the
    // clock says about how long ago that was.
    const lastNight = { ...sam, lastSeenAt: new Date(2026, 1, 12, 23, 55) };

    const who = approvers(t, friday, NO_GROUPS, team(['dana', 'sam'], dana, lastNight), {
      now: NOW,
    });

    expect(who).toBe('Dana or Sam can add you');
  });

  it('never names a suspended profile', () => {
    // Roles survive suspension on purpose, so they still hold one here. Naming them would send the reader across the lobby for nothing.
    const gone = { ...dana, active: false };

    const who = approvers(t, friday, NO_GROUPS, team(['dana', 'sam'], gone, sam), {
      now: NOW,
    });

    expect(who).toBe('Sam can add you');
  });

  it('names nobody when everybody on the list is suspended', () => {
    const who = approvers(
      t,
      friday,
      NO_GROUPS,
      team(['dana'], { ...dana, active: false }),
      { now: NOW },
    );

    expect(who).toBeNull();
  });

  it('stops at two names, and at one when the row asks for one', () => {
    const all = team(['sam', 'jo', 'dana'], sam, jo, dana);

    expect(approvers(t, friday, NO_GROUPS, all, { now: NOW })).toBe('Dana or Sam can add you');
    expect(approvers(t, friday, NO_GROUPS, all, { now: NOW, limit: 1 })).toBe('Dana can add you');
  });

  it('keeps the team’s order for people of the same rank', () => {
    const on = (member: UserProfile): PersonOn => ({
      member,
      role: 'counselor',
      named: 'counselor',
      through: null,
    });

    expect(rankApprovers([on(jo), on(sam)], NOW).map(({ member }) => member.id)).toEqual([
      'jo',
      'sam',
    ]);
  });

  it('never names a viewer, who can read the gathering and add nobody', () => {
    // Opened Tally today, which would otherwise put them first.
    const pat = makeUser({
      id: 'pat',
      displayName: 'Pat Moreno',
      role: 'viewer',
      lastSeenAt: new Date(2026, 1, 13, 18, 5),
    });

    expect(approvers(t, friday, NO_GROUPS, team(['pat', 'sam'], pat, sam), { now: NOW })).toBe(
      'Sam can add you',
    );
    expect(approvers(t, friday, NO_GROUPS, team(['pat'], pat), { now: NOW })).toBeNull();
  });
});

describe('the admin fallback', () => {
  it('names the first active admin in the directory, in full', () => {
    expect(approversFallback(t, [sam, dana, miriam])).toBe('or any admin: Miriam Achebe');
  });

  it('is there whether or not the list named anybody', () => {
    // The whole point: it used to appear only when the list was empty.
    expect(approversFallback(t, [miriam, dana])).toBe('or any admin: Miriam Achebe');
  });

  it('passes over a suspended admin for the next one', () => {
    const second = makeUser({ id: 'ravi', displayName: 'Ravi Menon', role: 'admin' });

    expect(approversFallback(t, [{ ...miriam, active: false }, second])).toBe(
      'or any admin: Ravi Menon',
    );
  });

  it('names the admin who opened Tally today over one who did not', () => {
    // The directory is in email order, and the first address in it may belong
    // to an admin nobody has seen since March.
    const here = makeUser({
      id: 'ravi',
      displayName: 'Ravi Menon',
      role: 'admin',
      lastSeenAt: new Date(2026, 1, 13, 18, 5),
    });

    expect(approversFallback(t, [miriam, here], { now: NOW })).toBe('or any admin: Ravi Menon');
  });

  it('has nothing to say when the directory holds no active admin', () => {
    expect(approversFallback(t, [sam, { ...miriam, active: false }])).toBeNull();
    expect(approversFallback(t, [])).toBeNull();
  });
});
