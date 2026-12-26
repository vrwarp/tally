import { useCallback } from 'react';
import { useLocale, useTranslations } from 'use-intl';
import { CHURCH_WIDE } from '@/lib/eventAccess';
import type { GatheringName } from '@/services/functions';

/**
 * What an invitation is for, as one list in the reader's language: its groups,
 * then its events.
 *
 * The date of a one-off rides *inside* its name rather than in a clause after
 * it, so a list can hold one dated trip among two repeats without the sentence
 * having to be built differently. Day and month only: the year is noise on
 * something happening this season, and both screens are read once, now.
 *
 * `Intl.ListFormat` rather than a join: the separator and the conjunction
 * belong to the language — 、 and 和 in Chinese — and these are names a leader
 * typed, which are never translated. Church-wide is the one nobody typed.
 *
 * Empty for nothing at all.
 */
export function useInvitedTo(): (
  gatherings: readonly GatheringName[] | undefined,
  groups: readonly string[] | undefined,
) => string {
  const t = useTranslations('Auth');
  const tGroups = useTranslations('Groups');
  const locale = useLocale();

  return useCallback(
    (gatherings = [], groups = []) =>
      new Intl.ListFormat(locale, { style: 'long', type: 'conjunction' }).format([
        ...groups.map((group) => (group === CHURCH_WIDE ? tGroups('churchWide') : group)),
        ...gatherings.map(({ title, oneOffAt }) =>
          oneOffAt === null
            ? title
            : t('oneOffOnly', {
                title,
                date: new Date(oneOffAt).toLocaleDateString(locale, {
                  month: 'short',
                  day: 'numeric',
                }),
              }),
        ),
      ]),
    [locale, t, tGroups],
  );
}
