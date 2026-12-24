/**
 * One person on a gathering's page: a name, one line about them, one thing to
 * press.
 *
 * These lists carried an avatar, two or three lines, a badge, a counter and two
 * outlined buttons on every row, and ten rows of that is a wall. The name is
 * the way to everything else about them.
 */
import type { ReactNode } from 'react';
import { ProfileLink } from '@/components/ProfileLink';
import { cn } from '@/lib/cn';
import { studentFullName, type Student } from '@/types';

export function PersonRow({
  student,
  detail,
  settled = false,
  children,
}: {
  student: Student;
  detail: ReactNode;
  /** Already dealt with: the name steps back so the live rows lead. */
  settled?: boolean;
  children?: ReactNode;
}) {
  return (
    <li className="flex min-h-16 items-center gap-4 px-5 py-1.5 lg:px-6">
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
        <span className="text-sm text-ink-500">{detail}</span>
      </ProfileLink>
      {children ? (
        <div className="-mr-3 flex max-w-[45%] shrink-0 items-center justify-end">{children}</div>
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
        <li key={index} className="flex min-h-16 flex-col justify-center gap-2 px-5 py-1.5 lg:px-6">
          <span className="h-3.5 w-36 max-w-full animate-pulse rounded bg-ink-800/60" />
          <span className="h-2.5 w-52 max-w-full animate-pulse rounded bg-ink-800/60" />
        </li>
      ))}
    </ul>
  );
}

/** A list's name, how many are on it, and one line saying who that is. */
export function ListHeader({
  title,
  count,
  description,
}: {
  title: string;
  count?: number;
  description: string;
}) {
  return (
    <header className="px-5 pb-2 pt-5 lg:px-6">
      <h2 className="text-lg font-semibold text-ink-50">
        {title}{' '}
        {count ? <span className="ml-1 font-normal text-ink-500">{count}</span> : null}
      </h2>
      <p className="text-sm text-ink-500">{description}</p>
    </header>
  );
}
