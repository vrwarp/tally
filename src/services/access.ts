/**
 * Who may sign in to Tally.
 *
 * An invitation is an admin saying "this Google address may sign in, as this".
 * It exists because authorisation has to be decided *before* the person first
 * appears: there is no `users/{uid}` document to grant a role on until they have
 * signed in, and rules rightly forbid anyone creating their own.
 *
 * The pair is worth keeping straight:
 *
 *   - `invitations/{emailKey}` — the allowlist. Written here, read by
 *     `provisionAccess` at the moment somebody signs in.
 *   - `users/{uid}` — the live authorisation, created by that callable. Roles
 *     are changed there (see `@/services/users`), and it is what the security
 *     rules read on every request.
 *
 * So deleting an invitation stops somebody *arriving*; it does not evict
 * anybody who already has. Removing access is deactivating the profile.
 *
 * ## The pause switch that used to be here
 *
 * An invitation carried an `active` flag, and the Team screen drew it as a
 * checkbox reading "may sign in". It is gone, because it only ever governed a
 * *first* sign-in: `provisionAccess` returns on the profile before it ever
 * reads the invitation, so on the row for anybody who had already arrived the
 * switch was a control over access that changed nothing. Two states for one
 * question — invited or not — and withdrawing already expresses the no.
 *
 * Documents written before the removal may still carry the field. Nothing reads
 * it, here or on the server: a value nobody can see must not be able to refuse
 * somebody at the door. `inviteToTally` deletes it from any document it
 * rewrites, so the field decays out of the collection on its own.
 */
import {
  collection,
  deleteField,
  doc,
  getDoc,
  getDocs,
  onSnapshot,
  runTransaction,
  serverTimestamp,
  setDoc,
  writeBatch,
  type SnapshotOptions,
  type Unsubscribe,
} from 'firebase/firestore';
import { db } from '@/lib/firebase';
import { paths } from '@/lib/paths';
import { toDateOrNull } from '@/services/converters';
import { asRole, emailKey, type Invitation, type Role } from '@/types';

/** The key an invitation's id would have if it were written today. */
function currentKey(id: string): string {
  return emailKey(id.replace(/,/g, '.'));
}

/**
 * The other unspent invitations for the mailbox `id` belongs to.
 *
 * Invitations written before Gmail's dots stopped counting keep the id they
 * were typed under, and a sign-in still falls back to it. So one mailbox can
 * hold `jo,smith@gmail,com` beside `josmith@gmail,com`, and either opens the
 * door. Only Gmail has two spellings, so nobody else pays for the read.
 */
async function otherSpellings(id: string) {
  const key = currentKey(id);
  if (!key.endsWith('@gmail,com')) return [];
  const { docs } = await getDocs(collection(db, paths.invitations()));
  return docs.filter(
    (held) => held.id !== id && currentKey(held.id) === key && !held.data().resolvedAt,
  );
}

function strings(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((entry): entry is string => typeof entry === 'string') : [];
}

function toInvitation(snapshot: {
  id: string;
  data: (options?: SnapshotOptions) => Record<string, unknown> | undefined;
}): Invitation {
  // Estimated, because an unacknowledged `invitedAt` otherwise reads as no date
  // and sorts the invitation somebody just made to the foot of the list.
  const data = snapshot.data({ serverTimestamps: 'estimate' }) ?? {};
  const link = data.kind === 'link';
  return {
    id: snapshot.id,
    /*
     * A link has no address until somebody redeems it, and its id is a hash —
     * so the fallback that reads an address out of the id is for the other
     * kind only. A link row is named by its label instead.
     */
    ...(link
      ? { kind: 'link' as const }
      : { email: typeof data.email === 'string' ? data.email : snapshot.id.replace(/,/g, '.') }),
    ...(typeof data.email === 'string' && link ? { email: data.email } : {}),
    role: asRole(data.role) ?? 'counselor',
    invitedAt: toDateOrNull(data.invitedAt),
    invitedBy: typeof data.invitedBy === 'string' ? data.invitedBy : null,
    ...(typeof data.note === 'string' && data.note ? { note: data.note } : {}),
    ...(typeof data.label === 'string' && data.label ? { label: data.label } : {}),
    ...(typeof data.mintedBy === 'string' ? { mintedBy: data.mintedBy } : {}),
    ...(typeof data.sentBy === 'string' ? { sentBy: data.sentBy } : {}),
    tokenExpiresAt: toDateOrNull(data.tokenExpiresAt),
    gatherings: strings(data.gatherings),
    groups: strings(data.groups),
    resolvedAt: toDateOrNull(data.resolvedAt),
    ...(typeof data.redeemedBy === 'string' ? { redeemedBy: data.redeemedBy } : {}),
    ...(typeof data.redeemedEmail === 'string' ? { redeemedEmail: data.redeemedEmail } : {}),
    ...(typeof data.redeemedName === 'string' ? { redeemedName: data.redeemedName } : {}),
    placed: strings(data.placed),
    skipped: strings(data.skipped),
    placedGroups: strings(data.placedGroups),
    skippedGroups: strings(data.skippedGroups),
  };
}

/**
 * Core and up: the rules deny this read to a counselor.
 *
 * Unordered on the wire, and sorted here. It used to `orderBy('email')`, which
 * is a filter as much as an order: Firestore drops from an ordered query every
 * document that lacks the field, so the day links arrived — a link has no
 * address until somebody redeems it — every link would have been missing from
 * the list that exists to show them. The collection is small enough that the
 * sort belongs on this side.
 */
export function subscribeInvitations(
  onChange: (invitations: Invitation[]) => void,
  onError?: (error: Error) => void,
): Unsubscribe {
  return onSnapshot(
    collection(db, paths.invitations()),
    (snapshot) => {
      const ids = new Set(snapshot.docs.map((held) => held.id));
      onChange(
        snapshot.docs
          // An old spelling beside the current one is never read at sign-in, so
          // drawing it would be a second row, and perhaps a second role, for
          // one mailbox.
          .filter((held) => currentKey(held.id) === held.id || !ids.has(currentKey(held.id)))
          .map(toInvitation)
          .sort(byInvitedAtThenName),
      );
    },
    (error) => onError?.(error),
  );
}

/** Newest first, because the row somebody is looking for is the one they just made. */
function byInvitedAtThenName(a: Invitation, b: Invitation): number {
  const at = (b.invitedAt?.getTime() ?? 0) - (a.invitedAt?.getTime() ?? 0);
  if (at !== 0) return at;
  return (a.email ?? a.label ?? a.id).localeCompare(b.email ?? b.label ?? b.id);
}

/**
 * Invites an address, or changes the role on one already invited.
 *
 * Idempotent by construction: the document id is derived from the address, so
 * inviting the same person twice updates the invitation instead of creating a
 * second one that disagrees with the first.
 *
 * `active` is deleted rather than written, which is what retires the flag
 * described above from any document this touches — a rewrite that left it
 * behind would keep a value on the record that looks like it still decides
 * something. Deleting a field that is not there is not an error.
 *
 * `invitedBy` is written only when the invitation is new. The rules hold it
 * write-once, because it is who may withdraw the row, so a re-invite that
 * named its own writer would be refused whenever somebody else sent the first
 * one: an admin changing the role on a core member's invitation, or a second
 * core member inviting the same counselor. The original inviter stays on the
 * row instead, and `sentBy` says whose invitation it is now.
 */
export async function inviteToTally(
  email: string,
  role: Role,
  invitedBy: string,
  note?: string,
  /**
   * The chains to put them on at first sign-in — see `InvitationDoc`. Written
   * whole rather than merged: unticking a gathering on a re-invite has to be
   * able to take it off again.
   */
  gatherings: readonly string[] = [],
  /** The groups to put them in, the same way. */
  groups: readonly string[] = [],
  /**
   * Whoever is pressing the button, where `invitedBy` is somebody else. The
   * invitation stands on them, and the rules take nobody else's name.
   */
  sentBy: string = invitedBy,
): Promise<void> {
  const address = email.trim().toLowerCase();
  if (!address) throw new Error('An email address is required.');

  const key = emailKey(address);
  const ref = doc(db, paths.invitation(key));
  const held = await getDoc(ref);
  const inviter = held.exists() ? held.data()?.invitedBy : undefined;
  const invitation = {
    email: address,
    role,
    active: deleteField(),
    invitedAt: serverTimestamp(),
    ...(typeof inviter === 'string' && inviter ? {} : { invitedBy }),
    sentBy,
    gatherings: [...gatherings],
    groups: [...groups],
    ...(note?.trim() ? { note: note.trim() } : {}),
  };

  /*
   * An invitation above counselor under an old spelling goes in the same write,
   * so that the mailbox is not left holding two that disagree.
   */
  const elevated = (await otherSpellings(key)).filter(
    (other) => (other.data().role ?? 'counselor') !== 'counselor',
  );
  if (elevated.length === 0) {
    await setDoc(ref, invitation, { merge: true });
    return;
  }
  const batch = writeBatch(db);
  batch.set(ref, invitation, { merge: true });
  for (const other of elevated) batch.delete(doc(db, paths.invitation(other.id)));
  await batch.commit();
}

/**
 * Withdraws an invitation — an address one or a link.
 *
 * Never offered on a redeemed row: withdrawing would evict nobody and would
 * delete the only record of who arrived on it. The rules say the same to core,
 * but not to an admin, and a row can be redeemed or re-minted between being
 * drawn and being pressed. So it is read again here, and a row that has moved
 * on is refused rather than reported as withdrawn.
 */
export async function withdrawInvitation(id: string): Promise<void> {
  const ref = doc(db, paths.invitation(id));
  /*
   * Every spelling of the mailbox, or none. Deleting only the row on screen
   * would leave an older one a sign-in still honours, after a toast that said
   * they can no longer arrive.
   */
  const others = await otherSpellings(id);
  await runTransaction(db, async (transaction) => {
    const held = await transaction.get(ref);
    // No message, so the screen says its own translated sentence; the list
    // beside it already shows what the row has become.
    if (!held.exists() || held.data().resolvedAt) throw new Error();
    transaction.delete(ref);
    for (const other of others) transaction.delete(doc(db, paths.invitation(other.id)));
  });
}
