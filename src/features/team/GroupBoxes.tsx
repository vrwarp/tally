/**
 * Every group, open, with everybody who is in it.
 *
 * The question this screen is opened with is who is where, so the answer is
 * drawn rather than counted: a box for each group, the roles down its left and
 * the names beside them. Leaders are first, because the next question is
 * usually who to ask.
 *
 * Church-wide is first and is not like the others: it is on every event and
 * nobody can delete it. Admins are drawn in it, because what they may do covers
 * everything it does and there is nowhere else on this tab they would be.
 *
 * Whoever has a say in a group gets a + on it. Renaming and deleting are for
 * Church-wide leaders and admins, because a group is shared by every event it
 * is on, and those are behind the ⋯.
 */
import { useState, type ReactNode } from 'react';
import { useLocale, useTranslations } from 'use-intl';
import { Card } from '@/components/ui';
import { useAuth, useChurchLeader } from '@/context/authContext';
import { useData } from '@/context/dataContext';
import { byName } from '@/features/events/findPerson';
import { fullName } from '@/features/events/useTeam';
import { shownAs, useChainTitles, useGroupIds, useMyRoleOver } from '@/features/team/gatherings';
import { addAnchor, type OpenCard } from '@/features/team/openCard';
import { useGroupName } from '@/hooks/useGroupName';
import { cn } from '@/lib/cn';
import { CHURCH_WIDE, meets, PLACE_ROLES } from '@/lib/eventAccess';
import type { Role, UserProfile } from '@/types';

/**
 * More people than this and a group takes the whole width, with its names in
 * columns. In half of it, twenty names are a box taller than the window.
 */
const MANY = 10;

/** What each role's heading says, for one person and for several. */
const HEADING = {
  admin: 'admins',
  core: 'leaders',
  counselor: 'counselors',
  viewer: 'viewers',
} as const satisfies Record<Role, string>;

/** What a box takes up besides its people, counted in people. */
const FRAME = 3;

/**
 * Deals the boxes out to the columns in turn, which keeps them in order across
 * the page, except past a column that is well longer than another: that one
 * would leave a hole beside it.
 */
function deal(ids: readonly string[], columns: number, sizeOf: (id: string) => number): string[][] {
  const dealt = Array.from({ length: columns }, () => ({ ids: [] as string[], height: 0 }));
  ids.forEach((id, at) => {
    const turn = dealt[at % columns]!;
    const shortest = dealt.reduce((a, b) => (b.height < a.height ? b : a));
    const to = turn.height - shortest.height >= FRAME ? shortest : turn;
    to.ids.push(id);
    to.height += sizeOf(id) + FRAME;
  });
  return dealt.map((column) => column.ids);
}

export function GroupBoxes({
  members,
  columns,
  open,
  onOpen,
}: {
  members: readonly UserProfile[];
  /** How many boxes fit side by side. */
  columns: number;
  open: OpenCard | null;
  onOpen: (card: OpenCard) => void;
}) {
  const ids = useGroupIds();
  // Ended access is not somebody who is in the group today. They keep the role,
  // and Everyone lists them under the people who have left.
  const team = members.filter((member) => member.active);
  const inGroup = (group: string) => team.filter((member) => shownAs(member, group) !== null);
  /*
   * Counted when the screen opens, for where each box goes and not for what it
   * says. A box that went full width as its eleventh person was added would send
   * every other box somewhere else, under the hand that was adding them.
   */
  const [sizes] = useState(() => new Map(ids.map((id) => [id, inGroup(id).length])));
  const sizeOf = (id: string) => sizes.get(id) ?? 0;
  const big = new Set(ids.filter((id) => sizeOf(id) > MANY));

  const box = (id: string): ReactNode => (
    <GroupBox key={id} id={id} ids={ids} people={inGroup(id)} open={open} onOpen={onOpen} />
  );

  const small = ids.filter((id) => !big.has(id));
  const abreast = Math.min(columns, small.length);
  if (abreast < 2) return <div className="flex flex-col gap-4">{ids.map(box)}</div>;

  return (
    <div className="flex flex-col gap-4">
      {big.has(CHURCH_WIDE) ? box(CHURCH_WIDE) : null}
      <div className="flex items-start gap-4">
        {deal(small, abreast, sizeOf).map((column, at) => (
          <div key={at} className="flex min-w-0 flex-1 flex-col gap-4">
            {column.map(box)}
          </div>
        ))}
      </div>
      {ids.filter((id) => big.has(id) && id !== CHURCH_WIDE).map(box)}
    </div>
  );
}

const ICON_BUTTON =
  'flex size-11 items-center justify-center rounded-lg text-xl leading-none hover:bg-ink-800 pointer-fine:size-8 pointer-fine:text-lg';

function GroupBox({
  id,
  ids,
  people,
  open,
  onOpen,
}: {
  id: string;
  /** Every group, for saying which others somebody is in. */
  ids: readonly string[];
  people: readonly UserProfile[];
  open: OpenCard | null;
  onOpen: (card: OpenCard) => void;
}) {
  const t = useTranslations('Groups');
  const tTeam = useTranslations('Team');
  const locale = useLocale();
  const { profile } = useAuth();
  const { access } = useData();
  const titles = useChainTitles();
  const groupName = useGroupName();
  const churchLeader = useChurchLeader();
  const mayAdd = meets(useMyRoleOver()(id), 'counselor');

  const name = groupName(id) ?? '';
  const heading = `group-${id}`;
  const list = (names: readonly string[]) =>
    new Intl.ListFormat(locale, { style: 'narrow', type: 'conjunction' }).format(names);

  const on = [...access].filter(([, held]) => held.groups.includes(id)).map(([chain]) => chain);
  // An event nothing on the calendar names is left off, and is not no event.
  const named = [
    ...new Set(on.flatMap((chain) => titles.get(chain) ?? [])),
  ].sort((a, b) => a.localeCompare(b));
  const events =
    id === CHURCH_WIDE
      ? t('onEveryEvent')
      : named.length > 0
        ? t('onEvents', { events: list(named) })
        : on.length === 0
          ? t('onNoEvent')
          : null;

  const also = (member: UserProfile) => {
    const others = ids.filter((other) => other !== id && shownAs(member, other) !== null);
    return others.length > 0
      ? t('alsoIn', { groups: list(others.map((other) => groupName(other) ?? '')) })
      : null;
  };

  const parts = (['admin', ...PLACE_ROLES] as const)
    .map((role) => ({
      role,
      who: people.filter((member) => shownAs(member, id) === role).sort(byName),
    }))
    .filter(({ who }) => who.length > 0);

  const addTo = addAnchor(id);
  const manage = `manage-${id}`;

  return (
    <Card className="@container px-4 pt-2.5 pb-3 lg:px-5">
      <div className="flex min-h-9 items-center justify-between gap-3">
        <h2 id={heading} className="flex min-w-0 items-baseline gap-2 text-base font-semibold text-ink-50">
          {/* The events give way to it, and it gives way only to its own count. */}
          <span className="max-w-[85%] shrink-0 truncate">{name}</span>
          <span className="shrink-0 text-sm font-normal text-ink-400">
            <span aria-hidden="true">{people.length}</span>
            <span className="sr-only">{t('people', { count: people.length })}</span>
          </span>
          {events ? (
            <span title={events} className="min-w-0 truncate text-xs font-normal text-ink-500">
              {events}
            </span>
          ) : null}
        </h2>
        <span className="-my-1 -mr-2 flex shrink-0 items-center">
          {mayAdd ? (
            <button
              type="button"
              id={addTo}
              aria-label={t('addSomebody', { group: name })}
              aria-haspopup="dialog"
              aria-expanded={open?.anchor === addTo}
              onClick={() => onOpen({ kind: 'add', id, anchor: addTo })}
              className={cn(ICON_BUTTON, 'text-brand-300')}
            >
              <span aria-hidden="true">+</span>
            </button>
          ) : null}
          {churchLeader && id !== CHURCH_WIDE ? (
            <button
              type="button"
              id={manage}
              aria-label={t('manage', { group: name })}
              aria-haspopup="dialog"
              aria-expanded={open?.anchor === manage}
              onClick={() => onOpen({ kind: 'manage', id, anchor: manage })}
              className={cn(ICON_BUTTON, 'text-ink-400')}
            >
              <span aria-hidden="true">⋯</span>
            </button>
          ) : null}
        </span>
      </div>

      {parts.length === 0 ? (
        <p className="py-1.5 text-sm text-ink-400">{t('nobodyYet')}</p>
      ) : (
        <div className="mt-1.5 flex flex-col gap-1.5">
          {parts.map(({ role, who }) => (
            <div key={role} className="flex items-start gap-2">
              <h3
                id={`${heading}-${role}`}
                className={cn(
                  'flex min-h-11 w-22 shrink-0 items-center text-xs pointer-fine:min-h-7',
                  role === 'admin' || role === 'core'
                    ? 'font-semibold text-brand-300'
                    : 'text-ink-400',
                )}
              >
                {t(HEADING[role], { count: who.length })}
              </h3>
              <ul
                aria-labelledby={`${heading} ${heading}-${role}`}
                className="min-w-0 flex-1 gap-x-5 @lg:columns-2 @3xl:columns-3"
              >
                {who.map((member) => {
                  const anchor = `in-${id}-${member.id}`;
                  const others = also(member);
                  return (
                    <li key={member.id} className="break-inside-avoid">
                      <button
                        type="button"
                        id={anchor}
                        aria-haspopup="dialog"
                        aria-expanded={open?.anchor === anchor}
                        onClick={() => onOpen({ kind: 'person', id: member.id, anchor })}
                        className={cn(
                          '-mx-2 flex min-h-11 w-[calc(100%+1rem)] items-center gap-2 rounded-lg px-2 text-left text-sm pointer-fine:min-h-7',
                          // Everywhere they are, so the card can be read against
                          // the page: this is one person, in these two boxes.
                          open?.kind === 'person' && open.id === member.id
                            ? 'bg-brand-500/15'
                            : 'hover:bg-ink-800/60',
                        )}
                      >
                        <span className="max-w-full shrink-0 truncate text-ink-100">
                          {fullName(member)}
                        </span>
                        {member.id === profile?.id ? (
                          <span className="shrink-0 text-xs text-ink-500">{tTeam('you')}</span>
                        ) : null}
                        {!member.lastSeenAt ? (
                          <span className="shrink-0 text-xs text-warn-400">
                            {t('neverSignedIn')}
                          </span>
                        ) : null}
                        {others ? (
                          <span className="min-w-0 truncate text-xs text-ink-500">{others}</span>
                        ) : null}
                      </button>
                    </li>
                  );
                })}
              </ul>
            </div>
          ))}
        </div>
      )}
    </Card>
  );
}
