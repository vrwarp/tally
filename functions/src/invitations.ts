/**
 * Invitations, and the two doors into Tally.
 *
 * An invitation used to be one thing: an address an admin typed, matched
 * exactly against whichever Google account the volunteer happened to pick,
 * with nothing sent to anybody. Two kinds now share the collection:
 *
 *   - **An address invitation**, keyed by `emailKey(email)` as before. The
 *     inviter knows which account the person will use — the church's Workspace
 *     address, usually — and `provisionAccess` finds it by address at sign-in.
 *   - **A link invitation**, keyed `link_<sha256(token)>`. The inviter knows
 *     the person but not their account, which is the ordinary case for a
 *     volunteer with a Gmail address they have never spelled out loud. Tally
 *     mints a token, keeps only its hash — as the document id, so a redemption
 *     is one `get()` at a known path rather than a scan of the collection —
 *     and hands the inviter a link to send or a QR to hold up.
 *
 * ## Why the id is the hash
 *
 * The token is a bearer credential: whoever holds it gets its role. So
 * the plaintext never touches Firestore, exactly as the kiosk's pairing secret
 * does not. Making the *id* the hash rather than a field means the redemption
 * path reads one document by name — no query, no index, and nothing an
 * unauthenticated caller can turn into a collection scan.
 *
 * The cost is that re-minting moves the row: **Extend** and **QR** write a new
 * document and delete the old one in a single batch, carrying `label`,
 * `gatherings`, `groups`, `invitedBy` and `invitedAt` across. That is the honest shape of
 * the act — the old token stops working the moment a new one exists — and the
 * row a person is looking at is identified by who it is for, not by its id.
 *
 * ## Whose link it is
 *
 * A link stands on whoever made the token now in circulation: `mintedBy`. That
 * is the inviter until an admin extends the link or shows its QR, and the admin
 * from then on, because theirs is the token that was sent. It opens only while
 * that person is on the team, it grants what they may grant, and it names them
 * to the newcomer. `invitedBy` never moves: it says whose idea the invitation
 * was, and who besides an admin may extend it or withdraw it.
 *
 * Suspending somebody therefore stops the links they sent, and stops nothing
 * else. It is checked each time a link is opened rather than written onto their
 * links at the moment of the suspension, so it holds however the access ended,
 * and restoring them brings back whatever has not run out. The same way round
 * as their gatherings, which survive a suspension too.
 *
 * ## What a link grants
 *
 * One role, in each group and on each gathering it names. Nobody hands out more
 * than they hold in that place, which is asked again when the link is used, and
 * only an admin's link makes an admin.
 *
 * Minting is for leaders: adding somebody to one gathering you work is not the
 * same act as granting sign-in to a ministry, which is why a counselor cannot.
 */
import { createHash, randomBytes } from 'node:crypto';
import { Timestamp } from 'firebase-admin/firestore';
import { PATHS, type DocumentSnapshotLike, type FirestoreLike } from './firestore.js';
import { canonicalEmail, type Role } from './pco/mapping.js';
import type { ProvisionAccessResult } from './access.js';
import {
  CHURCH_WIDE,
  chainOfPlace,
  eventPlace,
  higherRole,
  highestRoleIn,
  meets,
  roleIn,
  withPlace,
  type MemberOf,
  type PlaceRole,
} from './generated/eventAccess.js';
import { isPlace, placesOver, readStanding } from './membership.js';

/** How long a link a person is meant to *send* lives. */
export const LINK_LIFE_MS = 14 * 86_400_000;

/**
 * How long a QR lives.
 *
 * Its whole safety property is that both people are in the room: the code on
 * the screen is read by the phone in front of it, and a photograph of a screen
 * taken over somebody's shoulder is worth nothing ten minutes later.
 */
export const QR_LIFE_MS = 10 * 60_000;

/**
 * How many unredeemed links may exist at once.
 *
 * A cap rather than a rate limit, because the risk is not speed: it is a
 * season roll where somebody mints thirty links "to have them ready", half of
 * them are never sent, and the collection becomes thirty live credentials to
 * the children's roster that nobody is watching. Twenty is more than a
 * ministry needs in a week and small enough to read down.
 */
export const MAX_LIVE_LINKS = 20;

/** At most this many chains on one invitation — see `gatherings`. */
export const MAX_GATHERINGS = 20;

/** The label an inviter types: "Jo, nursery, Marie's daughter". */
export const MAX_LABEL_LENGTH = 80;

const LINK_PREFIX = 'link_';

export type InviteLife = 'link' | 'qr';

export interface InvitationRecord {
  kind?: string;
  email?: string;
  role?: string;
  label?: string;
  gatherings?: string[];
  /** Groups to put them in, `church-wide` among them. The role is theirs in each. */
  groups?: string[];
  invitedBy?: string;
  invitedAt?: Timestamp;
  /** Whoever made the token now in circulation. Read through `standsOn`. */
  mintedBy?: string;
  /** Whoever last invited the address. Absent on older rows. Read through `standsOn`. */
  sentBy?: string;
  tokenExpiresAt?: Timestamp;
  /** Whoever is joining on a link at this moment. See `redeemOnce`. */
  claimedBy?: string | null;
  claimedAt?: Timestamp | null;
  resolvedAt?: Timestamp;
  placed?: string[];
  skipped?: string[];
  placedGroups?: string[];
  skippedGroups?: string[];
  redeemedBy?: string;
  redeemedEmail?: string;
  redeemedName?: string | null;
}

/** One place an invitation puts somebody in, and what as. */
export interface Grant {
  place: string;
  role: PlaceRole;
}

/** What a redemption did with the places the invitation named. */
export interface Placement {
  placed: string[];
  skipped: string[];
  placedGroups: string[];
  skippedGroups: string[];
}

/* -------------------------------------------------------------------------- */
/* Tokens                                                                      */
/* -------------------------------------------------------------------------- */

/**
 * 128 bits, base64url.
 *
 * Twenty-two characters — short enough to sit in a text message and in a QR
 * that scans from across a lobby, and far past guessing: a link is public the
 * moment it is sent, so its only protection is that nobody can arrive at one
 * they were not given.
 */
export function mintToken(): string {
  return randomBytes(16).toString('base64url');
}

export function hashToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

/** The document a token redeems, addressed by name rather than by search. */
export function linkId(token: string): string {
  return `${LINK_PREFIX}${hashToken(token)}`;
}

/**
 * The whole shape, as the rules have it. A client may write an address
 * invitation under any other id, and one that merely starts with `link_` would
 * otherwise be counted, extended and handed out as though this server made it.
 */
export function isLinkId(id: string): boolean {
  return /^link_[0-9a-f]{64}$/.test(id);
}

/**
 * A token as it may appear in a URL, or null.
 *
 * Checked before anything is hashed, so a paste of a whole sentence or a path
 * of its own cannot become a document id.
 */
export function asToken(value: unknown): string | null {
  return typeof value === 'string' && /^[A-Za-z0-9_-]{16,64}$/.test(value) ? value : null;
}

/* -------------------------------------------------------------------------- */
/* Minting                                                                     */
/* -------------------------------------------------------------------------- */

export function sanitizeLabel(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim().slice(0, MAX_LABEL_LENGTH);
  return trimmed.length > 0 ? trimmed : null;
}

/**
 * A chain key, as a thing that will become a document path.
 *
 * Checked wherever one arrives from a document as well as from a caller: an
 * invitation's `gatherings` is written by a client under the rules, which can
 * say the array is short but not what is in it, and every reader here turns an
 * entry into `eventAccess/{key}`. A key carrying a slash would address a
 * different collection entirely.
 */
export function isChainKey(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= 200 &&
    !value.includes('/') &&
    value !== '.' &&
    value !== '..' &&
    // Firestore keeps these for itself, and throws on them.
    !/^__.*__$/.test(value)
  );
}

export function sanitizeGatherings(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return [...new Set(value.filter(isChainKey))].slice(0, MAX_GATHERINGS);
}

/** The groups on an invitation. Whether each still exists is asked when it is used. */
export function sanitizeGroups(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const ids = value.filter((id): id is string => isPlace(id) && chainOfPlace(id) === null);
  return [...new Set(ids)].slice(0, MAX_GATHERINGS);
}

/**
 * The uid a link stands on: whoever made the token now in circulation.
 *
 * Links minted before `mintedBy` was kept name only the inviter, and stand on
 * them. An address invitation is the same with `sentBy`: whoever last invited
 * that address, which is not always who invited it first.
 */
export function standsOn(record: InvitationRecord): string {
  const uid = record.mintedBy ?? record.sentBy ?? record.invitedBy;
  return typeof uid === 'string' ? uid : '';
}

/** Somebody's profile while they are on the team, and null once they are not. */
export async function onTheTeam(db: FirestoreLike, uid: string): Promise<Record<string, unknown> | null> {
  // An address invitation's `invitedBy` is written by a client, and one with a
  // slash in it throws: everybody's Create would fail on that one row.
  if (!uid || uid.includes('/')) return null;
  const snapshot = await db.doc(`${PATHS.users}/${uid}`).get();
  const profile = snapshot.exists ? (snapshot.data() ?? {}) : {};
  return profile.active === true ? profile : null;
}

/** Whether a link's fourteen days, or its ten minutes, are up. */
function hasRunOut(record: InvitationRecord, now: Date): boolean {
  const expiresAt = record.tokenExpiresAt;
  return expiresAt instanceof Timestamp && expiresAt.toMillis() <= now.getTime();
}

/**
 * How many links could still be redeemed right now.
 *
 * Expired ones are not counted, and that is the difference between a cap and a
 * trap: a season roll that mints twenty links in March and sends none of them
 * would otherwise block every invitation in April behind a message reading
 * "withdraw one", with twenty dead rows to withdraw. A link that can no longer
 * open anything is not holding a place, and neither is one whose maker has been
 * suspended since.
 */
export async function countLiveLinks(db: FirestoreLike, now: Date): Promise<number> {
  const snapshot = await db
    .collection(PATHS.invitations)
    .select('resolvedAt', 'tokenExpiresAt', 'mintedBy', 'invitedBy')
    .get();
  const makers = snapshot.docs
    .filter((entry) => isLinkId(entry.id))
    .map((entry) => (entry.data() ?? {}) as InvitationRecord)
    .filter((record) => record.resolvedAt == null && !hasRunOut(record, now))
    .map(standsOn);

  // One read for each person who sent any, not for each link.
  const people = [...new Set(makers)];
  const profiles = await Promise.all(people.map((uid) => onTheTeam(db, uid)));
  const here = new Set(people.filter((_, index) => profiles[index]));
  return makers.filter((uid) => here.has(uid)).length;
}

/**
 * Whether extending this link would put one more live credential out than the
 * cap allows.
 *
 * A link that still opens already holds its place, so re-minting it is always
 * free. One that has run out, or whose maker has been suspended, gave its place
 * up, and bringing it back takes another.
 */
export async function extendingExceedsCap(
  db: FirestoreLike,
  held: InvitationRecord,
  now: Date,
): Promise<boolean> {
  if (!hasRunOut(held, now) && (await onTheTeam(db, standsOn(held)))) return false;
  return (await countLiveLinks(db, now)) >= MAX_LIVE_LINKS;
}

/** The role a link document grants, read defensively: anything unknown is counselor. */
export function linkRole(value: unknown): Role {
  return value === 'viewer' || value === 'core' || value === 'admin' ? value : 'counselor';
}

export function lifeMs(life: InviteLife): number {
  return life === 'qr' ? QR_LIFE_MS : LINK_LIFE_MS;
}

/**
 * Mints a link, and answers the token exactly once.
 *
 * The token is never stored and never recoverable: an inviter who loses the
 * message they were about to send re-mints, which invalidates what they lost —
 * the only behaviour that is safe to offer, since Tally cannot tell "I lost it"
 * from "somebody else has it".
 */
export async function createLink(
  db: FirestoreLike,
  input: {
    invitedBy: string;
    label: string;
    gatherings: string[];
    groups?: string[];
    life: InviteLife;
    now: Date;
    /** Counselor when omitted. Whether the caller may grant it is checked before this. */
    role?: Role;
  },
): Promise<{ id: string; token: string; expiresAt: Date }> {
  const token = mintToken();
  const expiresAt = new Date(input.now.getTime() + lifeMs(input.life));
  const id = linkId(token);

  await db.doc(`${PATHS.invitations}/${id}`).set({
    kind: 'link',
    role: input.role ?? ('counselor' satisfies Role),
    label: input.label,
    gatherings: input.gatherings,
    groups: input.groups ?? [],
    invitedBy: input.invitedBy,
    invitedAt: Timestamp.fromDate(input.now),
    mintedBy: input.invitedBy,
    tokenExpiresAt: Timestamp.fromDate(expiresAt),
  });

  return { id, token, expiresAt };
}

/**
 * Re-mints an existing link: the same invitation, a new token, a new life.
 *
 * Both **Extend** and **QR** are this. A new document under the new hash and
 * the old one deleted, in one transaction, so there is never a moment when two
 * tokens open the same invitation and never one where the row has vanished. A
 * transaction rather than a batch because the row is read first: a second
 * Extend, a withdrawal or a redemption landing in between has to win, or this
 * would mint a second live token for it.
 */
export async function refreshLink(
  db: FirestoreLike,
  input: {
    id: string;
    /** Whoever pressed Extend or QR. The link stands on them from here on. */
    mintedBy: string;
    life: InviteLife;
    now: Date;
  },
): Promise<{ id: string; token: string; expiresAt: Date } | null> {
  if (!isLinkId(input.id)) return null;
  const ref = db.doc(`${PATHS.invitations}/${input.id}`);

  const token = mintToken();
  const expiresAt = new Date(input.now.getTime() + lifeMs(input.life));
  const id = linkId(token);

  const moved = await db.runTransaction(async (tx) => {
    const snapshot = await tx.get(ref);
    if (!snapshot.exists) return false;

    const held = (snapshot.data() ?? {}) as InvitationRecord;
    // A redeemed invitation is a record of what happened, not a credential to
    // reissue: whoever is being invited again is a new invitation.
    if (held.resolvedAt != null) return false;
    // Somebody is joining on it now. A new token would let a second person in.
    if (heldByAnother(held, '', input.now)) return false;

    tx.set(db.doc(`${PATHS.invitations}/${id}`), {
      kind: 'link',
      // Carried: extending a link is not deciding again what it grants.
      role: linkRole(held.role),
      label: held.label ?? '',
      gatherings: held.gatherings ?? [],
      groups: held.groups ?? [],
      invitedBy: held.invitedBy ?? '',
      // Carried, not restamped: the row says when this person was invited, and
      // extending a link is not inviting them again.
      invitedAt: held.invitedAt ?? Timestamp.fromDate(input.now),
      mintedBy: input.mintedBy,
      tokenExpiresAt: Timestamp.fromDate(expiresAt),
    });
    tx.delete(ref);
    return true;
  });

  return moved ? { id, token, expiresAt } : null;
}

/* -------------------------------------------------------------------------- */
/* Reading one                                                                 */
/* -------------------------------------------------------------------------- */

/**
 * What a token is worth. `stopped` is a link whose maker is no longer on the
 * team; one somebody pressed Withdraw on is gone, and answers `not-found`.
 */
export type LinkStatus = 'ok' | 'expired' | 'spent' | 'stopped' | 'not-found';

/**
 * What a link's own document says.
 *
 * Not yet whether it opens, which is why nothing here says `ok`: that takes the
 * profile of whoever it stands on as well. See `checkMaker`.
 */
export interface FoundLink {
  state: 'unused' | 'expired' | 'spent' | 'not-found';
  id: string;
  record: InvitationRecord | null;
}

export interface LinkLookup {
  status: LinkStatus;
  id: string;
  record: InvitationRecord | null;
  /** The profile of whoever the link stands on, while they are on the team. */
  maker: Record<string, unknown> | null;
}

/** The invitation a token names. One read, at a path the token itself gives. */
export async function findLink(db: FirestoreLike, token: string, now: Date): Promise<FoundLink> {
  const id = linkId(token);
  const snapshot = await db.doc(`${PATHS.invitations}/${id}`).get();
  if (!snapshot.exists) return { state: 'not-found', id, record: null };

  const record = (snapshot.data() ?? {}) as InvitationRecord;
  if (record.resolvedAt != null) return { state: 'spent', id, record };
  return { state: hasRunOut(record, now) ? 'expired' : 'unused', id, record };
}

/**
 * Whether a link opens, now that it has been found.
 *
 * A suspension outranks an expiry: both mean "ask for another", and only one of
 * them means "not from the person who sent you this". It does not outrank
 * `spent`, which is said to somebody who is already in.
 */
export async function checkMaker(db: FirestoreLike, found: FoundLink): Promise<LinkLookup> {
  const { id, record, state } = found;
  if (!record) return { status: 'not-found', id, record, maker: null };

  const maker = await onTheTeam(db, standsOn(record));
  if (state === 'spent') return { status: 'spent', id, record, maker };
  if (!maker) return { status: 'stopped', id, record, maker };
  return { status: state === 'unused' ? 'ok' : state, id, record, maker };
}

/**
 * The invitation a token opens, and whether it still opens it.
 *
 * `spent` and `expired` are told apart deliberately: they are different
 * sentences to the person holding the link — one of them means "you are
 * already in, sign in", and the other means "ask for another".
 */
export async function readLink(
  db: FirestoreLike,
  token: string,
  now: Date,
): Promise<LinkLookup> {
  return checkMaker(db, await findLink(db, token, now));
}

/* -------------------------------------------------------------------------- */
/* Spending one, once                                                          */
/* -------------------------------------------------------------------------- */

/**
 * How long one person's Join keeps a link from everybody else.
 *
 * Longer than the thirty seconds `redeemInvitation` may run, so a claim never
 * lapses under a redemption still in progress; and short, so a redemption that
 * died half-way does not hold the link for good.
 */
export const CLAIM_LIFE_MS = 60_000;

/** Whether somebody other than `uid` is joining on this link right now. */
function heldByAnother(record: InvitationRecord, uid: string, now: Date): boolean {
  return (
    typeof record.claimedBy === 'string' &&
    record.claimedBy !== uid &&
    record.claimedAt instanceof Timestamp &&
    now.getTime() - record.claimedAt.toMillis() < CLAIM_LIFE_MS
  );
}

export type RedeemResult = ProvisionAccessResult & { linkStatus: LinkStatus };

/**
 * Runs a redemption so that one link admits one person.
 *
 * The redemption writes a profile and several gatherings before it stamps the
 * invitation, so two phones pressing Join together would each find the link
 * unspent. The claim is taken first, in a transaction, and only its holder goes
 * on. Whoever comes second is told what they would be told a second later.
 *
 * The same person again is a different case: their first answer was lost on the
 * way back, and they are in. They get that answer again, not "already used".
 */
export async function redeemOnce(
  db: FirestoreLike,
  input: { token: unknown; uid: string; now: Date },
  redeem: () => Promise<RedeemResult>,
): Promise<RedeemResult> {
  const token = asToken(input.token);
  if (!token) return redeem();
  const ref = db.doc(`${PATHS.invitations}/${linkId(token)}`);

  const { state, record } = await db.runTransaction(async (tx) => {
    const snapshot = await tx.get(ref);
    const held = (snapshot.exists ? (snapshot.data() ?? {}) : {}) as InvitationRecord;
    if (!snapshot.exists) return { state: 'unclaimed' as const, record: held };
    if (held.resolvedAt != null) {
      const theirs = held.redeemedBy === input.uid;
      return { state: theirs ? ('theirs' as const) : ('unclaimed' as const), record: held };
    }
    if (heldByAnother(held, input.uid, input.now)) return { state: 'taken' as const, record: held };
    tx.set(
      ref,
      { claimedBy: input.uid, claimedAt: Timestamp.fromDate(input.now) },
      { merge: true },
    );
    return { state: 'claimed' as const, record: held };
  });

  if (state === 'taken') {
    return {
      status: 'not-on-roster',
      role: null,
      message: 'That invitation has already been used.',
      linkStatus: 'spent',
    };
  }
  if (state === 'theirs') {
    const answer = await answerAgain(db, input.uid, record);
    if (answer) return answer;
  }

  // A redemption that throws keeps its claim: the profile may already be
  // written, and the person holding it can try again at once.
  const result = await redeem();

  // Refused, so nothing was spent: a suspended volunteer who opened somebody
  // else's link has not used it up for them.
  if (state === 'claimed' && result.status !== 'granted') {
    await db.runTransaction(async (tx) => {
      const snapshot = await tx.get(ref);
      if (!snapshot.exists || (snapshot.data() ?? {}).claimedBy !== input.uid) return;
      tx.update(ref, { claimedBy: null, claimedAt: null });
    });
  }
  return result;
}

/** What a finished redemption said, for the person it admitted. Writes nothing. */
async function answerAgain(
  db: FirestoreLike,
  uid: string,
  record: InvitationRecord,
): Promise<RedeemResult | null> {
  const snapshot = await db.doc(`${PATHS.users}/${uid}`).get();
  const profile = snapshot.exists ? (snapshot.data() ?? {}) : {};
  // Suspended since: let the ordinary path say what it says about this link.
  if (profile.active !== true) return null;

  const placed = sanitizeGatherings(record.placed);
  const skipped = sanitizeGatherings(record.skipped);
  const placedGroups = sanitizeGroups(record.placedGroups);
  const skippedGroups = sanitizeGroups(record.skippedGroups);
  const [names, groups] = await Promise.all([
    resolveChainNames(db, [...placed, ...skipped]),
    resolveGroupNames(db, [...placedGroups, ...skippedGroups]),
  ]);
  const named = (key: string): GatheringName => names[key] ?? { title: key, oneOffAt: null };
  return {
    status: 'granted',
    role: linkRole(profile.role),
    message: 'Welcome to Tally.',
    linkStatus: 'ok',
    placed: placed.map(named),
    skipped: skipped.map(named),
    placedGroups: sayGroups(placedGroups, groups),
    skippedGroups: sayGroups(skippedGroups, groups),
  };
}

/* -------------------------------------------------------------------------- */
/* What an invitation is for                                                   */
/* -------------------------------------------------------------------------- */

/**
 * Works out what an invitation gives somebody, on top of what they hold.
 *
 * Re-checked at redemption rather than trusted from Tuesday: whoever the
 * invitation stands on must still be able to add people there, and what they
 * hand out is never more than what they hold there themselves by now.
 * Handing out access you no longer hold is the one way this could become an
 * escalation, so a leader taken out of Nursery crew in January is not still
 * seeding people into it in March through a link made before.
 */
export async function placeByInvitation(
  db: FirestoreLike,
  input: {
    invitedBy: string;
    /** Taken at its word, whoever wrote it. See `workOutInvitation`. */
    trusted?: boolean;
    role: PlaceRole;
    gatherings: readonly string[];
    groups: readonly string[];
  },
): Promise<{ grants: Grant[]; placement: Placement }> {
  const gatherings = sanitizeGatherings(input.gatherings);
  const groups = sanitizeGroups(input.groups);
  const inviter = input.invitedBy.includes('/') ? null : await onTheTeam(db, input.invitedBy || '');
  const standing = readStanding(inviter ?? undefined);

  const granted = async (place: string): Promise<PlaceRole | null> => {
    if (!standing.active && !input.trusted) return null;
    const group = chainOfPlace(place) === null && place !== CHURCH_WIDE;
    if (group && !(await db.doc(`${PATHS.groups}/${place}`).get()).exists) return null;
    const actor = standing.isAdmin || input.trusted
      ? 'core'
      : highestRoleIn(standing.memberOf, await placesOver(db, place));
    if (!meets(actor, 'counselor')) return null;
    return meets(actor, input.role) ? input.role : actor;
  };

  const [onGatherings, inGroups] = await Promise.all([
    Promise.all(gatherings.map((chain) => granted(eventPlace(chain)))),
    Promise.all(groups.map(granted)),
  ]);

  const grants: Grant[] = [];
  gatherings.forEach((chain, at) => {
    const role = onGatherings[at];
    if (role) grants.push({ place: eventPlace(chain), role });
  });
  groups.forEach((place, at) => {
    const role = inGroups[at];
    if (role) grants.push({ place, role });
  });
  return {
    grants,
    placement: {
      placed: gatherings.filter((_, at) => onGatherings[at]),
      skipped: gatherings.filter((_, at) => !onGatherings[at]),
      placedGroups: groups.filter((_, at) => inGroups[at]),
      skippedGroups: groups.filter((_, at) => !inGroups[at]),
    },
  };
}

/**
 * What somebody holds once `grants` are added to it. Nobody comes out with
 * less than they came with: a leader of a group who follows a counselor's link
 * into it still leads it.
 */
export function withGrants(held: MemberOf, grants: readonly Grant[]): MemberOf {
  return grants.reduce(
    (now, { place, role }) => withPlace(now, place, higherRole(roleIn(now, place), role)),
    held,
  );
}

/**
 * Groups as a screen is told of them: a name, or `church-wide`, which the
 * screen names itself. One deleted since is left out, not said as its id.
 */
export function sayGroups(
  ids: readonly string[],
  names: Readonly<Record<string, string>>,
): string[] {
  return ids.flatMap((id) => (id === CHURCH_WIDE ? [id] : (names[id] ?? [])));
}

/** Group ids as the names they go by. One that has been deleted has none. */
export async function resolveGroupNames(
  db: FirestoreLike,
  ids: readonly string[],
): Promise<Record<string, string>> {
  const names: Record<string, string> = {};
  await Promise.all(
    ids.map(async (id) => {
      // Named by the screen in the reader's own language; see `CHURCH_WIDE`.
      if (id === CHURCH_WIDE) return;
      const name = (await db.doc(`${PATHS.groups}/${id}`).get()).data()?.name;
      if (typeof name === 'string' && name.trim()) names[id] = name.trim();
    }),
  );
  return names;
}

/**
 * A gathering as the person being added to it would name it.
 *
 * `oneOffAt` is the difference between "you can work Sunday School" and "you
 * can work the retreat, on the 12th of September" — which is invisible to
 * whoever was added and permanent, so the screen has to say it. Epoch millis
 * rather than a formatted date, because the server has no idea what language
 * the person reads.
 */
export interface GatheringName {
  title: string;
  oneOffAt: number | null;
}

/**
 * Chain keys as the gatherings a person would name them.
 *
 * A chain key is a series id, a recurrence root's event id, or a one-off's own
 * id — `chainKey()` in `src/lib/materialize.ts` — so the title is under one of
 * two documents, and neither is guaranteed to exist. The key itself is the
 * last resort: an unnamed gathering on a grant screen is better than a blank.
 *
 * Only the third of those three is dated. A series and a recurrence root each
 * stand for every night the gathering ever runs; a one-off stands for one
 * evening, and saying which one is the whole point.
 */
export async function resolveChainNames(
  db: FirestoreLike,
  keys: readonly string[],
): Promise<Record<string, GatheringName>> {
  const names: Record<string, GatheringName> = {};
  const read = async (path: string): Promise<DocumentSnapshotLike | null> => {
    const snapshot = await db.doc(path).get();
    return snapshot.exists ? snapshot : null;
  };

  // Side by side, so a link naming twenty gatherings costs the person waiting
  // on it two round trips rather than forty.
  const wanted = [...new Set(keys.filter(isChainKey).slice(0, MAX_GATHERINGS))];
  const found = await Promise.all(
    wanted.map(
      async (key) =>
        (await read(`${PATHS.eventSeries}/${key}`)) ?? (await read(`${PATHS.events}/${key}`)),
    ),
  );

  for (const [index, key] of wanted.entries()) {
    const data = found[index]?.data() ?? {};
    const startAt = data.startAt;
    names[key] = {
      title: typeof data.title === 'string' && data.title.trim() ? data.title.trim() : key,
      oneOffAt:
        data.mode === 'oneoff' && startAt instanceof Timestamp ? startAt.toMillis() : null,
    };
  }
  return names;
}

/**
 * What a redemption writes onto the invitation it spent, in the same transaction
 * as the profile: either somebody is in and the row says so, or neither.
 *
 * The invitation stops being a credential and becomes the record: who arrived,
 * under which address, when, and what they were put on. The pending card reads
 * it back as **Arrived this week**, so the inviter meets the name of whoever
 * redeemed their link rather than having to go looking for it — and a skipped
 * placement sits there as an outstanding item until somebody resolves it.
 */
export function redemptionStamp(input: {
  uid: string;
  email: string;
  name: string | null;
  placement: Placement;
  now: Date;
}): Record<string, unknown> {
  return {
    resolvedAt: Timestamp.fromDate(input.now),
    redeemedBy: input.uid,
    redeemedEmail: input.email,
    redeemedName: input.name,
    ...input.placement,
  };
}

/* -------------------------------------------------------------------------- */
/* Asking to be added                                                          */
/* -------------------------------------------------------------------------- */

/** Mirrors `ACCESS_REQUEST_LIFE_MS` in `src/services/accessRequests.ts`. */
export const ACCESS_REQUEST_LIFE_MS = 7 * 86_400_000;

const ACCESS_REQUESTS = 'accessRequests';

/** Firestore's write batch tops out at 500. Same headroom as `eventDeletion`. */
const BATCH_LIMIT = 400;

/**
 * Sweeps asks nobody needs any longer.
 *
 * An ask is about tonight. A fortnight-old one is a claim nobody can act on
 * about a person whose situation has moved, and the rules deliberately refuse
 * every client delete — clearing *marks*, because the asker has to be able to
 * tell "nobody looked" from "somebody said no". That leaves the sweep to the
 * server, which is here: a week after it was made, an ask stops being anything
 * and goes.
 *
 * A row with no `askedAt` at all is left where it lies rather than guessed
 * about. Nothing writes one — the rules require the field — so its existence
 * would mean something has gone wrong, and deleting evidence of that is the
 * wrong reflex for a job that runs unattended at half past three.
 */
export async function sweepAccessRequests(
  db: FirestoreLike,
  now: Date,
): Promise<{ swept: string[] }> {
  const snapshot = await db.collection(ACCESS_REQUESTS).get();
  const swept: string[] = [];

  for (const entry of snapshot.docs) {
    const askedAt = (entry.data() ?? {}).askedAt;
    if (!(askedAt instanceof Timestamp)) continue;
    if (now.getTime() - askedAt.toMillis() < ACCESS_REQUEST_LIFE_MS) continue;
    swept.push(entry.id);
  }

  for (let index = 0; index < swept.length; index += BATCH_LIMIT) {
    const batch = db.batch();
    for (const id of swept.slice(index, index + BATCH_LIMIT)) {
      batch.delete(db.doc(`${ACCESS_REQUESTS}/${id}`));
    }
    await batch.commit();
  }

  return { swept };
}

/* -------------------------------------------------------------------------- */
/* Backfilling how people arrived                                              */
/* -------------------------------------------------------------------------- */

/**
 * Copies `invitedBy` onto profiles that predate the stamp.
 *
 * `provisionAccess` records who let somebody in on the sign-in that admitted
 * them, and never again — so everybody who already had a profile the day that
 * arrived has no such record. Their invitations usually survive: an invitation
 * is not consumed when it is used, and most of them are still in the
 * collection carrying the uid of whoever wrote them.
 *
 * Where none survives, nothing is written. The person page reads that as "Not
 * recorded (before <date>)", which is the honest answer to a safeguarding
 * question; inventing an inviter would be worse than the gap.
 *
 * Matched on the canonical address rather than the stored id, so a profile
 * whose Gmail spelling differs from the invitation's — dots, a `+tag`,
 * `googlemail.com` — still finds it. That mismatch is the reason the canonical
 * key exists at all.
 *
 * A link somebody followed when they already had a profile put them on a
 * gathering; it did not let them in, so it is not an answer here.
 */
export async function backfillInvitedBy(
  db: FirestoreLike,
  options: { apply: boolean },
): Promise<{ stamped: Array<{ uid: string; invitedBy: string }>; unrecorded: string[] }> {
  const invitations = await db.collection(PATHS.invitations).get();
  const byAddress = new Map<string, InvitationRecord[]>();
  for (const entry of invitations.docs) {
    const record = (entry.data() ?? {}) as InvitationRecord;
    const address = record.email ?? record.redeemedEmail;
    if (typeof address !== 'string' || typeof record.invitedBy !== 'string') continue;
    if (!record.invitedBy) continue;
    const key = canonicalEmail(address);
    byAddress.set(key, [...(byAddress.get(key) ?? []), record]);
  }

  const users = await db.collection(PATHS.users).get();
  const stamped: Array<{ uid: string; invitedBy: string }> = [];
  const unrecorded: string[] = [];

  for (const entry of users.docs) {
    const profile = entry.data() ?? {};
    if (profile.invitedBy != null) continue;

    const email = typeof profile.email === 'string' ? profile.email : '';
    const candidates = email ? (byAddress.get(canonicalEmail(email)) ?? []) : [];
    const invitedBy = candidates.filter(
      (record) =>
        !(
          record.redeemedBy === entry.id &&
          record.resolvedAt instanceof Timestamp &&
          profile.createdAt instanceof Timestamp &&
          record.resolvedAt.toMillis() > profile.createdAt.toMillis()
        ),
    ).at(-1)?.invitedBy;
    if (!invitedBy) {
      unrecorded.push(entry.id);
      continue;
    }

    stamped.push({ uid: entry.id, invitedBy });
    if (options.apply) {
      await db.doc(`${PATHS.users}/${entry.id}`).set({ invitedBy }, { merge: true });
    }
  }

  return { stamped, unrecorded };
}

