/**
 * What is wrong with the roster read, in one sentence, or nothing.
 *
 * Two things can be. The read failed, and the names on the screen are this
 * device's saved copy or none at all. Or it landed and one backend did not
 * answer, which is smaller: the rest is fresh, and the missing backend's
 * students are still drawn from the saved copy. With one backend connected the
 * second cannot happen, because its failure is the whole read's.
 */
import { useLocale, useTranslations } from 'use-intl';
import { useData } from '@/context/dataContext';

export interface RosterProblem {
  text: string;
  /** The whole read failed. */
  failed: boolean;
}

export function useRosterProblem(): RosterProblem | null {
  const { rosterError, rosterBackends } = useData();
  const t = useTranslations('Roster');
  const locale = useLocale();

  if (rosterError) return { text: rosterError.message, failed: true };
  const down = (rosterBackends ?? []).filter((entry) => !entry.ok);
  if (down.length === 0) return null;

  /*
   * `Intl.ListFormat` rather than `join(' and ')`: the conjunction and the
   * separators are a property of the language — 和 and 、 in Chinese — and
   * this list is one or two backend names, never a sentence to translate.
   */
  const names = new Intl.ListFormat(locale, { style: 'long', type: 'conjunction' }).format(
    down.map((entry) => entry.displayName),
  );
  return { text: t('backendDown', { names }), failed: false };
}
