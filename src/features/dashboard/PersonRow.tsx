/**
 * One person on a gathering's page: a name, one line about them, one thing to
 * press.
 *
 * These lists carried two or three lines, a badge, a counter and two outlined
 * buttons on every row, and ten rows of that is a wall. The name is the way to
 * everything else about them. The first version without all that was a flat box
 * of grey text, so a list has one color: its heading's strip and the initials.
 */
import type { ReactNode } from 'react';
import { ProfileLink } from '@/components/ProfileLink';
import { cn } from '@/lib/cn';
import { initials } from '@/lib/utils';
import { studentFullName, type Student } from '@/types';

/**
 * Green is somebody arriving, as it is on the front page's cards; amber is
 * somebody to ring. Neither is a score.
 */
export type ListTone = 'new' | 'away' | 'plain';

const STRIP: Record<ListTone, string> = {
  new: 'bg-present-500/15',
  away: 'bg-warn-500/15',
  plain: 'bg-ink-800/50',
};

const DISC: Record<ListTone, string> = {
  new: 'bg-present-500/15 text-present-300',
  away: 'bg-warn-500/15 text-warn-300',
  plain: 'bg-ink-800 text-ink-300',
};

export function PersonRow({
  student,
  detail,
  aside,
  tone = 'plain',
  settled = false,
  children,
}: {
  student: Student;
  detail: ReactNode;
  /**
   * A date, at the right where a column of them can be run down. A card too
   * narrow for that and a button puts it at the end of the line instead.
   */
  aside?: string;
  tone?: ListTone;
  /** Already dealt with: the name steps back so the live rows lead. */
  settled?: boolean;
  children?: ReactNode;
}) {
  return (
    <li className="flex min-h-16 items-center gap-3 px-5 py-1.5 lg:px-6">
      <span
        aria-hidden="true"
        className={cn(
          'flex size-10 shrink-0 items-center justify-center rounded-full text-sm font-bold',
          DISC[settled ? 'plain' : tone],
        )}
      >
        {initials(student.firstName, student.lastName)}
      </span>
      <ProfileLink
        to={`/students/${student.id}`}
        className="flex min-h-11 min-w-0 flex-1 flex-col justify-center hover:text-brand-300"
      >
        <span
          className={cn(
            'truncate text-base font-semibold',
            settled ? 'text-ink-400' : 'text-ink-50',
          )}
        >
          {studentFullName(student)}
        </span>
        <span className="text-sm text-ink-500">
          {detail}
          {aside ? <span className="@lg:hidden">{detail ? `, ${aside}` : aside}</span> : null}
        </span>
      </ProfileLink>
      {children ? (
        <div
          className={cn(
            'flex max-w-[45%] shrink-0 items-center justify-end',
            aside ? '-mr-3 @lg:mr-0' : '-mr-3',
          )}
        >
          {children}
        </div>
      ) : null}
      {aside ? (
        // Last, and one width, so the dates are a column whether or not a row
        // has something to press.
        <span className="hidden w-14 shrink-0 text-right text-sm tabular-nums text-ink-400 @lg:block">
          {aside}
        </span>
      ) : null}
    </li>
  );
}

/** What can be done with the whole list, under it and in its quietest ink. */
export function ListFoot({ children }: { children: ReactNode }) {
  return (
    <div className="flex flex-wrap items-center gap-x-1 px-2 pb-3 pt-1 lg:px-3 [&_button]:px-3 [&_button]:font-medium [&_button]:text-ink-400 [&_button]:ring-0">
      {children}
    </div>
  );
}

/** The same row with the ink taken out, so an answer landing moves nothing. */
export function PersonRowsLoading({ rows }: { rows: number }) {
  return (
    <ul aria-hidden="true">
      {Array.from({ length: rows }, (_, index) => (
        <li key={index} className="flex min-h-16 items-center gap-3 px-5 py-1.5 lg:px-6">
          <span className="size-10 shrink-0 animate-pulse rounded-full bg-ink-800/60" />
          <span className="flex min-w-0 flex-1 flex-col gap-2">
            <span className="h-3.5 w-36 max-w-full animate-pulse rounded bg-ink-800/60" />
            <span className="h-2.5 w-52 max-w-full animate-pulse rounded bg-ink-800/60" />
          </span>
        </li>
      ))}
    </ul>
  );
}

/**
 * A list's name, how many are on it, and one line saying who that is.
 *
 * The strip takes its color only when there is somebody under it, so a color
 * anywhere on the page means names.
 */
export function ListHeader({
  title,
  count,
  description,
  tone = 'plain',
}: {
  title: string;
  count?: number;
  description: string;
  tone?: ListTone;
}) {
  return (
    // Rounded here rather than clipped by the card: a row's menu has to be able
    // to hang outside it.
    <header
      className={cn('mb-2 rounded-t-2xl px-5 py-4 lg:px-6', STRIP[count ? tone : 'plain'])}
    >
      <h2 className="text-lg font-semibold text-ink-50">
        {title}{' '}
        {count ? <span className="ml-1 font-normal text-ink-400">{count}</span> : null}
      </h2>
      <p className="text-sm text-ink-400">{description}</p>
    </header>
  );
}
