/**
 * Moving a church from "one role each, and some gatherings limited" to groups.
 *
 * Before: everybody held one role, and it held on every gathering but those
 * somebody had limited to a list. After: a role is held in a place, and only
 * Church-wide is on every gathering (`generated/eventAccess.ts`).
 *
 * What it does, so that nobody loses anything on the day:
 *
 *  - the core team, and admins, become Church-wide leaders;
 *  - counselors and viewers go into one new group, **Volunteers**, as what they
 *    already were;
 *  - Volunteers goes on every gathering that was open to everybody;
 *  - a limited gathering keeps the people on its list, each by name.
 *
 * The one thing anybody gains is the core team's: they are on the gatherings
 * that had been limited without them. `gains` in the report names those.
 *
 * The old fields are left where they are. Nothing reads them, and they are what
 * putting it back would be done from.
 *
 * Planned as a pure function of what is stored, so that a rehearsal and the
 * real thing cannot differ. Safe to run twice: whatever has been converted
 * already is skipped.
 */
import { BREAK_GLASS_MS } from './kiosk/breakGlass.js';
import { Timestamp } from 'firebase-admin/firestore';
import { PATHS, type FirestoreLike } from './firestore.js';
import {
  CHURCH_WIDE,
  NOWHERE,
  eventPlace,
  withPlace,
  type MemberOf,
  type PlaceRole,
} from './generated/eventAccess.js';
import { chainKey } from './generated/materialize.js';
import { storedRole } from './membership.js';

export const VOLUNTEERS = 'volunteers';

/** Set once the gatherings have been converted, so that a second run leaves new ones alone. */
export const CHANGEOVER_DOC = 'config/accessChangeover';

type Row = { id: string; data: Record<string, unknown> };

export interface ChangeoverPlan {
  writes: Array<{ path: string; data: Record<string, unknown> }>;
  leaders: string[];
  volunteers: string[];
  /** Gatherings Volunteers goes on. */
  open: string[];
  /** Gatherings that keep their own people. */
  limited: string[];
  /** Core members who had been left off a limited gathering, and are on it now. */
  gains: Array<{ uid: string; chain: string }>;
  invitations: string[];
}

function strings(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string') : [];
}

export function planChangeover(input: {
  users: readonly Row[];
  access: readonly Row[];
  events: readonly Row[];
  series: readonly Row[];
  invitations: readonly Row[];
  alreadyRun: boolean;
  now: Date;
}): ChangeoverPlan {
  const plan: ChangeoverPlan = {
    writes: [],
    leaders: [],
    volunteers: [],
    open: [],
    limited: [],
    gains: [],
    invitations: [],
  };
  const lists = new Map(input.access.map((row) => [row.id, row.data]));
  const limited = [...lists].filter(([, data]) => data.restricted === true && !data.groups);

  for (const { id, data } of input.users) {
    if (data.memberOf) continue;
    let memberOf: MemberOf = NOWHERE;
    if (data.role === 'core' || data.role === 'admin') {
      memberOf = withPlace(memberOf, CHURCH_WIDE, 'core');
      plan.leaders.push(id);
      if (data.role === 'core') {
        for (const [chain, list] of limited) {
          if (!strings(list.members).includes(id)) plan.gains.push({ uid: id, chain });
        }
      }
    } else {
      // Anything unrecognised was drawn as a counselor and refused every write.
      const role: PlaceRole = data.role === 'counselor' ? 'counselor' : 'viewer';
      memberOf = withPlace(memberOf, VOLUNTEERS, role);
      plan.volunteers.push(id);
      for (const [chain, list] of limited) {
        if (strings(list.members).includes(id)) {
          memberOf = withPlace(memberOf, eventPlace(chain), role);
        }
      }
    }
    plan.writes.push({
      path: `${PATHS.users}/${id}`,
      data: { memberOf, role: storedRole(memberOf, data.role === 'admin') },
    });
  }

  const chains = new Set(lists.keys());
  if (!input.alreadyRun) {
    for (const { id } of input.series) chains.add(id);
    for (const { id, data } of input.events) {
      chains.add(
        chainKey({
          id,
          seriesId: typeof data.seriesId === 'string' ? data.seriesId : null,
          recurrenceRootId: typeof data.recurrenceRootId === 'string' ? data.recurrenceRootId : null,
        }),
      );
    }
  }
  for (const chain of [...chains].sort()) {
    const list = lists.get(chain);
    if (list?.groups) continue;
    const closed = list?.restricted === true;
    (closed ? plan.limited : plan.open).push(chain);
    plan.writes.push({
      path: `${PATHS.eventAccess}/${chain}`,
      data: { chainKey: chain, groups: closed ? [] : [VOLUNTEERS] },
    });
  }

  for (const { id, data } of input.invitations) {
    if (data.resolvedAt != null || data.groups) continue;
    const leads = data.role === 'core' || data.role === 'admin';
    plan.invitations.push(id);
    plan.writes.push({
      path: `${PATHS.invitations}/${id}`,
      data: { groups: [leads ? CHURCH_WIDE : VOLUNTEERS] },
    });
  }

  if (!input.alreadyRun) {
    const at = Timestamp.fromDate(input.now);
    // First, so that nobody is ever in a group that does not exist.
    plan.writes.unshift({
      path: `${PATHS.groups}/${VOLUNTEERS}`,
      data: { name: 'Volunteers', updatedAt: at },
    });
    // The day this lands is the day a kiosk is likeliest to be refused.
    plan.writes.push({
      path: PATHS.kioskBreakGlass,
      data: { until: Timestamp.fromMillis(input.now.getTime() + BREAK_GLASS_MS) },
    });
    // Last, so that a run that stopped half way is one to run again.
    plan.writes.push({ path: CHANGEOVER_DOC, data: { at } });
  }
  return plan;
}

const BATCH_LIMIT = 400;

export async function changeOver(
  db: FirestoreLike,
  options: { apply: boolean; now: Date },
): Promise<ChangeoverPlan> {
  const rows = async (path: string): Promise<Row[]> =>
    (await db.collection(path).get()).docs.map((doc) => ({ id: doc.id, data: doc.data() ?? {} }));
  const [users, access, events, series, invitations, marker] = await Promise.all([
    rows(PATHS.users),
    rows(PATHS.eventAccess),
    rows(PATHS.events),
    rows(PATHS.eventSeries),
    rows(PATHS.invitations),
    db.doc(CHANGEOVER_DOC).get(),
  ]);
  const plan = planChangeover({
    users,
    access,
    events,
    series,
    invitations,
    alreadyRun: marker.exists,
    now: options.now,
  });

  if (options.apply) {
    for (let at = 0; at < plan.writes.length; at += BATCH_LIMIT) {
      const batch = db.batch();
      for (const { path, data } of plan.writes.slice(at, at + BATCH_LIMIT)) {
        batch.set(db.doc(path), data, { merge: true });
      }
      await batch.commit();
    }
  }
  return plan;
}
