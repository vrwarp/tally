/**
 * Which groups are on each event.
 *
 * One document per repeat chain, shaped after `skippedNights` for the same
 * reason: the fact is about a gathering, not about a night, and most nights on
 * the calendar have no document to hang it on. A chain with no document has no
 * group on it, which leaves Church-wide and whoever was added by name.
 *
 * Adding and removing are transforms rather than a rewrite of the list, because
 * two leaders are plausibly holding this sheet at once and whichever phone
 * saved second would silently undo the other.
 */
import {
  arrayRemove,
  arrayUnion,
  collection,
  doc,
  onSnapshot,
  serverTimestamp,
  setDoc,
  updateDoc,
  type Unsubscribe,
} from 'firebase/firestore';
import { db } from '@/lib/firebase';
import { paths } from '@/lib/paths';
import { toDateOrNull } from '@/services/converters';
import type { EventAccess } from '@/types';

function toEventAccess(id: string, data: Record<string, unknown> | undefined): EventAccess {
  const groups = Array.isArray(data?.groups) ? data.groups : [];
  return {
    id,
    chainKey: id,
    groups: groups.filter((group): group is string => typeof group === 'string'),
    updatedAt: toDateOrNull(data?.updatedAt),
    updatedBy: typeof data?.updatedBy === 'string' ? data.updatedBy : '',
  };
}

/**
 * Every list, live, keyed by `chainKey`.
 *
 * The whole collection rather than a query: the client needs to know about an
 * event its reader is *not* on in order to draw the locked row, so "only mine"
 * would be exactly the wrong selection.
 */
export function subscribeEventAccess(
  onChange: (access: Map<string, EventAccess>) => void,
  onError?: (error: Error) => void,
): Unsubscribe {
  return onSnapshot(
    collection(db, paths.eventAccessCollection()),
    (snapshot) => {
      onChange(new Map(snapshot.docs.map((d) => [d.id, toEventAccess(d.id, d.data())])));
    },
    onError,
  );
}

/** Puts groups on an event, making its list if it has none yet. */
export async function addChainGroups(
  chainKey: string,
  groups: readonly string[],
  uid: string,
): Promise<void> {
  if (groups.length === 0) return;
  await setDoc(
    doc(db, paths.eventAccess(chainKey)),
    {
      chainKey,
      groups: arrayUnion(...groups),
      updatedAt: serverTimestamp(),
      updatedBy: uid,
    },
    { merge: true },
  );
}

/** Takes a group off an event. Anybody in it who is on it another way stays. */
export async function removeChainGroup(
  chainKey: string,
  group: string,
  uid: string,
): Promise<void> {
  await updateDoc(doc(db, paths.eventAccess(chainKey)), {
    groups: arrayRemove(group),
    updatedAt: serverTimestamp(),
    updatedBy: uid,
  });
}
