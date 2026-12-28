/**
 * Inviting somebody, and who has been invited and has not turned up yet — with
 * what happened to the ones who have.
 *
 * The form opens over whichever tab the reader is on. The list is the Invited
 * tab, and holds four kinds of row, and they are four kinds rather than one
 * list with badges because each of them is a different question:
 *
 * - **A link** is named by the words the inviter typed, because it has no
 *   address until somebody spends it. It says when it stops working and
 *   carries the two acts that keep it alive: **Extend**, which mints a new
 *   token, and **QR**, which mints a ten-minute one for the person standing in
 *   the room. Both re-mint, so the row's id changes underneath them — every
 *   act here reads the row back off the subscription rather than assuming the
 *   id it started with is still there.
 * - **An address** is the old kind, and now says who invited it and what it is
 *   for.
 * - **Arrived this week** is the confirmation the inviter would otherwise have
 *   to go looking for: the name and the address the link was actually spent
 *   by. A name nobody recognises is one tap from a suspension, one tab over.
 *   These rows carry no Withdraw — the invitation is now the audit record of
 *   who arrived on it, and deleting it would evict nobody.
 * - **An outstanding placement** is the one thing on this card that is somebody's
 *   to do: a gathering the redemption could not add them to, because the
 *   inviter had come off it in the meantime. It stays until the person is on
 *   the gathering or somebody says to stop asking.
 *
 * Withdraw appears only where the rules would actually allow the delete — an
 * admin on any unspent invitation, a core member on the counselor ones they
 * created. Extend and QR likewise: the person who made the link, or an admin. A
 * control that produces a permission error is worse than no control.
 */
import { useMemo, useState } from 'react';
import {
  Badge,
  Button,
  Card,
  EmptyState,
  ErrorBanner,
  Modal,
  SkeletonRows,
} from '@/components/ui';
import { useAuth } from '@/context/authContext';
import { useToast } from '@/context/toastContext';
import { useServerText } from '@/hooks/useServerText';
import { useTimeFormats } from '@/hooks/useTimeFormats';
import { Identity, RoleTag } from '@/features/team/Identity';
import { invitedPlaces, useMyRoleOver, usePlaceName } from '@/features/team/gatherings';
import type { InvitationLists, OutstandingSkip } from '@/features/team/invitationLists';
import { hasStopped as stoppedWithMaker, standsOn } from '@/features/team/standing';
import { InviteForm } from '@/features/team/InviteForm';
import { InviteLinkPanel, type MintedLink } from '@/features/team/InviteLinkPanel';
import { maySetRole, type PlaceRole } from '@/lib/eventAccess';
import { inviteToTally, withdrawInvitation } from '@/services/access';
import { setRoleIn } from '@/services/groups';
import { refreshInvitationLink, type InviteLife } from '@/services/functions';
import type { Invitation, UserProfile } from '@/types';
import { useTranslations } from 'use-intl';

/** What an invitation makes somebody in each place it names. */
const roleAsked = (invitation: Invitation): PlaceRole =>
  invitation.role === 'admin' ? 'core' : invitation.role;

export interface InviteCardProps {
  /** The signed-in team. Null while the roster read is in flight. */
  members: UserProfile[] | null;
  /** Everybody invited, or null while that read is in flight. */
  invitations: Invitation[] | null;
  invitationsError: string | null;
  /** The same, sorted. Null until both reads can say what each one is. */
  lists: InvitationLists | null;
  dismissSkip: (skip: OutstandingSkip) => void;
  /** Whether the list is the tab on screen. The form can open over any of them. */
  listed: boolean;
  /** The groups to open the form with already ticked, or null while it is shut. */
  inviting: readonly string[] | null;
  onInvitingDone: () => void;
  onShowPerson: (id: string) => void;
}

export function InviteCard({
  members,
  invitations,
  invitationsError,
  lists,
  dismissSkip,
  listed,
  inviting,
  onInvitingDone,
  onShowPerson,
}: InviteCardProps) {
  const t = useTranslations('Team');
  const tCommon = useTranslations('Common');
  const time = useTimeFormats();
  const { profile, can } = useAuth();
  const { show } = useToast();
  const serverText = useServerText();
  const placeName = usePlaceName();
  const roleOver = useMyRoleOver();

  /**
   * Which invitation, if any, is one tap from being deleted.
   *
   * One id rather than a set: arming a second row disarms the first, which is
   * the behaviour a half-finished confirmation should have.
   */
  const [confirmingWithdrawal, setConfirmingWithdrawal] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  /** The token in hand, if there is one. See `InviteLinkPanel`. */
  const [minted, setMinted] = useState<MintedLink | null>(null);

  const uid = profile?.id ?? '';
  const isAdmin = can('admin');
  const byUid = useMemo(
    () => new Map((members ?? []).map((member) => [member.id, member])),
    [members],
  );

  const nameOf = (id: string | null): string => {
    const member = id ? byUid.get(id) : undefined;
    return member ? member.displayName || member.email : t('someoneNoLongerHere');
  };

  /** Who sent it, by name, for the "invited by" every row now carries. */
  const inviterName = (invitation: Invitation): string => nameOf(invitation.invitedBy);

  /** Never guessed at from a roster that has not arrived. */
  const hasStopped = (invitation: Invitation): boolean =>
    members !== null && stoppedWithMaker(invitation, byUid);

  const gatheringNames = (invitation: Invitation): string | null => {
    const named = invitedPlaces(invitation, placeName);
    return named.length > 0 ? named.join(', ') : null;
  };

  /**
   * Puts a withdrawn invitation back, exactly as it was.
   *
   * The document id is derived from the address, so re-inviting writes the same
   * document the delete removed rather than a second one — which is what makes
   * an undo possible at all here. Role, note and gatherings are carried back
   * because an undo that returns somebody as a counselor they were not, on none
   * of the gatherings they were invited to, is not an undo. `invitedBy` is the
   * *original* inviter and not whoever pressed Undo: the field is write-once in
   * the rules precisely so that this restore can put back what was there. It
   * stands on whoever pressed Undo, though: they are who is letting them in.
   */
  const restoreInvitation = async (invitation: Invitation) => {
    if (!profile || !invitation.email) return;
    setBusyId(invitation.id);
    try {
      await inviteToTally(
        invitation.email,
        invitation.role,
        invitation.invitedBy ?? profile.id,
        invitation.note,
        invitation.gatherings ?? [],
        invitation.groups ?? [],
        profile.id,
      );
      show(t('invitedAgain', { email: invitation.email }), { tone: 'success' });
    } catch {
      show(t('restoreInviteFailed'), { tone: 'error' });
    } finally {
      setBusyId(null);
    }
  };

  const dropInvitation = async (invitation: Invitation) => {
    setBusyId(invitation.id);
    try {
      await withdrawInvitation(invitation.id);
      // Its link may be the one on screen, still offering Copy.
      setMinted((current) => (current?.id === invitation.id ? null : current));
      if (invitation.kind === 'link') {
        /*
         * No Undo on a link, and the toast says why rather than leaving a gap
         * where one usually is. Re-inviting an address rewrites the same
         * document; a link's token was shown once and is not in this browser
         * any more, so "putting it back" could only mean minting a different
         * link — which is the Create button, not an undo.
         */
        show(t('linkWithdrawn', { label: invitation.label ?? '' }), { tone: 'success' });
      } else {
        // The only way back from a `deleteDoc`. Without it the confirmation of
        // an irreversible act is the one toast in the app that offers nothing.
        show(t('withdrawn', { email: invitation.email ?? '' }), {
          tone: 'success',
          // Except on one that had stopped: putting it back would start it again.
          ...(hasStopped(invitation)
            ? {}
            : { action: { label: tCommon('undo'), onPress: () => void restoreInvitation(invitation) } }),
        });
      }
    } catch (cause) {
      show(serverText(cause, t('withdrawInviteFailed')), { tone: 'error' });
    } finally {
      setBusyId(null);
    }
  };

  /**
   * Extend, and QR: the same act with two lifetimes.
   *
   * Both mint a new token and retire the old one, so both end on the panel
   * that shows a token — anything else would leave somebody holding a row
   * whose link had just stopped working with no way to see the new one.
   */
  const remint = async (invitation: Invitation, life: InviteLife) => {
    setBusyId(invitation.id);
    try {
      const { data } = await refreshInvitationLink({ id: invitation.id, life });
      setMinted({
        ...data,
        label: invitation.label ?? '',
        life,
        role: invitation.role,
        replaces: true,
        // A re-mint keeps the row's placement; the server carries it across.
        gatherings: invitedPlaces(invitation, placeName, t('unknownGathering')),
      });
    } catch (cause) {
      show(serverText(cause, t('extendFailed')), { tone: 'error' });
    } finally {
      setBusyId(null);
    }
  };

  const addToGathering = async (skip: OutstandingSkip) => {
    const who = skip.invitation.redeemedBy;
    if (!who || !profile) return;
    setBusyId(skip.id);
    try {
      await setRoleIn(who, skip.place, roleAsked(skip.invitation));
      show(
        t('addedToGathering', {
          name: skip.invitation.redeemedName || skip.invitation.redeemedEmail || '',
          gathering: placeName(skip.place) ?? t('unknownGathering'),
        }),
        { tone: 'success' },
      );
    } catch (cause) {
      show(serverText(cause, t('addToGatheringFailed')), { tone: 'error' });
    } finally {
      setBusyId(null);
    }
  };

  /** Mirrors the delete rule in `firestore.rules`; it does not enforce it. */
  const mayWithdraw = (invitation: Invitation) =>
    invitation.resolvedAt === null &&
    (isAdmin || (invitation.invitedBy === uid && invitation.role !== 'admin'));

  /**
   * Mirrors `refreshInvitationLink`: the person who made the link, or an admin.
   * Not the same test as Withdraw — a link's role does not come into it.
   */
  const mayRemint = (invitation: Invitation) => isAdmin || invitation.invitedBy === uid;

  /** Whoever could give them that role there by hand. */
  const mayAddTo = (skip: OutstandingSkip) =>
    maySetRole(roleOver(skip.place), null, roleAsked(skip.invitation));

  const spent = minted
    ? invitations?.find((one) => one.id === minted.id && one.resolvedAt !== null)
    : undefined;
  const usedBy = spent ? spent.redeemedName || spent.redeemedEmail || t('somebody') : null;

  /** The token on screen exists nowhere else, so nothing may replace it unasked. */
  const holdingAnother = (invitation: Invitation) =>
    minted !== null && minted.id !== invitation.id;

  /*
   * The token is the only copy that will ever exist. Made in the form, it is
   * shown where the form was; closing that window without pressing Done keeps
   * it at the top of this tab, because a tap beside a window is an easy thing
   * to do by accident and nothing could bring the link back.
   */
  const inHand = minted ? (
    <InviteLinkPanel
      minted={minted}
      usedBy={usedBy}
      onDismiss={() => {
        setMinted(null);
        if (inviting) onInvitingDone();
      }}
    />
  ) : null;

  return (
    <>
      {inviting ? (
        <Modal open onClose={onInvitingDone} title={t('inviteSomeone')} autoFocusField={!minted}>
          {inHand ?? (
            <InviteForm
              members={members}
              invitations={invitations}
              places={inviting}
              onMinted={setMinted}
              onInvited={onInvitingDone}
              onShowPerson={onShowPerson}
            />
          )}
        </Modal>
      ) : null}

      {listed ? (
      <Card className="overflow-hidden">
        {inHand && !inviting ? (
          <div className="border-b border-ink-800 px-4 py-3">{inHand}</div>
        ) : null}

        {invitationsError ? (
          <div className="px-4 py-3">
            <ErrorBanner message={invitationsError} />
          </div>
        ) : !lists ? (
          <>
            <span role="status" className="sr-only">
              {t('loadingInvitations')}
            </span>
            <div aria-hidden="true">
              <SkeletonRows count={2} />
            </div>
          </>
        ) : (
          <>
            {lists.outstanding.length > 0 ? (
              <section aria-labelledby="team-outstanding" className="first:[&>h3]:border-t-0">
                {/* A rule above as well as below. With only the lower one the
                    amber band welded itself to the primary button 12px above
                    it and read as a footnote about that button, rather than as
                    a queue of work about people who have already arrived. */}
                <h3
                  id="team-outstanding"
                  className="border-y border-ink-800 bg-warn-500/5 px-4 py-1.5 text-xs font-semibold text-warn-300"
                >
                  {t('outstandingHeading')}
                </h3>
                <ul className="divide-y divide-ink-800">
                  {lists.outstanding.map((skip) => (
                    <li key={skip.id} className="flex flex-col gap-2 px-4 py-3">
                      <Identity
                        title={t('arrivedName', {
                          name:
                            skip.invitation.redeemedName ||
                            skip.invitation.redeemedEmail ||
                            skip.invitation.label ||
                            '',
                          when: skip.invitation.resolvedAt
                            ? time.weekdayDate(skip.invitation.resolvedAt)
                            : '',
                        })}
                        meta={
                          <p className="text-xs leading-snug text-warn-300">
                            {t('skipDetail', {
                              gathering: placeName(skip.place) ?? t('unknownGathering'),
                              // Whose standing it was tried on, which need not be the inviter's.
                              inviter: nameOf(standsOn(skip.invitation)),
                            })}
                          </p>
                        }
                      />
                      <div className="flex flex-wrap items-center gap-2">
                        {mayAddTo(skip) ? (
                          <Button
                            variant="secondary"
                            loading={busyId === skip.id}
                            onClick={() => void addToGathering(skip)}
                          >
                            {t('addNow')}
                          </Button>
                        ) : (
                          <p className="text-xs text-ink-400">
                            {t('askSomebodyOnIt', {
                              gathering: placeName(skip.place) ?? t('unknownGathering'),
                            })}
                          </p>
                        )}
                        <Button variant="ghost" onClick={() => dismissSkip(skip)}>
                          {tCommon('dismiss')}
                        </Button>
                      </div>
                    </li>
                  ))}
                </ul>
              </section>
            ) : null}

            {lists.pending.length === 0 ? (
              <EmptyState title={t('invitesEmptyTitle')} description={t('invitesEmptyBody')} />
            ) : (
              <section aria-labelledby="team-pending" className="first:[&>h3]:border-t-0">
                {/* Its own heading, so the amber section visibly closes before
                    this one opens. Without it an unused invitation is the next
                    thing under "Add now / Dismiss" and reads as a second item
                    of still-to-do work. */}
                <h3
                  id="team-pending"
                  className="border-y border-ink-800 px-4 py-1.5 text-xs font-semibold text-ink-400"
                >
                  {t('pendingHeading')}
                </h3>
                {lists.pending.some(
                  (one) => one.kind === 'link' && mayRemint(one) && holdingAnother(one),
                ) ? (
                  <p id="team-link-in-hand" className="px-4 pt-3 text-xs text-ink-400">
                    {t('finishLinkFirst')}
                  </p>
                ) : null}
                <ul className="divide-y divide-ink-800">
                {lists.pending.map((invitation) => {
                  const link = invitation.kind === 'link';
                  const expired =
                    invitation.tokenExpiresAt !== null &&
                    invitation.tokenExpiresAt.getTime() < Date.now();
                  const stopped = hasStopped(invitation);
                  const maker = standsOn(invitation);
                  const gatherings = gatheringNames(invitation);

                  return (
                    <li
                      key={invitation.id}
                      className="flex flex-col gap-2 px-4 py-3 sm:flex-row sm:items-center sm:justify-between sm:gap-4"
                    >
                      <Identity
                        title={link ? (invitation.label ?? '') : (invitation.email ?? '')}
                        badge={
                          link ? <Badge tone="neutral">{t('linkBadge')}</Badge> : undefined
                        }
                        meta={
                          <div className="flex flex-col gap-0.5 text-xs text-ink-400">
                            {/* The granted role speaks the roster's vocabulary:
                                a pending Core team is an elevation, and it used
                                to hide in the grey. */}
                            <p className="flex flex-wrap items-center gap-1.5">
                              <RoleTag role={invitation.role} />
                              <span>·</span>
                              <span>{t('invitedBy', { name: inviterName(invitation) })}</span>
                              {invitation.invitedAt ? (
                                <span>· {time.relative(invitation.invitedAt)}</span>
                              ) : null}
                              {maker !== invitation.invitedBy ? (
                                <span>
                                  ·{' '}
                                  {t(link ? 'extendedBy' : 'reinvitedBy', { name: nameOf(maker) })}
                                </span>
                              ) : null}
                            </p>
                            {stopped && !expired ? (
                              <p className="text-warn-400">
                                {t(
                                  link
                                    ? mayRemint(invitation)
                                      ? 'linkStopped'
                                      : 'linkStoppedNotYours'
                                    : isAdmin || invitation.role !== 'admin'
                                      ? 'addressStopped'
                                      : 'addressStoppedNotYours',
                                  { name: nameOf(maker) },
                                )}
                              </p>
                            ) : link && invitation.tokenExpiresAt ? (
                              <p className={expired ? 'text-warn-400' : undefined}>
                                {expired
                                  ? t(mayRemint(invitation) ? 'linkExpired' : 'linkExpiredNotYours', {
                                      when: time.weekdayDate(invitation.tokenExpiresAt),
                                    })
                                  : t('linkPending', {
                                      when: time.weekdayDate(invitation.tokenExpiresAt),
                                    })}
                              </p>
                            ) : null}
                            {gatherings ? <p>{t('putsThemOn', { gatherings })}</p> : null}
                          </div>
                        }
                      />

                      {/*
                        * The destructive control costs a second, red tap — the
                        * shape the event page already uses for calling off a
                        * gathering — and the toast that follows offers the way
                        * back. Withdrawing is a `deleteDoc`, and it used to
                        * wear `ghost`, the quietest variant in the system, and
                        * fire on one tap.
                        */}
                      <div className="flex flex-wrap items-center gap-x-2 gap-y-2">
                        {link && mayRemint(invitation) ? (
                          <>
                            <Button
                              variant="secondary"
                              loading={busyId === invitation.id}
                              disabled={busyId !== null || holdingAnother(invitation)}
                              aria-describedby={
                                holdingAnother(invitation) ? 'team-link-in-hand' : undefined
                              }
                              onClick={() => void remint(invitation, 'link')}
                            >
                              {t('extend')}
                            </Button>
                            <Button
                              variant="secondary"
                              disabled={busyId !== null || holdingAnother(invitation)}
                              aria-describedby={
                                holdingAnother(invitation) ? 'team-link-in-hand' : undefined
                              }
                              onClick={() => void remint(invitation, 'qr')}
                            >
                              {t('qr')}
                            </Button>
                          </>
                        ) : null}

                        {mayWithdraw(invitation) ? (
                          confirmingWithdrawal === invitation.id ? (
                            <div className="flex items-center gap-2">
                              <Button variant="ghost" onClick={() => setConfirmingWithdrawal(null)}>
                                {t('keepIt')}
                              </Button>
                              <Button
                                variant="danger"
                                loading={busyId === invitation.id}
                                onClick={() => {
                                  setConfirmingWithdrawal(null);
                                  void dropInvitation(invitation);
                                }}
                              >
                                {t('yesWithdraw')}
                              </Button>
                            </div>
                          ) : (
                            <Button
                              variant="secondary"
                              disabled={busyId === invitation.id}
                              onClick={() => setConfirmingWithdrawal(invitation.id)}
                            >
                              {t('withdraw')}
                            </Button>
                          )
                        ) : null}

                        {/* `basis-full` drops the consequence onto its own line
                            inside the same row rather than adding a wrapper the
                            three layouts would each have to be re-checked
                            against. Short, because in the tablet band the row is
                            shrink-to-fit and a long sentence sets its width. */}
                        {confirmingWithdrawal === invitation.id ? (
                          <p role="alert" className="basis-full text-xs text-ink-400">
                            {link
                              ? t('withdrawLinkWarning', { label: invitation.label ?? '' })
                              : t('withdrawWarning')}
                          </p>
                        ) : null}
                      </div>
                    </li>
                  );
                })}
                </ul>
              </section>
            )}

            {/* Nothing at all when nobody has arrived this week: a heading over
                an empty list is a week that went wrong, said in chrome. */}
            {lists.arrived.length > 0 ? (
              <section aria-labelledby="team-arrived" className="first:[&>h3]:border-t-0">
                <h3
                  id="team-arrived"
                  className="border-y border-ink-800 px-4 py-1.5 text-xs font-semibold text-ink-400"
                >
                  {t('arrivedHeading')}
                </h3>
                <ul className="divide-y divide-ink-800">
                  {lists.arrived.map((invitation) => (
                    <li key={invitation.id} className="px-4 py-3">
                      <Identity
                        title={
                          invitation.label ?? invitation.email ?? invitation.redeemedEmail ?? ''
                        }
                        meta={
                          <p className="text-xs leading-snug text-ink-400">
                            {invitation.redeemedName && invitation.redeemedEmail
                              ? t('usedByNamed', {
                                  name: invitation.redeemedName,
                                  email: invitation.redeemedEmail,
                                  when: invitation.resolvedAt
                                    ? time.weekdayDate(invitation.resolvedAt)
                                    : '',
                                })
                              : t('usedBy', {
                                  who: invitation.redeemedEmail ?? t('somebody'),
                                  when: invitation.resolvedAt
                                    ? time.weekdayDate(invitation.resolvedAt)
                                    : '',
                                })}
                          </p>
                        }
                      />
                    </li>
                  ))}
                </ul>
              </section>
            ) : null}
          </>
        )}
      </Card>
      ) : null}
    </>
  );
}
