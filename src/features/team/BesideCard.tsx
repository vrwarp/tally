/**
 * What a name, a group's + or its ⋯ opens on the Team screen: one card, beside
 * whatever was pressed.
 *
 * Beside, not inside, for the reason `StudentCard` gives on Check in: opening
 * something in the list pushes everybody under it down the page. Here the card
 * lies over the page and nothing under it moves.
 *
 * It is not a modal dialog, and that is on purpose. A role changed in here is
 * said back in a toast with Undo on it, and a modal `<dialog>` puts everything
 * outside itself, the toast included, out of reach until it is closed. It also
 * means that pressing the next name goes straight to the next person.
 *
 * On a phone it comes up from the bottom of the screen instead, over a scrim.
 */
import { useEffect, useEffectEvent, useLayoutEffect, useRef, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { useTranslations } from 'use-intl';
import { placeCard } from '@/features/checkin/placeCard';
import { useWideScreen } from '@/hooks/useWideScreen';

export interface BesideCardProps {
  /** The id of what it was opened from. Not the element, which a snapshot can redraw. */
  anchor: string;
  title: string;
  /** A line under the title. */
  detail?: ReactNode;
  onClose: () => void;
  children: ReactNode;
}

export function BesideCard({ anchor, title, detail, onClose, children }: BesideCardProps) {
  const tCommon = useTranslations('Common');
  const phone = !useWideScreen();
  const card = useRef<HTMLDivElement>(null);
  const close = useEffectEvent(onClose);

  useLayoutEffect(() => {
    // A group that has just been made can be anywhere down the page.
    const from = document.getElementById(anchor);
    const box = from?.getBoundingClientRect();
    if (from && box && (box.top < 0 || box.bottom > window.innerHeight)) {
      from.scrollIntoView?.({ block: 'center' });
    }
  }, [anchor]);

  useLayoutEffect(() => {
    if (phone) return;
    /*
     * Placed once, on the page rather than on the screen: it scrolls with the
     * name it is about, and one that grows past the foot of the window is
     * scrolled to like anything else. It does not follow its name about, because
     * taking somebody out of a group takes the name away and leaves the card.
     */
    const place = () => {
      const box = card.current;
      const page = box?.offsetParent?.getBoundingClientRect();
      const from = document.getElementById(anchor)?.getBoundingClientRect();
      if (!box || !page || !from) return;
      const at = placeCard(
        from,
        { width: box.offsetWidth, height: box.offsetHeight },
        { width: window.innerWidth, height: window.innerHeight },
      );
      box.style.top = `${at.top - page.top}px`;
      box.style.left = `${at.left - page.left}px`;
    };
    place();
    window.addEventListener('resize', place);
    return () => window.removeEventListener('resize', place);
  }, [anchor, phone]);

  useLayoutEffect(() => {
    const box = card.current;
    // A field where there is something to type, and the card itself where there
    // is not: its first control is usually somebody's role.
    (box?.querySelector<HTMLElement>('input[type="text"], input:not([type])') ?? box)?.focus({
      preventScroll: true,
    });
    return () => {
      const held = document.activeElement;
      if (held === document.body || box?.contains(held)) {
        document.getElementById(anchor)?.focus({ preventScroll: true });
      }
    };
  }, [anchor]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') close();
    };
    /*
     * Capture, so that this runs before whatever was pressed does its own work,
     * and a press on another name closes this card and opens that one. What
     * opened the card is left to close it itself.
     */
    const onClick = (event: MouseEvent) => {
      const target = event.target as Element | null;
      if (!target || card.current?.contains(target)) return;
      if (document.getElementById(anchor)?.contains(target)) return;
      // The Undo for something done in here.
      if (target.closest('[role="status"]')) return;
      close();
    };
    document.addEventListener('keydown', onKey);
    document.addEventListener('click', onClick, true);
    return () => {
      document.removeEventListener('keydown', onKey);
      document.removeEventListener('click', onClick, true);
    };
  }, [anchor]);

  const inside = (
    <>
      <header className="flex items-start justify-between gap-3 border-b border-ink-800 px-4 py-3">
        <div className="min-w-0">
          <h2 className="text-base font-semibold break-words text-ink-50">{title}</h2>
          {detail ? <p className="mt-0.5 text-xs break-words text-ink-400">{detail}</p> : null}
        </div>
        <button
          type="button"
          onClick={onClose}
          aria-label={tCommon('close')}
          className="-my-2 -mr-2 flex size-11 shrink-0 items-center justify-center rounded-lg text-2xl leading-none text-ink-400 hover:bg-ink-800 hover:text-ink-100 pointer-fine:-my-1 pointer-fine:size-8 pointer-fine:text-xl"
        >
          <span aria-hidden="true">×</span>
        </button>
      </header>
      <div className="px-4 py-3">{children}</div>
    </>
  );

  if (!phone) {
    return (
      <div
        ref={card}
        role="dialog"
        aria-label={title}
        tabIndex={-1}
        className="absolute top-0 left-0 z-20 w-96 rounded-2xl bg-ink-900 shadow-2xl shadow-black/40 ring-1 ring-ink-600 outline-none"
      >
        {inside}
      </div>
    );
  }

  /* Out at the body, so that no bar on the page can lie over it, and under the
     toasts. The scrim closes it itself: out here an iPhone sends a tap on
     something with no handler of its own to nobody. */
  return createPortal(
    <>
      <div
        className="fixed inset-0 z-40 touch-none bg-ink-950/60"
        aria-hidden="true"
        onClick={onClose}
      />
      <div
        ref={card}
        role="dialog"
        aria-label={title}
        tabIndex={-1}
        className="animate-sheet-in fixed inset-x-0 bottom-0 z-40 max-h-[85dvh] overflow-y-auto overscroll-contain rounded-t-2xl bg-ink-900 pb-safe text-ink-100 ring-1 ring-ink-700 outline-none"
      >
        {inside}
      </div>
    </>,
    document.body,
  );
}
