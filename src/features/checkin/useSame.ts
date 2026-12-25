/**
 * The last value again, for as long as the next one says the same thing.
 *
 * The rows, the header and the breakdown are memoised, and a memo asks whether
 * a value is the same object rather than whether it is the same answer. Two of
 * the page's are rebuilt with nothing changed in them: the gathering, whenever
 * any document on the calendar is written, and the breakdown, on every letter
 * typed.
 *
 * For small plain data only: numbers, words, dates, and lists and objects of
 * them. Anything else is only ever equal to itself.
 */
import { useRef } from 'react';

const isPlain = (value: object): boolean =>
  Array.isArray(value) || Object.getPrototypeOf(value) === Object.prototype;

export function sameValue(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) return false;
  if (a instanceof Date && b instanceof Date) return a.getTime() === b.getTime();
  if (!isPlain(a) || !isPlain(b) || Array.isArray(a) !== Array.isArray(b)) return false;
  const keys = Object.keys(a);
  return (
    keys.length === Object.keys(b).length &&
    keys.every(
      (key) => Object.hasOwn(b, key) && sameValue(a[key as keyof typeof a], b[key as keyof typeof b]),
    )
  );
}

export function useSame<T>(value: T): T {
  const held = useRef(value);
  if (!sameValue(held.current, value)) held.current = value;
  return held.current;
}
