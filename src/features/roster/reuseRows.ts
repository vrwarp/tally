/**
 * Handing back the roster rows nothing changed about, as the objects they
 * already were.
 *
 * The provider rebuilds `students` every time the students collection delivers
 * a snapshot, and a check-in delivers one: tapping a name writes that student's
 * document, Firestore echoes the collection back in fresh objects, and
 * `mergeRoster` spreads `{ ...target, ... }` over every row that has a document
 * of its own — which, in a ministry a year into using Tally, is very nearly all
 * of them. So one tap handed the check-in screen five hundred brand new
 * `Student` objects that said exactly what the five hundred it already had said.
 *
 * That is expensive in the one place with no budget for it. `StudentRow` skips
 * its own re-render behind a `sameEntry` guard whose first and cheapest clause
 * is `a.student === b.student`, and a fresh object fails it for every row on the
 * list; measured over five hundred rows, fresh entries wrapping the *same*
 * student objects cost 8.69 ms and fresh entries wrapping fresh students cost
 * 82.76 ms. On the old Android phones the counselors hold at the door that is
 * the difference between a tap that feels immediate and one that does not.
 *
 * So this walks the merged roster once and puts the previous render's object
 * back wherever the new row says the same thing. It is deliberately its own
 * module rather than a few more lines inside `mergeRoster.ts` or
 * `pendingEdits.ts`, for the reason those two already give for being apart:
 * each answers exactly one question — "which document and which backend row are
 * the same person", "what is somebody in the middle of changing about them" —
 * and this answers a third, "has anything about them actually moved".
 */
import type { Student } from '@/types';

/** A pair of rows, and whether one thing about them is the same. */
type Same = (a: Student, b: Student) => boolean;

/**
 * Two instants, compared by when they are and not by which object they are.
 *
 * Firestore's converter builds a fresh `Date` out of every `Timestamp` in every
 * snapshot, so comparing these with `===` would report every row as changed and
 * this whole module would do nothing at all while looking like it worked.
 */
function sameInstant(a: Date | null | undefined, b: Date | null | undefined): boolean {
  return (a?.getTime() ?? null) === (b?.getTime() ?? null);
}

/** Two lists, compared by what is in them: a snapshot restates one in a new array. */
function sameList(mine: readonly string[] | undefined, theirs: readonly string[] | undefined): boolean {
  if (mine === theirs) return true;
  // One of them absent and the other not is a difference — "never merged into"
  // is not "merged into and undone".
  if (!mine || !theirs) return false;
  if (mine.length !== theirs.length) return false;
  for (let index = 0; index < mine.length; index += 1) {
    if (mine[index] !== theirs[index]) return false;
  }
  return true;
}

/**
 * How each field of a student is compared, for every field there is.
 *
 * This has to be complete, and at runtime an incomplete one would fail without a
 * sound — which is the whole reason it is typed over `keyof Student`, so that a
 * field added to `Student` and not to this is a compile error naming it. The
 * precedent is one layer up in this same data path: `rosterSignature` in
 * `DataProvider.tsx` is a list of the same shape, `birthday` was missing from it,
 * and so saving a birthday wrote it upstream, re-read the roster, found a snapshot
 * the signature called identical, and kept the array it already had — the row
 * behind the panel went on saying "No birthday" until somebody reloaded the page.
 * A field missing from *this* is that bug again and slightly worse: the row would
 * be judged unchanged, the previous object handed back in its place, and a value
 * that did move would sit frozen on the check-in screen with nothing short of a
 * reload to shift it.
 *
 * A function apiece rather than a list of names to loop over: `a[field]` with
 * twenty-eight different names is a lookup the engine cannot specialise, and it
 * made this pass over five hundred rows three times what it is.
 */
const COMPARED: { readonly [Field in keyof Required<Student>]: Same } = {
  id: (a, b) => a.id === b.id,
  firstName: (a, b) => a.firstName === b.firstName,
  lastName: (a, b) => a.lastName === b.lastName,
  grade: (a, b) => a.grade === b.grade,
  notes: (a, b) => a.notes === b.notes,
  status: (a, b) => a.status === b.status,
  isVisitor: (a, b) => a.isVisitor === b.isVisitor,
  pcoPersonId: (a, b) => a.pcoPersonId === b.pcoPersonId,
  upstreamPushPending: (a, b) => a.upstreamPushPending === b.upstreamPushPending,
  upstreamRecordMissing: (a, b) => a.upstreamRecordMissing === b.upstreamRecordMissing,
  upstreamBackend: (a, b) => a.upstreamBackend === b.upstreamBackend,
  upstreamPersonId: (a, b) => a.upstreamPersonId === b.upstreamPersonId,
  pendingReview: (a, b) => a.pendingReview === b.pendingReview,
  mergedIntoStudentId: (a, b) => a.mergedIntoStudentId === b.mergedIntoStudentId,
  recreatedAsStudentId: (a, b) => a.recreatedAsStudentId === b.recreatedAsStudentId,
  searchName: (a, b) => a.searchName === b.searchName,
  fromPlanningCenter: (a, b) => a.fromPlanningCenter === b.fromPlanningCenter,
  profileComplete: (a, b) => a.profileComplete === b.profileComplete,
  hasAllergies: (a, b) => a.hasAllergies === b.hasAllergies,
  birthday: (a, b) => a.birthday === b.birthday,
  gender: (a, b) => a.gender === b.gender,
  createdBy: (a, b) => a.createdBy === b.createdBy,
  updatedBy: (a, b) => a.updatedBy === b.updatedBy,
  firstAttendedAt: (a, b) => sameInstant(a.firstAttendedAt, b.firstAttendedAt),
  lastAttendedAt: (a, b) => sameInstant(a.lastAttendedAt, b.lastAttendedAt),
  createdAt: (a, b) => sameInstant(a.createdAt, b.createdAt),
  updatedAt: (a, b) => sameInstant(a.updatedAt, b.updatedAt),
  mergedFromStudentIds: (a, b) => sameList(a.mergedFromStudentIds, b.mergedFromStudentIds),
};

const EVERY_FIELD: readonly Same[] = Object.values(COMPARED);

/**
 * Whether two rows say the same thing about the same person.
 *
 * Not deep equality and deliberately not `JSON.stringify`: this runs over every
 * row of a five-hundred-student roster on every snapshot, on a phone, and the
 * whole point of it is to be cheaper than the re-render it prevents.
 */
export function sameStudent(a: Student, b: Student): boolean {
  // A backend row with no document of its own comes through the merge untouched.
  // Stryker disable next-line ConditionalExpression: the walk below agrees.
  if (a === b) return true;
  for (const same of EVERY_FIELD) {
    if (!same(a, b)) return false;
  }
  return true;
}

/**
 * The merged roster, with every unchanged row restored to the object the last
 * render already handed the screen.
 *
 * Returns `previous` itself when nothing moved, so that the array's identity
 * survives too — a screen that memoises on the whole list gets to skip as well,
 * not only the rows. One `Map`, one pass, nothing mutated.
 */
export function reuseRows(
  previous: readonly Student[] | null,
  next: readonly Student[],
): readonly Student[] {
  if (previous === null) return next;

  const held = new Map<string, Student>();
  for (const student of previous) held.set(student.id, student);

  // Rows can arrive, leave and re-sort, so "nothing moved" means the same
  // length and the same object at every position — not merely that no
  // substitution was refused.
  let unmoved = previous.length === next.length;

  const rows = next.map((student, index) => {
    const before = held.get(student.id);
    const row = before !== undefined && sameStudent(before, student) ? before : student;
    if (row !== previous[index]) unmoved = false;
    return row;
  });

  return unmoved ? previous : rows;
}
