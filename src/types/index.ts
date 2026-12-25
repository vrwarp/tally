/**
 * Tally domain model.
 *
 * This module is the single shared contract between the Firestore layer
 * (`src/services`), the live-data hooks (`src/hooks`) and every feature screen.
 *
 * Convention: types suffixed with `Doc` are the *stored* Firestore shapes and
 * use `Timestamp`. The un-suffixed types are the *hydrated* application shapes:
 * they carry a document `id` and use native `Date`. Converters in
 * `src/services/converters.ts` translate between the two, so no component ever
 * has to think about `Timestamp`.
 */
import type { Timestamp } from 'firebase/firestore';
import { parseStudentId, type BackendId } from '@/lib/backendIds';
import type { GatheringGrades } from '@/lib/gatheringGrades';
import type { KioskTheme } from '@/lib/kioskTheme';
import type { LabelTemplate } from '@/lib/labelTemplate';

/* -------------------------------------------------------------------------- */
/* Primitives                                                                  */
/* -------------------------------------------------------------------------- */

/**
 * Pre-K through 12th grade: `-1` is Pre-K, `0` is kindergarten.
 *
 * Wider than the default 6–12 band, because a nursery, a children's ministry
 * and a youth group are the same app with different bands — and which band a
 * church actually reads is configuration (`minGrade`/`maxGrade`), not this
 * type. Widening here only decides what Tally can *represent*; an existing
 * deployment's band stays 6–12 until somebody changes it in Settings.
 *
 * **`-1` is not Tally's invention.** It is what Planning Center itself holds
 * for a pre-schooler — its own profile screen renders `grade: -1` as "Pre-K",
 * beside their name and in their household — so the number pushed back into
 * `grade` upstream, and into an Attendees `infos.fixed.grade`, is the number
 * those systems already use. This type used to stop at kindergarten and call
 * anything below it null, on the reasoning that a negative would be a lie in
 * somebody else's database. It was the opposite: a real Pre-K child arrived as
 * `-1`, Tally could not hold it, and the kiosk printed "-1th grade" beside a
 * four-year-old's name — then had their check-in refused outright, because the
 * database's own rule stopped at zero.
 *
 * Below Pre-K there is still no grade: an infant in the nursery has none, and
 * neither does an adult on a hand-picked roster. That is `null`, and every slot
 * that shows a grade knows how to say so.
 */
export type Grade = -1 | 0 | 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9 | 10 | 11 | 12;

/**
 * Pre-K, by name. The number is Planning Center's, and it is negative, which is
 * exactly the shape of thing that should not be spelled out at a comparison
 * three files away from the reason.
 */
/* Stryker disable next-line all: static — see docs/mutation-testing.md. */
export const PRE_K = -1 satisfies Grade;

export const GRADES: readonly Grade[] = [-1, 0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12] as const;

export function isGrade(value: unknown): value is Grade {
  // Stryker disable next-line ConditionalExpression: `includes` compares with
  // `===`, so nothing that is not a number is in `GRADES` and the `typeof`
  // refuses nothing it would let through. It is here for the narrowing.
  return typeof value === 'number' && GRADES.includes(value as Grade);
}

/**
 * The grade in a value that may not hold one — and `null` for anything that is
 * not a grade Tally can represent.
 *
 * For the boundaries where a number arrives from somewhere Tally does not own:
 * a backend's own field, a cached row written by an older build, a document
 * some earlier sync wrote. Out of range is *no grade* rather than the nearest
 * one, for the reason `Grade` gives: the alternative is printing a number
 * nobody claims beside a child's name, which is how "-1th grade" reached a
 * lobby screen before Pre-K was something Tally could hold.
 */
export function asGrade(value: unknown): Grade | null {
  return isGrade(value) ? value : null;
}

export type StudentStatus = 'active' | 'inactive';

/**
 * `viewer`     — read-only. Sees what core sees, bar Review and Settings, and
 *                changes nothing. The pastor, the elder, the board member.
 * `counselor`  — check-in only. The door volunteer.
 * `core`       — counselor plus dashboard, roster editing, event/RSVP management.
 * `admin`      — core plus user management (granting roles).
 */
export type Role = 'viewer' | 'counselor' | 'core' | 'admin';

/**
 * What each role may *do*. A viewer is below the door volunteer here, because
 * ticking a child in is a write and a viewer makes none; what a viewer may
 * *see* is `seesAsRole`, which is the one place the ladder bends.
 */
/* Stryker disable next-line all: static — see docs/mutation-testing.md. */
export const ROLE_RANK: Record<Role, number> = { viewer: 0, counselor: 1, core: 2, admin: 3 };

/** True when `role` meets or exceeds `required` — may do what `required` may do. */
export function roleAtLeast(role: Role | null | undefined, required: Role): boolean {
  // Stryker disable next-line ConditionalExpression: nobody has a rank of
  // `undefined`, and `undefined >= n` is already false, so the guard refuses
  // nothing the comparison would let through. It is here so the lookup is typed.
  if (!role) return false;
  return ROLE_RANK[role] >= ROLE_RANK[required];
}

/**
 * True when `role` may *see* what `required` sees.
 *
 * The same as `roleAtLeast` for everybody but a viewer, who sees every screen
 * a core member sees and none of an admin's. The screens a viewer opens still
 * draw no control that writes — that is `roleAtLeast` at the control — and the
 * rules refuse the write regardless.
 */
export function seesAsRole(role: Role | null | undefined, required: Role): boolean {
  if (role === 'viewer') return required !== 'admin';
  return roleAtLeast(role, required);
}

/** A stored role, or `null` for anything that is not one. */
export function asRole(value: unknown): Role | null {
  return value === 'viewer' || value === 'counselor' || value === 'core' || value === 'admin'
    ? value
    : null;
}

/* -------------------------------------------------------------------------- */
/* Users (counselors & core team)                                              */
/* -------------------------------------------------------------------------- */

export interface UserProfileDoc {
  email: string;
  displayName: string | null;
  role: Role;
  active: boolean;
  createdAt: Timestamp;
  lastSeenAt: Timestamp | null;
  /** The Planning Center person this counselor was matched to, by email. */
  pcoPersonId: string | null;

  /* ---- How access began and ended --------------------------------------- */
  /**
   * Who let this person in, stamped by `provisionAccess` when it resolves an
   * invitation or a link — or the literal `'deployment'` for an address pinned
   * in `TALLY_ADMIN_EMAILS`, which nobody invited because nobody could have.
   *
   * With `createdAt`, `accessEndedAt` and `accessEndedBy` this is the narrow
   * safeguarding fact a children's director asked for: **when access was
   * granted, by whom, and when it ended.** Deliberately nothing more — Tally
   * records no per-gathering membership history, and the person page says so
   * rather than letting a reader assume otherwise.
   *
   * Absent for everybody who already had a profile when the stamp arrived. A
   * one-off backfill copies it from surviving invitations; where none survives
   * the page reads "Not recorded (before <date>)" rather than inventing one.
   */
  invitedBy?: string | null;
  /**
   * Who made the link they came in on, where that was not the inviter: an
   * invitation somebody else has since extended opens on that person's word,
   * and the inviter may have left the team by then.
   */
  extendedBy?: string | null;
  accessEndedAt?: Timestamp | null;
  accessEndedBy?: string | null;
  /** Set when somebody is let back in. Kept beside the ending, not instead of it. */
  accessRestoredAt?: Timestamp | null;
}

export interface UserProfile
  extends Omit<UserProfileDoc, 'createdAt' | 'lastSeenAt' | 'accessEndedAt' | 'accessRestoredAt'> {
  /** Firebase Auth uid. */
  id: string;
  createdAt: Date;
  lastSeenAt: Date | null;
  accessEndedAt: Date | null;
  accessRestoredAt: Date | null;
}

/* -------------------------------------------------------------------------- */
/* Invitations — who may sign in at all                                        */
/* -------------------------------------------------------------------------- */

/**
 * An admin saying "this Google address may sign in, as this".
 *
 * Keyed by `emailKey` rather than by uid, because it is written before the
 * person has ever signed in and there is no uid until they do. Once they have,
 * `users/{uid}` is the live authorisation and this is only the record of how
 * they got in — which is why deleting an invitation does not evict anybody.
 *
 * This replaced a Planning Center List. A List is generated from filter rules,
 * so "these particular twelve adults" was only expressible by inventing a
 * custom field on every person in the church — an access decision living in a
 * system edited by a different set of people from the ones who should be
 * making it.
 *
 * There is no `active` flag. There was one, and it could only ever have refused
 * a *first* sign-in — after that the profile decides — so on the Team screen it
 * was a switch labelled "may sign in" that did nothing on most of the rows it
 * appeared on. An address that should not arrive is withdrawn instead.
 * Documents written before the removal may still carry the field; nothing reads
 * it, and `inviteToTally` deletes it from any document it rewrites.
 */
export interface InvitationDoc {
  /**
   * The address as typed, for display. The document id is its `emailKey`.
   *
   * Absent on a **link** invitation, which is the whole reason links exist:
   * nobody knew which Google account the person would use. The address is
   * written on it as `redeemedEmail` when somebody arrives.
   */
  email?: string;
  role: Role;
  invitedAt: Timestamp;
  invitedBy: string | null;
  /** Free text, for "Wednesday night volunteer" and the like. */
  note?: string;

  /* ---- Links ------------------------------------------------------------ */
  /**
   * `'link'` for an invitation redeemed by a token rather than by address;
   * absent for the address kind, which is what every invitation used to be.
   * The document id of a link is `link_<sha256(token)>` — see
   * `functions/src/invitations.ts`; the token itself is never stored.
   */
  kind?: 'link';
  /**
   * Who the link is for, in the inviter's own words: "Jo, nursery, Marie's
   * daughter". Required when minting one, because a link row has no address
   * to name it and eight anonymous rows on a Tuesday is how a season roll
   * goes back into a spreadsheet.
   */
  label?: string;
  /**
   * Who made the token now in circulation, which is whose link it is: it stops
   * opening when their access ends. The last person to press Extend or QR, or
   * absent on a link from before this was kept, which is its `invitedBy`'s.
   */
  mintedBy?: string;
  /**
   * Who last invited this address, which is whose invitation it is: it stops
   * when their access ends. Absent on one from before this was kept, which is
   * its `invitedBy`'s. Address invitations only.
   */
  sentBy?: string;
  /** When the token stops opening it. Links only. */
  tokenExpiresAt?: Timestamp;

  /* ---- What it is for --------------------------------------------------- */
  /**
   * The chains the new member should be put on at first sign-in, at most
   * twenty. Written by the inviter; carried out by `provisionAccess` or
   * `redeemInvitation`, which re-check that the inviter may still offer each
   * one. Absent means "nothing narrowed", which is most invitations.
   */
  gatherings?: string[];

  /* ---- What it did ------------------------------------------------------ */
  /**
   * When somebody arrived on it. Written by the server and refused to clients
   * by the rules: an invitation that could be marked spent from a browser is
   * an invitation somebody can quietly cancel.
   */
  resolvedAt?: Timestamp;
  redeemedBy?: string;
  redeemedEmail?: string;
  redeemedName?: string | null;
  /** The chains the redemption put them on, and the ones it could not. */
  placed?: string[];
  skipped?: string[];
}

export interface Invitation
  extends Omit<InvitationDoc, 'invitedAt' | 'tokenExpiresAt' | 'resolvedAt'> {
  /** The `emailKey` of an address invitation, or `link_<hash>` for a link. */
  id: string;
  invitedAt: Date | null;
  tokenExpiresAt: Date | null;
  resolvedAt: Date | null;
}

/* -------------------------------------------------------------------------- */
/* Students                                                                    */
/* -------------------------------------------------------------------------- */

export interface StudentDoc {
  firstName: string;
  lastName: string;
  /**
   * Optional, and absent — never null — when nobody holds one.
   *
   * A nursery child has no grade, and neither does an adult on a hand-picked
   * roster. This used to be a required number paired with a `gradeOnFile`
   * boolean, which is a nullable field spelled as a sentinel plus a flag: every
   * reader had to remember to consult the flag, and the mapper that set it
   * tracked only whether the upstream value was *blank*, so a real 3rd grader
   * arrived asserting they were in 6th.
   *
   * Absent rather than `null` because `validStudent` in firestore.rules reads
   * `!('grade' in d.keys()) || d.grade is int` — a stored null fails it.
   */
  grade?: Grade;
  /**
   * Held here only for a student who exists solely in Tally — a visitor whose
   * push has not landed — and sent upstream with them when it does. For a
   * linked student the backend owns it and this field is never written, the
   * same split as the name and grade. Absent, never null, when nobody has said;
   * see `grade` above for why.
   */
  gender?: Gender;
  /**
   * A birthday typed at quick-add — `MM-DD`, or `YYYY-MM-DD` when the year was
   * known — held only until the push hands it to the backend, which then
   * removes it from here. The one date of birth Tally ever writes down, and
   * only in transit: see docs/minors-data.md. Absent, never null.
   */
  birthday?: string;

  /**
   * Notes a counselor typed, about the ministry rather than about the child.
   * Parent contact and allergies are deliberately *not* here — see below.
   */
  notes: string | null;

  status: StudentStatus;
  /** Created through the quick-add visitor modal (Journey 3). */
  isVisitor: boolean;

  /* ---- Planning Center linkage ------------------------------------------ */
  /**
   * `Person.id` in Planning Center People. Null only for a student who exists
   * solely in Tally — a quick-added visitor whose push has not landed yet, or
   * one created while write-back is disabled.
   */
  pcoPersonId: string | null;
  /**
   * A Tally-created student still waiting to be pushed — to whichever backend
   * `config/backends` names as the default at push time, which is why this
   * does not name one.
   */
  upstreamPushPending: boolean;
  /**
   * True while the linked upstream record is known gone — deleted, or merged
   * with the trail ending dead. Written only by the server, from what the
   * backend actually answered; the rules refuse it from a client, and while it
   * stands they freeze the student's attendance outright — no check-in, no
   * un-check-in, no pickup, past nights included. A leader thaws the student by
   * removing them from the roster or re-creating the record.
   */
  upstreamRecordMissing?: boolean;

  /**
   * The generic linkage pair, written by the server alongside (or instead of)
   * `pcoPersonId` above: which people-backend holds this student, and as
   * whom. Planning Center pushes write both fields for compatibility;
   * Attendees pushes write only these. `pcoPersonId` keeps meaning Planning
   * Center and only Planning Center.
   */
  upstreamBackend?: BackendId | null;
  upstreamPersonId?: string | null;

  /**
   * Held out of the church's people database until somebody has approved them.
   *
   * Set by the kiosk's self-registration and cleared on the Review screen;
   * server-written in both directions, and `firestore.rules` refuses a client
   * that touches it. Every push path consults it, so it — not `upstreamPushPending`
   * — is what actually decides whether a student reaches a backend.
   */
  pendingReview?: boolean;

  /* ---- Merged rows ------------------------------------------------------- */
  /**
   * Set on the duplicate of a merge: this row is really the student it names.
   * The document stays, inactive, because every attendance record points at it.
   */
  mergedIntoStudentId?: string | null;
  /**
   * Set on a student whose Planning Center record was re-created: this row went
   * inactive and the student lives on as the one it names. Server-written, by
   * `recreatePlanningCenterPerson`. Followed wherever something recorded against
   * the old row has to land on the student who stands now — a parked kiosk
   * record, say.
   */
  recreatedAsStudentId?: string | null;
  /**
   * Set on the winner: the rows folded into this one. Their attendance is not
   * re-keyed — the profile unions the histories at read time instead.
   */
  mergedFromStudentIds?: string[];

  /** Lowercased "first last", used for the substring search fallback. */
  searchName: string;

  firstAttendedAt: Timestamp | null;
  lastAttendedAt: Timestamp | null;

  createdAt: Timestamp;
  updatedAt: Timestamp;
  createdBy: string;
  /** Who last edited the record, or null for one Tally created on its own. */
  updatedBy: string | null;
}

/*
 * What is deliberately absent from `StudentDoc`
 * ---------------------------------------------
 * `contactName`, `contactPhone`, `contactEmail`, `allergies`.
 *
 * Tally used to mirror all four out of Planning Center and keep them in step
 * with a sweep every six hours. That meant a permanent second copy of several
 * hundred minors' medical notes and their parents' contact details, in a
 * database whose only real job is counting who turned up.
 *
 * They now live where they already lived — Planning Center — and are read one
 * person at a time, by a screen that shows them, through `getPersonDetails`.
 * The data minimisation the PRD asks for is structural rather than a policy:
 * a door volunteer's phone never receives a parent's phone number because
 * nothing it renders asks for one.
 */

export interface Student
  extends Omit<
    StudentDoc,
    'firstAttendedAt' | 'lastAttendedAt' | 'createdAt' | 'updatedAt' | 'grade' | 'gender' | 'birthday'
  > {
  id: string;
  /** Null when nobody holds a grade for them. See `StudentDoc.grade`. */
  grade: Grade | null;
  firstAttendedAt: Date | null;
  lastAttendedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
  /**
   * True when this student came from Planning Center rather than from a Tally
   * document. A roster is the union of the two, and the difference decides what
   * may be edited here.
   */
  fromPlanningCenter: boolean;
  /**
   * Whether a parent can be reached — or `null` for "nobody has looked".
   *
   * Three states, not two, because the honest answer for most students is the
   * third. A roster read from Planning Center does not fetch households, so it
   * cannot tell an unreachable family from one it simply did not ask about.
   * Only `false` is a problem worth a badge.
   */
  profileComplete: boolean | null;
  /** *That* there is an allergy, never what it is. See `PcoRosterPerson`. */
  hasAllergies: boolean;
  /**
   * The day of the year they have a birthday on, as `MM-DD`, or null when
   * Planning Center holds no birthdate. Never the year — see `PcoRosterPerson`.
   */
  birthday: string | null;
  /** What the people backend has on file, or null when it holds nothing. See `PcoRosterPerson`. */
  gender: Gender | null;
}

/**
 * Fields Planning Center owns once a student is linked.
 *
 * Editing these in Tally would be pointless — the next read comes from Planning
 * Center and would show the old value — so the student editor shows them
 * read-only with a "managed in Planning Center" note unless write-back is on.
 */
export const PCO_MANAGED_STUDENT_FIELDS = [
  'firstName',
  'lastName',
  'grade',
  'gender',
  'status',
] as const satisfies readonly (keyof Student)[];

export type PcoManagedStudentField = (typeof PCO_MANAGED_STUDENT_FIELDS)[number];

/* -------------------------------------------------------------------------- */
/* Profile edits on their way upstream                                         */
/* -------------------------------------------------------------------------- */

/**
 * The fields one queued edit may carry.
 *
 * Deliberately the managed set minus `status`: who is on the roster is Tally's
 * own list and is never written upstream in any mode, so it has no business in
 * a queue whose whole purpose is reaching somebody else's database.
 */
export interface UpstreamEditPatch {
  firstName?: string;
  nickname?: string | null;
  lastName?: string;
  grade?: Grade | null;
  /** No null: a blank on the form means "not part of this edit", as for the grade. */
  gender?: Gender;
  allergies?: string | null;
  /** `MM-DD` keeps the year upstream; `YYYY-MM-DD` replaces it. See §4 of planning-center.md. */
  birthday?: string;
}

export const UPSTREAM_EDIT_FIELDS = [
  'firstName',
  'nickname',
  'lastName',
  'grade',
  'gender',
  'allergies',
  'birthday',
] as const satisfies readonly (keyof UpstreamEditPatch)[];

export type UpstreamEditField = (typeof UPSTREAM_EDIT_FIELDS)[number];

/**
 * Where one edit has got to.
 *
 * Nine of them, and the distinctions are not decoration — each pair that looks
 * alike behaves differently and a screen that collapsed them would lie:
 *
 *   - `queued` may still be cancelled; `sending` may not.
 *   - `waiting` resumes on its own; `failed` never will.
 *   - `stalled` is derived rather than stored (see `isStalled`) and may still
 *     land, so it must not read as a failure.
 *   - `differs` and `merged` both mean "it landed and what came back is not
 *     what was sent" — but one is about a *value* somebody changed and the
 *     other is about the *person* moving, which are different errands.
 */
export type UpstreamEditState =
  | 'queued'
  | 'sending'
  | 'waiting'
  | 'landed'
  | 'differs'
  | 'merged'
  | 'failed'
  | 'orphaned'
  | 'cancelled';

/**
 * Why an edit will not land, in the few classes a screen actually branches on.
 *
 * `auth` and `writeBackOff` are the aggregate ones: they fail every queued job
 * at once for one reason, which is why the students list can say it once above
 * the list instead of printing the same banner on nine records.
 */
export type UpstreamEditFailure =
  | 'auth'
  | 'writeBackOff'
  | 'validation'
  | 'personGone'
  | 'exhausted'
  | 'unknown';

/** True while a job has been in `sending` long enough to be worth mentioning. */
export const UPSTREAM_EDIT_STALLED_MS = 120_000;

export interface UpstreamEditDoc {
  studentId: string;
  /**
   * Only the fields whose value differed from what the form opened on.
   *
   * An untouched box is never an instruction. `updateStudentProfile` sends every
   * managed field on every save, which is correct for a request somebody waits
   * on — the server diffs against a fresh read — and wrong for a queued one: a
   * second leader restating a stale value patches the first leader's in-flight
   * correction back out, and both are told they succeeded.
   */
  patch: UpstreamEditPatch;
  /**
   * What the form was showing for each patched field when Save was pressed.
   *
   * This is what makes `differs` answerable. The drain reads the person fresh;
   * a field whose upstream value is neither this nor the patch is a field
   * somebody else changed in between.
   */
  baseline: UpstreamEditPatch;
  state: UpstreamEditState;
  attempts: number;
  /** When a backed-off job may be picked up again. */
  nextAttemptAt: Timestamp | null;
  /** How long the claiming worker holds it; past this, a sweeper may reclaim. */
  leaseUntil: Timestamp | null;
  failure: UpstreamEditFailure | null;
  /** Plain language, already written for a leader rather than for a log. */
  message: string | null;
  /** Which field a validation refusal was about, where the backend said. */
  field: UpstreamEditField | null;
  /**
   * What the backend held for a field the edit did not expect, on `differs`.
   * Only the fields that disagreed, and only for as long as the job lives.
   */
  observed: UpstreamEditPatch | null;
  /** On `merged`: the person the edit ended up on, which is not the one it named. */
  primaryPersonId: string | null;
  primaryName: string | null;
  createdAt: Timestamp;
  createdBy: string;
  /** The display name of whoever queued it, for the collision sentence. */
  createdByName: string;
  updatedAt: Timestamp;
  /** When a worker first picked it up — what `stalled` is measured from. */
  startedAt: Timestamp | null;
  settledAt: Timestamp | null;
}

export interface UpstreamEdit
  extends Omit<
    UpstreamEditDoc,
    'createdAt' | 'updatedAt' | 'startedAt' | 'settledAt' | 'nextAttemptAt' | 'leaseUntil'
  > {
  id: string;
  createdAt: Date;
  updatedAt: Date;
  startedAt: Date | null;
  settledAt: Date | null;
  nextAttemptAt: Date | null;
  leaseUntil: Date | null;
  /**
   * True while this write has not been acknowledged by the server.
   *
   * The tenth state, hiding inside `queued`. A counselor in a basement corridor
   * is the ordinary case rather than the edge one, and the difference matters in
   * the exact moment the reassurance is least likely to be true: "it goes on its
   * own even if you lock your phone" is a promise about a job Firestore is
   * holding, and the job is on the handset.
   *
   * Not a stored field — it is `snapshot.metadata.hasPendingWrites`, which is a
   * fact about this device rather than about the edit.
   */
  pendingOnDevice: boolean;
}

/** States a worker may still act on. Anything else is settled. */
export const UPSTREAM_EDIT_OPEN_STATES = ['queued', 'sending', 'waiting'] as const;

/** States that will not resolve without a person. */
export const UPSTREAM_EDIT_NEEDS_HUMAN = ['differs', 'merged', 'failed', 'orphaned'] as const;

export function needsAHuman(edit: Pick<UpstreamEdit, 'state'>): boolean {
  return (UPSTREAM_EDIT_NEEDS_HUMAN as readonly string[]).includes(edit.state);
}

export function isInFlight(edit: Pick<UpstreamEdit, 'state'>): boolean {
  return (UPSTREAM_EDIT_OPEN_STATES as readonly string[]).includes(edit.state);
}

/**
 * A job that has been sending for too long.
 *
 * Derived rather than stored, because nothing changes about the job when the
 * clock passes the threshold — only what is honest to say about it. It may
 * still land, so it stays in the in-flight count and never wears the failure
 * colour.
 */
export function isStalled(edit: Pick<UpstreamEdit, 'state' | 'startedAt'>, now: Date): boolean {
  if (edit.state !== 'sending' || !edit.startedAt) return false;
  return now.getTime() - edit.startedAt.getTime() > UPSTREAM_EDIT_STALLED_MS;
}

/** Which fields one edit names, in the order the form shows them. */
export function editedFields(edit: Pick<UpstreamEdit, 'patch'>): UpstreamEditField[] {
  return UPSTREAM_EDIT_FIELDS.filter((field) => edit.patch[field] !== undefined);
}

/**
 * A profile counts as complete once the core team can reach a parent.
 * Phone or email is enough — Journey 3 only asks for "emergency contact number".
 */
export function computeProfileComplete(input: {
  contactPhone?: string | null;
  contactEmail?: string | null;
}): boolean {
  return Boolean(input.contactPhone?.trim() || input.contactEmail?.trim());
}

export function studentFullName(student: Pick<Student, 'firstName' | 'lastName'>): string {
  return `${student.firstName} ${student.lastName}`.trim();
}

/** Canonical value for `StudentDoc.searchName`. */
export function buildSearchName(firstName: string, lastName: string): string {
  return `${firstName} ${lastName}`.trim().toLowerCase().replace(/\s+/g, ' ');
}

/* -------------------------------------------------------------------------- */
/* Names                                                                       */
/* -------------------------------------------------------------------------- */

/**
 * Planning Center writes a person with both a first name and a nickname as
 * `Benson “蔡秉洲” Tsai` — the nickname adds to the first name rather than
 * replacing it. `Student.firstName` holds that composite, so a roster row reads
 * the same as the Planning Center profile and `searchName` carries both
 * spellings.
 *
 * The student editor is the one place that needs the halves back: it offers the
 * same two boxes Planning Center's own edit form does.
 */
/* Stryker disable all: static — see docs/mutation-testing.md. */
const NICKNAME_OPEN = '“';
const NICKNAME_CLOSE = '”';
/* Stryker restore all */

/**
 * The two halves, joined. A nickname equal to the first name is dropped rather
 * than repeated — `Ben “Ben”` is noise.
 *
 * Must stay identical to `composeFirstName` in functions/src/pco/mapping.ts.
 */
export function composeFirstName(firstName: string, nickname: string | null): string {
  const legal = firstName.trim();
  const nick = nickname?.trim() ?? '';

  if (nick.length === 0) return legal;
  if (legal.length === 0) return nick;
  // The first name is the canonical spelling of the two.
  if (legal.toLowerCase() === nick.toLowerCase()) return legal;
  return `${legal} ${NICKNAME_OPEN}${nick}${NICKNAME_CLOSE}`;
}

/**
 * The composite pulled apart again. Anything without the quoted section comes
 * back unchanged, which covers every hand-typed visitor name.
 *
 * Must stay identical to `splitFirstName` in functions/src/pco/mapping.ts.
 */
export function splitFirstName(value: string): { firstName: string; nickname: string | null } {
  const match = /^(.*?)\s*[“"]([^”"]*)[”"]\s*$/.exec(value.trim());
  if (!match) return { firstName: value.trim(), nickname: null };

  // Stryker disable next-line OptionalChaining, StringLiteral, MethodExpression:
  // neither group is optional in the pattern, so once it has matched both are
  // strings, and the `?.` and the fallback are for `noUncheckedIndexedAccess`
  // rather than for a value. The trim is a no-op too: the input was trimmed,
  // and the greedy `\s*` before the quote leaves this half nothing at its end.
  const legal = match[1]?.trim() ?? '';
  // Stryker disable next-line OptionalChaining, StringLiteral: as above.
  const nickname = match[2]?.trim() ?? '';
  if (nickname.length === 0) return { firstName: legal, nickname: null };
  // `“Benji”` with nothing in front of it is just a name in quotes.
  if (legal.length === 0) return { firstName: nickname, nickname: null };
  return { firstName: legal, nickname };
}

/* -------------------------------------------------------------------------- */
/* Event series (the recurring templates)                                      */
/* -------------------------------------------------------------------------- */

export interface EventSeriesDoc {
  title: string;
  /** 0 = Sunday … 6 = Saturday. */
  dayOfWeek: number;
  /** Local wall-clock "HH:mm". */
  startTime: string;
  endTime: string;
  checkInOpensMinutesBefore: number;
  checkInClosesMinutesAfter: number;
  active: boolean;
  order: number;
}

export interface EventSeries extends EventSeriesDoc {
  id: string;
}

/* -------------------------------------------------------------------------- */
/* Recurrence                                                                  */
/* -------------------------------------------------------------------------- */

/*
 * Defined in `lib/recurrenceCore.ts` rather than here, because that module is
 * shared verbatim with the Cloud Functions and this one imports `Timestamp`
 * from the *client* Firestore SDK, which the functions package does not have.
 * Re-exported so `@/types` stays the import site for app code.
 */
export type {
  MonthlyRecurrenceMode,
  RecurrenceFrequency,
  RecurrenceRule,
} from '@/lib/recurrenceCore';

// A re-export does not bring the name into this file's own scope, and
// `TallyEventDoc` below has a field of this type.
import type { RecurrenceRule } from '@/lib/recurrenceCore';

/* -------------------------------------------------------------------------- */
/* Events                                                                      */
/* -------------------------------------------------------------------------- */

/**
 * `recurring` — Fridays/Sundays. Speed-first, roster = all active youth with a
 *               predictive "Recent" block on top.
 * `oneoff`    — retreats/outings. Does not repeat and never informs prediction,
 *               though it may borrow one (see `predictFromChain`), and its
 *               roster can be closed to the students who RSVP'd.
 */
export type EventMode = 'recurring' | 'oneoff';

export type EventStatus = 'scheduled' | 'cancelled';

export interface TallyEventDoc {
  title: string;
  /**
   * A sentence or two about what this gathering is, for the students and
   * counselors reading the check-in screen — "Games, a talk and pizza".
   *
   * Distinct from `notes`, which is the logistics a leader leaves for the other
   * leaders ("bring a jacket, meet at the car park"). The description is the
   * one the hero card shows, because it is the one that reads as an invitation
   * rather than as a memo.
   */
  description: string | null;
  /**
   * A Material Symbols name from `lib/eventIcons`, or null.
   *
   * Stored as the name rather than as a glyph so the drawing can be improved
   * without rewriting anybody's events, and validated on read against the
   * bundled catalogue — an event carrying a name Tally no longer ships renders
   * as one with no icon rather than as an empty box.
   */
  icon: string | null;
  mode: EventMode;
  /**
   * Optional link to an `eventSeries` template, on `recurring` events only.
   *
   * What it does is join this gathering to that template's chain — the Fridays
   * under `friday-fellowship` are one gathering because they share this. It is
   * not what turns prediction on: history is grouped by the repeat chain
   * (`chainKey` — this when set, the recurrence root otherwise), so a weekly
   * gathering created in the app predicts from its own past instances with no
   * series document anywhere.
   */
  seriesId: string | null;
  /**
   * The gathering a one-off borrows its regulars from — a `chainKey`, or null.
   *
   * A trip has no history of its own and never will: it happens once. But the
   * students on the coach are the students who come on Friday nights, and at
   * the door of a coach that is a prediction worth having. Point this at a
   * weekly gathering and the trip's "Recent" filter reads that gathering's last
   * few instances instead of reading nothing.
   *
   * A chain rather than a `seriesId`, for the same reason `chainKey` exists: a
   * weekly gathering created in the app has a recurrence root and no series
   * document, and it is exactly as good a thing to predict from.
   *
   * One-off events only, and it only ever points *at* a recurring chain. A
   * recurring gathering has its own past and reads that; a trip is never
   * evidence about who turns up to anything, so nothing predicts from one.
   */
  predictFromChain: string | null;
  /**
   * How this gathering repeats, or null when it does not.
   *
   * `startAt`/`endAt` are the *next* occurrence, not the first one ever: a
   * weekly Friday that has been running since March still carries the coming
   * Friday here. Past instances are their own documents and keep the times
   * they were actually held at, which is why editing this event only ever
   * moves what is still ahead.
   */
  recurrence: RecurrenceRule | null;
  /**
   * The id of the hand-made event this chain of repeats grew from, or null when
   * this event *is* that root.
   *
   * Gives a recurrence chain an identity that survives being copied forward,
   * which is what lets an occurrence's document id be derived rather than
   * generated — see `lib/materialize.ts` — and what the predictive roster
   * groups history by. Redundant when `seriesId` is set, which is the more
   * readable key and wins; this covers everything else.
   */
  recurrenceRootId: string | null;
  /**
   * A night added to a chain by hand rather than produced by its rule — the
   * Saturday Christmas party of a Friday gathering, the Wednesday makeup after a
   * snowed-out week.
   *
   * Always `mode: 'recurring'` with `recurrence: null` and the chain's own
   * `seriesId` / `recurrenceRootId`, which the rules pin. So it belongs to the
   * chain — its access list, its history, its labels — without ever being a
   * night the projection can take its shape from. Absent reads as false, which
   * is every document written before this existed.
   *
   * Every rule about extra dates keys on this flag and never on "has no
   * recurrence": an old recurring document can carry a null rule and is an
   * ordinary night of its chain.
   */
  extra?: boolean;
  startAt: Timestamp;
  endAt: Timestamp;
  /**
   * Window during which this event counts as live.
   *
   * Advisory rather than decisive since the check-in screen started asking
   * which gathering somebody is at: it rings the card in the chooser and sorts
   * it first, and it decides whether the roster header warns that the window
   * has closed. It no longer picks anything on a counselor's behalf.
   */
  checkInOpensAt: Timestamp;
  checkInClosesAt: Timestamp;
  location: string | null;
  notes: string | null;

  /** Closes a one-off event's roster to the students who RSVP'd. */
  requiresRsvp: boolean;

  /**
   * Turns the roster ternary: a student can be checked in, and then checked out.
   *
   * For a room somebody is checked out from rather than simply attends — a
   * nursery, where the number a volunteer needs mid-service is not how many
   * came but how many are still here. Off by default and unconditionally:
   * unlike `requiresRsvp`, which follows from `mode`, nothing about a
   * gathering's shape implies that children get handed back.
   */
  requiresCheckOut: boolean;

  /**
   * What the kiosk prints when a child is checked in here, or null for nothing.
   *
   * Null is the ordinary answer and printing is opt-in per gathering: a printer
   * plugged in for the nursery must not start producing stickers at youth group.
   *
   * Content and layout only — no label size, no printer model. Which roll is
   * loaded is a fact about the machine in the lobby, so it lives on the kiosk
   * itself; see `lib/labelTemplate.ts` for the whole argument. Carried onto
   * projected occurrences the way `requiresCheckOut` is, because a room children
   * are checked out from is exactly the kind of gathering that repeats.
   */
  labelTemplate: LabelTemplate | null;

  /**
   * The look this gathering lends a lobby kiosk, or null for the default dark.
   *
   * A ground and three hues — what you touch, what just happened, and the wash
   * on the page — so a bright Sunday nursery and a Friday youth night stop
   * being the same slab of navy on two shelves. Stored by hue *name*, the way
   * `icon` is, so a colour can be corrected without rewriting anybody's events.
   *
   * Null is the ordinary answer and costs nothing anywhere: the resolver hands
   * back no palette, the chooser row carries no extra keys, and the kiosk is
   * the kiosk that shipped. Carried onto projected occurrences alongside
   * `labelTemplate`, because a themed nursery is exactly the kind of gathering
   * that repeats. See `lib/kioskTheme.ts`.
   */
  kioskTheme: KioskTheme | null;

  /**
   * The photograph a lobby kiosk stands behind while bound here, as the id of
   * a `kioskBackdrops/{id}` document — or null for none, which is the
   * ordinary answer and costs nothing anywhere. The id, never the image: the
   * events collection is read wholesale by the kiosk chooser and subscribed by
   * the calendar, and a photo riding on those reads would bill every screen
   * for one gathering's decoration. Content-addressed, so the id is also the
   * revision. Carried onto projected occurrences alongside `kioskTheme`, for
   * the same reason. See `lib/kioskBackdrop.ts`.
   */
  kioskBackdropId: string | null;

  /**
   * The grades this gathering is for, or null for every grade.
   *
   * Decides whose names the check-in list opens on, and never who may be
   * checked in. Absent reads as null, which is every document written before
   * this existed. Carried onto projected occurrences like `requiresCheckOut`:
   * it is a fact about the gathering, not about one night of it. See
   * `lib/gatheringGrades.ts`.
   */
  gradeRange?: GatheringGrades | null;

  status: EventStatus;

  createdAt: Timestamp;
  updatedAt: Timestamp;
  createdBy: string;
}

export interface TallyEvent
  extends Omit<
    TallyEventDoc,
    'startAt' | 'endAt' | 'checkInOpensAt' | 'checkInClosesAt' | 'createdAt' | 'updatedAt'
  > {
  id: string;
  startAt: Date;
  endAt: Date;
  checkInOpensAt: Date;
  checkInClosesAt: Date;
  createdAt: Date;
  updatedAt: Date;
  /**
   * Whether a document stands behind this gathering.
   *
   * False for one the recurrence rules describe but nothing has been done about
   * yet — see `lib/eventProjection.ts`. Not a stored field: it is how the
   * gathering reached the app, not something about the gathering.
   *
   * It reads exactly like a real event and can be listed, opened and predicted
   * from. What it cannot be is *written to*, because `id` names a document that
   * does not exist. Every write path calls `ensureMaterialized` first, which is
   * a no-op when this is already true.
   */
  materialized: boolean;
}

/* -------------------------------------------------------------------------- */
/* Attendance                                                                  */
/* -------------------------------------------------------------------------- */

/**
 * A kiosk device as a screen reads one.
 *
 * `pairedAt` widens to nullable on the way out, unlike its stored counterpart:
 * a locally pending `serverTimestamp()` reads back as null until the server
 * acknowledges it, and the Team screen has to draw the row either way.
 */
export interface KioskDevice
  extends Omit<
    KioskDeviceDoc,
    | 'pairedAt'
    | 'lastSeenAt'
    | 'retiredAt'
    | 'waitingSinceAt'
    | 'allInAt'
    | 'name'
    | 'firstLandingAt'
    | 'waitingReportedAt'
  > {
  /** The device id the kiosk minted for itself; the document id. */
  id: string;
  /** What people call it, or null for a kiosk nobody named — screens then use the id. */
  name: string | null;
  pairedAt: Date | null;
  lastSeenAt: Date | null;
  retiredAt: Date | null;
  waitingSinceAt?: Date | null;
  allInAt?: Date | null;
}

/**
 * Stored at `accessRequests/{chainKey}__{uid}`: somebody asking to be put on a
 * gathering they are not on.
 *
 * Deliberately not a workflow — see `docs/team-access.md`. Nothing is notified
 * and nothing waits on it: a counselor who presses this still walks over and
 * asks out loud, and what the row buys is that their name is one tap on the
 * roster instead of a search. Clearing *marks* rather than deletes, so the
 * asker can tell "nobody looked" from "somebody said no" and does not press
 * again.
 */
export interface AccessRequestDoc {
  chainKey: string;
  uid: string;
  /** Denormalised so the roster can name the asker without reading `users`. */
  name: string;
  askedAt: Timestamp;
  clearedBy?: string | null;
  clearedAt?: Timestamp | null;
  /** The answer was a yes: they were put on the gathering. */
  added?: boolean;
}

export interface AccessRequest extends Omit<AccessRequestDoc, 'askedAt' | 'clearedAt'> {
  /** `{chainKey}__{uid}`. */
  id: string;
  askedAt: Date | null;
  /** Null, with `clearedBy`, on an ask made since the last answer. */
  clearedAt: Date | null;
  /** The no to the ask before this one, when this is somebody asking again. */
  earlier?: { clearedBy: string | null; clearedAt: Date };
}

/**
 * Stored at `kioskDevices/{deviceId}`: a lobby kiosk's standing.
 *
 * Written by `claimKioskToken` when a pairing is approved, and the row *is*
 * the kiosk's standing — the rules admit a kiosk session while its row exists
 * and `retiredAt` is null, and read nobody's profile. The kiosk itself may
 * update only its report — `lastSeenAt`, `boundTo`, `boundChain` and its
 * battery; core and up may set `retiredAt`/`retiredBy` and rename it, and
 * nobody deletes one: the row is the provenance of every morning that kiosk
 * recorded. See `src/lib/kioskDevice.ts`.
 */
export interface KioskDeviceDoc {
  /**
   * What people call it — *Lobby*, *Nursery door* — given by whoever paired it
   * and changed by the core team. Absent or null for a kiosk nobody named.
   * Tidied by `kioskName`.
   */
  name?: string | null;
  approvedBy: string;
  /** The approver's display name as of the pairing, like `transitions.releasedByName`. */
  approvedByName: string | null;
  pairedAt: Timestamp;
  /** Updated by the kiosk while bound; null until it first reports in. */
  lastSeenAt: Timestamp | null;
  /** The title of the gathering the kiosk is bound to, or null between gatherings. */
  boundTo: string | null;
  /** The chain it is bound to — the whole of its reach in the rules. */
  boundChain: string | null;
  /**
   * The tablet's charge, 0–1, as of its last report — and whether it is on
   * mains.
   *
   * Reported by the kiosk itself on the same write as `lastSeenAt`, from the
   * Battery Status API, which only Chromium still has. Optional twice over:
   * absent on every engine that dropped the API, and absent on every row
   * written before this existed. Absent has to read as "this tablet does not
   * say" rather than as a flat battery.
   *
   * Here because `lastSeenAt` answers "was it alive" and the question somebody
   * can actually act on before Sunday is "has it been off its charger since
   * Thursday" — see `docs/tablet-management.md` §6.1.
   */
  batteryLevel?: number;
  charging?: boolean;
  /**
   * The printer as the kiosk last reported it — over USB or through the
   * print server, and whether it needs somebody. Absent on a kiosk built
   * before these existed; null on one with no printer. See
   * `KioskPrinterReport` in lib/kioskDevice.ts and docs/wifi-printing.md.
   */
  printerKind?: 'usb' | 'server' | null;
  printerState?: 'ready' | 'fallback' | 'trouble' | 'unpaired' | null;
  printerName?: string | null;
  retiredAt: Timestamp | null;
  retiredBy: string | null;
  /**
   * What the tablet still holds that has not reached the register, and the
   * oldest of it — written by `landKioskRecords` on every call, never by the
   * kiosk's own report. `allInAt` is the moment a tablet that had been holding
   * records emptied. All absent until the kiosk first sends a record this way.
   */
  waitingCount?: number;
  waitingSinceAt?: Timestamp | null;
  allInAt?: Timestamp | null;
  /**
   * When the call that wrote the counts began, so an older call finishing late
   * cannot write older news over them. Server-only.
   */
  waitingReportedAt?: Timestamp;
  /**
   * When this kiosk first sent a record through `landKioskRecords`. From then
   * on the rules refuse it the direct attendance writes the old bundle made
   * (`kioskWritesDirectly` in firestore.rules). Server-only, and kept across a
   * re-pair.
   */
  firstLandingAt?: Timestamp;
}

/**
 * How the counselor found the student. Purely diagnostic — it tells the core
 * team whether the predictive roster is actually earning its keep.
 *
 * `import` marks a row that came from Planning Center Check-Ins history
 * rather than from anybody's thumb; those rows also carry
 * `checkedInBy: 'planning-center'` instead of a uid. `kiosk` marks a
 * self-serve check-in from the lobby kiosk, written under the kiosk's own
 * uid, `kiosk_<deviceId>` — see `src/lib/kioskDevice.ts`.
 */
export type CheckInMethod = 'tap' | 'search' | 'quick-add' | 'manual' | 'import' | 'kiosk';

/**
 * Stored at `events/{eventId}/attendance/{studentId}`.
 *
 * The document id is the student id, which makes check-in idempotent: two
 * counselors tapping the same student concurrently converge on one record
 * instead of creating duplicates.
 */
export interface AttendanceRecordDoc {
  studentId: string;
  eventId: string;
  seriesId: string | null;
  checkedInAt: Timestamp;
  checkedInBy: string;
  method: CheckInMethod;
  /** First time this student has ever been marked present at anything. */
  isFirstEver: boolean;
  /**
   * When somebody checked them out, on an event that tracks check-out.
   *
   * The key is *absent* while they are still in the room — not null. A
   * `serverTimestamp()` sentinel reads back as null locally until the write
   * round-trips, and null is the state that means "still here", so an undo
   * writes `deleteField()` rather than null and the two stay distinguishable.
   * See `toAttendance`.
   */
  checkedOutAt?: Timestamp;
  /**
   * Who recorded the pickup — not necessarily who checked them in. The
   * volunteer who takes a child in is rarely the one who hands them back.
   */
  checkedOutBy?: string;

  /*
   * The rest is written only by `landKioskRecords`, the road every record from
   * the lobby kiosk now takes (functions/src/kiosk/landing.ts), and the rules
   * let no client set any of it — see docs/kiosk-offline-recovery.md. All
   * optional: absent on everything the main app writes and on every record
   * from before the road existed.
   */

  /** When the arrival reached Tally. `checkedInAt` is when it happened. */
  recordedAt?: Timestamp;
  /** The kiosk record it came from — the key its landing is idempotent on. */
  kioskRecordId?: string;
  /**
   * The entry an earlier kiosk tap replaced. Two devices saw the same arrival,
   * and the earlier moment is when the child was handed over, so it stands;
   * the later one is kept here rather than lost.
   */
  laterCheckIn?: { at: Timestamp | null; by: string | null; method: string | null };
  /** The kiosk's clock was too far out to vouch for `checkedInAt`. */
  timeUncertain?: boolean;
  /** When the pickup reached Tally. */
  checkedOutRecordedAt?: Timestamp;
  /** The pickup an earlier kiosk tap replaced, as `laterCheckIn`. */
  laterCheckOut?: { at: Timestamp | null; by: string | null };
  /** As `timeUncertain`, for the pickup. */
  checkedOutTimeUncertain?: boolean;
}

export interface AttendanceRecord
  extends Omit<
    AttendanceRecordDoc,
    | 'checkedInAt'
    | 'checkedOutAt'
    | 'checkedOutBy'
    | 'recordedAt'
    | 'kioskRecordId'
    | 'laterCheckIn'
    | 'timeUncertain'
    | 'checkedOutRecordedAt'
    | 'laterCheckOut'
    | 'checkedOutTimeUncertain'
  > {
  /** Equal to `studentId`. */
  id: string;
  checkedInAt: Date;
  /** Null while they are still in the room. */
  checkedOutAt: Date | null;
  checkedOutBy: string | null;
  /**
   * The kiosk's clock could not vouch for the arrival's time, or the pickup's.
   * Every screen that prints the clock time says "time not known" instead.
   * Absent (false) for nearly every record.
   */
  timeUncertain?: boolean;
  checkedOutTimeUncertain?: boolean;
  /**
   * When a record the lobby kiosk sent reached Tally — `checkedInAt` is when
   * it happened. Absent on everything else. The gap between the two is how the
   * event page tells an outage's late arrivals from the ordinary morning.
   */
  recordedAt?: Date;
  /** As `recordedAt`, for the pickup. */
  checkedOutRecordedAt?: Date;
  /** The entry an earlier kiosk tap replaced — who and when — kept rather than lost. */
  laterCheckIn?: LaterEntry;
  /** As `laterCheckIn`, for the pickup. */
  laterCheckOut?: LaterEntry;
}

/** A displaced arrival or pickup: when it was, and who recorded it, as far as the record says. */
export interface LaterEntry {
  at: Date | null;
  by: string | null;
}

/* -------------------------------------------------------------------------- */
/* RSVPs (one-off events)                                                      */
/* -------------------------------------------------------------------------- */

export type RsvpStatus = 'yes' | 'no' | 'maybe';

/** Stored at `events/{eventId}/rsvps/{studentId}`. */
export interface RsvpDoc {
  studentId: string;
  eventId: string;
  status: RsvpStatus;
  notes: string | null;
  updatedAt: Timestamp;
  updatedBy: string;
}

export interface Rsvp extends Omit<RsvpDoc, 'updatedAt'> {
  /** Equal to `studentId`. */
  id: string;
  updatedAt: Date;
}

/* -------------------------------------------------------------------------- */
/* Access                                                                      */
/* -------------------------------------------------------------------------- */

/**
 * Who may work one gathering, stored at `eventAccess/{chainKey}`.
 *
 * ## Why the chain and not the night
 *
 * Most occurrences on the calendar have no document at all — `eventProjection`
 * expands a recurrence rule into occurrences with derived ids, and one only
 * becomes real when somebody checks in. An ACL on the event document could not
 * cover next Friday, and nobody is going to grant fifty-two Fridays one at a
 * time. The chain is already what the app means by "the same gathering" for
 * prediction, for history, and for `skippedNights` — which this is shaped after
 * for exactly that reason.
 *
 * ## Why absence means open
 *
 * There is no document for a gathering nobody has restricted, and that is the
 * whole migration: deploying this changes nothing, and there is no backfill to
 * get wrong. It is also the reason the rules ask `exists()` before `get()` —
 * see `firestore-tests/getSemantics.test.ts`, which exists because the obvious
 * alternative would have taken every unrestricted gathering offline.
 *
 * ## What it does and does not close
 *
 * It closes *working* the gathering: check-in, undo, RSVPs, the register,
 * editing. It does not hide the gathering — a counselor who is not on it still
 * sees it, locked, because somebody standing at a door at 6:59pm looking at an
 * empty screen concludes the app is broken and files check-ins against the
 * wrong thing. `docs/data-model.md` carries the rest of the ledger.
 */
export interface EventAccessDoc {
  /** Mirrors the document id, as `skippedNights` mirrors its own. */
  chainKey: string;
  /** False — or no document at all — means every active member. */
  restricted: boolean;
  /**
   * Uids. Kept when `restricted` goes false, so re-opening a gathering and
   * changing your mind again does not mean rebuilding the list from memory.
   */
  members: string[];
  updatedAt: Timestamp;
  updatedBy: string;
}

export interface EventAccess extends Omit<EventAccessDoc, 'updatedAt' | 'members'> {
  /** Equal to `chainKey`. */
  id: string;
  members: ReadonlySet<string>;
  updatedAt: Date | null;
}

/* -------------------------------------------------------------------------- */
/* Transitions                                                                 */
/* -------------------------------------------------------------------------- */

/**
 * Why one gathering stopped expecting one student.
 *
 * Two values, because only two differ in effect — and the difference is real
 * and load-bearing, once (see docs/aging-out.md). `moved-on` means *the
 * ministry still expects to see them somewhere*: the student's pre-release
 * sightings stop shielding them from the dashboard's "Not seen at any
 * gathering" list, so a child who "moved up" and landed nowhere surfaces a few
 * weeks after the act instead of never. `departed` means *this record is the
 * resolution* — graduated, moved away, drifted — and suppresses that row while
 * it stands. Nothing else anywhere reads the reason; `note` is free text for
 * flavor.
 */
export type TransitionReason = 'moved-on' | 'departed';

/**
 * What each reason is called on screen, as a key into `Transitions.*`.
 *
 * A key rather than the sentence, for the reason `WARNING_META` names: this
 * module is data shared by four screens and cannot call a hook, while the
 * words differ per language. Storage keeps the short values either way.
 */
/* Stryker disable all: static — see docs/mutation-testing.md. */
export const TRANSITION_REASON_LABEL: Record<TransitionReason, 'reasonMovedOn' | 'reasonDeparted'> = {
  'moved-on': 'reasonMovedOn',
  departed: 'reasonDeparted',
};
/* Stryker restore all */

/**
 * One gathering no longer expects one student.
 *
 * Stored at `transitions/{chainKey}__{studentId}` — the composite id is what
 * makes the write idempotent and the invariant structural: at most one standing
 * release per (gathering, student) pair, and a re-release simply replaces the
 * old one. The fields are authoritative; the id is addressing.
 *
 * A release is never deleted by the system when contradicted — it goes *inert*:
 * readers treat it as absent while the chain holds attendance for the student
 * at or after `releasedAt`. That is a derivation over history every reader
 * already has, so nothing ever has to execute a "void" write, least of all a
 * lobby tablet. Undo (a person changing their mind) is the one delete.
 */
export interface TransitionDoc {
  /** The chain that no longer expects them. Bound to the document id by rules. */
  chainKey: string;
  /** Who. Bound to the document id by rules, like attendance is. */
  studentId: string;
  reason: TransitionReason;
  /** Free text — "graduated", "moved to Austin". Never parsed. */
  note: string | null;
  releasedBy: string;
  /**
   * Denormalised at write time, the way `upstreamEdits.createdByName` is:
   * the ledger has to say who decided, and `users/` is not readable to
   * everyone who reads this.
   */
  releasedByName: string;
  releasedAt: Timestamp;
}

export interface Transition extends Omit<TransitionDoc, 'releasedAt'> {
  /** `{chainKey}__{studentId}`. */
  id: string;
  releasedAt: Date;
}

/* -------------------------------------------------------------------------- */
/* Settings                                                                    */
/* -------------------------------------------------------------------------- */

/** Stored as the single document `config/settings`. */
export interface AppSettingsDoc {
  /**
   * Predictive roster thresholds (PRD 4.2): a student is "Recent" when they
   * attended at least `minAttended` of the last `ofLastN` instances of the
   * same event series.
   */
  predictiveMinAttended: number;
  predictiveOfLastN: number;
  /** Consecutive missed recurring events before a student lands on the MIA list. */
  miaConsecutiveMisses: number;
  /**
   * No longer read: Insights looks back `NEW_FACES_WEEKS`. Still written,
   * because the rules want it on the document and an older tab may read it.
   */
  newVisitorWindowDays: number;
  updatedAt: Timestamp | null;
  updatedBy: string | null;
}

export interface AppSettings extends Omit<AppSettingsDoc, 'updatedAt' | 'updatedBy'> {
  updatedAt: Date | null;
  updatedBy: string | null;
}

/* Stryker disable all: static — see docs/mutation-testing.md. */
export const DEFAULT_SETTINGS: AppSettings = {
  predictiveMinAttended: 2,
  predictiveOfLastN: 3,
  miaConsecutiveMisses: 3,
  newVisitorWindowDays: 7,
  updatedAt: null,
  updatedBy: null,
};
/* Stryker restore all */

/* -------------------------------------------------------------------------- */
/* Planning Center                                                             */
/* -------------------------------------------------------------------------- */

/**
 * The `invitations/{emailKey}` document id, and the canonical address behind it.
 *
 * Defined in `@/lib/emailKey` — where the Gmail rule (dots and `+tags` do not
 * make a different mailbox) is written down once — and re-exported here because
 * this is where every caller has always found it. Must stay identical to the
 * copy in functions/src/pco/mapping.ts, or an invitation an admin wrote would
 * not be the one a sign-in looks up.
 */
export { canonicalEmail, emailKey, sameAccount } from '@/lib/emailKey';

/** How much Tally is allowed to write back to Planning Center. */
export type PcoWriteBackMode = 'off' | 'create' | 'full';

/* -------------------------------------------------------------------------- */
/* Self-registration at the kiosk                                              */
/* -------------------------------------------------------------------------- */

/**
 * The `registerFamily` wire contract — a family nobody has met, typing
 * themselves in at a lobby screen.
 *
 * Mirrored in functions/src/kiosk/registration.ts, which is where every field
 * of every document this produces is actually decided. What crosses the wire is
 * only what the family said; the server writes nothing it was told to.
 *
 * The guardian's phone number is here and nowhere else. It is used inside one
 * invocation to build the family upstream, and reduced to its last four digits
 * for the kiosk index — Tally stores no parent's phone number, which is why
 * this type has no Firestore counterpart.
 */
export interface RegisterFamilyChild {
  firstName: string;
  lastName: string;
  /** Null for a child too young to have one — a real answer, not a blank. */
  grade: Grade | null;
}

export interface RegisterFamilyRequest {
  /**
   * Minted once per run of the wizard and reused across retries, so a call
   * whose answer was lost cannot create a second family.
   */
  registrationId: string;
  children: RegisterFamilyChild[];
  /**
   * Null only when `anchorStudentIds` names siblings: a family the church
   * already has does not need a second adult invented from a lobby form, and
   * the household upstream already holds the one they have.
   */
  guardian: { firstName: string; lastName: string; phone: string } | null;
  /**
   * Children this family already has on the roster, from the last-4 the kiosk
   * searched with. Verified server-side before anything is done with them —
   * they decide which household the new child joins at approval.
   */
  anchorStudentIds?: string[];
  /** The gathering to check everybody in against. Kiosk mode only. */
  eventId?: string;
  /**
   * One note per child, index-aligned with `children`, null for none.
   *
   * Only sent when the binding said the backend can carry the answer — the
   * key is omitted entirely otherwise, which is what keeps a submission
   * working across a functions rollback to a version that refuses it.
   */
  allergies?: (string | null)[];
}

export interface RegisteredChild {
  studentId: string;
  firstName: string;
  lastName: string;
  grade: Grade | null;
  searchName: string;
  /**
   * Whether an allergy note was recorded with the registration. The boolean,
   * never the note: the kiosk marks the row; the note stays on the
   * registration record for the reviewer. Optional because an old functions
   * deploy does not send it — absent reads false.
   */
  hasAllergies?: boolean;
}

/**
 * One arm, deliberately.
 *
 * There used to be a `duplicate` refusal here, returned when a child's name
 * already matched the roster. It is gone: the door records and a person decides
 * afterwards on the Review screen. Refusing at the kiosk meant telling a family
 * to "search for their name instead", which points them at a different child of
 * the same name — a worse mistake than the duplicate it was avoiding, and one
 * nobody would notice. See functions/src/kiosk/registration.ts.
 */
export interface RegisterFamilyResult {
  status: 'created';
  children: RegisteredChild[];
  /** What the family types at the kiosk from now on. */
  last4: string;
  checkedIn: boolean;
}

/**
 * One student, as Planning Center describes them.
 *
 * Returned by the `getRoster` callable. This is *not* a Firestore document —
 * there is no `students/{pcoPersonId}` mirror to read it back from, which is
 * the whole design. A roster is this list merged with the handful of Tally
 * documents that exist for visitors and for students somebody has annotated.
 */
export interface PcoRosterPerson {
  /** Already in Tally's student-id form: `pco_{personId}`, `a32_{uuid}`. */
  id: string;
  /** The backend's own id for this person — named for the first backend. */
  pcoPersonId: string;
  /** Which backend `pcoPersonId` belongs to. Absent from older servers = pco. */
  backendId?: BackendId;
  firstName: string;
  lastName: string;
  /** Null when the backend holds no grade and no graduation year for them. */
  grade: number | null;
  status: StudentStatus;
  searchName: string;
  /** `null` when the roster read did not look. See the server-side note. */
  profileComplete: boolean | null;
  /**
   * *That* there is an allergy, never what it is.
   *
   * A roster is read for everybody at once, and the note is medical information
   * about a minor — so it is not carried here for four hundred students on the
   * chance that four of them are looked at. The flag is what a badge needs; the
   * note behind it is asked for separately, for the flagged rows only, through
   * `getAllergyNotes`.
   */
  hasAllergies: boolean;
  /**
   * `MM-DD` — the day, never the year.
   *
   * A roster row asks two things of a birthday: is there cake this week, and
   * has anybody ever filled this in. Neither needs a child's age or year of
   * birth, which is the identifying half of a date of birth, so the year is
   * dropped on the server rather than carried to every browser holding a
   * roster. Null means Planning Center has no birthdate on file.
   */
  birthday: string | null;
  /**
   * The gender the people backend holds — read through, never stored in a
   * Tally document. Carried so the roster's spreadsheet exports can split a
   * group the way a retreat's cabins and a small-group sheet are split.
   *
   * Null when the backend holds nothing, or something other than male or
   * female (Attendees' `UNSPECIFIED`). Optional on the wire: a server, or a
   * roster cache, from before this field reads as null.
   */
  gender?: Gender | null;
}

/** The two values both people backends can express. */
export type Gender = 'male' | 'female';

/**
 * Somebody Planning Center knows, offered as a candidate for the roster.
 *
 * Deliberately not filtered by grade or by "is a child": those filters are
 * wrong at exactly the edges a hand-picked roster exists for. Both facts are
 * shown so the person choosing can see what they are picking.
 */
export interface PcoPersonSearchResult {
  pcoPersonId: string;
  /** Which backend found them — the search fans out once two are connected. */
  backendId?: BackendId;
  /** Tally student id, so a caller can tell who is already on the roster. */
  id: string;
  firstName: string;
  lastName: string;
  /** Null when Planning Center holds no grade and no graduation year for them. */
  grade: number | null;
  child: boolean;
  status: StudentStatus;
}

/** The fields the roster deliberately withholds, fetched one person at a time. */
export interface PcoPersonDetails {
  pcoPersonId: string;
  /** Which backend answered — and whose write-back the flags below describe. */
  backendId?: BackendId;
  contactName: string | null;
  contactPhone: string | null;
  contactEmail: string | null;
  allergies: string | null;
  /**
   * The birthday with its year — `YYYY-MM-DD` — or `MM-DD` when Planning
   * Center's year for them is the 1885 it keeps for a birthday nobody knows the
   * year of. Null when there is no birthdate at all.
   *
   * The one field here that `Student.birthday` also carries, in a shorter form:
   * the roster drops the year for every row, and this read restores it for one
   * student at a time — which is the same bargain as the allergy note and the
   * parent's phone number, both of which are far more than a year of birth.
   *
   * The two shapes are the two Tally *writes* (`composeBirthday`), so a form
   * opens on exactly what it would send back, and a leader who can see the year
   * can correct it.
   */
  birthdate: string | null;
  /**
   * Whether Planning Center has an adult in this student's household at all,
   * irrespective of whether anybody has put a number on them.
   *
   * The two ways a student ends up unreachable are fixed in different places: a
   * parent with no phone number is a number somebody can add, while a student
   * with no household is a family that has to be built in Planning Center
   * first. A screen that offered the same action for both would send half of
   * the people using it somewhere that cannot help them.
   */
  householdAdult: boolean;
  /**
   * Whether Tally may add that contact itself right now — an adult to hang it
   * off, *and* `PCO_WRITE_BACK=full`.
   *
   * Answered by the server because the browser can see neither half. False is
   * the ordinary case: write-back defaults to `create`, which permits pushing a
   * new visitor upstream and nothing else.
   */
  contactWritable: boolean;
  /**
   * Whether this student's managed fields — name, grade, allergies — may be
   * edited from Tally, which is `PCO_WRITE_BACK=full` and nothing else.
   *
   * Not the same gate as `contactWritable`, which also needs an adult in the
   * household to write onto. The student editor reads this one: a name is
   * perfectly editable on a student whose family is not on file.
   */
  profileWritable: boolean;
  /**
   * Whether Tally may build this student a family — create the parent, and the
   * household if Planning Center has none for them — which is `full` *and*
   * nobody on file yet.
   *
   * The mirror image of `contactWritable`: exactly one of the two is ever true
   * on a `full` install, because a household either has an adult to put a
   * number on or it does not. That is what lets one screen offer "add a number"
   * and "add an adult" from the same place without deciding which it is.
   */
  adultCreatable: boolean;
}

/**
 * What the Settings screen shows about the connection.
 *
 * Asked for, not watched. There is no `config/pcoSync` document any more:
 * the old sweep wrote its progress into Firestore so a bar could follow it,
 * which lit up every core-team member's phone on a schedule. A read has no
 * progress to follow, and "is it working" is a question somebody asks.
 */
export interface PcoStatus {
  configured: boolean;
  reachable: boolean;
  /** Null when everything is fine; otherwise the reason, in plain language. */
  problem: string | null;
  writeBack: PcoWriteBackMode;
  /** Seconds a read may be reused server-side. `0` means the cache is off. */
  cacheTtlSeconds: number;
  /** True when the API root is not Planning Center's own — a proxy, cache or test rig. */
  baseUrlOverridden: boolean;
  /** How many of Tally's roster entries Planning Center could actually name. */
  peopleVisible: number | null;
  /** How many it could not: deleted upstream, merged, or no longer readable. */
  unresolved: number;
  /**
   * Active students with no Planning Center person yet — the rows the Students
   * screen marks "Queued". Reported even when the connection is broken, because
   * a queue that is not moving is the thing worth seeing.
   */
  queued: number;
  /**
   * Active students waiting for somebody to approve them on the Review screen.
   * Counted apart from `queued` because nothing about them is stuck: a family
   * who registered themselves is held on purpose until a person has looked.
   */
  heldForReview: number;
  /** The settings actually in force, whatever their source. */
  settings: PcoEffectiveSettings;
}

/**
 * One backend's connection report, from `getBackendStatuses` — every backend
 * Tally knows, connected or not, which is what lets the Settings screen show
 * Attendees before it is configured with the problem named.
 */
export interface BackendStatus {
  backendId: BackendId;
  displayName: string;
  /** Switched on and fully configured. */
  enabled: boolean;
  configured: boolean;
  reachable: boolean;
  problem: string | null;
  writeBack: PcoWriteBackMode;
  cacheTtlSeconds: number;
  peopleVisible: number | null;
  unresolved: number;
  /** Present only on an enabled backend. */
  capabilities: {
    writeBack: PcoWriteBackMode;
    adultCreatable: boolean;
    mergeAware: boolean;
    mergeSupported: boolean;
    listsSupported: boolean;
    historyImportSupported: boolean;
    attendancePushSupported: boolean;
  } | null;
  /** The effective settings, shaped per backend. */
  settings: Record<string, unknown>;
}

export interface BackendStatuses {
  backends: BackendStatus[];
  /** Where a student Tally creates gets pushed. */
  defaultPushBackend: BackendId;
  /** Active students no backend holds yet — a deployment-wide count. */
  queued: number;
  /** Of those, the ones nobody has approved yet rather than the ones stuck. */
  heldForReview: number;
}

/**
 * The non-secret settings the server is running on right now.
 *
 * "Effective" rather than "saved": these are the deploy-time parameters with
 * whatever the core team has saved layered over them, which is the only version
 * anybody should be shown. A form filled in from the *saved* document would
 * silently misrepresent a fresh install, where nothing is saved and everything
 * still has a value.
 */
export interface PcoEffectiveSettings {
  minGrade: number;
  maxGrade: number;
  writeBack: PcoWriteBackMode;
  cacheTtlSeconds: number;
  /** The API root. Non-secret: an address, not a credential. */
  baseUrl: string;
  /** True when `config/planningCenter` is what these came from. */
  managedInApp: boolean;
}

/**
 * `config/planningCenter` as stored.
 *
 * Every field is written, and cleared fields are written as `''` rather than
 * removed — the server treats an absent key as "no opinion, use the deployed
 * value" and an empty one as "the leader deliberately cleared this", and the
 * difference is the only way to *remove* a counselor list from Settings.
 *
 * The Personal Access Token is not here. It cannot be: this document is written
 * by a browser, and a credential a browser can write is a credential a browser
 * can read.
 */
export interface PcoRuntimeConfigDoc {
  minGrade: number;
  maxGrade: number;
  writeBack: PcoWriteBackMode;
  cacheTtlSeconds: number;
  /** Admin-only, and flagged everywhere it is not the real Planning Center. */
  baseUrl: string;
  updatedAt: Timestamp | null;
  updatedBy: string | null;
}

/**
 * The browser-writable half of the Attendees configuration —
 * `config/attendees32`, the `PcoRuntimeConfigDoc` reasoning applied to the
 * second backend. The DRF token is not here and cannot be: this document is
 * written by a browser, and a credential a browser can write is a credential
 * a browser can read.
 */
export interface A32RuntimeConfigDoc {
  /** The off switch. Absent counts as on — being configured is the real gate. */
  enabled: boolean;
  /** Admin-only: every Attendees request carries the token to this address. */
  baseUrl: string;
  divisionId: string;
  minGrade: number;
  maxGrade: number;
  writeBack: PcoWriteBackMode;
  cacheTtlSeconds: number;
  updatedAt: Timestamp | null;
  updatedBy: string | null;
}

/** Cross-backend settings — `config/backends`. */
export interface BackendsConfigDoc {
  /** Which backend receives the students Tally creates. Absent means `pco`. */
  defaultPushBackend: BackendId;
  updatedAt: Timestamp | null;
  updatedBy: string | null;
}

/* -------------------------------------------------------------------------- */
/* When Planning Center will not answer                                        */
/* -------------------------------------------------------------------------- */

/**
 * The request that failed, as the server recorded it.
 *
 * Mirrors `PcoRequestTrace` in functions/src/pco/client.ts. `Authorization` is
 * replaced with `[redacted]` before it leaves the function, so this is safe to
 * put on a clipboard — which is the entire point of it existing.
 */
export interface PcoDebugRequest {
  method: string;
  url: string;
  headers: Record<string, string>;
  /** Sends made, including the first. More than one means retries happened. */
  attempts: number;
}

/** The response that failed. Mirrors `PcoResponseTrace` in the functions. */
export interface PcoDebugResponse {
  status: number;
  statusText: string;
  headers: Record<string, string>;
  body: string;
  bodyTruncated: boolean;
  durationMs: number;
}

export type PcoFailureKind = 'api' | 'network' | 'unknown';

/**
 * What the server attached to a failed Planning Center callable.
 *
 * Mirrors `PcoErrorDebug` in functions/src/pco/debug.ts, and arrives as the
 * `details` of a `FunctionsError`. Absent whenever the failure never reached
 * Planning Center at all — an expired session, a browser with no network — so
 * every reader of this treats it as optional.
 */
export interface PcoErrorDebug {
  kind: PcoFailureKind;
  operation: string;
  occurredAt: string;
  message: string;
  request: PcoDebugRequest | null;
  response: PcoDebugResponse | null;
  errors: string[];
}

/**
 * A failed Planning Center call as a screen holds it: the sentence to show,
 * and everything behind the sentence for the panel under it.
 *
 * Built by `pcoErrorReport` from whatever was thrown, so a screen has one shape
 * to render whether Planning Center returned a 500, the session expired, or the
 * phone is in a car park with no signal.
 */
export interface PcoErrorReport {
  /** The one line the banner shows. */
  message: string;
  /** The callable's error code — `functions/unavailable` — when there was one. */
  code: string | null;
  /** Noted by the browser, because a local failure has no server timestamp. */
  reportedAt: string;
  /** Null when the failure never got as far as Planning Center. */
  debug: PcoErrorDebug | null;
}

/**
 * One Planning Center list, as the roster picker shows it.
 *
 * `totalPeople` is what turns "list 1234567" into a decision somebody can make.
 * `invalid` and `refreshedAt` are here because they answer the question this
 * feature otherwise generates: a student missing from Tally is usually a list
 * whose rules broke, or one that has not been refreshed since the spring.
 */
export interface PcoList {
  id: string;
  name: string;
  description: string | null;
  /** Members as of the last refresh, or null when Planning Center did not say. */
  totalPeople: number | null;
  refreshedAt: Date | null;
  autoRefresh: boolean;
  invalid: boolean;
  starred: boolean;
}

/**
 * One Check-Ins event, as the import picker shows it.
 *
 * Check-Ins is the other Planning Center product: the door kiosk that has been
 * counting the church's gatherings since before Tally. Each row carries enough
 * history — how many nights, how many check-ins, since when — to recognise the
 * right event before anything is written, which is the whole job of a picker.
 */
export interface CheckInsEventSummary {
  id: string;
  name: string;
  /** As Planning Center spells it: "Weekly", "Daily", "None". */
  frequency: string | null;
  /** Gatherings on record upstream. */
  gatheringCount: number;
  /** Attendee check-ins across the event's whole history. */
  checkInCount: number;
  /** ISO instant of the first recorded gathering, or null for none yet. */
  firstGatheringAt: string | null;
  /** True when this event's chain already exists in Tally. */
  alreadyImported: boolean;
}

/**
 * What one Check-Ins import did — every count a leader needs to believe the
 * history arrived whole, including what was deliberately skipped and why it
 * is not missing. Mirrors `CheckInsImportSummary` in functions/src/pco.
 */
export interface CheckInsImportSummary {
  pcoEventId: string;
  eventName: string;
  /** The chain's root document id — also its `chainKey`. */
  rootEventId: string;
  gatherings: {
    found: number;
    created: number;
    existing: number;
    /** Nights nobody attended — holiday weeks. Not imported, by design. */
    skippedEmpty: number;
  };
  students: { found: number; added: number; existing: number };
  checkIns: {
    found: number;
    written: number;
    /** Rows left alone because a counselor wrote them in Tally itself. */
    kept: number;
    skippedVolunteers: number;
    skippedOneTimeGuests: number;
    duplicatesCollapsed: number;
  };
  warnings: string[];
}

/**
 * The backend id scheme lives in src/lib/backendIds.ts — shared verbatim with
 * the Cloud Functions — and is re-exported here because this module is where
 * every screen already looks for it.
 */
export {
  BACKEND_IDS,
  BACKEND_PREFIXES,
  PCO_ID_PREFIX,
  isBackendId,
  pcoStudentId,
  personIdFromStudentId,
  studentIdFor,
} from '@/lib/backendIds';
export { parseStudentId };
export type { BackendId };

/** What screens call each backend. Sentences build around these. */
/* Stryker disable all: static — see docs/mutation-testing.md. */
export const BACKEND_LABELS: Record<BackendId, string> = {
  pco: 'Planning Center',
  a32: 'Attendees',
};
/* Stryker restore all */

/** A student, in whatever shape the linkage has reached this screen in. */
export type LinkableStudent = Pick<Student, 'id' | 'pcoPersonId'> & {
  upstreamBackend?: BackendId | null;
  upstreamPersonId?: string | null;
};

/**
 * Which backend holds a student and who they are in it, or null for a visitor
 * no push has landed on.
 *
 * The id prefix is the claim when there is one; the server-written linkage
 * fields answer for a visitor document, with the legacy `pcoPersonId` still
 * meaning Planning Center. Both halves come from here together on purpose —
 * deriving the backend from the prefix and the person id from `pcoPersonId`
 * gave a pair that disagreed for every Attendees student, because
 * `personIdFromStudentId` answers for Planning Center and nothing else.
 */
export function linkageOfStudent(
  student: LinkableStudent,
): { backendId: BackendId; personId: string } | null {
  const parsed = parseStudentId(student.id);
  if (parsed) return parsed;
  if (student.upstreamBackend && student.upstreamPersonId) {
    return { backendId: student.upstreamBackend, personId: student.upstreamPersonId };
  }
  return student.pcoPersonId ? { backendId: 'pco', personId: student.pcoPersonId } : null;
}

/** Which backend holds a student, or null for a visitor no push has landed on. */
export function backendOfStudent(student: LinkableStudent): BackendId | null {
  return linkageOfStudent(student)?.backendId ?? null;
}

/**
 * Who this student is upstream, whichever backend holds them.
 *
 * Not `personIdFromStudentId`: that one is the Planning Center compatibility
 * helper and answers null for an `a32_` id by design. Reaching for it here is
 * what left every Attendees student's parent contact and allergy note behind a
 * screen that said there was nothing to look up.
 */
export function personIdOfStudent(student: LinkableStudent): string | null {
  return linkageOfStudent(student)?.personId ?? null;
}

/**
 * The name a sentence about this student's backend should use.
 *
 * Falls back to Planning Center for a student no backend holds, because that
 * is where an unlinked student has always been said to be going — the queued
 * badge, the push button — and where the server still sends them unless a
 * leader has picked otherwise.
 */
export function backendLabelOf(student: LinkableStudent): string {
  return BACKEND_LABELS[backendOfStudent(student) ?? 'pco'];
}

/* -------------------------------------------------------------------------- */
/* Derived view models                                                         */
/* -------------------------------------------------------------------------- */

/**
 * Advisory flags rendered as badges on a roster row.
 *
 * All of them are "worth knowing", none of them stops a check-in: nothing in
 * Tally decides whether a student may be marked present.
 */
export type RosterWarning = 'incomplete-profile' | 'allergy' | 'record-missing';

export interface RosterEntry {
  student: Student;
  /**
   * True for a record whose student is not on the roster.
   *
   * The register outlives the roster: a student merged or removed upstream
   * since the night was taken still has their attendance document, and it is
   * still a head count. `student` is then a placeholder built from the record
   * — no name, no grade — and the row reads "Former student", exactly as the
   * event page and an archived night list it. See `formerStudent`.
   */
  former: boolean;
  /**
   * True when the prediction expects this student tonight — they attended at
   * least `predictiveMinAttended` of the last `predictiveOfLastN` instances of
   * this series. Deliberately independent of `attendance`: checking someone in
   * must not change which slice of the roster they belong to.
   */
  isRecent: boolean;
  /**
   * True when this student has been to this gathering before — or, for an event
   * with no history of its own to read, to anything Tally has counted. Unlike
   * `isRecent` this *does* include being checked in right now: it answers "does
   * this student belong to this gathering at all", and a visitor at the door
   * does as of tonight. Always false when there is nothing to measure against;
   * see `ParticipationSource`.
   */
  hasParticipated: boolean;
  /** Present when the student is already checked in to this event. */
  attendance: AttendanceRecord | null;
  /** Present for one-off events with an RSVP roster. */
  rsvp: Rsvp | null;
  warnings: RosterWarning[];
  /** How many of the last N instances of this series the student attended. */
  recentHits: number;
  /** Denominator for `recentHits` — how many past instances were considered. */
  recentWindow: number;
}

export interface MiaStudent {
  student: Student;
  /** Consecutive misses of `gatheringKey`, never pooled across the calendar. */
  consecutiveMisses: number;
  /** When they were last at *this* gathering. */
  lastAttendedAt: Date | null;
  lastAttendedEventTitle: string | null;
  /**
   * The chain of repeats they have drifted from — `chainKey` — or null for a
   * student the window has not seen at anything, who belongs to none of them.
   */
  gatheringKey: string | null;
  /** That chain's name, for a row that has to say which one it means. */
  gatheringTitle: string | null;
  /**
   * How many *other* gatherings they are also missing from. Zero in a
   * single-gathering view; only the merged list can count above it.
   */
  alsoMissingCount: number;
  /**
   * Set on a gathering row whose student the loaded window has seen *nowhere*
   * — not at any other gathering, not at a one-off — since their last visit
   * here (the date this carries). The minority of rows where "missing from
   * Sunday Kids" may really mean "missing from everything", pre-marked so the
   * reader sees it while scanning rather than after pressing something.
   */
  notSeenAnywhereSince?: Date;
  /**
   * The other gathering that has seen them most recently since their last visit
   * here, if one has: they stopped coming to *this*, and not to everything.
   * Never set together with `notSeenAnywhereSince`.
   */
  seenElsewhere?: { title: string; at: Date };
  /**
   * Set on an unseen row that exists because a moved-on release said the
   * ministry still expects this student somewhere and nowhere has seen them
   * since: the chain they were released from, its title (null when that chain
   * is outside the loaded window), and when. Absent on every other row.
   */
  release?: { chainKey: string; fromTitle: string | null; at: Date };
}

export interface NewVisitor {
  student: Student;
  firstEventId: string;
  /**
   * Null when the loaded window holds no event that can be named — the row
   * renders `NewVisitors.unknownEvent` in its place. A sentence cannot live
   * here: this shape is built by a pure module with no catalogue to read.
   */
  firstEventTitle: string | null;
  firstAttendedAt: Date;
  /**
   * The gathering they first walked into, or null when that was a one-off (or
   * when the loaded window cannot say).
   */
  gatheringKey: string | null;
  /** True when we met them at a one-off rather than at a regular gathering. */
  viaOneOff: boolean;
  /**
   * They came the night the gathering itself began, with a room full of people
   * who were just as new. Counted for the gathering, not named as a new face.
   */
  atOpening: boolean;
}

/**
 * One past instance of a series, with what is known about who attended it.
 *
 * `presentStudentIds` is usually the whole register, but it is not promised to
 * be. A screen that only cares about one student — the profile, which answers
 * "was *this* student here?" for a year of nights — is allowed to build these
 * from that student's own attendance records, in which case the set holds at
 * most them and says nothing about anybody else.
 *
 * `held` exists because of that. "Did this gathering happen?" cannot be answered
 * by asking whether the set is empty once the set might be a projection: a night
 * the student missed and a night nobody came to both look like `{}`, and the
 * difference between them is a phone call to a family that has missed nothing.
 * Build it from the register when reading the whole register, and from the
 * skipped-nights registry when reading one student's own. `wasHeld` reads this
 * and never the set.
 */
export interface EventAttendanceSnapshot {
  event: TallyEvent;
  /**
   * Everybody who was checked in. This is the head count, and check-out does
   * not touch it — every metric built on attendance reads this and only this.
   */
  presentStudentIds: ReadonlySet<string>;
  /** The subset who were checked out. Always a subset of the above. */
  checkedOutStudentIds: ReadonlySet<string>;
  /** Whether anybody at all was checked in. Never inferred from the set above. */
  held: boolean;
}
