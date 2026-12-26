import { useCallback } from 'react';
import { useTranslations } from 'use-intl';
import { useData } from '@/context/dataContext';
import { CHURCH_WIDE } from '@/lib/eventAccess';

/**
 * What a group is called on screen, from its id.
 *
 * Church-wide is not a group anybody made, so it has no stored name and is said
 * in the reader's own language. Null for a group that has been deleted since.
 */
export function useGroupName(): (id: string) => string | null {
  const t = useTranslations('Groups');
  const { groups } = useData();
  return useCallback(
    (id) => (id === CHURCH_WIDE ? t('churchWide') : (groups.get(id)?.name ?? null)),
    [groups, t],
  );
}
