/**
 * Who can use Tally, and what they can do with it.
 *
 * Three tabs. *Groups* is first, because who is where is what the screen is
 * opened to find out; *Everyone* is the same people as one list, with when they
 * were last here and the switch that ends their access; *Invited* is who has not
 * turned up yet.
 *
 * The last two are apart because there are genuinely two states. *Invited* is an
 * address an admin has said may sign in; it has to exist before the person ever
 * appears, since there is no uid to grant a role on until they do. *Everyone* is
 * real profiles, and from that point it — not the invitation — decides what they may
 * do. So withdrawing an invitation stops somebody arriving; deactivating a
 * profile is what removes access from somebody already here.
 *
 * That is also why *Invited* lists only the addresses without a profile yet.
 * Nothing consumes an invitation when it is used, so every address that ever
 * signed in stayed on that list too, in both at once, under a heading
 * that said they had not — beside a switch reading "may sign in" that could
 * not touch them. The switch is gone entirely (see `@/services/access`) and the
 * list is filtered, so what is on that tab is what the tab claims: people who
 * have been let in and have not turned up.
 *
 * Access used to come from a Planning Center List, and this screen used to say
 * so. It could not keep saying so: a List is generated from filter rules, so
 * "these twelve adults may see a roster of minors" was only expressible by
 * inventing a custom field on every person in the church. It was also the wrong
 * place for the decision — the people who edit Planning Center are not
 * necessarily the people who should be granting access to this.
 *
 * It is its own screen rather than the last card on Settings, which is where it
 * used to live. Granting and revoking access to a roster of minors is the most
 * consequential thing an admin does in Tally and the thing they come back to
 * every season; the thresholds above it are set once a year.
 *
 * ## What the critique loop settled
 *
 * Four rounds — see `docs/refinements.md` — and three decisions are worth
 * knowing before editing this file, because each looks like an oddity and is
 * not:
 *
 * **The row is a container query, not a breakpoint.** It asks the row whether it
 * has room for columns, which is the actual question, and turns three stacked
 * facts into four aligned columns.
 *
 * **A badge here means an exception, never a role.** Counselor is plain text.
 * What wears a ring is the thing worth spotting: an elevated role, a suspended
 * person, an address nobody has ever signed in with. The rule holds across both
 * lists and both permission levels, and it is what lets the eye find the one
 * row that needs a decision without reading eleven.
 *
 * **The exceptions are drawn, the normal state is quiet.** Suspension used to
 * be signalled by the *absence* of a blue tick — ten rows shouting "fine" and
 * one saying nothing.
 *
 * **A pinned row is read, not remembered.** The deployment pins some addresses
 * as admins no matter what the database says, and this screen asks the server
 * which ones every time it draws rather than stamping a flag on the profile.
 * The first draft stamped one, and nothing could ever clear it: an address
 * that left the variable would have become an admin account no screen in the
 * app could end — the original defect with its sign flipped. When the question
 * cannot be answered the failure is drawn as a failure, in this file's own
 * idiom: the roster draws, the controls stay, and a line says what could not
 * be checked.
 *
 * ## What the screen grew afterwards
 *
 * **The list folds its leavers.** A suspended profile moves under a collapsed
 * *No longer on the team* at the foot of the card, in the same "Not yours"
 * idiom `LockedGatherings` uses on the chooser — so the working list is the
 * working team, and a departure is not memorialised at the top of a list every
 * core member reads. Nobody is ever deleted, and the reason is on the screen's
 * own disclosure: a deleted profile orphans the `checkedInBy` on every register
 * that person took, and — because nothing consumes an invitation — their next
 * sign-in would re-provision them from the stale one at whatever rank it
 * carries.
 *
 * **A find field sits over the list and searches the fold too, opening it on a
 * match.** The person a director most often looks for by name is the one who
 * left.
 *
 * **Ending access is armed; changing a role is not.** Suspension is the one act
 * here that takes everything away from somebody who may be standing at a door,
 * so it costs a second tap over a sentence that says where they have a role.
 * Un-suspending is armed for the mirror reason: roles survive suspension by
 * design. A role is changed on the person's card and gets a toast with Undo
 * instead — see `useSetRole`.
 *
 * **A name opens a card, and nothing moves.** Everything the app knows about a
 * person is on a card over the page — see `PersonPanel` and `BesideCard` —
 * because the journey it exists for is somebody standing in a nursery doorway
 * holding a list they still want when they are done.
 *
 * **What is waiting is beside the groups, and gone when nothing is.** Somebody
 * in no group can open no event, and used to be found by reading every row. The
 * column they are in is dropped only on the way out: placing the last of them
 * must not send every box somewhere else. See `SideColumn`.
 */
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import {
  Badge,
  Button,
  Card,
  CardHeader,
  EmptyState,
  ErrorBanner,
  SkeletonRows,
  TabBar,
  TextField,
} from '@/components/ui';
import { PageFrame } from '@/components/PageFrame';
import { Identity, ROLE_LABEL, RoleTag } from '@/features/team/Identity';
import { openAddressesBy, openLinksBy } from '@/features/team/standing';
import { InviteCard } from '@/features/team/InviteCard';
import { PersonPanel } from '@/features/team/PersonPanel';
import { BesideCard } from '@/features/team/BesideCard';
import { AddToGroupCard, ManageGroupCard, NewGroupCard } from '@/features/team/GroupCards';
import { GroupBoxes } from '@/features/team/GroupBoxes';
import {
  heldPlaces,
  shownAs,
  useGroupIds,
  usePlaceName,
  usePlacesToGive,
} from '@/features/team/gatherings';
import { useInvitationLists } from '@/features/team/invitationLists';
import { addAnchor, type OpenCard } from '@/features/team/openCard';
import { InNoGroup, OnTheirWay } from '@/features/team/SideColumn';
import { useAuth, useChurchLeader } from '@/context/authContext';
import { useData } from '@/context/dataContext';
import { useToast } from '@/context/toastContext';
import { highestRole } from '@/lib/eventAccess';
import { createSearchMatcher } from '@/lib/utils';
import { cn } from '@/lib/cn';
import { listPinnedAdmins } from '@/services/functions';
import { subscribeInvitations } from '@/services/access';
import { setAccessActive, subscribeUsers } from '@/services/users';
import { kioskLabel, subscribeKioskDevices } from '@/services/kioskDevices';
import {
  canonicalEmail,
  type Invitation,
  type KioskDevice,
  type UserProfile,
} from '@/types';
import { useLocale, useTranslations } from 'use-intl';
import { useTimeFormats } from '@/hooks/useTimeFormats';
import { useWiderScreen, useWideScreen } from '@/hooks/useWideScreen';

/**
 * The addresses the deployment pins as admins, as this screen knows them.
 *
 * `loading` and `failed` both come with an empty set, and both draw every row
 * with its controls: a slow answer must not withhold the team, and a failed one
 * is said out loud beside the roster rather than guessed at. Only `ready`
 * takes a select and a toggle off a row.
 */
interface PinnedAdmins {
  status: 'loading' | 'ready' | 'failed';
  /**
   * Canonical addresses — see `canonicalEmail` — so a pinned Gmail address
   * matches the profile however the variable spelled it.
   */
  emails: ReadonlySet<string>;
}

const NO_PINNED: ReadonlySet<string> = new Set();
const NOBODY: readonly UserProfile[] = [];
const NOTHING_TICKED: readonly string[] = [];

type Tab = 'groups' | 'everyone' | 'invited';

/**
 * The row, as columns, once there is room for columns.
 *
 * Two templates because the two permission levels hold different numbers of
 * things: an admin's row ends in a role and a toggle, a core member's
 * ends at the role. The read-only one caps its identity track rather than
 * letting it stretch — the freed width belongs at the end of the row, not
 * between somebody's name and the facts about them.
 */
const COLUMNS_EDITABLE = '@2xl:grid-cols-[minmax(0,1fr)_10.5rem_7.5rem_6.5rem]';
const COLUMNS_READ_ONLY = '@2xl:grid-cols-[minmax(0,20rem)_10.5rem_7.5rem]';

/**
 * How many people there have to be before the screen offers to search them.
 *
 * A ministry of six is a list you read; the find field would be a control
 * taking a line off the first screen to answer a question nobody has. Eight is
 * about where a phone stops showing everybody at once.
 */
const FIND_FROM = 8;

/**
 * The access toggle, as one target rather than a box beside a word.
 *
 * `CheckboxField` is right for a form, where a checkbox sits in a column of
 * fields with its own label. In a row lane it produced a 20×20 target twelve
 * pixels from a 44px select — so a tap eight pixels off opened somebody else's
 * role picker, on the one control that removes an adult's access to a roster of
 * minors. Wrapping the pair in a label makes the whole 44px band the target.
 */
function AccessToggle({
  id,
  checked,
  disabled,
  label,
  word,
  onChange,
}: {
  id: string;
  checked: boolean;
  disabled: boolean;
  label: string;
  /** What is printed beside it, for somebody who can see whose it is. */
  word: string;
  onChange: (next: boolean) => void;
}) {
  return (
    <label className="-mr-2 flex min-h-11 shrink-0 cursor-pointer items-center gap-2 rounded-xl px-2 text-sm text-ink-400 pointer-fine:min-h-9 @2xl:mr-0">
      <input
        id={id}
        type="checkbox"
        // Same drawn box as `CheckboxField` — `ui-check` carries the tick; see
        // the rule in `index.css`. The label is what differs: this one is the
        // row's whole 44px lane rather than a checkbox beside a caption.
        className="ui-check size-5 shrink-0 appearance-none rounded bg-ink-950 ring-1 ring-inset ring-ink-600 checked:bg-brand-500 checked:ring-brand-500 disabled:opacity-50"
        checked={checked}
        disabled={disabled}
        aria-label={label}
        onChange={(event) => onChange(event.target.checked)}
      />
      {word}
    </label>
  );
}

/**
 * What ending — or giving back — somebody's access actually does, in one
 * sentence, computed from what the app already knows.
 *
 * The sentence is the whole of the arm step. A confirmation that says "are you
 * sure?" asks the reader to remember where Marcus has a role; this says it.
 * Roles survive suspension by design and come back untouched — which is exactly
 * why un-suspending is armed as well. One tap on a folded row otherwise returns
 * a former leader to Nursery in silence.
 *
 * And, where there are any, the unused invitation links they made, which
 * stop with them and come back with them: the people holding those links are
 * not on this screen, and nothing else would say why they were turned away.
 *
 * There is deliberately no kiosk clause. A kiosk holds its own identity now
 * (`kioskDevices`), so suspending whoever paired the lobby tablet stops
 * nothing, and the sentence that used to say otherwise was frightening people
 * out of a correct act.
 *
 * Which is why the opening clause says *phones they have signed in on* rather
 * than "on every device". "Every device" is the sentence that used to be wrong
 * in the other direction: read beside a panel saying the hall tablet is
 * recording right now, it tells an admin they have just stopped it, and they
 * walk away from a kiosk that is still filing attendance. The tablet's own
 * Retire is on the same open panel, a few rows below.
 *
 * Written without "he" or "she": a display name has no gender, and guessing one
 * from it is wrong often enough to be worth never doing.
 */
function useConsequence(
  byUid: ReadonlyMap<string, UserProfile>,
  /** Null until they have arrived, and the sentence is then silent on them. */
  invitations: readonly Invitation[] | null,
  /** Null until they have arrived, as above. */
  devices: readonly KioskDevice[] | null,
) {
  const t = useTranslations('Team');
  const locale = useLocale();
  const placeName = usePlaceName();

  return (member: UserProfile, active: boolean): string => {
    const name = member.displayName || member.email;
    const places = heldPlaces(member.memberOf, placeName).map(
      ({ place }) => placeName(place) ?? t('unknownGathering'),
    );
    // Several events nothing knows the names of are one "an event".
    const names = new Intl.ListFormat(locale, { style: 'long', type: 'conjunction' }).format([
      ...new Set(places),
    ]);

    const links = openLinksBy(invitations ?? [], member.id, Date.now());
    /*
     * By name, because the next thing to do is send those people another. Three
     * of them: after that the sentence is a list, and the card has one.
     */
    const labels = links.slice(0, 3).map((one) => t('linkLabel', { label: one.label ?? '' }));
    if (links.length > 3) labels.push(t('moreLinks', { count: links.length - 3 }));
    const linksSaid = {
      count: links.length,
      links: new Intl.ListFormat(locale, { style: 'long', type: 'conjunction' }).format(labels),
    };

    // Not one whose address has signed in since: nothing is waiting on it.
    const signedIn = new Set([...byUid.values()].map((one) => canonicalEmail(one.email)));
    const byAddress = openAddressesBy(invitations ?? [], member.id).filter(
      (one) => !signedIn.has(canonicalEmail(one.email ?? '')),
    );
    const addresses = byAddress.slice(0, 3).map((one) => one.email ?? '');
    if (byAddress.length > 3) addresses.push(t('moreLinks', { count: byAddress.length - 3 }));
    const addressesSaid = {
      count: byAddress.length,
      names: new Intl.ListFormat(locale, { style: 'long', type: 'conjunction' }).format(addresses),
    };

    if (active) {
      const restored = [
        places.length > 0
          ? t('armRestoreOn', { name, gatherings: names })
          : t('armRestore', { name }),
      ];
      if (links.length > 0) restored.push(t('armRestoreLinks', linksSaid));
      if (byAddress.length > 0) restored.push(t('armRestoreByAddress', addressesSaid));
      return restored.join(' ');
    }

    const parts = [t('armSuspend', { name })];
    if (places.length > 0) parts.push(t('armSuspendOn', { gatherings: names }));
    if (links.length > 0) parts.push(t('armSuspendLinks', linksSaid));
    if (byAddress.length > 0) parts.push(t('armSuspendByAddress', addressesSaid));
    // Or its silence would read as there being none.
    if (invitations === null) parts.push(t('armSuspendUnchecked'));
    /*
     * And what goes on. A kiosk signs in as itself, so the lobby is not shut by
     * suspending whoever set it up — and a tablet of their own at home is not
     * either, which only somebody reading its name can tell apart.
     */
    if (devices === null) parts.push(t('armSuspendKiosksUnchecked'));
    const kiosks = (devices ?? [])
      .filter((device) => device.approvedBy === member.id && !device.retiredAt)
      .map(kioskLabel)
      .sort((a, b) => a.localeCompare(b));
    if (kiosks.length > 0) {
      const shown = kiosks.slice(0, 3);
      if (kiosks.length > 3) shown.push(t('moreKiosks', { count: kiosks.length - 3 }));
      parts.push(
        t('armSuspendKiosks', {
          count: kiosks.length,
          kiosks: new Intl.ListFormat(locale, { style: 'long', type: 'conjunction' }).format(shown),
        }),
      );
    }
    return parts.join(' ');
  };
}

/** What the reader is being asked to confirm, and about whom. */
interface Armed {
  id: string;
  /** Asked where the switch was pressed, which can be the row or the card. */
  on: 'row' | 'card';
  /** The state the confirming press would write. */
  active: boolean;
}

export function TeamPage() {
  const tGroups = useTranslations('Groups');
  const time = useTimeFormats();
  const t = useTranslations('Team');
  const tCommon = useTranslations('Common');
  const { profile, can } = useAuth();
  const { show, dismiss } = useToast();
  /**
   * The toast still offering to undo each person's last access change. One at a
   * time: two of them each hold the value before their own change.
   */
  const undoToasts = useRef(new Map<string, string>());
  const dropUndo = (key: string) => {
    const id = undoToasts.current.get(key);
    if (id) dismiss(id);
    undoToasts.current.delete(key);
  };

  const [users, setUsers] = useState<UserProfile[] | null>(null);
  const [usersError, setUsersError] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  /**
   * Which row, if any, is one press from having its access changed.
   *
   * One at a time, like the withdrawal on the invite card: arming a second row
   * disarms the first, which is the behaviour a half-finished confirmation
   * should have.
   */
  const [armed, setArmed] = useState<Armed | null>(null);
  const [tab, setTab] = useState<Tab>('groups');
  /** The card that is open. One at a time: this is a page, not a stack. */
  const [card, setCard] = useState<OpenCard | null>(null);
  /** The groups the invite form opens with ticked, or null while it is shut. */
  const [inviting, setInviting] = useState<readonly string[] | null>(null);
  /** Whether the reader wants to read how access works. */
  const [explaining, setExplaining] = useState(false);
  /** Somebody to go to under Everyone, once that tab is on screen. */
  const [goingTo, setGoingTo] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  /** Whether the reader has opened the fold themselves; see `foldOpen`. */
  const [foldChosen, setFoldChosen] = useState(false);

  useEffect(() => subscribeUsers(setUsers, (cause) => setUsersError(cause.message)), []);

  const byUid = useMemo(
    () => new Map((users ?? []).map((member) => [member.id, member])),
    [users],
  );

  const isAdmin = can('admin');
  /*
   * Nobody may change their own role, so an admin who is the only one cannot
   * hand over by stepping down: the exit is somebody else's row, and nothing
   * on this screen would otherwise say so until they had already left. A
   * suspended admin cannot change anything and does not count. A list that has
   * not arrived is not a list of one.
   */
  const onlyAdmin =
    isAdmin &&
    !usersError &&
    byUid.get(profile?.id ?? '')?.role === 'admin' &&
    [...byUid.values()].filter((member) => member.active && member.role === 'admin').length === 1;
  /*
   * Core and up: the rank the invite card is offered to, and therefore the
   * rank whose screen has a second column to put it in.
   */
  const canInvite = can('core');

  /*
   * Read here rather than in the card that lists them, because ending
   * somebody's access stops the links they made and the sentence that asks
   * says which. Core and up only, which is who the rules answer.
   *
   * Three states, the same three the roster has: `null` while the first
   * snapshot is in flight, a string when the read failed, and `[]` only ever
   * from a snapshot that actually arrived. A failure that answered `[]` would
   * be a claim — a count badge reading `0` and an empty state saying everybody
   * invited had signed in, on a dropped connection, about access to a roster
   * of minors.
   */
  const [invitations, setInvitations] = useState<Invitation[] | null>(null);
  const [invitationsError, setInvitationsError] = useState<string | null>(null);
  useEffect(() => {
    if (!canInvite) return;
    return subscribeInvitations(setInvitations, (cause) => setInvitationsError(cause.message));
  }, [canInvite]);

  /* The kiosks for the same sentence, and only for whoever can be asked it. A
     failed read leaves null, which the sentence says rather than passing over. */
  const [devices, setDevices] = useState<KioskDevice[] | null>(null);
  useEffect(() => {
    if (!isAdmin) return;
    return subscribeKioskDevices(setDevices, () => setDevices(null));
  }, [isAdmin]);
  const consequence = useConsequence(byUid, invitations, devices);
  const { lists, dismissSkip } = useInvitationLists(invitations, users, usersError);

  const [pinned, setPinned] = useState<PinnedAdmins>({ status: 'loading', emails: NO_PINNED });
  /** Bumped by Retry, so a failed answer can be asked for again. */
  const [pinnedEpoch, setPinnedEpoch] = useState(0);

  /*
   * Which rows the deployment pins, read where the truth lives.
   *
   * Asked once when the screen draws, and never cached on a profile — a
   * deploy-time fact must not outlive the deploy on a document (see the file
   * comment). Admin-only on the server as well as here, and a core member's
   * read-only view has no controls to take off a row, so it never asks.
   *
   * A failure keeps its empty set: the rows keep their controls, the line at
   * the top of the card says what could not be checked, and a change to a
   * pinned admin made in the meantime reverts at their next sign-in — which
   * is the truth the line states.
   */
  useEffect(() => {
    if (!isAdmin) return;
    let cancelled = false;
    setPinned((current) =>
      current.status === 'loading' ? current : { ...current, status: 'loading' },
    );
    listPinnedAdmins()
      .then((response) => {
        if (cancelled) return;
        setPinned({
          status: 'ready',
          emails: new Set(response.data.emails.map(canonicalEmail)),
        });
      })
      .catch(() => {
        if (cancelled) return;
        setPinned({ status: 'failed', emails: NO_PINNED });
      });
    return () => {
      cancelled = true;
    };
  }, [isAdmin, pinnedEpoch]);

  /**
   * Ends access, or gives it back, and offers the way out of either.
   *
   * `setAccessActive` rather than a whole-profile write: the stamps it leaves —
   * `accessEndedAt`, `accessEndedBy`, `accessRestoredAt` — are the record a
   * safeguarding question is asked of, and a merged `upsertUser` would have
   * been this screen deciding to rewrite a document it only meant to flip one
   * field of.
   *
   * The Undo is not the arm step's twin. The arm step is for the press that has
   * not happened; this is for the one that just did, from the phone that did
   * it, and it writes the mirror stamp rather than erasing the first — a
   * suspension that vanishes when it is lifted leaves a record saying the
   * person was never suspended.
   */
  const applyAccess = async (member: UserProfile, active: boolean, undoing = false) => {
    if (!profile) return;
    setArmed(null);
    setBusyId(member.id);
    dropUndo(`access:${member.id}`);
    const name = member.displayName || member.email;
    try {
      await setAccessActive(member.id, active, profile.id);
      const toast = show(t(active ? 'accessRestored' : 'accessEnded', { name }), {
        tone: 'success',
        // One step back, not a chain of them: an Undo of an Undo is the press
        // the reader just made, and offering it again invites a loop.
        ...(undoing
          ? {}
          : {
              action: {
                label: tCommon('undo'),
                onPress: () => void applyAccess(member, !active, true),
              },
            }),
      });
      undoToasts.current.set(`access:${member.id}`, toast);
    } catch {
      show(t('saveChangeFailed'), { tone: 'error' });
    } finally {
      setBusyId(null);
    }
  };

  /*
   * A–Z, with the reader first.
   *
   * The list arrives in write order, which is no order a reader can use: to
   * find the counselor who left in June you had to read every row. Sorting by
   * name rather than by role or recency also means changing somebody's role
   * never slides their row out from under a pointer already travelling to it.
   */
  const ordered = users
    ? [...users].sort((a, b) => {
        if (a.id === profile?.id) return -1;
        if (b.id === profile?.id) return 1;
        return (a.displayName || a.email).localeCompare(b.displayName || b.email);
      })
    : null;

  /*
   * The working team, the people who have left, and the find field over both.
   *
   * Suspension is the only thing that moves a row into the fold, and it is a
   * fact about the front door rather than about the person — so the fold is a
   * second list of the same rows rather than a different kind of row: the
   * facts, the disclosure and the un-suspend live on it exactly as they do
   * above.
   *
   * The search runs over the name *and* the address, because the reader who
   * cannot remember how a name was spelled usually can remember the mailbox,
   * and `createSearchMatcher` forgives the four things anybody gets wrong
   * typing a name in a hurry. Each is asked separately, and of the address only
   * the part before the `@`: the domain is the same for half the team, so at
   * gracechurch.org "Grace" found everybody, and "Gail" — one slip from "gmail"
   * — found every volunteer on Gmail. A query that has an `@` in it is an
   * address, and is looked for as one.
   */
  const matcher = createSearchMatcher(query);
  const typed = query.trim().toLowerCase();
  const matches = (member: UserProfile) => {
    if (typed.includes('@')) {
      const email = member.email.toLowerCase();
      return email.includes(typed) || canonicalEmail(email) === canonicalEmail(typed);
    }
    return (
      matcher.matches(member.displayName ?? '') || matcher.matches(member.email.split('@')[0] ?? '')
    );
  };
  const working = ordered?.filter((member) => member.active && matches(member)) ?? null;
  const left = ordered?.filter((member) => !member.active && matches(member)) ?? [];

  /*
   * Open when there is nothing above it, and open on a match.
   *
   * Both halves are the same rule — a fold the reader cannot see past is a list
   * that has gone silent. The first is `LockedGatherings`'s: a section that
   * opens by itself precisely when the reader has chosen nothing. The second is
   * what makes the find field honest, since the name a director most often
   * searches for is the leaver's, and a search that returned nothing while the
   * answer sat folded underneath would be the screen lying.
   */
  const searching = query.trim().length > 0;
  const foldOpen =
    foldChosen || searching || (working !== null && working.length === 0);

  const columns = isAdmin ? COLUMNS_EDITABLE : COLUMNS_READ_ONLY;

  /*
   * A name typed over the groups is looked for in the one list that has
   * everybody in it, the people who have left included. Clearing it goes back.
   */
  const shown: Tab = searching ? 'everyone' : tab;

  /* ---- The tabs ---------------------------------------------------------- */

  const churchLeader = useChurchLeader();
  const { loading, streamErrors } = useData();
  /** Without the groups, everybody would be drawn as being in none of them. */
  const groupsError = usersError ?? streamErrors?.groups ?? null;
  const wide = useWideScreen();
  const wider = useWiderScreen();
  const groupIds = useGroupIds();
  /** The groups the reader could invite somebody into, at the role the form opens on. */
  const invitable = usePlacesToGive('counselor').groups;

  /** A question asked on a card goes with it, and is not there when it is opened again. */
  const disarmCard = useCallback(
    () => setArmed((current) => (current?.on === 'card' ? null : current)),
    [],
  );
  const openCard = useCallback(
    (next: OpenCard) => {
      // Pressed again, it closes.
      setCard((current) => (current?.anchor === next.anchor ? null : next));
      disarmCard();
    },
    [disarmCard],
  );
  /**
   * This card and no other. A save closes the card it was made on when it is
   * done, and by then somebody may have closed that one and opened the next.
   */
  const closeCard = (which: OpenCard) =>
    setCard((current) => (current === which ? null : current));
  const stopInviting = useCallback(() => setInviting(null), []);

  const showPerson = useCallback((id: string) => {
    setInviting(null);
    setQuery('');
    setTab('everyone');
    setGoingTo(id);
  }, []);
  useEffect(() => {
    if (!goingTo) return;
    // They may be one of the people who have left, whose list is folded away.
    if (byUid.get(goingTo)?.active === false) setFoldChosen(true);
    const row = document.getElementById(`row-${goingTo}`);
    row?.scrollIntoView?.({ block: 'center' });
    row?.focus({ preventScroll: true });
    setGoingTo(null);
  }, [goingTo, byUid]);

  /** The most they are anywhere. Where, and changing it, is in the panel below. */
  const roleTag = (member: UserProfile) =>
    member.role !== 'admin' && highestRole(member.memberOf) === null ? (
      <span className="text-xs text-warn-400">{t('noRole')}</span>
    ) : (
      <span className="text-xs text-ink-400">
        <RoleTag role={member.role} />
      </span>
    );

  const isPinned = (member: UserProfile) =>
    isAdmin && pinned.emails.has(canonicalEmail(member.email));

  const accessToggle = (member: UserProfile, on: Armed['on']) => (
    <AccessToggle
      id={`access-${on}-${member.id}`}
      checked={member.active}
      disabled={busyId === member.id}
      label={t('maySignIn', { name: member.displayName || member.email })}
      word={on === 'card' ? t('canSignIn') : tCommon('active')}
      onChange={(active) =>
        setArmed((current) =>
          current?.id === member.id && current.active === active && current.on === on
            ? null
            : { id: member.id, on, active },
        )
      }
    />
  );

  /*
   * The consequence, then the two presses — a lane of its own at every width,
   * because the sentence is the control here and a sentence that sets a
   * column's width is one nobody finishes reading.
   *
   * Only while the question is still open. The pinned lookup can answer after
   * the press, and another admin can end the access first; a confirm left
   * standing would write a change that reverts, or stamp a second ending over
   * the first.
   */
  const question = (member: UserProfile, on: Armed['on']) =>
    armed?.id === member.id && armed.on === on && armed.active !== member.active ? (
      <div className="w-full basis-full @2xl:col-span-full">
        <p role="alert" className="text-xs leading-snug text-ink-300">
          {consequence(member, armed.active)}
        </p>
        <div className="mt-1.5 flex flex-wrap items-center gap-2">
          {/* This button goes with the question, and the focus with it: hand it
              back to the switch that asked, or a keyboard reader forty rows
              down starts again from the top of the page. */}
          <Button
            variant="ghost"
            onClick={() => {
              setArmed(null);
              document.getElementById(`access-${on}-${member.id}`)?.focus();
            }}
          >
            {t('leaveItAsIs')}
          </Button>
          <Button
            variant={armed.active ? 'primary' : 'danger'}
            loading={busyId === member.id}
            onClick={() => void applyAccess(member, armed.active)}
          >
            {armed.active ? t('yesRestore') : t('yesEndAccess')}
          </Button>
        </div>
      </div>
    ) : null;

  /** The same switch on the person's card, or why there is none. */
  const cardAccess = (member: UserProfile): ReactNode => {
    if (!isAdmin) return null;
    if (isPinned(member) || member.id === profile?.id) {
      return (
        <p className="text-xs leading-snug text-ink-400">
          {isPinned(member) ? t('pinnedExplain') : t('otherAdminOnly')}
        </p>
      );
    }
    return (
      <div className="flex flex-col items-start gap-1">
        <span className="-ml-2">{accessToggle(member, 'card')}</span>
        {question(member, 'card')}
        {pinned.status === 'failed' && member.role === 'admin' ? (
          <p className="text-xs leading-snug text-warn-400">{t('pinnedNotLoaded')}</p>
        ) : null}
      </div>
    );
  };

  /**
   * One person's row, drawn the same in both lists.
   *
   * The fold below is the same rows under a different heading, not a different
   * kind of row: everything a leaver's row carries — the facts, the role, the
   * un-suspend — is what an active one carries, because the only difference
   * between the two lists is a boolean about the front door.
   */
  const memberRow = (member: UserProfile) => {
    const isSelf = member.id === profile?.id;
    const fixed = isPinned(member);
    // A row whose controls are an explanation rather than a
    // select and a toggle: the admin's own, and one the
    // deployment pins. Neither can be changed from here, and each
    // says by whom.
    const explained = isAdmin && (isSelf || fixed);
    const editable = isAdmin && !explained;
    const name = member.displayName || member.email;
    const anchor = `row-${member.id}`;

    /*
     * The name is the door, and the whole of it is the target. A 20px chevron
     * beside it would be in a lane that already holds the switch that ends
     * somebody's access, and the journey this opens is somebody on a phone in a
     * doorway.
     */
    const identity = (
      <button
        type="button"
        id={anchor}
        aria-haspopup="dialog"
        aria-expanded={card?.anchor === anchor}
        onClick={() => openCard({ kind: 'person', id: member.id, anchor })}
        className={cn(
          '-mx-2 flex min-h-11 min-w-0 items-center gap-2 rounded-xl px-2 text-left pointer-fine:min-h-9',
          card?.kind === 'person' && card.id === member.id
            ? 'bg-brand-500/15'
            : 'hover:bg-ink-800/60',
        )}
      >
        <Identity
          phrasing
          title={name}
          suffix={
            isSelf ? (
              <span className="shrink-0 text-xs font-normal text-ink-500">{t('you')}</span>
            ) : undefined
          }
          badge={!member.active ? <Badge tone="danger">{t('suspended')}</Badge> : undefined}
          meta={<span className="block truncate text-xs text-ink-400">{member.email}</span>}
        />
      </button>
    );

    {
      /* Never-signed-in is a fact, not a threshold, so it gets a
         badge; "11 days ago" does not, because nothing in the
         product says when a volunteer's silence is a problem. */
    }
    const recency = member.lastSeenAt ? (
      <p className="min-h-5 truncate text-xs text-ink-300">
        <span className="@2xl:hidden">{t('lastSeenPrefix')}</span>
        {time.relative(member.lastSeenAt)}
      </p>
    ) : (
      <p className="min-h-5 text-xs">
        <Badge tone="warn" className="-mx-1.5">
          {t('neverSignedIn')}
        </Badge>
      </p>
    );

    return (
      <li
        key={member.id}
        // Where "Show their row" on the invite form goes.
        id={`member-${member.id}`}
        className={cn(
          'flex scroll-mt-20 flex-col gap-2 px-4 py-3',
          // `flex-wrap` is what lets the panel and the armed sentence take a
          // line of their own in the tablet band, where the row is a flex row
          // rather than a grid and `basis-full` would otherwise sit in it.
          editable && 'sm:flex-row sm:flex-wrap sm:items-center sm:justify-between sm:gap-4',
          // The wash is what binds a 712px row together: the toggle
          // is 626px from the name it belongs to, and a click one
          // row high revokes the wrong adult's access.
          '@2xl:grid @2xl:items-center @2xl:gap-4 @2xl:py-2 @2xl:pointer-fine:hover:bg-ink-800/40',
          columns,
        )}
      >
        {/* `contents` promotes the identity block's children to grid
            items at width and leaves the phone's stack untouched. */}
        <div className="min-w-0 @2xl:contents">
          {identity}
          {editable ? (
            recency
          ) : (
            <div className="flex min-w-0 items-center justify-between gap-3 @2xl:contents">
              {recency}
              {/* Nothing at all for an explained row rather than
                  an empty cell: `contents` makes this a grid item,
                  and an empty one took column three and pushed the
                  role and its explanation onto a second line. */}
              {explained ? null : (
                <div className="flex shrink-0 items-center gap-1.5">
                  {roleTag(member)}
                </div>
              )}
            </div>
          )}
        </div>

        {editable ? (
          <div className="flex shrink-0 flex-wrap items-center justify-between gap-4 @2xl:contents">
            {roleTag(member)}

            {/* The toggle arms rather than writes, so it goes on reading the
                truth — `checked` is what the profile says, not what the press
                asked for — while the sentence and the confirming press sit in
                the lane below. A switch that flipped first would be a change
                that has already happened wearing a question's clothes. */}
            {accessToggle(member, 'row')}
          </div>
        ) : explained ? (
          <div className="flex flex-wrap items-center gap-1.5 @2xl:col-span-2 @2xl:flex-col @2xl:items-start @2xl:gap-0 @2xl:pl-3">
            {fixed ? (
              /* Pinned by the deployment: no select and no toggle,
                 because a change made here would revert at their
                 next sign-in, and a control that reverts is worse
                 than none. The role still reads — between a deploy
                 and the next sign-in it can be something other
                 than admin, and the row says what it is. */
              <>
                <span className="flex items-center gap-1.5">
                  <Badge
                    tone={member.role === 'counselor' || member.role === 'viewer' ? 'neutral' : 'brand'}
                    className="-ml-1.5"
                  >
                    {t(ROLE_LABEL[member.role])}
                  </Badge>
                  <Badge tone="neutral">{t('pinnedBadge')}</Badge>
                </span>
                <span className="text-xs text-ink-400">{t('pinnedExplain')}</span>
              </>
            ) : (
              /* Changing your own role is how an admin locks the
                 team out of user management entirely. */
              <>
                <Badge
                  tone={member.role === 'counselor' || member.role === 'viewer' ? 'neutral' : 'brand'}
                  className="-ml-1.5"
                >
                  {t(ROLE_LABEL[member.role])}
                </Badge>
                <span className="text-xs text-ink-400">
                  {t('otherAdminOnly')}
                </span>
              </>
            )}
          </div>
        ) : null}

        {editable ? question(member, 'row') : null}
      </li>
    );
  };

  const loose = (users ?? []).filter(
    (member) => member.active && !groupIds.some((group) => shownAs(member, group) !== null),
  );
  /*
   * Everything the Groups tab is made of, or a placeholder. The boxes, the
   * column beside them and how many go across all come from these reads
   * together, so drawing any one of them early is a page that moves twice.
   */
  const settled =
    users !== null && !loading && (!canInvite || invitations !== null || invitationsError !== null);
  /** What the column has had to say since the screen opened. It is not taken back. */
  const [aside, setAside] = useState({ loose: false, invited: false });
  const asideNow = {
    loose: aside.loose || (settled && loose.length > 0),
    invited: aside.invited || (lists !== null && lists.pending.length + lists.outstanding.length > 0),
  };
  if (asideNow.loose !== aside.loose || asideNow.invited !== aside.invited) setAside(asideNow);
  const beside = asideNow.loose || asideNow.invited;

  const cardPerson = card?.kind === 'person' ? byUid.get(card.id) : undefined;

  const find =
    ordered && ordered.length > FIND_FROM ? (
      /*
       * Only once there are enough people to lose somebody in: a search box
       * over five names costs a line of the first screen and answers nothing.
       */
      <TextField
        label={t('findLabel')}
        labelHidden
        type="search"
        inputMode="search"
        enterKeyHint="search"
        autoCapitalize="off"
        autoCorrect="off"
        spellCheck={false}
        placeholder={t('findPlaceholder')}
        value={query}
        onChange={(changed) => {
          setQuery(changed.target.value);
          setCard(null);
        }}
        onClear={() => setQuery('')}
      />
    ) : null;

  return (
    // What the open card is placed against, so that it scrolls with the page.
    <PageFrame className="relative">
      <header className="flex flex-col gap-3 lg:flex-row lg:items-start lg:justify-between lg:gap-6">
        <div className="min-w-0">
          <h1 className="text-xl font-bold text-ink-50">{t('title')}</h1>
          <p className="mt-0.5 max-w-2xl text-sm text-ink-400">
            {t('description')}{' '}
            {/* Reference, not instruction, so it is behind a press. */}
            <button
              type="button"
              aria-expanded={explaining}
              onClick={() => setExplaining(!explaining)}
              className="text-ink-300 underline underline-offset-4 hover:text-ink-100"
            >
              {t('howSummary')}
            </button>
          </p>
          {explaining ? (
            <p className="mt-2 max-w-2xl text-sm leading-snug text-ink-400">{t('howBody')}</p>
          ) : null}
          {onlyAdmin ? (
            <p className="mt-2 max-w-2xl text-sm text-warn-400">{t('onlyAdmin')}</p>
          ) : null}
        </div>
        <div className="flex shrink-0 flex-wrap items-center gap-2">
          {wide && find ? <div className="w-56">{find}</div> : null}
          {churchLeader ? (
            <Button
              id="new-group"
              variant="secondary"
              className="order-last lg:order-none"
              aria-haspopup="dialog"
              aria-expanded={card?.kind === 'new'}
              onClick={() => {
                setTab('groups');
                setQuery('');
                openCard({ kind: 'new', anchor: 'new-group' });
              }}
            >
              {tGroups('newGroup')}
            </Button>
          ) : null}
          {canInvite ? (
            <Button
              className="flex-1 lg:flex-none"
              aria-haspopup="dialog"
              onClick={() => setInviting(NOTHING_TICKED)}
            >
              {t('inviteSomeone')}
            </Button>
          ) : null}
        </div>
      </header>

      <TabBar
        label={t('tabsLabel')}
        options={[
          {
            id: 'groups',
            label: t('groupsLabel'),
            ...(settled ? { count: groupIds.length } : {}),
          },
          {
            id: 'everyone',
            label: t('tabEveryone'),
            ...(users ? { count: users.filter((member) => member.active).length } : {}),
          },
          ...(canInvite
            ? [
                {
                  id: 'invited',
                  label: t('statusInvited'),
                  // No number at all when the read failed: a stale count is a
                  // claim about who may be on their way to a roster of minors.
                  ...(lists && !invitationsError ? { count: lists.pending.length } : {}),
                },
              ]
            : []),
        ]}
        selected={shown}
        onSelect={(next) => {
          setTab(next as Tab);
          setQuery('');
          setCard(null);
        }}
      />

      {!wide ? find : null}

      {shown === 'groups' ? (
        groupsError ? (
          <ErrorBanner message={groupsError} />
        ) : !settled ? (
          <>
            <span role="status" className="sr-only">
              {t('loadingTeam')}
            </span>
            <div aria-hidden="true" className="grid gap-4 lg:grid-cols-2">
              <Card>
                <SkeletonRows count={3} />
              </Card>
              <Card>
                <SkeletonRows count={3} />
              </Card>
            </div>
          </>
        ) : (
          <div className="flex flex-col gap-4 lg:flex-row lg:items-start lg:gap-6">
            {beside ? (
              <aside
                aria-label={t('waitingLabel')}
                className="flex shrink-0 flex-col gap-4 lg:order-last lg:w-60"
              >
                {asideNow.loose ? (
                  <InNoGroup people={loose} open={card} onOpen={openCard} />
                ) : null}
                {asideNow.invited && lists ? (
                  <OnTheirWay lists={lists} wide={wide} onSeeAll={() => setTab('invited')} />
                ) : null}
              </aside>
            ) : null}
            <div className="min-w-0 flex-1">
              <GroupBoxes
                members={users ?? NOBODY}
                columns={!wide ? 1 : (wider ? 3 : 2) - (beside ? 1 : 0)}
                open={card}
                onOpen={openCard}
              />
            </div>
          </div>
        )
      ) : null}

      {shown === 'everyone' ? (
        <Card className="@container">
          <CardHeader
            title={t('membersTitle')}
            // What the card is listing, which while somebody is typing is not
            // the same as how many profiles exist: a count over a filter has to
            // be a promise about what is under it, or it is worse than none.
            // Whoever has left is counted on their own line below, as the tab
            // above does not count them either.
            count={ordered ? working?.length : undefined}
            // A core member is told the category exists rather than shown it:
            // `invitations` is get/list admin-only in the rules, so a count here
            // would be invented. Without the line, eleven profiles read as the
            // complete list of who can sign in, and four addresses already can.
            description={
              isAdmin ? t('membersDescriptionAdmin') : t('membersDescription')
            }
            descriptionClassName={isAdmin ? 'hidden lg:block' : 'text-sm text-ink-400'}
            columns={columns}
            columnLabel={t('columnLastSeen')}
          />

          {/* The failure, rendered as a failure: the roster below keeps every
              control, and this says which of them might not hold. Under the
              header rather than in place of the list, because the list is
              not what failed. */}
          {isAdmin && pinned.status === 'failed' ? (
            <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 border-b border-ink-800 px-4 py-2">
              <p role="status" className="text-xs text-warn-400">
                {t('pinnedNotLoaded')}
              </p>
              <Button
                variant="ghost"
                size="sm"
                className="-mr-2 ring-1 ring-ink-700"
                onClick={() => setPinnedEpoch((epoch) => epoch + 1)}
              >
                {t('retry')}
              </Button>
            </div>
          ) : null}

          {usersError ? (
            <div className="px-4 py-3">
              <ErrorBanner message={usersError} />
            </div>
          ) : !ordered ? (
            /* Pulsing bars are nothing to read, so they are hidden — and
               hidden, they are silence, which is exactly what an empty list
               also sounds like. The sentence beside them is the difference.
               `aria-hidden` on the wrapper rather than a prop on the shared
               component: whatever `SkeletonRows` does or does not announce for
               itself, this region announces once, and says which region. */
            <>
              <span role="status" className="sr-only">
                {t('loadingTeam')}
              </span>
              <div aria-hidden="true">
                <SkeletonRows count={3} />
              </div>
            </>
          ) : ordered.length === 0 ? (
            <EmptyState
              title={t('membersEmptyTitle')}
              description={t('membersEmptyBody')}
            />
          ) : (
            <>
              {working && working.length > 0 ? (
                <ul className="divide-y divide-ink-800">{working.map(memberRow)}</ul>
              ) : query.trim().length > 0 ? (
                /* A search that found nobody says so where the rows would have
                   been. The fold below opens itself on the same keystroke, so
                   this sentence is only ever the *whole* answer when the name
                   is on neither list. */
                <p className="px-4 py-6 text-center text-sm text-ink-400">
                  {t('noMatch', { query: query.trim() })}
                </p>
              ) : (
                /* Nothing at all when a ministry's whole roster has left: the
                   fold below is open, holds every row, and is the answer. A
                   sentence here would be the screen saying "nobody" over a list
                   of eleven people. */
                null
              )}

              {/*
                * The leavers, folded, in the app's "Not yours" idiom — the same
                * construction `LockedGatherings` uses on the chooser, down to
                * the caret being turned about the arrowhead's ink rather than
                * its em box, because `⌄` hangs low in its square and a plain
                * 180° flip visibly jumps when the section opens.
                *
                * There is no Delete here and there never will be. Deleting a
                * profile orphans the `checkedInBy` on every register that
                * person took — the attribution on a roster of minors — and
                * since nothing consumes an invitation, their next sign-in would
                * re-provision them from the stale one at whatever rank it
                * carries. The reason is on the screen's own disclosure rather
                * than in a tooltip nobody opens.
                */}
              {left.length > 0 ? (
                <section className="border-t border-ink-800 px-4">
                  <details
                    className="group"
                    open={foldOpen}
                    onToggle={(event) => {
                      /*
                       * `toggle` fires when a search opens the fold as well as
                       * when a press does. Only a press is a choice; taking
                       * both for one left every leaver on the screen after the
                       * search was cleared.
                       */
                      if (event.currentTarget.open !== foldOpen) {
                        setFoldChosen(event.currentTarget.open);
                      }
                    }}
                  >
                    <summary className="flex min-h-11 cursor-pointer list-none items-center justify-between rounded-lg text-xs font-semibold text-ink-400 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ink-500">
                      <span>{t('noLongerOnTeam', { count: left.length })}</span>
                      <span
                        aria-hidden
                        className="origin-[50%_69%] transition-transform group-open:rotate-180"
                      >
                        ⌄
                      </span>
                    </summary>
                    <ul className="-mx-4 divide-y divide-ink-800 border-t border-ink-800">
                      {left.map(memberRow)}
                    </ul>
                  </details>
                </section>
              ) : null}
            </>
          )}
        </Card>
      ) : null}

      {/* Always here, because the form opens over any tab and the link it makes
          is the only copy of it there will be. */}
      {canInvite ? (
        <InviteCard
          members={users}
          invitations={invitations}
          invitationsError={invitationsError}
          lists={lists}
          dismissSkip={dismissSkip}
          listed={shown === 'invited'}
          inviting={inviting}
          onInvitingDone={stopInviting}
          onShowPerson={showPerson}
        />
      ) : null}

      {card?.kind === 'person' && cardPerson ? (
        <BesideCard
          key={card.anchor}
          anchor={card.anchor}
          title={cardPerson.displayName || cardPerson.email}
          detail={`${cardPerson.email} · ${
            cardPerson.lastSeenAt
              ? t('seenWhen', { when: time.relative(cardPerson.lastSeenAt) })
              : t('neverSignedIn')
          }`}
          onClose={() => {
            closeCard(card);
            disarmCard();
          }}
        >
          <PersonPanel
            member={cardPerson}
            byUid={byUid}
            pinned={isPinned(cardPerson)}
            access={cardAccess(cardPerson)}
          />
        </BesideCard>
      ) : null}
      {card?.kind === 'add' ? (
        <AddToGroupCard
          key={card.anchor}
          id={card.id}
          anchor={card.anchor}
          members={users ?? NOBODY}
          onClose={() => closeCard(card)}
          {...(canInvite && invitable.some(({ key }) => key === card.id)
            ? {
                onInvite: () => {
                  setCard(null);
                  setInviting([card.id]);
                },
              }
            : {})}
        />
      ) : null}
      {card?.kind === 'manage' ? (
        <ManageGroupCard
          key={card.anchor}
          id={card.id}
          anchor={card.anchor}
          onClose={() => closeCard(card)}
        />
      ) : null}
      {card?.kind === 'new' ? (
        <NewGroupCard
          anchor={card.anchor}
          onClose={() => closeCard(card)}
          // Straight on to putting people in it, which is what it was made for.
          onMade={(id) =>
            setCard((current) =>
              current === card ? { kind: 'add', id, anchor: addAnchor(id) } : current,
            )
          }
        />
      ) : null}
    </PageFrame>
  );
}
