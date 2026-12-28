/**
 * The people who are waiting on somebody, beside the groups and not among them.
 *
 * Two kinds, drawn as differently from a group as they are from each other. In
 * no group is work: every event is locked for them until somebody places them,
 * so it is yellow, and the way to place them is right there. Invited is only
 * worth knowing, so it is an outline with nothing in it yet.
 */
import { useState } from 'react';
import { useLocale, useTranslations } from 'use-intl';
import { byName } from '@/features/events/findPerson';
import { fullName } from '@/features/events/useTeam';
import { roleWhenAdded } from '@/features/events/whoIsOn';
import {
  heldPlaces,
  invitedPlaces,
  usePlaceName,
  usePlacesToGive,
} from '@/features/team/gatherings';
import type { OpenCard } from '@/features/team/openCard';
import type { InvitationLists } from '@/features/team/invitationLists';
import { useSetRole } from '@/features/team/useSetRole';
import type { PlaceRole } from '@/lib/eventAccess';
import type { UserProfile } from '@/types';

/** As many as fit beside the groups before the column is longer than they are. */
const NEEDING = 4;
const COMING = 5;

const LINK =
  'flex min-h-11 items-center self-start text-sm font-medium text-brand-300 hover:underline pointer-fine:min-h-7';

function GroupPicker({
  member,
  role,
  busy,
  onPick,
}: {
  member: UserProfile;
  role: PlaceRole;
  busy: boolean;
  onPick: (group: string) => void;
}) {
  const t = useTranslations('Groups');
  const { groups } = usePlacesToGive(role);
  if (groups.length === 0) return null;
  return (
    <select
      aria-label={t('chooseFor', { name: fullName(member) })}
      value=""
      disabled={busy}
      onChange={(changed) => onPick(changed.target.value)}
      className="min-h-11 min-w-0 rounded-xl bg-ink-950 px-2 text-sm text-ink-100 ring-1 ring-ink-700 focus:ring-2 focus:ring-brand-400 focus:outline-none disabled:opacity-50 pointer-fine:min-h-9"
    >
      <option value="">{t('choose')}</option>
      {groups.map((place) => (
        <option key={place.key} value={place.key}>
          {place.title}
        </option>
      ))}
    </select>
  );
}

export function InNoGroup({
  people,
  open,
  onOpen,
}: {
  people: readonly UserProfile[];
  open: OpenCard | null;
  onOpen: (card: OpenCard) => void;
}) {
  const t = useTranslations('Groups');
  const tTeam = useTranslations('Team');
  const locale = useLocale();
  const placeName = usePlaceName();
  const { busy, setRole } = useSetRole();
  const [all, setAll] = useState(false);

  // Said rather than taken away: the last of them has just been placed, and a
  // panel that vanished under the press would pull the next one up into it.
  if (people.length === 0) {
    return (
      <p className="rounded-2xl px-4 py-3.5 text-sm text-ink-400 ring-1 ring-ink-800">
        {t('allPlaced')}
      </p>
    );
  }

  const ordered = [...people].sort(byName);
  const shown = all ? ordered : ordered.slice(0, NEEDING);
  const why = (member: UserProfile) => {
    const events = heldPlaces(member.memberOf, placeName).map(
      ({ place }) => placeName(place) ?? tTeam('unknownGathering'),
    );
    return events.length > 0
      ? t('onlyOn', {
          events: new Intl.ListFormat(locale, { style: 'narrow', type: 'conjunction' }).format([
            ...new Set(events),
          ]),
        })
      : tTeam('noRole');
  };

  return (
    /* On a card's own ground, so that the wash is a tint of it on both themes. */
    <div className="rounded-2xl bg-ink-900">
      <section
        aria-labelledby="in-no-group"
        className="flex flex-col gap-2.5 rounded-2xl bg-warn-500/10 px-4 py-3 ring-1 ring-warn-500/40"
      >
        <h2 id="in-no-group" className="flex items-baseline gap-2 text-sm font-semibold text-warn-400">
          {t('inNoGroup')}
          <span className="font-normal">{people.length}</span>
        </h2>
        <ul className="flex flex-col gap-2.5">
          {shown.map((member) => {
            const anchor = `loose-${member.id}`;
            return (
              <li
                key={member.id}
                className="flex items-center justify-between gap-3 lg:flex-col lg:items-stretch lg:gap-1.5"
              >
                <button
                  type="button"
                  id={anchor}
                  aria-haspopup="dialog"
                  aria-expanded={open?.anchor === anchor}
                  onClick={() => onOpen({ kind: 'person', id: member.id, anchor })}
                  className="flex min-h-11 min-w-0 flex-1 flex-col justify-center rounded-lg text-left lg:min-h-6 lg:flex-none lg:flex-row lg:items-baseline lg:justify-start lg:gap-2"
                >
                  <span className="max-w-full truncate text-sm font-medium text-ink-50 lg:shrink-0">
                    {fullName(member)}
                  </span>
                  <span className="max-w-full min-w-0 truncate text-xs text-ink-400">
                    {why(member)}
                  </span>
                </button>
                <GroupPicker
                  member={member}
                  role={roleWhenAdded(member)}
                  busy={busy !== null}
                  onPick={(group) => void setRole(member, group, roleWhenAdded(member))}
                />
              </li>
            );
          })}
        </ul>
        {ordered.length > shown.length ? (
          <button type="button" onClick={() => setAll(true)} className={LINK}>
            {t('showAll', { count: ordered.length })}
          </button>
        ) : null}
      </section>
    </div>
  );
}

/** Who is on their way. Everything there is to do about one is on the Invited tab. */
export function OnTheirWay({
  lists,
  wide,
  onSeeAll,
}: {
  lists: InvitationLists;
  /** Beside the groups. On a phone, above them, it is one line. */
  wide: boolean;
  onSeeAll: () => void;
}) {
  const t = useTranslations('Groups');
  const tTeam = useTranslations('Team');
  const placeName = usePlaceName();
  const { pending, toDo } = lists;
  const toDoBadge =
    toDo > 0 ? (
      <span className="rounded-full bg-warn-500/10 px-2 py-0.5 text-xs font-semibold whitespace-nowrap text-warn-400">
        {tTeam('outstandingBadge', { count: toDo })}
      </span>
    ) : null;

  if (!wide) {
    return (
      <button
        type="button"
        onClick={onSeeAll}
        className="flex min-h-12 items-center justify-between gap-3 rounded-2xl border border-dashed border-ink-600 px-4 text-left text-sm"
      >
        <span className="font-semibold text-ink-300">{t('invitedNotSignedIn')}</span>
        <span className="flex shrink-0 items-center gap-2 text-ink-400">
          {toDoBadge}
          {pending.length}
          <span aria-hidden="true">▸</span>
        </span>
      </button>
    );
  }

  const shown = pending.slice(0, COMING);
  return (
    <section
      aria-labelledby="on-their-way"
      className="flex flex-col rounded-2xl border border-dashed border-ink-600 px-4 py-3"
    >
      <h2 id="on-their-way" className="flex items-baseline gap-2 text-sm font-semibold text-ink-300">
        {tTeam('statusInvited')}
        <span className="font-normal text-ink-500">{pending.length}</span>
        {toDoBadge}
      </h2>
      {pending.length > 0 ? (
        <p className="mt-0.5 text-xs text-ink-500">{t('notSignedInYet')}</p>
      ) : null}
      <ul className="mt-1 flex flex-col">
        {shown.map((invitation) => {
          const to =
            invitation.role === 'admin'
              ? tTeam('roleAdmin')
              : invitedPlaces(invitation, placeName).join(', ');
          return (
            <li
              key={invitation.id}
              className="flex min-h-7 items-center justify-between gap-2 text-sm text-ink-300"
            >
              <span className="min-w-0 truncate">{invitation.label ?? invitation.email}</span>
              <span className="max-w-[55%] shrink-0 truncate text-xs text-ink-500">{to}</span>
            </li>
          );
        })}
      </ul>
      <button type="button" onClick={onSeeAll} className={LINK}>
        {pending.length > shown.length
          ? t('showAll', { count: pending.length })
          : t('extendOrWithdraw')}
      </button>
    </section>
  );
}
