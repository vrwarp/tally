/**
 * What redeeming an invitation put somebody on, and what it could not.
 *
 * Two screens say this and they must say it identically: the grant screen,
 * where an ordinary first sign-in happened to consume an invitation, and the
 * join screen, where somebody pressed **Join**. P5 is the argument for saying
 * it at all — a placement is the one moment Tally can confirm the text message
 * the volunteer is holding, and a skip is a fact somebody has to receive rather
 * than discover at a door on Sunday.
 *
 * The skip is not an error and is not styled as one: nothing broke, the person
 * who invited them has simply come off the gathering since, and the way out is
 * to ask a human. It is warned rather than shouted.
 *
 * A one-off carries its date and a chain does not, which is P5's "put on the
 * retreat (Sep 12 only)". The distinction is invisible to the person added and
 * permanent — being on *the retreat* is not being on the trips that follow it —
 * so the server answers `oneOffAt` beside the title rather than leaving the
 * screen to guess, and the date is formatted here because the server has no
 * idea what language anybody reads.
 */
import { useTranslations } from 'use-intl';
import { useInvitedTo } from '@/features/auth/useInvitedTo';
import type { GatheringName } from '@/services/functions';

export function PlacementNotes({
  placed,
  skipped,
  placedGroups,
  skippedGroups,
  invitedByName = null,
}: {
  placed?: GatheringName[];
  skipped?: GatheringName[];
  placedGroups?: string[];
  skippedGroups?: string[];
  /** The inviter, where the screen knows them. The grant screen does not. */
  invitedByName?: string | null;
}) {
  const t = useTranslations('Auth');
  const invitedTo = useInvitedTo();
  const put = invitedTo(placed, placedGroups);
  const missed = invitedTo(skipped, skippedGroups);
  const count = (skipped?.length ?? 0) + (skippedGroups?.length ?? 0);

  return (
    <>
      {put ? (
        <p className="text-sm text-ink-300">{t('placed', { gatherings: put })}</p>
      ) : null}
      {missed ? (
        <p className="text-sm text-warn-400">
          {invitedByName
            ? t('skippedByName', {
                gatherings: missed,
                name: invitedByName,
                count,
              })
            : t('skipped', { gatherings: missed, count })}
        </p>
      ) : null}
    </>
  );
}
