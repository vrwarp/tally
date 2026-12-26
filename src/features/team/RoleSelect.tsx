/**
 * What somebody is in one place: Viewer, Counselor or Leader.
 *
 * One control for the Team screen and for an event's own list, so that the same
 * question looks the same in both. Admin is not on it, because admin is not a
 * role anybody holds in a place.
 */
import { useTranslations } from 'use-intl';
import { ROLE_LABEL } from '@/features/team/Identity';
import type { PlaceRole } from '@/lib/eventAccess';

/** Least to most, which is how "what may they do" is read. */
export const PLACE_ROLE_OPTIONS: readonly PlaceRole[] = ['viewer', 'counselor', 'core'];

export function RoleSelect({
  label,
  value,
  disabled,
  onChange,
}: {
  label: string;
  value: PlaceRole;
  disabled?: boolean;
  onChange: (role: PlaceRole) => void;
}) {
  const t = useTranslations('Team');
  return (
    <select
      aria-label={label}
      value={value}
      disabled={disabled}
      onChange={(changed) => onChange(changed.target.value as PlaceRole)}
      className="min-h-11 rounded-xl bg-ink-950 px-2 text-sm text-ink-100 ring-1 ring-ink-700 focus:outline-none focus:ring-2 focus:ring-brand-400 disabled:opacity-50 pointer-fine:min-h-9"
    >
      {PLACE_ROLE_OPTIONS.map((role) => (
        <option key={role} value={role}>
          {t(ROLE_LABEL[role])}
        </option>
      ))}
    </select>
  );
}
