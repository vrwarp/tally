import { fullName } from '@/features/events/useTeam';
import { normalizeForSearch } from '@/lib/utils';
import type { UserProfile } from '@/types';

export const byName = (a: UserProfile, b: UserProfile) => fullName(a).localeCompare(fullName(b));

/**
 * Whether what was typed finds this person: by name with accents, spacing and
 * punctuation forgiven, the way the roster's own search forgives them, or by
 * the address they sign in with — which is all a leader may have for
 * somebody they invited, and the only thing that tells two Sams apart.
 *
 * No typos, unlike the roster: a near miss here puts a different adult on a
 * roster of minors. And only the part before the @ until an @ is typed, or
 * "gmail" would find the whole ministry.
 */
export function foundBy(member: UserProfile, query: string): boolean {
  const gapless = (value: string) => normalizeForSearch(value).replace(/ /g, '');
  const name = gapless(query);
  if (name.length > 0 && gapless(fullName(member)).includes(name)) return true;
  const typed = query.trim().toLowerCase();
  const address = member.email.toLowerCase();
  const searched = typed.includes('@') ? address : (address.split('@')[0] ?? '');
  return typed.length > 0 && searched.includes(typed);
}
