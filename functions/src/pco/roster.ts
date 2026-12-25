/**
 * Reading people out of Planning Center, on demand.
 *
 * Two questions are easy to run together and are worth keeping apart:
 *
 *   *Who is on the roster* is Tally's. A `students/{id}` document exists for
 *   everyone somebody has put on it, and that document is the decision. It used
 *   to be a Planning Center List, which could not express it: a List is
 *   generated from filter rules, so a hand-picked group of teenagers was only
 *   expressible by inventing a custom field on every person in the church and
 *   filtering on that.
 *
 *   *What those people are called* is Planning Center's. Tally asks when it
 *   needs to know and holds the answer for at most `cacheTtlSeconds` (see
 *   ./cache.ts). Nothing here writes to Firestore, and nothing here stores a
 *   name, a grade or a parent's phone number — that is the entire point, and it
 *   is worth keeping true.
 */
import { pcoStudentId } from '../generated/backendIds.js';
import type { PcoConfig } from '../config.js';
import type { PcoClient } from './client.js';
import { cacheKey, type TtlCache } from './cache.js';
import { a32AliasesFromIncluded, resolveA32UuidFieldId } from './fieldData.js';
import { followPersonLink, isPersonGoneError } from './personLink.js';
import {
  addToIncludedIndex,
  buildIncludedIndex,
  extractAdultContact,
  findContactCandidate,
  fullBirthdayOf,
  hasContactDetails,
  mapPersonToStudent,
  pcoGrade,
  type IncludedIndex,
  type AdultContact,
  type Gender,
} from './mapping.js';
import {
  PCO_TYPES,
  type JsonApiIdentifier,
  type JsonApiResource,
  type PcoHouseholdMembership,
  type PcoPerson,
} from './types.js';

/* -------------------------------------------------------------------------- */
/* Shapes returned to the client                                               */
/* -------------------------------------------------------------------------- */

/**
 * The Planning Center id, in the form Tally uses as a student id everywhere
 * else. Prefixed so it can never collide with the id of a visitor Tally created
 * itself, and so a bare Planning Center id is never mistaken for a Tally one.
 * The scheme itself lives in the shared module — both packages must agree on
 * these prefixes, so there is exactly one copy to agree with.
 */
export { pcoStudentId, personIdFromStudentId } from '../generated/backendIds.js';

/**
 * What a counselor standing at a door needs, and nothing else.
 *
 * Explicitly *not* here: parent contact, allergies, address, anything else
 * about a minor. Those are read one person at a time, by someone who has a
 * reason, through `fetchPersonDetails`.
 */
export interface RosterPerson {
  id: string;
  /**
   * The backend's own id for this person — named for the first backend Tally
   * had, kept because the field is on the wire and in every roster cache.
   */
  pcoPersonId: string;
  /** Which backend `pcoPersonId` belongs to. */
  backendId: 'pco' | 'a32';
  firstName: string;
  lastName: string;
  /** Null when the backend holds no grade and no graduation year for them. */
  grade: number | null;
  status: 'active' | 'inactive';
  searchName: string;
  /**
   * Whether Planning Center holds a way to reach a parent — or `null` for "we
   * did not look".
   *
   * A roster read does not hydrate households, and a parent's phone number
   * lives on the *parent*, not the student. Reporting that absence as `false`
   * made every student on the check-in screen wear an "incomplete profile"
   * badge, which is worse than useless: a warning that fires on everyone is one
   * nobody reads, and it buried the handful of quick-added visitors the badge
   * exists for.
   *
   * `getPersonDetails` knows the real answer for one student at a time.
   */
  profileComplete: boolean | null;
  /**
   * *That* there is an allergy, never what it is. Enough to render the badge
   * that makes a counselor look; the note itself is asked for separately, for
   * the flagged rows only — see `fetchAllergyNotes`.
   */
  hasAllergies: boolean;
  /**
   * `MM-DD`, or null when Planning Center holds no birthdate.
   *
   * The one field here that is about a child rather than about a check-in, and
   * it is carried because the roster is where somebody notices: that a birthday
   * is this Friday, and that nobody has ever filled one in. The year is dropped
   * upstream in `birthdayOf` — see the note there — so what reaches a browser
   * is a day of the year and not a date of birth.
   */
  birthday: string | null;
  /**
   * `male`, `female`, or null when the backend holds neither. Read through for
   * the roster's spreadsheet exports; never written to a Tally document.
   */
  gender: Gender | null;
}

/** The sensitive fields, fetched only when a screen actually shows them. */
export interface PersonDetails extends AdultContact {
  pcoPersonId: string;
  allergies: string | null;
  /**
   * The birthday Planning Center holds, year and all — `YYYY-MM-DD`, or
   * `MM-DD` when the year on file is its "nobody knows" 1885, or null when
   * there is no birthdate. See `fullBirthdayOf`.
   *
   * The roster's `birthday` is the same day with the year cut off, and that is
   * not a contradiction: eighty-five dates of birth on a phone at a door is the
   * thing being avoided, and one student's, on the screen that is showing that
   * student to a core team member, is the thing being asked for. Without it the
   * edit form was asymmetric in the one direction that annoys — a leader could
   * see the day, could type a year, and could never see the year already there.
   */
  birthdate: string | null;
  /**
   * Whether the student's household holds an adult at all — irrespective of
   * whether anybody has put a phone number on them.
   *
   * This is what separates the two ways a student ends up unreachable, and they
   * are fixed differently: a household with a parent who has no number on file
   * is a number Tally could add, while a student with no household is a family
   * somebody has to build in Planning Center first. Deliberately not the same
   * question as write-back being switched on — that is configuration, decided
   * outside the cache this value is stored in.
   */
  householdAdult: boolean;
}

export interface RosterResult {
  people: RosterPerson[];
  /**
   * Roster entries whose Planning Center person could not be read. Reported so
   * a screen can say "three students are missing" instead of just showing three
   * fewer students.
   */
  unresolved: string[];
  /**
   * Merges the hydration followed: the student is already in `people` under
   * the primary's id, and the caller owns making the move permanent in the
   * membership documents (`graftMergedStudent`).
   */
  relinks: Array<{ fromPersonId: string; toPersonId: string }>;
  /** `unresolved` entries that are known gone (see `RosterHydration.missing`). */
  missing: string[];
  /** True when the answer came from cache rather than from Planning Center. */
  cached: boolean;
  fetchedAt: string;
  /**
   * Person id -> the same person's Attendees UUID, for everyone hydrated whose
   * record carries the church's `attendees_uuid` custom field. Server-internal:
   * the roster callable strips it before answering, and only the cross-backend
   * dedup reads it. Absent for backends that hold no pointers (Attendees) and
   * for orgs without the field. See ./fieldData.ts.
   */
  a32Aliases?: Record<string, string>;
}

/* -------------------------------------------------------------------------- */
/* Queries                                                                     */
/* -------------------------------------------------------------------------- */

/**
 * Everything a roster row needs in one request.
 *
 * No emails and no phone numbers: a row carries neither (see `RosterPerson`),
 * and side-loading them for every child in the church is a page several times
 * the size, downloaded and parsed while a counselor waits, to be thrown away.
 */
const ROSTER_INCLUDES = ['households'] as const;

/** The same, for the reads whose question *is* how somebody can be reached. */
const CONTACT_INCLUDES = ['emails', 'phone_numbers', 'households'] as const;

/**
 * Households are one request each (JSON:API cannot include
 * `household_memberships` from `/people`), so detail reads are capped. A single
 * student is never near this; a person in a commune-sized household would be.
 */
const MAX_HOUSEHOLD_FETCHES = 8;

/** One person's household reads in flight at once. See `STRAGGLER_CONCURRENCY`. */
const HOUSEHOLD_CONCURRENCY = 4;

/**
 * People fetched one at a time before the roster gives up and says so.
 *
 * The sweep below catches everyone Planning Center has flagged as a child, which
 * is nearly always the whole roster. Anyone else — the graduated senior who
 * still comes, the 5th grader with an older sibling — costs a request each, and
 * that is fine for a handful and ruinous for four hundred. Past this cap the
 * remaining ids are *reported* rather than dropped: a roster quietly missing
 * students is the one failure nobody would notice.
 */
const MAX_INDIVIDUAL_LOOKUPS = 60;

/**
 * Straggler lookups in flight at once.
 *
 * Deliberately the same number as `ALLERGY_CONCURRENCY` further down, and for
 * the same reason: a few requests overlapping turn a queue of round trips into
 * something that reads as one wait, while a wide fan-out against an API that
 * rate-limits only converts the queue into 429s and a longer wait.
 *
 * The serial version this replaces was measured against the simulator with
 * 120ms of injected latency: sixty stragglers added 7.2 seconds of pure
 * serialisation to a read a counselor is standing at a door waiting on. Worse,
 * in a rate-limited minute it laid sixty retry ladders end to end, because the
 * client sleeps on `Retry-After` inside the request.
 */
const STRAGGLER_CONCURRENCY = 4;

/**
 * Pages of a whole-church sweep in flight at once, for the reason above.
 *
 * Nobody sees a name until the last page is in, so a church of a thousand
 * children was ten round trips laid end to end.
 */
const SWEEP_CONCURRENCY = 4;

/* -------------------------------------------------------------------------- */
/* The roster                                                                  */
/* -------------------------------------------------------------------------- */

export interface RosterHydration {
  people: RosterPerson[];
  /**
   * Planning Center ids Tally has on its roster but could not read.
   *
   * Deleted upstream — or merged into another record whose trail also went
   * dead — or simply more stragglers than `MAX_INDIVIDUAL_LOOKUPS` allows.
   * Either way the caller has to be able to say so — these are students
   * somebody added on purpose.
   */
  unresolved: string[];
  /**
   * Roster ids whose person was merged into somebody the church kept.
   *
   * The mirror answers a merged id with `410` and the primary's id, and the
   * primary is hydrated *in this same result* — so the roster already shows
   * the student under the record that now holds them. What this module cannot
   * do is move the membership document; it has no Firestore. The caller does,
   * and applies these with `graftMergedStudent`.
   */
  relinks: Array<{ fromPersonId: string; toPersonId: string }>;
  /**
   * The subset of `unresolved` that is *known gone*: the mirror answered the
   * person's id with 410/404 and any merge trail ended dead. Distinct from
   * could-not-look (past the lookup cap, a transient failure), because the
   * caller freezes check-ins on this list and a student must never be frozen
   * for being unlucky in a busy pass.
   */
  missing: string[];
  /**
   * Which households each of them belongs to, keyed by Planning Center person
   * id. Free — a roster read already side-loads `households` — and deliberately
   * kept out of `RosterPerson`, because a counselor at a door has no use for it
   * and this is the module that decides what leaves the server.
   *
   * `fetchAdultContactStatus` is the one thing that reads it.
   */
  households: Record<string, string[]>;
  /**
   * Person id -> Attendees UUID, from the `attendees_uuid` custom field, for
   * the people hydrated here. Same free ride as `households` — the read
   * side-loads `field_data` once the org is known to keep the field — and the
   * same boundary: server-internal, never on a roster row.
   */
  a32Aliases: Record<string, string>;
}

/**
 * One Planning Center person, as a row of the roster.
 *
 * Exported because a *write* has to be able to produce one. A profile edit
 * already holds the person it just patched, and handing the finished row back
 * to the browser is what saves it re-reading the whole roster to see one
 * changed field — so the row a write describes has to be built by the same code
 * that builds the row a read describes, or the two would drift and a save would
 * start reporting something a refresh then contradicted.
 */
export function rosterPersonFrom(
  person: PcoPerson,
  config: Pick<PcoConfig, 'minGrade' | 'maxGrade'>,
  now: Date,
): RosterPerson {
  const mapped = mapPersonToStudent(person, {
    minGrade: config.minGrade,
    maxGrade: config.maxGrade,
    now,
  });

  return {
    id: pcoStudentId(person.id),
    pcoPersonId: person.id,
    backendId: 'pco',
    firstName: mapped.firstName,
    lastName: mapped.lastName,
    grade: mapped.grade,
    status: mapped.status,
    searchName: mapped.searchName,
    // Not looked up — see the note on the field. Hydrating households here
    // would be one request per family on the path a counselor waits for at a
    // door.
    profileComplete: null,
    hasAllergies: mapped.allergies !== null && mapped.allergies.length > 0,
    birthday: mapped.birthday,
    gender: mapped.gender,
  };
}

/**
 * What one straggler lookup learned — and nothing it did.
 *
 * The lookups run a few at a time (see `STRAGGLER_CONCURRENCY`), so a worker
 * must not touch the hydration it is contributing to: whichever request came
 * back first would decide what the roster looks like, and two reads of the same
 * roster would then differ. Every variant here is data, applied afterwards in
 * roster order.
 *
 * `included` is the raw side-loaded array from the response it came in, kept so
 * alias collection can be replayed in that same order — `collectAliases`
 * overwrites, so which record wins for an Attendees UUID two people both claim
 * has to stay a question about the roster and not about the network. It rides
 * on the variants that carry no person too, because a body whose `data` was
 * empty can still side-load the `field_data` the serial loop collected off it.
 */
type StragglerOutcome =
  | { kind: 'found'; personId: string; person: PcoPerson; included?: readonly JsonApiResource[] }
  | {
      kind: 'relink';
      fromPersonId: string;
      person: PcoPerson;
      /** The keeper's body. The read of the merged id threw, so it has none. */
      included?: readonly JsonApiResource[];
    }
  | { kind: 'unresolved'; personId: string; included?: readonly JsonApiResource[] }
  | { kind: 'missing'; personId: string };

/**
 * Turns the Planning Center ids on Tally's roster into people.
 *
 * The membership itself is Tally's — a `students/{id}` document exists for
 * everyone on the roster, and that document is the decision somebody made.
 * Planning Center still owns what those people are *called*, and this is where
 * the two meet.
 *
 * Two passes, for cost rather than for correctness. One sweep of
 * `where[child]=true` answers for nearly everybody in a single request per
 * hundred people; whoever is left is fetched individually. Doing it the other
 * way around — a request per student — is four hundred requests against an API
 * that rate-limits, on the path a counselor is waiting on at a door.
 */
async function hydratePeople(
  client: PcoClient,
  config: PcoConfig,
  personIds: readonly string[],
  now: Date,
  a32FieldId: string | null,
): Promise<RosterHydration> {
  const wanted = new Set(personIds);
  if (wanted.size === 0) {
    return { people: [], unresolved: [], households: {}, relinks: [], missing: [], a32Aliases: {} };
  }

  // Only once the org is known to keep the field: an include the server does
  // not recognise is a risk with nothing behind it.
  const includes = a32FieldId ? [...ROSTER_INCLUDES, 'field_data'] : [...ROSTER_INCLUDES];
  const rawAliases: Record<string, string> = {};
  const collectAliases = (included: readonly JsonApiResource[] | undefined) => {
    if (!a32FieldId || !included) return;
    Object.assign(rawAliases, a32AliasesFromIncluded(included, a32FieldId));
  };

  const found = new Map<string, PcoPerson>();

  const sweep = client.paginate<PcoPerson>(
    '/people',
    { include: includes, order: 'last_name', where: { child: true } },
    { concurrency: SWEEP_CONCURRENCY },
  );
  for await (const page of sweep) {
    for (const person of page.data) {
      if (wanted.has(person.id)) found.set(person.id, person);
    }
    collectAliases(page.included);
    // Nothing left to look for. The rest of the church is not our business.
    if (found.size === wanted.size) break;
  }

  const stragglers = [...wanted].filter((id) => !found.has(id));
  const unresolved: string[] = [];
  const missing: string[] = [];
  const relinks: Array<{ fromPersonId: string; toPersonId: string }> = [];

  const targets = stragglers.slice(0, MAX_INDIVIDUAL_LOOKUPS);
  const outcomes: StragglerOutcome[] = new Array(targets.length);

  /** One straggler, read and reported. See `StragglerOutcome` for why it applies nothing. */
  const lookUp = async (personId: string): Promise<StragglerOutcome> => {
    try {
      const body = await client.get<PcoPerson>(`/people/${encodeURIComponent(personId)}`, {
        include: includes,
      });
      const person = Array.isArray(body.data) ? body.data[0] : body.data;
      if (person) return { kind: 'found', personId, person, included: body.included };
      return { kind: 'unresolved', personId, included: body.included };
    } catch (error) {
      /*
       * A deleted person is the ordinary case here — a thing to report, not a
       * thing to fail the whole roster over. A *merged* one is better than
       * ordinary: the mirror's 410 names the record the church kept, so the
       * student is hydrated under the primary and reported as a relink for
       * the caller to make permanent. Only a trail that ends dead — the
       * production log showed a keeper deleted minutes after absorbing seven
       * people — falls through to unresolved.
       *
       * A `followPersonLink` that throws is still left to escape, and failing
       * the whole roster read on it is the deliberate part: that is not a
       * person who is gone, it is Planning Center refusing to answer, and a
       * roster that quietly reported half the students as unresolved would be
       * an outage wearing the clothes of a tidy-up. The pool stops drawing new
       * stragglers when it happens — see `failed` below.
       */
      if (!isPersonGoneError(error)) return { kind: 'unresolved', personId };
      const link = await followPersonLink(client, personId, error);
      if (link.outcome === 'gone') return { kind: 'missing', personId };
      try {
        const keeper = await client.get<PcoPerson>(
          `/people/${encodeURIComponent(link.personId)}`,
          { include: includes },
        );
        const person = Array.isArray(keeper.data) ? keeper.data[0] : keeper.data;
        if (person) {
          return { kind: 'relink', fromPersonId: personId, person, included: keeper.included };
        }
        return { kind: 'unresolved', personId, included: keeper.included };
      } catch {
        return { kind: 'unresolved', personId };
      }
    }
  };

  /*
   * A shared cursor rather than a slice each, so a worker that draws a merged
   * straggler — two or three requests where its neighbours cost one — does not
   * hold up a share of the roster it happens to have been dealt.
   *
   * `failed` is what keeps the escape path as cheap as the serial version's
   * was. A `followPersonLink` that throws fails the whole roster read (see
   * `lookUp` above), and the loop this replaces stopped dead at the straggler
   * that threw. Workers drawing from a cursor have no such instinct: the throw
   * rejects `Promise.all` and the read is already lost, but the other three
   * keep taking targets and read every remaining id — up to sixty more
   * requests fired at a Planning Center that has just refused to answer, which
   * is both the least useful moment to spend them and the moment most likely
   * to turn a bad minute into a rate-limited one. The flag stops new work being
   * picked up; the throw still propagates, so the read fails exactly as it did
   * before; and the cost on the way out is the three neighbours finishing the
   * lookup each had already started, not the rest of the list.
   */
  let nextTarget = 0;
  let failed = false;
  const lookUpFromCursor = async (): Promise<void> => {
    while (nextTarget < targets.length && !failed) {
      const index = nextTarget;
      nextTarget += 1;
      try {
        outcomes[index] = await lookUp(targets[index]);
      } catch (error) {
        failed = true;
        throw error;
      }
    }
  };
  await Promise.all(
    Array.from({ length: Math.min(STRAGGLER_CONCURRENCY, targets.length) }, lookUpFromCursor),
  );

  // In roster order, and in the order the serial version did it: the aliases
  // this body carried, then the person, then what is reported about them.
  for (const outcome of outcomes) {
    if (outcome.kind === 'missing') {
      unresolved.push(outcome.personId);
      missing.push(outcome.personId);
      continue;
    }
    collectAliases(outcome.included);
    if (outcome.kind === 'found') {
      found.set(outcome.personId, outcome.person);
    } else if (outcome.kind === 'relink') {
      found.set(outcome.person.id, outcome.person);
      relinks.push({ fromPersonId: outcome.fromPersonId, toPersonId: outcome.person.id });
    } else {
      unresolved.push(outcome.personId);
    }
  }
  unresolved.push(...stragglers.slice(MAX_INDIVIDUAL_LOOKUPS));

  const people: RosterPerson[] = [];
  const households: Record<string, string[]> = {};
  // Only for the people this read is about: the child sweep pages past the
  // whole congregation, and their pointers are not this roster's business.
  const a32Aliases: Record<string, string> = {};
  for (const person of found.values()) {
    households[person.id] = householdIdsOf(person);
    people.push(rosterPersonFrom(person, config, now));
    const alias = rawAliases[person.id];
    if (alias) a32Aliases[person.id] = alias;
  }

  people.sort((a, b) => (a.searchName < b.searchName ? -1 : a.searchName > b.searchName ? 1 : 0));
  return { people, unresolved, households, relinks, missing, a32Aliases };
}

export interface RosterOptions {
  client: PcoClient;
  config: PcoConfig;
  cache: TtlCache;
  now?: Date;
  /** Skip any held answer and ask Planning Center. See `TtlCache.get`. */
  force?: boolean;
}

/**
 * The roster, as the check-in screen needs it.
 *
 * `personIds` comes from Tally's own membership and is *not* itself cached —
 * only the Planning Center half is. A student added a moment ago changes the
 * set, which changes the cache key, so they appear on the next read instead of
 * whenever the previous answer happens to expire. Membership is Tally's own
 * data and reading it again costs one Firestore query.
 */
export async function fetchRoster(
  options: RosterOptions & { personIds: readonly string[] },
): Promise<RosterResult> {
  const { cache } = options;
  const now = options.now ?? new Date();

  const before = cache.stats.misses;
  const hydrated = await hydratedRoster(options, now);

  return {
    people: hydrated.people,
    unresolved: hydrated.unresolved,
    relinks: hydrated.relinks,
    missing: hydrated.missing,
    cached: cache.stats.misses === before,
    fetchedAt: now.toISOString(),
    a32Aliases: hydrated.a32Aliases,
  };
}

/**
 * The cached hydration behind both the roster and the parent-contact status, so
 * asking the second question a moment after the first costs nothing.
 */
async function hydratedRoster(
  options: RosterOptions & { personIds: readonly string[] },
  now: Date,
): Promise<RosterHydration> {
  const { client, config, cache } = options;

  const ids = [...new Set(options.personIds)].sort();
  // Nobody to hydrate, nothing to ask — not even the field-definition probe.
  const a32FieldId =
    ids.length === 0
      ? null
      : await resolveA32UuidFieldId({
          client,
          cache,
          baseUrl: config.baseUrl,
          force: options.force,
        });
  const key = cacheKey({
    kind: 'roster',
    base: config.baseUrl,
    min: config.minGrade,
    max: config.maxGrade,
    // The field's presence changes what a hydration contains, so it changes
    // which hydration this is.
    fd: a32FieldId ?? '',
    ids,
  });

  return cache.get(key, () => hydratePeople(client, config, ids, now, a32FieldId), options.force);
}

/* -------------------------------------------------------------------------- */
/* Who can be reached                                                          */
/* -------------------------------------------------------------------------- */

export interface AdultContactStatus {
  /**
   * Tally student id -> whether Planning Center holds a way to reach an adult
   * in that student's household. A student the roster could not resolve is
   * absent rather than `false`: "we could not look" is not "nobody is there".
   */
  reachable: Record<string, boolean>;
  /** Roster entries whose Planning Center person could not be read. */
  unresolved: string[];
  cached: boolean;
  fetchedAt: string;
}

/**
 * The cache entry the church's reachable adults live in.
 *
 * Keyed by base URL alone: the answer is about the church's adults, not about
 * whoever happens to be on Tally's roster this minute. Exported so a write that
 * gives a household its first phone number can drop it — otherwise the
 * "incomplete profiles" list goes on naming a student somebody just fixed.
 */
export function reachableAdultsCacheKey(baseUrl: string): string {
  return cacheKey({ kind: 'reachable-adults', base: baseUrl });
}

/**
 * Which households hold an adult somebody could actually ring, keyed household
 * id -> the ids of the adults in it who have a phone number or an email.
 *
 * One sweep of `where[child]=false`, which is the same shape — and the same
 * cost — as the roster's own sweep of the church's children. The alternative is
 * a request per household, which is what `fetchPersonDetails` does for one
 * student and what nothing may do for four hundred.
 *
 * The ids are kept rather than a bare boolean because a household is shared:
 * a 12th grader flagged as an adult upstream, with their own mobile on file,
 * must not count as their own parent contact.
 *
 * One known gap, and it is the forgiving direction: an adult Planning Center
 * has flagged as a child — a household whose `parent_guardian` is recorded that
 * way — is missed here, though the per-student detail read still finds them
 * through their household role. A rare upstream oddity costs a name on this
 * list, not a name missing from it.
 */
async function sweepReachableAdults(client: PcoClient): Promise<Map<string, string[]>> {
  const byHousehold = new Map<string, string[]>();

  const sweep = client.paginate<PcoPerson>(
    '/people',
    { include: [...CONTACT_INCLUDES], order: 'last_name', where: { child: false } },
    { concurrency: SWEEP_CONCURRENCY },
  );
  for await (const page of sweep) {
    // Per page: the emails and phone numbers side-loaded with it belong to the
    // people on it, and holding the whole church's contact records in one index
    // would be the mirror this module exists to avoid.
    const index = buildIncludedIndex(page.included);

    for (const person of page.data) {
      if (!hasContactDetails(person, index)) continue;
      for (const householdId of householdIdsOf(person)) {
        const existing = byHousehold.get(householdId);
        if (existing) existing.push(person.id);
        else byHousehold.set(householdId, [person.id]);
      }
    }
  }

  return byHousehold;
}

/**
 * Whether each student on the roster has anybody Tally could ring — a boolean
 * each, and nothing else.
 *
 * This is the dashboard's "incomplete profiles" list, and it exists as its own
 * read for two reasons. It must not be on the path a counselor waits for at a
 * door: `fetchRoster` deliberately reports `profileComplete: null`, because
 * hydrating households there would put a second sweep in front of the first
 * name appearing. And it must not hand back contact details to answer a
 * question about their *absence* — the whole list is students nobody can reach,
 * so there is nothing to send.
 */
export async function fetchAdultContactStatus(
  options: RosterOptions & { personIds: readonly string[] },
): Promise<AdultContactStatus> {
  const { client, config, cache } = options;
  const now = options.now ?? new Date();

  const before = cache.stats.misses;

  // Two sweeps of different people, so neither waits for the other. The roster's
  // failure is still the one reported when both fail, which is what the handler
  // on the second is for: nobody is left to await it by then.
  const roster = hydratedRoster(options, now);
  //
  // A roster of nobody (every student belongs to another backend) has no use
  // for the adults, and reading all of them to fill in an empty record is the
  // most expensive way to say so.
  const sweep =
    options.personIds.length === 0
      ? Promise.resolve(new Map<string, string[]>())
      : cache.get(
          reachableAdultsCacheKey(config.baseUrl),
          () => sweepReachableAdults(client),
          options.force,
        );
  sweep.catch(() => {});
  const hydrated = await roster;
  const adults = await sweep;

  const reachable: Record<string, boolean> = {};
  for (const [personId, householdIds] of Object.entries(hydrated.households)) {
    reachable[pcoStudentId(personId)] = householdIds.some((householdId) =>
      (adults.get(householdId) ?? []).some((adultId) => adultId !== personId),
    );
  }

  return {
    reachable,
    unresolved: hydrated.unresolved,
    cached: cache.stats.misses === before,
    fetchedAt: now.toISOString(),
  };
}

/* -------------------------------------------------------------------------- */
/* Searching for somebody to add                                               */
/* -------------------------------------------------------------------------- */

/** One candidate for the "add a student" flow. */
export interface PersonSearchResult {
  pcoPersonId: string;
  /** Which backend found them — the search fans out once two are connected. */
  backendId: 'pco' | 'a32';
  /** Tally student id, so the caller can tell whether they are already on the roster. */
  id: string;
  firstName: string;
  lastName: string;
  /**
   * Null when Planning Center holds neither a grade nor a graduation year.
   *
   * Not floored to `minGrade` the way a student document is: this list exists to
   * show what Planning Center thinks, and every adult in the church has a blank
   * grade — rendering all of them as "6th" is a number nobody typed.
   */
  grade: number | null;
  /** What Planning Center thinks: a child, or an adult. Shown, never enforced. */
  child: boolean;
  status: 'active' | 'inactive';
  /**
   * The same person's Attendees UUID, when this backend knows it — Planning
   * Center's `attendees_uuid` custom field. What lets a fanned-out search
   * show one row for a human both directories hold. Ids only, no personal
   * data; absent for orgs without the field and for Attendees' own results.
   */
  a32PersonId?: string;
}

/** Enough to choose from, few enough to render as a list on a phone. */
const MAX_SEARCH_RESULTS = 25;

/**
 * Finds people in Planning Center by name, for somebody building the roster.
 *
 * Deliberately unfiltered by grade or by `child`. The whole reason the roster is
 * hand-picked is that those filters are wrong at the edges — the 5th grader who
 * comes with an older sibling, the senior who graduated in May and still leads
 * worship. Both attributes are *shown* so the person choosing can see what they
 * are picking; neither excludes anybody from the list.
 */
export async function searchPeople(options: {
  client: PcoClient;
  config: PcoConfig;
  query: string;
  now?: Date;
  limit?: number;
  /**
   * Lets the search carry each hit's Attendees identity (see
   * `PersonSearchResult.a32PersonId`), which needs the cached field-definition
   * probe. Optional so a caller without a cache simply searches without
   * aliases.
   */
  cache?: TtlCache;
}): Promise<PersonSearchResult[]> {
  const query = options.query.trim();
  if (!query) return [];

  const now = options.now ?? new Date();
  const limit = Math.max(1, Math.min(MAX_SEARCH_RESULTS, options.limit ?? MAX_SEARCH_RESULTS));
  const results: PersonSearchResult[] = [];

  const a32FieldId = options.cache
    ? await resolveA32UuidFieldId({
        client: options.client,
        cache: options.cache,
        baseUrl: options.config.baseUrl,
      })
    : null;

  const pages = options.client.paginate<PcoPerson>(
    '/people',
    {
      where: { search_name_or_email: query },
      order: 'last_name',
      ...(a32FieldId ? { include: ['field_data'] } : {}),
    },
    // Every hit is a row, so one page of `limit` is the whole answer. The
    // default of a hundred sent four people for each one a "Lee" search shows.
    { perPage: limit },
  );
  for await (const page of pages) {
    const aliases = a32FieldId ? a32AliasesFromIncluded(page.included, a32FieldId) : {};
    for (const person of page.data) {
      const mapped = mapPersonToStudent(person, {
        minGrade: options.config.minGrade,
        maxGrade: options.config.maxGrade,
        now,
      });
      results.push({
        pcoPersonId: person.id,
        backendId: 'pco',
        id: pcoStudentId(person.id),
        firstName: mapped.firstName,
        lastName: mapped.lastName,
        grade: pcoGrade(person, now),
        child: person.attributes?.child === true,
        status: mapped.status,
        ...(aliases[person.id] ? { a32PersonId: aliases[person.id] } : {}),
      });
      if (results.length >= limit) return results;
    }
  }

  return results;
}

/* -------------------------------------------------------------------------- */
/* One person, in full                                                         */
/* -------------------------------------------------------------------------- */

export function householdIdsOf(person: PcoPerson): string[] {
  const data = person.relationships?.households?.data;
  if (!data) return [];
  const list: JsonApiIdentifier[] = Array.isArray(data) ? data : [data];
  return list.map((item) => item.id);
}

/** One person and everything side-loaded about their household. */
export interface LoadedPerson {
  person: PcoPerson;
  index: IncludedIndex;
}

/**
 * One person, with their household hydrated far enough to name a parent.
 *
 * Uncached on purpose: the callers that want an answer they can *act* on — the
 * write path — must not act on a view of Planning Center that is up to
 * `PCO_CACHE_TTL_SECONDS` old. `fetchPersonDetails` puts its own cache in front
 * of this for the read path, where a few seconds of staleness is the whole
 * point.
 *
 * `households` is the read path's too, and only the read path passes one. It
 * collapses the per-household request across the students of one batch, and
 * lives no longer than the request — see `HouseholdMemo`. A write path that
 * passed one would be acting on a household it read earlier in the same call,
 * which is the staleness this function refuses.
 */
export async function loadPersonWithHousehold(
  client: PcoClient,
  personId: string,
  households?: HouseholdMemo,
): Promise<LoadedPerson | null> {
  const body = await client.get<PcoPerson>(`/people/${encodeURIComponent(personId)}`, {
    include: [...CONTACT_INCLUDES, 'households.people'],
  });

  const person = Array.isArray(body.data) ? body.data[0] : body.data;
  if (!person) return null;

  const index = buildIncludedIndex(body.included);
  await hydrateHouseholds(client, index, person, households);
  return { person, index };
}

/** The cache entry one student's details live in, so a write can drop it. */
export function personDetailsCacheKey(baseUrl: string, personId: string): string {
  return cacheKey({ kind: 'person', base: baseUrl, id: personId });
}

/**
 * Parent contact and allergies for one student.
 *
 * `include=households.people` gives us who is in the family but neither their
 * role nor their phone number, and `household_memberships` is not includable
 * from `/people` — so learning "which of these adults is the parent, and how do
 * we reach them" costs a request per household. Doing that for one student on
 * the screen someone is actually looking at is cheap. Doing it for four hundred
 * students every six hours is what this module exists to stop.
 */
export async function fetchPersonDetails(
  options: RosterOptions & { personId: string; households?: HouseholdMemo },
): Promise<PersonDetails | null> {
  const { client, config, cache, personId } = options;
  const now = options.now ?? new Date();

  /*
   * `options.force` is forwarded, unlike in the version of this that only ever
   * served reads. It is what a screen sends immediately after writing — a
   * parent added, a number recorded, a name corrected — and without it the
   * answer that comes back is the one from before the write, on the screen
   * whose whole subject is the thing that just changed. The write path drops
   * this key too, but only on the instance it happened to run on.
   */
  return cache.get(
    personDetailsCacheKey(config.baseUrl, personId),
    async () => {
      /*
       * A merged student's details are the primary's details — the family did
       * not stop existing because an admin folded two records together. This
       * read follows the trail and answers; the roster read is what makes the
       * move permanent in the membership documents.
       */
      let loaded;
      try {
        loaded = await loadPersonWithHousehold(client, personId, options.households);
      } catch (error) {
        if (!isPersonGoneError(error)) throw error;
        const link = await followPersonLink(client, personId, error);
        if (link.outcome === 'gone') return null;
        loaded = await loadPersonWithHousehold(client, link.personId, options.households);
      }
      if (!loaded) return null;
      const { person, index } = loaded;

      const mapped = mapPersonToStudent(person, {
        minGrade: config.minGrade,
        maxGrade: config.maxGrade,
        now,
      });
      const contact = extractAdultContact(person, index);

      return {
        pcoPersonId: person.id,
        allergies: mapped.allergies,
        birthdate: fullBirthdayOf(person),
        contactName: contact.contactName,
        contactPhone: contact.contactPhone,
        contactEmail: contact.contactEmail,
        householdAdult: findContactCandidate(person, index) !== null,
      };
    },
    options.force,
  );
}

/* -------------------------------------------------------------------------- */
/* Allergy notes                                                               */
/* -------------------------------------------------------------------------- */

/** The cache entry one student's allergy line lives in. */
export function allergyNoteCacheKey(baseUrl: string, personId: string): string {
  return cacheKey({ kind: 'allergy', base: baseUrl, id: personId });
}

/**
 * How many people one call may ask about.
 *
 * The caller sends the students whose roster row already carries the flag,
 * which on a ministry of four hundred is a handful. The cap is a backstop
 * against a caller that has misunderstood and sent the whole roster: a request
 * each is the wrong shape for that, and truncating is better than spending
 * four hundred round trips finding out.
 */
const MAX_ALLERGY_LOOKUPS = 100;

/**
 * Enough to make a handful of reads feel like one; gentle on a rate limit. The
 * roster's straggler pool is the same number for the same reason — see
 * `STRAGGLER_CONCURRENCY`, and move them together if either ever moves.
 */
const ALLERGY_CONCURRENCY = 4;

/**
 * The allergy line for each of a few students, and nothing else about them.
 *
 * Deliberately not `fetchPersonDetails` for each. That read hydrates the
 * household to find a parent, which is a request per family and hands back a
 * phone number and an email — on the check-in screen, for a question that is
 * only ever "what is the note". One request per person, no includes, one field
 * out of the answer.
 *
 * A person who cannot be read is simply absent from the result. The row it
 * belongs to still says `Allergy`, which is what it said before any of this
 * existed, and that is the right way for a Planning Center outage to land on a
 * counselor at a door: the flag is the part that matters, and it comes from the
 * roster read they are already looking at.
 */
export async function fetchAllergyNotes(
  options: RosterOptions & { personIds: readonly string[] },
): Promise<Record<string, string>> {
  const { client, config, cache } = options;
  const now = options.now ?? new Date();
  const wanted = [...new Set(options.personIds)].slice(0, MAX_ALLERGY_LOOKUPS);

  const notes: Record<string, string> = {};
  let next = 0;

  const read = async (): Promise<void> => {
    while (next < wanted.length) {
      const personId = wanted[next];
      next += 1;

      const note = await cache
        .get(
          allergyNoteCacheKey(config.baseUrl, personId),
          () => readAllergyNote(client, config, personId, now),
          options.force,
        )
        .catch(() => null);

      if (note !== null) notes[personId] = note;
    }
  };

  await Promise.all(Array.from({ length: Math.min(ALLERGY_CONCURRENCY, wanted.length) }, read));
  return notes;
}

async function readAllergyNote(
  client: PcoClient,
  config: PcoConfig,
  personId: string,
  now: Date,
): Promise<string | null> {
  const body = await client.get<PcoPerson>(`/people/${encodeURIComponent(personId)}`);
  const person = Array.isArray(body.data) ? body.data[0] : body.data;
  if (!person) return null;

  // Through the mapper rather than off the attribute, so "what the allergy line
  // says" is one piece of code — the roster's flag and this note must never
  // disagree about whether an empty string counts.
  return mapPersonToStudent(person, {
    minGrade: config.minGrade,
    maxGrade: config.maxGrade,
    now,
  }).allergies;
}

/**
 * One household's memberships, flattened into resources an index can take.
 *
 * The household id is stamped onto each membership first, because a membership
 * fetched this way carries a link to its household but no relationship object
 * the mapper could read.
 */
async function householdResources(
  client: PcoClient,
  householdId: string,
): Promise<JsonApiResource[]> {
  const collected: JsonApiResource[] = [];

  for await (const page of client.paginate<PcoHouseholdMembership>(
    `/households/${encodeURIComponent(householdId)}/household_memberships`,
    { include: ['person', 'person.emails', 'person.phone_numbers'] },
  )) {
    for (const membership of page.data) {
      collected.push({
        ...membership,
        relationships: {
          ...membership.relationships,
          household: { data: { type: PCO_TYPES.household, id: householdId } },
        },
      });
    }
    collected.push(...page.included);
  }

  return collected;
}

/**
 * The households one request has already read, so a family costs one household
 * read rather than one per child in it.
 *
 * Households are a request each — `household_memberships` is not includable
 * from `/people` — and siblings share one. Reading twenty students one at a
 * time, which is what a dashboard of follow-up rows used to do, paid that
 * request again for every child of every family on the list.
 *
 * Scoped to a single invocation and nothing wider, which is the whole reason it
 * is safe. The adapter is built per request (see `createRegistry`), so this map
 * is born and discarded with the call, and the raw membership blob — every
 * adult in the household, with their emails and phone numbers side-loaded — is
 * never retained beyond the answer it was fetched to compute. A memo that
 * outlived the request would be the mirror of the church's people that this
 * module exists to avoid.
 */
export type HouseholdMemo = Map<string, Promise<JsonApiResource[]>>;

export function createHouseholdMemo(): HouseholdMemo {
  return new Map();
}

async function hydrateHouseholds(
  client: PcoClient,
  index: IncludedIndex,
  person: PcoPerson,
  memo?: HouseholdMemo,
): Promise<void> {
  const read = (householdId: string): Promise<JsonApiResource[]> => {
    const held = memo?.get(householdId);
    if (held) return held;

    const pending = householdResources(client, householdId);
    memo?.set(householdId, pending);
    // Never remember a failure — the next student in this household deserves
    // a real attempt — and the handler here is also what keeps a rejection
    // nobody else got round to awaiting from surfacing as an unhandled one.
    pending.catch(() => {
      if (memo?.get(householdId) === pending) memo.delete(householdId);
    });
    return pending;
  };

  /*
   * A few at a time, because a child of separated parents is in two households
   * and neither read needs the other. Awaited and indexed in the person's own
   * order all the same: the index keeps the first copy of a resource it sees,
   * so who wins must not depend on which household answered first.
   */
  const householdIds = householdIdsOf(person).slice(0, MAX_HOUSEHOLD_FETCHES);
  for (let start = 0; start < householdIds.length; start += HOUSEHOLD_CONCURRENCY) {
    const batch = householdIds.slice(start, start + HOUSEHOLD_CONCURRENCY).map(read);
    for (const pending of batch) addToIncludedIndex(index, await pending);
  }
}
