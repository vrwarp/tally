/**
 * The team, for the two screens that have to name people rather than count them.
 *
 * Deliberately not in `DataProvider`. Every other stream up there is needed on
 * nearly every screen; this one is needed on exactly two — a locked gathering's
 * row, which says who can let you in, and the access sheet, which lists who is
 * on it. Putting it at the root would open a listener on the whole team for
 * every counselor on every screen, in a deployment where nobody has restricted
 * anything and it would never be read.
 *
 * So it is subscribed on demand, and `enabled` is how a caller says the
 * question has actually come up. A chooser with no locked gatherings on it
 * never reads a single document.
 */
import { useEffect, useMemo, useState } from 'react';
import { subscribeUsers } from '@/services/users';
import type { UserProfile } from '@/types';

export interface Team {
  /** Everybody with a profile, active or not, in email order. */
  members: UserProfile[];
  byUid: Map<string, UserProfile>;
  loading: boolean;
  /**
   * The directory could not be read. Distinct from an empty team for the one
   * caller that is about to *write* against the names — the access sheet's
   * press — which must not read "nobody could be read" as "nobody".
   */
  failed: boolean;
}

const NONE: UserProfile[] = [];

export function useTeam(enabled: boolean): Team {
  const [members, setMembers] = useState<UserProfile[]>(NONE);
  const [loading, setLoading] = useState(enabled);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    if (!enabled) {
      // Turned off before the first snapshot: nothing is coming, so nothing is
      // loading.
      setLoading(false);
      return;
    }
    setLoading(true);
    setFailed(false);

    const unsubscribe = subscribeUsers(
      (next) => {
        setMembers(next);
        setFailed(false);
        setLoading(false);
      },
      () => {
        // A directory that cannot be read is not worth a banner on a screen
        // about something else: the names simply do not appear, and every
        // caller already has a sentence for that case. The flag is for the
        // one caller whose sentence has to say so before a write.
        setFailed(true);
        setLoading(false);
      },
    );

    return unsubscribe;
  }, [enabled]);

  const byUid = useMemo(() => new Map(members.map((member) => [member.id, member])), [members]);

  return { members, byUid, loading, failed };
}

/**
 * What to call somebody when the screen has room for one name.
 *
 * Falls back to the email's local part rather than to the whole address: a
 * counselor reading "ask miriam.achebe to add you" can act on it, and one
 * reading "ask miriam.achebe@stpauls.example.org" is reading a line that has
 * wrapped twice.
 */
export function shortName(profile: UserProfile | undefined): string | null {
  if (!profile) return null;
  const display = profile.displayName?.trim();
  if (display) return display.split(/\s+/)[0] ?? display;
  const local = profile.email.split('@')[0];
  return local && local.length > 0 ? local : null;
}

/**
 * What to call somebody when the screen has room for the whole name.
 *
 * The locked page and the sheet: a forename is the app's entire answer to
 * somebody who has never met Miriam, in a lobby of two hundred, so where a
 * line can hold "Miriam Achebe" it does. The address is the fallback for a
 * profile that never got a display name, and it is the whole address rather
 * than its local part because here it is the only thing identifying a person.
 */
export function fullName(profile: UserProfile): string {
  return profile.displayName?.trim() || profile.email;
}

/**
 * Who is asking, by the directory's name for the account. Null when the
 * directory has not landed or does not know them.
 *
 * Never the name on the ask itself, which the asker's own browser wrote: a
 * leader told "Ruth Kim is asking" presses Add on the strength of it, and the
 * account that lands on the gathering has to be Ruth Kim's.
 */
export function askerName(
  request: { uid: string },
  byUid: ReadonlyMap<string, UserProfile>,
): string | null {
  const profile = byUid.get(request.uid);
  return profile ? fullName(profile) : null;
}
