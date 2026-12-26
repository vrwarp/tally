/**
 * Groups: named lists of people, each with a role.
 *
 * Church-wide is first and is not like the others: it is on every event and
 * nobody can delete it. The rest are whatever this church calls its teams, and
 * are on the events a leader puts them on.
 *
 * Whoever leads a group looks after who is in it. Making, renaming and deleting
 * groups is for Church-wide leaders and admins, because a group is shared by
 * every event it is on.
 */
import { useState, type FormEvent } from 'react';
import { Badge, Button, Card, TextField } from '@/components/ui';
import { useAuth, useChurchLeader } from '@/context/authContext';
import { useData } from '@/context/dataContext';
import { useToast } from '@/context/toastContext';
import { byName, foundBy } from '@/features/events/findPerson';
import { fullName } from '@/features/events/useTeam';
import { roleWhenAdded } from '@/features/events/whoIsOn';
import { useMyRoleOver } from '@/features/team/gatherings';
import { ROLE_LABEL } from '@/features/team/Identity';
import { RoleSelect } from '@/features/team/RoleSelect';
import { useSetRole } from '@/features/team/useSetRole';
import { useGroupName } from '@/hooks/useGroupName';
import { useServerText } from '@/hooks/useServerText';
import { CHURCH_WIDE, meets, roleIn } from '@/lib/eventAccess';
import { createGroup, deleteGroup, GROUP_NAME_MAX, renameGroup } from '@/services/groups';
import type { UserProfile } from '@/types';
import { useTranslations } from 'use-intl';

export function GroupsCard({ members }: { members: readonly UserProfile[] }) {
  const t = useTranslations('Groups');
  const { groups } = useData();
  const { profile } = useAuth();
  const { show } = useToast();
  const serverText = useServerText();
  const mayMake = useChurchLeader();
  const [openGroup, setOpenGroup] = useState<string | null>(null);
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);

  const create = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!name.trim() || !profile || busy) return;
    setBusy(true);
    try {
      const id = await createGroup(name, profile.id);
      setName('');
      // Open, because the next thing anybody does is put people in it.
      setOpenGroup(id);
    } catch (cause) {
      show(serverText(cause, t('saveFailed')), { tone: 'error' });
    } finally {
      setBusy(false);
    }
  };

  return (
    <Card className="order-first lg:order-none">
      <div className="border-b border-ink-800 px-4 py-3">
        <h2 className="text-base font-semibold text-ink-100">{t('title')}</h2>
        <p className="mt-0.5 text-sm text-ink-400">{t('description')}</p>
      </div>
      <ul className="divide-y divide-ink-800">
        {[CHURCH_WIDE, ...groups.keys()].map((id) => (
          <GroupRow
            key={id}
            id={id}
            members={members}
            open={openGroup === id}
            onToggle={() => setOpenGroup(openGroup === id ? null : id)}
          />
        ))}
      </ul>
      {mayMake ? (
        <form
          onSubmit={(event) => void create(event)}
          className="flex items-end gap-2 border-t border-ink-800 px-4 py-3"
        >
          <TextField
            className="min-w-0 flex-1"
            label={t('newGroup')}
            value={name}
            maxLength={GROUP_NAME_MAX}
            placeholder={t('newGroupPlaceholder')}
            autoComplete="off"
            onChange={(changed) => setName(changed.target.value)}
          />
          <Button type="submit" variant="secondary" loading={busy} disabled={!name.trim()}>
            {t('create')}
          </Button>
        </form>
      ) : null}
    </Card>
  );
}

function GroupRow({
  id,
  members,
  open,
  onToggle,
}: {
  id: string;
  members: readonly UserProfile[];
  open: boolean;
  onToggle: () => void;
}) {
  const t = useTranslations('Groups');
  const name = useGroupName()(id) ?? '';
  const inIt = members.filter((member) => roleIn(member.memberOf, id) !== null).sort(byName);
  const panel = `group-${id}`;

  return (
    <li className="px-4 py-2">
      <button
        type="button"
        aria-expanded={open}
        aria-controls={panel}
        onClick={onToggle}
        className="-mx-2 flex min-h-11 w-[calc(100%+1rem)] items-center gap-2 rounded-xl px-2 text-left hover:bg-ink-800/60"
      >
        <span
          aria-hidden="true"
          className={`inline-block shrink-0 text-xs text-ink-500 transition-transform ${open ? 'rotate-90' : ''}`}
        >
          ▸
        </span>
        <span className="min-w-0 flex-1">
          <span className="block truncate text-sm font-semibold text-ink-50">{name}</span>
          <span className="block text-xs text-ink-400">
            {t('people', { count: inIt.filter((member) => member.active).length })}
            {id === CHURCH_WIDE ? ` · ${t('onEveryEvent')}` : null}
          </span>
        </span>
      </button>
      {open ? (
        <div id={panel} className="flex flex-col gap-3 pb-2 pt-1">
          <GroupPeople id={id} name={name} members={members} inIt={inIt} />
        </div>
      ) : null}
    </li>
  );
}

function GroupPeople({
  id,
  name,
  members,
  inIt,
}: {
  id: string;
  name: string;
  members: readonly UserProfile[];
  inIt: readonly UserProfile[];
}) {
  const t = useTranslations('Groups');
  const tTeam = useTranslations('Team');
  const tCommon = useTranslations('Common');
  const tAccess = useTranslations('Access');
  const { profile } = useAuth();
  const churchLeader = useChurchLeader();
  const mine = useMyRoleOver()(id);
  const { busy, setRole } = useSetRole();
  const [query, setQuery] = useState('');
  const leads = meets(mine, 'core');

  const matches =
    query.trim().length > 0
      ? members
          .filter((member) => member.active && !inIt.includes(member) && foundBy(member, query))
          .sort(byName)
          .slice(0, 6)
      : [];

  return (
    <>
      {inIt.length === 0 ? (
        <p className="text-sm text-ink-400">{t('nobodyYet')}</p>
      ) : (
        <ul aria-label={t('peopleIn', { group: name })} className="flex flex-col">
          {inIt.map((member) => {
            const role = roleIn(member.memberOf, id)!;
            return (
              <li
                key={member.id}
                className="flex min-h-11 flex-wrap items-center justify-between gap-x-2 gap-y-1 py-0.5 text-sm"
              >
                <span className="flex min-w-0 items-center gap-2 text-ink-200">
                  <span className="truncate">{fullName(member)}</span>
                  {member.id === profile?.id ? (
                    <span className="text-xs text-ink-500">{tTeam('you')}</span>
                  ) : null}
                  {!member.active ? <Badge tone="danger">{tTeam('suspended')}</Badge> : null}
                </span>
                {/* Not on their own row: a leader who stepped down by mistake
                    could not step back up. */}
                {leads && member.id !== profile?.id ? (
                  <span className="flex shrink-0 items-center gap-1">
                    <RoleSelect
                      label={tAccess('roleHere', { name: fullName(member) })}
                      value={role}
                      disabled={busy !== null}
                      onChange={(next) => void setRole(member, id, next)}
                    />
                    <Button
                      variant="ghost"
                      disabled={busy !== null}
                      aria-label={tAccess('removePerson', { name: fullName(member) })}
                      onClick={() => void setRole(member, id, null)}
                    >
                      {tCommon('remove')}
                    </Button>
                  </span>
                ) : (
                  <span className="text-xs text-ink-400">{tTeam(ROLE_LABEL[role])}</span>
                )}
              </li>
            );
          })}
        </ul>
      )}

      {meets(mine, 'counselor') ? (
        <div>
          <TextField
            label={t('addSomebody', { group: name })}
            value={query}
            placeholder={tAccess('searchTeam')}
            autoComplete="off"
            onChange={(changed) => setQuery(changed.target.value)}
          />
          {query.trim().length === 0 ? null : matches.length > 0 ? (
            <ul className="flex flex-col pt-1">
              {matches.map((member) => (
                <li key={member.id}>
                  <button
                    type="button"
                    disabled={busy !== null}
                    onClick={() =>
                      void setRole(member, id, roleWhenAdded(member)).then(
                        (done) => done && setQuery(''),
                      )
                    }
                    className="flex min-h-11 w-full items-center justify-between gap-2 rounded-lg px-2 text-left text-sm text-ink-200 hover:bg-ink-800"
                  >
                    <span className="min-w-0 truncate">{fullName(member)}</span>
                    <span className="shrink-0 text-xs text-ink-400">
                      {tAccess('addAs', { role: tTeam(ROLE_LABEL[roleWhenAdded(member)]) })}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          ) : (
            <p className="px-2 pt-2 text-sm text-ink-400">{t('noMatch')}</p>
          )}
        </div>
      ) : null}

      {churchLeader && id !== CHURCH_WIDE ? <GroupItself id={id} name={name} /> : null}
    </>
  );
}

/** Its name, and getting rid of it. */
function GroupItself({ id, name }: { id: string; name: string }) {
  const t = useTranslations('Groups');
  const tCommon = useTranslations('Common');
  const { profile } = useAuth();
  const { access } = useData();
  const { show } = useToast();
  const serverText = useServerText();
  const [doing, setDoing] = useState<'rename' | 'delete' | null>(null);
  const [typed, setTyped] = useState(name);
  const [busy, setBusy] = useState(false);
  const events = [...access.values()].filter((list) => list.groups.includes(id)).length;

  const run = async (write: () => Promise<void>) => {
    setBusy(true);
    try {
      await write();
      setDoing(null);
    } catch (cause) {
      show(serverText(cause, t('saveFailed')), { tone: 'error' });
    } finally {
      setBusy(false);
    }
  };

  if (doing === 'rename') {
    return (
      <form
        className="flex flex-wrap items-end gap-2"
        onSubmit={(event) => {
          event.preventDefault();
          if (typed.trim() && profile) void run(() => renameGroup(id, typed, profile.id));
        }}
      >
        <TextField
          className="min-w-40 flex-1"
          label={t('nameLabel')}
          value={typed}
          maxLength={GROUP_NAME_MAX}
          onChange={(changed) => setTyped(changed.target.value)}
        />
        <Button variant="ghost" onClick={() => setDoing(null)}>
          {tCommon('cancel')}
        </Button>
        <Button type="submit" loading={busy} disabled={!typed.trim()}>
          {t('saveName')}
        </Button>
      </form>
    );
  }

  if (doing === 'delete') {
    return (
      <div>
        <p role="alert" className="text-xs leading-snug text-ink-300">
          {t('deleteWarning', { group: name, count: events })}
        </p>
        <div className="mt-1.5 flex flex-wrap items-center gap-2">
          <Button variant="ghost" onClick={() => setDoing(null)}>
            {t('keepIt')}
          </Button>
          <Button variant="danger" loading={busy} onClick={() => void run(() => deleteGroup(id))}>
            {t('yesDelete')}
          </Button>
        </div>
      </div>
    );
  }

  return (
    <div className="flex flex-wrap gap-2">
      <Button
        variant="secondary"
        onClick={() => {
          setTyped(name);
          setDoing('rename');
        }}
      >
        {t('rename')}
      </Button>
      <Button variant="secondary" onClick={() => setDoing('delete')}>
        {t('delete')}
      </Button>
    </div>
  );
}
