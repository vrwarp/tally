/**
 * Every Firestore path in Tally, in one place.
 *
 * Collection layout:
 *
 *   users/{uid}                              counselor & core team profiles
 *   invitations/{emailKey}                   who an admin has said may sign in
 *   eventSeries/{seriesId}                   recurring templates (friday, sunday)
 *   students/{studentId}                     what Tally owns about a person
 *   upstreamEdits/{editId}                   a profile edit on its way upstream
 *   events/{eventId}                         a single dated gathering
 *   events/{eventId}/attendance/{studentId}  who showed up
 *   events/{eventId}/rsvps/{studentId}       who said they were coming (one-offs)
 *   skippedNights/{chainKey}                 the nights of a repeat chain nobody came to
 *   eventAccess/{chainKey}                   which groups are on a gathering
 *   groups/{groupId}                         a named list of people
 *   kioskDevices/{deviceId}                  a paired lobby kiosk and its standing
 *   kioskParkedRecords/{recordId}            kiosk records no retry can land, awaiting review
 *   kioskPresence/{chainKey}                 when each kiosk bound to a chain was last heard from
 *   accessRequests/{chainKey}__{uid}         an ask to be put on a gathering
 *   transitions/{chainKey}__{studentId}      a gathering no longer expecting a student
 *   config/settings                          tunable thresholds
 *   config/planningCenter                    the non-secret Planning Center settings
 *   config/attendees32                       the Attendees (attendees32) counterpart
 *   config/backends                          cross-backend settings
 *   config/kioskBreakGlass                   until when a refused kiosk may go past the refusal
 *   kioskBreakGlassUses/{deviceId}__{use}    what each kiosk was refused
 *
 * Attendance and RSVP documents are keyed by student id on purpose: it makes
 * concurrent check-in from multiple counselor devices idempotent (PRD 4.1).
 *
 * `students` is the roster itself: a document exists for everyone somebody put
 * on it, and that document *is* the membership. What it does not hold is who
 * they are — for a student Planning Center knows, the name and grade are read
 * live through a callable (see src/services/roster.ts) and stored nowhere.
 *
 * Both memberships used to be Planning Center Lists. A List is generated from
 * filter rules, so neither "these teenagers" nor "these adults may sign in" was
 * expressible without inventing a custom field on every person in the church.
 * `students` and `invitations` are those two decisions, kept where they are
 * made.
 *
 * A student id is `pco_{planningCenterId}` for somebody Planning Center knows,
 * and a generated Firestore id for a visitor Tally created. That is what lets
 * an attendance record written at the door still resolve to a person on a
 * device that has never seen a `students` document for them.
 */

export const COLLECTIONS = {
  users: 'users',
  invitations: 'invitations',
  eventSeries: 'eventSeries',
  students: 'students',
  events: 'events',
  config: 'config',
  /**
   * Documents only the functions read or write — the print server's bearer
   * token today. No rule lets any client at this collection; the path is here
   * so the rules tests can prove that. See functions/src/kiosk/printServer.ts.
   */
  private: 'private',
  /**
   * One document per repeat chain, recording the nights nobody came to.
   *
   * Top-level rather than under `events` because it answers about a chain, not
   * about an instance — and because the whole point is reading one document
   * instead of one per night.
   */
  skippedNights: 'skippedNights',
  /**
   * Profile edits on their way to a people backend.
   *
   * Top level rather than under `students` because the question it exists to
   * answer is "which edits need somebody", asked by a leader who does not know
   * which of four hundred students it was. That is one small live query here and
   * a collection group over four hundred parents anywhere else.
   *
   * The set is genuinely small: everything in flight, plus unresolved failures,
   * plus a few minutes of freshly-landed ones. A ministry that has never had a
   * failure subscribes to a handful of documents.
   */
  upstreamEdits: 'upstreamEdits',
  /** Which groups are on one gathering, keyed by `chainKey`. None listed is Church-wide only. */
  eventAccess: 'eventAccess',
  /** Named lists of people. Who is in one is on their profiles, as `memberOf`. */
  groups: 'groups',
  /**
   * One document per paired lobby kiosk, and the kiosk's standing: who approved
   * its pairing and when, when it last reported in, what it is bound to, and
   * whether somebody has retired it. The pairing half is written by the server
   * at claim time; the kiosk itself only ever updates its own liveness and
   * binding; core and up read it and may mark it retired. Never deleted — the
   * row is the provenance of every morning that kiosk recorded. See
   * `src/lib/kioskDevice.ts`.
   */
  kioskDevices: 'kioskDevices',
  /**
   * The lobby kiosk's records that no retry can land — a frozen child, a
   * deleted gathering, a pickup whose arrival never came — one card per child,
   * kind and gathering, waiting for the core team on Review. Written by
   * `landKioskRecords` and settled by `settleParkedKioskRecord`, both on the
   * server; a settled card is kept, with who decided. See
   * docs/kiosk-offline-recovery.md §5.
   */
  kioskParkedRecords: 'kioskParkedRecords',
  /** What each kiosk was refused on permissions. See functions/src/kiosk/breakGlass.ts. */
  kioskBreakGlassUses: 'kioskBreakGlassUses',
  /**
   * One document per chain: when each kiosk bound to it was last heard from,
   * and what it is called. A one-way copy of the device rows, which are
   * core-only, so a counselor's register can say a kiosk is out of touch.
   * Written only by the `onKioskDeviceWritten` trigger.
   */
  kioskPresence: 'kioskPresence',
  /**
   * One document per (chain, member) pair: somebody is asking to be put on a
   * gathering they are not on.
   *
   * Deliberately not a workflow. Nothing is notified, nothing waits on it, and
   * nobody is obliged to answer — a counselor who presses it still walks over
   * and asks out loud, and the ask only makes their name one tap instead of a
   * search. See `docs/team-access.md`. Rows live seven days.
   */
  accessRequests: 'accessRequests',
  /**
   * One document per (chain, student) pair: this gathering no longer expects
   * this student, and why. The aging-out record — see docs/aging-out.md.
   *
   * Keyed `{chainKey}__{studentId}` so a repeat of the act addresses the same
   * document instead of stacking a second claim — the idempotency argument
   * attendance makes. Top-level and flat because its primary reader, the
   * dashboard's pooled "not seen anywhere" derivation, needs every student's
   * releases across every chain in one small query.
   */
  transitions: 'transitions',
  /** Subcollection names. */
  attendance: 'attendance',
  rsvps: 'rsvps',
} as const;

/**
 * The document id a transition lives at.
 *
 * Deterministic from the pair, which is the whole mechanism: two leaders
 * releasing the same student from the same gathering address one document, and
 * the second write replaces rather than duplicates. `__` cannot appear in a
 * series slug or a Firestore auto-id, and the fields are authoritative anyway —
 * nothing ever parses this id back apart.
 */
export function transitionId(chainKey: string, studentId: string): string {
  return `${chainKey}__${studentId}`;
}

/**
 * Where an ask to be added lives. The same construction as `transitionId`, and
 * for the same reason: one document per pair, so pressing twice addresses the
 * row that already exists rather than stacking a second claim.
 */
export function accessRequestId(chainKey: string, uid: string): string {
  return `${chainKey}__${uid}`;
}

export const SETTINGS_DOC_ID = 'settings';

/**
 * Where the core team's Planning Center settings live.
 *
 * Mirrored in `functions/src/firestore.ts`, which reads it on every callable,
 * and in firestore.rules. The credentials are *not* here — they stay in Secret
 * Manager, which is why this document can be written from a browser at all.
 */
export const PCO_CONFIG_DOC_ID = 'planningCenter';

/** The Attendees (attendees32) counterpart — same ownership, same posture. */
export const A32_CONFIG_DOC_ID = 'attendees32';

/** Cross-backend settings: which backend receives students Tally creates. */
export const BACKENDS_CONFIG_DOC_ID = 'backends';

/**
 * The print server's address, written by `setPrintServer` and read by the
 * core team on Settings. Its token is `private/printServer`, which no client
 * reads. Mirrored in `functions/src/firestore.ts`.
 */
export const PRINT_SERVER_DOC_ID = 'printServer';

export const paths = {
  users: () => COLLECTIONS.users,
  user: (uid: string) => `${COLLECTIONS.users}/${uid}`,

  invitations: () => COLLECTIONS.invitations,
  /** Keyed by `emailKey`, because an invitation predates the uid it grants. */
  invitation: (key: string) => `${COLLECTIONS.invitations}/${key}`,

  eventSeries: () => COLLECTIONS.eventSeries,
  series: (seriesId: string) => `${COLLECTIONS.eventSeries}/${seriesId}`,

  students: () => COLLECTIONS.students,
  student: (studentId: string) => `${COLLECTIONS.students}/${studentId}`,

  events: () => COLLECTIONS.events,
  event: (eventId: string) => `${COLLECTIONS.events}/${eventId}`,

  skippedNights: (chainKey: string) => `${COLLECTIONS.skippedNights}/${chainKey}`,

  upstreamEdits: () => COLLECTIONS.upstreamEdits,
  upstreamEdit: (editId: string) => `${COLLECTIONS.upstreamEdits}/${editId}`,

  eventAccessCollection: () => COLLECTIONS.eventAccess,
  eventAccess: (chainKey: string) => `${COLLECTIONS.eventAccess}/${chainKey}`,

  groups: () => COLLECTIONS.groups,
  group: (groupId: string) => `${COLLECTIONS.groups}/${groupId}`,

  kioskDevicesCollection: () => COLLECTIONS.kioskDevices,
  kioskDevice: (deviceId: string) => `${COLLECTIONS.kioskDevices}/${deviceId}`,

  kioskParkedRecordsCollection: () => COLLECTIONS.kioskParkedRecords,
  kioskBreakGlass: () => `${COLLECTIONS.config}/kioskBreakGlass`,
  kioskBreakGlassUsesCollection: () => COLLECTIONS.kioskBreakGlassUses,
  kioskParkedRecord: (recordId: string) => `${COLLECTIONS.kioskParkedRecords}/${recordId}`,

  kioskPresence: (chainKey: string) => `${COLLECTIONS.kioskPresence}/${chainKey}`,

  accessRequestsCollection: () => COLLECTIONS.accessRequests,
  accessRequest: (chainKey: string, uid: string) =>
    `${COLLECTIONS.accessRequests}/${accessRequestId(chainKey, uid)}`,

  transitionsCollection: () => COLLECTIONS.transitions,
  transition: (chainKey: string, studentId: string) =>
    `${COLLECTIONS.transitions}/${transitionId(chainKey, studentId)}`,

  attendanceCollection: (eventId: string) =>
    `${COLLECTIONS.events}/${eventId}/${COLLECTIONS.attendance}`,
  attendance: (eventId: string, studentId: string) =>
    `${COLLECTIONS.events}/${eventId}/${COLLECTIONS.attendance}/${studentId}`,

  rsvpCollection: (eventId: string) => `${COLLECTIONS.events}/${eventId}/${COLLECTIONS.rsvps}`,
  rsvp: (eventId: string, studentId: string) =>
    `${COLLECTIONS.events}/${eventId}/${COLLECTIONS.rsvps}/${studentId}`,

  settings: () => `${COLLECTIONS.config}/${SETTINGS_DOC_ID}`,
  planningCenter: () => `${COLLECTIONS.config}/${PCO_CONFIG_DOC_ID}`,
  attendees32: () => `${COLLECTIONS.config}/${A32_CONFIG_DOC_ID}`,
  backends: () => `${COLLECTIONS.config}/${BACKENDS_CONFIG_DOC_ID}`,
  printServer: () => `${COLLECTIONS.config}/${PRINT_SERVER_DOC_ID}`,
  printServerSecret: () => `${COLLECTIONS.private}/${PRINT_SERVER_DOC_ID}`,
} as const;

/** Well-known recurring series ids, seeded by `scripts/seed.ts`. */
export const SERIES_IDS = {
  fridayFellowship: 'friday-fellowship',
  sundaySchool: 'sunday-school',
} as const;
