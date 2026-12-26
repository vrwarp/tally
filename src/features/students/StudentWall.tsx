/**
 * The names on the Students screen, under headings: a grade at a time, mostly.
 *
 * Lines on a phone and tiles on anything wider, in the shape the check-in
 * screen gives them: somebody who learned to find a child on one of these finds
 * them on the other. Every tile is the same size whatever is in it, so the wall
 * reads as a grid and a flag on one child never pushes another out of place.
 *
 * What a tile says is short on purpose. Who it is, when they were last here,
 * and an allergy; what is *missing* about them is the business of the one list
 * that is about that, where every tile has the button that fills it in. On all
 * of them at once, "No birthday" was the most common word on the screen and the
 * allergy was somewhere behind it.
 */
import { memo } from 'react';
import { useLocale, useTranslations } from 'use-intl';
import { ProfileLink } from '@/components/ProfileLink';
import { Badge, WarningBadge } from '@/components/ui';
import { JobChip } from '@/features/students/JobChip';
import type { RowBadgeAction } from '@/features/students/RowBadgeModal';
import type { Gaps } from '@/features/students/rosterViews';
import { describeFields } from '@/features/students/syncStripCopy';
import { useGrades, useSyncStripStrings } from '@/hooks/usePureStrings';
import { useTimeFormats } from '@/hooks/useTimeFormats';
import { birthdayState, formatBirthdayLong, formatBirthdayShort } from '@/lib/birthday';
import { cn } from '@/lib/cn';
import { gradeLabel, gradeSentence } from '@/lib/grades';
import type { RestoreState } from '@/lib/profileBack';
import { initials } from '@/lib/utils';
import { backendLabelOf, backendOfStudent, type Student, type UpstreamEdit } from '@/types';

/** A badge as words alone: a tile is already a box. The same as on check-in. */
const PLAIN = 'bg-transparent px-0 py-0 text-xs leading-4 ring-0';
/** And one that only states a fact, which must not be brighter than the allergy. */
const QUIET = `${PLAIN} font-normal text-ink-400`;

export interface WallSection {
  key: string;
  heading: string;
  students: readonly Student[];
}

export interface StudentWallProps {
  sections: readonly WallSection[];
  /** How many are under each heading. Off where the heading is a number itself. */
  counted?: boolean;
  /** The grade, on each tile. For sections that are not grades. */
  showGrade?: boolean;
  /** Three across rather than four, for tiles with more to say. */
  roomy?: boolean;
  /** Given on the list that is about what is missing, and only there. */
  gaps?: ReadonlyMap<string, Gaps>;
  /** Which gap the reader is filling, when they have picked one. */
  filling?: 'contact' | 'birthday';
  edits: ReadonlyMap<string, UpstreamEdit>;
  /** Today, decided once by the page, so every tile agrees about "this week". */
  now: Date;
  uid: string | null;
  readOnly: boolean;
  restore: RestoreState;
  onBadge: (student: Student, action: RowBadgeAction) => void;
}

/** Memoised so that typing, or opening a menu, does not walk every name. */
export const StudentWall = memo(function StudentWall({
  sections,
  counted = true,
  showGrade = false,
  roomy = false,
  gaps,
  filling,
  edits,
  now,
  uid,
  readOnly,
  restore,
  onBadge,
}: StudentWallProps) {
  return (
    <div className="flex flex-col gap-4 lg:gap-5">
      {sections.map(({ key, heading, students }) => (
        <section key={key} aria-label={heading}>
          <h2
            style={{ top: 'var(--app-header-h, 0px)' }}
            className="sticky z-20 flex items-center gap-2.5 bg-ink-950/95 py-2.5 text-base font-semibold text-ink-50 backdrop-blur lg:text-[17px]"
          >
            <span className="shrink-0">{heading}</span>{' '}
            {counted ? (
              <span className="shrink-0 text-sm text-brand-300 tabular-nums">{students.length}</span>
            ) : null}
            <span aria-hidden="true" className="h-px flex-1 bg-ink-800" />
          </h2>
          <ul
            className={cn(
              'divide-y divide-ink-800 lg:grid lg:grid-cols-3 lg:gap-3 lg:divide-y-0 lg:pt-1',
              !roomy && 'xl:grid-cols-4',
            )}
          >
            {students.map((student) => (
              <StudentTile
                key={student.id}
                student={student}
                showGrade={showGrade}
                missing={gaps?.get(student.id)}
                filling={filling}
                edit={edits.get(student.id)}
                now={now}
                uid={uid}
                readOnly={readOnly}
                restore={restore}
                onBadge={onBadge}
              />
            ))}
          </ul>
        </section>
      ))}
    </div>
  );
});

const StudentTile = memo(function StudentTile({
  student,
  showGrade,
  missing,
  filling,
  edit,
  now,
  uid,
  readOnly,
  restore,
  onBadge,
}: {
  student: Student;
  showGrade: boolean;
  missing: Gaps | undefined;
  filling: 'contact' | 'birthday' | undefined;
  edit: UpstreamEdit | undefined;
  now: Date;
  uid: string | null;
  readOnly: boolean;
  restore: RestoreState;
  onBadge: (student: Student, action: RowBadgeAction) => void;
}) {
  const grades = useGrades();
  const time = useTimeFormats();
  const t = useTranslations('Students');
  const tCommon = useTranslations('Common');

  const name = `${student.firstName} ${student.lastName}`;
  const spokenGrade = gradeSentence(grades, student);
  const seen = student.lastAttendedAt ? time.seenShort(student.lastAttendedAt) : null;
  const seenHere =
    seen && !missing && !edit ? (
      <span className="hidden shrink-0 tabular-nums lg:inline">{seen}</span>
    ) : null;
  const unsent = backendOfStudent(student) === null;
  const flagged =
    showGrade ||
    missing !== undefined ||
    edit !== undefined ||
    student.hasAllergies ||
    student.isVisitor ||
    student.status === 'inactive' ||
    unsent ||
    !['quiet', 'missing'].includes(birthdayState(student.birthday, now));
  const canFill = missing !== undefined && !readOnly;
  // Whichever they came for, and otherwise the number, which is the one
  // somebody needs in a hurry.
  const fills = filling ?? (missing?.contact ? 'contact' : 'birthday');

  return (
    /*
      The link is a layer over the whole tile rather than the tile itself. The
      flags on it are buttons, and a button inside an anchor is not something a
      browser will lay out or a screen reader describe.
    */
    <li
      className={cn(
        'relative flex h-17 items-center gap-3 hover:bg-ink-800/40 active:bg-ink-800/60',
        'lg:h-19 lg:overflow-hidden lg:rounded-2xl lg:bg-ink-900 lg:px-3.5 lg:ring-1 lg:ring-ink-800 lg:ring-inset',
        'lg:hover:bg-ink-800/60 lg:active:bg-ink-800',
      )}
    >
      <ProfileLink
        to={`/students/${student.id}`}
        restore={restore}
        aria-label={
          spokenGrade ? t('rowAriaWithGrade', { name, grade: spokenGrade }) : t('rowAriaNoGrade', { name })
        }
        className="absolute inset-0 rounded-lg lg:rounded-2xl"
      />

      <span
        aria-hidden="true"
        className="flex size-10 shrink-0 items-center justify-center rounded-full bg-ink-800 text-sm font-bold text-ink-300"
      >
        {initials(student.firstName, student.lastName)}
      </span>

      <span className="min-w-0 flex-1">
        <span className="line-clamp-2 text-base leading-5 break-words text-ink-50">
          <span className="font-semibold">{student.firstName}</span>{' '}
          <span className="font-normal text-ink-300">{student.lastName}</span>
        </span>
        {/* One line high and wrapping, so what does not fit drops out of sight
            whole instead of being cut through a word. In order of what must not
            be the thing that drops: the allergy comes before everything but the
            grade. Raised over the link so a pointer can press the flags, and only
            the flags: a press on the words between them is a press on the tile. */}
        <span
          className={cn(
            'mt-0.5 flex h-5 items-center gap-x-2.5 overflow-hidden text-xs leading-5 text-ink-400',
            'lg:pointer-events-none lg:relative lg:z-10 lg:[&_button]:pointer-events-auto',
            // On a phone the date is at the end of the line, so a name with
            // nothing else to say goes back to the middle of it.
            !flagged && 'max-lg:hidden',
            // What is missing is what this list is for, so it is cut short
            // rather than dropped.
            !missing && 'flex-wrap',
          )}
        >
          {showGrade ? (
            <span className="shrink-0">{gradeLabel(grades, student) ?? grades('none')}</span>
          ) : null}
          {showGrade ? null : seenHere}
          {student.hasAllergies ? (
            <WarningBadge
              warning="allergy"
              plain
              onPress={() => onBadge(student, 'allergy')}
              pressLabel={t('allergyPress', { name })}
            />
          ) : null}
          {missing ? null : (
            <Birthday student={student} now={now} onPress={() => onBadge(student, 'birthday')} />
          )}
          {/* With the grade in its place, the date is what there may be no room for. */}
          {showGrade ? seenHere : null}
          {missing ? (
            <span className="min-w-0 truncate">
              {missing.contact && missing.birthday
                ? t('gapBoth')
                : missing.contact
                  ? t('gapContact')
                  : t('gapBirthday')}
            </span>
          ) : null}
          {edit ? <Job edit={edit} now={now} uid={uid} /> : null}
          {student.status === 'inactive' ? (
            <Badge
              className={QUIET}
              onPress={() => onBadge(student, 'inactive')}
              pressLabel={t('inactivePress', { name })}
            >
              {tCommon('inactive')}
            </Badge>
          ) : null}
          {/* The rare one the church directory has not heard of yet. */}
          {unsent ? (
            <Badge
              className={QUIET}
              title={t('queuedTitle', { backend: backendLabelOf(student) })}
              onPress={() => onBadge(student, 'queued')}
              pressLabel={t('queuedPress', { name, backend: backendLabelOf(student) })}
            >
              {t('badgeQueued')}
            </Badge>
          ) : null}
          {student.isVisitor ? (
            <Badge
              tone="brand"
              className={PLAIN}
              title={t('visitorTitle', { name: student.firstName })}
              onPress={() => onBadge(student, 'visitor')}
              pressLabel={t('visitorPress', { name })}
            >
              {t('badgeVisitor')}
            </Badge>
          ) : null}
        </span>
      </span>

      {canFill ? (
        <button
          type="button"
          onClick={() => onBadge(student, fills)}
          aria-label={fills === 'contact' ? t('addContactPress', { name }) : t('addBirthdayPress', { name })}
          className="relative z-10 -mr-2 flex h-11 shrink-0 items-center rounded-xl px-3 text-sm font-semibold text-brand-300 hover:bg-brand-500/10 active:bg-brand-500/20"
        >
          {t('addMissing')}
        </button>
      ) : seen ? (
        <span className="shrink-0 text-[13px] text-ink-400 tabular-nums lg:hidden">{seen}</span>
      ) : null}
    </li>
  );
});

/**
 * What is changing about this student upstream, and who asked for it.
 *
 * The mark alone says something is happening to a child's record and not what,
 * which is the moment somebody opens it to find out. The caption is the first
 * thing to be cut short, and hovering gives all of it back.
 */
function Job({ edit, now, uid }: { edit: UpstreamEdit; now: Date; uid: string | null }) {
  const strings = useSyncStripStrings();
  const author =
    edit.createdBy === uid
      ? strings.t('you')
      : (edit.createdByName.split(/\s+/)[0] ?? strings.t('somebody'));
  const caption = strings.t('rowCaption', { fields: describeFields(strings, edit), author });

  return (
    <>
      <JobChip edit={edit} now={now} short className="leading-4" />
      <span title={caption} className="hidden min-w-12 flex-1 truncate lg:inline">
        {caption}
      </span>
    </>
  );
}

/**
 * A birthday this week, last week or today, and nothing the rest of the year.
 *
 * Green for the day itself, because it is the one piece of good news a tile ever
 * carries. The date rather than "soon": beside a day already gone, it is
 * unmistakably behind.
 */
function Birthday({
  student,
  now,
  onPress,
}: {
  student: Student;
  now: Date;
  onPress: () => void;
}) {
  const t = useTranslations('Students');
  const tTime = useTranslations('Time');
  const locale = useLocale();
  const state = birthdayState(student.birthday, now);
  if (state === 'quiet' || state === 'missing') return null;

  const name = student.firstName;
  const date = formatBirthdayLong(locale, student.birthday) ?? '';
  const spoken =
    state === 'today'
      ? t('birthdayToday', { name })
      : state === 'soon'
        ? t('birthdaySoon', { name, date })
        : t('birthdayRecent', { name, date });

  return (
    <Badge
      tone={state === 'today' ? 'success' : state === 'soon' ? 'brand' : 'neutral'}
      className={PLAIN}
      title={spoken}
      onPress={onPress}
      pressLabel={spoken}
    >
      {/* A glyph and a short date, so on a phone, where there is no button to
          carry the sentence, it has to come from in here. */}
      <span className="sr-only lg:hidden">{spoken}</span>
      <span aria-hidden="true">🎂</span>
      <span aria-hidden="true">
        {state === 'today' ? tTime('today') : formatBirthdayShort(locale, student.birthday, now)}
      </span>
    </Badge>
  );
}
