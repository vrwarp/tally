/**
 * Reading people out of an Attendees server, on demand.
 *
 * The same two-question split as the Planning Center flows: who is on the
 * roster is Tally's (`students/` documents); what those people are called is
 * the backend's, asked when needed and held for at most `cacheTtlSeconds`.
 * Nothing here writes to Firestore, and nothing here stores a name, a grade
 * or a parent's phone number.
 *
 * The read shape differs from Planning Center in one structural way: the
 * `datagrid_data_attendee` sweep returns whole attendees — contacts, family
 * edges and all riding on each row — so the roster, the allergy notes and
 * the who-can-be-reached question are all answered from one cached sweep
 * instead of three differently-shaped queries.
 */
import type { A32Config } from '../config.js';
import { cacheKey, type TtlCache } from '../pco/cache.js';
import { loadGradeScale } from './grades.js';
import { loadRelations } from './relations.js';
import type { AdultContactStatus, PersonDetails, PersonSearchResult, RosterResult } from '../pco/roster.js';
import { studentIdFor } from '../generated/backendIds.js';
import {
  A32_FULL_WALK,
  isA32GoneError,
  mapA32Reads,
  startEarly,
  type A32Client,
  getA32Attendee,
} from './client.js';
import {
  a32GradeIndex,
  gradeOf,
  allergiesOf,
  contactsOf,
  displayFirstNameOf,
  findContactCandidates,
  fullBirthdayOf,
  mapAttendeeToRosterPerson,
  adultContactOf,
  statusOf,
} from './mapping.js';
import { followA32PersonLink } from './personLink.js';
import { A32_FAMILY_CATEGORY, API, type A32Attendee, type A32FolkAttendee } from './types.js';

export interface A32FlowOptions {
  client: A32Client;
  config: A32Config;
  cache: TtlCache;
  now?: Date;
  force?: boolean;
}

/**
 * People fetched one at a time when the sweep did not carry them — a row
 * soft-deleted upstream, mostly. Same cap and same reasoning as the Planning
 * Center roster: past it the remaining ids are reported, never dropped.
 */
const MAX_INDIVIDUAL_LOOKUPS = 60;

/** Search results: enough to choose from, few enough for a phone. */
const MAX_SEARCH_RESULTS = 25;

/* -------------------------------------------------------------------------- */
/* The cached sweeps                                                           */
/* -------------------------------------------------------------------------- */

export function orgSweepCacheKey(baseUrl: string): string {
  return cacheKey({ kind: 'a32-org', base: baseUrl });
}

export function personDetailsCacheKey(baseUrl: string, personId: string): string {
  return cacheKey({ kind: 'a32-person', base: baseUrl, id: personId });
}

/**
 * The whole organization, one paginated sweep, indexed by attendee id. Every
 * cold roster read waits on this, so its pages overlap rather than queue.
 */
async function sweepOrganization(client: A32Client): Promise<Map<string, A32Attendee>> {
  const byId = new Map<string, A32Attendee>();
  for await (const page of client.paginate<A32Attendee>(API.attendee, undefined, A32_FULL_WALK)) {
    for (const attendee of page.data) byId.set(attendee.id, attendee);
  }
  return byId;
}

export function cachedSweep(options: A32FlowOptions): Promise<Map<string, A32Attendee>> {
  return options.cache.get(
    orgSweepCacheKey(options.config.baseUrl),
    () => sweepOrganization(options.client),
    options.force,
  );
}

/* -------------------------------------------------------------------------- */
/* The roster                                                                  */
/* -------------------------------------------------------------------------- */

/** What one straggler lookup learned — applied by `fetchRoster`, in roster order. */
type StragglerOutcome =
  | { kind: 'live'; attendee: A32Attendee }
  | { kind: 'relink'; personId: string; toPersonId: string; attendee: A32Attendee }
  | { kind: 'missing'; personId: string }
  | { kind: 'unresolved'; personId: string };

export async function fetchRoster(
  options: A32FlowOptions & { personIds: readonly string[] },
): Promise<RosterResult> {
  const { cache } = options;
  const now = options.now ?? new Date();
  const wanted = [...new Set(options.personIds)].sort();

  if (wanted.length === 0) {
    return { people: [], unresolved: [], relinks: [], missing: [], cached: true, fetchedAt: now.toISOString() };
  }

  const before = cache.stats.misses;
  const sweepRead = startEarly(cachedSweep(options));
  // Needed only once everybody is found, but it expires with the sweep: asked
  // for afterwards, it was one more round trip on the end of every cold read.
  const scaleRead = startEarly(loadGradeScale(options));
  const swept = await sweepRead;

  /*
   * Keyed by attendee, as the Planning Center roster keys its `found` map: a
   * merge primary is reached once through every buried id that leads to them
   * and once more in their own right — the keeper is usually on the roster
   * already — and the same human must not become two rows.
   */
  const found = new Map<string, A32Attendee>();
  const unresolved: string[] = [];
  const relinks: RosterResult['relinks'] = [];
  const missing: string[] = [];

  const stragglers: string[] = [];
  for (const personId of wanted) {
    const attendee = swept.get(personId);
    if (attendee) found.set(attendee.id, attendee);
    else stragglers.push(personId);
  }

  /*
   * A few at a time, because sixty in a queue is sixty round trips somebody at
   * a door waits through. Each lookup only reports what it learned; the answers
   * are filed afterwards in roster order, so which request lands first never
   * decides what the roster looks like.
   */
  const lookUp = async (personId: string): Promise<StragglerOutcome> => {
    try {
      const attendee = await getA32Attendee(options.client, personId);
      return { kind: 'live', attendee };
    } catch (error) {
      /*
       * Soft-deleted upstream is the ordinary case — a thing to report, not a
       * reason to fail the roster. A *merged* one is better than ordinary:
       * the `410` names the primary, so the student is hydrated under the
       * record the church kept and reported as a relink for `getRoster` to
       * make permanent. Only a trail that ends dead — the primary deleted
       * after the merge — is missing, because missing is what freezes
       * check-ins.
       */
      if (!isA32GoneError(error)) return { kind: 'unresolved', personId };
      const link = await followA32PersonLink(options.client, personId, error);
      if (link.outcome !== 'live') return { kind: 'missing', personId };
      return { kind: 'relink', personId, toPersonId: link.personId, attendee: link.attendee };
    }
  };
  for (const outcome of await mapA32Reads(stragglers.slice(0, MAX_INDIVIDUAL_LOOKUPS), lookUp)) {
    if (outcome.kind === 'live') {
      found.set(outcome.attendee.id, outcome.attendee);
    } else if (outcome.kind === 'relink') {
      found.set(outcome.toPersonId, outcome.attendee);
      relinks.push({ fromPersonId: outcome.personId, toPersonId: outcome.toPersonId });
    } else {
      unresolved.push(outcome.personId);
      if (outcome.kind === 'missing') missing.push(outcome.personId);
    }
  }
  unresolved.push(...stragglers.slice(MAX_INDIVIDUAL_LOOKUPS));

  const scale = await scaleRead;
  const people = [...found.values()].map((attendee) => mapAttendeeToRosterPerson(attendee, scale));
  people.sort((a, b) => (a.searchName < b.searchName ? -1 : a.searchName > b.searchName ? 1 : 0));

  return {
    people,
    unresolved,
    relinks,
    missing,
    cached: cache.stats.misses === before,
    fetchedAt: now.toISOString(),
  };
}

/* -------------------------------------------------------------------------- */
/* Search                                                                      */
/* -------------------------------------------------------------------------- */

export async function searchPeople(options: {
  client: A32Client;
  config: A32Config;
  cache: TtlCache;
  query: string;
  limit?: number;
}): Promise<PersonSearchResult[]> {
  const query = options.query.trim();
  if (!query) return [];
  const limit = Math.max(1, Math.min(MAX_SEARCH_RESULTS, options.limit ?? MAX_SEARCH_RESULTS));
  // Neither read needs the other's answer, only the rows below need both.
  const matchesRead = startEarly(findByName(options.client, query, limit));
  const scale = await loadGradeScale(options);

  return (await matchesRead).map((attendee) => ({
    pcoPersonId: attendee.id,
    backendId: 'a32',
    id: studentIdFor('a32', attendee.id),
    firstName: displayFirstNameOf(attendee),
    lastName: attendee.last_name ?? '',
    // What Attendees thinks, unclamped — an adult's blank grade must not
    // render as "6th".
    grade: gradeOf(attendee, scale),
    // Attendees has no child flag; holding a rung on the grade list (any
    // rung, a nursery one included) is the closest fact it keeps. Shown,
    // never enforced — same posture as the rest of the picker.
    child: a32GradeIndex(attendee) !== null,
    status: statusOf(attendee),
  }));
}

/**
 * The first `limit` attendees matching a search, in the server's order.
 *
 * Never a bare list: `searchValue` narrows server-side against the infos blob,
 * which carries the composed names. And never a longer page than the picker
 * will show: every row is a whole attendee, family edges and all.
 */
async function findByName(client: A32Client, query: string, limit: number): Promise<A32Attendee[]> {
  const matches: A32Attendee[] = [];
  for await (const page of client.paginate<A32Attendee>(
    API.attendee,
    { searchValue: query },
    { pageSize: limit },
  )) {
    matches.push(...page.data);
    if (matches.length >= limit) break;
  }
  return matches.slice(0, limit);
}

/* -------------------------------------------------------------------------- */
/* One person, in full                                                         */
/* -------------------------------------------------------------------------- */

/**
 * The family edges around one student, fetched fresh. Uncached inner piece —
 * the write paths must not act on a stale family — with
 * `fetchPersonDetails`'s cache in front of it for the read path.
 */
export async function loadFamilyEdges(
  client: A32Client,
  personId: string,
): Promise<A32FolkAttendee[]> {
  const edges: A32FolkAttendee[] = [];
  for await (const page of client.paginate<A32FolkAttendee>(
    API.folkAttendees,
    { categoryId: 0 },
    { headers: { 'X-Target-Attendee-Id': personId } },
  )) {
    edges.push(...page.data);
  }
  return edges;
}

/**
 * The adults one request has already fetched, so a family costs one read of
 * each rather than one per child in it.
 *
 * The Attendees counterpart of Planning Center's `HouseholdMemo`, and it exists
 * for the same reason: naming the adult behind a student is a request for that
 * adult, and siblings share them. Twenty follow-up rows read one at a time —
 * which is what a dashboard did when every row was its own invocation — paid
 * that read again for every child of every family on the list.
 *
 * Scoped to a single invocation and nothing wider, which is what makes it safe.
 * The adapter is built per request (see `createRegistry`), so this map is born
 * and discarded with the call, and an adult's raw row — their phone number and
 * email among it — is never retained beyond the answer it was fetched to
 * compute.
 *
 * `null` is a real entry: an adult who has been deleted upstream is a settled
 * answer, and re-asking about them once per sibling is the thing being avoided.
 */
export type AttendeeMemo = Map<string, Promise<A32Attendee | null>>;

export function createAttendeeMemo(): AttendeeMemo {
  return new Map();
}

/** One adult, through the memo when there is one. Null means gone upstream. */
async function loadAttendee(
  client: A32Client,
  personId: string,
  memo: AttendeeMemo | undefined,
): Promise<A32Attendee | null> {
  const read = async (): Promise<A32Attendee | null> => {
    try {
      return await getA32Attendee(client, personId);
    } catch (error) {
      if (isA32GoneError(error)) return null;
      throw error;
    }
  };

  if (!memo) return read();

  let pending = memo.get(personId);
  if (!pending) {
    pending = read();
    memo.set(personId, pending);
    // Never remember a failure — the next child in this family deserves a real
    // attempt — and the handler is also what keeps a rejection nobody got round
    // to awaiting from surfacing as an unhandled one.
    pending.catch(() => {
      if (memo.get(personId) === pending) memo.delete(personId);
    });
  }
  return pending;
}

export async function fetchPersonDetails(
  options: A32FlowOptions & { personId: string; attendees?: AttendeeMemo },
): Promise<PersonDetails | null> {
  const { client, config, cache } = options;

  // Keyed by the id asked for, so the caller's lookup still hits after a merge.
  return cache.get(
    personDetailsCacheKey(config.baseUrl, options.personId),
    async () => {
      /*
       * A merged student's details are the primary's details — the family did
       * not stop existing because an admin folded two records together. This
       * read follows the trail and answers; the roster read is what makes the
       * move permanent. `personId` from here down is whoever holds the record.
       */
      let personId = options.personId;
      let attendee: A32Attendee;
      /*
       * Asked alongside the person rather than after them: nearly every id is
       * still its own, and the family is keyed by that same id. A merged
       * person's family is asked for again below, under the id that holds it.
       */
      let edgesRead = startEarly(loadFamilyEdges(client, personId));
      const relationsRead = startEarly(loadRelations(options));
      try {
        attendee = await getA32Attendee(client, personId);
      } catch (error) {
        if (!isA32GoneError(error)) throw error;
        const link = await followA32PersonLink(client, personId, error);
        if (link.outcome !== 'live') return null;
        personId = link.personId;
        attendee = link.attendee;
        edgesRead = startEarly(loadFamilyEdges(client, personId));
      }

      const [edges, relations] = await Promise.all([edgesRead, relationsRead]);
      const candidates = findContactCandidates(personId, edges, relations);

      let contact = { contactName: null as string | null, contactPhone: null as string | null, contactEmail: null as string | null };
      for (const candidate of candidates) {
        const parent = await loadAttendee(client, candidate.id, options.attendees);
        if (!parent) continue;
        const extracted = adultContactOf(parent);
        // The first candidate names the parent; the first with a way to reach
        // them supplies the contact. Usually the same person.
        if (!contact.contactName) contact = { ...contact, contactName: extracted.contactName };
        if (extracted.contactPhone || extracted.contactEmail) {
          contact = {
            contactName: contact.contactName ?? extracted.contactName,
            contactPhone: extracted.contactPhone,
            contactEmail: extracted.contactEmail,
          };
          break;
        }
      }

      return {
        pcoPersonId: personId,
        allergies: allergiesOf(attendee),
        // The whole date, year included where Attendees holds a real one —
        // the one-person read is allowed what the roster deliberately is not.
        birthdate: fullBirthdayOf(attendee),
        ...contact,
        householdAdult: candidates.length > 0,
      };
    },
    options.force,
  );
}

/* -------------------------------------------------------------------------- */
/* Allergy notes                                                               */
/* -------------------------------------------------------------------------- */

export async function fetchAllergyNotes(
  options: A32FlowOptions & { personIds: readonly string[] },
): Promise<Record<string, string>> {
  const wanted = new Set(options.personIds);
  if (wanted.size === 0) return {};

  // The note rides on the attendee row, so the cached sweep answers for
  // everyone at once — cheaper than Planning Center's request per person.
  const swept = await cachedSweep(options);
  const notes: Record<string, string> = {};
  for (const personId of wanted) {
    const attendee = swept.get(personId);
    const note = attendee ? allergiesOf(attendee) : null;
    if (note !== null) notes[personId] = note;
  }
  return notes;
}

/* -------------------------------------------------------------------------- */
/* Who can be reached                                                          */
/* -------------------------------------------------------------------------- */

export async function fetchAdultContactStatus(
  options: A32FlowOptions & { personIds: readonly string[] },
): Promise<AdultContactStatus> {
  const { cache } = options;
  const now = options.now ?? new Date();
  const wanted = [...new Set(options.personIds)];

  const before = cache.stats.misses;
  const [swept, relations] = await Promise.all([cachedSweep(options), loadRelations(options)]);

  // Family edges ride on every swept row, so the folk -> members index is
  // free — this is the sweep the Planning Center side has to do as its own
  // second query.
  //
  // Families only: Attendees files other groupings as folks too, and
  // `findContactCandidates` reads nothing but families. Collecting a large
  // group's members again for every student in it is work thrown away.
  const membersByFolk = new Map<string, A32FolkAttendee[]>();
  for (const attendee of swept.values()) {
    for (const edge of attendee.folkattendee_set ?? []) {
      if (edge.is_removed === true) continue;
      if (edge.folk.category !== A32_FAMILY_CATEGORY) continue;
      const existing = membersByFolk.get(edge.folk.id);
      if (existing) existing.push(edge);
      else membersByFolk.set(edge.folk.id, [edge]);
    }
  }

  const reachable: Record<string, boolean> = {};
  const unresolved: string[] = [];
  for (const personId of wanted) {
    const attendee = swept.get(personId);
    if (!attendee) {
      unresolved.push(personId);
      continue;
    }
    // By edge id: a student with two edges into one folk reaches it twice.
    const familyEdges = new Map<number, A32FolkAttendee>();
    for (const own of attendee.folkattendee_set ?? []) {
      for (const edge of membersByFolk.get(own.folk.id) ?? []) {
        if (!familyEdges.has(edge.id)) familyEdges.set(edge.id, edge);
      }
    }
    const candidates = findContactCandidates(personId, [...familyEdges.values()], relations);
    reachable[studentIdFor('a32', personId)] = candidates.some((candidate) => {
      const parent = swept.get(candidate.id);
      if (!parent) return false;
      const { phone, email } = contactsOf(parent);
      return phone !== null || email !== null;
    });
  }

  return {
    reachable,
    unresolved,
    cached: cache.stats.misses === before,
    fetchedAt: now.toISOString(),
  };
}
