/**
 * What is done to a group, each in the card that opens beside it: putting
 * somebody in it, making a new one, and renaming or deleting it.
 */
import { useState, type FormEvent } from 'react';
import { useLocale, useTranslations } from 'use-intl';
import { Button, TextField } from '@/components/ui';
import { useAuth } from '@/context/authContext';
import { useData } from '@/context/dataContext';
import { useToast } from '@/context/toastContext';
import { byName, foundBy } from '@/features/events/findPerson';
import { fullName } from '@/features/events/useTeam';
import { roleWhenAdded } from '@/features/events/whoIsOn';
import { BesideCard } from '@/features/team/BesideCard';
import { shownAs, useGroupIds } from '@/features/team/gatherings';
import { ROLE_LABEL } from '@/features/team/Identity';
import { useSetRole } from '@/features/team/useSetRole';
import { useGroupName } from '@/hooks/useGroupName';
import { useServerText } from '@/hooks/useServerText';
import { roleIn } from '@/lib/eventAccess';
import { createGroup, deleteGroup, GROUP_NAME_MAX, renameGroup } from '@/services/groups';
import type { UserProfile } from '@/types';

interface CardProps {
  anchor: string;
  onClose: () => void;
}

/** Finds somebody on the team and puts them in. Stays open, for the next one. */
export function AddToGroupCard({
  id,
  members,
  onInvite,
  ...card
}: CardProps & {
  id: string;
  members: readonly UserProfile[];
  /** Left out where the reader could not invite somebody into this group. */
  onInvite?: () => void;
}) {
  const t = useTranslations('Groups');
  const tTeam = useTranslations('Team');
  const tAccess = useTranslations('Access');
  const locale = useLocale();
  const ids = useGroupIds();
  const groupName = useGroupName();
  const { busy, setRole } = useSetRole();
  const [query, setQuery] = useState('');
  const group = groupName(id) ?? '';

  const matches =
    query.trim().length > 0
      ? members
          .filter(
            (member) =>
              member.active && roleIn(member.memberOf, id) === null && foundBy(member, query),
          )
          .sort(byName)
          .slice(0, 6)
      : [];
  /** Which tells two people of one name apart, before one is put among children. */
  const where = (member: UserProfile) => {
    const held = ids.filter((other) => shownAs(member, other) !== null);
    if (held.length === 0) return member.email;
    const names = held.map((other) => groupName(other) ?? '');
    return t('inGroups', {
      groups: new Intl.ListFormat(locale, { style: 'narrow', type: 'conjunction' }).format(names),
    });
  };

  return (
    <BesideCard title={t('addTo', { group })} {...card}>
      <TextField
        type="text"
        label={t('addSomebody', { group })}
        labelHidden
        value={query}
        placeholder={tAccess('searchTeam')}
        autoComplete="off"
        onChange={(changed) => setQuery(changed.target.value)}
      />
      {query.trim().length === 0 ? null : matches.length > 0 ? (
        <ul className="-mx-2 flex flex-col pt-2">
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
                className="flex min-h-11 w-full items-center justify-between gap-3 rounded-lg px-2 text-left text-sm hover:bg-ink-800 disabled:opacity-50"
              >
                <span className="flex min-w-0 items-baseline gap-2">
                  <span className="max-w-full shrink-0 truncate text-ink-100">
                    {fullName(member)}
                  </span>
                  <span className="min-w-0 truncate text-xs text-ink-500">{where(member)}</span>
                </span>
                <span className="shrink-0 text-xs text-ink-400">
                  {tAccess('addAs', { role: tTeam(ROLE_LABEL[roleWhenAdded(member)]) })}
                </span>
              </button>
            </li>
          ))}
        </ul>
      ) : (
        <p className="pt-2 text-sm text-ink-400">{t('noMatch')}</p>
      )}
      {onInvite ? (
        <button
          type="button"
          onClick={onInvite}
          className="-mb-2 mt-1 flex min-h-11 items-center text-left text-sm font-medium text-brand-300 hover:underline pointer-fine:min-h-9"
        >
          {t('inviteTo', { group })}
        </button>
      ) : null}
    </BesideCard>
  );
}

export function NewGroupCard({
  onMade,
  ...card
}: CardProps & { onMade: (id: string) => void }) {
  const t = useTranslations('Groups');
  const { profile } = useAuth();
  const { show } = useToast();
  const serverText = useServerText();
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);

  const create = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!name.trim() || !profile || busy) return;
    setBusy(true);
    try {
      onMade(await createGroup(name, profile.id));
    } catch (cause) {
      show(serverText(cause, t('saveFailed')), { tone: 'error' });
      setBusy(false);
    }
  };

  return (
    <BesideCard title={t('newGroup')} detail={t('description')} {...card}>
      <form onSubmit={(event) => void create(event)} className="flex items-end gap-2">
        <div className="min-w-0 flex-1">
          <TextField
            type="text"
            label={t('nameLabel')}
            value={name}
            maxLength={GROUP_NAME_MAX}
            placeholder={t('newGroupPlaceholder')}
            autoComplete="off"
            onChange={(changed) => setName(changed.target.value)}
          />
        </div>
        <Button type="submit" loading={busy} disabled={!name.trim()}>
          {t('create')}
        </Button>
      </form>
    </BesideCard>
  );
}

/** Its name, and getting rid of it. */
export function ManageGroupCard({ id, ...card }: CardProps & { id: string }) {
  const t = useTranslations('Groups');
  const { profile } = useAuth();
  const { access } = useData();
  const { show } = useToast();
  const serverText = useServerText();
  const name = useGroupName()(id) ?? '';
  const [typed, setTyped] = useState(name);
  const [deleting, setDeleting] = useState(false);
  const [busy, setBusy] = useState(false);
  const events = [...access.values()].filter((list) => list.groups.includes(id)).length;

  const run = async (write: () => Promise<void>) => {
    setBusy(true);
    try {
      await write();
      card.onClose();
    } catch (cause) {
      show(serverText(cause, t('saveFailed')), { tone: 'error' });
      setBusy(false);
    }
  };

  return (
    <BesideCard title={name} {...card}>
      <form
        className="flex items-end gap-2"
        onSubmit={(event) => {
          event.preventDefault();
          if (typed.trim() && profile && !busy) void run(() => renameGroup(id, typed, profile.id));
        }}
      >
        <div className="min-w-0 flex-1">
          <TextField
            type="text"
            label={t('nameLabel')}
            value={typed}
            maxLength={GROUP_NAME_MAX}
            autoComplete="off"
            onChange={(changed) => setTyped(changed.target.value)}
          />
        </div>
        <Button
          type="submit"
          loading={busy && !deleting}
          disabled={busy || !typed.trim() || typed.trim() === name}
        >
          {t('saveName')}
        </Button>
      </form>

      <div className="mt-3 border-t border-ink-800 pt-3">
        {deleting ? (
          <>
            <p role="alert" className="text-xs leading-snug text-ink-300">
              {t('deleteWarning', { group: name, count: events })}
            </p>
            <div className="mt-1.5 flex flex-wrap items-center gap-2">
              <Button variant="ghost" onClick={() => setDeleting(false)}>
                {t('keepIt')}
              </Button>
              <Button
                variant="danger"
                loading={busy}
                onClick={() => void run(() => deleteGroup(id))}
              >
                {t('yesDelete')}
              </Button>
            </div>
          </>
        ) : (
          <Button variant="secondary" disabled={busy} onClick={() => setDeleting(true)}>
            {t('delete')}
          </Button>
        )}
      </div>
    </BesideCard>
  );
}
