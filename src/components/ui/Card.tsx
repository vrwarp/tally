import type { ReactNode } from 'react';
import { cn } from '@/lib/cn';

export function Card({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <section className={cn('rounded-2xl bg-ink-900 ring-1 ring-ink-800', className)}>
      {children}
    </section>
  );
}

export function CardHeader({
  title,
  count,
  description,
  descriptionClassName,
  action,
  columns,
  columnLabel,
  byCard = false,
}: {
  title: string;
  count?: number;
  description?: string;
  /** Overrides the description's own classes, for a card that ranks it differently. */
  descriptionClassName?: string;
  action?: ReactNode;
  /**
   * The grid template of the rows below, when this card's list is a table.
   *
   * A table wants its columns labelled, and the alternative — a label row
   * between the header and the first row — puts a second stripe under the
   * title for one word. Sharing the rows' template lets the band that already
   * exists carry the label, on the column's own edge. Container-query classes,
   * so the card decides by its own width; see `TeamPage`.
   */
  columns?: string;
  /** The label for the second column. Only rendered when `columns` is given. */
  columnLabel?: string;
  /**
   * Put the action beside the title by the card's width rather than the
   * screen's. For a card that can sit in a narrow column of a wide screen,
   * where two buttons left the title a word a line. Needs `@container` on the
   * card.
   */
  byCard?: boolean;
}) {
  /*
   * The action leaves the title's line below `sm`, and that is not cosmetic.
   *
   * A card header used to be a title beside at most one button, and the row
   * held. Give it two and, at 390px, the buttons claim two thirds of the width
   * before the heading gets any: "Missing in action" came apart into a
   * three-line ragged stack with its count badge orphaned mid-heading, the
   * description broke into seven fragments of three words, and the header grew
   * to 231px — enough to push every call row on the screen below the fold, on
   * the one screen whose whole job is the call rows.
   *
   * So the title is served first and the actions take their own line under it
   * when there is no room. Above `sm` nothing changes: there is width for both
   * and the header stays the calm object it was.
   */
  return (
    <header
      className={cn(
        'flex border-b border-ink-800 px-4 py-3',
        // A table header keeps its row. `columns` cards label a grid and carry
        // no action — see `TeamPage` — so there is nothing there to stack, and
        // stacking would fight the template.
        columns
          ? `items-start justify-between gap-3 @2xl:grid @2xl:items-end @2xl:gap-4 ${columns}`
          : byCard
            ? 'flex-col gap-2 @lg:flex-row @lg:items-start @lg:justify-between @lg:gap-3'
            : 'flex-col gap-2 sm:flex-row sm:items-start sm:justify-between sm:gap-3',
      )}
    >
      {/* A minimum of one target's height, so a card whose header carries a
          second line and one whose header does not still agree on their band. */}
      <div className="flex min-h-11 min-w-0 flex-col justify-center">
        <h2 className="flex flex-wrap items-center gap-2 text-base font-semibold text-ink-100">
          {title}
          {count !== undefined ? (
            <span className="rounded-full bg-ink-800 px-2 py-0.5 text-xs font-semibold text-ink-300">
              {count}
            </span>
          ) : null}
        </h2>
        {description ? (
          <p className={cn('mt-0.5 text-sm text-ink-500', descriptionClassName)}>{description}</p>
        ) : null}
      </div>
      {columns && columnLabel ? (
        <p className="hidden text-xs text-ink-500 @2xl:block">{columnLabel}</p>
      ) : null}
      {/* Its own line below `sm`, so a wrapping action never squeezes the
          heading; `shrink-0` keeps it whole beside the title above `sm`. */}
      {action ? <div className="flex shrink-0 items-center gap-2">{action}</div> : null}
    </header>
  );
}

/**
 * One number in a row of them.
 *
 * `tone` colours the *numeral*, not the tile. Washing the whole field put an
 * accent on most of a row, and then the accent had stopped being a signal: the
 * good news shouted exactly as loudly as the thing that needs somebody.
 *
 * `emphasis` is the tinted field, and at most one tile in a row should carry
 * it: the one that is a call to action.
 *
 * `pending` is a number nobody has counted yet. The tile keeps its size and
 * holds the place with a block, because the honest alternative to "0" is not a
 * different number, and a zero that turns into forty is read before it turns.
 */
export function StatTile({
  label,
  value,
  hint,
  tone = 'neutral',
  emphasis = false,
  pending = false,
  variant = 'card',
}: {
  label: string;
  value: string | number;
  hint?: string;
  tone?: 'neutral' | 'warn' | 'danger' | 'success';
  /** Wash the whole tile in `tone`. At most one tile in a row. */
  emphasis?: boolean;
  /** The value is still being read: `value`, `hint` and `tone` are not shown. */
  pending?: boolean;
  /** `cell` renders flat without an outer card ring, for metric strips inside an existing `Card`. */
  variant?: 'card' | 'cell';
}) {
  return (
    <div
      aria-busy={pending || undefined}
      className={cn(
        variant === 'card'
          ? [
              'rounded-2xl px-4 py-3 ring-1',
              (!emphasis || tone === 'neutral') && 'bg-ink-900 ring-ink-800',
              emphasis && tone === 'success' && 'bg-present-500/10 ring-present-500/25',
              emphasis && tone === 'warn' && 'bg-warn-500/10 ring-warn-500/25',
              emphasis && tone === 'danger' && 'bg-danger-500/10 ring-danger-500/25',
            ]
          : 'px-4 py-3',
      )}
    >
      <p className="text-xs font-medium text-ink-400">{label}</p>
      <p
        className={cn(
          'mt-1 text-2xl font-bold tabular-nums',
          tone === 'neutral' && 'text-ink-50',
          tone === 'success' && 'text-present-400',
          tone === 'warn' && 'text-warn-400',
          tone === 'danger' && 'text-danger-400',
        )}
      >
        {pending ? (
          <span
            aria-hidden="true"
            className="inline-block h-6 w-12 animate-pulse rounded-md bg-ink-800 align-middle"
          />
        ) : (
          value
        )}
      </p>
      {/*
        Two lines' room for the hint, at every width.

        A tile is drawn before its number is known and again after, and the hint
        is the part that changes length: "first one in this window" is one line
        at 188px, "Sunday School · +6 vs 18 before" is two. The tiles share a
        grid row, so the longest hint sets the row's height — and the row sits
        directly above the call lists, which meant every one of them dropped
        16px the moment the registers answered.

        The reservation was `sm:min-h-4` on the argument that a laptop has room
        for the long hint on one line. It has not: the row is two tiles across
        on a phone and four or five across at `lg`, so a wider screen buys more
        tiles rather than wider ones. Measured, a laptop's tile holds 147px of
        text and a phone's 154 — the laptop's is the narrower of the two — and
        "Friday Fellowship · +10 vs 22 before" wraps in both. So the screen
        went on dropping its 16px on a laptop, where
        `LAYOUT_SHIFT_SLOW_READS=200` found it. The viewport was never the
        question; the tile's own width is, and that answers the same at every
        viewport there is.
      */}
      {hint ? <p className="mt-0.5 min-h-8 text-xs text-ink-500">{pending ? null : hint}</p> : null}
    </div>
  );
}
