/**
 * Whose an invitation link is, and whether it still opens.
 *
 * A link works while the person who made it is on the team. Extending one
 * mints a new token, so from then on it is the extender's; one nobody has
 * extended is the inviter's. The server decides this each time a link is
 * opened (`checkMaker` in `functions/src/invitations.ts`); this mirrors it so
 * the Team screen can say so.
 */
import type { Invitation } from '@/types';

export function linkMaker(invitation: Invitation): string | null {
  return invitation.mintedBy ?? invitation.invitedBy;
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
      linkMaker(one) === uid,
  );
}
