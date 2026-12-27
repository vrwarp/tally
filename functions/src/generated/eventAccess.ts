/*
 * GENERATED FILE — DO NOT EDIT.
 *
 * Copied from src/lib/eventAccess.ts by scripts/sync-functions-shared.mjs, because the
 * functions package deploys on its own and cannot import from src/. Edit the
 * original; `npm run functions:build` regenerates this, and a unit test fails
 * if the two ever disagree.
 */

/**
 * Who may do what, on which gathering — the rule on its own.
 *
 * A person holds a role *in a place*, and there are three kinds of place:
 *
 *  - **Church-wide**, which is on every gathering and cannot be taken off one.
 *  - **A group** — "Nursery crew" — which is on the gatherings that list it.
 *  - **One gathering**, for somebody added to it by name.
 *
 * On a gathering, the highest role held in any of its places wins. Admins are
 * apart from all of this: they may do everything, everywhere.
 *
 * All of it is on the person's own profile (`memberOf`), which every rule reads
 * already, so a check-in costs one extra lookup — the gathering's list of
 * groups — and never one per group.
 *
 * `firestore.rules` cannot import, so `canOn()` there restates this, and the
 * rules suite keeps the restatement honest. If the two disagree the rules win:
 * they are the copy nobody can skip. The functions package gets a mechanical
 * copy from `scripts/sync-functions-shared.mjs`, which is why this imports
 * nothing and takes plain values.
 */

/** What somebody can be in a place. `core` is the role the screens call Leader. */
export type PlaceRole = 'viewer' | 'counselor' | 'core';

/** Highest first, which is the order every answer below is looked for in. */
export const PLACE_ROLES: readonly PlaceRole[] = ['core', 'counselor', 'viewer'];

/** The group that is on every gathering. Not a document in `groups`. */
export const CHURCH_WIDE = 'church-wide';

const EVENT_PLACE = 'event:';

/** The place that is one gathering, for people added to it by name. */
export function eventPlace(chain: string): string {
  return EVENT_PLACE + chain;
}

/** The chain an event place names, or null for Church-wide and for a group. */
export function chainOfPlace(place: string): string | null {
  return place.startsWith(EVENT_PLACE) ? place.slice(EVENT_PLACE.length) : null;
}

/** The places somebody holds each role in. */
export type MemberOf = Readonly<Record<PlaceRole, readonly string[]>>;

export const NOWHERE: MemberOf = { core: [], counselor: [], viewer: [] };

/** `memberOf` as stored, with anything that is not a list of places dropped. */
export function readMemberOf(value: unknown): MemberOf {
  const held = (value ?? {}) as Partial<Record<PlaceRole, unknown>>;
  const places = (role: PlaceRole): string[] => {
    const list = held[role];
    return Array.isArray(list) ? list.filter((p): p is string => typeof p === 'string') : [];
  };
  return { core: places('core'), counselor: places('counselor'), viewer: places('viewer') };
}

/** The role somebody holds in one place itself, or null. */
export function roleIn(memberOf: MemberOf, place: string): PlaceRole | null {
  return PLACE_ROLES.find((role) => memberOf[role].includes(place)) ?? null;
}

/** Every place that puts somebody on a gathering. */
export function placesOn(chain: string, groups: readonly string[] | undefined): string[] {
  return [CHURCH_WIDE, eventPlace(chain), ...(groups ?? [])];
}

/** The highest role held in any of `places`, or null for none of them. */
export function highestRoleIn(memberOf: MemberOf, places: readonly string[]): PlaceRole | null {
  return PLACE_ROLES.find((role) => memberOf[role].some((p) => places.includes(p))) ?? null;
}

/** The highest role somebody holds anywhere, or null for somebody in no place at all. */
export function highestRole(memberOf: MemberOf): PlaceRole | null {
  return PLACE_ROLES.find((role) => memberOf[role].length > 0) ?? null;
}

/** Whether holding `role` lets somebody do what `required` may do. */
export function meets(role: PlaceRole | 'admin' | null, required: PlaceRole): boolean {
  if (role === null) return false;
  return role === 'admin' || PLACE_ROLES.indexOf(role) <= PLACE_ROLES.indexOf(required);
}

/** The higher of two roles. */
export function higherRole(a: PlaceRole | null, b: PlaceRole | null): PlaceRole | null {
  if (a === null || b === null) return a ?? b;
  return meets(a, b) ? a : b;
}

/** `memberOf` with one place set to `role`, or left with none for null. */
export function withPlace(memberOf: MemberOf, place: string, role: PlaceRole | null): MemberOf {
  const next = (held: PlaceRole): string[] => {
    const rest = memberOf[held].filter((other) => other !== place);
    return held === role ? [...rest, place] : rest;
  };
  return { core: next('core'), counselor: next('counselor'), viewer: next('viewer') };
}

/**
 * Whether somebody may set another person's role in a place.
 *
 * `actor` is what they hold there themselves. Nobody hands out more than they
 * hold. A counselor may add somebody who is not there yet, because that is a
 * volunteer turning up at the door; changing a role and taking somebody off are
 * for a leader.
 */
export function maySetRole(
  actor: PlaceRole | 'admin' | null,
  held: PlaceRole | null,
  next: PlaceRole | null,
): boolean {
  if (meets(actor, 'core')) return true;
  return actor === 'counselor' && held === null && next !== null && meets(actor, next);
}
