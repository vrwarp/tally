/**
 * The places somebody can hold a role in, as the Team screen names them.
 *
 * A place is Church-wide, a group, or one event — see `@/lib/eventAccess`. What
 * is offered to give somebody is only what the reader could give by hand today:
 * the server checks the same thing when an invitation is used, so a box that is
 * already doomed would only move the disappointment forward.
 */
import { useCallback, useMemo } from 'react';
import { useAuth } from '@/context/authContext';
import { useData } from '@/context/dataContext';
import { useGroupName } from '@/hooks/useGroupName';
import {
  CHURCH_WIDE,
  chainOfPlace,
  eventPlace,
  highestRoleIn,
  maySetRole,
  NOWHERE,
  PLACE_ROLES,
  placesOn,
  roleIn,
  type MemberOf,
  type PlaceRole,
} from '@/lib/eventAccess';
import { chainKey } from '@/lib/materialize';
import type { Invitation, Role, UserProfile } from '@/types';

export interface Place {
  /** As it is stored on a person: `church-wide`, a group's id, or `event:<chain>`. */
  key: string;
  title: string;
}

/**
 * The most groups one invitation may carry, and the most events.
 *
 * The server refuses a twenty-first of either, so the form stops at twenty rather than
 * letting somebody tick a box and meet a refusal on the button.
 */
export const MAX_PLACES = 20;

/**
 * What each chain is called, for every chain the calendar knows a name for.
 *
 * Two readers: the tick-boxes below, and the outstanding-placement rows, which
 * have to name a gathering the reader may not be on themselves — so this is
 * deliberately not filtered by who is asking.
 */
export function useChainTitles(): ReadonlyMap<string, string> {
  const { events, series } = useData();
  return useMemo(() => {
    const titles = new Map<string, string>();
    /*
     * An extra date keeps its chain's key and wears its own name. Named after
     * one, Friday Fellowship's list reads "Christmas Party" for as long as the
     * party is the last night on the calendar, and the tick somebody makes for
     * one evening opens every Friday.
     */
    for (const event of events) if (!event.extra) titles.set(chainKey(event), event.title);
    // A series document outlives the window the calendar holds open, so it is
    // the better answer for a chain whose gatherings have all scrolled past.
    for (const entry of series) if (!titles.has(entry.id)) titles.set(entry.id, entry.title);
    // The party's name only when it is all the calendar has left of the chain.
    for (const event of events) {
      if (event.extra && !titles.has(chainKey(event))) titles.set(chainKey(event), event.title);
    }
    return titles;
  }, [events, series]);
}

/** What any place is called: a group, Church-wide, or one event. Null when nothing knows. */
export function usePlaceName(): (place: string) => string | null {
  const groupName = useGroupName();
  const titles = useChainTitles();
  return useCallback(
    (place) => {
      const chain = chainOfPlace(place);
      return chain === null ? groupName(place) : (titles.get(chain) ?? null);
    },
    [groupName, titles],
  );
}

/** Every group, Church-wide first and then by name. */
export function useGroupIds(): string[] {
  const { groups } = useData();
  return useMemo(
    () => [
      CHURCH_WIDE,
      ...[...groups.values()].sort((a, b) => a.name.localeCompare(b.name)).map(({ id }) => id),
    ],
    [groups],
  );
}

/** What somebody is drawn as in a group, or null for not in it. */
export function shownAs(member: UserProfile, group: string): Role | null {
  if (group === CHURCH_WIDE && member.role === 'admin') return 'admin';
  return roleIn(member.memberOf, group);
}

/** What the reader holds over a place, which is what they may give out in it. */
export function useMyRoleOver(): (place: string) => PlaceRole | 'admin' | null {
  const { access } = useData();
  const { profile, can } = useAuth();
  const memberOf = profile?.memberOf ?? NOWHERE;
  return useCallback(
    (place) => {
      if (can('admin')) return 'admin';
      const chain = chainOfPlace(place);
      return highestRoleIn(
        memberOf,
        chain === null ? [place, CHURCH_WIDE] : placesOn(chain, access.get(chain)?.groups),
      );
    },
    [access, can, memberOf],
  );
}

/**
 * Everywhere the reader may put somebody as `role`: groups, Church-wide first,
 * and then events by their names.
 *
 * An event nothing on the calendar names is left off rather than labelled with
 * its key. It can only be one whose every night has fallen out of the loaded
 * window, which nobody is recruiting for this week.
 */
export function usePlacesToGive(role: PlaceRole): { groups: Place[]; events: Place[] } {
  const { groups } = useData();
  const titles = useChainTitles();
  const name = usePlaceName();
  const mine = useMyRoleOver();

  return useMemo(() => {
    const may = ({ key }: Place) => maySetRole(mine(key), null, role);
    return {
      groups: [CHURCH_WIDE, ...groups.keys()]
        .map((key) => ({ key, title: name(key) ?? '' }))
        .filter(may),
      events: [...titles]
        .map(([chain, title]) => ({ key: eventPlace(chain), title }))
        .filter(may)
        .sort((a, b) => a.title.localeCompare(b.title)),
    };
  }, [groups, titles, name, mine, role]);
}

/** Every place somebody holds a role in: Church-wide, groups by name, then events. */
export function heldPlaces(
  memberOf: MemberOf,
  name: (place: string) => string | null,
): { place: string; role: PlaceRole }[] {
  const rank = (place: string) =>
    place === CHURCH_WIDE ? 0 : chainOfPlace(place) === null ? 1 : 2;
  return PLACE_ROLES.flatMap((role) => memberOf[role].map((place) => ({ place, role }))).sort(
    (a, b) =>
      rank(a.place) - rank(b.place) || (name(a.place) ?? '').localeCompare(name(b.place) ?? ''),
  );
}

/**
 * What an invitation is for, by name, leaving out what nothing knows a name for.
 *
 * Unless `unnamed` says what to call that: said once, however many there are,
 * where leaving it out would read as the invitation being for nothing.
 */
export function invitedPlaces(
  invitation: Pick<Invitation, 'gatherings' | 'groups'>,
  name: (place: string) => string | null,
  unnamed: string | null = null,
): string[] {
  const titles = [...(invitation.groups ?? []), ...(invitation.gatherings ?? []).map(eventPlace)]
    .map((place) => name(place) ?? unnamed)
    .filter((title): title is string => title !== null);
  return [...new Set(titles)];
}
