/**
 * Two doors into the same act: letting one more adult sign in.
 *
 * The form used to be an address and a role, which assumed the inviter knew
 * which Google account the volunteer would use. Mostly they do not — it is a
 * personal Gmail, spelled a way nobody says out loud — and that assumption is
 * the whole of the failure the invite link removes (`docs/team-access.md`, P2).
 * So the link is the default door and the address is the second one, for the
 * case where the account really is known: the church's own Workspace address.
 *
 * The two doors share the role and the gathering tick-boxes, and deliberately
 * nothing else. A link is a hand-off — it says who it is for, in the inviter's
 * words, because a row with no address on it has nothing else to be
 * recognised by. The role starts at Counselor on both doors: a link that leaks
 * in a screenshot opens whatever it grants, so anything above counselor is a
 * choice an admin makes on purpose, never a default.
 *
 * ## What a core member sees
 *
 * The same form with the role fixed, and a line saying so. Core may invite
 * counselors and nothing else (P4), by either door; a select whose only value
 * is Counselor would be a control that cannot be used, and no control at all
 * leaves somebody wondering what rank they just handed out.
 */
import { useState, type FormEvent } from 'react';
import {
  Button,
  CheckboxField,
  ErrorBanner,
  SelectField,
  TabBar,
  TextAreaField,
  TextField,
} from '@/components/ui';
import { useAuth } from '@/context/authContext';
import { useToast } from '@/context/toastContext';
import { useServerText } from '@/hooks/useServerText';
import { ROLE_LABEL, ROLE_OPTIONS } from '@/features/team/Identity';
import { MAX_GATHERINGS, useChainTitles, useInvitableGatherings } from '@/features/team/gatherings';
import type { MintedLink } from '@/features/team/InviteLinkPanel';
import { inviteToTally } from '@/services/access';
import { createInvitationLink } from '@/services/functions';
import { canonicalEmail, sameAccount, type Invitation, type Role, type UserProfile } from '@/types';
import { useTranslations } from 'use-intl';

/** As long as a label can be. Past this it stops naming and starts describing. */
const LABEL_MAX = 80;

type Door = 'link' | 'address';

export function InviteForm({
  members,
  invitations,
  onMinted,
}: {
  /** The signed-in team, for "Sam already has access". Null while it loads. */
  members: UserProfile[] | null;
  /** Every invitation, for "Jo is already invited". Null while it loads. */
  invitations: Invitation[] | null;
  onMinted: (minted: MintedLink) => void;
}) {
  const t = useTranslations('Team');
  const tCommon = useTranslations('Common');
  const { profile, can } = useAuth();
  const { show } = useToast();
  const serverText = useServerText();
  const gatherings = useInvitableGatherings();
  const chainTitles = useChainTitles();
  const isAdmin = can('admin');

  const [door, setDoor] = useState<Door>('link');
  const [label, setLabel] = useState('');
  const [email, setEmail] = useState('');
  const [role, setRole] = useState<Role>('counselor');
  const [note, setNote] = useState('');
  const [chosen, setChosen] = useState<ReadonlySet<string>>(() => new Set());
  const [busy, setBusy] = useState(false);
  const [refusal, setRefusal] = useState<string | null>(null);
  /**
   * The person an address turned out to belong to.
   *
   * Kept as the profile rather than as a sentence, because the answer is a row
   * on the card beside this one and the useful next act is looking at it.
   */
  const [already, setAlready] = useState<UserProfile | null>(null);
  /** The unused invitation the address already has, held until they say. */
  const [waiting, setWaiting] = useState<Invitation | null>(null);

  /** Answers about the address that was typed, not the one being typed now. */
  const clearAnswers = () => {
    setRefusal(null);
    setAlready(null);
    setWaiting(null);
  };

  /*
   * The ticks that are still on screen. A gathering can be reopened, or the
   * inviter taken off it, between the tick and the press; sending it anyway is
   * refused over a box that is no longer there to untick.
   */
  const ticked = gatherings.filter((one) => chosen.has(one.key));

  const toggle = (key: string) => {
    setChosen((current) => {
      const next = new Set(gatherings.map((one) => one.key).filter((one) => current.has(one)));
      if (next.has(key)) next.delete(key);
      else if (next.size < MAX_GATHERINGS) next.add(key);
      return next;
    });
  };

  const clear = () => {
    setChosen(new Set());
    clearAnswers();
  };

  const createLink = async () => {
    const named = label.trim();
    if (!named) return;
    setBusy(true);
    setRefusal(null);
    try {
      const { data } = await createInvitationLink({
        label: named,
        gatherings: ticked.map((one) => one.key),
        life: 'link',
        // Only an admin may send anything but counselor, and only an admin
        // sees the select; a core member's link says nothing and gets counselor.
        ...(isAdmin ? { role } : {}),
      });
      setLabel('');
      setRole('counselor');
      clear();
      onMinted({
        ...data,
        label: named,
        life: 'link',
        role: isAdmin ? role : 'counselor',
        // Titles rather than keys: the panel says this back to the person who
        // ticked them, and a chain key is not a gathering anybody recognises.
        gatherings: ticked.map((one) => one.title),
      });
    } catch (cause) {
      // Inline rather than a toast: "there are already twenty links waiting"
      // is answered by withdrawing one on the list below, which takes longer
      // than a toast lives.
      setRefusal(serverText(cause, t('createLinkFailed')));
    } finally {
      setBusy(false);
    }
  };

  const inviteAddress = async (replacing = false) => {
    const address = email.trim();
    if (!address || !profile) return;

    /*
     * An address that already has a profile is written nowhere.
     *
     * `inviteToTally` would happily create the invitation, and it would do
     * nothing at all: `provisionAccess` returns on the profile before it ever
     * reads an invitation. So the row would sit on this card forever claiming
     * somebody had not arrived who had. Saying whose account it is answers the
     * question actually being asked, which is "why can't Sam get in?".
     */
    const match = members?.find(
      (member) => canonicalEmail(member.email) === canonicalEmail(address),
    );
    if (match) {
      setAlready(match);
      return;
    }

    /*
     * One address is one document, so inviting it again rewrites the role and
     * the gatherings somebody chose the first time — and this form opens on
     * Counselor with nothing ticked. That has to be a decision, not what
     * happens to whoever did not know the invitation was there.
     */
    const held = invitations?.find(
      (one) =>
        one.kind !== 'link' && !one.resolvedAt && one.email && sameAccount(one.email, address),
    );
    if (held && !replacing) {
      setWaiting(held);
      return;
    }

    setBusy(true);
    setRefusal(null);
    try {
      await inviteToTally(address, role, profile.id, note.trim() || undefined, ticked.map((one) => one.key));
      setEmail('');
      setNote('');
      setRole('counselor');
      clear();
      show(t('canNowSignIn', { address }), { tone: 'success' });
    } catch (cause) {
      setRefusal(serverText(cause, t('saveInviteFailed')));
    } finally {
      setBusy(false);
    }
  };

  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (busy) return;
    void (door === 'link' ? createLink() : inviteAddress());
  };

  const waitingFor = (waiting?.gatherings ?? [])
    .map((chain) => chainTitles.get(chain))
    .filter((title): title is string => title !== undefined);

  const atCap = ticked.length >= MAX_GATHERINGS;

  return (
    <form className="flex flex-col gap-3 border-b border-ink-800 px-4 py-3" onSubmit={submit}>
      <TabBar
        label={t('doorLabel')}
        options={[
          { id: 'link', label: t('doorLink') },
          { id: 'address', label: t('doorAddress') },
        ]}
        selected={door}
        onSelect={(next) => {
          setDoor(next as Door);
          clearAnswers();
        }}
      />

      {door === 'link' ? (
        <TextField
          label={t('linkFor')}
          value={label}
          maxLength={LABEL_MAX}
          onChange={(event) => setLabel(event.target.value)}
          placeholder={t('linkForPlaceholder')}
          hint={t('linkForHint')}
          required
        />
      ) : (
        <>
          <TextField
            label={t('googleAddress')}
            type="email"
            value={email}
            onChange={(event) => {
              setEmail(event.target.value);
              clearAnswers();
            }}
            placeholder="volunteer@example.org"
            autoComplete="off"
            autoCapitalize="none"
            autoCorrect="off"
            spellCheck={false}
            hint={t('googleAddressHint')}
          />
          <TextAreaField
            label={t('noteLabel')}
            value={note}
            rows={2}
            onChange={(event) => setNote(event.target.value)}
            placeholder={t('notePlaceholder')}
          />
        </>
      )}

      {/* Under both doors, like the gatherings below: what rank this person
          arrives at is the same question whichever way they were let in. */}
      {isAdmin ? (
        <SelectField
          label={tCommon('role')}
          value={role}
          onChange={(event) => setRole(event.target.value as Role)}
        >
          {ROLE_OPTIONS.map((option) => (
            <option key={option} value={option}>
              {t(ROLE_LABEL[option])}
            </option>
          ))}
        </SelectField>
      ) : (
        <p className="text-xs text-ink-400">{t('roleFixedToCounselor')}</p>
      )}

      {/* Under both doors, because "what is this person for" is the same
          question whichever way they were let in. */}
      <fieldset className="flex flex-col gap-1.5">
        <legend className="text-sm font-medium text-ink-200">{t('putThemOn')}</legend>
        {gatherings.length === 0 ? (
          <p className="text-xs leading-snug text-ink-400">{t('nothingNarrowed')}</p>
        ) : (
          <>
            {gatherings.map((gathering) => (
              <CheckboxField
                key={gathering.key}
                label={gathering.title}
                checked={chosen.has(gathering.key)}
                disabled={atCap && !chosen.has(gathering.key)}
                onChange={() => toggle(gathering.key)}
              />
            ))}
            {atCap ? <p className="text-xs text-warn-400">{t('gatheringsCapped')}</p> : null}
            {/*
              * What an untouched fieldset means, said before the press rather
              * than discovered on Sunday.
              *
              * This is a one-field form with a submit button, so the keyboard's
              * Go key mints the link — and on a phone the ticks sit at the
              * keyboard line with Create link underneath it. Pressing Go was
              * silent, and the volunteer found out the next weekend, standing
              * in front of a door reading "Nothing you're on today".
              */}
            {ticked.length === 0 ? (
              <p className="text-xs leading-snug text-ink-500">{t('nothingTicked')}</p>
            ) : null}
          </>
        )}
      </fieldset>

      {refusal ? <ErrorBanner message={refusal} /> : null}

      {already ? (
        <p role="status" className="text-sm leading-snug text-ink-300">
          {already.active
            ? t('alreadyHasAccess', {
                name: already.displayName || already.email,
                role: t(ROLE_LABEL[already.role]),
              })
            : t('alreadySuspended', { name: already.displayName || already.email })}{' '}
          {/* The row itself, rather than a repeat of what it says: the next
              act is usually reading the rest of it — is the account even
              active? — and that is one card over. */}
          <a
            href={`#member-${already.id}`}
            className="font-semibold text-brand-300 underline underline-offset-4"
          >
            {t('showTheirRow')}
          </a>
        </p>
      ) : null}

      {waiting ? (
        <div role="status" className="flex flex-col items-start gap-2 text-sm text-ink-300">
          <p className="leading-snug">
            {t('alreadyInvited', {
              address: waiting.email ?? '',
              role: t(ROLE_LABEL[waiting.role]),
            })}
            {waitingFor.length > 0
              ? ` ${t('putsThemOn', { gatherings: waitingFor.join(', ') })}`
              : null}
          </p>
          {/* The rules refuse a core member's write over anything but a
              counselor invitation, so they are told who to ask instead. */}
          {isAdmin || waiting.role === 'counselor' ? (
            <>
              <p className="text-xs leading-snug text-ink-400">{t('replaceInviteExplain')}</p>
              <Button variant="secondary" loading={busy} onClick={() => void inviteAddress(true)}>
                {t('replaceInvite')}
              </Button>
            </>
          ) : (
            <p className="text-xs leading-snug text-ink-400">{t('replaceInviteAdminOnly')}</p>
          )}
        </div>
      ) : null}

      <Button
        type="submit"
        loading={busy}
        disabled={door === 'link' ? !label.trim() : !email.trim()}
      >
        {door === 'link' ? t('createLink') : t('invite')}
      </Button>
    </form>
  );
}
