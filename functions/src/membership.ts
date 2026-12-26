/**
 * Putting people in places: Church-wide, a group, or one gathering by name.
 *
 * What a role in a place means is `generated/eventAccess.ts`. This is the only
 * code that writes one. The rules let no browser touch `memberOf` or `role`, so
 * "may this person hand that out?" is answered here and nowhere else.
 *
 * `role` on a profile is the highest role somebody holds anywhere, kept beside
 * `memberOf` in the same write. It is what the rules rank for things that
 * belong to no one gathering, and `admin` in it is what an admin is.
 */
import { groupsOf } from './eventAccess.js';
import { PATHS, type FirestoreLike } from './firestore.js';
import {
  CHURCH_WIDE,
  chainOfPlace,
  highestRole,
  highestRoleIn,
  maySetRole,
  placesOn,
  readMemberOf,
  roleIn,
  withPlace,
  type MemberOf,
  type PlaceRole,
} from './generated/eventAccess.js';

/** Where admins are made. Not a place anybody else's role can be set in. */
export const ADMINS = 'admins';

/**
 * What `role` says of somebody in no place at all. Nothing ranks it, so every
 * write is refused; the app draws it as a counselor with no gatherings.
 */
export type StoredRole = PlaceRole | 'admin' | 'none';

export function storedRole(memberOf: MemberOf, isAdmin: boolean): StoredRole {
  return isAdmin ? 'admin' : (highestRole(memberOf) ?? 'none');
}

/** Reads the profile fields that decide what somebody may do. */
export interface Standing {
  active: boolean;
  isAdmin: boolean;
  memberOf: MemberOf;
}

export function readStanding(data: Record<string, unknown> | undefined): Standing {
  return {
    active: data?.active === true,
    isAdmin: data?.active === true && data.role === 'admin',
    memberOf: readMemberOf(data?.memberOf),
  };
}

/**
 * The places that give somebody a say over `place`.
 *
 * A gathering is answered by everything on it. A group is answered by itself
 * and by Church-wide, whose leaders look after every group there is.
 *
 * A night that is still part of a repeat is answered by the repeat as well:
 * making it a one-off starts by giving it people of its own, and whoever leads
 * the repeat is the one doing that.
 */
export async function placesOver(db: Pick<FirestoreLike, 'doc'>, place: string): Promise<string[]> {
  const chain = chainOfPlace(place);
  if (chain === null) return [...new Set([place, CHURCH_WIDE])];
  const listOf = async (key: string) =>
    placesOn(key, groupsOf((await db.doc(`${PATHS.eventAccess}/${key}`).get()).data()));
  const [own, night] = await Promise.all([listOf(chain), db.doc(`${PATHS.events}/${chain}`).get()]);
  const { seriesId, recurrenceRootId } = night.data() ?? {};
  const repeat = [seriesId, recurrenceRootId].find((id) => typeof id === 'string' && id !== '');
  return typeof repeat === 'string' && repeat !== chain
    ? [...new Set([...own, ...(await listOf(repeat))])]
    : own;
}

/** A string that may be used as a place, and so as part of a document path. */
export function isPlace(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= 200 &&
    !value.includes('/') &&
    value !== ADMINS &&
    chainOfPlace(value) !== ''
  );
}

export type SetMembershipStatus = 'ok' | 'refused' | 'no-person' | 'no-place';

/** Sets the role somebody holds in one place, or takes them out of it for null. */
export async function setMembership(
  db: FirestoreLike,
  input: { by: string; uid: string; place: string; role: PlaceRole | null },
): Promise<SetMembershipStatus> {
  const chain = chainOfPlace(input.place);
  const isGroup = chain === null && input.place !== CHURCH_WIDE;
  const [over, group] = await Promise.all([
    placesOver(db, input.place),
    isGroup ? db.doc(`${PATHS.groups}/${input.place}`).get() : null,
  ]);
  if (group && !group.exists && input.role !== null) return 'no-place';

  const ref = db.doc(`${PATHS.users}/${input.uid}`);
  return db.runTransaction(async (tx) => {
    const actor = readStanding((await tx.get(db.doc(`${PATHS.users}/${input.by}`))).data());
    const snapshot = await tx.get(ref);
    if (!snapshot.exists) return 'no-person';
    const data = snapshot.data() ?? {};
    const held = readMemberOf(data.memberOf);

    const standing = actor.isAdmin
      ? 'admin'
      : actor.active
        ? highestRoleIn(actor.memberOf, over)
        : null;
    if (!maySetRole(standing, roleIn(held, input.place), input.role)) return 'refused';

    const memberOf = withPlace(held, input.place, input.role);
    tx.update(ref, { memberOf, role: storedRole(memberOf, data.role === 'admin') });
    return 'ok';
  });
}

/**
 * Makes somebody an admin, or stops them being one. An admin's to do, and never
 * to themselves: the last one stepping down would leave nobody to undo it.
 * Their other roles are kept, and are what they go back to.
 */
export async function setAdmin(
  db: FirestoreLike,
  input: { by: string; uid: string; admin: boolean },
): Promise<SetMembershipStatus> {
  if (input.by === input.uid) return 'refused';
  const ref = db.doc(`${PATHS.users}/${input.uid}`);
  return db.runTransaction(async (tx) => {
    const actor = readStanding((await tx.get(db.doc(`${PATHS.users}/${input.by}`))).data());
    const snapshot = await tx.get(ref);
    if (!actor.isAdmin) return 'refused';
    if (!snapshot.exists) return 'no-person';
    tx.update(ref, { role: storedRole(readMemberOf(snapshot.data()?.memberOf), input.admin) });
    return 'ok';
  });
}

/** Firestore's write batch tops out at 500. Same headroom as `eventDeletion`. */
const BATCH_LIMIT = 400;

/**
 * Deletes a group: off every gathering, out of every profile, then the group.
 *
 * In that order, so a run that stops half way leaves a group that can be
 * deleted again, and never a name nobody can see that still opens a door.
 */
export async function deleteGroup(
  db: FirestoreLike,
  input: { by: string; group: string },
): Promise<'ok' | 'refused'> {
  const actor = readStanding((await db.doc(`${PATHS.users}/${input.by}`).get()).data());
  if (!actor.active || (!actor.isAdmin && roleIn(actor.memberOf, CHURCH_WIDE) !== 'core')) {
    return 'refused';
  }

  const lists = await db.collection(PATHS.eventAccess).get();
  const listing = lists.docs.filter((entry) => groupsOf(entry.data()).includes(input.group));
  for (let at = 0; at < listing.length; at += BATCH_LIMIT) {
    const batch = db.batch();
    for (const entry of listing.slice(at, at + BATCH_LIMIT)) {
      batch.set(
        db.doc(`${PATHS.eventAccess}/${entry.id}`),
        { groups: groupsOf(entry.data()).filter((id) => id !== input.group) },
        { merge: true },
      );
    }
    await batch.commit();
  }

  // One transaction each: somebody else may be putting one of them somewhere.
  const users = await db.collection(PATHS.users).get();
  for (const entry of users.docs) {
    if (roleIn(readMemberOf(entry.data()?.memberOf), input.group) === null) continue;
    const ref = db.doc(`${PATHS.users}/${entry.id}`);
    await db.runTransaction(async (tx) => {
      const data = (await tx.get(ref)).data() ?? {};
      const memberOf = withPlace(readMemberOf(data.memberOf), input.group, null);
      tx.update(ref, { memberOf, role: storedRole(memberOf, data.role === 'admin') });
    });
  }

  await db.doc(`${PATHS.groups}/${input.group}`).delete();
  return 'ok';
}
