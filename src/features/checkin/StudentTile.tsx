/**
 * One student on a wide screen: a tile, on a wall of them.
 *
 * A line across a monitor put a name and the mark that says it is here a hand's
 * width apart, and a tablet propped on a table by the door is aimed at from
 * standing height. So the name, the grade and the mark share one block, and the
 * whole block is the target.
 *
 * ## One tap, one meaning
 *
 * A gray tile checks the student in. A green one opens a card about them and
 * does nothing else: the check mark on it is a mark, not a button. On a phone
 * the mark undoes, because a thumb that has just slipped is right there; here a
 * second person is often reaching across for the next name, and a check-in that
 * can be deleted by brushing a green tile is one that will be. Undo is the first
 * thing on the card.
 *
 * A gathering that hands children back is the exception, for the reason it is on
 * the phone: Out is the gesture of the last ten minutes of the morning, so it
 * keeps a button of its own, walled off from the rest of the tile.
 *
 * ## Every tile is the same size, whatever is in it
 *
 * Nothing on this wall may move because of a tap. The height is fixed rather
 * than a minimum: an allergy flag, a name long enough for two lines and a second
 * flag that does not fit all live inside it, and the card has the whole of
 * whatever was cut short.
 */
import { memo, useRef } from 'react';
import { useTranslations } from 'use-intl';
import { WarningBadge } from '@/components/ui';
import { sameEntry, useRowState } from '@/features/checkin/rowState';
import type { StudentRowProps } from '@/features/checkin/StudentRow';
import { StudentCard } from '@/features/checkin/StudentCard';
import { cn } from '@/lib/cn';
import { initials } from '@/lib/utils';

export interface StudentTileProps extends StudentRowProps {
  /** Puts the open card away. */
  onClose: () => void;
}

export const StudentTile = memo(function StudentTile({
  entry,
  onPress,
  onClose,
  onUndo,
  onSwap,
  onCheckOut,
  onUndoCheckOut,
  tracksCheckOut = false,
  mode = 'checkin',
  isSwapSource = false,
  expanded = false,
  flashing = false,
  busy = false,
  canOpenProfile = false,
  profileRestore,
  readOnly = false,
  allergyNote,
}: StudentTileProps) {
  const t = useTranslations('StudentRow');
  const tile = useRef<HTMLDivElement>(null);
  const { student, former, warnings } = entry;
  const { grade, name, who, label, swapping, here, gone, unavailable, inClock, outClock } =
    useRowState(entry, { mode, isSwapSource, tracksCheckOut, readOnly, allergyNote });

  const open = expanded && here && !swapping;
  // A viewer's card has no verbs on it and is still the only place on a wide
  // screen that says when somebody arrived.
  const inert = readOnly && !here;
  const ownOut = here && !swapping && tracksCheckOut && !readOnly;

  return (
    <li className="min-w-0">
      <div
        ref={tile}
        data-tile=""
        className={cn(
          'flex h-19 items-stretch overflow-hidden rounded-2xl ring-1 ring-inset transition-colors',
          here && !gone ? 'bg-present-500/15 ring-present-500/40' : 'bg-ink-900 ring-ink-800',
          swapping && !here && 'bg-brand-500/10 ring-brand-500/30',
          gone && 'opacity-60',
          unavailable && 'opacity-60',
          flashing && 'animate-flash',
        )}
      >
        <button
          type="button"
          // See `StudentRow`: the handle the arrow keys walk by.
          data-roster-row=""
          onClick={() => onPress(entry)}
          disabled={busy || unavailable || inert}
          aria-busy={busy || undefined}
          aria-label={label}
          aria-haspopup={here && !swapping ? 'dialog' : undefined}
          aria-expanded={here && !swapping ? open : undefined}
          className={cn(
            // The ring is drawn inside the button, because the tile clips what
            // is outside it and a keyboard has to be able to see where it is.
            'flex min-w-0 flex-1 items-center gap-3 pl-3.5 text-left -outline-offset-2',
            ownOut ? 'pr-2' : 'pr-3.5',
            'disabled:cursor-default',
            !unavailable &&
              !inert &&
              (here
                ? 'hover:bg-present-500/10 active:bg-present-500/20'
                : 'hover:bg-ink-800/60 active:bg-ink-800'),
          )}
        >
          <span
            aria-hidden="true"
            className={cn(
              'flex size-10 shrink-0 items-center justify-center rounded-full text-sm font-bold',
              here ? 'bg-present-500/25 text-present-400' : 'bg-ink-800 text-ink-300',
            )}
          >
            {former ? '?' : initials(student.firstName, student.lastName)}
          </span>

          <span className="min-w-0 flex-1">
            <span className="line-clamp-2 text-base leading-5 break-words text-ink-50">
              {former ? (
                <span className="font-semibold text-ink-300">{name}</span>
              ) : (
                <>
                  <span className="font-semibold">{student.firstName}</span>{' '}
                  <span className="font-normal text-ink-300">{student.lastName}</span>
                </>
              )}
            </span>
            {/* One line high and wrapping, so a flag that does not fit drops out
                of sight whole instead of being cut through a word. The allergy
                is first in the list and the card carries all of them. */}
            <span className="mt-0.5 flex h-4 flex-wrap gap-x-2.5 overflow-hidden text-xs leading-4 text-ink-400">
              {former ? null : <span className="shrink-0">{grade}</span>}
              {unavailable ? (
                <span>{isSwapSource ? t('chipSwapSource') : t('chipAlreadyCheckedIn')}</span>
              ) : (
                warnings.map((warning) => <WarningBadge key={warning} warning={warning} plain />)
              )}
            </span>
          </span>

          {here && !ownOut ? (
            <span
              aria-hidden="true"
              className={cn('shrink-0 text-xl leading-none', gone ? 'text-ink-400' : 'text-present-400')}
            >
              {gone ? '↺' : '✓'}
            </span>
          ) : swapping ? (
            <span aria-hidden="true" className="shrink-0 text-lg leading-none font-semibold text-brand-300">
              →
            </span>
          ) : null}
        </button>

        {ownOut ? (
          <button
            type="button"
            onClick={() => (gone ? onUndoCheckOut?.(entry) : onCheckOut?.(entry))}
            disabled={busy}
            aria-busy={busy || undefined}
            aria-label={
              gone ? t('ariaPutBack', { who, time: outClock }) : t('ariaCheckOut', { who, time: inClock })
            }
            className={cn(
              'flex w-20 shrink-0 flex-col items-center justify-center gap-1 border-l -outline-offset-2 disabled:opacity-60',
              gone
                ? 'border-ink-800 text-ink-400 hover:bg-ink-800/60 active:bg-ink-800'
                : 'border-present-500/30 bg-present-500/15 text-present-400 hover:bg-present-500/25 active:bg-present-500/30',
            )}
          >
            <span aria-hidden="true" className={cn('leading-none', gone ? 'text-xl' : 'text-base font-semibold')}>
              {gone ? '↺' : t('out')}
            </span>
            <span aria-hidden="true" className="text-[11px] leading-none tabular-nums text-ink-400">
              {gone ? outClock : inClock}
            </span>
          </button>
        ) : null}
      </div>

      {open ? (
        <StudentCard
          anchor={tile}
          entry={entry}
          name={name}
          inClock={inClock}
          outClock={gone ? outClock : null}
          allergyNote={allergyNote}
          busy={busy}
          onClose={onClose}
          onUndo={readOnly ? undefined : onUndo}
          onSwap={readOnly ? undefined : onSwap}
          canOpenProfile={canOpenProfile && !former}
          profileRestore={profileRestore}
        />
      ) : null}
    </li>
  );
},
(prev, next) =>
  prev.onPress === next.onPress &&
  prev.onClose === next.onClose &&
  prev.onUndo === next.onUndo &&
  prev.onSwap === next.onSwap &&
  prev.mode === next.mode &&
  prev.isSwapSource === next.isSwapSource &&
  prev.expanded === next.expanded &&
  prev.flashing === next.flashing &&
  prev.busy === next.busy &&
  prev.canOpenProfile === next.canOpenProfile &&
  prev.profileRestore === next.profileRestore &&
  prev.readOnly === next.readOnly &&
  prev.allergyNote === next.allergyNote &&
  prev.onCheckOut === next.onCheckOut &&
  prev.onUndoCheckOut === next.onUndoCheckOut &&
  prev.tracksCheckOut === next.tracksCheckOut &&
  sameEntry(prev.entry, next.entry));
