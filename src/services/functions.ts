/**
 * Callable Cloud Function clients.
 *
 * Anything that needs the Planning Center credentials runs server-side: the
 * Personal Access Token must never reach a browser, and Planning Center does
 * not serve CORS headers for API clients anyway. These wrappers are the app's
 * only door into that code.
 */
import { getFunctions, httpsCallable, connectFunctionsEmulator } from 'firebase/functions';
import { USE_EMULATORS, firebaseApp } from '@/lib/firebase';
import { ROSTER_DEADLINES_MS } from '@/lib/rosterLadder';
import type { SettleParkedRequest, SettleParkedResponse } from '@/lib/kioskSettle';
import type {
  BackendId,
  BackendStatuses,
  CheckInsEventSummary,
  CheckInsImportSummary,
  PcoPersonSearchResult,
  PcoRosterPerson,
  PcoStatus,
  PcoPersonDetails,
  Role,
} from '@/types';

/**
 * A Planning Center list on the wire.
 *
 * Identical to `PcoList` in @/types except that `refreshedAt` is still an ISO
 * string — a callable's payload is JSON, so the conversion to a `Date` happens
 * once, in `src/services/planningCenter.ts`, rather than at every render.
 */
export interface PcoListPayload {
  id: string;
  name: string;
  description: string | null;
  totalPeople: number | null;
  refreshedAt: string | null;
  autoRefresh: boolean;
  invalid: boolean;
  starred: boolean;
}

const functions = getFunctions(firebaseApp);

if (USE_EMULATORS) {
  const host = import.meta.env.VITE_EMULATOR_HOST || '127.0.0.1';
  const port = Number(import.meta.env.VITE_EMULATOR_FUNCTIONS_PORT ?? 5001);
  connectFunctionsEmulator(functions, host, port);
}

/**
 * A gathering as the person being added to it would name it.
 *
 * `oneOffAt` is epoch millis on a one-off and null on a chain, because "the
 * retreat" and "the retreat on the 12th" are different grants and the
 * difference is invisible to whoever was given one. Formatted on this side:
 * the server has no idea what language the reader reads.
 */
export interface GatheringName {
  title: string;
  oneOffAt: number | null;
}

export interface ProvisionAccessResult {
  /** `granted` — a `users/{uid}` document now exists and is active. */
  status: 'granted' | 'not-on-roster' | 'inactive';
  role: Role | null;
  message: string;
  /**
   * The gatherings the invitation asked for, as titles, and what became of
   * them. Both absent on every sign-in that redeemed nothing, which is every
   * sign-in after the first.
   */
  placed?: GatheringName[];
  skipped?: GatheringName[];
  /** The groups it asked for, by name — or `church-wide`, which a screen names itself. */
  placedGroups?: string[];
  skippedGroups?: string[];
}

/**
 * Exchanges a freshly authenticated session for a Tally profile.
 *
 * A counselor who has just signed in has a Firebase uid but no `users/{uid}`
 * document — and cannot create one, because rules forbid self-granted access.
 * This callable decides from Tally's own records — the seeded admin list and
 * the invitations an admin wrote — and provisions the profile server-side. The
 * role never comes from anything the caller sent.
 */
export const provisionAccess = httpsCallable<void, ProvisionAccessResult>(
  functions,
  'provisionAccess',
);

/**
 * The addresses the deployment pins as admins. Admin-only, read when the Team
 * screen draws rather than cached anywhere — a deploy-time fact must not
 * outlive the deploy on a document.
 */
export const listPinnedAdmins = httpsCallable<void, { emails: string[] }>(
  functions,
  'listPinnedAdmins',
);

/* -------------------------------------------------------------------------- */
/* The print server                                                            */
/* -------------------------------------------------------------------------- */

/**
 * Where the kiosks print over Wi-Fi. Core and up. The address is kept where
 * the core team can read it back; the token goes to a document no client can
 * read, which is why this is a callable and not a write. A blank or absent
 * token keeps the one already saved; `null` removes the print server, and
 * every kiosk goes back to USB at its next poll. See
 * functions/src/kiosk/printServer.ts.
 */
export const setPrintServer = httpsCallable<
  { url: string; token?: string } | null,
  { status: 'saved' | 'cleared' }
>(functions, 'setPrintServer');

/** An admin opening the kiosks' break glass for a day, closing it, or having read the notice. */
export const changeKioskBreakGlass = httpsCallable<
  { change: 'open' | 'close' | 'seen' },
  { status: 'ok' }
>(functions, 'changeKioskBreakGlass');

/* -------------------------------------------------------------------------- */
/* Invitations                                                                 */
/* -------------------------------------------------------------------------- */

/** What a token is worth: a long life to send, or ten minutes on a screen. */
export type InviteLife = 'link' | 'qr';

export interface MintedInvitation {
  /** `link_<hash>` — the row's id, which changes every time it is re-minted. */
  id: string;
  /** The half that is never stored. Shown once, then gone for good. */
  token: string;
  /** Epoch millis. */
  expiresAt: number;
}

/**
 * Mints an invite link. Core and up; every link grants counselor.
 *
 * The token comes back exactly once and is never recoverable — Tally keeps
 * only its hash — so a screen that has it must use it before it navigates.
 */
export const createInvitationLink = httpsCallable<
  /** `role` is what they become in each place named, and counselor when omitted. */
  { label: string; gatherings?: string[]; groups?: string[]; life?: InviteLife; role?: Role },
  MintedInvitation
>(functions, 'createInvitationLink');

/**
 * Sets what somebody is in one place: Church-wide, a group, or one event.
 * `null` takes them out of it. The place `admins` takes `admin` or `null`.
 */
export const setMembership = httpsCallable<
  { uid: string; place: string; role: Role | null },
  { status: 'ok' }
>(functions, 'setMembership');

/** Deletes a group, off every event and out of everybody's roles. */
export const deleteGroup = httpsCallable<{ group: string }, { status: 'ok' }>(
  functions,
  'deleteGroup',
);

/**
 * Extends a link, or mints the short-lived token behind a QR.
 *
 * The same act either way: a new token, and the previous one stops working.
 * The row's id changes with it, which is what the returned `id` is for.
 */
export const refreshInvitationLink = httpsCallable<
  { id: string; life: InviteLife },
  MintedInvitation
>(functions, 'refreshInvitationLink');

/**
 * What a link says before anybody signs in. Unauthenticated: the person
 * holding it has no account yet, and being asked to sign in before being told
 * what for is how a volunteer decides a link is phishing.
 */
export type LinkStatus = 'ok' | 'expired' | 'spent' | 'stopped' | 'not-found';

/** What a link opens, as much of it as somebody signed out may be told. */
export interface InvitationPreview {
  /** `stopped` is a link whose maker is no longer on the team. */
  status: LinkStatus;
  /** The inviter's display name, or null when Tally has no name for them. */
  invitedByName: string | null;
  /** The gatherings it is for — never keys, and only while the link opens. */
  gatherings: GatheringName[];
  /** The groups it is for, the same way. Absent from a server older than groups. */
  groups?: string[];
}

export const readInvitation = httpsCallable<{ token: string }, InvitationPreview>(
  functions,
  'readInvitation',
);

/**
 * Spends a link, after the join screen has named the account out loud.
 *
 * Never called on arrival: a phone's default Google account is not always the
 * one its owner meant, and a link that granted silently would turn a refusal
 * fixed in ten seconds into a wrong identity only an admin can undo.
 */
export const redeemInvitation = httpsCallable<
  { token: string },
  ProvisionAccessResult & { linkStatus: LinkStatus }
>(functions, 'redeemInvitation');

/* -------------------------------------------------------------------------- */
/* Reading people                                                              */
/* -------------------------------------------------------------------------- */

/**
 * One backend's slice of a fanned-out roster read: counts and a sentence,
 * never a second copy of the people. What lets the app treat "Attendees is
 * down" as one banner instead of a blank roster.
 */
export interface RosterBackendStatus {
  backendId: BackendId;
  displayName: string;
  ok: boolean;
  /** Why it failed, in plain language. Null when `ok`. */
  error: string | null;
  people: number;
  unresolved: number;
  missing: number;
  cached: boolean;
  fetchedAt: string;
}

export interface RosterResponse {
  people: PcoRosterPerson[];
  /**
   * Roster entries whose Planning Center person could not be read — deleted or
   * merged upstream. Reported rather than dropped, because these are students
   * somebody put on the roster on purpose.
   */
  unresolved: string[];
  /**
   * Merges the server followed while reading: each student now rides under the
   * surviving record's row, and the membership document has been repointed.
   * Optional so an older server answering without it still parses.
   */
  relinks?: Array<{ fromPersonId: string; toPersonId: string }>;
  /**
   * `unresolved` entries that are known gone — deleted upstream, or merged
   * with the trail ending dead. Their membership documents are frozen for
   * check-ins until somebody removes or re-creates them. Optional so an older
   * server answering without it still parses.
   */
  missing?: string[];
  /** True when Planning Center was not asked, because a recent answer was reused. */
  cached: boolean;
  fetchedAt: string;
  /** Seconds an answer may be reused server-side. `0` means never. */
  cacheTtlSeconds: number;
  /**
   * Each connected backend's own outcome — exactly one entry per enabled
   * backend. Optional so an older server answering without it still parses;
   * absent means the whole answer came from one place, as it always did.
   */
  perBackend?: RosterBackendStatus[];
}

/**
 * One handle per deadline, because `httpsCallable` bakes the timeout in at
 * creation and a handle rebuilt per call would be rebuilt a few hundred times
 * an hour for nothing.
 */
const rosterHandles = new Map<number, ReturnType<typeof rosterHandle>>();

function rosterHandle(timeoutMs: number) {
  return httpsCallable<{ force?: boolean } | void, RosterResponse>(functions, 'getRoster', {
    timeout: timeoutMs,
  });
}

/**
 * The roster: Tally's own membership, with Planning Center's names on it.
 *
 * Who is on it comes from `students/` — a decision somebody made in this app.
 * What they are called comes from Planning Center, read on demand and stored
 * nowhere. Names and grades only; parent contact and allergies are a separate
 * call.
 *
 * ## Why the deadline is an argument
 *
 * A callable runs on the SDK's 70-second default unless told otherwise, and
 * this function is allowed 120 (`functions/src/index.ts`). A cold read of
 * several hundred people can therefore finish server-side and still be reported
 * to the screen as unreachable — which is exactly what a check-in desk met on
 * the first production Sunday, and why nothing is reported as unreachable on
 * this side any earlier than the server would give up itself.
 *
 * The caller escalates rather than picking one number, and why is written down
 * where the numbers are: `@/lib/rosterLadder`. `DataProvider` walks that ladder.
 *
 * An omitted deadline is the last rung: a caller making a single attempt wants
 * the server's whole budget, never less.
 */
export function getRoster(
  data: { force?: boolean } = {},
  options: { timeoutMs?: number } = {},
): Promise<{ data: RosterResponse }> {
  const timeoutMs = options.timeoutMs ?? ROSTER_DEADLINES_MS[ROSTER_DEADLINES_MS.length - 1]!;
  let handle = rosterHandles.get(timeoutMs);
  if (!handle) {
    handle = rosterHandle(timeoutMs);
    rosterHandles.set(timeoutMs, handle);
  }
  return handle(data);
}

/**
 * One student's attendance, filtered server-side by what the caller may see.
 *
 * A callable rather than a query, and not for performance. A collection-group
 * query can only be authorised at a wildcard path, where no rule can ask which
 * gathering a record belongs to — and the same wildcard also matches an
 * ordinary subcollection query, so the rule that made the profile's history
 * possible was granting `list` over every restricted register besides. Both
 * facts point the same way: deny the wildcard, and ask somewhere that can
 * filter. See `functions/src/index.ts`.
 */
export const getStudentAttendance = httpsCallable<
  {
    studentId: string;
    /** Milliseconds. The cheap form: which nights, since when. */
    since?: number;
    /** The paged form. Serialisable, unlike the snapshot cursor it replaces. */
    cursor?: { checkedInAt: number; path: string } | null;
    pageSize?: number;
  },
  {
    eventIds?: string[];
    records?: Array<{ eventId: string; id: string; data: Record<string, unknown> }>;
    cursor?: { checkedInAt: number; path: string } | null;
    hasMore?: boolean;
    /** Chains left out because the caller is not on them. */
    withheld: string[];
  }
>(functions, 'getStudentAttendance');

/** What one student's details are asked for by. See `getPersonDetails`. */
export interface PersonDetailsRequest {
  /** The old request shape: a bare person id, which has always meant
   *  Planning Center. Kept for exactly that meaning. */
  pcoPersonId?: string;
  /**
   * The shape every screen should send: the student's own document id. The
   * server reads the linkage and asks whichever backend holds the person —
   * the caller does not have to know.
   */
  studentId?: string;
  /**
   * Skip the server's held answer.
   *
   * For after a *write*, and only then. The screens that add an adult or a
   * number re-read the moment the write lands, which is well inside the few
   * seconds a read may be reused for — and the answer they would get back is
   * the one from before their own edit, on the one screen where that reads as
   * "it did not work".
   */
  force?: boolean;
}

/** The one-at-a-time read, kept for a single student and for the fallback. */
const callPersonDetails = httpsCallable<PersonDetailsRequest, PcoPersonDetails | null>(
  functions,
  'getPersonDetails',
);

interface PersonDetailsBatchResponse {
  details: Record<string, PcoPersonDetails | null>;
  errors: Record<string, { code: string; message: string }>;
}

const callPersonDetailsBatch = httpsCallable<
  { students: ReadonlyArray<{ studentId: string; force?: boolean }> },
  PersonDetailsBatchResponse
>(functions, 'getPersonDetailsBatch');

/* -------------------------------------------------------------------------- */
/* Collecting person reads into one call                                       */
/* -------------------------------------------------------------------------- */

/**
 * How long a read waits for company before it goes.
 *
 * The dashboard's three call lists mount their rows in more than one commit —
 * the roster lands, then the contact statuses, and each pass adds rows — so a
 * microtask would send two or three batches where one would do. A window this
 * short is under a frame at 60Hz and merges the lot; nobody can perceive it,
 * and the alternative is what this exists to stop.
 */
const BATCH_WINDOW_MS = 12;

/** A backstop well under the server's own cap, which is 100. */
const MAX_PER_BATCH = 50;

interface Waiting {
  force: boolean;
  /**
   * Kept for the fallback and nothing else. The batch dispatches on the student
   * id alone, but the deployment the fallback exists for is an old one — and an
   * old enough server reads only this field, and has always taken it to mean
   * Planning Center. Dropping it would make the fallback fail exactly where it
   * is needed.
   */
  pcoPersonId?: string;
  promise: Promise<{ data: PcoPersonDetails | null }>;
  settle: (value: { data: PcoPersonDetails | null }) => void;
  fail: (error: unknown) => void;
}

/** Reads collected for the next flush, keyed by student id. */
const queued = new Map<string, Waiting>();
/** Reads already sent and not yet settled, so a late row joins rather than asks. */
const inFlight = new Map<string, Promise<{ data: PcoPersonDetails | null }>>();
let flushTimer: ReturnType<typeof setTimeout> | null = null;

/**
 * Set once a batch call comes back `not-found`, which can only mean this
 * deployment's functions predate `getPersonDetailsBatch` — the handler is
 * written never to return that code for a student it could not resolve.
 *
 * A `firebase deploy` publishes hosting before the new function finishes being
 * created, so there is a minute after every release in which a browser holding
 * the new bundle is talking to the old backend. Without this the whole
 * dashboard reads "could not reach Planning Center" for that minute. Latched
 * rather than re-tested per batch, so an old backend costs one wasted call for
 * the life of the tab instead of one per burst.
 */
let batchUnavailable = false;

/** A rejection whose `code` the hooks can read, same as a callable's. */
function failure(code: string, message: string): Error & { code: string } {
  return Object.assign(new Error(message), { code });
}

function flush(): void {
  flushTimer = null;
  const batch = [...queued.entries()].slice(0, MAX_PER_BATCH);
  for (const [studentId] of batch) queued.delete(studentId);
  // Anything over the cap waits for the next window rather than being dropped.
  if (queued.size > 0) schedule();
  if (batch.length === 0) return;

  for (const [studentId, entry] of batch) {
    inFlight.set(studentId, entry.promise);
    const done = (): void => {
      if (inFlight.get(studentId) === entry.promise) inFlight.delete(studentId);
    };
    entry.promise.then(done, done);
  }

  const single = (studentId: string, entry: Waiting): void => {
    callPersonDetails({
      studentId,
      ...(entry.pcoPersonId ? { pcoPersonId: entry.pcoPersonId } : {}),
      ...(entry.force ? { force: true } : {}),
    }).then(
      (response) => entry.settle({ data: response.data }),
      (cause: unknown) => entry.fail(cause),
    );
  };

  if (batchUnavailable) {
    for (const [studentId, entry] of batch) single(studentId, entry);
    return;
  }

  callPersonDetailsBatch({
    students: batch.map(([studentId, entry]) => ({
      studentId,
      ...(entry.force ? { force: true } : {}),
    })),
  }).then(
    (response) => {
      // Read defensively: a body missing either map would otherwise throw in
      // here, after the batch has been taken off the queue, and leave every
      // row's promise pending for the life of the tab.
      const details = response.data?.details ?? {};
      const errors = response.data?.errors ?? {};
      for (const [studentId, entry] of batch) {
        if (studentId in details) {
          entry.settle({ data: details[studentId] ?? null });
          continue;
        }
        const reported = errors[studentId];
        entry.fail(
          reported
            ? failure(reported.code, reported.message)
            : failure('internal', 'The read came back without an answer for this student.'),
        );
      }
    },
    (cause: unknown) => {
      /*
       * `not-found` from the batch itself is the deploy window described above,
       * and the one failure worth paying a second round trip for. Everything
       * else — a rate limit, a refused credential, an outage — is answered by
       * asking again the same way, which is what the row's own "Try again" is
       * for; re-issuing fifty individual calls would turn one refusal into
       * fifty.
       */
      const code = (cause as { code?: string })?.code ?? '';
      if (!code.includes('not-found')) {
        for (const [, entry] of batch) entry.fail(cause);
        return;
      }
      batchUnavailable = true;
      for (const [studentId, entry] of batch) single(studentId, entry);
    },
  );
}

function schedule(): void {
  if (flushTimer !== null) return;
  flushTimer = setTimeout(flush, BATCH_WINDOW_MS);
}

/**
 * Drops what is queued and in the air, so a scenario starts from nothing.
 *
 * A test seam and only that: nothing here holds anything personal — student
 * ids, and answers on their way to a hook that keeps its own memo — so there is
 * no production moment that needs it.
 */
export function resetPersonDetailsBatching(): void {
  if (flushTimer !== null) clearTimeout(flushTimer);
  flushTimer = null;
  queued.clear();
  inFlight.clear();
  batchUnavailable = false;
}

/**
 * Parent contact and allergies for one student — asked for one at a time, and
 * sent for a screenful at a time.
 *
 * Split from the roster so a door volunteer's device never receives a minor's
 * parent's phone number: the screen they are on does not ask. The allergy line
 * it *does* ask for comes from `getAllergyNotes`, which carries that and
 * nothing else.
 *
 * The signature is a callable's, deliberately: every caller asks about the one
 * student it is rendering, and none of them knows this exists. What changed is
 * underneath. `FollowUpActions` sits on every row of the dashboard's three call
 * lists, so a leader opening it on a Sunday evening fired one invocation per
 * row — bursts of several hundred, each one re-reading the caller's `users`
 * document, building its own backend registry, and asking Planning Center for a
 * household the row above it had just fetched. Collecting the reads of one
 * frame into a single `getPersonDetailsBatch` makes twenty rows one call.
 *
 * Two students are two entries; two *rows* for one student are one. That second
 * case is not hypothetical — a new visitor who has since missed three
 * gatherings is on two of the three lists at once, and the memo in
 * `usePersonDetails` cannot collapse them because it is only written when an
 * answer lands, which is after both rows have already asked.
 *
 * A `force` read never joins an unforced one already in the air: the whole
 * point of `force` is that it follows a write, and the answer being waited on
 * is the state from before it.
 *
 * A request with no `studentId` goes straight out on its own. That is the bare
 * `pcoPersonId` shape, which the batch does not speak — the server dispatches a
 * batch entry on the student id and the linkage behind it.
 */
export function getPersonDetails(
  request: PersonDetailsRequest,
): Promise<{ data: PcoPersonDetails | null }> {
  const studentId = request.studentId?.trim() ?? '';
  if (!studentId) return callPersonDetails(request).then((response) => ({ data: response.data }));

  const force = request.force === true;

  const waiting = queued.get(studentId);
  if (waiting) {
    // A forced read arriving before the flush upgrades the one already queued
    // rather than starting a second: what comes back is fresh enough for both.
    if (force) waiting.force = true;
    return waiting.promise;
  }

  if (!force) {
    const held = inFlight.get(studentId);
    if (held) return held;
  }

  let settle!: Waiting['settle'];
  let fail!: Waiting['fail'];
  const promise = new Promise<{ data: PcoPersonDetails | null }>((resolve, reject) => {
    settle = resolve;
    fail = reject;
  });
  queued.set(studentId, { force, pcoPersonId: request.pcoPersonId, promise, settle, fail });
  schedule();
  return promise;
}

export interface AllergyNotesResponse {
  /**
   * Planning Center person id -> the allergy line on file. Only people who have
   * one are present, and a person Planning Center could not be asked about is
   * absent rather than empty — which the badge reads the same way, by saying
   * `Allergy` on its own.
   */
  notes: Record<string, string>;
}

/**
 * The allergy line for the students a roster row has already flagged.
 *
 * The one detail read a door volunteer's device is allowed to make, and the
 * narrowest one in the app: a line of text per person, for people the caller
 * names, and nothing else about them — no parent, no number, no household. That
 * is what lets it sit behind `requireMember` rather than the core-team gate, and
 * a `counselor` who only ever sees the check-in screen is exactly who it is for.
 */
export const getAllergyNotes = httpsCallable<
  {
    /** Bare ids, which have always meant Planning Center. */
    pcoPersonIds?: readonly string[];
    /** The mixed-roster shape: each person named with their backend. */
    personKeys?: ReadonlyArray<{ backendId: BackendId; personId: string }>;
  },
  AllergyNotesResponse
>(functions, 'getAllergyNotes');

export interface ParentContactStatusResponse {
  /**
   * Student id -> whether Planning Center holds a way to reach an adult in that
   * student's household. A student the roster could not resolve is absent
   * rather than `false`: "we could not look" is not "nobody is there".
   */
  reachable: Record<string, boolean>;
  /** Roster entries whose Planning Center person could not be read. */
  unresolved: string[];
  /** True when Planning Center was not asked, because a recent answer was reused. */
  cached: boolean;
  fetchedAt: string;
}

/**
 * Which students nobody can be reached about — the insights screen's
 * "incomplete profiles" list.
 *
 * A boolean each and nothing more: the whole list is students with no contact
 * details, so there are none to send. The roster cannot answer this itself
 * (`PcoRosterPerson.profileComplete` is `null` for exactly this reason) because
 * finding a parent means reading households, and that is not work a counselor
 * should wait through at a door.
 */
export const getParentContactStatus = httpsCallable<
  { force?: boolean } | void,
  ParentContactStatusResponse
>(functions, 'getParentContactStatus');

/**
 * What Settings shows about the connection, asked for rather than watched.
 *
 * Also carries the settings actually in force, which is what the editor opens
 * filled in with. The browser cannot work those out for itself: they are the
 * deployed parameters with the saved document layered over them, and only the
 * server can see both halves.
 */
export const getPlanningCenterStatus = httpsCallable<{ force?: boolean } | void, PcoStatus>(
  functions,
  'getPlanningCenterStatus',
);

/**
 * Every backend Tally knows — connected or not — with its connection report,
 * capabilities and effective settings, plus which backend a new student gets
 * pushed to. The Settings screen's one call: it has to show Attendees before
 * Attendees is configured, with the problem named, which is exactly what the
 * PCO-scoped status above cannot say.
 */
export const getBackendStatuses = httpsCallable<{ force?: boolean } | void, BackendStatuses>(
  functions,
  'getBackendStatuses',
);

/**
 * The Planning Center lists this church has, for the roster picker.
 *
 * Read-only by necessity: the API has no way to create a list or to change who
 * is on one. Tally chooses among what Planning Center already has.
 */
export const listPlanningCenterLists = httpsCallable<
  { search?: string; limit?: number } | void,
  { lists: PcoListPayload[] }
>(functions, 'listPlanningCenterLists');

/* -------------------------------------------------------------------------- */
/* Building the roster                                                         */
/* -------------------------------------------------------------------------- */

/**
 * Finds somebody in Planning Center to put on the roster.
 *
 * Searches the whole church directory, so it is core team only — a door
 * volunteer has no reason to hold a view of the congregation.
 */
/** One backend's outcome of a fanned-out search — no counts, the rows say it. */
export interface SearchBackendStatus {
  backendId: BackendId;
  displayName: string;
  ok: boolean;
  error: string | null;
}

export const searchPlanningCenterPeople = httpsCallable<
  {
    query: string;
    /** Ask one backend only. Omitted, the search asks every enabled backend. */
    backendId?: BackendId;
  },
  { people: PcoPersonSearchResult[]; perBackend?: SearchBackendStatus[] }
>(functions, 'searchPlanningCenterPeople');

/**
 * Puts a Planning Center person on the roster.
 *
 * A callable rather than a Firestore write because the document id *is* the
 * claim — `students/pco_123` says "this row is Planning Center person 123" —
 * and the rules forbid a browser asserting that. The server checks the person
 * exists upstream before writing it.
 */
export const addRosterMember = httpsCallable<
  {
    /** The person's id in their own backend — bare, without the doc prefix. */
    pcoPersonId: string;
    /** Which backend holds them. Omitted means Planning Center, as it always did. */
    backendId?: BackendId;
  },
  { status: 'added' | 'restored' | 'already-on-roster'; studentId: string }
>(functions, 'addRosterMember');

/**
 * Takes somebody off the roster.
 *
 * Deactivation, not deletion: every attendance record points at a student id,
 * so erasing the row would drop past head counts and leave history pointing at
 * nobody.
 */
export const removeRosterMember = httpsCallable<{ studentId: string }, { status: 'removed' }>(
  functions,
  'removeRosterMember',
);

/**
 * Copies everybody on a Planning Center list onto the roster, once.
 *
 * The way off list-as-roster for a church that was running Tally that way, and
 * a shortcut for one that keeps a list for its own reasons. A copy rather than
 * a link, because a list is a saved query whose membership moves on its own.
 */
export const importPlanningCenterList = httpsCallable<
  { listId: string },
  { added: number; restored: number; alreadyOnRoster: number; total: number }
>(functions, 'importPlanningCenterList');

/** Drops the server's cached roster, for a leader who just changed something upstream. */
export const refreshPlanningCenter = httpsCallable<void, { status: 'ok' }>(
  functions,
  'refreshPlanningCenter',
);

/* -------------------------------------------------------------------------- */
/* Check-Ins history import                                                    */
/* -------------------------------------------------------------------------- */

/**
 * The Check-Ins events this church could import — the door kiosk's own list,
 * each with enough history attached to recognise the right one. Core team
 * only; the Check-Ins API is read-only, so this can see and never touch.
 */
export const listCheckInsEvents = httpsCallable<
  { backendId?: BackendId } | void,
  { events: CheckInsEventSummary[] }
>(functions, 'listCheckInsEvents');

/**
 * Imports one Check-Ins event's whole history: every gathering anybody
 * attended, everyone who attended one, and every check-in — as ordinary Tally
 * events, roster members and attendance records. Idempotent; re-running tops
 * the chain up and never overwrites anything a leader has edited in Tally.
 *
 * The client-side timeout is stretched to match the server's: a long history
 * is a minute or two of reads, and the default 70 seconds would abandon the
 * browser's wait — not the import — partway through.
 */
export const importCheckInsEvent = httpsCallable<
  {
    /** The event's id in its own backend — a Check-Ins event id, a meet slug. */
    pcoEventId: string;
    /** Which backend's history. Omitted means Planning Center, as it always did. */
    backendId?: BackendId;
  },
  CheckInsImportSummary
>(functions, 'importCheckInsEvent', { timeout: 540_000 });

export interface PushStudentResult {
  status: 'created' | 'updated' | 'skipped';
  pcoPersonId: string | null;
  message: string;
}

/**
 * Pushes one Tally-created student into Planning Center. Used by the core team
 * when they finish a visitor's profile during an event.
 */
export const pushStudentToPlanningCenter = httpsCallable<
  {
    studentId: string;
    /**
     * Send this unlinked student to a named backend instead of the deployment's
     * default. A student already linked ignores it — they push to their own.
     */
    backendId?: BackendId;
  },
  PushStudentResult
>(functions, 'pushStudentToPlanningCenter');

export interface RecreateStudentResult {
  status:
    | 'no-student'
    | 'not-linked'
    | 'disabled'
    | 'still-there'
    | 'relinked'
    | 'needs-details'
    | 'recreated';
  message: string;
  pcoPersonId?: string;
  /** The student id to carry on with — changes when the membership migrated. */
  studentId?: string;
}

/**
 * Puts a person back in Planning Center for a student whose record died there
 * — the sanctioned thaw for an attendance freeze. Careful by design: a record
 * that still exists only clears the flag, and a merge with a living primary
 * relinks instead of creating the duplicate the admin just cleaned up. A
 * `pco_…` student's document holds no name, so `needs-details` asks the
 * caller to supply one.
 */
export const recreatePlanningCenterPerson = httpsCallable<
  { studentId: string; firstName?: string; lastName?: string; grade?: number },
  RecreateStudentResult
>(functions, 'recreatePlanningCenterPerson');

export interface SetParentContactResult {
  status:
    | 'updated'
    | 'already-set'
    | 'disabled'
    | 'no-student'
    | 'not-in-planning-center'
    | 'no-household-adult'
    | 'nothing-to-write';
  /** The adult it landed on, when there was one. */
  contactName: string | null;
  wrote: ('phone' | 'email')[];
  /** Left alone because Planning Center already had one. */
  skipped: ('phone' | 'email')[];
  message: string;
}

/**
 * Adds a parent's phone number or email to a student's household upstream.
 *
 * Far narrower than its name suggests, and deliberately so: it writes onto an
 * adult Planning Center *already* has in the household, and it cannot create a
 * person, a household or a membership. A student whose family is not on file
 * has no write path at all — `PcoPersonDetails.householdAdult` is how a screen
 * knows to link out to Planning Center instead of offering a form.
 *
 * Off unless `PCO_WRITE_BACK=full`, which is not the default. Check
 * `contactWritable` before showing anything that calls this; the server refuses
 * either way, but offering a form and then refusing it is a worse answer than
 * not offering it.
 */
export const setParentContact = httpsCallable<
  { studentId: string; phone?: string | null; email?: string | null },
  SetParentContactResult
>(functions, 'setParentContact');

/** An adult Planning Center already has, offered back before a duplicate is made. */
export interface ExistingPerson {
  pcoPersonId: string;
  name: string;
  /** Whether they already have a phone or an email on file. */
  reachable: boolean;
}

export interface AddParentResult {
  status:
    | 'added'
    | 'existing-people'
    | 'disabled'
    | 'no-student'
    | 'not-in-planning-center'
    | 'already-has-adult'
    | 'not-an-adult'
    | 'nothing-to-write';
  contactName: string | null;
  parentPersonId: string | null;
  createdPerson: boolean;
  createdHousehold: boolean;
  wrote: ('phone' | 'email')[];
  skipped: ('phone' | 'email')[];
  /** Only on `existing-people`: who Planning Center already has by that name. */
  candidates: ExistingPerson[];
  message: string;
}

/**
 * Builds a student a family: a parent, and a household if they have none.
 *
 * The one call that creates a *person*, and the reason it takes two rounds. Sent
 * a name, it first searches Planning Center for adults who already have it and
 * returns them as `existing-people` rather than creating a second record for
 * somebody the church already knows — a parent is nearly always already in
 * People, just not linked to their child. The caller then sends back either
 * `personId` (that is them) or `createNew: true` (it is not).
 *
 * Off unless `PCO_WRITE_BACK=full`, and refused outright once the household has
 * an adult — that is `setParentContact`'s job. Check
 * `PcoPersonDetails.adultCreatable` before offering the form.
 */
export const addParent = httpsCallable<
  {
    studentId: string;
    /** An adult chosen from a previous `existing-people` answer. */
    personId?: string | null;
    firstName?: string | null;
    /** Defaults server-side to the student's own last name. */
    lastName?: string | null;
    phone?: string | null;
    email?: string | null;
    /** Set once somebody has seen the candidates and still wants a new person. */
    createNew?: boolean;
  },
  AddParentResult
>(functions, 'addParent');

export interface UpdateStudentProfileResult {
  status:
    | 'updated'
    | 'unchanged'
    | 'disabled'
    | 'no-student'
    | 'not-in-planning-center'
    | 'invalid';
  /** Planning Center attribute names this call wrote. Empty unless `updated`. */
  wrote: string[];
  message: string;
  /**
   * The student's roster row as Planning Center now holds it — the same shape
   * `getRoster` returns, and the reason a save no longer waits for one.
   *
   * Hand it to `applyRosterPerson` from `useData`; that is the whole update.
   * Optional so an older server answering without it still parses, and null
   * when the write never reached a person.
   */
  person?: PcoRosterPerson | null;
}

/**
 * Saves the Edit profile form for a student Planning Center already has.
 *
 * The edit goes straight upstream and nothing is written to Firestore on the
 * way: a linked student's name, grade and allergies are Planning Center's, and
 * a copy kept in Tally would be shown by nothing — `mergeRoster` reads those
 * fields off the roster — and pushed back over a later correction.
 *
 * Every field is optional and an omitted one is left alone. Off unless
 * `PCO_WRITE_BACK=full`; check `PcoPersonDetails.profileWritable` before
 * offering an editable form, for the same reason as `setParentContact`.
 */
export const updateStudentProfile = httpsCallable<
  {
    studentId: string;
    /** The plain first name — never the `Benson “蔡秉洲”` composite. */
    firstName?: string;
    nickname?: string | null;
    lastName?: string;
    grade?: number;
    gender?: 'male' | 'female';
    allergies?: string | null;
    /**
     * `MM-DD` to change the day and keep the year Planning Center holds, or
     * `YYYY-MM-DD` to set the whole date — which is the only way to fill in a
     * blank one, since there is then no year to keep. Build it with
     * `composeBirthday`. No `null`: this field cannot be cleared from Tally.
     */
    birthday?: string;
  },
  UpdateStudentProfileResult
>(functions, 'updateStudentProfile');

/**
 * Asks for one student's queued edits to be sent, now.
 *
 * The device that made the edit doing what a Firestore trigger used to: the
 * job document is already written and the sweep would take it eventually, and
 * this is how it goes in a second instead. It is an optimisation and nothing
 * else — a failure here costs latency, never an edit, because the durable
 * record was written before this was called.
 *
 * By student rather than by job, which is what folds a leader correcting their
 * own typo into one upstream write.
 */
export const drainStudentEdits = httpsCallable<{ studentId: string }, { states: string[] }>(
  functions,
  'drainStudentEdits',
);

/**
 * Drains the profile-edit queue now, rather than waiting for the sweep.
 *
 * The callable twin of the schedule that owns it, on the same pattern as
 * `pushPendingVisitors` beside `pushPendingStudents`. Admin only, and the wide
 * one: `drainStudentEdits` above is what an ordinary save calls, for one
 * child. What this can do, the schedule does anyway — but it decides *when*
 * the whole church database is talked to at once, and pacing is the reason
 * the sweep takes small batches at all.
 */
export const drainUpstreamEditsNow = httpsCallable<
  { limit?: number } | void,
  { ran: number; swept: number }
>(functions, 'drainUpstreamEditsNow');

export interface PushPendingResult {
  pushed: number;
  skipped: number;
  errors: number;
}

/**
 * Retries every visitor whose push has not landed.
 *
 * The queue only ever holds students created while Planning Center was
 * unreachable or write-back was off — both things a person notices — so this is
 * a button rather than a schedule.
 */
export const pushPendingVisitors = httpsCallable<void, PushPendingResult>(
  functions,
  'pushPendingVisitors',
);

/* -------------------------------------------------------------------------- */
/* Occurrences                                                                 */
/* -------------------------------------------------------------------------- */

export interface MaterializeOccurrenceResult {
  /** The document id — the same one the app was already showing. */
  id: string;
  /** False when another device got there first. Not a failure. */
  created: boolean;
}

/**
 * Turns a projected gathering into a document.
 *
 * Server-side because the calendar is computed and `events` is core-team
 * writable, while check-in is a counselor's job. The request is a question, not
 * a payload: it names a chain and an instant, and the server refuses unless its
 * own projection agrees that the occurrence exists. See
 * `functions/src/occurrences.ts`.
 *
 * Called through `ensureMaterialized` in `services/events.ts` rather than
 * directly — a gathering that already has a document must not cost a round trip.
 */
export const materializeOccurrence = httpsCallable<
  { chain: string; startAt: number },
  MaterializeOccurrenceResult
>(functions, 'materializeOccurrence');

/** What a delete is aimed at. Mirrors `DeletionTarget` in functions/src/eventDeletion.ts. */
export type DeletionTarget =
  /** One gathering, whatever else shares its chain. */
  | { scope: 'event'; eventId: string }
  /** Every gathering in one chain of repeats — see `chainKey` in `lib/materialize`. */
  | { scope: 'chain'; chain: string };

export interface DeletionSummary {
  /** Event documents removed, or that would be. */
  events: number;
  /** Attendance records that go with them. The number a confirmation leads with. */
  checkIns: number;
  rsvps: number;
  /** One-off gatherings that were borrowing this chain's regulars and will stop. */
  unlinked: number;
  /** What the gathering is called, taken from its latest instance. */
  title: string | null;
}

/**
 * Erases a gathering, or a whole chain of them, and everything filed under it.
 *
 * Server-side for a reason the rules cannot fix: the core team may already
 * delete an event document, but deleting a document does not delete its
 * subcollections, and the attendance left behind is unreachable from every
 * screen while still being counted by every collection-group query. Sweeping
 * that from a browser means a multi-thousand-write loop on a phone at a church
 * door, and a phone that goes through a tunnel halfway leaves exactly the mess
 * the sweep was for.
 *
 * With `preview` it writes nothing and only counts, through the same code path
 * — which is what lets the confirmation dialog promise a number that the delete
 * then honours. Called through `previewEventDeletion` / `deleteEvents` in
 * `services/events.ts`.
 */
export const deleteEvents = httpsCallable<
  DeletionTarget & { preview?: boolean },
  DeletionSummary
>(functions, 'deleteEvents');

/* -------------------------------------------------------------------------- */
/* Kiosk                                                                      */
/* -------------------------------------------------------------------------- */

/**
 * A staff member vouching for the code a kiosk is displaying. The kiosk then
 * collects a session bound to *this caller's* uid — its check-ins are theirs.
 * Any active member may approve; attendance writes need counselor anyway.
 */
export const approveKioskPairing = httpsCallable<
  /** `name` is what whoever pairs the kiosk calls it; optional, and the core team may rename it. */
  { code: string; name?: string },
  { status: 'approved' | 'not-found' | 'expired' }
>(functions, 'approveKioskPairing');

/**
 * A pairing minted ready, for a tablet that will come up with nobody at it.
 *
 * The same act of vouching as `approveKioskPairing`, in the other order: the
 * code and secret are made here and go into a managed tablet's start URL, so a
 * device that was factory reset in an office boots straight into a paired
 * kiosk. See `docs/tablet-management.md` §6.4.
 *
 * What comes back is a credential. It is shown once, it lives an hour, and it
 * does not belong on the public staging page — only in the one field of the
 * device policy that carries the kiosk's URL.
 */
export const createKioskPairingLink = httpsCallable<
  { name?: string } | void,
  | { status: 'created'; code: string; secret: string; expiresInSeconds: number }
  | { status: 'busy' }
>(functions, 'createKioskPairingLink');

/**
 * The core team deciding about a record the lobby kiosk could not land: let it
 * go, with their name on it, or record it now that the reason it was parked
 * has gone. A child's arrival and pickup settle together. See
 * functions/src/kiosk/settle.ts.
 */
export const settleParkedKioskRecord = httpsCallable<SettleParkedRequest, SettleParkedResponse>(
  functions,
  'settleParkedKioskRecord',
);

/**
 * Rebuilds the kiosk's search-by-phone index from the backends' household
 * numbers. Only the last four digits of anything are ever stored — see
 * docs/data-model.md. The kiosk also triggers this itself when it finds the
 * stored index stale, so the button exists for "we just fixed a number and
 * the family is standing here".
 */
export const refreshKioskPhoneIndex = httpsCallable<
  { force?: boolean } | void,
  { students: number; entries: number; builtAt: string }
>(functions, 'refreshKioskPhoneIndex');

/** Mirrors `SigningStatus` in functions/src/kiosk/signing.ts. */
export interface KioskStatus {
  state: 'ok' | 'denied' | 'unknown';
  /**
   * Which deployment answered, and as whom. Either may be null — there is no
   * metadata server on a laptop or in the emulator.
   */
  project: string | null;
  serviceAccount: string | null;
  problem: string | null;
  remedy: string | null;
  /** The remedy as a command to paste into a terminal, when it can be written. */
  command: string | null;
}

/**
 * Whether this project can sign a kiosk token at all.
 *
 * Worth asking on a screen rather than leaving to a deploy checklist because
 * the failure is silent everywhere else: pairing simply never completes, and
 * the reason only ever reaches the function logs.
 */
export const getKioskStatus = httpsCallable<void, KioskStatus>(functions, 'getKioskStatus');

/* -------------------------------------------------------------------------- */
/* Reviewing what the kiosk recorded                                           */
/* -------------------------------------------------------------------------- */

/** Mirrors `ReviewStudentSummary` in functions/src/kiosk/review.ts. */
export interface ReviewStudentSummary {
  studentId: string;
  firstName: string;
  lastName: string;
  grade: number | null;
  /** False when the name lives in a backend rather than in Tally. */
  known: boolean;
  status: 'active' | 'inactive';
  /**
   * Whether the church already finds this roster row under the family's own
   * four digits — the strongest evidence the screen can offer that two rows
   * are one child, and evidence rather than a verdict. Optional so an older
   * callable's answer still typechecks; absent reads as "no signal".
   */
  sharesFamilyDigits?: boolean;
}

/** Mirrors `PendingRegistrationChild` in functions/src/kiosk/review.ts. */
export interface PendingRegistrationChild {
  firstName: string;
  lastName: string;
  grade: number | null;
  studentId: string | null;
  pendingReview: boolean;
  /** Set once a reviewer folded this child into a row that was already there. */
  mergedIntoStudentId: string | null;
  /** Who they were folded into, named — resolved by the callable, not inferred. */
  mergedInto?: ReviewStudentSummary | null;
  allergies: string | null;
  possibleDuplicates: ReviewStudentSummary[];
  /**
   * People the church already has under this name and grade who are *not* on
   * Tally's roster.
   *
   * The other half of the same question `possibleDuplicates` asks. Absent from
   * an older callable, which reads the same as "we did not find out" — the card
   * shows no group for it and claims nothing.
   */
  upstreamCandidates?: StudentCandidate[];
  /** The backend person this child is already linked to, if the push ran. */
  upstreamPersonId?: string | null;
  /** Who they were linked to before anybody looked — a counselor's quick-add. */
  linkedTo?: { personId: string; name: string } | null;
  /**
   * How the family typed this child, when a reviewer has since corrected them.
   *
   * Null when nobody has — and absent entirely from an older callable, which is
   * the same thing. The card stops claiming to be "the form as the family
   * filled it in" the moment this is set, and shows what was typed instead.
   */
  typedAs?: { firstName: string; lastName: string; grade: number | null } | null;
}

/** Mirrors `StudentCandidate` in functions/src/pco/pushStudents.ts. */
export interface StudentCandidate {
  personId: string;
  name: string;
  grade: number | null;
  /** The one an unattended push would have linked to. A fact, not advice. */
  wouldMatch: boolean;
}

/** Mirrors `HouseholdSummary` in functions/src/pco/household.ts. */
export interface HouseholdSummary {
  id: string;
  name: string;
  /** Everyone else in it — two families are often given the same name. */
  memberNames: string[];
}

/** Mirrors `AdultCandidate` in functions/src/pco/household.ts. */
export interface AdultCandidate {
  personId: string;
  name: string;
  /** Whether the backend already has a way to reach them. */
  reachable: boolean;
  /** Whether one of their numbers is the one the family typed at the kiosk. */
  corroborated: boolean;
  /**
   * The families this adult heads, present only when there is more than one.
   *
   * Absent is the ordinary case and means there is nothing to choose between —
   * the backend hydrates this past the threshold that makes the question real.
   */
  households?: HouseholdSummary[];
}

/** Mirrors `SameFamilyHint` in functions/src/kiosk/review.ts. */
export interface SameFamilyHint {
  registrationId: string;
  guardianName: string;
  childNames: string[];
  registeredAt: number | null;
  /**
   * How many of their children still share a name with a roster row nobody has
   * decided about. Grouping is held while this is above zero, for the same
   * reason their own card's approve button is: a press here would push them.
   * Optional so an older callable's answer still typechecks.
   */
  unsettledChildren?: number;
}

/** Mirrors `PendingRegistration` in functions/src/kiosk/review.ts. */
export interface PendingRegistration {
  registrationId: string;
  /**
   * Where the card came from. `'counselor'` is a parent contact taken at a door
   * beside a quick-added visitor — that child is already on the roster and
   * already queued upstream, so the adult is the only thing waiting.
   *
   * `'qr'` is legacy: the retired phone form's records, draining on the 30-day TTL.
   */
  source: 'kiosk' | 'qr' | 'counselor';
  eventId: string | null;
  registeredAt: number | null;
  /** Milliseconds until the record is swept. Negative means overdue. */
  expiresInMs: number | null;
  guardian: { firstName: string; lastName: string; phone: string } | null;
  /**
   * The adult's name as the family typed it, when a reviewer corrected it.
   * The number they typed is deliberately never kept; `phoneCorrected` says
   * that one was replaced, which is all a second reviewer needs.
   */
  typedGuardianName?: { firstName: string; lastName: string } | null;
  phoneCorrected?: boolean;
  last4: string;
  children: PendingRegistrationChild[];
  anchors: ReviewStudentSummary[];
  /**
   * Adults the backend already has under the guardian's name.
   *
   * The decision the backend would otherwise make alone, brought forward to
   * somebody who can make it properly. `corroborated` marks the one it would
   * have chosen by itself — their number matches what the family typed.
   *
   * Optional so an older callable's answer still typechecks, and empty is never
   * evidence that the guardian is new: it is equally "write-back is not full"
   * and "the backend did not answer".
   */
  guardianCandidates?: AdultCandidate[];
  /** Other pending registrations that typed this family's phone number. */
  sameFamily?: SameFamilyHint[];
  settled: boolean;
  lastError: string | null;
  /**
   * Which half of the last approval did not finish.
   *
   * The two halves want opposite instruments: children a backend refused are
   * worth retrying, since the usual cause is an outage that has passed; an
   * adult it refused usually cannot be retried into working, and the move that
   * ends the job is to finish without them. Null on older records, which the
   * screen reads as "offer both".
   */
  lastErrorKind?: 'children' | 'guardian' | 'both' | null;
}

/**
 * Families who put themselves on the roster at the kiosk, waiting for somebody
 * to say yes.
 *
 * The one call in Tally that answers with a parent's phone number, which is why
 * it is core team only and why the collection behind it has no client read path
 * at all. See functions/src/kiosk/review.ts and docs/data-model.md.
 */
export const listPendingRegistrations = httpsCallable<void, PendingRegistration[]>(
  functions,
  'listPendingRegistrations',
);

/** Mirrors `RecordVisitorParentResult` in functions/src/kiosk/visitorParent.ts. */
export interface RecordVisitorParentResult {
  status: 'recorded' | 'already-recorded';
  /** The digits the family can type at the lobby kiosk from now on. */
  last4: string;
  message: string;
}

/**
 * The optional second half of a quick-add: a parent's name and number, taken at
 * the door and held for the Review screen.
 *
 * Never on the critical path. The student and their check-in are already
 * written by the time this is called, so a failure here costs the number and
 * nothing else — which is why the modal reports it as its own sentence rather
 * than as a failed check-in.
 *
 * A callable rather than a write because there is no document in Tally a client
 * may put a parent's details on, deliberately: `noMirroredPersonalData` in
 * `firestore.rules` refuses them on a student, and the registration collection
 * a member of the team may read is nothing at all.
 */
export const recordVisitorParent = httpsCallable<
  {
    studentId: string;
    /** Minted per press of Save; re-sent on a retry so a lost answer cannot double it. */
    registrationId: string;
    guardian: { firstName: string; lastName: string; phone: string };
    /** The gathering they were just checked into, for the reviewer's context. */
    eventId?: string | null;
  },
  RecordVisitorParentResult
>(functions, 'recordVisitorParent');

/** Mirrors `ApproveRegistrationResult` in functions/src/kiosk/review.ts. */
export interface ApproveRegistrationResult {
  status: 'approved' | 'partial' | 'not-found';
  pushed: number;
  failed: number;
  guardian: string;
  message: string;
}

/**
 * Puts an approved family into the church's people database — every child, then
 * one household for the lot. Idempotent: pressing it again finishes a job that
 * half-finished.
 */
export const approveRegistration = httpsCallable<
  {
    registrationId: string;
    /**
     * Finish without the adult.
     *
     * For the family whose guardian write the backend refuses for a reason no
     * retry can fix — usually a number it already holds for somebody outside
     * this household. Without this the record can only be retried for ever or
     * discarded, and discarding a family whose children are already upstream
     * leaves them there with nothing attached. Never sent by default: the
     * parent's details are lost with the record.
     */
    withoutGuardian?: boolean;
    /**
     * Other registrations that are the same family, approved with this one.
     *
     * One push, one household, one adult. Two cards sharing a phone number are
     * a family who came back, and approving them one at a time is what left one
     * parent at the head of two households upstream.
     */
    withRegistrationIds?: string[];
    /**
     * The adult the reviewer picked out of `guardianCandidates`.
     *
     * Sent, it *is* the answer — the backend does no matching of its own. This
     * is how a reviewer says "yes, that is her, she has changed her number",
     * which no amount of phone corroboration will ever reach.
     */
    guardianPersonId?: string | null;
    /**
     * The reviewer saw the candidates and said none of them is the parent.
     *
     * Different from sending nothing, which means nobody was asked: this
     * suppresses the backend's own guess, so a deliberate new person is created
     * even where a name and a number would have matched.
     */
    createNewGuardian?: boolean;
    /**
     * Who each child already is, where a reviewer answered.
     *
     * Keyed by the child's own student id. A child left out is pushed exactly
     * as they always were — the backend's own name-and-grade match — so an old
     * bundle, or a card where nothing was ambiguous, behaves unchanged.
     */
    childDecisions?: { studentId: string; personId?: string; createNew?: boolean }[];
    /** Which of the adult's families the lot joins, when a reviewer picked. */
    guardianHouseholdId?: string | null;
    /** The reviewer saw the families and said none of them is this one. */
    createNewHousehold?: boolean;
    /** What to call a family the reviewer asked to create. */
    newHouseholdName?: string | null;
  },
  ApproveRegistrationResult
>(functions, 'approveRegistration');

/** Mirrors `DiscardRegistrationResult` in functions/src/kiosk/review.ts. */
export interface DiscardRegistrationResult {
  status: 'discarded' | 'not-found';
  deactivated: number;
  message: string;
}

/**
 * Takes a registration off the roster and forgets the phone number. The
 * students go inactive rather than away — attendance records point at them.
 */
export const discardRegistration = httpsCallable<
  { registrationId: string },
  DiscardRegistrationResult
>(functions, 'discardRegistration');

/** Mirrors `AmendRegistrationResult` in functions/src/kiosk/amend.ts. */
export interface AmendRegistrationResult {
  status: 'amended' | 'unchanged' | 'not-found' | 'refused';
  /**
   * How many roster rows the corrected name now collides with, or null for an
   * amendment that cannot have changed any. A correction can *create* the
   * collision this screen exists to catch, and the person who just typed it is
   * the one who will not be expecting that.
   */
  possibleDuplicates: number | null;
  /** Whether the four digits the family types at the kiosk moved. */
  last4Changed: boolean;
  message: string;
}

/**
 * Corrects one person on a family who has not been approved yet.
 *
 * One person per call — a child by their index on the registration, or the
 * adult — and every field of them, because a cleared grade and a cleared
 * allergy note are answers rather than omissions.
 *
 * Considerably more than a field write, which is why it is a callable: a
 * corrected name re-runs the roster duplicate scan (a fixed spelling can reveal
 * the collision the door missed), and a corrected number moves the family
 * between buckets in the kiosk's phone index — into the digits they will type
 * next week, and out of the ones that are now a stranger's.
 */
export const amendRegistration = httpsCallable<
  {
    registrationId: string;
    child?: {
      index: number;
      firstName: string;
      lastName: string;
      grade: number | null;
      allergies: string | null;
    };
    guardian?: { firstName: string; lastName: string; phone: string };
  },
  AmendRegistrationResult
>(functions, 'amendRegistration');

/** Mirrors `MergeStudentsResult` in functions/src/backends/mergeStudents.ts. */
export interface MergeStudentsResult {
  status: 'merged' | 'refused';
  keeperId: string;
  foldId: string;
  message: string;
}

/**
 * Two roster rows, one child — or, with `undo`, that decision reversed.
 *
 * Tally's roster only. A duplicate that already reached Planning Center is
 * still there afterwards; merging people in the church's database is done in
 * the church's database, and Tally follows it on the next read.
 */
export const mergeStudents = httpsCallable<
  { keeperId?: string; foldId: string; undo?: boolean },
  MergeStudentsResult
>(functions, 'mergeStudents');
