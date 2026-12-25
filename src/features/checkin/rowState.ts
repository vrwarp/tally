/**
 * What a name on the roster says, whichever shape it is drawn in.
 *
 * A phone draws a line of a list (`StudentRow`) and a wide screen a tile
 * (`StudentTile`). They differ in what a second tap opens and in where the undo
 * is; the state a student is in, the clocks and the sentence a screen reader
 * hears are the same facts, and are worked out here once.
 */
import { useLocale, useMessages, useTranslations } from 'use-intl';
import { useGrades } from '@/hooks/usePureStrings';
import { useTimeFormats } from '@/hooks/useTimeFormats';
import { gradeLabel, gradeSentence } from '@/lib/grades';
import { sameItems } from '@/lib/utils';
import { studentFullName, type RosterEntry, type Student } from '@/types';

/**
 * What the row is being used for.
 *
 * `swap` is the check-in screen turned into a person picker — see
 * `CheckInPage`. The list, the search box and the filters are all the ones a
 * counselor already knows; only the meaning of a tap changes, so the rows say
 * so rather than looking identical and doing something else.
 */
export type StudentRowMode = 'checkin' | 'swap';

/**
 * Whether two roster entries would paint the same row.
 *
 * `buildRoster` mints fresh entry objects on every rebuild, so identity alone
 * would let one check-in re-render every row on the screen — two hundred rows
 * repainted so that one could turn green. The fields compared are exactly the
 * ones the row renders; `rsvp` and the prediction's own counts — `isRecent`,
 * `recentHits`, `recentWindow` — are on the entry but never drawn here. They
 * decide which students the list holds, which is `buildRoster`'s business.
 */
export function sameEntry(a: RosterEntry, b: RosterEntry): boolean {
  return (
    // A former row's placeholder is minted afresh on every rebuild, so for it
    // the id is the identity — the fields are all derived from the record,
    // and the record's own changes are compared below.
    (a.student === b.student || (a.former && b.former && a.student.id === b.student.id)) &&
    a.former === b.former &&
    (a.attendance?.checkedInAt.getTime() ?? null) ===
      (b.attendance?.checkedInAt.getTime() ?? null) &&
    // A field this comparator does not read is a row that never repaints, and
    // a pickup that never appears on screen.
    (a.attendance?.checkedOutAt?.getTime() ?? null) ===
      (b.attendance?.checkedOutAt?.getTime() ?? null) &&
    // Read below as "time not known" in place of either clock.
    a.attendance?.timeUncertain === b.attendance?.timeUncertain &&
    a.attendance?.checkedOutTimeUncertain === b.attendance?.checkedOutTimeUncertain &&
    sameItems(a.warnings, b.warnings)
  );
}

/** The words on a row that turn on the student alone. */
interface StudentWords {
  /** The grade as printed, never blank. */
  grade: string;
  /** Who this row is about, as one noun phrase. */
  who: string;
  /** What a tap does to somebody not here yet, once a row has had to say it. */
  checkIn?: string;
}

interface Words {
  messages: unknown;
  locale: string;
  /** Printed and spoken. There are fifteen grades and hundreds of rows. */
  grades: Map<Student['grade'], { printed: string | null; spoken: string | null }>;
  students: WeakMap<Student, StudentWords>;
}

let words: Words | null = null;

/**
 * What has been said in this language already.
 *
 * Four sentences a row, and use-intl serialises the message, the formats and the
 * options to find each one's formatter again. Rows mount by the hundred when a
 * search is cleared or a wider list opened, for the same students every time. A
 * student record is replaced rather than edited, so its words cannot go stale.
 */
function wordsIn(messages: unknown, locale: string): Words {
  if (words === null || words.messages !== messages || words.locale !== locale) {
    words = { messages, locale, grades: new Map(), students: new WeakMap() };
  }
  return words;
}

export function useRowState(
  entry: RosterEntry,
  {
    mode,
    isSwapSource,
    tracksCheckOut,
    readOnly,
    allergyNote,
  }: {
    mode: StudentRowMode;
    isSwapSource: boolean;
    tracksCheckOut: boolean;
    readOnly: boolean;
    allergyNote?: string;
  },
) {
  const time = useTimeFormats();
  const grades = useGrades();
  const t = useTranslations('StudentRow');
  // The archived-night list and the event page call this row the same thing.
  const tCheckIn = useTranslations('CheckIn');
  const { student, former, attendance } = entry;
  const name = former ? tCheckIn('formerStudent') : studentFullName(student);

  const said = wordsIn(useMessages(), useLocale());
  // A former row's placeholder is minted afresh on every rebuild.
  let own = former ? undefined : said.students.get(student);
  if (!own) {
    let grade = said.grades.get(student.grade);
    if (!grade) {
      // Spoken is null for somebody Planning Center holds no grade for — an
      // adult on a hand-picked roster. The clause goes rather than announcing a
      // grade Tally invented, which on this screen is read aloud beside a name.
      grade = { printed: gradeLabel(grades, student), spoken: gradeSentence(grades, student) };
      said.grades.set(student.grade, grade);
    }
    /*
     * One noun phrase rather than a name with a clause appended. English puts
     * the grade after a comma; Chinese puts it in brackets — and every sentence
     * below takes the finished phrase, so a translator moves it once rather than
     * in eight places.
     */
    const who = grade.spoken ? t('whoWithGrade', { name, grade: grade.spoken }) : name;
    own = { grade: grade.printed ?? grades('none'), who };
    if (!former) said.students.set(student, own);
  }
  const { who } = own;

  const swapping = mode === 'swap';
  const here = attendance !== null;
  /*
   * Collected, on a gathering that tracks it.
   *
   * Gated on `tracksCheckOut` rather than on the field alone: turning the
   * toggle back off should put the roster back exactly as it was, not leave
   * dimmed rows behind carrying a state nothing on screen explains.
   */
  const gone = tracksCheckOut && attendance?.checkedOutAt != null;
  /*
   * The two clocks, or *time not known* where the device that recorded one
   * had a clock too far wrong to believe — see `formatAttendanceClock`. Once,
   * here, because the row says each of them in several places.
   */
  const inClock = attendance ? time.attendanceClock(attendance.checkedInAt, attendance.timeUncertain) : '';
  const outClock = attendance?.checkedOutAt
    ? time.attendanceClock(attendance.checkedOutAt, attendance.checkedOutTimeUncertain)
    : '';
  /*
   * A row that cannot take the check-in being moved.
   *
   * The source is inert because handing a check-in to the student it is already
   * on is not a correction, and anybody else who is already here would have
   * their own check-in silently overwritten — that is two students at the door
   * and one record, which is worse than the mistake being fixed.
   */
  const unavailable = swapping && (isSwapSource || here);

  const action = swapping
    ? isSwapSource
      ? t('ariaSwapSource', { who })
      : here
        ? t('ariaAlreadyCheckedIn', { who })
        : t('ariaMoveTo', { who })
    : gone
      ? t('ariaMoreCheckedOut', { who, time: outClock })
      : here
        ? t('ariaMoreCheckedIn', { who, time: inClock })
        : readOnly
          ? t('ariaNotCheckedIn', { who })
          : (own.checkIn ??= t('ariaCheckIn', { who }));
  /*
   * Nothing inside the row is announced on its own, so the note has to be part
   * of a label or it is not read out at all — and this is the label it belongs
   * on: the row is the target that names the student, while the check mark
   * beside it is one verb about a check-in. Saying it on both would read the
   * allergy out twice per row.
   *
   * Last, after the action: the verb is what a screen reader user is scanning
   * for, and hearing "allergy" first on every flagged row would bury it.
   */
  const label = allergyNote ? t('ariaWithAllergy', { action, note: allergyNote }) : action;

  return {
    /** The row's own translator, handed back so that five hundred rows do not each build a second. */
    t,
    grade: own.grade,
    name,
    who,
    label,
    swapping,
    here,
    gone,
    unavailable,
    inClock,
    outClock,
  };
}
