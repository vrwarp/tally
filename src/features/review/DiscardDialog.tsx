/**
 * Which kind of "no" this is.
 *
 * Discarding used to have one meaning: the children leave the roster and their
 * check-ins stay, so a number already reported does not drop. That is right for
 * a child who really came and wrong for a name somebody made up at the kiosk,
 * and only the person pressing the button knows which this was. So the button
 * asks, in two choices that say who each is for and what becomes of the
 * check-ins.
 *
 * Neither choice is a second confirmation away: the press that opened this was
 * the first of two.
 */
import type { MouseEvent, ReactNode } from 'react';
import { useTranslations } from 'use-intl';
import { Button, Modal } from '@/components/ui';
import { cn } from '@/lib/cn';

export interface DiscardDialogProps {
  /** The children it is about, joined for reading. Only those still held. */
  names: string;
  /** The adult's number, as shown on the card. Null when the card has none. */
  number: string | null;
  onChoose: (choice: { fake: boolean }) => void;
  onCancel: () => void;
}

function Choice({
  label,
  caption,
  danger = false,
  onChoose,
}: {
  label: ReactNode;
  caption: ReactNode;
  danger?: boolean;
  onChoose: () => void;
}) {
  return (
    <button
      type="button"
      className={cn(
        'w-full rounded-xl bg-ink-800 px-4 py-3 text-left ring-1 transition-colors hover:bg-ink-700',
        danger ? 'ring-danger-500/60' : 'ring-ink-700',
      )}
      onClick={(event: MouseEvent) => {
        // The second half of a double press on the button that opened this: on
        // a phone the sheet can come up right under the thumb.
        if (event.detail > 1) return;
        onChoose();
      }}
    >
      <span className={cn('block font-semibold', danger ? 'text-danger-400' : 'text-ink-50')}>
        {label}
      </span>
      <span className="mt-0.5 block text-sm leading-snug text-ink-300">{caption}</span>
    </button>
  );
}

export function DiscardDialog({ names, number, onChoose, onCancel }: DiscardDialogProps) {
  const t = useTranslations('Review');
  return (
    <Modal
      open
      onClose={onCancel}
      size="sm"
      autoFocusField={false}
      title={t('discardTitle', { names })}
      description={number === null ? undefined : t('discardPhoneNote', { number })}
      footer={
        <Button variant="ghost" onClick={onCancel}>
          {t('cancel')}
        </Button>
      }
    >
      <div className="flex flex-col gap-3">
        <Choice
          label={t('discardKeep')}
          caption={t('discardKeepCaption')}
          onChoose={() => onChoose({ fake: false })}
        />
        <Choice
          danger
          label={t('discardFake')}
          caption={t('discardFakeCaption')}
          onChoose={() => onChoose({ fake: true })}
        />
      </div>
    </Modal>
  );
}
