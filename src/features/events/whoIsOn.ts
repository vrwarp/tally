/**
 * Who is on an event, as what, and through what.
 *
 * The same rule the server and `firestore.rules` hold — see
 * `@/lib/eventAccess` — turned round: they ask it of one person, and every
 * screen that lists people asks it of the whole team.
 */
import {
  CHURCH_WIDE,
  eventPlace,
  highestRoleIn,
  placesOn,
  roleIn,
  type PlaceRole,
} from '@/lib/eventAccess';
import type { EventAccess, UserProfile } from '@/types';

export interface PersonOn {
  member: UserProfile;
  /** The highest role they hold here, which is the one that counts. */
  role: PlaceRole | 'admin';
  /** What they are here by name, or null when nobody added them by name. */
  named: PlaceRole | null;
  /** The best of the groups that put them here, or null for none. */
  through: string | null;
}

export function roleOnChain(
  member: UserProfile,
  chain: string,
  list: EventAccess | undefined,
): PlaceRole | 'admin' | null {
  if (member.role === 'admin') return 'admin';
  return highestRoleIn(member.memberOf, placesOn(chain, list?.groups));
}

/** The group on this event that gives them the most, or null for none of them. */
function groupFor(member: UserProfile, list: EventAccess | undefined): string | null {
  const groups = [CHURCH_WIDE, ...(list?.groups ?? [])];
  const best = highestRoleIn(member.memberOf, groups);
  return best === null ? null : (groups.find((id) => roleIn(member.memberOf, id) === best) ?? null);
}

/** Everybody on an event, suspended or not: each caller has its own use for those. */
export function peopleOn(
  chain: string,
  list: EventAccess | undefined,
  team: readonly UserProfile[],
): PersonOn[] {
  const people: PersonOn[] = [];
  for (const member of team) {
    const role = roleOnChain(member, chain, list);
    if (role === null) continue;
    people.push({
      member,
      role,
      named: roleIn(member.memberOf, eventPlace(chain)),
      through: groupFor(member, list),
    });
  }
  return people;
}

/**
 * What somebody becomes when they are added to an event by name.
 *
 * A counselor, because that is who is being added: the volunteer at the door.
 * Somebody who only ever looks stays somebody who looks. A leader can change
 * it on the row afterwards.
 */
export function roleWhenAdded(member: Pick<UserProfile, 'role'> | undefined): PlaceRole {
  return member?.role === 'viewer' ? 'viewer' : 'counselor';
}
