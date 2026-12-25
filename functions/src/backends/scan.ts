/**
 * One pass over the students collection, answering "who is on the roster and
 * which backend holds each of them".
 *
 * The membership is Tally's own: a `students/{id}` document exists for
 * everyone somebody has put on the roster, and that document is the decision.
 * What this scan adds is the sorting into backends — by document id prefix for
 * students a backend originated, by linkage fields for visitors Tally created
 * and later pushed — so a roster read can ask each connected backend about
 * exactly its own people.
 *
 * Read here rather than trusted from the caller, because the whole point of
 * the id scheme is that it says which upstream person a row refers to — a
 * browser that could name the ids would be choosing whose personal details the
 * server fetches.
 */
import { PATHS, type FirestoreLike } from '../firestore.js';
import { isHeldForReview } from './pendingReview.js';
import {
  BACKEND_IDS,
  isBackendId,
  parseStudentId,
  studentIdFor,
  type BackendId,
} from '../generated/backendIds.js';

/** Which backend a student document is linked to, and as whom. */
export interface StudentLinkage {
  backendId: BackendId;
  personId: string;
}

/**
 * The linkage a document's *fields* assert — for a visitor whose document
 * keeps its Tally id for ever. The generic pair wins when present; the older
 * `pcoPersonId` field keeps meaning what it always meant, so documents written
 * before the pair existed need no migration.
 *
 * Trusted because these fields are server-written: the security rules forbid a
 * client to set or change any of them.
 */
export function linkageOfData(data: Record<string, unknown>): StudentLinkage | null {
  const backend = data.upstreamBackend;
  const personId = data.upstreamPersonId;
  if (isBackendId(backend) && typeof personId === 'string' && personId.length > 0) {
    return { backendId: backend, personId };
  }
  const legacy = data.pcoPersonId;
  if (typeof legacy === 'string' && legacy.length > 0) {
    return { backendId: 'pco', personId: legacy };
  }
  return null;
}

function emptyPerBackend<T>(make: () => T): Record<BackendId, T> {
  return Object.fromEntries(BACKEND_IDS.map((id) => [id, make()])) as Record<BackendId, T>;
}

export interface RosterScan {
  /**
   * Backend people Tally has on its roster, per backend — the students whose
   * document id *is* the claim (`students/pco_123`, `students/a32_9f0c…`).
   */
  personIds: Record<BackendId, string[]>;
  /**
   * The people Tally itself put into a backend, whose documents still carry
   * the id Tally gave them. A visitor quick-added at a door is
   * `students/{tally-id}` with no person behind them; the push writes the
   * linkage onto that document — it does not rename it, because every
   * attendance record already points at the id.
   *
   * Kept apart from `personIds` because the two halves answer differently on
   * the client: a `personIds` student *is* their roster row, while a linked
   * student is already a row of their own and the roster read answers for the
   * fields the backend owns, which `mergeRoster` lays onto the document's row.
   */
  linkedPersonIds: Record<BackendId, string[]>;
  /**
   * Which student document each linked person id came from, so a merge the
   * roster read follows can be written back to the right visitor document —
   * their doc id is Tally's own and says nothing about the person.
   */
  studentIdByLinkedPersonId: Record<BackendId, Record<string, string>>;
  /**
   * Which active documents currently carry `upstreamRecordMissing: true`, so the
   * roster read writes the flag only when the answer *changed* — four hundred
   * students must not cost four hundred writes per read.
   */
  recordMissing: Record<string, boolean>;
  /**
   * Active students with no backend person yet — the same rows the Students
   * screen marks "Queued". Counted on this pass rather than its own because
   * the collection has already been read.
   *
   * Students held for review are *not* counted here. They have no backend
   * person for the same reason, but nothing is stuck: no sweep will pick them
   * up and no leader needs to do anything about the queue. Counting them
   * together would make a healthy Sunday morning read as a broken write-back
   * on the Settings card, which is the kind of false alarm that teaches people
   * to ignore the real one.
   */
  queued: number;
  /**
   * Active students waiting for somebody to approve them — see
   * `backends/pendingReview.ts`. Its own number so the Review screen has a
   * badge and Settings can say "3 waiting to be reviewed" rather than
   * "3 queued".
   */
  heldForReview: number;
}

/**
 * Everything the scan, `linkageOfData` and `isHeldForReview` look at.
 *
 * Every roster read starts with this pass, over everybody who has ever been on
 * the roster, and the rest of a student document — what a family typed at the
 * door, who edited it and when — is not part of the question. A field one of
 * the three starts reading has to be named here.
 */
const SCANNED_FIELDS = [
  'status',
  'upstreamBackend',
  'upstreamPersonId',
  'pcoPersonId',
  'pendingReview',
  'upstreamRecordMissing',
];

/** One scan of the students collection, for the things anybody asks of it. */
export async function scanRoster(database: FirestoreLike): Promise<RosterScan> {
  const snapshot = await database.collection(PATHS.students).select(...SCANNED_FIELDS).get();
  const scan: RosterScan = {
    personIds: emptyPerBackend(() => []),
    linkedPersonIds: emptyPerBackend(() => []),
    studentIdByLinkedPersonId: emptyPerBackend(() => ({})),
    recordMissing: {},
    queued: 0,
    heldForReview: 0,
  };

  for (const document of snapshot.docs) {
    const data = document.data() ?? {};

    /*
     * A student taken off the roster keeps their document — every attendance
     * record points at it, so deleting the row would drop past head counts —
     * but stops being somebody Tally asks a backend about. Skipping them here
     * is what makes "remove" mean anything, and it also means Tally reads no
     * personal data at all about a child who has left the ministry. Somebody
     * who has left is not waiting to be created upstream either, so the same
     * skip is what keeps them out of the queued count.
     */
    if (data.status === 'inactive') continue;

    const parsed = parseStudentId(document.id);
    if (parsed) {
      scan.personIds[parsed.backendId].push(parsed.personId);
    } else {
      const linkage = linkageOfData(data);
      if (linkage) {
        scan.linkedPersonIds[linkage.backendId].push(linkage.personId);
        scan.studentIdByLinkedPersonId[linkage.backendId][linkage.personId] = document.id;
      } else if (isHeldForReview(data)) {
        scan.heldForReview += 1;
      } else {
        scan.queued += 1;
      }
    }
    if (data.upstreamRecordMissing === true) scan.recordMissing[document.id] = true;
  }

  return scan;
}

/** Both halves of one backend's membership, the shape its roster read wants. */
export function scanIdsFor(scan: RosterScan, backendId: BackendId): string[] {
  return [...scan.personIds[backendId], ...scan.linkedPersonIds[backendId]];
}

/** The two lookups below, keyed the way they are asked rather than walked. */
interface ScanIndex {
  /** Who holds a prefixed document, per backend. */
  members: Record<BackendId, Set<string>>;
  /** Visitor document id -> the person its linkage fields name. */
  linkageByStudentId: Map<string, StudentLinkage>;
}

const indexes = new WeakMap<RosterScan, ScanIndex>();

/**
 * Built once per scan, on the first lookup.
 *
 * Both lookups are asked once per person — every row of the phone index, every
 * alias, every frozen student — and walking the roster for each answer made
 * those loops quadratic. Held beside the scan rather than on it, so a scan
 * stays plain data; nothing changes one after `scanRoster` returns it.
 */
function indexOf(scan: RosterScan): ScanIndex {
  const held = indexes.get(scan);
  if (held) return held;

  const linkageByStudentId = new Map<string, StudentLinkage>();
  for (const backendId of BACKEND_IDS) {
    for (const [personId, docId] of Object.entries(scan.studentIdByLinkedPersonId[backendId])) {
      if (!linkageByStudentId.has(docId)) linkageByStudentId.set(docId, { backendId, personId });
    }
  }
  const index: ScanIndex = {
    members: Object.fromEntries(
      BACKEND_IDS.map((id) => [id, new Set(scan.personIds[id])]),
    ) as Record<BackendId, Set<string>>,
    linkageByStudentId,
  };
  indexes.set(scan, index);
  return index;
}

/**
 * The student document a backend person's answer lands on — the prefixed
 * document when the id is the claim, the visitor document when the linkage is.
 */
export function studentDocFor(
  scan: RosterScan,
  backendId: BackendId,
  personId: string,
): string | undefined {
  return indexOf(scan).members[backendId].has(personId)
    ? studentIdFor(backendId, personId)
    : scan.studentIdByLinkedPersonId[backendId][personId];
}

/**
 * `studentDocFor` inverted: which backend person a scanned document stands
 * for. From the id when the id is the claim; otherwise from the scan's linked
 * maps, which saves re-reading a document the scan already read.
 */
export function linkageOfStudentDoc(scan: RosterScan, studentDoc: string): StudentLinkage | null {
  const parsed = parseStudentId(studentDoc);
  if (parsed) return parsed;
  return indexOf(scan).linkageByStudentId.get(studentDoc) ?? null;
}
