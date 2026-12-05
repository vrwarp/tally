/**
 * What a student document may hold for somebody no backend has yet — read back
 * for the push that creates them.
 *
 * Both fields are optional, typed at a door by a counselor, and checked by the
 * rules on the way in (`validStudent`). They are checked again here because the
 * server's reads do not go through the rules, and a value that fails is simply
 * not sent: the person is still created, without it.
 */
import { FieldValue } from 'firebase-admin/firestore';

export type StagedGender = 'male' | 'female';

/** `male`, `female`, or null when the document holds neither. */
export function stagedGender(data: Record<string, unknown>): StagedGender | null {
  return data.gender === 'male' || data.gender === 'female' ? data.gender : null;
}

/**
 * The birthday a counselor typed at quick-add: `MM-DD`, or `YYYY-MM-DD` when
 * they had the year. Null for anything else.
 *
 * Unlike the gender and the grade, this one does not stay. Tally holds no
 * dates of birth (docs/minors-data.md); the document carries it only until the
 * push hands it to the backend, and the push removes it — see
 * `DROP_STAGED_BIRTHDAY`.
 */
export function stagedBirthday(data: Record<string, unknown>): string | null {
  const value = data.birthday;
  if (typeof value !== 'string') return null;
  const match = /^(?:(\d{4})-)?(\d{2})-(\d{2})$/.exec(value);
  if (!match) return null;
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  return value;
}

/**
 * Spread into the update that records a push, created or linked. The backend
 * holds the birthday from here on, or — for a person who was already there —
 * holds its own answer, which outranks a day typed at a door.
 */
export const DROP_STAGED_BIRTHDAY = { birthday: FieldValue.delete() } as const;
