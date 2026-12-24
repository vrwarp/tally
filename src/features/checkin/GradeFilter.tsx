/**
 * Which grades a counselor is looking after, behind one small button.
 *
 * Most of a night nobody touches this. When somebody does, it is a leader with
 * one grade, or two next to each other, who wants to see their own and then
 * leave it alone. So the button is only a mark until it is used, and what it
 * opens is a handful of big buttons rather than a menu to read down: the grades
 * this gathering actually has, and how many children are in each.
 *
 * Every press takes effect at once, on the list behind the panel. There is
 * nothing to confirm and no order to do it in.
 *
 * Once a grade is picked the mark gives way to its name with an × beside it, in
 * the brand colour. A list with children missing from it must not look like a
 * whole one, and the way back to the whole one is a single press on the thing
 * that says so.
 */
import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { useTranslations } from 'use-intl';
import {
  gradeChoiceDescription,
  gradeChoiceName,
  useGradeSummary,
} from '@/features/checkin/useGradeSummary';
import type { GradeChoice, GradeCount } from '@/features/roster/predictiveRoster';
import { useGrades } from '@/hooks/usePureStrings';
import { cn } from '@/lib/cn';
import { GRADES } from '@/types';

/** Breathing room between the bottom of the panel and the bottom of the screen. */
const PANEL_MARGIN = 12;

/** Below this the panel scrolls rather than shrinking to a slot or two. */
const PANEL_MIN = 160;

export interface GradeFilterProps {
  /** Selected grades. Empty means everybody, the default. */
  grades: readonly GradeChoice[];
  onChange: (grades: readonly GradeChoice[]) => void;
  /** The grades on this gathering's list. See `gradesOnList`. */
  available: readonly GradeCount[];
}

export function GradeFilter({ grades, onChange, available }: GradeFilterProps) {
  const tCommon = useTranslations('Common');
  const t = useTranslations('CheckIn');
  const names = useGrades();
  const { short: summary } = useGradeSummary(grades);
  const [open, setOpen] = useState(false);
  const panelId = useId();
  const container = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);

  /**
   * Where the button is, for the panel's height and for the dimming under it.
   *
   * A panel that runs past the bottom of the window puts grades where nothing on
   * screen says they are: it is absolutely positioned, so it does not lengthen
   * the page. A CSS `dvh` cap cannot do this, because what matters is the
   * distance from *this button* to the bottom edge, and on a phone the button
   * moves as the page scrolls. Measured before paint, so the panel never
   * renders at the wrong size.
   */
  const [bottom, setBottom] = useState(0);

  useLayoutEffect(() => {
    if (!open) return;

    const measure = () => {
      const rect = container.current?.getBoundingClientRect();
      if (rect) setBottom(rect.bottom);
    };

    measure();
    window.addEventListener('resize', measure);
    window.addEventListener('scroll', measure, { passive: true });
    return () => {
      window.removeEventListener('resize', measure);
      window.removeEventListener('scroll', measure);
    };
  }, [open]);

  useEffect(() => {
    if (!open) return;

    const onPointerDown = (event: PointerEvent) => {
      if (!container.current?.contains(event.target as Node)) setOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      setOpen(false);
      trigger.current?.focus();
    };

    document.addEventListener('pointerdown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [open]);

  const toggle = (grade: GradeChoice) => {
    // In grade order whichever was pressed first, so the button reads "8th, 9th".
    const order: readonly GradeChoice[] = [...GRADES, null];
    onChange(
      grades.includes(grade)
        ? grades.filter((value) => value !== grade)
        : order.filter((value) => value === grade || grades.includes(value)),
    );
  };
  const showEverybody = () => onChange([]);

  const active = grades.length > 0;
  const ariaLabel = t('gradeFilterAria', { summary: active ? summary : t('allGrades') });

  // One grade, or a nursery where nobody has one, is nothing to choose between.
  if (available.length < 2 && !active) return null;

  return (
    <div ref={container} className="relative flex shrink-0 items-center">
      {active ? (
        /* Two buttons in one shape. The pill is drawn shorter than either of
           them is, so the line does not get taller when it appears. */
        <div className="relative flex items-stretch whitespace-nowrap text-sm font-semibold text-brand-200 before:absolute before:inset-x-0 before:inset-y-1 before:rounded-full before:bg-brand-500/20 before:ring-1 before:ring-brand-500 before:ring-inset">
          <button
            ref={trigger}
            type="button"
            onClick={() => setOpen((current) => !current)}
            aria-expanded={open}
            aria-controls={open ? panelId : undefined}
            aria-label={ariaLabel}
            className="relative min-h-11 rounded-l-full pl-3.5 pr-0.5"
          >
            {summary}
          </button>
          <button
            type="button"
            onClick={() => {
              setOpen(false);
              showEverybody();
            }}
            aria-label={t('gradeFilterClear')}
            className="relative flex min-h-11 w-9 items-center justify-center rounded-r-full"
          >
            <svg aria-hidden="true" viewBox="0 0 20 20" fill="none" className="size-4">
              <path d="m5 5 10 10M15 5 5 15" stroke="currentColor" strokeWidth="2.25" strokeLinecap="round" />
            </svg>
          </button>
        </div>
      ) : (
        <button
          ref={trigger}
          type="button"
          onClick={() => setOpen((current) => !current)}
          aria-expanded={open}
          aria-controls={open ? panelId : undefined}
          aria-label={ariaLabel}
          /* Pulled out by its own padding, so the mark lines up with the
             right-hand edge everything else here ends at. */
          className="-mr-3 flex size-11 lg:mr-0 items-center justify-center rounded-xl text-ink-400 hover:bg-ink-900 active:bg-ink-900"
        >
          <svg aria-hidden="true" viewBox="0 0 20 20" fill="none" className="size-5">
            <path d="M3 5h14M6 10h8M8.5 15h3" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
          </svg>
        </button>
      )}

      {open ? (
        <>
          {/* Takes the press that closes the panel, which is one that must not
              also check somebody in. It dims the list as well on a phone, where
              the panel is most of the screen; on a wide one the list beside the
              panel is worth watching while the grades are pressed. */}
          <div
            aria-hidden="true"
            style={{ top: bottom }}
            className="fixed inset-x-0 bottom-0 z-40 bg-black/50 lg:bg-transparent"
            onClick={() => setOpen(false)}
          />
          <div
            id={panelId}
            role="group"
            aria-label={tCommon('grades')}
            style={{ maxHeight: Math.max(PANEL_MIN, window.innerHeight - bottom - 8 - PANEL_MARGIN) }}
            className="scroll-touch absolute -right-1 top-full z-50 mt-2 w-[min(23rem,calc(100vw-1.5rem))] overflow-y-auto overscroll-contain rounded-2xl bg-ink-900 p-4 shadow-2xl shadow-black/50 ring-1 ring-ink-700"
          >
            <div className="mb-3 flex h-6 items-center justify-between gap-3">
              <p className="text-[15px] font-semibold text-ink-100">{t('gradeFilterTitle')}</p>
              {active ? (
                <button
                  type="button"
                  onClick={showEverybody}
                  className="-m-2 p-2 text-sm font-semibold text-brand-300"
                >
                  {t('gradeFilterShowAll')}
                </button>
              ) : null}
            </div>
            <div className="grid grid-cols-4 gap-2">
              {available.map(({ grade, count }) => {
                const on = grades.includes(grade);
                const short = gradeChoiceName(names, grade);
                return (
                  <label
                    key={String(grade)}
                    className={cn(
                      'flex min-h-15 cursor-pointer flex-col items-center justify-center rounded-xl px-1 text-center has-focus-visible:outline-2 has-focus-visible:outline-brand-400',
                      on
                        ? 'bg-brand-500/20 ring-2 ring-brand-400 ring-inset'
                        : 'bg-ink-800 hover:bg-ink-700 active:bg-ink-700',
                    )}
                  >
                    <input
                      type="checkbox"
                      checked={on}
                      onChange={() => toggle(grade)}
                      aria-label={gradeChoiceDescription(names, grade)}
                      className="sr-only"
                    />
                    <span
                      aria-hidden="true"
                      className={cn(
                        'leading-5 font-semibold',
                        short.length > 5 ? 'text-[13px]' : 'text-base',
                        on ? 'text-brand-200' : 'text-ink-100',
                      )}
                    >
                      {short}
                    </span>
                    <span
                      aria-hidden="true"
                      className={cn('text-xs tabular-nums', on ? 'text-brand-300' : 'text-ink-400')}
                    >
                      {count}
                    </span>
                  </label>
                );
              })}
            </div>
          </div>
        </>
      ) : null}
    </div>
  );
}
