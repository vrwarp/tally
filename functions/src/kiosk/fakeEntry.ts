/**
 * Removing a registration that was never a family.
 *
 * The lobby kiosk takes a child's word for it, so a made-up name goes on the
 * roster, is checked in, and is counted. Discarding used to be the only answer
 * to that and it is the wrong one: it takes the child off the roster and keeps
 * the check-in, on purpose, because a real child really came and a head count
 * already reported must not drop. For a name nobody has, the count is the
 * mistake. So Review asks which of the two it was, and this is the second.
 *
 * ## Why this may delete a student document when nothing else does
 *
 * Every other removal leaves the document, inactive, because attendance points
 * at it. Here the attendance goes too, in the same transaction, so nothing is
 * left to point.
 *
 * ## What is never touched
 *
 * Only a child still held for review and belonging to nobody else. One who was
 * approved, merged into a roster row, or linked to the church's directory is
 * left exactly as they are. The hold is read again inside the transaction that
 * deletes, so an approval made on another screen in the same moment wins.
 *
 * ## Afterwards
 *
 * A kiosk that was offline may still hold a tap for the child. A student id
 * Tally minted, with no document behind it, is how `landing.ts` knows one:
 * it parks the record for a person rather than putting the child back.
 */
import type { Firestore } from 'firebase-admin/firestore';
import { PATHS, type DocumentRefLike, type FirestoreLike } from '../firestore.js';
import { linkageOfData } from '../backends/scan.js';
import { isHeldForReview } from '../backends/pendingReview.js';
import { parseStudentId } from '../generated/backendIds.js';

/** Every document filed under one student, as full paths, the student's own left out. */
export type FindStudentTraces = (studentId: string) => Promise<string[]>;

/**
 * `FindStudentTraces` against the real database.
 *
 * Takes the raw handle because it needs `collectionGroup`, which
 * `FirestoreLike` deliberately does not offer. The attendance read is ordered
 * only so that it is served by the index the student's own history already uses.
 *
 * An RSVP is asked for by path under each gathering that takes them: a
 * collection-group read of `rsvps` would need an index of its own, for a
 * handful of trips.
 */
export function studentTracesIn(firestore: Firestore): FindStudentTraces {
  return async (studentId) => {
    const [attendance, parked, transitions, trips] = await Promise.all([
      firestore
        .collectionGroup('attendance')
        .where('studentId', '==', studentId)
        .orderBy('checkedInAt', 'desc')
        .select()
        .get(),
      firestore.collection(PATHS.kioskParkedRecords).where('studentId', '==', studentId).select().get(),
      firestore.collection('transitions').where('studentId', '==', studentId).select().get(),
      firestore.collection(PATHS.events).where('requiresRsvp', '==', true).select().get(),
    ]);
    const rsvps =
      trips.docs.length === 0
        ? []
        : await firestore.getAll(
            ...trips.docs.map((trip) => trip.ref.collection('rsvps').doc(studentId)),
          );
    return [
      ...[...attendance.docs, ...parked.docs, ...transitions.docs].map((doc) => doc.ref.path),
      ...rsvps.filter((rsvp) => rsvp.exists).map((rsvp) => rsvp.ref.path),
    ];
  };
}

/**
 * Whether this student is a kiosk entry nobody has decided about, that nothing
 * else leans on: still held, unknown to the church's directory, and not the row
 * another one was merged into, whose history would be left pointing at nobody.
 */
function isErasable(studentId: string, data: Record<string, unknown>): boolean {
  return (
    isHeldForReview(data) &&
    parseStudentId(studentId) === null &&
    linkageOfData(data) === null &&
    !(Array.isArray(data.mergedFromStudentIds) && data.mergedFromStudentIds.length > 0)
  );
}

/**
 * Whether a child still held here cannot be erased. Asked of the whole card
 * before any of it is deleted, so a refusal changes nothing.
 */
export async function anyHeldButNotErasable(
  db: FirestoreLike,
  studentIds: readonly string[],
): Promise<boolean> {
  const students = await Promise.all(
    studentIds.map((id) => db.doc(`${PATHS.students}/${id}`).get()),
  );
  return students.some((student, index) => {
    const data = student.data() ?? {};
    return isHeldForReview(data) && !isErasable(studentIds[index]!, data);
  });
}

/**
 * Deletes one held child and everything filed under them. False when the child
 * is somebody this may not touch; true for one an earlier press already
 * deleted, so a removal that failed part way can be finished by pressing again.
 */
export async function eraseHeldStudent(
  db: FirestoreLike,
  studentId: string,
  findTraces: FindStudentTraces,
): Promise<boolean> {
  const ref = db.doc(`${PATHS.students}/${studentId}`);
  const refsOf = async (): Promise<DocumentRefLike[]> =>
    (await findTraces(studentId)).map((path) => db.doc(path));

  const traces = await refsOf();
  const erased = await db.runTransaction(async (tx) => {
    const student = await tx.get(ref);
    if (!student.exists) return parseStudentId(studentId) === null;
    if (!isErasable(studentId, student.data() ?? {})) return false;
    for (const trace of traces) tx.delete(trace);
    tx.delete(ref);
    return true;
  });
  if (!erased) return false;

  // A kiosk tap that landed between the search and the transaction. From here
  // on `landOne` finds no student and parks instead.
  await Promise.all((await refsOf()).map((trace) => trace.delete()));
  return true;
}
