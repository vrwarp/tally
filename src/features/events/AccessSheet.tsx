/**
 * Who has access to this event — one sheet, two audiences.
 *
 * Opened from the check-in header, where a counselor stands at a door with a
 * new volunteer beside them, and from the event page, where a leader is
 * deciding who should see it. Same component: a counselor gets the same screen
 * with fewer verbs, which means nobody has to learn two layouts.
 *
 * ## Two lists, because there are two ways on
 *
 * *Groups* first: Church-wide, which is on every event and has no Remove, then
 * whichever others a leader has put here. Then *People added by name*. Somebody
 * who is here through a group is named under that group and nowhere else, since
 * a Remove beside them would be a control that does nothing: they come off by
 * leaving the group, on the Team screen, or by the group coming off this event.
 *
 * ## The sentence that is not a footnote
 *
 * The person is standing on one night's page and about to change every night of
 * the repeat, past and future. Everything here is reversible in a tap, so a
 * sentence is enough, but the sentence has to be there.
 *
 * ## The reader who is not on it
 *
 * Opened by somebody this event refuses — from the header select's demoted
 * option, or on a night they were just taken off — the sheet has no verbs to
 * offer, so it opens on what the locked page carries: who can add them, by full
 * name, and an admin by name whatever the lists say.
 *
 * ## Suspended people
 *
 * Marked, never hidden. Roles survive suspension by design — restoring somebody
 * puts them back where they were — so a suspended person added by name stays on
 * the list with a badge, is left out of every group's names, and is never named
 * as the way in.
 */
import { memo, useEffect, useMemo, useRef, useState } from 'react';
import { Badge, Button, Modal, TextField } from '@/components/ui';
import { useAuth } from '@/context/authContext';
import { useData } from '@/context/dataContext';
import { useToast } from '@/context/toastContext';
import { approversFallback, rankApprovers } from '@/features/events/approvers';
import { AskToBeAdded } from '@/features/events/AskToBeAdded';
import { useChainRequests } from '@/features/events/useAccessRequests';
import { askerName, fullName, useTeam } from '@/features/events/useTeam';
import { byName, foundBy } from '@/features/events/findPerson';
import { peopleOn, roleWhenAdded } from '@/features/events/whoIsOn';
import { RoleSelect } from '@/features/team/RoleSelect';
import { useGroupName } from '@/hooks/useGroupName';
import { useServerText } from '@/hooks/useServerText';
import { CHURCH_WIDE, eventPlace, roleIn, type PlaceRole } from '@/lib/eventAccess';
import { chainKey } from '@/lib/materialize';
import { isPermissionDenied } from '@/lib/permissionDenied';
import { addChainGroups, removeChainGroup } from '@/services/eventAccess';
import { setRoleIn } from '@/services/groups';
import { clearAccessRequest, markAskAdded } from '@/services/accessRequests';
import { useTimeFormats } from '@/hooks/useTimeFormats';
import type { AccessRequest, Role, TallyEvent, UserProfile } from '@/types';
import { useTranslations } from 'use-intl';

const ROLE_LABEL = {
  viewer: 'roleViewer',
  counselor: 'roleCounselor',
  core: 'roleCore',
  admin: 'roleAdmin',
} as const satisfies Record<Role, string>;

export interface AccessSheetProps {
  open: boolean;
  onClose: () => void;
  event: TallyEvent;
  now: Date;
}

/** "Miriam, Sam and Dana", or "Miriam, Sam, Dana and 6 more". */
function nameList(t: AccessTranslator, names: readonly string[]): string {
  if (names.length === 0) return t('nobody');
  if (names.length === 1) return names[0]!;
  const head = names.slice(0, 3);
  const rest = names.length - head.length;
  if (rest > 0) return t('nameListMore', { names: head.join(', '), count: rest });
  return t('nameListLast', {
    names: head.slice(0, -1).join(', '),
    last: head[head.length - 1]!,
  });
}

/** The sheet's translator, narrowed so `nameList` can take it as data. */
type AccessTranslator = ReturnType<typeof useTranslations<'Access'>>;

/** The badge a suspended member wears wherever the sheet lists them. */
function SuspendedBadge() {
  const t = useTranslations('Access');
  return <Badge tone="danger">{t('suspended')}</Badge>;
}

/**
 * Nothing at all until the first time it is opened.
 *
 * The check-in header carries one of these for the whole night, and `Modal`
 * lays its children out whether or not the dialog is showing — so the sheet was
 * working out its lists, and rendering them into a shut dialog, for every tap
 * at the door. Shut and staying shut there is nothing to render for either:
 * the clock and the closures it is handed are read again when it opens.
 */
export function AccessSheet(props: AccessSheetProps) {
  const [opened, setOpened] = useState(props.open);
  if (props.open && !opened) setOpened(true);
  return opened || props.open ? <AccessSheetDialog {...props} /> : null;
}

const AccessSheetDialog = memo(AccessSheetBody, (was, is) => !was.open && !is.open);

function AccessSheetBody({ open, onClose, event, now }: AccessSheetProps) {
  const t = useTranslations('Access');
  const tCommon = useTranslations('Common');
  const tEvents = useTranslations('Events');
  const tTeam = useTranslations('Team');
  const time = useTimeFormats();
  const serverText = useServerText();
  const groupName = useGroupName();
  const { access, groups, canOn } = useData();
  const { profile } = useAuth();
  const { show } = useToast();
  const { members: team, byUid, loading: teamLoading, failed: teamFailed } = useTeam(open);

  const [query, setQuery] = useState('');
  const [busy, setBusy] = useState(false);
  /* Which ask's Clear has been pressed once. One at a time, like the
     suspension on the Team screen: arming a second disarms the first. */
  const [clearing, setClearing] = useState<string | null>(null);
  /** The search field, so focus can go back to it after an add. */
  const searchField = useRef<HTMLInputElement>(null);

  const chain = chainKey(event);
  const list = access.get(chain);
  const uid = profile?.id ?? '';

  /*
   * Who may change what.
   *
   * Adding a person is a counselor's verb: handing somebody the access you
   * already hold is the whole of the volunteer-at-the-door journey. Changing a
   * role, taking somebody off, and saying which groups are here are a leader's.
   *
   * These mirror the server and `firestore.rules` rather than enforcing
   * anything. A control that is hidden here is still refused there.
   */
  const onIt = canOn(event, 'viewer');
  const mayAdd = canOn(event, 'counselor');
  const leads = canOn(event, 'core');

  const people = useMemo(() => peopleOn(chain, list, team), [chain, list, team]);
  const onIds = useMemo(() => new Set(people.map(({ member }) => member.id)), [people]);
  const byNameHere = useMemo(
    () => people.filter(({ named }) => named !== null).sort((a, b) => byName(a.member, b.member)),
    [people],
  );

  /** Every group here with who that puts on it, Church-wide first. */
  const groupsHere = useMemo(
    () =>
      [CHURCH_WIDE, ...groups.keys()]
        .filter((id) => id === CHURCH_WIDE || list?.groups.includes(id))
        .map((id) => ({
          id,
          name: groupName(id) ?? '',
          members: team
            .filter((member) => member.active && roleIn(member.memberOf, id) !== null)
            .sort(byName),
        })),
    [groups, list, team, groupName],
  );
  const groupsToAdd = [...groups.values()].filter((group) => !list?.groups.includes(group.id));

  /*
   * An armed press belongs to the sheet it was armed on. The sheet stays
   * mounted while it is shut, and the header hands the same one to another
   * event — so an arm left standing would come back as a confirm nobody asked
   * for, under a different title.
   */
  useEffect(() => {
    setClearing(null);
    if (!open) setQuery('');
  }, [open, chain]);

  const whoAsks = (request: AccessRequest) => askerName(request, byUid) ?? tTeam('somebody');

  const searching = query.trim().length > 0;
  const found = useMemo(
    () => (searching ? team.filter((member) => foundBy(member, query)) : []),
    [team, query, searching],
  );
  /*
   * What adding somebody by name would make them, or null when it would change
   * nothing. Somebody a group already put here can still be made more than the
   * group makes them, by a leader: that is what adding by name is for.
   */
  const roleToAdd = (member: UserProfile): PlaceRole | null => {
    const here = people.find((person) => person.member.id === member.id);
    if (!here) return roleWhenAdded(member);
    if (!leads || here.named !== null) return null;
    return here.role === 'viewer' ? 'counselor' : here.role === 'counselor' ? 'core' : null;
  };
  const matches = found
    .flatMap((member) => {
      const role = member.active ? roleToAdd(member) : null;
      return role ? [{ member, role }] : [];
    })
    .slice(0, 6);
  /* Found, and already here: the same silence as a name that does not exist,
     unless it is said. By what, because a group is not on the list below. */
  const alreadyOn = people
    .filter(({ member }) => found.includes(member) && roleToAdd(member) === null)
    .slice(0, 6);
  /** Found, and suspended: adding them would let nobody in. */
  const suspendedMatches = found
    .filter((member) => !member.active && !onIds.has(member.id))
    .slice(0, 6);

  /** One write at a time, and a sentence whichever way it goes. */
  async function run(write: () => Promise<void>, said?: string) {
    setBusy(true);
    try {
      await write();
      if (said) show(said, { tone: 'success' });
    } catch (cause) {
      const otherwise = isPermissionDenied(cause) ? t('notAllowed') : t('saveFailed');
      show(serverText(cause, otherwise), { tone: 'error' });
    } finally {
      setBusy(false);
    }
  }

  /**
   * Somebody on the event answering an ask — by adding them, or by saying they
   * have dealt with it.
   *
   * Both clear the row, and clearing *marks* rather than deletes, which is the
   * whole mechanism: the asker's own screen reads the mark back as "Miriam
   * cleared this at 7:01 — ask her in person", so they can tell being answered
   * from being unread. A delete would leave those two indistinguishable.
   */
  const answerAsk = (request: AccessRequest, alsoAdd: boolean) =>
    run(
      async () => {
        if (!alsoAdd) return clearAccessRequest(chain, request.uid, uid);
        await setRoleIn(request.uid, eventPlace(chain), roleWhenAdded(byUid.get(request.uid)));
        await settleAsk(request.uid);
      },
      t(alsoAdd ? 'memberAdded' : 'cleared', { name: whoAsks(request) }),
    );

  /**
   * Marks an ask answered once its asker is on the event.
   *
   * Its own failure is swallowed: the person *is* on, and "could not save
   * that" would send somebody to do again what has already been done. The row
   * stays, and its Clear still works.
   */
  async function settleAsk(memberUid: string) {
    if (!asks.outstanding.some((request) => request.uid === memberUid)) return;
    await markAskAdded(chain, memberUid, uid).catch(() => {});
  }

  const add = (member: UserProfile, role: PlaceRole) =>
    run(
      async () => {
        await setRoleIn(member.id, eventPlace(chain), role);
        setQuery('');
        /* The row that was pressed has just gone, and focus with it. Back to the
           field, because a team is added one after another. */
        searchField.current?.focus();
        // Found by name rather than from their ask, which is answered all the same.
        await settleAsk(member.id);
      },
      t('memberAdded', { name: fullName(member) }),
    );

  const setRole = (member: UserProfile, role: PlaceRole | null) =>
    run(() => setRoleIn(member.id, eventPlace(chain), role));

  const asks = useChainRequests(mayAdd ? chain : null, open, onIds);
  const earlierAnswer = ({ clearedBy, clearedAt }: NonNullable<AccessRequest['earlier']>) => {
    const who = clearedBy ? byUid.get(clearedBy) : undefined;
    const when = time.relative(clearedAt);
    return who
      ? t('askEarlier', { name: fullName(who), when })
      : t('askEarlierNoName', { when });
  };

  /** Who could add a reader this event refuses, and the admin fallback. */
  const canAdd = !onIt ? rankApprovers(people, now).slice(0, 5) : [];
  const fallback = !onIt ? approversFallback(tEvents, team) : null;

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={event.title}
      /* Not into the directory search while somebody is waiting to be
         answered: the ring is brighter than the primary action beside the
         ask, and it put an empty text box at the top of the reader's eye. */
      autoFocusField={asks.outstanding.length === 0}
      description={
        /* The event, not the night — this is what is about to change. */
        event.mode === 'oneoff' ? t('scopeOneOff') : t('scopeSeries')
      }
    >
      <div className="flex flex-col gap-4">
        {/*
          * The durable home for an ask, and the first thing on the sheet when
          * there is one.
          *
          * First because it is the only item here that is somebody's to do:
          * everything below is a list to read. It is *here*, rather than on the
          * roster, because a strip inserted above the first roster row would
          * push every name down under a thumb already descending — the
          * mechanism Journey 1 was rebuilt to prevent, on the screen
          * `e2e/layout-shift.spec.ts` holds to a landing budget of zero. What
          * the roster carries instead is a dot on the chip that opens this.
          */}
        {/* The asks are somebody waiting on a decision a viewer cannot make,
            so a viewer is not the person shown them — Clear included. */}
        {mayAdd && asks.outstanding.length > 0 ? (
          <section>
            <h3 className="text-xs font-bold uppercase tracking-wider text-ink-400">
              {t('askHeading')}
            </h3>
            {/*
              * One card per asker, not one row.
              *
              * Three things a row could not do. The name gets a line of its
              * own, because it is the decision — it was truncating to "Sam
              * Whi…" so that "asked 21 minutes ago" could be spelled out, and
              * on a lobby phone the identity of the adult is the last thing
              * that should give way. The two answers are a thumb's width
              * apart on separate rows rather than thirteen pixels apart on
              * one, where a low tap on the first card's Add put the *second*
              * asker on a gathering of minors. And Clear is armed: it is a
              * write the asker reads as "somebody looked and said no", which
              * is precisely the wrong thing to say by accident.
              */}
            <ul className="flex flex-col gap-2 pt-1.5">
              {asks.outstanding.map((request) => (
                <li
                  key={request.id}
                  className="rounded-xl px-3 py-2.5 ring-1 ring-ink-800"
                >
                  <p className="text-sm text-ink-100">{whoAsks(request)}</p>
                  {request.askedAt ? (
                    <p className="text-xs text-ink-500">
                      {t('askRowWhen', { when: time.relative(request.askedAt) })}
                    </p>
                  ) : null}
                  {/* A no does not travel with the person asking again: whoever
                      is holding the roster this time may not be who gave it.
                      One they took back themselves is not a no. */}
                  {request.earlier && request.earlier.clearedBy !== request.uid ? (
                    <p className="text-xs text-warn-400">
                      {earlierAnswer(request.earlier)}
                    </p>
                  ) : null}
                  {clearing === request.id ? (
                    <>
                      <p role="alert" className="mt-1.5 text-xs leading-snug text-ink-300">
                        {t('clearAsk', { name: whoAsks(request) })}
                      </p>
                      <div className="mt-1.5 flex flex-wrap items-center gap-2">
                        <Button variant="ghost" onClick={() => setClearing(null)}>
                          {t('leaveIt')}
                        </Button>
                        <Button
                          variant="danger"
                          disabled={busy}
                          onClick={() => {
                            setClearing(null);
                            void answerAsk(request, false);
                          }}
                        >
                          {t('clearAskYes')}
                        </Button>
                      </div>
                    </>
                  ) : (
                    /* Add at one edge, Clear at the other. A `gap-2` put seven
                       pixels between the press that grants an adult access to a
                       roster of minors and the press that tells them somebody
                       said no — both in the middle of thumb territory on an
                       844px screen. */
                    <div className="mt-1.5 flex flex-wrap items-center justify-between gap-2">
                      <Button disabled={busy} onClick={() => void answerAsk(request, true)}>
                        {t('addThem')}
                      </Button>
                      {/* Secondary, not ghost: an unbordered Clear beside a
                          filled Add is a hit box nobody can see the edge of. */}
                      <Button
                        variant="secondary"
                        className="ml-auto"
                        disabled={busy}
                        onClick={() => setClearing(request.id)}
                      >
                        {t('clear')}
                      </Button>
                    </div>
                  )}
                </li>
              ))}
            </ul>
          </section>
        ) : null}

        {!onIt ? (
          <section>
            <h3 className="text-xs font-bold uppercase tracking-wider text-ink-400">
              {tEvents('askOneOfThese')}
            </h3>
            {canAdd.length > 0 ? (
              <ul className="flex flex-col pt-1">
                {canAdd.map(({ member, role }) => (
                  <li key={member.id} className="flex min-h-11 items-center gap-2 text-sm">
                    <span className="text-ink-200">{fullName(member)}</span>
                    <span className="text-xs uppercase tracking-wider text-ink-600">
                      {tTeam(ROLE_LABEL[role])}
                    </span>
                  </li>
                ))}
              </ul>
            ) : (
              /* The directory may not have loaded, or everybody here may be
                 suspended. "Find an admin" is true either way. */
              <p className="pt-2 text-sm text-ink-500">{tEvents('askAnAdmin')}</p>
            )}
            {/* Unconditionally, after the names: an admin is always a way in,
                and the person named may be on leave since June. */}
            {fallback ? <p className="pt-1 text-sm text-ink-400">{fallback}</p> : null}
            {/* Under the names, because the names are the answer and this is
                only the shortcut to them. */}
            <AskToBeAdded
              chain={chain}
              approvers={canAdd.map(({ member }) => member)}
              enabled={open}
            />
          </section>
        ) : (
          <>
            <section>
              <h3 className="text-xs font-bold uppercase tracking-wider text-ink-400">
                {t('groupsHeading')}
              </h3>
              <ul className="flex flex-col divide-y divide-ink-800 pt-1">
                {groupsHere.map((group) => (
                  <li
                    key={group.id}
                    className="flex min-h-11 items-center justify-between gap-3 py-1.5 text-sm"
                  >
                    <span className="min-w-0">
                      <span className="block truncate font-medium text-ink-100">{group.name}</span>
                      <span className="block text-xs leading-snug text-ink-500">
                        {teamLoading && team.length === 0
                          ? t('loadingTeam')
                          : teamFailed && team.length === 0
                            ? t('teamUnread')
                            : nameList(t, group.members.map(fullName))}
                      </span>
                    </span>
                    {group.id === CHURCH_WIDE ? (
                      <span className="shrink-0 text-xs uppercase tracking-wider text-ink-600">
                        {t('always')}
                      </span>
                    ) : leads ? (
                      <Button
                        variant="ghost"
                        disabled={busy}
                        aria-label={t('removeGroup', { group: group.name })}
                        onClick={() => void run(() => removeChainGroup(chain, group.id, uid))}
                      >
                        {tCommon('remove')}
                      </Button>
                    ) : null}
                  </li>
                ))}
              </ul>
              {leads && groupsToAdd.length > 0 ? (
                <ul aria-label={t('addGroup')} className="flex flex-wrap gap-2 pt-2">
                  {groupsToAdd.map((group) => (
                    <li key={group.id} className="min-w-0 max-w-full">
                      <Button
                        variant="secondary"
                        disabled={busy}
                        className="max-w-full"
                        aria-label={t('addNamedGroup', { group: group.name })}
                        onClick={() => void run(() => addChainGroups(chain, [group.id], uid))}
                      >
                        <span aria-hidden="true">＋</span>
                        <span className="truncate">{group.name}</span>
                      </Button>
                    </li>
                  ))}
                </ul>
              ) : null}
            </section>

            <section className="flex flex-col gap-2">
              <h3 className="text-xs font-bold uppercase tracking-wider text-ink-400">
                {t('byNameHeading')}
              </h3>
              {byNameHere.length > 0 ? (
                <ul className="flex flex-col">
                  {byNameHere.map(({ member, named }) => (
                    <li
                      key={member.id}
                      className="flex min-h-11 flex-wrap items-center justify-between gap-x-2 gap-y-1 py-0.5 text-sm"
                    >
                      <span className="flex min-w-0 items-center gap-2 text-ink-200">
                        <span className="truncate">{fullName(member)}</span>
                        {member.id === uid ? (
                          <span className="text-xs text-ink-500">{t('you')}</span>
                        ) : null}
                        {/* Marked, not hidden: the role is real and survives the
                            suspension. */}
                        {!member.active ? <SuspendedBadge /> : null}
                      </span>
                      {leads && member.id !== uid && named ? (
                        <span className="flex shrink-0 items-center gap-1">
                          <RoleSelect
                            label={t('roleHere', { name: fullName(member) })}
                            value={named}
                            disabled={busy}
                            onChange={(role) => void setRole(member, role)}
                          />
                          <Button
                            variant="ghost"
                            disabled={busy}
                            aria-label={t('removePerson', { name: fullName(member) })}
                            onClick={() => void setRole(member, null)}
                          >
                            {tCommon('remove')}
                          </Button>
                        </span>
                      ) : named ? (
                        <span className="text-xs text-ink-400">{tTeam(ROLE_LABEL[named])}</span>
                      ) : null}
                    </li>
                  ))}
                </ul>
              ) : team.length > 0 ? (
                <p className="text-sm text-ink-500">{t('nobodyByName')}</p>
              ) : null}

              {mayAdd ? (
                <div>
                  <TextField
                    inputRef={searchField}
                    label={t('addSomebody')}
                    value={query}
                    onChange={(next) => setQuery(next.target.value)}
                    placeholder={t('searchTeam')}
                    autoComplete="off"
                  />
                  {!searching ? null : matches.length > 0 ? (
                    <ul className="flex flex-col pt-1">
                      {matches.map(({ member, role }) => (
                        <li key={member.id}>
                          <button
                            type="button"
                            onClick={() => void add(member, role)}
                            disabled={busy}
                            className="flex min-h-11 w-full items-center justify-between rounded-lg px-2 text-left text-sm text-ink-200 hover:bg-ink-800"
                          >
                            <span className="min-w-0">
                              <span className="block truncate">{fullName(member)}</span>
                              {/* The address, because it may be what was typed,
                                  and two people can share a name. */}
                              {fullName(member) !== member.email ? (
                                <span className="block truncate text-xs text-ink-500">
                                  {member.email}
                                </span>
                              ) : null}
                            </span>
                            {/* What pressing it makes them here. */}
                            <span className="shrink-0 pl-2 text-xs text-ink-400">
                              {t('addAs', { role: tTeam(ROLE_LABEL[role]) })}
                            </span>
                          </button>
                        </li>
                      ))}
                    </ul>
                  ) : team.length === 0 && (teamLoading || teamFailed) ? (
                    /* No answer is not the answer "nobody": told that nobody
                       matches, a person goes off to invite somebody who already
                       has an account. */
                    <p className="px-2 pt-2 text-sm text-ink-400">
                      {teamLoading ? t('loadingTeam') : t('teamUnread')}
                    </p>
                  ) : alreadyOn.length > 0 ? (
                    <ul className="flex flex-col gap-1 px-2 pt-2 text-sm text-ink-400">
                      {alreadyOn.map(({ member, named, through, role }) => (
                        <li key={member.id}>
                          {role === 'admin'
                            ? t('alreadyAdmin', { name: fullName(member) })
                            : through !== null && named === null
                              ? t('alreadyThrough', {
                                  name: fullName(member),
                                  group: groupName(through) ?? '',
                                })
                              : t('alreadyOn', { name: fullName(member) })}
                        </li>
                      ))}
                    </ul>
                  ) : suspendedMatches.length > 0 ? (
                    /* Named, not offered. "Nobody matches" sent the reader to
                       invite somebody whose account is there and switched off. */
                    <ul className="flex flex-col pt-1">
                      {suspendedMatches.map((member) => (
                        <li
                          key={member.id}
                          className="flex min-h-11 items-center justify-between gap-2 px-2 text-sm text-ink-400"
                        >
                          <span className="truncate">{fullName(member)}</span>
                          <SuspendedBadge />
                        </li>
                      ))}
                    </ul>
                  ) : (
                    /* Two facts, because the person may exist and not be here
                       yet: an invitation makes nobody a profile until they
                       sign in, and "nobody matches" alone reads as "go and
                       invite them again". */
                    <div className="flex flex-col gap-1 px-2 pt-2">
                      <p className="text-sm text-ink-400">
                        {t('noTeamMatch', { query: query.trim() })}
                      </p>
                      <p className="text-xs leading-snug text-ink-500">{t('noTeamMatchNext')}</p>
                    </div>
                  )}
                </div>
              ) : null}
            </section>

            {/* Only for somebody who can change it: the sentence is about a change. */}
            {mayAdd ? (
              <p className="text-xs text-ink-500">
                {event.mode === 'oneoff'
                  ? t('appliesToThis')
                  : t('appliesToSeries', { title: event.title })}
              </p>
            ) : null}
          </>
        )}
      </div>
    </Modal>
  );
}
