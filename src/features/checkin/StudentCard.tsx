/**
 * What a green name opens: one small card beside it.
 *
 * Beside, not inside. Growing the row or the tile would push the names under it
 * down the screen, and nothing on this screen moves because of a tap. The rest
 * of the list dims and stays exactly where it is.
 *
 * It holds the corrections, and what a line of a list has no room for: when they
 * came in, and everything there is to know about an allergy.
 *
 * ## Two shapes
 *
 * On a wide screen it is a column of buttons the width of a tile. On a phone it
 * is as wide as the screen, with the buttons side by side, because height is
 * what a phone is short of.
 *
 * ## Tapping anywhere else only closes it
 *
 * Nothing behind the card can be pressed while it is open. A tap that both put
 * the card away and checked in whoever was under the finger would be a check-in
 * nobody meant; one that closes it and does nothing else costs one more tap, on
 * a name that visibly has not turned green.
 */
import { useCallback, useEffect, useLayoutEffect, useRef, type RefObject } from 'react';
import { useTranslations } from 'use-intl';
import { ProfileLink } from '@/components/ProfileLink';
import { WARNING_META } from '@/components/ui/warnings';
import { DOUBLE_TAP_MS, EDGE, placeCard, placeCardOnPhone } from '@/features/checkin/placeCard';
import { cn } from '@/lib/cn';
import type { RestoreState } from '@/lib/profileBack';
import type { RosterEntry } from '@/types';

/** Narrower than this and "Move check-in" wraps in some languages. */
const MIN_WIDTH = 300;

const ACTION =
  'flex min-h-12 items-center justify-center rounded-xl font-semibold transition-colors disabled:opacity-60';
const STACKED = 'w-full px-3 text-[15px]';
/** Each as wide as its own words ask for, so the longest is not the one that wraps. */
const ABREAST = 'flex-auto px-2 text-center text-sm leading-tight';
const QUIET = 'bg-ink-800 text-ink-100 hover:bg-ink-700 active:bg-ink-700';

/** How far apart the two halves of a double tap can land. */
const DOUBLE_TAP_PX = 24;

interface Press {
  x: number;
  y: number;
  at: number;
}

/**
 * Takes the rest of a double tap that has just closed the card.
 *
 * With the card gone it would land on whoever the card was standing over,
 * and check them in. Only the same spot, and only for as long as a second tap
 * can still be the first one's: a counselor who has closed the card and gone
 * straight for the next name is somewhere else on the screen.
 */
function swallowSecondTap(press: Press | null): void {
  const left = press ? DOUBLE_TAP_MS - (Date.now() - press.at) : 0;
  if (!press || left <= 0) return;
  const onClick = (event: MouseEvent) => {
    if (event.detail === 0) return;
    if (Math.hypot(event.clientX - press.x, event.clientY - press.y) > DOUBLE_TAP_PX) return;
    event.preventDefault();
    event.stopPropagation();
  };
  // Capture, on the window: ahead of React's own listener.
  window.addEventListener('click', onClick, true);
  window.setTimeout(() => window.removeEventListener('click', onClick, true), left);
}

/**
 * Fades the last line while there is more under it. Half a medical note reads
 * exactly like a whole one, and a phone draws no scrollbar to say otherwise.
 */
function markMore(words: HTMLElement): void {
  const more = words.scrollHeight - words.clientHeight - words.scrollTop > 2;
  words.toggleAttribute('data-more', more);
}

export interface StudentCardProps {
  anchor: RefObject<HTMLElement | null>;
  entry: RosterEntry;
  name: string;
  inClock: string;
  /** When they were collected, or null while they are here. */
  outClock: string | null;
  allergyNote?: string;
  busy: boolean;
  /** The phone's shape. */
  phone?: boolean;
  onClose: () => void;
  /** Left out for a viewer, whose card is only something to read. */
  onUndo?: (entry: RosterEntry) => void;
  onSwap?: (entry: RosterEntry) => void;
  canOpenProfile: boolean;
  profileRestore?: RestoreState;
}

export function StudentCard({
  anchor,
  entry,
  name,
  inClock,
  outClock,
  allergyNote,
  busy,
  phone = false,
  onClose,
  onUndo,
  onSwap,
  canOpenProfile,
  profileRestore,
}: StudentCardProps) {
  const t = useTranslations('StudentRow');
  const tCommon = useTranslations('Common');
  const tWarnings = useTranslations('Warnings');
  const dialog = useRef<HTMLDialogElement>(null);
  const light = useRef<HTMLSpanElement>(null);
  const card = useRef<HTMLDivElement>(null);
  const words = useRef<HTMLDivElement>(null);
  const shape = phone ? ABREAST : STACKED;
  const openedAt = useRef(0);
  const lastPress = useRef<Press | null>(null);

  /** Written straight to the elements: the page may be scrolling under them. */
  const place = useCallback(() => {
    const anchored = anchor.current?.getBoundingClientRect();
    if (!anchored || !dialog.current || !light.current || !card.current || !words.current) return;

    // What of it can be seen. A name half under the search box or the tabs along
    // the bottom is lit only as far as they start.
    const bars = getComputedStyle(document.documentElement);
    const bar = (name: string) => Number.parseFloat(bars.getPropertyValue(name)) || 0;
    const top = Math.max(anchored.top, bar('--app-header-h') + bar('--checkin-search-h'));
    const bottom = Math.min(anchored.bottom, window.innerHeight - bar('--app-nav-h'));
    const seen =
      bottom > top ? { left: anchored.left, width: anchored.width, top, height: bottom - top } : anchored;
    Object.assign(light.current.style, {
      top: `${seen.top}px`,
      left: `${seen.left}px`,
      width: `${seen.width}px`,
      height: `${seen.height}px`,
    });

    const { style } = card.current;
    if (phone) {
      const width = window.innerWidth - 2 * EDGE;
      style.width = `${width}px`;
      // Its own height, not the one it was last held to.
      style.maxHeight = '';
      const clear = getComputedStyle(dialog.current);
      const at = placeCardOnPhone(seen, card.current.offsetHeight, {
        top: Number.parseFloat(clear.paddingTop) || 0,
        bottom: window.innerHeight - (Number.parseFloat(clear.paddingBottom) || 0),
      });
      style.maxHeight = `${at.maxHeight}px`;
      style.top = `${at.top}px`;
      style.left = `${EDGE}px`;
    } else {
      const width = Math.max(seen.width, MIN_WIDTH);
      style.width = `${width}px`;
      const at = placeCard(
        seen,
        { width, height: card.current.offsetHeight },
        { width: window.innerWidth, height: window.innerHeight },
      );
      style.top = `${at.top}px`;
      style.left = `${at.left}px`;
    }
    markMore(words.current);
  }, [anchor, phone]);

  useLayoutEffect(() => {
    const element = dialog.current;
    if (!element) return;
    if (!element.open) element.showModal();
    openedAt.current = Date.now();
    // The card itself, not its first button. That button is Undo, and Enter
    // twice on a tile should not be how a check-in disappears.
    card.current?.focus({ preventScroll: true });

    window.addEventListener('scroll', place, { passive: true });
    window.addEventListener('resize', place);
    return () => {
      window.removeEventListener('scroll', place);
      window.removeEventListener('resize', place);
      if (element.open) element.close();
      swallowSecondTap(lastPress.current);
    };
  }, [place]);

  // After every render, because the allergy note can arrive while it is open.
  useLayoutEffect(place);

  useEffect(() => {
    const element = dialog.current;
    if (!element) return;
    const onCancel = (event: Event) => {
      event.preventDefault();
      onClose();
    };
    element.addEventListener('cancel', onCancel);
    return () => element.removeEventListener('cancel', onCancel);
  }, [onClose]);

  return (
    <dialog
      ref={dialog}
      aria-label={name}
      className="fixed inset-0 m-0 h-full max-h-full w-full max-w-full overflow-hidden bg-transparent px-0 pt-[env(safe-area-inset-top,0px)] pb-[env(safe-area-inset-bottom,0px)] text-ink-100 backdrop:bg-transparent"
      onClickCapture={(event) => {
        // A key has no place on the screen for a second tap to land on.
        lastPress.current =
          event.detail === 0 ? null : { x: event.clientX, y: event.clientY, at: Date.now() };
      }}
      onClick={(event) => {
        if (event.target !== dialog.current) return;
        // The second half of a double tap on the name, which is still lit.
        const tile = anchor.current?.getBoundingClientRect();
        if (
          tile &&
          Date.now() - openedAt.current < DOUBLE_TAP_MS &&
          event.clientX >= tile.left &&
          event.clientX <= tile.right &&
          event.clientY >= tile.top &&
          event.clientY <= tile.bottom
        ) {
          return;
        }
        onClose();
      }}
    >
      {/* The dimming is this one's shadow, so the name it is around is the one
          thing on the screen left lit. */}
      <span
        ref={light}
        aria-hidden="true"
        className={cn(
          'pointer-events-none fixed shadow-[0_0_0_200vmax_rgb(0_0_0/0.6)]',
          phone ? null : 'rounded-2xl ring-2 ring-brand-400',
        )}
      />
      <div
        ref={card}
        tabIndex={-1}
        className="fixed flex max-h-[calc(100dvh-1.5rem)] flex-col gap-3 rounded-2xl bg-ink-900 p-4 shadow-2xl shadow-black/60 ring-1 ring-ink-700 outline-none"
      >
        {/* The words scroll and the buttons do not, so however long the note is
            the way to undo is on the screen. */}
        <div
          ref={words}
          onScroll={(event) => markMore(event.currentTarget)}
          className="flex min-h-0 flex-col gap-2 overflow-y-auto data-more:[mask-image:linear-gradient(to_bottom,black_calc(100%-2.5rem),transparent)]"
        >
          {/* The name beside this can be cut short, on a tile and on a row. */}
          <p className="px-0.5 text-base leading-5 font-semibold break-words text-ink-50">{name}</p>
          <p className="-mt-1 px-0.5 pb-1.5 text-sm text-ink-400 tabular-nums">
            {t('cardCheckedIn', { time: inClock })}
            {outClock ? ` · ${t('checkedOutAt', { time: outClock })}` : null}
          </p>

          {entry.warnings.map((warning) =>
            warning === 'allergy' ? (
              <p key={warning} className="rounded-xl bg-warn-500/10 px-3.5 py-2.5 text-sm leading-5 text-ink-100">
                <span className="block font-semibold text-warn-400">
                  <span aria-hidden="true">⚠ </span>
                  {tWarnings(WARNING_META.allergy.shortKey)}
                </span>
                {allergyNote}
              </p>
            ) : (
              <p key={warning} className="px-0.5 pb-1 text-sm text-ink-300">
                {tWarnings(WARNING_META[warning].labelKey)}
              </p>
            ),
          )}
        </div>

        {onUndo || onSwap || canOpenProfile ? (
          <div className={cn('flex shrink-0 gap-2', phone ? 'flex-row' : 'flex-col')}>
            {onUndo ? (
              <button
                type="button"
                onClick={() => onUndo(entry)}
                disabled={busy}
                aria-label={t('ariaUndoShort', { name })}
                className={cn(ACTION, shape, QUIET)}
              >
                {phone ? tCommon('undo') : t('cardUndo')}
              </button>
            ) : null}
            {onSwap ? (
              <button
                type="button"
                onClick={() => onSwap(entry)}
                disabled={busy}
                aria-label={t('ariaWrongPerson', { name })}
                className={cn(ACTION, shape, 'bg-brand-500/15 text-brand-200 hover:bg-brand-500/25 active:bg-brand-500/25')}
              >
                {t('wrongPerson')}
              </button>
            ) : null}
            {canOpenProfile ? (
              <ProfileLink
                to={`/students/${entry.student.id}`}
                restore={profileRestore}
                aria-label={t('ariaOpenProfile', { name })}
                className={cn(ACTION, shape, QUIET)}
              >
                {tCommon('profile')}
              </ProfileLink>
            ) : null}
          </div>
        ) : null}
        {/* Reached by Tab and by a screen reader; a finger just taps outside. */}
        <button type="button" onClick={onClose} className="sr-only focus:not-sr-only focus:min-h-12 focus:shrink-0 focus:rounded-xl focus:bg-ink-800 focus:text-[15px] focus:font-semibold">
          {tCommon('close')}
        </button>
      </div>
    </dialog>
  );
}
