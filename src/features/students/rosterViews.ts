/**
 * The lists the Students screen can show, cut from one roster.
 *
 * Every number on that screen is the length of a list this module makes, so a
 * tab cannot promise 38 and open on 37. The search box is not in here: a search
 * is a lookup over everybody, and counts that moved with every letter typed
 * would be counting something no tab opens.
 */
import { NEW_FACES_WEEKS, isUnreachable } from '@/features/dashboard/insights';
import type { GradeChoice, GradeCount } from '@/features/roster/predictiveRoster';
import { birthdayState, daysToBirthday, type BirthdayState } from '@/lib/birthday';
import { backendOfStudent, isInFlight, needsAHuman, type Student, type UpstreamEdit } from '@/types';

export type RosterView =
  /** Seen at anything in the last few weeks. What the screen opens on. */
  | 'lately'
  /** Everybody active. */
  | 'everyone'
  /** Active, with no adult to ring or no birthday on file. */
  | 'missing'
  /** Active, with a birthday today or within a week of it either way. */
  | 'birthdays'
  | 'visitors'
  | 'inactive'
  /** An edit on its way to the church directory, and one that is stuck. */
  | 'sending'
  | 'stuck';

export type MissingKind = 'all' | 'contact' | 'birthday';

/** What nobody has filled in about one student. */
export interface Gaps {
  contact: boolean;
  birthday: boolean;
}

/**
 * How recently somebody has to have been here to be "coming lately".
 *
 * The same eight weeks Insights calls somebody a new face for, so that everybody
 * named there is on the list this screen opens on.
 */
export const LATELY_WEEKS = NEW_FACES_WEEKS;

export interface RosterLists extends Record<RosterView, readonly Student[]> {
  /** Only the students with one: `missing`, by id. */
  gaps: ReadonlyMap<string, Gaps>;
}

export function rosterLists(
  students: readonly Student[],
  {
    now,
    reachable,
    edits,
  }: {
    now: Date;
    reachable: ReadonlyMap<string, boolean>;
    edits: ReadonlyMap<string, UpstreamEdit>;
  },
): RosterLists {
  const lists: Record<RosterView, Student[]> = {
    lately: [],
    everyone: [],
    missing: [],
    birthdays: [],
    visitors: [],
    inactive: [],
    sending: [],
    stuck: [],
  };
  const gaps = new Map<string, Gaps>();
  const since = now.getTime() - LATELY_WEEKS * 7 * 86_400_000;

  for (const student of students) {
    // Whoever it is about: a child merged away upstream is inactive by the time
    // somebody has to look at what became of the edit.
    const edit = edits.get(student.id);
    if (edit && isInFlight(edit)) lists.sending.push(student);
    if (edit && needsAHuman(edit)) lists.stuck.push(student);

    if (student.status !== 'active') {
      lists.inactive.push(student);
      continue;
    }

    lists.everyone.push(student);
    if (student.lastAttendedAt && student.lastAttendedAt.getTime() >= since) lists.lately.push(student);
    if (student.isVisitor) lists.visitors.push(student);

    const birthday = birthdayState(student.birthday, now);
    if (isNear(birthday)) lists.birthdays.push(student);

    const missing: Gaps = {
      contact: isUnreachable(student, reachable),
      // Not of somebody the directory has never heard of. They have no birthday
      // for the reason they have no anything: they have not been sent yet.
      birthday: birthday === 'missing' && backendOfStudent(student) !== null,
    };
    if (missing.contact || missing.birthday) {
      lists.missing.push(student);
      gaps.set(student.id, missing);
    }
  }

  return { ...lists, gaps };
}

/** Everybody missing one particular thing, or anything at all. */
export function missingOnly(lists: RosterLists, kind: MissingKind): readonly Student[] {
  if (kind === 'all') return lists.missing;
  return lists.missing.filter((student) => lists.gaps.get(student.id)?.[kind] === true);
}

/** Only the grades asked for. None asked for is everybody. */
export function inGrades(
  students: readonly Student[],
  grades: readonly GradeChoice[],
): readonly Student[] {
  return grades.length === 0 ? students : students.filter((student) => grades.includes(student.grade));
}

export interface GradeSection {
  /** Null for everybody with no grade: the nursery, and the adults. */
  grade: GradeChoice;
  students: readonly Student[];
}

/** One section a grade, youngest first and "no grade" last, each in the order given. */
export function gradeSections(students: readonly Student[]): GradeSection[] {
  const byGrade = new Map<GradeChoice, Student[]>();
  for (const student of students) {
    const section = byGrade.get(student.grade);
    if (section) section.push(student);
    else byGrade.set(student.grade, [student]);
  }
  return [...byGrade]
    .map(([grade, inIt]) => ({ grade, students: inIt }))
    .sort((a, b) => (a.grade ?? Infinity) - (b.grade ?? Infinity));
}

/** Which side of a birthday the week is on. */
export type BirthdayTiming = Exclude<BirthdayState, 'quiet' | 'missing'>;

function isNear(state: BirthdayState): state is BirthdayTiming {
  return state !== 'quiet' && state !== 'missing';
}

/**
 * The birthdays by when they are rather than by grade: today's, then the next
 * ones, then the ones somebody may just have missed. The nearest day is first in
 * each, because that is the one there is least time left to do anything about.
 */
export function birthdaySections(
  students: readonly Student[],
  now: Date,
): { when: BirthdayTiming; students: readonly Student[] }[] {
  const away = (student: Student) => Math.abs(daysToBirthday(student.birthday, now) ?? Infinity);
  return (['today', 'soon', 'recent'] as const)
    .map((when) => ({
      when,
      students: students
        .filter((student) => birthdayState(student.birthday, now) === when)
        .sort((a, b) => away(a) - away(b)),
    }))
    .filter((section) => section.students.length > 0);
}

/**
 * The grades worth offering over a list, with how many are in each.
 *
 * A grade that is picked is always offered, even once nobody is left in it:
 * otherwise there would be nothing on the screen to switch off.
 */
export function gradeCounts(
  students: readonly Student[],
  picked: readonly GradeChoice[],
): GradeCount[] {
  const counts = new Map<GradeChoice, number>(picked.map((grade) => [grade, 0]));
  for (const { grade, students: inIt } of gradeSections(students)) counts.set(grade, inIt.length);
  return [...counts]
    .map(([grade, count]) => ({ grade, count }))
    .sort((a, b) => (a.grade ?? Infinity) - (b.grade ?? Infinity));
}

/** What the reader has chosen to look at. */
export interface RosterChoice {
  /** Null until somebody has pressed something. */
  view: RosterView | null;
  missing: MissingKind;
  grades: readonly GradeChoice[];
}

export const NOTHING_CHOSEN: RosterChoice = { view: null, missing: 'all', grades: [] };

const VIEWS: readonly string[] = [
  'lately',
  'everyone',
  'missing',
  'birthdays',
  'visitors',
  'inactive',
  'sending',
  'stuck',
] satisfies RosterView[];

/**
 * The choice held in a history entry, for a reader coming back from a profile.
 *
 * Also how Insights opens the screen on the students it has just counted:
 * `quick: 'incomplete'`. Anything else is whatever the entry happens to hold,
 * and is read as no choice at all.
 */
export function readRosterChoice(state: unknown): RosterChoice {
  const { roster, quick } = (state ?? {}) as { roster?: Partial<RosterChoice>; quick?: unknown };
  if (roster && typeof roster.view === 'string' && VIEWS.includes(roster.view)) {
    return {
      view: roster.view,
      missing: roster.missing === 'contact' || roster.missing === 'birthday' ? roster.missing : 'all',
      grades: Array.isArray(roster.grades) ? roster.grades : [],
    };
  }
  if (quick === 'incomplete') return { view: 'missing', missing: 'contact', grades: [] };
  return NOTHING_CHOSEN;
}
