/**
 * One person, gathered — the facts a director is actually looking for when
 * they tap a name on Team.
 *
 * A card rather than a route, and that is the whole design. The journey this
 * exists for is 9:22 on a Sunday: Sam is standing at the nursery door, somebody
 * with a phone opens Team, finds him, and puts him on Nursery. A page would cost
 * a navigation, a back button and a lost scroll position on the one screen where
 * the reader is holding a list they still want. So it opens over the list, and
 * closing it leaves the list exactly as it was. See `BesideCard`.
 *
 * What somebody opens it to change is first. The record of how their access
 * came about, their kiosks and making them an admin are one press further in,
 * because each is wanted about once a year.
 *
 * ## What it gathers, and why each thing is here
 *
 * - **How access began and ended.** Four stamps —
 *   `createdAt`, `invitedBy`, `accessEndedAt`/`accessEndedBy`,
 *   `accessRestoredAt` — are the narrow safeguarding fact a children's
 *   director asked to be able to answer: when access was granted, by whom, and
 *   when it ended. Where a stamp is missing the panel says so rather than
 *   guessing; see `invitedByLine`.
 * - **Every place they hold a role**: Church-wide, their groups, and the events
 *   they were added to by name, with the controls drawn *per place* — whoever
 *   leads there may change it. That mirrors the server; it enforces nothing.
 * - **The kiosks this person paired**, because a device row records who
 *   approved it and their name at the time, and "whose tablet is that" has no
 *   other answer. Retire arms for any kiosk that may be holding records — one
 *   recording now, or one last heard from while set to a gathering, which is
 *   almost always a lobby whose internet went rather than a tablet that
 *   stopped: retiring either takes something away, and an installed tablet
 *   that has been re-paired leaves duplicate rows, which is exactly the shape
 *   of list a mis-tap happens in.
 * - **What they have asked to be added to this week** and nobody has answered.
 *   Stated, not actioned: adding them below is what answers it.
 * - **The shared-mailbox note**, where the address looks like one. One
 *   account is one person in Tally, and the cost of getting that wrong is
 *   every register filed under a name that is not the person who took it.
 *
 * ## The sentence at the foot is not a disclaimer
 *
 * Tally keeps no per-gathering membership history, and this panel is the one
 * place somebody would reasonably assume otherwise: it draws access dates and
 * a list of gatherings side by side, which reads as a history unless it says
 * it is not. A safeguarding record that looks more complete than it is, is
 * worse than one with visible holes.
 */
import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { Button, SelectField } from '@/components/ui';
import { useAuth, useChurchLeader } from '@/context/authContext';
import { useData } from '@/context/dataContext';
import { roleOnChain, roleWhenAdded } from '@/features/events/whoIsOn';
import {
  heldPlaces,
  useChainTitles,
  useMyRoleOver,
  usePlaceName,
  usePlacesToGive,
  type Place,
} from '@/features/team/gatherings';
import { ROLE_LABEL } from '@/features/team/Identity';
import { RoleSelect } from '@/features/team/RoleSelect';
import { useSetRole } from '@/features/team/useSetRole';
import { useTimeFormats } from '@/hooks/useTimeFormats';
import { isOutstanding, markAskAdded, subscribeChainRequests } from '@/services/accessRequests';
import { subscribeKioskDevices } from '@/services/kioskDevices';
import { KioskDeviceRow } from '@/features/kiosk/KioskDeviceRow';
import { CHURCH_WIDE, chainOfPlace, meets, roleIn } from '@/lib/eventAccess';
import type { AccessRequest, UserProfile, KioskDevice } from '@/types';
import { useLocale, useTranslations } from 'use-intl';

/**
 * The uid `provisionAccess` stamps for an address the deployment pins.
 *
 * Nobody invited them, because nobody could have: the address is in a
 * variable, and the grant is re-asserted at every sign-in. The panel says "the
 * deployment" rather than rendering a uid nothing can resolve.
 */
const DEPLOYMENT = 'deployment';

/**
 * When Tally started recording who let somebody in.
 *
 * Every profile older than this has no `invitedBy` and never will — the
 * backfill copies one from a surviving invitation, and most invitations from
 * before the change are long gone. The panel prints the boundary rather than
 * leaving a bare "Not recorded", because a reader who can see *why* the field
 * is empty stops looking for a system that lost it. Move this if the release
 * that carries the stamp does.
 */
const INVITED_BY_RECORDED_FROM = new Date('2026-09-11T00:00:00Z');

/**
 * Local parts that are nearly always a shared mailbox rather than a person.
 *
 * From the proposal's own list. It is a hint on a screen, never a rule: a
 * ministry whose director genuinely reads `kids@` is not wrong, they just need
 * to know that every register taken from that account is filed under it.
 */
const ROLE_MAILBOXES: readonly string[] = [
  'nursery',
  'kids',
  'youth',
  'office',
  'info',
  'admin',
  'hello',
];

function isRoleMailbox(email: string): boolean {
  const local = email.split('@')[0]?.toLowerCase() ?? '';
  return ROLE_MAILBOXES.includes(local);
}

export interface PersonPanelProps {
  member: UserProfile;
  /** The whole team, for naming an inviter by their profile rather than a uid. */
  byUid: ReadonlyMap<string, UserProfile>;
  /** An admin by the installation's settings, which nothing here can change. */
  pinned?: boolean;
  /** Whether they can sign in, and the switch for it where the reader has one. */
  access?: ReactNode;
  /** The clock the week's asks and a kiosk's liveness are measured against. */
  now?: Date;
}

/**
 * A labelled fact, as two cells of the panel's own grid rather than as a row
 * of its own.
 *
 * Set inline, each value started wherever its label happened to end — four
 * facts at four left edges, in a panel captioned "a person, gathered in one
 * place". The `<dl>` above carries `grid-cols-[auto_minmax(0,1fr)]`, so the
 * label column is as wide as the longest label and no wider, and every value
 * shares one edge at every width without a hard-coded measure.
 *
 * Sentence case, not uppercase: the section headings below are uppercase, and
 * when both wore it the panel read as six peer tags rather than as four facts
 * followed by two sections.
 */
function Fact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <>
      <dt className="text-xs text-ink-500">{label}</dt>
      <dd className="min-w-0 text-sm text-ink-200">{children}</dd>
    </>
  );
}

/** A heading inside the panel: quieter than the card's, louder than a fact's label. */
function PanelHeading({ children }: { children: ReactNode }) {
  return (
    <h3 className="text-xs font-semibold text-ink-300">{children}</h3>
  );
}

/**
 * What one person has asked to be added to this week, and is not on yet.
 *
 * One listener per event, opened only while the panel is open. One that refuses
 * the read is silence rather than a failure banner: the asks are the least
 * load-bearing thing on this panel, and a red line about them beside somebody's
 * access dates reads as a problem with the person.
 */
function useAsksOnChains(chains: readonly string[], nowMs: number): AccessRequest[] {
  /*
   * The chain list as a value rather than an array, so the effect below can
   * depend on *what* the chains are instead of on the identity of the array
   * that held them — which is new on every render of the panel above.
   */
  const key = JSON.stringify(chains);
  const [byChain, setByChain] = useState<ReadonlyMap<string, AccessRequest[]>>(new Map());

  useEffect(() => {
    const wanted = JSON.parse(key) as string[];
    if (wanted.length === 0) {
      setByChain(new Map());
      return;
    }
    const stops = wanted.map((chain) =>
      subscribeChainRequests(chain, (requests) =>
        setByChain((current) => new Map(current).set(chain, requests)),
      ),
    );
    return () => {
      for (const stop of stops) stop();
    };
  }, [key]);

  return useMemo(() => {
    const wanted = new Set(JSON.parse(key) as string[]);
    const open: AccessRequest[] = [];
    for (const [chain, requests] of byChain) {
      // A listener's last answer outlives the chain it was about until the
      // effect re-runs, so the set is what decides rather than the map.
      if (!wanted.has(chain)) continue;
      for (const request of requests) if (isOutstanding(request, nowMs)) open.push(request);
    }
    return open.sort((a, b) => (b.askedAt?.getTime() ?? 0) - (a.askedAt?.getTime() ?? 0));
  }, [byChain, key, nowMs]);
}

export function PersonPanel({
  member,
  byUid,
  pinned = false,
  access: accessSwitch,
  now = new Date(),
}: PersonPanelProps) {
  const t = useTranslations('Team');
  const tCommon = useTranslations('Common');
  const time = useTimeFormats();
  const locale = useLocale();
  const { profile, can } = useAuth();
  const { access } = useData();
  const chainTitles = useChainTitles();

  const uid = profile?.id ?? '';
  // Church-wide leaders look after the kiosks, and nobody else may read them.
  const seesKiosks = useChurchLeader();
  const name = member.displayName || member.email;
  const isAdminHere = member.role === 'admin';
  // Nobody ends their own, and one the deployment pins would come back.
  const mayChangeAdmin = can('admin') && member.id !== uid && !pinned;
  const mayMakeAdmin = mayChangeAdmin && !isAdminHere && member.active;
  const nowMs = now.getTime();

  const placeName = usePlaceName();
  const myRole = useMyRoleOver();
  const { busy, setRole, changeAdmin } = useSetRole();
  const [devices, setDevices] = useState<KioskDevice[] | null>(null);
  const [devicesFailed, setDevicesFailed] = useState(false);

  /*
   * The device rows, read while this panel is open and not before, and only by
   * the people the rules let read them.
   */
  useEffect(
    () =>
      seesKiosks
        ? subscribeKioskDevices(
            (rows) => {
              setDevicesFailed(false);
              setDevices(rows);
            },
            () => setDevicesFailed(true),
          )
        : undefined,
    [seesKiosks],
  );

  const held = heldPlaces(member.memberOf, placeName);

  /*
   * Their own asks. The journey here is "Sam says he can't see Nursery", and
   * Sam has usually pressed Ask: the row says which one Sam wants, and adding
   * them to it below is what answers it.
   */
  const notOn = useMemo(
    () =>
      [...chainTitles.keys()].filter(
        (chain) => roleOnChain(member, chain, access.get(chain)) === null,
      ),
    [chainTitles, access, member],
  );
  const everyAsk = useAsksOnChains(notOn, nowMs);
  const asks = useMemo(
    () => everyAsk.filter((ask) => ask.uid === member.id),
    [everyAsk, member.id],
  );

  /** Where this person could be put: wherever the reader has a say and they are not. */
  const giving = roleWhenAdded(member);
  const offered = usePlacesToGive(giving);
  const free = ({ key }: Place) => roleIn(member.memberOf, key) === null;
  const groupsToGive = offered.groups.filter(free);
  const eventsToGive = offered.events.filter(free);
  const [adding, setAdding] = useState('');

  const theirKiosks = useMemo(
    () => (devices ?? []).filter((device) => device.approvedBy === member.id),
    [devices, member.id],
  );

  const add = async () => {
    const chain = chainOfPlace(adding);
    if (!(await setRole(member, adding, giving))) return;
    setAdding('');
    /*
     * The add is the answer to their ask, as it is in "Who has access". Its own
     * failure is swallowed: they are on the event, and a red line about a mark
     * would say otherwise.
     */
    if (chain !== null && asks.some((ask) => ask.chainKey === chain)) {
      void markAskAdded(chain, member.id, uid).catch(() => {});
    }
  };

  /**
   * A day with its year, unlike every other date in the app.
   *
   * The rest of Tally writes about this month and leaves the year off. These
   * dates answer "who could see the children, and when", years afterwards, and
   * "Sun, Jun 14" for somebody who left in 2024 is the wrong answer.
   */
  const datedDay = (date: Date): string =>
    new Intl.DateTimeFormat(locale, { year: 'numeric', month: 'short', day: 'numeric' }).format(
      date,
    );
  const notRecorded = t('invitedByNotRecorded', { when: datedDay(INVITED_BY_RECORDED_FROM) });

  /**
   * Who let this person in, said honestly.
   *
   * Three answers, and the third is the one that matters: a profile written
   * before the stamp existed has no inviter and never will, so the panel names
   * the boundary rather than printing a blank beside a safeguarding question.
   */
  const invitedByLine = (): string => {
    if (member.invitedBy === DEPLOYMENT) return t('invitedByDeployment');
    if (!member.invitedBy) return notRecorded;
    const nameOf = (uid: string) => {
      const one = byUid.get(uid);
      return one ? one.displayName || one.email : t('someoneNoLongerHere');
    };
    const inviter = nameOf(member.invitedBy);
    // Both, because the inviter's own access may have ended before this began.
    return member.extendedBy
      ? `${inviter} · ${t('reinvitedBy', { name: nameOf(member.extendedBy) })}`
      : inviter;
  };

  /**
   * When access ended, and — where the profile is still on the team — by whom.
   *
   * The name is looked up rather than stored, so somebody who has themselves
   * left since is a date without an attribution rather than a raw uid. That is
   * the honest reading: the stamp says which account ended it, and this screen
   * can only turn that back into a name while the account is still here.
   */
  const endedLine = (endedAt: Date): string => {
    const by = member.accessEndedBy ? byUid.get(member.accessEndedBy) : undefined;
    const when = datedDay(endedAt);
    return by ? t('endedByWhen', { when, name: by.displayName || by.email }) : when;
  };

  return (
    <div className="flex flex-col gap-3">
      <section className="flex flex-col gap-1.5">
        <h3 className="sr-only">{t('rolesHeading')}</h3>
        {!member.active ? (
          <p className="text-xs leading-snug text-ink-500">{t('rolesSuspended', { name })}</p>
        ) : null}
        {isAdminHere || held.length > 0 ? (
          <ul className="flex flex-col">
            {isAdminHere ? (
              <li className="flex min-h-11 flex-wrap items-center justify-between gap-x-3 gap-y-1 py-0.5">
                <span className="min-w-0">
                  <span className="block text-sm text-ink-100">{t('roleAdmin')}</span>
                  <span className="block text-xs text-ink-500">{t('adminEverywhere')}</span>
                </span>
                {mayChangeAdmin ? (
                  <Button
                    variant="ghost"
                    disabled={busy !== null}
                    onClick={() => void changeAdmin(member, false)}
                  >
                    {t('stopAdmin')}
                  </Button>
                ) : null}
              </li>
            ) : null}
            {held.map(({ place, role }) => {
              const title = placeName(place) ?? t('unknownGathering');
              return (
                <li
                  key={place}
                  className="flex min-h-11 flex-wrap items-center justify-between gap-x-3 gap-y-1 py-0.5"
                >
                  <span className="min-w-0">
                    <span className="block truncate text-sm text-ink-100">{title}</span>
                    <span className="block text-xs text-ink-500">
                      {place === CHURCH_WIDE
                        ? t('placeEveryEvent')
                        : chainOfPlace(place) === null
                          ? t('placeGroup')
                          : t('placeEvent')}
                    </span>
                  </span>
                  {meets(myRole(place), 'core') && member.id !== uid ? (
                    <span className="flex shrink-0 items-center gap-1">
                      <RoleSelect
                        label={t('roleIn', { name, place: title })}
                        value={role}
                        disabled={busy !== null}
                        onChange={(next) => void setRole(member, place, next)}
                      />
                      <Button
                        variant="ghost"
                        disabled={busy !== null}
                        aria-label={t('removeNamed', { name, gathering: title })}
                        onClick={() => void setRole(member, place, null)}
                      >
                        {tCommon('remove')}
                      </Button>
                    </span>
                  ) : (
                    <span className="text-xs text-ink-400">{t(ROLE_LABEL[role])}</span>
                  )}
                </li>
              );
            })}
          </ul>
        ) : (
          <p className="text-sm text-ink-400">{t('noRolesYet', { name })}</p>
        )}

        {/* Not for somebody suspended: it would report success and open nothing
            until they are restored, when it would open more than anybody
            remembers granting. */}
        {member.active && groupsToGive.length + eventsToGive.length > 0 ? (
          <div className="flex items-end gap-2">
            <div className="min-w-0 flex-1">
              <SelectField
                label={t('addTo', { name })}
                value={adding}
                onChange={(changed) => setAdding(changed.target.value)}
              >
                <option value="">{t('addToChoose')}</option>
                {groupsToGive.length > 0 ? (
                  <optgroup label={t('groupsLabel')}>
                    {groupsToGive.map((place) => (
                      <option key={place.key} value={place.key}>
                        {place.title}
                      </option>
                    ))}
                  </optgroup>
                ) : null}
                {eventsToGive.length > 0 ? (
                  <optgroup label={t('eventsLabel')}>
                    {eventsToGive.map((place) => (
                      <option key={place.key} value={place.key}>
                        {place.title}
                      </option>
                    ))}
                  </optgroup>
                ) : null}
              </SelectField>
            </div>
            <Button
              variant="secondary"
              disabled={!adding || busy !== null}
              onClick={() => void add()}
            >
              {t('addToGathering')}
            </Button>
          </div>
        ) : null}
      </section>

      {/* Nothing at all in a week nobody asked: a heading over an empty list is
          chrome saying something happened when it did not. */}
      {asks.length > 0 ? (
        <section className="flex flex-col gap-1.5">
          <PanelHeading>{t('asksHeading')}</PanelHeading>
          <ul className="flex flex-col gap-1">
            {asks.map((ask) => (
              <li key={ask.id} className="text-sm text-ink-300">
                {t('askRow', {
                  name,
                  gathering: chainTitles.get(ask.chainKey) ?? t('unknownGathering'),
                  when: ask.askedAt ? time.relative(ask.askedAt, now) : '',
                })}
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      {isRoleMailbox(member.email) ? (
        <p className="text-xs leading-snug text-warn-300">
          {t('mailboxNote', { address: member.email })}
        </p>
      ) : null}

      {accessSwitch ? <div className="border-t border-ink-800 pt-3">{accessSwitch}</div> : null}

      <details className="group border-t border-ink-800 pt-1">
        <summary className="flex min-h-11 cursor-pointer list-none items-center gap-1.5 text-sm font-medium text-brand-300 pointer-fine:min-h-9">
          <span
            aria-hidden="true"
            className="inline-block text-xs transition-transform group-open:rotate-90"
          >
            ▸
          </span>
          {t(mayMakeAdmin ? 'moreAdmin' : seesKiosks ? 'moreHistoryKiosks' : 'moreHistory')}
        </summary>
        <div className="flex flex-col gap-4 pt-1">
          <dl className="grid grid-cols-[auto_minmax(0,1fr)] items-baseline gap-x-3 gap-y-1.5">
            <Fact label={t('factInvitedBy')}>{invitedByLine()}</Fact>
            <Fact label={t('factAccessBegan')}>{datedDay(member.createdAt)}</Fact>
            {member.accessEndedAt ? (
              <Fact label={t('factAccessEnded')}>{endedLine(member.accessEndedAt)}</Fact>
            ) : !member.active ? (
              // Ended before the stamp existed. Leaving the line out would draw the
              // dates of somebody whose access never ended.
              <Fact label={t('factAccessEnded')}>{notRecorded}</Fact>
            ) : null}
            {member.accessRestoredAt ? (
              <Fact label={t('factAccessRestored')}>
                {datedDay(member.accessRestoredAt)}
              </Fact>
            ) : null}
          </dl>

          {seesKiosks ? (
            <section className="flex flex-col gap-1.5">
              <PanelHeading>{t('kiosksHeading')}</PanelHeading>
              {devicesFailed ? (
                <p className="text-sm text-warn-400">{t('kiosksNotLoaded')}</p>
              ) : devices === null ? (
                // Not "None." yet: on a slow phone that is read, and believed,
                // before the row for the tablet in the lobby has arrived.
                <p className="text-sm text-ink-400">{tCommon('loading')}</p>
              ) : theirKiosks.length === 0 ? (
                <p className="text-sm text-ink-400">{t('kiosksNone')}</p>
              ) : (
                <ul className="flex flex-col gap-2">
                  {theirKiosks.map((device) => (
                    <KioskDeviceRow key={device.id} device={device} now={now} />
                  ))}
                </ul>
              )}
            </section>
          ) : null}

          {mayMakeAdmin ? (
            <Button
              variant="secondary"
              className="self-start"
              disabled={busy !== null}
              onClick={() => void changeAdmin(member, true)}
            >
              {t('makeAdmin')}
            </Button>
          ) : null}
          <p className="text-xs leading-snug text-ink-500">{t('noHistoryNote')}</p>
        </div>
      </details>
    </div>
  );
}
