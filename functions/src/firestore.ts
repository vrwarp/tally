/**
 * The narrow Firestore surface the Cloud Functions actually use.
 *
 * Typing against structural interfaces rather than `Firestore` is what lets the
 * tests drive whole handlers with a small in-memory double instead of an
 * emulator. It is also a useful ceiling: everything the server is allowed to do
 * to the database is visible in forty lines.
 */
import type { Firestore } from 'firebase-admin/firestore';
import { Timestamp } from 'firebase-admin/firestore';

export interface DocumentSnapshotLike {
  readonly id: string;
  readonly exists: boolean;
  data(): Record<string, unknown> | undefined;
}

export interface DocumentRefLike {
  readonly id: string;
  /** Full collection-qualified path; a batched write carries nothing else. */
  readonly path: string;
  get(): Promise<DocumentSnapshotLike>;
  /**
   * Write only if the document does not exist; rejects with `ALREADY_EXISTS`
   * otherwise. The admin SDK does this atomically, which is what lets the
   * occurrence job write a derived id without a transaction and without ever
   * overwriting a gathering somebody has already moved.
   */
  create(data: Record<string, unknown>): Promise<unknown>;
  set(data: Record<string, unknown>, options?: { merge?: boolean }): Promise<unknown>;
  update(data: Record<string, unknown>): Promise<unknown>;
  /**
   * Removes the document. Subcollections are *not* removed with it, which is
   * why anything deleting an event has to satisfy itself first that no
   * attendance hangs off it — see `pruneMaterializedOccurrences`.
   */
  delete(): Promise<unknown>;
}

export interface QuerySnapshotLike {
  readonly docs: DocumentSnapshotLike[];
}

export interface CollectionRefLike {
  doc(id?: string): DocumentRefLike;
  get(): Promise<QuerySnapshotLike>;
  /**
   * The same documents carrying only the named fields, or — with none named —
   * nothing but their ids. A narrower read, never a different set of rows.
   */
  select(...fields: string[]): { get(): Promise<QuerySnapshotLike> };
}

export interface WriteBatchLike {
  set(ref: DocumentRefLike, data: Record<string, unknown>, options?: { merge?: boolean }): unknown;
  update(ref: DocumentRefLike, data: Record<string, unknown>): unknown;
  /**
   * Same blind spot as `DocumentRefLike.delete`: subcollections are left where
   * they are. Removing a gathering therefore means enumerating its attendance
   * first — see `eventDeletion.ts`.
   */
  delete(ref: DocumentRefLike): unknown;
  commit(): Promise<unknown>;
}

/**
 * A read-then-write that nothing else can interleave with.
 *
 * Only what a record landing from the kiosk needs: read the arrival, the child
 * and the gathering, decide, and write — so that two devices landing the same
 * child at once, or a counselor tapping them in the same second, cannot both
 * believe they were first. Reads must all come before writes, as the admin SDK
 * requires.
 */
export interface TransactionLike {
  get(ref: DocumentRefLike): Promise<DocumentSnapshotLike>;
  set(ref: DocumentRefLike, data: Record<string, unknown>, options?: { merge?: boolean }): unknown;
  update(ref: DocumentRefLike, data: Record<string, unknown>): unknown;
  delete(ref: DocumentRefLike): unknown;
}

export interface FirestoreLike {
  collection(path: string): CollectionRefLike;
  doc(path: string): DocumentRefLike;
  batch(): WriteBatchLike;
  runTransaction<T>(update: (transaction: TransactionLike) => Promise<T>): Promise<T>;
}

/**
 * The single place that asserts the admin SDK satisfies the narrow surface
 * above. Keeping it here means the entry points read as ordinary code instead
 * of sprinkling casts through every handler.
 */
export function asFirestoreLike(db: Firestore): FirestoreLike {
  return db as unknown as FirestoreLike;
}

/* -------------------------------------------------------------------------- */
/* Paths — mirrored from src/lib/paths.ts                                      */
/* -------------------------------------------------------------------------- */

export const PATHS = {
  students: 'students',
  users: 'users',
  /**
   * Who an admin has said may sign in, keyed by `emailKey`.
   *
   * The allowlist has to be keyed by address rather than by uid, because it is
   * written before the person has ever signed in and a uid does not exist until
   * they do. Once they have, `users/{uid}` is the live authorisation and this is
   * only the record of how they got in.
   */
  invitations: 'invitations',
  /**
   * One document per paired lobby kiosk: which uid it is signed in as, and
   * when it last reported in. Written by `claimKioskToken`; see kiosk/devices.ts.
   */
  kioskDevices: 'kioskDevices',
  /**
   * When each kiosk bound to a chain was last heard from, copied one way from
   * `kioskDevices` for the counselors on that chain. See kiosk/presence.ts.
   */
  kioskPresence: 'kioskPresence',
  /** Until when a refused kiosk may go past the refusal, and what it was refused. See kiosk/breakGlass.ts. */
  kioskBreakGlass: 'config/kioskBreakGlass',
  kioskBreakGlassUses: 'kioskBreakGlassUses',
  /** Records no retry can land, waiting for a person. See kiosk/landing.ts. */
  kioskParkedRecords: 'kioskParkedRecords',
  /** Connection health for the Settings screen. Written only by functions. */
  pcoStatus: 'config/pcoStatus',
  /**
   * The non-secret half of the Planning Center configuration, owned by the core
   * team from Settings. Absent on a fresh install, where the deploy-time params
   * are the whole story. Read here, never written — the app writes it directly
   * under the security rules.
   */
  pcoConfig: 'config/planningCenter',
  /** The Attendees (attendees32) counterpart, same ownership and posture. */
  a32Config: 'config/attendees32',
  /** Cross-backend settings: which backend receives students Tally creates. */
  backendsConfig: 'config/backends',
  /**
   * The print server's address, which the Settings screen shows the core team.
   * Written only by `setPrintServer`; see kiosk/printServer.ts.
   */
  printServerConfig: 'config/printServer',
  /**
   * The print server's bearer token. No rule lets any client read this
   * collection: the kiosk is handed the token by `getKioskEvents`, over its own
   * authenticated call, and nothing else ever sees it.
   */
  printServerSecret: 'private/printServer',
  /** Gatherings, and the two other collections an invitation's placement reads. */
  events: 'events',
  eventSeries: 'eventSeries',
  /** Which groups are on one gathering, keyed by chain. Read through `groupsOf`. */
  eventAccess: 'eventAccess',
  /** Named lists of people. Who is in one is on their profiles; see membership.ts. */
  groups: 'groups',
} as const;

/** Accepts an admin `Timestamp`, a `Date` or epoch millis — whatever a test double stored. */
export function toDateOrNull(value: unknown): Date | null {
  if (value instanceof Date) return value;
  if (value instanceof Timestamp) return value.toDate();
  if (typeof value === 'number' && Number.isFinite(value)) return new Date(value);
  if (
    typeof value === 'object' &&
    value !== null &&
    typeof (value as { toDate?: unknown }).toDate === 'function'
  ) {
    return (value as { toDate: () => Date }).toDate();
  }
  return null;
}

/* -------------------------------------------------------------------------- */
/* Logging                                                                     */
/* -------------------------------------------------------------------------- */

export interface FunctionLogger {
  info(message: string, meta?: unknown): void;
  warn(message: string, meta?: unknown): void;
  error(message: string, meta?: unknown): void;
}

export const SILENT_LOGGER: FunctionLogger = {
  info: () => {},
  warn: () => {},
  error: () => {},
};
