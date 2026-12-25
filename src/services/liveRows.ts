/**
 * Turning a live query's snapshots into domain rows, one changed document at a
 * time.
 *
 * Firestore hands a listener the *whole* result set every time any document in
 * it moves, and a check-in moves twice: once when the tap is applied on the
 * device and again when the server acknowledges it. Mapping `snapshot.docs`
 * straight through a converter therefore re-read every field of every document
 * — a year of gatherings, a room of three hundred — to learn about one of them,
 * and handed the screens a new object for each row that had not changed, so
 * nothing downstream could tell which one had.
 */
import type { DocumentData, QueryDocumentSnapshot, QuerySnapshot } from 'firebase/firestore';

/**
 * A mapper for one listener: holds the rows the last snapshot produced, and
 * converts only what `docChanges` names. Rows come back in the snapshot's own
 * order, in a new array each time.
 *
 * Make one per `onSnapshot` call. `docChanges` is relative to the snapshot that
 * same listener last received, so a mapper shared between two of them would
 * answer one with the other's rows.
 *
 * **A document with a write still pending is converted every time, and never
 * held.** The converters date a pending `serverTimestamp()` from the clock and
 * a settled document's missing one from the epoch, and the step from one to the
 * other is a metadata change — which is exactly what `docChanges` leaves out.
 */
export function liveRows<T extends object>(
  convert: (document: QueryDocumentSnapshot<DocumentData>) => T,
): (snapshot: QuerySnapshot<DocumentData>) => T[] {
  let held = new Map<string, T>();

  return (snapshot) => {
    // Nothing held, nothing to invalidate: the first snapshot names every
    // document as a change, and building that list would be for nothing.
    if (held.size > 0) {
      for (const change of snapshot.docChanges()) held.delete(change.doc.id);
    }

    const next = new Map<string, T>();
    const rows = snapshot.docs.map((document) => {
      if (document.metadata.hasPendingWrites) return convert(document);
      const row = held.get(document.id) ?? convert(document);
      next.set(document.id, row);
      return row;
    });
    held = next;
    return rows;
  };
}
