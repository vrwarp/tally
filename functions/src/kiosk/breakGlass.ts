/**
 * Break glass: the way past a permissions fault, for a kiosk with a queue in
 * front of it. Temporary, for the move to groups.
 *
 * A kiosk always asks the ordinary way first. When Tally refuses it on
 * permissions, it asks once more through here, and the retry is answered
 * without asking what the rules or the ordinary gate think. Every use is
 * written down, and every admin sees a red notice on every screen until they
 * say they have.
 *
 * What it does not ignore is who is asking. The session has to be one Tally
 * minted for a kiosk that somebody on the team approved, and a kiosk somebody
 * has retired stays retired: that is a decision, not a fault.
 *
 * It closes by itself. `config/kioskBreakGlass.until` is set to a day ahead by
 * the changeover to groups, and by an admin pressing the button. A kiosk that
 * is refused while it is closed is still written down, so the notice can say
 * so while there is time to open it.
 */
import { Timestamp } from 'firebase-admin/firestore';
import { PATHS, toDateOrNull, type FirestoreLike, type FunctionLogger } from '../firestore.js';
import { isDeviceId, kioskUid } from '../generated/kioskDevice.js';
import { kioskName } from '../generated/kioskName.js';

export const BREAK_GLASS_MS = 24 * 60 * 60_000;

/** What a kiosk can have been refused. The app has a phrase for each. */
export const BREAK_GLASS_USES = [
  'records',
  'register',
  'standing',
  'roster',
  'search',
  'gatherings',
  'registration',
  'allergies',
] as const;
export type BreakGlassUse = (typeof BREAK_GLASS_USES)[number];

export interface KioskSession {
  uid: string;
  token: Record<string, unknown>;
}

export type BreakGlassEntry =
  | { status: 'open'; uid: string; deviceId: string; approvedBy: string; boundChain: string | null }
  | { status: 'closed' | 'retired' | 'not-a-kiosk' };

/** The kiosk a session was minted for, or null when it was not minted for one. */
function deviceOf(session: KioskSession | undefined): string | null {
  const deviceId = session?.token.deviceId;
  return session?.token.kiosk === true && isDeviceId(deviceId) && session.uid === kioskUid(deviceId)
    ? deviceId
    : null;
}

/**
 * Whether this kiosk may go past a refusal, and the note that it asked.
 *
 * The note is best effort: a day when permissions are failing is the wrong day
 * for a log to be able to stop a check-in.
 */
export async function enterBreakGlass(
  db: FirestoreLike,
  session: KioskSession | undefined,
  use: BreakGlassUse,
  now: Date,
  logger: FunctionLogger,
): Promise<BreakGlassEntry> {
  const deviceId = deviceOf(session);
  if (deviceId === null) return { status: 'not-a-kiosk' };

  const [device, config] = await Promise.all([
    db.doc(`${PATHS.kioskDevices}/${deviceId}`).get(),
    db.doc(PATHS.kioskBreakGlass).get(),
  ]);
  const row = device.data() ?? {};
  if (row.retiredAt != null) return { status: 'retired' };

  const until = toDateOrNull(config.data()?.until);
  const open = until !== null && until.getTime() > now.getTime();
  const name = kioskName(row.name);
  logger.error(
    open
      ? 'BREAK GLASS: a kiosk was refused, and let through'
      : 'A kiosk was refused, and break glass is off',
    { deviceId, name, use },
  );
  try {
    const ref = db.doc(`${PATHS.kioskBreakGlassUses}/${deviceId}__${use}`);
    await db.runTransaction(async (tx) => {
      const count = (await tx.get(ref)).data()?.count;
      tx.set(ref, {
        deviceId,
        name,
        use,
        letThrough: open,
        count: (typeof count === 'number' ? count : 0) + 1,
        lastAt: Timestamp.fromDate(now),
      });
    });
  } catch (error) {
    logger.error('Could not write down a use of break glass', {
      deviceId,
      use,
      error: error instanceof Error ? error.message : String(error),
    });
  }

  // With no row at all there is no pairing to stand on once this has closed.
  if (!open) return { status: device.exists ? 'closed' : 'retired' };
  return {
    status: 'open',
    uid: session!.uid,
    deviceId,
    approvedBy: typeof row.approvedBy === 'string' ? row.approvedBy : '',
    boundChain: typeof row.boundChain === 'string' ? row.boundChain : null,
  };
}

/* -------------------------------------------------------------------------- */
/* What a kiosk otherwise asks Firestore for itself                            */
/* -------------------------------------------------------------------------- */

export type BreakGlassRequest =
  | { ask: 'standing'; report: Record<string, unknown> }
  | { ask: 'register'; eventId: string }
  | { ask: 'students' }
  | { ask: 'phones' | 'participation' | 'pulse' };

const USE_OF: Record<BreakGlassRequest['ask'], BreakGlassUse> = {
  standing: 'standing',
  register: 'register',
  students: 'roster',
  phones: 'search',
  participation: 'search',
  pulse: 'search',
};

export class BreakGlassInputError extends Error {}

export function parseBreakGlassRequest(data: unknown): BreakGlassRequest {
  const d = (typeof data === 'object' && data !== null ? data : {}) as Record<string, unknown>;
  switch (d.ask) {
    case 'standing':
      return {
        ask: 'standing',
        report: (typeof d.report === 'object' && d.report !== null
          ? d.report
          : {}) as Record<string, unknown>,
      };
    case 'register':
      if (typeof d.eventId !== 'string' || d.eventId.length === 0 || d.eventId.includes('/')) {
        throw new BreakGlassInputError('eventId is required.');
      }
      return { ask: 'register', eventId: d.eventId };
    case 'students':
    case 'phones':
    case 'participation':
    case 'pulse':
      return { ask: d.ask };
    default:
      throw new BreakGlassInputError('There is nothing here by that name.');
  }
}

/** The student fields the kiosk's roster is built from, and no others. */
const STUDENT_FIELDS = [
  'firstName',
  'lastName',
  'grade',
  'searchName',
  'pcoPersonId',
  'upstreamPersonId',
  'upstreamBackend',
] as const;

function text(value: unknown, max: number): string | null {
  return typeof value === 'string' && value.length > 0 ? value.slice(0, max) : null;
}

/** The report a kiosk makes to its own row, held to the fields it may write. */
function standingReport(report: Record<string, unknown>, now: Date): Record<string, unknown> {
  return {
    lastSeenAt: Timestamp.fromDate(now),
    boundTo: text(report.boundTo, 120),
    boundChain: text(report.boundChain, 200),
  };
}

export type BreakGlassAnswer =
  | { status: 'closed' | 'retired' | 'not-a-kiosk' }
  | { status: 'ok'; data: unknown };

export async function runBreakGlass(
  db: FirestoreLike,
  session: KioskSession | undefined,
  request: BreakGlassRequest,
  now: Date,
  logger: FunctionLogger,
): Promise<BreakGlassAnswer> {
  const entry = await enterBreakGlass(db, session, USE_OF[request.ask], now, logger);
  if (entry.status !== 'open') return { status: entry.status };

  switch (request.ask) {
    case 'standing': {
      const ref = db.doc(`${PATHS.kioskDevices}/${entry.deviceId}`);
      // Never made here: a row written by this would outlast the day it is for.
      if ((await ref.get()).exists) await ref.update(standingReport(request.report, now));
      return { status: 'ok', data: null };
    }
    case 'register': {
      const rows = await db.collection(`${PATHS.events}/${request.eventId}/attendance`).get();
      return {
        status: 'ok',
        data: rows.docs.map((row) => {
          const held = row.data() ?? {};
          return {
            id: row.id,
            arrivalId: typeof held.arrivalId === 'string' ? held.arrivalId : null,
            checkedOut: held.checkedOutAt != null,
          };
        }),
      };
    }
    case 'students': {
      const rows = await db.collection(PATHS.students).get();
      return {
        status: 'ok',
        data: rows.docs
          .filter((row) => row.data()?.status === 'active')
          .map((row) => {
            const held = row.data() ?? {};
            const kept = STUDENT_FIELDS.filter((field) => held[field] !== undefined);
            return { id: row.id, data: Object.fromEntries(kept.map((field) => [field, held[field]])) };
          }),
      };
    }
    default: {
      const held = (await db.doc(`kioskIndex/${request.ask}`).get()).data();
      if (!held) return { status: 'ok', data: null };
      return {
        status: 'ok',
        // A callable has no timestamps, so the one the kiosk reads goes as a number.
        data: { ...held, builtAt: toDateOrNull(held.builtAt)?.getTime() ?? null },
      };
    }
  }
}

/* -------------------------------------------------------------------------- */
/* An admin's side                                                             */
/* -------------------------------------------------------------------------- */

export type BreakGlassChange = 'open' | 'close' | 'seen';

export function isBreakGlassChange(value: unknown): value is BreakGlassChange {
  return value === 'open' || value === 'close' || value === 'seen';
}

/** Opens it for a day, closes it now, or says the notice has been read. */
export async function changeBreakGlass(
  db: FirestoreLike,
  change: BreakGlassChange,
  uid: string,
  now: Date,
): Promise<void> {
  const at = Timestamp.fromDate(now);
  await db.doc(PATHS.kioskBreakGlass).set(
    change === 'open'
      ? { until: Timestamp.fromMillis(now.getTime() + BREAK_GLASS_MS), changedBy: uid }
      : change === 'close'
        ? { until: at, changedBy: uid }
        : { seenAt: at, seenBy: uid },
    { merge: true },
  );
}
