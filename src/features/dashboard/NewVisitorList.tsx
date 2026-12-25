/**
 * First-timers inside the new-visitor window (Journey 5).
 *
 * Newest first, because a visitor's second visit is decided in the week after
 * their first, and eight weeks of them, because a leader who looks once a month
 * still has names to learn. It shows who arrived, which gathering they arrived
 * at, and the fastest way to say "great to meet you". Most of these
 * students were quick-added at the door and still have no contact, so
 * the row's action is either "reach them" or "finish their profile" — never
 * both, and never nothing.
 *
 * "Never nothing" is the part that took two goes. A row used to reach that
 * promise only for students Tally created: they carry `profileComplete: false`,
 * and the row keyed off that alone. Everybody who came from the roster carries
 * `null` instead — a roster read does not hydrate households — so the same row,
 * for a student the screen already knew nobody could reach, fell through to a
 * sentence saying so and offered nothing to press. Both halves of the answer
 * are threaded in now, and both kinds of unreachable student get somewhere to
 * go.
 */
import { memo, useState } from 'react';
import { ExportCsvButton } from '@/components/ExportCsvButton';
import { Button, Card } from '@/components/ui';
import { AddParentContactButton } from '@/features/dashboard/AddParentContactButton';
import { FollowUpActions } from '@/features/dashboard/FollowUpActions';
import {
  buildNewVisitorCsv,
  NO_EXPORT_CONTEXT,
  type FollowUpCsvContext,
} from '@/features/dashboard/followUpCsv';
import { hasNoAdultContact, NEW_FACES_WEEKS, reachableFor } from '@/features/dashboard/insights';
import {
  ListFoot,
  ListHeader,
  PersonList,
  PersonRow,
  PersonRowsLoading,
} from '@/features/dashboard/PersonRow';
import { exportFilename } from '@/lib/csv';
import { gradeSentence } from '@/lib/grades';
import { type NewVisitor, type Student } from '@/types';
import { useTranslations } from 'use-intl';
import { useGrades } from '@/hooks/usePureStrings';
import { useTimeFormats } from '@/hooks/useTimeFormats';

/** A gathering's second month can have thirty; the newest are the ones to meet. */
const FIRST_ROWS = 8;

export interface NewVisitorListProps {
  items: readonly NewVisitor[];
  /** The gathering's first night ever is inside these weeks, and is left out. */
  justOpened?: boolean;
  /**
   * True while the roster or the history is still being read — `items` is not
   * yet an answer. The card keeps its header over pulse rows, in place, so the
   * answer landing swaps rows rather than recomposing the column.
   */
  loading?: boolean;
  /** The gathering being shown, or null when every gathering is in the list. */
  gatheringTitle?: string | null;
  /**
   * Student id -> whether Planning Center holds a way to reach an adult, from
   * `useAdultContact`.
   *
   * The second half of the answer, and the reason this is a prop rather than
   * something each row works out. `profileComplete` is `null` on every student
   * who came off the roster — a roster read does not hydrate households — so a
   * list that consulted only the flag could never mark one of them incomplete,
   * however certain the screen already was. An absent entry stays `null`:
   * "nobody asked" must not render as "nobody can reach them".
   *
   * Read through `reachableFor`, because a first-timer is exactly the student
   * this map files under an id their row does not have yet: quick-added under
   * Tally's id, answered for under Planning Center's.
   */
  reachable?: ReadonlyMap<string, boolean>;
  /**
   * Called when a row has just put a contact into Planning Center, so
   * the map above — which said the opposite a second ago — is asked again.
   */
  onContactAdded?: () => void;
  /** What the CSV needs that the rows do not carry. See `followUpCsv.ts`. */
  exportContext?: FollowUpCsvContext;
}

/**
 * The same resolution `computeIncompleteProfiles` uses. Tally's own flag wins
 * where it has one, since a visitor who exists nowhere else cannot be looked
 * up, and `null` on either side means unasked.
 */
function isUnreachable(student: Student, reachable?: ReadonlyMap<string, boolean>): boolean {
  return hasNoAdultContact(
    student.profileComplete,
    reachable ? reachableFor(student, reachable) : undefined,
  );
}

/** Memoised for the reason `MiaList` is. */
export const NewVisitorList = memo(function NewVisitorList({
  items,
  justOpened = false,
  loading = false,
  gatheringTitle = null,
  reachable,
  onContactAdded,
  exportContext = NO_EXPORT_CONTEXT,
}: NewVisitorListProps) {
  const t = useTranslations('NewVisitors');
  const tList = useTranslations('FollowUpList');
  const grades = useGrades();
  const [all, setAll] = useState(false);
  const shown = all ? items : items.slice(0, FIRST_ROWS);
  const unreachable = items.filter((item) => isUnreachable(item.student, reachable)).length;

  return (
    <Card className="@container">
      <ListHeader
        tone="new"
        title={t('title')}
        count={loading ? undefined : items.length}
        description={
          !loading && items.length === 0
            ? justOpened
              ? t('emptyOpened')
              : t('empty', { weeks: NEW_FACES_WEEKS })
            : [
                t('description', { weeks: NEW_FACES_WEEKS }),
                unreachable > 0 ? t('noContact', { count: unreachable }) : null,
              ]
                .filter(Boolean)
                .join(' ')
        }
      />

      {loading ? (
        <PersonRowsLoading rows={3} />
      ) : (
        <PersonList>
          {shown.map((visitor) => (
            <NewVisitorRow
              key={visitor.student.id}
              visitor={visitor}
              gatheringTitle={gatheringTitle}
              unreachable={isUnreachable(visitor.student, reachable)}
              onContactAdded={onContactAdded}
            />
          ))}
        </PersonList>
      )}

      {items.length > 0 ? (
        <ListFoot>
          {items.length > shown.length ? (
            <Button variant="ghost" size="md" onClick={() => setAll(true)}>
              {tList('showAll', { count: items.length })}
            </Button>
          ) : null}
          <ExportCsvButton
            build={() => ({
              filename: exportFilename({
                kind: 'follow-up',
                scope: gatheringTitle ? t('exportScopeScoped', { gathering: gatheringTitle }) : t('exportScope'),
                at: new Date(),
              }),
              contents: buildNewVisitorCsv(grades, items, exportContext),
            })}
            count={items.length}
            noun="students"
            label={tList('export')}
          />
        </ListFoot>
      ) : (
        <div className="h-3" />
      )}
    </Card>
  );
});

function NewVisitorRow({
  visitor,
  gatheringTitle,
  unreachable,
  onContactAdded,
}: {
  visitor: NewVisitor;
  /** The page's own gathering, which a row on it has no need to repeat. */
  gatheringTitle: string | null;
  /** Known to have nobody to ring, as opposed to nobody having asked. */
  unreachable: boolean;
  onContactAdded?: () => void;
}) {
  const time = useTimeFormats();
  const grades = useGrades();
  const t = useTranslations('NewVisitors');
  const { student, firstEventTitle, firstAttendedAt } = visitor;

  const parts = [
    gradeSentence(grades, student),
    gatheringTitle !== null && firstEventTitle === gatheringTitle
      ? null
      : (firstEventTitle ?? t('unknownEvent')),
  ].filter(Boolean);

  return (
    <PersonRow
      tone="new"
      student={student}
      detail={parts.join(', ')}
      aside={time.shortDate(firstAttendedAt)}
    >
      {/* A student nobody has asked about yet goes through `FollowUpActions`,
          which looks the contact up itself and names whichever state it lands
          in. Somebody who exists only in Tally has no record to add a contact
          to, so the only thing to offer is their own page, and the name is
          already that. The header counts them. */}
      {unreachable ? (
        student.pcoPersonId ? (
          <AddParentContactButton quiet student={student} onAdded={onContactAdded} />
        ) : null
      ) : (
        <FollowUpActions quiet student={student} onContactAdded={onContactAdded} />
      )}
    </PersonRow>
  );
}
