/**
 * A button in a page's header that opens a short list of things to do.
 *
 * For actions a screen has to offer and hardly anybody wants: two ways to add a
 * student, an export. One press shows them where the button is, at every width,
 * and any press outside puts them away without also landing on what was under
 * it.
 */
import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { cn } from '@/lib/cn';

export interface HeaderMenuProps {
  /** What the button is called, and the panel it opens. */
  label: string;
  /** What is drawn on the button. */
  trigger: ReactNode;
  triggerClassName?: string;
  /** The choices. Any press on one of them closes the menu. */
  children: ReactNode;
}

export function HeaderMenu({ label, trigger, triggerClassName, children }: HeaderMenuProps) {
  const [open, setOpen] = useState(false);
  const panelId = useId();
  const button = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      setOpen(false);
      button.current?.focus();
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [open]);

  return (
    <div className="relative shrink-0">
      <button
        ref={button}
        type="button"
        onClick={() => setOpen((current) => !current)}
        aria-expanded={open}
        aria-controls={open ? panelId : undefined}
        aria-label={label}
        className={cn(
          'flex h-11 items-center justify-center rounded-xl text-[15px] font-semibold whitespace-nowrap ring-1 ring-inset',
          triggerClassName,
        )}
      >
        {trigger}
      </button>
      {open ? (
        <>
          <div aria-hidden="true" className="fixed inset-0 z-40" onClick={() => setOpen(false)} />
          <div
            id={panelId}
            role="group"
            aria-label={label}
            onClick={(event) => {
              if ((event.target as Element).closest('button')) setOpen(false);
            }}
            className="absolute top-full right-0 z-50 mt-2 flex w-64 flex-col rounded-2xl bg-ink-900 p-1.5 shadow-2xl shadow-black/50 ring-1 ring-ink-700"
          >
            {children}
          </div>
        </>
      ) : null}
    </div>
  );
}

/** What a choice in the menu looks like, for one that brings its own button. */
export const HEADER_MENU_ITEM =
  'flex min-h-11 w-full items-center justify-start rounded-xl px-3 text-left text-[15px] font-medium ' +
  'text-ink-100 ring-0 hover:bg-ink-800 active:bg-ink-800';

export function HeaderMenuItem({
  onPress,
  children,
}: {
  onPress: () => void;
  children: ReactNode;
}) {
  return (
    <button type="button" onClick={onPress} className={HEADER_MENU_ITEM}>
      {children}
    </button>
  );
}
