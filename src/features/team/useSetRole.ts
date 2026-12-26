import { useRef, useState } from 'react';
import { useTranslations } from 'use-intl';
import { useToast } from '@/context/toastContext';
import { fullName } from '@/features/events/useTeam';
import { usePlaceName } from '@/features/team/gatherings';
import { ROLE_LABEL } from '@/features/team/Identity';
import { useServerText } from '@/hooks/useServerText';
import { roleIn, type PlaceRole } from '@/lib/eventAccess';
import { setAdmin, setRoleIn } from '@/services/groups';
import type { UserProfile } from '@/types';

/**
 * Changing what somebody is in a place, said back with a way to undo it.
 *
 * No arm step. A role takes nothing away that a second tap cannot return, and
 * asking about it would teach people to confirm without reading, which ending
 * somebody's access cannot afford.
 */
export function useSetRole() {
  const t = useTranslations('Team');
  const tCommon = useTranslations('Common');
  const { show, dismiss } = useToast();
  const serverText = useServerText();
  const placeName = usePlaceName();
  const [busy, setBusy] = useState<string | null>(null);
  /*
   * One Undo at a time about one role. Two of them each hold the value before
   * their own change, so pressing both gave back the very role the second had
   * just corrected.
   */
  const undo = useRef(new Map<string, string>());

  const run = async (
    key: string,
    write: () => Promise<void>,
    said: string,
    back: (() => void) | null,
  ) => {
    setBusy(key);
    const earlier = undo.current.get(key);
    if (earlier) dismiss(earlier);
    undo.current.delete(key);
    try {
      await write();
      const toast = show(said, {
        tone: 'success',
        ...(back ? { action: { label: tCommon('undo'), onPress: back } } : {}),
      });
      undo.current.set(key, toast);
      return true;
    } catch (cause) {
      show(serverText(cause, t('saveChangeFailed')), { tone: 'error' });
      return false;
    } finally {
      setBusy(null);
    }
  };

  const setRole = (
    member: UserProfile,
    place: string,
    role: PlaceRole | null,
    undoing = false,
  ): Promise<boolean> => {
    const before = roleIn(member.memberOf, place);
    const name = fullName(member);
    const where = placeName(place) ?? t('unknownGathering');
    return run(
      `${member.id} ${place}`,
      () => setRoleIn(member.id, place, role),
      role === null
        ? t('removedFromPlace', { name, place: where })
        : t('roleInPlace', { name, place: where, role: t(ROLE_LABEL[role]) }),
      undoing ? null : () => void setRole(member, place, before, true),
    );
  };

  const changeAdmin = (
    member: UserProfile,
    admin: boolean,
    undoing = false,
  ): Promise<boolean> =>
    run(
      `${member.id} admin`,
      () => setAdmin(member.id, admin),
      t(admin ? 'nowAdmin' : 'noLongerAdmin', { name: fullName(member) }),
      undoing ? null : () => void changeAdmin(member, !admin, true),
    );

  return { busy, setRole, changeAdmin };
}
