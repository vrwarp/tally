/**
 * The birthday box itself, on its own so a form can draw it without importing
 * the save path in `EditBirthday.tsx` — the quick-add sheet on the check-in
 * screen does exactly that, and has no business reaching Firestore to do it.
 */
import { MaskedField } from '@/components/ui';
import { describeBirthdayField } from '@/lib/birthdayField';
import { birthdayMaskGhost, formatBirthdayInput } from '@/lib/birthdayInput';
import { useTranslations } from 'use-intl';
import { useBirthdayStrings } from '@/hooks/useBirthdayStrings';

export interface BirthdayFieldProps {
  value: string;
  onChange: (value: string) => void;
  /**
   * What Planning Center holds: `YYYY-MM-DD` where the details read has been
   * given a year, `MM-DD` where only the roster's day is known, and null when
   * there is no birthdate at all.
   */
  onFile: string | null;
  /** A refusal from a save attempt, which outranks the live reading below. */
  error?: string | null;
  disabled?: boolean;
  /** Injectable so a test can decide which years are in the future. */
  now?: Date;
}

/**
 * One box that punctuates itself, over a sentence that keeps up with the typing.
 *
 * The three controls this replaced — a month dropdown, a day box, a year box —
 * were the database's shape rather than a person's. Nobody says a birthday in
 * three fields; they say "December the fourteenth", and on a phone at a door
 * they type `1214`. So the box takes digits and puts the slashes in itself, and
 * draws the rest of `MM / DD / YYYY` faded behind what is still to come — the
 * shape is answered rather than asked for.
 *
 * The sentence underneath is the other half. `1214` and `112` are readings of
 * what somebody meant, and a reading made silently is one nobody can correct, so
 * the date is printed in words before anybody presses Save. It goes through
 * `hint` and `error` rather than a paragraph of its own so that the control is
 * described by it, turns red with it, and reads like every other field here.
 */
export function BirthdayField({
  value,
  onChange,
  onFile,
  error,
  disabled,
  now,
}: BirthdayFieldProps) {
  const tCommon = useTranslations('Common');
  const birthdayStrings = useBirthdayStrings();
  const note = describeBirthdayField(birthdayStrings, value, { onFile, now });
  const wrong = error ?? (note.tone === 'bad' ? note.say : null);

  return (
    <MaskedField
      label={tCommon('birthday')}
      value={value}
      onValueChange={onChange}
      format={formatBirthdayInput}
      ghost={birthdayMaskGhost(value)}
      disabled={disabled}
      // Digits are the whole vocabulary now, so a numeric keypad is the right
      // one — and it is the keyboard this is used on, at a door, one-handed.
      inputMode="numeric"
      autoComplete="off"
      // A full `MM / DD / YYYY`. The formatter refuses to return more; this
      // stops the browser accepting a longer paste first.
      maxLength={14}
      className="tabular-nums"
      hint={wrong ? undefined : note.say}
      error={wrong}
    />
  );
}
