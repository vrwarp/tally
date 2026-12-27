/**
 * Pairing a kiosk with a staff member's identity.
 *
 * A kiosk is a browser on a shelf: nobody signs in to Google on it, and nothing
 * about the device itself is trusted. What makes its check-ins legitimate is a
 * staff member standing next to it saying "this screen is mine" — so pairing is
 * an approval performed from a session that is already signed in, and the kiosk
 * ends up holding a custom-token session for *that* staff member's uid (with a
 * `kiosk: true` claim so the rules can narrow what the shelf may do). Every
 * check-in the kiosk writes is attributed to the person who approved it, which
 * is the same attribution a tap on their own phone would carry.
 *
 * The handshake, in three unauthenticated-to-authenticated steps:
 *
 *   1. The kiosk calls `startKioskPairing` (no auth) and receives a short code
 *      to put on screen and a secret it keeps to itself.
 *   2. A staff member types the code into the main app, which calls
 *      `approveKioskPairing` under their real session.
 *   3. The kiosk, polling `claimKioskToken` with its code *and secret*, receives
 *      a custom token minted for the approver's uid and signs in with it.
 *
 * The secret is the half the shoulder-surfer never sees: the code is public by
 * design (it is on a screen in a lobby), so approval alone must not be enough
 * to collect the token — only the device that started the pairing holds the
 * secret, and only its hash is ever stored. Claiming is deliberately
 * *idempotent* while the pairing lives: a kiosk whose claim response is lost to
 * a wifi blip retries the same call, and refusing the retry would brick the
 * pairing at its very last step. Re-minting to the secret's holder is harmless;
 * the pairing document expires either way. The retry must come from the device
 * that claimed first: one approval stands up one kiosk, and a staging link lives
 * an hour in a management console.
 *
 * Nothing here is written by a browser. The documents live under
 * `kioskPairings/{code}`, which the security rules deny to every client — these
 * callables and the Admin SDK are the only readers and writers.
 */
import { createHash, randomBytes } from 'node:crypto';
import { Timestamp } from 'firebase-admin/firestore';
import type { FirestoreLike } from '../firestore.js';
import { PATHS, toDateOrNull } from '../firestore.js';
import { kioskName } from '../generated/kioskName.js';

export const PAIRING_COLLECTION = 'kioskPairings';

/**
 * No I/L/O/0/1 — the code is read off one screen and typed into another, and
 * those five are the characters people mistake for each other while doing it.
 */
export const CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
export const CODE_LENGTH = 6;

/** How long a pairing may sit unapproved or unclaimed. */
export const PAIRING_TTL_MS = 10 * 60_000;

/**
 * How long a *staging link* lives — longer, because of what happens in between.
 *
 * The ordinary pairing is a code on a screen with somebody standing at it, and
 * ten minutes is generous. A link is minted in an office and then has to
 * survive a factory reset, a setup wizard, joining the church wifi and Android
 * fetching a device policy controller, which is twenty unhurried minutes before
 * the kiosk first loads. An hour covers that with room to be interrupted, and
 * is still short enough that a link left in somebody's notes is stale by the
 * afternoon. Minting another costs one press.
 */
export const PAIRING_LINK_TTL_MS = 60 * 60_000;

/**
 * The most kiosks allowed to be waiting for an approval at once, and,
 * separately, the most links allowed to be waiting for a tablet. The ministry
 * owns a handful of kiosks; twenty codes at once is not a busy night, it is
 * somebody's script hammering an unauthenticated endpoint.
 *
 * Two counts because only one of the endpoints is open to strangers. Sharing
 * one let anybody who reloaded `/kiosk` twenty times stop a leader making a
 * link, and let a morning of setting tablets up stop the lobby getting a code.
 */
export const MAX_LIVE_PAIRINGS = 20;

export function hashSecret(secret: string): string {
  return createHash('sha256').update(secret, 'utf8').digest('hex');
}

function randomCode(): string {
  const bytes = randomBytes(CODE_LENGTH);
  let code = '';
  for (let i = 0; i < CODE_LENGTH; i += 1) {
    code += CODE_ALPHABET[bytes[i] % CODE_ALPHABET.length];
  }
  return code;
}

/** Codes arrive typed by hand; case and stray spaces are not the user's problem. */
export function normalizeCode(raw: string): string {
  return raw.trim().toUpperCase().replace(/\s+/g, '');
}

function isAlreadyExists(error: unknown): boolean {
  const code = (error as { code?: unknown } | null)?.code;
  return code === 6 || code === 'already-exists' || code === 'ALREADY_EXISTS';
}

interface PairingDocView {
  secretHash: string;
  status: 'pending' | 'approved';
  /** Minted by a leader for a tablet, as against shown by a kiosk for a leader. */
  link: boolean;
  approvedBy: string | null;
  /** What the approver called the kiosk, if anything — see `kioskName`. */
  deviceName: string | null;
  expiresAt: Date | null;
  claimedAt: Date | null;
  /** The device the first claim came from — the only one a retry may come from. */
  claimedBy: string | null;
}

function readPairing(data: Record<string, unknown>): PairingDocView {
  return {
    secretHash: typeof data.secretHash === 'string' ? data.secretHash : '',
    status: data.status === 'approved' ? 'approved' : 'pending',
    link: data.link === true,
    approvedBy: typeof data.approvedBy === 'string' ? data.approvedBy : null,
    deviceName: kioskName(data.deviceName),
    expiresAt: toDateOrNull(data.expiresAt),
    claimedAt: toDateOrNull(data.claimedAt),
    claimedBy: typeof data.claimedBy === 'string' ? data.claimedBy : null,
  };
}

function isExpired(pairing: PairingDocView, now: Date): boolean {
  return pairing.expiresAt === null || pairing.expiresAt.getTime() <= now.getTime();
}

export interface StartPairingResult {
  code: string;
  secret: string;
  expiresInSeconds: number;
}

/**
 * Opens a pairing and returns what the kiosk needs: the code for the screen and
 * the secret for its pocket.
 *
 * Every call also sweeps expired documents. This is the collection's only
 * garbage collector — cheap because what strangers can add to the collection is
 * bounded by `MAX_LIVE_PAIRINGS`, and placed here because starting a pairing is the one
 * moment the collection is guaranteed to have somebody's attention.
 *
 * Returns `'busy'` when the cap for this kind of pairing is reached, which the
 * callable turns into a resource-exhausted refusal. For a code, the cap is the
 * rate limit for an endpoint that anyone on the internet may call. One a kiosk
 * has collected is kept to its end, so that a lost answer can be asked for
 * again, but nothing is waiting on it and it holds no place.
 */
export async function startPairing(
  db: FirestoreLike,
  now: Date,
  /**
   * When set, the pairing is born approved by this uid and lives for
   * `PAIRING_LINK_TTL_MS` — the staging-link case, where there is no screen to
   * read a code off and no volunteer to type it. Everything else is identical,
   * deliberately: the link path is the ordinary handshake entered at its last
   * step, not a second way in with its own rules.
   */
  approvedBy: string | null = null,
  /** The name the approver gave the kiosk, carried to its device row at the claim. */
  deviceName: string | null = null,
): Promise<StartPairingResult | 'busy'> {
  const snapshot = await db.collection(PAIRING_COLLECTION).get();

  const expired = snapshot.docs.filter((doc) => isExpired(readPairing(doc.data() ?? {}), now));
  // Together, because the kiosk shows no code until the last of them is gone.
  await Promise.all(expired.map((doc) => db.doc(`${PAIRING_COLLECTION}/${doc.id}`).delete()));
  const link = approvedBy !== null;
  const waiting = snapshot.docs
    .map((doc) => readPairing(doc.data() ?? {}))
    .filter((one) => !isExpired(one, now) && one.claimedAt === null && one.link === link);
  if (waiting.length >= MAX_LIVE_PAIRINGS) return 'busy';

  const secret = randomBytes(16).toString('hex');
  const ttl = link ? PAIRING_LINK_TTL_MS : PAIRING_TTL_MS;
  const expiresAt = new Date(now.getTime() + ttl);

  // `create()` is the collision check: the odds of two live pairings drawing
  // the same six characters are astronomical, but astronomical is not zero and
  // the retry costs one line.
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const code = randomCode();
    try {
      await db.doc(`${PAIRING_COLLECTION}/${code}`).create({
        secretHash: hashSecret(secret),
        status: approvedBy === null ? 'pending' : 'approved',
        link,
        createdAt: Timestamp.fromDate(now),
        expiresAt: Timestamp.fromDate(expiresAt),
        approvedBy,
        approvedAt: approvedBy === null ? null : Timestamp.fromDate(now),
        deviceName: approvedBy === null ? null : kioskName(deviceName),
        claimedAt: null,
        claimedBy: null,
      });
      return { code, secret, expiresInSeconds: Math.floor(ttl / 1000) };
    } catch (error) {
      if (!isAlreadyExists(error)) throw error;
    }
  }
  // Five collisions in a 30^6 space means the collection is full of something
  // other than honest pairings.
  return 'busy';
}

export type ApprovePairingStatus = 'approved' | 'not-found' | 'expired';

/**
 * A staff member vouching for the code on the shelf. `uid` is the session that
 * typed it — the identity the kiosk will inherit.
 *
 * Approving twice is fine and the second approver wins; the interesting
 * outcomes are the two refusals, which the screen shows as sentences. A name
 * given with the approval goes to the kiosk's row when it claims; a second
 * approval without one leaves the first approver's.
 *
 * All of that ends at the claim. From then on no kiosk is showing the code, so
 * somebody else typing it is told so, rather than that they let a kiosk in —
 * and the pairing goes on saying who really did. The approver's own second tap
 * is still a yes.
 */
export async function approvePairing(
  db: FirestoreLike,
  rawCode: string,
  uid: string,
  now: Date,
  deviceName: string | null = null,
): Promise<ApprovePairingStatus> {
  const code = normalizeCode(rawCode);
  if (code.length !== CODE_LENGTH) return 'not-found';

  const ref = db.doc(`${PAIRING_COLLECTION}/${code}`);
  const name = kioskName(deviceName);
  return db.runTransaction(async (tx): Promise<ApprovePairingStatus> => {
    const snapshot = await tx.get(ref);
    if (!snapshot.exists) return 'not-found';

    const pairing = readPairing(snapshot.data() ?? {});
    if (isExpired(pairing, now)) return 'expired';
    if (pairing.claimedAt !== null) return pairing.approvedBy === uid ? 'approved' : 'not-found';

    tx.set(
      ref,
      {
        status: 'approved',
        approvedBy: uid,
        approvedAt: Timestamp.fromDate(now),
        ...(name === null ? {} : { deviceName: name }),
      },
      { merge: true },
    );
    return 'approved';
  });
}

export type ClaimPairingResult =
  | { status: 'pending' | 'not-found' | 'expired' }
  | { status: 'ready'; uid: string; deviceName: string | null; claimedAt: Date };

/**
 * The kiosk collecting its identity. Returns the uid to mint a token for —
 * minting itself stays in the callable, next to the Admin SDK.
 *
 * A wrong secret answers `not-found` rather than anything more specific:
 * distinguishing "no such code" from "right code, wrong secret" only helps
 * somebody probing codes they saw on a screen. A pairing another device has
 * already collected answers the same, and that kiosk shows a code of its own.
 *
 * The approver has to be able to approve still, at the first claim. A staging
 * link waits up to an hour, and one whose maker has been suspended since is a
 * way back in: it opens the roster on whatever browser they open it in. It
 * answers `expired`. Once claimed, the kiosk stands on its own row and nothing
 * about the approver is read again (docs/team-access.md, P11).
 *
 * In a transaction, so two tablets staged with one link cannot both be first.
 */
export async function claimPairing(
  db: FirestoreLike,
  rawCode: string,
  secret: string,
  deviceId: string,
  now: Date,
): Promise<ClaimPairingResult> {
  const code = normalizeCode(rawCode);
  if (code.length !== CODE_LENGTH) return { status: 'not-found' };

  const ref = db.doc(`${PAIRING_COLLECTION}/${code}`);
  return db.runTransaction(async (tx): Promise<ClaimPairingResult> => {
    const snapshot = await tx.get(ref);
    if (!snapshot.exists) return { status: 'not-found' };

    const pairing = readPairing(snapshot.data() ?? {});
    if (pairing.secretHash !== hashSecret(secret)) return { status: 'not-found' };
    if (isExpired(pairing, now)) return { status: 'expired' };
    if (pairing.status !== 'approved' || !pairing.approvedBy) return { status: 'pending' };
    if (pairing.claimedBy !== null && pairing.claimedBy !== deviceId) {
      return { status: 'not-found' };
    }

    // First successful claim is worth remembering; later ones are retries.
    if (pairing.claimedAt === null) {
      const approver = (await tx.get(db.doc(`${PATHS.users}/${pairing.approvedBy}`))).data();
      // `requireWriter`'s test, which the approval passed when it was given.
      if (approver?.active !== true || !['counselor', 'core', 'admin'].includes(String(approver.role))) {
        return { status: 'expired' };
      }
      tx.set(ref, { claimedAt: Timestamp.fromDate(now), claimedBy: deviceId }, { merge: true });
    }
    return {
      status: 'ready',
      uid: pairing.approvedBy,
      deviceName: pairing.deviceName,
      claimedAt: pairing.claimedAt ?? now,
    };
  });
}
