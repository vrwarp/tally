/**
 * Whether what just landed says anything the kiosk is not already holding.
 *
 * Most of the kiosk's reads come back with the answer it has: a warm boot reads
 * its own caches twice, a pulse moves for a field no lobby screen draws, and the
 * register is re-read every five minutes on evenings when nobody has come in
 * since. Each of those arrives as a new object, and every memo in `KioskApp`
 * keyed on it (the scoped pool, the search over it, the family digits, the owed
 * offer) runs again over four hundred children to reach what is already on the
 * glass. Comparing first is one pass and no allocation; keeping the held copy is
 * what makes React stop there.
 */
import type { KioskStudent } from './search';
import type { KioskParticipationScope } from './storage';

export function sameSet(a: ReadonlySet<string>, b: ReadonlySet<string>): boolean {
  if (a === b) return true;
  if (a.size !== b.size) return false;
  for (const item of a) if (!b.has(item)) return false;
  return true;
}

export function sameMap(a: ReadonlyMap<string, string>, b: ReadonlyMap<string, string>): boolean {
  if (a === b) return true;
  if (a.size !== b.size) return false;
  for (const [key, value] of a) if (b.get(key) !== value) return false;
  return true;
}

/** Row by row and in order: a list that only re-sorted is still a new list. */
export function sameRoster(a: readonly KioskStudent[], b: readonly KioskStudent[]): boolean {
  if (a === b) return true;
  return (
    a.length === b.length &&
    a.every((held, index) => {
      const next = b[index]!;
      return (
        held === next ||
        (held.id === next.id &&
          held.firstName === next.firstName &&
          held.lastName === next.lastName &&
          held.grade === next.grade &&
          held.searchName === next.searchName &&
          held.hasAllergies === next.hasAllergies)
      );
    })
  );
}

/** The phone index, by key: Firestore promises nothing about the order of a map. */
export function sameIndex(
  a: Readonly<Record<string, string[]>>,
  b: Readonly<Record<string, string[]>>,
): boolean {
  if (a === b) return true;
  const digits = Object.keys(a);
  if (digits.length !== Object.keys(b).length) return false;
  return digits.every((key) => {
    const held = a[key];
    const next = b[key];
    if (!Array.isArray(held) || !Array.isArray(next)) return false;
    return held.length === next.length && held.every((id, index) => id === next[index]);
  });
}

export function sameScope(a: KioskParticipationScope, b: KioskParticipationScope): boolean {
  return sameSet(a.participated, b.participated) && sameSet(a.recent, b.recent);
}
