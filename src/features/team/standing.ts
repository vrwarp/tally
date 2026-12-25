/**
 * Whose an invitation is, and whether it still lets anybody in.
 *
 * A link works while the person who made it is on the team. Extending one
 * mints a new token, so from then on it is the extender's; one nobody has
 * extended is the inviter's. The server decides this each time a link is
 * opened (`checkMaker` in `functions/src/invitations.ts`); this mirrors it so
 * the Team screen can say so.
 *
 * An address is the same: it is whoever last invited it, and stops with them
 * (`grantedByAddress` in `functions/src/access.ts`).
 */
import type { Invitation } from '@/types';

export function standsOn(invitation: Invitation): string | null {
  return invitation.mintedBy ?? invitation.sentBy ?? invitation.invitedBy;
}

/** The links suspending this person stops, or restoring them brings back. */
export function openLinksBy(
  invitations: readonly Invitation[],
  uid: string,
  nowMs: number,
): Invitation[] {
  return invitations.filter(
    (one) =>
      one.kind === 'link' &&
      one.resolvedAt === null &&
      (one.tokenExpiresAt?.getTime() ?? 0) > nowMs &&
      standsOn(one) === uid,
  );
}

/** The unused address invitations that stop, or come back, with this person. */
export function openAddressesBy(invitations: readonly Invitation[], uid: string): Invitation[] {
  return invitations.filter(
    (one) =>
      one.kind !== 'link' && one.email && one.resolvedAt === null && standsOn(one) === uid,
  );
}
