/**
 * The HTTP surface: routing, JSON:API projection, pagination and errors.
 *
 * This implements the slice of Planning Center People that Tally actually
 * calls. It is deliberately faithful about the awkward parts — the `included`
 * side-loading rules, the fact that a household's people arrive without their
 * emails, the 429 with `Retry-After` — because those are the parts the client
 * has code to handle, and a simulator that smooths them over would test nothing.
 */
import { CHECKINS_BASE_PATH, routeCheckIns } from './checkinsHandler.js';
import type {
  SimHousehold,
  SimHouseholdMembership,
  SimList,
  SimPerson,
  SimRequest,
  SimResponse,
} from './types.js';
import type { SimulatorStore } from './store.js';

/* -------------------------------------------------------------------------- */
/* Query parsing                                                               */
/* -------------------------------------------------------------------------- */

export type QueryNode = string | { [key: string]: QueryNode };

/**
 * Parses `where[updated_at][gt]=2026-01-01&include=emails,households` into a
 * nested object. The inverse of the client's `buildQueryString`, including its
 * habit of leaving bracket characters unescaped.
 */
export function parseQuery(raw: string): Record<string, QueryNode> {
  const result: Record<string, QueryNode> = {};
  if (!raw) return result;

  for (const pair of raw.split('&')) {
    if (!pair) continue;
    const eq = pair.indexOf('=');
    const rawKey = eq === -1 ? pair : pair.slice(0, eq);
    const value = eq === -1 ? '' : decodeURIComponent(pair.slice(eq + 1).replace(/\+/g, ' '));

    const segments = splitKey(decodeURIComponent(rawKey));
    let cursor: Record<string, QueryNode> = result;
    for (let i = 0; i < segments.length - 1; i += 1) {
      const segment = segments[i]!;
      const next = cursor[segment];
      if (typeof next !== 'object') cursor[segment] = {};
      cursor = cursor[segment] as Record<string, QueryNode>;
    }
    cursor[segments[segments.length - 1]!] = value;
  }

  return result;
}

function splitKey(key: string): string[] {
  const match = /^([^[]+)((\[[^\]]*\])*)$/.exec(key);
  if (!match) return [key];
  const head = match[1]!;
  const rest = match[2] ?? '';
  const brackets = [...rest.matchAll(/\[([^\]]*)\]/g)].map((m) => decodeURIComponent(m[1] ?? ''));
  return [head, ...brackets];
}

function scalar(node: QueryNode | undefined): string | undefined {
  return typeof node === 'string' ? node : undefined;
}

function nested(node: QueryNode | undefined): Record<string, QueryNode> {
  return node && typeof node === 'object' ? node : {};
}

function csv(node: QueryNode | undefined): string[] {
  const value = scalar(node);
  return value ? value.split(',').map((part) => part.trim()).filter(Boolean) : [];
}

/* -------------------------------------------------------------------------- */
/* Filtering                                                                   */
/* -------------------------------------------------------------------------- */

function normalizeName(value: string): string {
  return value.toLowerCase().replace(/\s+/g, ' ').trim();
}

/** Name match shared by both search filters: full name or nickname, normalised. */
function matchesName(person: SimPerson, needle: string): boolean {
  const full = normalizeName(`${person.first_name} ${person.last_name}`);
  const nick = person.nickname ? normalizeName(`${person.nickname} ${person.last_name}`) : '';
  return full.includes(needle) || (nick !== '' && nick.includes(needle));
}

/**
 * Applies the `where[...]` clauses Tally uses. Unknown clauses are ignored, in
 * line with the real API, which quietly drops filters it does not recognise.
 */
export function applyWhere(
  people: readonly SimPerson[],
  where: Record<string, QueryNode>,
  /** Only needed by the filters that reach past the person record itself. */
  store?: SimulatorStore,
): SimPerson[] {
  let result = [...people];

  const child = scalar(where.child);
  if (child !== undefined) {
    const wanted = child === 'true';
    result = result.filter((person) => person.child === wanted);
  }

  const grade = scalar(where.grade);
  if (grade !== undefined) {
    const wanted = Number(grade);
    result = result.filter((person) => person.grade === wanted);
  }

  const status = scalar(where.status);
  if (status !== undefined) {
    result = result.filter((person) => person.status === status);
  }

  const id = scalar(where.id);
  if (id !== undefined) {
    result = result.filter((person) => person.id === id);
  }

  const searchName = scalar(where.search_name);
  if (searchName !== undefined) {
    const needle = normalizeName(searchName);
    result = result.filter((person) => matchesName(person, needle));
  }

  /*
   * `where[search_name_or_email]` — what the "add a student" search sends.
   *
   * Modelled as name-or-email rather than as an alias for `search_name`,
   * because the difference is the whole reason the app picks this parameter:
   * a leader looking for somebody they only know by address gets nothing from
   * a name search, and a simulator that quietly ignored the distinction would
   * let that ship.
   */
  const searchNameOrEmail = scalar(where.search_name_or_email);
  if (searchNameOrEmail !== undefined) {
    const needle = normalizeName(searchNameOrEmail);
    const address = searchNameOrEmail.trim().toLowerCase();
    result = result.filter(
      (person) =>
        matchesName(person, needle) ||
        (address !== '' &&
          (store?.emailsFor(person.id) ?? []).some((email) =>
            email.address.toLowerCase().includes(address),
          )),
    );
  }

  const updatedAt = nested(where.updated_at);
  const after = scalar(updatedAt.gt);
  if (after) {
    const bound = Date.parse(after);
    result = result.filter((person) => Date.parse(person.updated_at) > bound);
  }
  const atOrAfter = scalar(updatedAt.gte);
  if (atOrAfter) {
    const bound = Date.parse(atOrAfter);
    result = result.filter((person) => Date.parse(person.updated_at) >= bound);
  }

  return result;
}

function applyOrder(people: SimPerson[], order: string | undefined): SimPerson[] {
  if (!order) return [...people].sort((a, b) => a.id.localeCompare(b.id));

  const descending = order.startsWith('-');
  const field = descending ? order.slice(1) : order;

  const compare = (a: SimPerson, b: SimPerson): number => {
    switch (field) {
      case 'updated_at':
        return Date.parse(a.updated_at) - Date.parse(b.updated_at);
      case 'created_at':
        return Date.parse(a.created_at) - Date.parse(b.created_at);
      case 'last_name':
        return a.last_name.localeCompare(b.last_name) || a.first_name.localeCompare(b.first_name);
      case 'first_name':
        return a.first_name.localeCompare(b.first_name);
      case 'grade':
        return (a.grade ?? -1) - (b.grade ?? -1);
      default:
        return a.id.localeCompare(b.id);
    }
  };

  // Ties break on id so pagination cannot drop or repeat a record — the failure
  // an unstable sort produces here looks exactly like a sync bug.
  const sorted = [...people].sort((a, b) => compare(a, b) || a.id.localeCompare(b.id));
  return descending ? sorted.reverse() : sorted;
}

/* -------------------------------------------------------------------------- */
/* JSON:API projection                                                         */
/* -------------------------------------------------------------------------- */

interface Resource {
  type: string;
  id: string;
  attributes: Record<string, unknown>;
  relationships?: Record<string, unknown>;
}

function personResource(person: SimPerson, store: SimulatorStore): Resource {
  const households = store.householdsForPerson(person.id);
  return {
    type: 'Person',
    id: person.id,
    attributes: {
      first_name: person.first_name,
      last_name: person.last_name,
      nickname: person.nickname,
      given_name: person.given_name,
      name: `${person.first_name} ${person.last_name}`,
      grade: person.grade,
      graduation_year: person.graduation_year,
      birthdate: person.birthdate,
      child: person.child,
      gender: person.gender ?? null,
      medical_notes: person.medical_notes,
      status: person.status,
      inactivated_at: person.inactivated_at,
      people_permissions: person.people_permissions,
      site_administrator: person.site_administrator,
      created_at: person.created_at,
      updated_at: person.updated_at,
    },
    relationships: {
      households: {
        data: households.map((household) => ({ type: 'Household', id: household.id })),
      },
    },
  };
}

/**
 * A List, as `GET /lists` returns it.
 *
 * `total_people` is computed from the membership rather than stored, because
 * that is what makes the picker's count trustworthy: a fixture cannot claim
 * eleven members and then serve nine.
 */
function listResource(list: SimList, store: SimulatorStore): Resource {
  return {
    type: 'List',
    id: list.id,
    attributes: {
      name: list.name,
      description: list.description ?? null,
      total_people: list.member_ids.filter((id) => store.personById(id) !== undefined).length,
      refreshed_at: list.refreshed_at ?? null,
      auto_refresh: list.auto_refresh ?? false,
      invalid: list.invalid ?? false,
      starred: list.starred ?? false,
      status: 'complete',
      returns: 'people',
    },
  };
}

function emailResource(email: ReturnType<SimulatorStore['emailsFor']>[number]): Resource {
  return {
    type: 'Email',
    id: email.id,
    attributes: {
      address: email.address,
      location: email.location,
      primary: email.primary,
      blocked: email.blocked,
    },
    relationships: { person: { data: { type: 'Person', id: email.person_id } } },
  };
}

function phoneResource(phone: ReturnType<SimulatorStore['phonesFor']>[number]): Resource {
  return {
    type: 'PhoneNumber',
    id: phone.id,
    attributes: {
      number: phone.number,
      e164: phone.e164,
      location: phone.location,
      primary: phone.primary,
    },
    relationships: { person: { data: { type: 'Person', id: phone.person_id } } },
  };
}

/**
 * Builds the `included` array for a page of people.
 *
 * The one rule worth stating: `households.people` side-loads the *Person*
 * records in a household but not their emails or phone numbers, exactly as the
 * real API behaves. That gap is why the sync makes a second pass over
 * `/households/{id}/household_memberships`, so the simulator must reproduce it
 * rather than helpfully filling it in.
 */
function buildIncluded(
  people: readonly SimPerson[],
  includes: readonly string[],
  store: SimulatorStore,
): Resource[] {
  const wanted = new Set(includes);
  const out = new Map<string, Resource>();
  const add = (resource: Resource) => out.set(`${resource.type}:${resource.id}`, resource);

  for (const person of people) {
    if (wanted.has('emails')) store.emailsFor(person.id).forEach((e) => add(emailResource(e)));
    if (wanted.has('phone_numbers')) {
      store.phonesFor(person.id).forEach((p) => add(phoneResource(p)));
    }

    if (wanted.has('households') || wanted.has('households.people')) {
      for (const household of store.householdsForPerson(person.id)) {
        add({
          type: 'Household',
          id: household.id,
          attributes: {
            name: household.name,
            member_count: store.memberCount(household.id),
            primary_contact_id: household.primary_contact_id,
            primary_contact_name: household.primary_contact_name,
          },
          relationships: {
            people: {
              data: store
                .membershipsForHousehold(household.id)
                .map((m) => ({ type: 'Person', id: m.person_id })),
            },
          },
        });

        if (wanted.has('households.people')) {
          for (const membership of store.membershipsForHousehold(household.id)) {
            const member = store.personById(membership.person_id);
            if (member) add(personResource(member, store));
          }
        }
      }
    }

    if (wanted.has('field_data')) {
      for (const datum of store.fieldDataFor(person.id)) {
        add({
          type: 'FieldDatum',
          id: datum.id,
          attributes: { value: datum.value },
          relationships: {
            // `customizable` is what the real API calls the owning person;
            // `person` is kept alongside for any older reader of this shape.
            customizable: { data: { type: 'Person', id: datum.person_id } },
            person: { data: { type: 'Person', id: datum.person_id } },
            field_definition: {
              data: { type: 'FieldDefinition', id: datum.field_definition_id },
            },
          },
        });

        if (wanted.has('field_data.field_definition')) {
          const definition = store.fieldDefinitionById(datum.field_definition_id);
          if (definition) {
            add({
              type: 'FieldDefinition',
              id: definition.id,
              attributes: {
                name: definition.name,
                slug: definition.slug,
                data_type: definition.data_type,
              },
            });
          }
        }
      }
    }
  }

  return [...out.values()];
}

/* -------------------------------------------------------------------------- */
/* Responses                                                                   */
/* -------------------------------------------------------------------------- */

function json(status: number, body: unknown, headers: Record<string, string> = {}): SimResponse {
  return {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', ...headers },
    body: JSON.stringify(body),
  };
}

function error(status: number, title: string, detail: string): SimResponse {
  return json(status, {
    errors: [{ status: String(status), title, detail, code: title.toLowerCase().replace(/\s+/g, '_') }],
  });
}

/* -------------------------------------------------------------------------- */
/* Routing                                                                     */
/* -------------------------------------------------------------------------- */

const PERSON_PATH = /^\/people\/([^/]+)$/;
const LIST_PEOPLE_PATH = /^\/lists\/([^/]+)\/people$/;
const LIST_PATH = /^\/lists\/([^/]+)$/;
const HOUSEHOLD_MEMBERSHIPS_PATH = /^\/households\/([^/]+)\/household_memberships$/;
const PERSON_PHONES_PATH = /^\/people\/([^/]+)\/phone_numbers$/;
const PERSON_EMAILS_PATH = /^\/people\/([^/]+)\/emails$/;

/**
 * `household_role` is a closed enum upstream, and the simulator enforces it.
 *
 * Worth the four lines because the value that is *not* in it is the obvious
 * one: `child`, the word Planning Center itself uses for the flag on a Person
 * and the word anybody writing this call reaches for. A simulator that accepts
 * whatever string it is handed lets that through every test and e2e run, and
 * the 422 arrives for the first time in a church's lobby, on the last write of
 * a registration — after the parent has already been created.
 */
const HOUSEHOLD_ROLES = new Set(['parent_guardian', 'adult', 'other_adult', 'child_or_dependent']);

function checkAuth(request: SimRequest, store: SimulatorStore): SimResponse | null {
  const header = request.authorization ?? '';
  if (!header.toLowerCase().startsWith('basic ')) {
    return error(401, 'Unauthorized', 'A Personal Access Token is required.');
  }
  const decoded = Buffer.from(header.slice(6).trim(), 'base64').toString('utf8');
  const separator = decoded.indexOf(':');
  const appId = separator === -1 ? decoded : decoded.slice(0, separator);
  const secret = separator === -1 ? '' : decoded.slice(separator + 1);

  if (appId !== store.appId || secret !== store.secret) {
    return error(401, 'Unauthorized', 'The Personal Access Token was not recognised.');
  }
  return null;
}

/**
 * Serves one request. Pure with respect to HTTP: it takes a parsed request and
 * returns a response, so the same function backs both the injected `fetch` used
 * by unit tests and the `node:http` server used by the end-to-end suite.
 */
export function handleRequest(request: SimRequest, store: SimulatorStore): SimResponse {
  const response = route(request, store);
  store.requestLog.push({
    method: request.method,
    path: request.path,
    query: request.query,
    status: response.status,
  });
  return response;
}

function route(request: SimRequest, store: SimulatorStore): SimResponse {
  // Health check answers before auth so a container orchestrator can probe it.
  if (request.path === '/_health') {
    return json(200, { ok: true, people: store.people.length });
  }

  const fault = store.takeFault();
  if (fault) {
    return json(
      fault.status,
      { errors: [{ status: String(fault.status), title: fault.message, detail: fault.message }] },
      fault.retryAfter !== undefined ? { 'retry-after': String(fault.retryAfter) } : {},
    );
  }

  const unauthorized = checkAuth(request, store);
  if (unauthorized) return unauthorized;

  const query = parseQuery(request.query);
  const method = request.method.toUpperCase();

  /*
   * The other product on this host. On the real API, People and Check-Ins are
   * `/people/v2` and `/check-ins/v2` beside each other, behind one credential
   * and one rate limiter — which is why the delegation happens *after* the
   * auth check and the fault above, not before.
   */
  if (request.path.startsWith(CHECKINS_BASE_PATH)) {
    return routeCheckIns(request, query, store);
  }

  if (method === 'GET' && request.path === '/people') {
    return servePeople(collectionFor(query, store), query, store, request.path, request.query);
  }

  if (method === 'GET' && request.path === '/lists') {
    return serveLists(query, store, request.path, request.query);
  }

  /*
   * The org's custom-field vocabulary. Tally reads it once per cache window to
   * learn whether this church keeps an `attendees_uuid` field — the pointer
   * that says which Attendees person a Planning Center person is. Small enough
   * that one page is always the whole answer.
   */
  if (method === 'GET' && request.path === '/field_definitions') {
    const definitions = store.fieldDefinitions;
    return json(200, {
      data: definitions.map((definition) => ({
        type: 'FieldDefinition',
        id: definition.id,
        attributes: {
          name: definition.name,
          slug: definition.slug,
          data_type: definition.data_type,
          deleted_at: null,
        },
      })),
      included: [],
      meta: { total_count: definitions.length, count: definitions.length },
    });
  }

  const listMatch = LIST_PEOPLE_PATH.exec(request.path);
  if (method === 'GET' && listMatch) {
    const list = store.listById(decodeURIComponent(listMatch[1]!));
    if (!list) return error(404, 'Not Found', `No list with id "${listMatch[1]}".`);
    const members = list.member_ids
      .map((id) => store.personById(id))
      .filter((person): person is SimPerson => person !== undefined);
    return servePeople(members, query, store, request.path, request.query);
  }

  const singleListMatch = LIST_PATH.exec(request.path);
  if (method === 'GET' && singleListMatch) {
    const list = store.listById(decodeURIComponent(singleListMatch[1]!));
    if (!list) return error(404, 'Not Found', `No list with id "${singleListMatch[1]}".`);
    return json(200, { data: listResource(list, store) });
  }

  const personMatch = PERSON_PATH.exec(request.path);
  if (method === 'GET' && personMatch) {
    const personId = decodeURIComponent(personMatch[1]!);
    const person = store.personById(personId);
    if (!person) {
      // A buried person answers the way pcomirror does: 410, with the merge
      // trail on the stone. Never-held ids stay raw Planning Center's 404.
      const stone = store.tombstoneFor(personId);
      if (stone) {
        return json(410, {
          errors: [{
            status: '410', code: '410', title: 'Gone', detail: 'resource deleted',
            ...(stone.mergedInto ? { meta: { merged_into: stone.mergedInto } } : {}),
          }],
        });
      }
      return error(404, 'Not Found', `No person with id "${personMatch[1]}".`);
    }
    return json(200, {
      data: personResource(person, store),
      included: buildIncluded([person], csv(query.include), store),
    });
  }

  const membershipMatch = HOUSEHOLD_MEMBERSHIPS_PATH.exec(request.path);
  if (method === 'GET' && membershipMatch) {
    return serveMemberships(decodeURIComponent(membershipMatch[1]!), query, store);
  }

  if (method === 'POST' && request.path === '/people') {
    const attributes = extractAttributes(request.body);
    if (!attributes) return error(400, 'Bad Request', 'Expected a JSON:API document with data.attributes.');
    if (!String(attributes.first_name ?? '').trim() || !String(attributes.last_name ?? '').trim()) {
      return error(422, 'Unprocessable Entity', 'first_name and last_name are required.');
    }
    // The measured behaviour this models answers `201` as if it had kept
    // everything — so the discard happens before the store, and the response
    // below faithfully reports the thinner person that resulted.
    const kept = Object.fromEntries(
      Object.entries(attributes).filter(([name]) => !store.createDiscards.includes(name)),
    );
    const created = store.createPerson(kept);
    return json(201, { data: personResource(created, store) });
  }

  /*
   * Contact records are created against their owner, not against `/emails` or
   * `/phone_numbers` at the top level — the real API has no way to say who a
   * loose one belongs to. Tally's parent-contact write-back is the only caller,
   * and the nesting is exactly what stops it inventing a contact for nobody.
   */
  const phonesMatch = PERSON_PHONES_PATH.exec(request.path);
  if (method === 'POST' && phonesMatch) {
    const personId = decodeURIComponent(phonesMatch[1]!);
    if (!store.personById(personId)) {
      return error(404, 'Not Found', `No person with id "${personId}".`);
    }
    const attributes = extractAttributes(request.body);
    const number = String(attributes?.number ?? '').trim();
    if (!number) return error(422, 'Unprocessable Entity', 'number is required.');
    const created = store.addPhone(personId, number, attributes?.primary !== false);
    return json(201, { data: phoneResource(created) });
  }

  const emailsMatch = PERSON_EMAILS_PATH.exec(request.path);
  if (method === 'POST' && emailsMatch) {
    const personId = decodeURIComponent(emailsMatch[1]!);
    if (!store.personById(personId)) {
      return error(404, 'Not Found', `No person with id "${personId}".`);
    }
    const attributes = extractAttributes(request.body);
    const address = String(attributes?.address ?? '').trim();
    if (!address) return error(422, 'Unprocessable Entity', 'address is required.');
    const created = store.addEmail(personId, address, attributes?.primary !== false);
    return json(201, { data: emailResource(created) });
  }

  /*
   * `POST /households` and `POST /households/{id}/household_memberships`.
   *
   * Both take their subject as a JSON:API *relationship* rather than an
   * attribute — the household's members and the membership's person — which is
   * the part of these two endpoints most worth modelling faithfully, because it
   * is the part a caller is most likely to get wrong.
   */
  if (method === 'POST' && request.path === '/households') {
    const attributes = extractAttributes(request.body) ?? {};
    const memberIds = relationshipIds(request.body, 'people');
    const created = store.createHousehold({ attributes, memberIds });
    if (!created) {
      return error(422, 'Unprocessable Entity', 'A household needs a primary contact who exists.');
    }
    return json(201, { data: householdResource(created, store) });
  }

  if (method === 'POST' && membershipMatch) {
    const householdId = decodeURIComponent(membershipMatch[1]!);
    const attributes = extractAttributes(request.body) ?? {};
    // Mirrors the store's own reading of the field: absent or blank means "let
    // the simulator decide", anything else has to be a role the API knows.
    const role = attributes.household_role == null ? '' : String(attributes.household_role).trim();
    if (role.length > 0 && !HOUSEHOLD_ROLES.has(role)) {
      return error(422, 'Unprocessable Entity', `${role} is not a valid household role`);
    }
    // The relationship is authoritative; `person_id` is accepted alongside it
    // because the real API documents both.
    const personId = relationshipIds(request.body, 'person')[0] ?? attributes.person_id;
    const created = store.addHouseholdMember(householdId, { ...attributes, person_id: personId });
    if (!created) {
      return error(404, 'Not Found', 'No such household, or no such person to add to it.');
    }
    return json(201, { data: membershipResource(created, householdId) });
  }

  if (method === 'PATCH' && personMatch) {
    const attributes = extractAttributes(request.body);
    if (!attributes) return error(400, 'Bad Request', 'Expected a JSON:API document with data.attributes.');
    const updated = store.updatePerson(decodeURIComponent(personMatch[1]!), attributes);
    if (!updated) return error(404, 'Not Found', `No person with id "${personMatch[1]}".`);
    return json(200, { data: personResource(updated, store) });
  }

  return error(404, 'Not Found', `${method} ${request.path} is not implemented by the simulator.`);
}

/**
 * The ids under `data.relationships.<name>.data`, which JSON:API allows to be
 * either one identifier or a list of them.
 */
function relationshipIds(body: unknown, name: string): string[] {
  if (!body || typeof body !== 'object') return [];
  const data = (body as { data?: unknown }).data;
  if (!data || typeof data !== 'object') return [];
  const relationships = (data as { relationships?: unknown }).relationships;
  if (!relationships || typeof relationships !== 'object') return [];
  const entry = (relationships as Record<string, unknown>)[name];
  if (!entry || typeof entry !== 'object') return [];

  const identifiers = (entry as { data?: unknown }).data;
  const list = Array.isArray(identifiers) ? identifiers : identifiers ? [identifiers] : [];
  return list
    .map((item) => (item && typeof item === 'object' ? (item as { id?: unknown }).id : null))
    .filter((id): id is string => typeof id === 'string' && id.length > 0);
}

/** One household, as `POST /households` hands it back. */
function householdResource(household: SimHousehold, store: SimulatorStore): Resource {
  return {
    type: 'Household',
    id: household.id,
    attributes: {
      name: household.name,
      member_count: store.memberCount(household.id),
      primary_contact_id: household.primary_contact_id,
      primary_contact_name: household.primary_contact_name,
    },
    relationships: {
      people: {
        data: store
          .membershipsForHousehold(household.id)
          .map((membership) => ({ type: 'Person', id: membership.person_id })),
      },
    },
  };
}

/** One membership, in the shape `serveMemberships` uses. */
function membershipResource(membership: SimHouseholdMembership, householdId: string): Resource {
  return {
    type: 'HouseholdMembership',
    id: membership.id,
    attributes: {
      household_role: membership.household_role,
      person_name: membership.person_name,
      pending: membership.pending,
    },
    relationships: {
      person: { data: { type: 'Person', id: membership.person_id } },
      household: { data: { type: 'Household', id: householdId } },
    },
  };
}

function extractAttributes(body: unknown): Record<string, unknown> | null {
  if (!body || typeof body !== 'object') return null;
  const data = (body as { data?: unknown }).data;
  if (!data || typeof data !== 'object') return null;
  const attributes = (data as { attributes?: unknown }).attributes;
  if (!attributes || typeof attributes !== 'object') return null;
  return attributes as Record<string, unknown>;
}

/** `GET /people` honours both `filter=` and `where[...]`. */
function collectionFor(
  query: Record<string, QueryNode>,
  store: SimulatorStore,
): readonly SimPerson[] {
  const filters = csv(query.filter);

  if (filters.includes('admins') || filters.includes('organization_admins')) {
    return store.people.filter((person) => person.site_administrator);
  }
  return store.people;
}

/** The `per_page` (capped at the store's page size, at least 1) and `offset` a request asks for. */
function pageWindow(
  store: SimulatorStore,
  query: Record<string, QueryNode>,
): { perPage: number; offset: number } {
  const requestedPerPage = Number(scalar(query.per_page) ?? store.pageSize);
  const perPage = Math.max(
    1,
    Math.min(store.pageSize, Number.isFinite(requestedPerPage) ? requestedPerPage : store.pageSize),
  );
  const offset = Math.max(0, Number(scalar(query.offset) ?? 0) || 0);
  return { perPage, offset };
}

/**
 * Rebuilds a page URL, preserving every filter the caller sent.
 *
 * The real API's `links.next` carries the whole query forward. Dropping it
 * would make page two of a filtered sweep return the *unfiltered* collection —
 * which reads as a client bug and is anything but.
 */
function pageUrl(store: SimulatorStore, selfPath: string, rawQuery: string, offset: number): string {
  /*
   * Parsed rather than split on `&`, because the raw pairs are still
   * percent-encoded and `URLSearchParams.append` encodes again. The double
   * encoding turned `include=phone_numbers%2Chouseholds` into
   * `…%252Chouseholds` on the next link, the include list stopped parsing on
   * page three, and every sweep quietly lost its side-loaded phone numbers
   * exactly one page after anybody's test data ran out.
   */
  const params = new URLSearchParams();
  for (const [key, value] of new URLSearchParams(rawQuery)) {
    if (key === 'offset') continue;
    params.append(key, value);
  }
  params.append('offset', String(offset));
  // Bracket characters are left literal, matching the client's own encoder and
  // keeping a logged URL readable.
  return `${store.publicUrl}${selfPath}?${params.toString().replace(/%5B/g, '[').replace(/%5D/g, ']')}`;
}

/**
 * The same page, addressed the way Planning Center addresses it.
 *
 * The real API's `links.next` is origin-relative — `/people/v2/people?offset=100`
 * — so that is what the default mode sends. `absolute-links` sends the whole
 * URL, which is what a proxy that rewrites links would produce, and what this
 * simulator used to send in every mode.
 */
function nextPageLink(
  store: SimulatorStore,
  selfPath: string,
  rawQuery: string,
  offset: number,
): string {
  const absolute = pageUrl(store, selfPath, rawQuery, offset);
  if (store.pagination === 'absolute-links') return absolute;

  // Path and query only. Parsed rather than sliced so a `publicUrl` carrying a
  // port or a base path still yields a link that resolves back to this server.
  const parsed = new URL(absolute);
  return `${parsed.pathname}${parsed.search}`;
}

function servePeople(
  candidates: readonly SimPerson[],
  query: Record<string, QueryNode>,
  store: SimulatorStore,
  selfPath: string,
  rawQuery: string,
): SimResponse {
  const filtered = applyWhere(candidates, nested(query.where), store);
  const ordered = applyOrder(filtered, scalar(query.order));

  const { perPage, offset } = pageWindow(store, query);

  const page = ordered.slice(offset, offset + perPage);
  const nextOffset = offset + perPage;
  const hasMore = nextOffset < ordered.length;

  const body: Record<string, unknown> = {
    links: { self: pageUrl(store, selfPath, rawQuery, offset) },
    data: page.map((person) => personResource(person, store)),
    included: buildIncluded(page, csv(query.include), store),
    meta: {
      total_count: ordered.length,
      count: page.length,
      can_order_by: ['updated_at', 'created_at', 'last_name', 'first_name', 'grade'],
    },
  };

  if (hasMore) {
    // `no-cursor` deliberately advertises nothing: the client has to keep
    // walking on its own while pages arrive full.
    if (store.pagination === 'links' || store.pagination === 'absolute-links') {
      (body.links as Record<string, string>).next = nextPageLink(store, selfPath, rawQuery, nextOffset);
    } else if (store.pagination === 'meta') {
      (body.meta as Record<string, unknown>).next = { offset: nextOffset };
    }
  }

  return json(200, body);
}

/**
 * `GET /lists` — the collection the roster picker reads.
 *
 * Only the two query parameters Tally sends are honoured: `where[name]`, which
 * the real API matches server-side, and `order=name`. A church with hundreds of
 * lists is the case this exists for, so pagination is the same offset walk as
 * everywhere else rather than a single unbounded page.
 */
function serveLists(
  query: Record<string, QueryNode>,
  store: SimulatorStore,
  selfPath: string,
  rawQuery: string,
): SimResponse {
  const name = scalar(nested(query.where).name);
  const needle = name?.trim().toLowerCase() ?? '';

  const matched = store.lists.filter(
    (list) => needle === '' || list.name.toLowerCase().includes(needle),
  );

  const descending = (scalar(query.order) ?? '').startsWith('-');
  const key = (scalar(query.order) ?? 'name').replace(/^-/, '');
  const ordered = [...matched].sort((a, b) => {
    const compared =
      key === 'total_people'
        ? a.member_ids.length - b.member_ids.length
        : a.name.localeCompare(b.name);
    // Ties break on id, so a page boundary cannot drop or repeat a list.
    return compared || a.id.localeCompare(b.id);
  });
  if (descending) ordered.reverse();

  const { perPage, offset } = pageWindow(store, query);
  const page = ordered.slice(offset, offset + perPage);
  const nextOffset = offset + perPage;

  const body: Record<string, unknown> = {
    links: { self: pageUrl(store, selfPath, rawQuery, offset) },
    data: page.map((list) => listResource(list, store)),
    included: [],
    meta: { total_count: ordered.length, count: page.length },
  };

  if (nextOffset < ordered.length) {
    if (store.pagination === 'links' || store.pagination === 'absolute-links') {
      (body.links as Record<string, string>).next = nextPageLink(store, selfPath, rawQuery, nextOffset);
    } else if (store.pagination === 'meta') {
      (body.meta as Record<string, unknown>).next = { offset: nextOffset };
    }
  }

  return json(200, body);
}

/**
 * `GET /households/{id}/household_memberships`.
 *
 * This is the endpoint that carries `household_role`, and with
 * `include=person,person.emails,person.phone_numbers` it is the only way to get
 * a parent's contact details in one place.
 */
function serveMemberships(
  householdId: string,
  query: Record<string, QueryNode>,
  store: SimulatorStore,
): SimResponse {
  const household = store.householdById(householdId);
  if (!household) return error(404, 'Not Found', `No household with id "${householdId}".`);

  const memberships = store.membershipsForHousehold(householdId);
  const includes = new Set(csv(query.include));
  const included: Resource[] = [];
  const seen = new Set<string>();
  const add = (resource: Resource) => {
    const key = `${resource.type}:${resource.id}`;
    if (seen.has(key)) return;
    seen.add(key);
    included.push(resource);
  };

  for (const membership of memberships) {
    const person = store.personById(membership.person_id);
    if (!person) continue;
    if (includes.has('person')) add(personResource(person, store));
    if (includes.has('person.emails')) {
      store.emailsFor(person.id).forEach((email) => add(emailResource(email)));
    }
    if (includes.has('person.phone_numbers')) {
      store.phonesFor(person.id).forEach((phone) => add(phoneResource(phone)));
    }
  }

  return json(200, {
    links: { self: `${store.publicUrl}/households/${householdId}/household_memberships` },
    data: memberships.map((membership) => ({
      type: 'HouseholdMembership',
      id: membership.id,
      attributes: {
        household_role: membership.household_role,
        person_name: membership.person_name,
        pending: membership.pending,
      },
      relationships: {
        person: { data: { type: 'Person', id: membership.person_id } },
        household: { data: { type: 'Household', id: householdId } },
      },
    })),
    included,
    meta: { total_count: memberships.length, count: memberships.length },
  });
}
