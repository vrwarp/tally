/**
 * Groups: the named lists of people who share events.
 *
 * What is stored under a group is its name. Who is in one, and as what, is on
 * each person's own profile, where the rules can read it without a second
 * lookup, and only the server writes that.
 */
import {
  collection,
  doc,
  onSnapshot,
  serverTimestamp,
  setDoc,
  updateDoc,
  type Unsubscribe,
} from 'firebase/firestore';
import type { PlaceRole } from '@/lib/eventAccess';
import { db } from '@/lib/firebase';
import { paths } from '@/lib/paths';
import { deleteGroup as callDeleteGroup, setMembership } from '@/services/functions';
import type { Group } from '@/types';

/** As long as a group's name can be. The rules hold the same line. */
export const GROUP_NAME_MAX = 60;

export function subscribeGroups(
  onChange: (groups: Map<string, Group>) => void,
  onError?: (error: Error) => void,
): Unsubscribe {
  return onSnapshot(
    collection(db, paths.groups()),
    (snapshot) =>
      onChange(
        new Map(
          snapshot.docs.map((held) => {
            const name: unknown = held.data().name;
            return [held.id, { id: held.id, name: typeof name === 'string' ? name : held.id }];
          }),
        ),
      ),
    onError,
  );
}

/** Makes a group with nobody in it, and answers its id. */
export async function createGroup(name: string, uid: string): Promise<string> {
  const ref = doc(collection(db, paths.groups()));
  await setDoc(ref, { name: name.trim(), updatedAt: serverTimestamp(), updatedBy: uid });
  return ref.id;
}

export async function renameGroup(id: string, name: string, uid: string): Promise<void> {
  await updateDoc(doc(db, paths.group(id)), {
    name: name.trim(),
    updatedAt: serverTimestamp(),
    updatedBy: uid,
  });
}

export async function deleteGroup(group: string): Promise<void> {
  await callDeleteGroup({ group });
}

/** Sets what somebody is in one place, or takes them out of it for null. */
export async function setRoleIn(
  uid: string,
  place: string,
  role: PlaceRole | null,
): Promise<void> {
  await setMembership({ uid, place, role });
}

/** Makes somebody an admin, or stops them being one. They keep their other roles. */
export async function setAdmin(uid: string, admin: boolean): Promise<void> {
  await setMembership({ uid, place: 'admins', role: admin ? 'admin' : null });
}
