/**
 * The always-present roster search.
 *
 * No debounce on purpose: the whole student list is already in memory from the
 * shared snapshot, so filtering is a synchronous array pass. Journey 1 promises
 * "types two letters, the list filters instantly" — a timer would only add lag.
 *
 * The control itself is `TextField`. This used to be a hand-rolled input with
 * its own rounded rectangle, and it drifted: it kept a 48px thumb target on a
 * desktop that had shrunk every other field, and it never picked up the icon
 * the shared search fields draw.
 */
import type { KeyboardEventHandler, RefObject } from 'react';
import { TextField } from '@/components/ui/Field';
import { useTranslations } from 'use-intl';

export interface SearchBarProps {
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
  /** Opens quick-add. Rendered beside the field — see the note below. */
  onQuickAdd?: () => void;
  /**
   * A handle on the input, so the screen can put the caret here when it has
   * just asked a question this field answers — picking the right person for a
   * check-in filed against the wrong one.
   */
  inputRef?: RefObject<HTMLInputElement | null>;
  /**
   * Keys the field itself has nothing to do with — the down arrow that hands
   * the keyboard to the first result. See `CheckInPage`.
   *
   * Deliberately *not* Enter: several results are students who are already
   * checked in, whose Enter means "open the card about it", and a field
   * that submitted its top match blind is how the wrong record gets written.
   */
  onKeyDown?: KeyboardEventHandler<HTMLInputElement>;
}

export function SearchBar({
  value,
  onChange,
  placeholder,
  onQuickAdd,
  inputRef,
  onKeyDown,
}: SearchBarProps) {
  const t = useTranslations('CheckIn');
  /*
    Quick-add lives in the search band rather than floating over the list.

    It used to be a 56px disc fixed 80px off the bottom, which put it
    permanently on top of the right-hand edge of two roster rows — and the point
    a right thumb lands on was the seam between them. Every row is a button that
    checks a student in, so a tap that missed by 8px either checked in the next
    student, undid the last one, or threw a full-screen visitor form over the
    queue. The third is the dangerous one: the counselor sees something happen,
    dismisses it, moves on, and that student is not checked in. Padding the end
    of the list would only have protected the end of the list — nothing fixed
    inside the scroll plane is safe at every scroll position.

    It sits at the *leading* edge, not the trailing one. Put beside the field it
    landed 9px from the field's own clear button, which is two different
    consequences adjacent in the least accurate corner of the screen: a
    counselor reaching up to clear a query and missing right got the visitor
    form. Here its neighbour is the field itself, where a miss costs a focus
    ring. The cost is reach, and that is the right way round — the rare action
    takes the worse corner and the constant one keeps the better.

    On a wide screen it is not a corner at all. There is a line of room, so it
    follows the field, says what it does, and stands clear of the clear button.
  */
  const quickAdd = onQuickAdd ? (
    <button
      type="button"
      onClick={onQuickAdd}
      aria-label={t('quickAddAria')}
      className={
        'flex size-12 shrink-0 items-center justify-center rounded-xl bg-brand-500/10 ' +
        'text-2xl leading-none font-semibold text-brand-300 ring-1 ring-brand-500/30 ' +
        'hover:bg-brand-500/20 active:bg-brand-500/20 max-lg:pointer-fine:size-9 max-lg:pointer-fine:text-xl ' +
        'lg:order-last lg:w-auto lg:gap-2 lg:px-4.5'
      }
    >
      <span aria-hidden="true">+</span>
      <span aria-hidden="true" className="hidden text-[15px] whitespace-nowrap lg:inline xl:hidden">
        {t('quickAddShort')}
      </span>
      <span aria-hidden="true" className="hidden text-[15px] whitespace-nowrap xl:inline">
        {t('quickAdd')}
      </span>
    </button>
  ) : null;

  return (
    /* As tall without the button as with it. The button is stood down while a
       check-in is being moved, and the names are under this. */
    <div className="flex min-h-14 items-end gap-3 pb-2 max-lg:pointer-fine:min-h-11 max-lg:pointer-fine:gap-2 lg:min-h-12 lg:pb-0">
      {quickAdd}
      <div className="min-w-0 flex-1">
        <TextField
          label={t('searchAria')}
          labelHidden
          type="search"
          inputMode="search"
          enterKeyHint="search"
          autoCapitalize="off"
          autoCorrect="off"
          autoComplete="off"
          spellCheck={false}
          placeholder={placeholder ?? t('searchPlaceholder')}
          value={value}
          inputRef={inputRef}
          onKeyDown={onKeyDown}
          onChange={(event) => onChange(event.target.value)}
          onClear={() => onChange('')}
          // As tall as the button beside it, mouse or no mouse: on this screen
          // the box is the first thing anybody reaches for.
          className="lg:h-12 lg:rounded-xl"
        />
      </div>
    </div>
  );
}
