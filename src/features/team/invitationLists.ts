/**
 * The invitations, sorted into the three questions they are.
 *
 * Read by the Invited tab, which acts on them, and by the Groups tab, which only
 * says who is on their way. One sorting for both, so that the two never disagree
 * about how many there are.
 */
import { useCallback, useMemo, useState } from 'react';
import { readDismissedSkips, skipId, writeDismissedSkips } from '@/features/team/dismissedSkips';
import { hasStopped } from '@/features/team/standing';
import { eventPlace, roleIn } from '@/lib/eventAccess';
import { canonicalEmail, type Invitation, type UserProfile } from '@/types';

/** How long an arrival stays news. The proposal's word for it is "this week". */
const ARRIVED_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;

/** One gathering one redemption could not carry out. */
export interface OutstandingSkip {
  invitation: Invitation;
  /** A group, or `event:<chain>`. */
  place: string;
  id: string;
}

export interface InvitationLists {
  /** Waiting to be used. */
  pending: Invitation[];
  /** Used this week. */
  arrived: Invitation[];
  /** Placements somebody still has to make by hand. */
  outstanding: OutstandingSkip[];
  /** How many of all these are somebody's to do, rather than to wait for. */
  toDo: number;
}

export function useInvitationLists(
  invitations: Invitation[] | null,
  /** The signed-in team. Null while the roster read is in flight. */
  members: UserProfile[] | null,
  membersError: string | null,
): { lists: InvitationLists | null; dismissSkip: (skip: OutstandingSkip) => void } {
  // Read once: it is the reader's own note to themselves, and nothing else in
  // the app writes the key.
  const [dismissed, setDismissed] = useState<ReadonlySet<string>>(readDismissedSkips);

  /*
   * Held at `null` until the roster arrives, because until then the screen
   * cannot say which address invitations are outstanding and a count is a
   * claim. A roster that failed outright is the one case they are listed
   * unfiltered — the other tabs are already carrying that error, and a list
   * with a stale row in it is a better answer than one that has gone silent
   * about who may arrive.
   *
   * Compared on the canonical address rather than lowercased: an invitation
   * typed `josmith@gmail.com` is the profile that signed in as
   * `jo.smith@gmail.com`, and a plain `toLowerCase()` here would keep that
   * mailbox under "have not yet" for as long as the deployment lived.
   */
  const lists = useMemo(() => {
    if (!invitations || !(members || membersError)) return null;
    const byUid = new Map((members ?? []).map((member) => [member.id, member]));
    const signedIn = new Set((members ?? []).map((member) => canonicalEmail(member.email)));
    const now = Date.now();

    const pending: Invitation[] = [];
    const arrived: Invitation[] = [];
    const outstanding: OutstandingSkip[] = [];

    for (const invitation of invitations) {
      if (invitation.resolvedAt) {
        if (invitation.resolvedAt.getTime() >= now - ARRIVED_WINDOW_MS) arrived.push(invitation);
        for (const place of [
          ...(invitation.skippedGroups ?? []),
          ...(invitation.skipped ?? []).map(eventPlace),
        ]) {
          /*
           * A skip that has since been fixed disappears on its own, because
           * "fixed" is a fact on their profile, which every phone can read —
           * whether it was fixed by Add now, by an admin, or by somebody at a
           * door three days later. Only the explicit Dismiss needs storage.
           */
          const who = invitation.redeemedBy ? byUid.get(invitation.redeemedBy) : undefined;
          if (who && (who.role === 'admin' || roleIn(who.memberOf, place) !== null)) continue;
          const id = skipId(invitation.id, place);
          if (!dismissed.has(id)) outstanding.push({ invitation, place, id });
        }
        continue;
      }
      if (invitation.email && signedIn.has(canonicalEmail(invitation.email))) continue;
      pending.push(invitation);
    }

    /*
     * One that stopped with whoever sent it is somebody's to do: somebody is
     * counting on it, and nothing else will say so before they are at the door.
     * One that had already run out was not what stopped them.
     */
    const needsAnother = (invitation: Invitation) =>
      members !== null &&
      hasStopped(invitation, byUid) &&
      (invitation.kind !== 'link' || (invitation.tokenExpiresAt?.getTime() ?? 0) > now);

    return {
      pending,
      arrived,
      outstanding,
      toDo: outstanding.length + pending.filter(needsAnother).length,
    };
  }, [invitations, members, membersError, dismissed]);

  const dismissSkip = useCallback((skip: OutstandingSkip) => {
    setDismissed((current) => {
      const next = new Set(current).add(skip.id);
      writeDismissedSkips(next);
      return next;
    });
  }, []);

  return { lists, dismissSkip };
}
