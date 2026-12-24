/**
 * What the check-in screen has to say that nobody asked it to.
 *
 * A warning used to be a line above the list, and a line that appears above a
 * list moves every name on it, under whatever thumb was on its way down. These
 * are drawn in room that is already there instead: the app's own bar on a phone,
 * the gathering's own line on a wide screen. They cost the names nothing, and
 * they cover none.
 *
 * That room is two short lines, and a warning can be longer. The whole of it is
 * behind the notice, with what there is to do about it.
 */
import { useState, type ReactNode } from 'react';
import { useTranslations } from 'use-intl';
import { Modal } from '@/components/ui';
import { cn } from '@/lib/cn';

/** Fills a slot that keeps its own height, whatever is in it. */
const FILL =
  'absolute inset-x-0 -inset-y-1 flex items-center rounded-xl ring-1 ring-inset lg:inset-y-0';

export interface DoorNotice {
  id: string;
  /** The whole of it. */
  text: string;
  /** Something is broken, rather than worth knowing. */
  urgent?: boolean;
  /** What can be done about it, for the sheet. */
  action?: (close: () => void) => ReactNode;
}

/** The warnings there are, worst first. Draws nothing when there are none. */
export function DoorNotices({ notices }: { notices: readonly DoorNotice[] }) {
  const t = useTranslations('CheckIn');
  const [open, setOpen] = useState(false);
  const first = notices[0];
  if (!first) return null;
  const close = () => setOpen(false);

  return (
    <>
      <div
        role="status"
        data-notice=""
        className={cn(
          FILL,
          first.urgent
            ? 'bg-danger-500/10 text-danger-400 ring-danger-500/30'
            : 'bg-warn-500/10 text-warn-300 ring-warn-500/30',
        )}
      >
        <button
          type="button"
          aria-haspopup="dialog"
          onClick={() => setOpen(true)}
          className="flex h-full min-w-0 flex-1 items-center gap-2 rounded-xl px-2.5 text-left -outline-offset-2 lg:px-3.5"
        >
          <span aria-hidden="true" className="shrink-0 text-sm leading-none">
            ⚠
          </span>
          <span className="line-clamp-2 min-w-0 flex-1 text-xs leading-4 text-ink-100 lg:text-sm lg:leading-5">
            {first.text}
          </span>
          {notices.length > 1 ? (
            <span className="shrink-0 rounded-full bg-ink-800 px-1.5 py-0.5 text-[11px] font-semibold tabular-nums text-ink-100">
              <span aria-hidden="true">+{notices.length - 1}</span>
              <span className="sr-only">{t('noticesMore', { count: notices.length - 1 })}</span>
            </span>
          ) : null}
        </button>
      </div>

      {open ? (
        <Modal open onClose={close} title={t('noticesTitle')} size="sm" autoFocusField={false}>
          <ul className="flex flex-col gap-3 pb-safe">
            {notices.map((notice) => (
              <li
                key={notice.id}
                className={cn(
                  'flex flex-col gap-3 rounded-xl px-4 py-3 text-sm leading-5 text-ink-100 ring-1',
                  notice.urgent
                    ? 'bg-danger-500/10 ring-danger-500/30'
                    : 'bg-warn-500/10 ring-warn-500/30',
                )}
              >
                <p>{notice.text}</p>
                {notice.action?.(close)}
              </li>
            ))}
          </ul>
        </Modal>
      ) : null}
    </>
  );
}

/**
 * That a check-in is being moved, whose, and the way out of it.
 *
 * In sight for the whole hunt, because a counselor who scrolls away from it and
 * forgets what a tap now does is the one way this mode can do harm.
 */
export function MovingNotice({
  name,
  time,
  onCancel,
  children,
}: {
  name: string;
  time: string;
  onCancel: () => void;
  /** Another way on, beside the way out. */
  children?: ReactNode;
}) {
  const t = useTranslations('CheckIn');
  const tCommon = useTranslations('Common');
  return (
    <div role="status" data-notice="" className={cn(FILL, 'bg-brand-500/20 pl-3 ring-brand-400/50 lg:pl-3.5')}>
      <span className="min-w-0 flex-1">
        <span className="block truncate text-[13px] leading-4.5 font-semibold text-brand-200 lg:text-sm lg:leading-5">
          {t('swapPrompt')}
        </span>
        <span aria-hidden="true" className="block truncate text-xs leading-4 text-ink-200">
          {t('swapMoving', { name, time })}
        </span>
        <span className="sr-only">{t('swapBody', { name, time })}</span>
      </span>
      {children}
      <button
        type="button"
        onClick={onCancel}
        className="h-full shrink-0 rounded-xl px-3.5 text-sm font-semibold text-ink-50 -outline-offset-2 hover:bg-brand-500/20 active:bg-brand-500/20"
      >
        {tCommon('cancel')}
      </button>
    </div>
  );
}
