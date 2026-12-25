/**
 * The one-off half of the insights screen (Journey 4 meeting Journey 5).
 *
 * A retreat is not an instance of anything. Nobody can have missed three of
 * them in a row, no streak means anything, and the trend strip has nothing to
 * compare a bus trip against — which is why one-offs belong to no gathering's
 * page and appear only under the list of all of them.
 *
 * The one thing a one-off can answer that no other screen does is who we met
 * there and have not seen since. What each one drew is on Events, beside it.
 */
import { memo, useState } from 'react';
import { Button, Card } from '@/components/ui';
import { ExportCsvButton } from '@/components/ExportCsvButton';
import { CopyContactsButton, FollowUpActions } from '@/features/dashboard/FollowUpActions';
import {
  buildOneOffOnlyCsv,
  NO_EXPORT_CONTEXT,
  type FollowUpCsvContext,
} from '@/features/dashboard/followUpCsv';
import { ListFoot, ListHeader, PersonList, PersonRow } from '@/features/dashboard/PersonRow';
import { exportFilename } from '@/lib/csv';
import type { OneOffOnlyStudent } from '@/features/dashboard/insights';
import { gradeSentence } from '@/lib/grades';
import { useTranslations } from 'use-intl';
import { useGrades } from '@/hooks/usePureStrings';
import { useTimeFormats } from '@/hooks/useTimeFormats';

/** A camp can leave a hundred of these, and each row reads a family's contact. */
const FIRST_ROWS = 10;

export interface OneOffOnlyListProps {
  items: readonly OneOffOnlyStudent[];
}

/**
 * Met once, never since.
 *
 * The friend somebody brought on the retreat. They fall through every other
 * list on this screen: never MIA, because they have no gathering to have
 * drifted from, and off the new-faces list as soon as their first visit ages
 * out of the window. Rendered only when it has somebody in it — a permanent
 * empty card here would just be a reminder that retreats exist.
 *
 * Memoised for the reason `MiaList` is.
 */
export const OneOffOnlyList = memo(function OneOffOnlyList({
  items,
  className,
  exportContext = NO_EXPORT_CONTEXT,
}: OneOffOnlyListProps & { className?: string; exportContext?: FollowUpCsvContext }) {
  const time = useTimeFormats();
  const grades = useGrades();
  const t = useTranslations('OneOff');
  const tList = useTranslations('FollowUpList');
  const [all, setAll] = useState(false);
  if (items.length === 0) return null;

  return (
    <Card className={className}>
      <ListHeader title={t('onlyTitle')} count={items.length} description={t('onlyDescription')} />

      <PersonList columns={2}>
        {(all ? items : items.slice(0, FIRST_ROWS)).map((item) => (
          <PersonRow
            key={item.student.id}
            student={item.student}
            detail={[
              gradeSentence(grades, item.student),
              item.events[0]?.title,
              time.shortDate(item.metAt),
            ]
              .filter(Boolean)
              .join(', ')}
          >
            <FollowUpActions quiet student={item.student} />
          </PersonRow>
        ))}
      </PersonList>

      <ListFoot>
        {!all && items.length > FIRST_ROWS ? (
          <Button variant="ghost" size="md" onClick={() => setAll(true)}>
            {tList('showAll', { count: items.length })}
          </Button>
        ) : null}
        <CopyContactsButton
          students={items.map((item) => item.student)}
          title={t('onlyExportTitle', { count: items.length })}
        />
        <ExportCsvButton
          build={() => ({
            filename: exportFilename({ kind: 'follow-up', scope: 'met-once', at: new Date() }),
            contents: buildOneOffOnlyCsv(grades, items, exportContext),
          })}
          count={items.length}
          noun="students"
          label={tList('export')}
        />
      </ListFoot>
    </Card>
  );
});
