/** What a profile says of somebody who holds one role in one place. */
import {
  CHURCH_WIDE,
  NOWHERE,
  withPlace,
  type MemberOf,
  type PlaceRole,
} from '../generated/eventAccess.js';

export function holding(
  role: PlaceRole,
  place: string = CHURCH_WIDE,
): { role: PlaceRole; memberOf: MemberOf } {
  return { role, memberOf: withPlace(NOWHERE, place, role) };
}
