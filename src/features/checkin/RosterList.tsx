/**
 * The check-in roster: one list, and only ever one.
 *
 * It used to be three blocks — Recent, Everyone else, Checked in — and a tap
 * moved a student from one to another. That reads well on a screenshot and
 * badly on a Friday: the row a counselor just pressed jumps to a different part
 * of the screen, and with two phones checking the same queue in, the list
 * reorders under a thumb that is already on its way down. Now the filters
 * change what the list holds and a tap changes only the colour of one row.
 *
 * The heading sticks below the search box — which is itself stuck below the app
 * bar — so a counselor halfway down a 200-name list still knows which filter
 * they are looking through. Both offsets are measured at runtime and published
 * as custom properties; see `useHeightVar`.
 *
 * Lines on a phone, tiles on anything wider: see `StudentTile` for why a line
 * is the wrong shape across a monitor or a tablet on a table. A youth group of
 * twenty-seven fits a laptop without scrolling, and a check-in still only
 * recolours the tile it is standing in.
 */
import {
  memo,
  useCallback,
  useLayoutEffect,
  useRef,
  type CSSProperties,
  type KeyboardEvent,
  type MouseEvent,
  type RefObject,
} from 'react';
import { DOUBLE_TAP_MS } from '@/features/checkin/placeCard';
import type { StudentRowMode } from '@/features/checkin/rowState';
import { StudentRow } from '@/features/checkin/StudentRow';
import { StudentTile } from '@/features/checkin/StudentTile';
import { cn } from '@/lib/cn';
import type { RestoreState } from '@/lib/profileBack';
import type { RosterEntry } from '@/types';
import { useTranslations } from 'use-intl';

export interface RosterListProps {
  title: string;
  /**
   * Whether to print the title and its count. Off when a lit tab above already
   * says both: the same list under two names, with two numbers beside them that
   * did not always agree, is what this heading used to add to the screen.
   *
   * Always on for a list no tab names (a search, the wider lists) and for one
   * narrowed to a grade, because the heading is what stays on screen while the
   * tabs scroll away, and a short list has to go on saying that it is short.
   */
  showTitle?: boolean;
  entries: readonly RosterEntry[];
  /** Tiles instead of lines. The caller asks once for the whole screen. */
  wide?: boolean;
  /**
   * Whether A–Z runs down the columns of tiles, which is how the eye reads a
   * list of names. Off for a list that grows at the end while it is on screen:
   * filled downwards, one more name would re-deal every column.
   */
  downward?: boolean;
  /**
   * The number beside the title, when it is not simply how many rows there
   * are — the "not here yet" list counts who is still missing, not the
   * regulars it is holding green.
   */
  count?: number;
  /** Small right-aligned note, e.g. what the prediction was based on. */
  description?: string;
  /** Rendered instead of rows when `entries` is empty. */
  emptyLabel?: string;
  tone?: 'default' | 'present';
  onPress: (entry: RosterEntry) => void;
  /** The check mark on a checked-in row, and `Undo` in its action strip. */
  onUndo?: (entry: RosterEntry) => void;
  /** `Wrong person` — hands this check-in to the picker. */
  onSwap?: (entry: RosterEntry) => void;
  /** Records a pickup, and puts one back. See `StudentRow`. */
  onCheckOut?: (entry: RosterEntry) => void;
  onUndoCheckOut?: (entry: RosterEntry) => void;
  /** Whether this gathering tracks check-out at all. */
  tracksCheckOut?: boolean;
  /** What a tap means right now. See `StudentRowMode`. */
  mode?: StudentRowMode;
  /** In `swap` mode, the student whose check-in is being moved. */
  swapSourceId?: string | null;
  /**
   * The one row whose action strip is open, if any. One at a time screen-wide:
   * a column of open strips would push the queue off the bottom of the phone.
   */
  expandedId?: string | null;
  /** Puts an open tile's card away. Only needed where `wide` is. */
  onClose?: () => void;
  /** Whether rows may offer `Profile`. Core team only — see `StudentRow`. */
  canOpenProfile?: boolean;
  /** Handed to each row's `Profile` link. See `StudentRow`. */
  profileRestore?: RestoreState;
  /** A viewer's roster: every row reads, none writes. See `StudentRow`. */
  readOnly?: boolean;
  flashing: ReadonlySet<string>;
  busy: ReadonlySet<string>;
  /**
   * Student id -> what their allergy actually is, for the rows that have one.
   * Fills in a beat after the names do; see `useAllergyNotes`.
   */
  allergyNotes?: ReadonlyMap<string, string>;
  /**
   * A handle on the `<ul>`, so the search box can hand the keyboard over to the
   * first row. See `CheckInPage`.
   */
  listRef?: RefObject<HTMLUListElement | null>;
  /**
   * Escape, pressed on a row. The screen puts the caret back in the search box
   * — the only place a keyboard has anything else to do.
   */
  onLeave?: () => void;
}

const NO_NOTES: ReadonlyMap<string, string> = new Map();
const noop = () => undefined;

/** The rows a keyboard can actually reach, in the order the list prints them. */
function focusableRows(list: HTMLUListElement): HTMLButtonElement[] {
  return Array.from(list.querySelectorAll<HTMLButtonElement>('[data-roster-row]:not(:disabled)'));
}

/** The tile beside this one, in the next column that has one on this line. */
function beside(
  rows: readonly HTMLButtonElement[],
  from: HTMLButtonElement,
  direction: 1 | -1,
): HTMLButtonElement | undefined {
  const here = from.getBoundingClientRect();
  let best: { row: HTMLButtonElement; distance: number } | undefined;
  for (const row of rows) {
    const box = row.getBoundingClientRect();
    const distance = (box.left - here.left) * direction;
    if (Math.abs(box.top - here.top) > 2 || distance <= 2) continue;
    if (!best || distance < best.distance) best = { row, distance };
  }
  return best?.row;
}

/*
 * Memoised because the screen above it re-renders on a 30-second clock (the
 * event header's temporal awareness) and on every tap, while this — the several
 * hundred DOM nodes of the roster itself — usually has nothing new to say. Every
 * prop is identity-stable across those renders, so the shallow compare is
 * enough; when a tap changes the `flashing` or `busy` set, the list re-renders
 * and the per-row memo on `StudentRow` narrows the repaint to the row that
 * changed.
 */
export const RosterList = memo(function RosterList({
  title,
  showTitle = true,
  entries,
  wide = false,
  downward = true,
  count,
  description,
  emptyLabel,
  tone = 'default',
  onPress,
  onUndo,
  onSwap,
  onCheckOut,
  onUndoCheckOut,
  tracksCheckOut = false,
  mode = 'checkin',
  swapSourceId = null,
  expandedId = null,
  onClose = noop,
  canOpenProfile = false,
  profileRestore,
  readOnly = false,
  flashing,
  busy,
  allergyNotes = NO_NOTES,
  listRef,
  onLeave,
}: RosterListProps) {
  const t = useTranslations('CheckIn');
  /*
   * The list walk.
   *
   * Nothing here is reachable without a keyboard, which is why it is not gated
   * on a breakpoint: a thumb has no arrow keys, and a laptop had no route from
   * a typed name to a check-in that did not go through the mouse and back. Up
   * and down step through the list in the order it is printed — which, on a
   * wall of tiles, is A–Z down the first column and then down the next, the same
   * order the eye reads. Left and right cross to the tile beside. Enter is the
   * browser's, because a row is a real button. Escape hands the keyboard back to
   * the search box.
   *
   * Rows the screen has disabled — the check-in being moved, somebody already
   * here while the picker is open — are skipped rather than focused and
   * refused.
   */
  const onKeyDown = useCallback(
    (event: KeyboardEvent<HTMLUListElement>) => {
      const { key } = event;
      const across = wide && (key === 'ArrowLeft' || key === 'ArrowRight');
      if (
        !across &&
        key !== 'ArrowDown' &&
        key !== 'ArrowUp' &&
        key !== 'Home' &&
        key !== 'End' &&
        key !== 'Escape'
      ) {
        return;
      }

      const rows = focusableRows(event.currentTarget);
      const at = rows.indexOf(document.activeElement as HTMLButtonElement);
      // Focus is on the check mark, or inside an open actions strip. Those are
      // Tab's business, and stealing their arrow keys would be a surprise.
      if (at === -1) return;

      if (key === 'Escape') {
        if (!onLeave) return;
        event.preventDefault();
        // The screen's own Escape handler leaves the picker. From inside the
        // list, Escape means "back to the box" — leaving is the next press.
        event.stopPropagation();
        onLeave();
        return;
      }

      if (across) {
        const neighbour = beside(rows, rows[at]!, key === 'ArrowRight' ? 1 : -1);
        if (!neighbour) return;
        event.preventDefault();
        neighbour.focus();
        return;
      }

      const next =
        key === 'ArrowDown'
          ? Math.min(at + 1, rows.length - 1)
          : key === 'ArrowUp'
            ? Math.max(at - 1, 0)
            : key === 'Home'
              ? 0
              : rows.length - 1;

      if (next === at) return;
      event.preventDefault();
      rows[next]?.focus();
    },
    [onLeave, wide],
  );

  /*
   * A quick second tap on the card's Undo lands on whoever's tile the card was
   * covering. It belongs to the tap before it, so for a moment after a card goes
   * away the wall under it does nothing.
   */
  const cardClosedAt = useRef(0);
  const wasOpen = useRef(false);
  useLayoutEffect(() => {
    if (wasOpen.current && expandedId === null) cardClosedAt.current = Date.now();
    wasOpen.current = expandedId !== null;
  }, [expandedId]);
  const onClickCapture = useCallback((event: MouseEvent<HTMLUListElement>) => {
    // `detail` is zero for a key, and nobody presses Enter twice by accident
    // with the focus moving in between.
    if (event.detail === 0 || Date.now() - cardClosedAt.current >= DOUBLE_TAP_MS) return;
    event.preventDefault();
    event.stopPropagation();
  }, []);

  const Item = wide ? StudentTile : StudentRow;

  return (
    <section className="pb-4" aria-label={t('listAria', { title, count: count ?? entries.length })}>
      {/* Without a title there is only the hint, and it is a sentence about the
          rows below rather than something to carry down the page. */}
      {showTitle ? (
      <h2
        style={{ top: 'calc(var(--app-header-h, 0px) + var(--checkin-search-h, 0px))' }}
        className="sticky z-10 flex items-baseline gap-2 bg-ink-950/95 pt-3 pb-2 text-xs font-bold uppercase tracking-wider backdrop-blur lg:pb-3"
      >
        {/* The title and its count never give way — the hint beside them does.
            Left to share the line, a two-digit count was enough to break
            "In room" over two lines at 390px. */}
        <span
          className={cn(
            'shrink-0 whitespace-nowrap',
            tone === 'present' ? 'text-present-400' : 'text-ink-400',
          )}
        >
          {title}
        </span>
        <span
          className={cn(
            'shrink-0 rounded-full px-1.5 py-0.5 text-[11px] font-semibold tabular-nums',
            tone === 'present' ? 'bg-present-500/15 text-present-400' : 'bg-ink-800 text-ink-300',
          )}
        >
          {count ?? entries.length}
        </span>
        {description ? (
          <span className="ml-auto min-w-0 truncate text-[11px] font-medium normal-case tracking-normal text-ink-500">
            {description}
          </span>
        ) : null}
      </h2>
      ) : (
        <>
          <h2 className="sr-only">{title}</h2>
          {description ? (
            <p
              className={cn(
                'text-ink-400 first-letter:uppercase',
                wide ? 'pt-4 pb-3 text-sm' : 'pt-2.5 pb-1.5 text-xs',
              )}
            >
              {description}
            </p>
          ) : null}
        </>
      )}

      {entries.length === 0 ? (
        <p className="py-6 text-sm text-ink-400">{emptyLabel ?? t('emptyAll')}</p>
      ) : (
        /*
          Out to the edges of the page, past the gutter everything above it
          keeps, so a row that turns green turns green from one side of a phone
          to the other. The rows put the gutter back for their own words.
        */
        /*
          The tiles are dealt downwards.

          `grid-auto-flow: column` against an explicit row count, rather than
          CSS multi-column: A–Z has to read top-to-bottom within a column, and
          the split has to be the same one every time. How many rows that takes
          depends on how many columns there are, which only the stylesheet knows,
          so it is given the answer for each.
        */
        <ul
          ref={listRef}
          onKeyDown={onKeyDown}
          onClickCapture={wide ? onClickCapture : undefined}
          style={
            wide && downward
              ? ({
                  '--rows-of-3': String(Math.ceil(entries.length / 3)),
                  '--rows-of-4': String(Math.ceil(entries.length / 4)),
                } as CSSProperties)
              : undefined
          }
          className={
            wide
              ? cn(
                  'grid grid-cols-3 gap-3 xl:grid-cols-4',
                  // Clear of the rule under the tabs, where there is no heading
                  // between the two to do it.
                  !showTitle && !description && 'pt-4',
                  downward &&
                    'grid-flow-col [grid-template-rows:repeat(var(--rows-of-3),auto)] ' +
                      'xl:[grid-template-rows:repeat(var(--rows-of-4),auto)]',
                )
              : '-mx-4 flex flex-col'
          }
        >
          {entries.map((entry) => (
            <Item
              key={entry.student.id}
              entry={entry}
              onPress={onPress}
              onClose={onClose}
              onUndo={onUndo}
              onSwap={onSwap}
              onCheckOut={onCheckOut}
              onUndoCheckOut={onUndoCheckOut}
              tracksCheckOut={tracksCheckOut}
              mode={mode}
              isSwapSource={entry.student.id === swapSourceId}
              expanded={entry.student.id === expandedId}
              canOpenProfile={canOpenProfile}
              profileRestore={profileRestore}
              readOnly={readOnly}
              flashing={flashing.has(entry.student.id)}
              busy={busy.has(entry.student.id)}
              allergyNote={allergyNotes.get(entry.student.id)}
            />
          ))}
        </ul>
      )}
    </section>
  );
});
