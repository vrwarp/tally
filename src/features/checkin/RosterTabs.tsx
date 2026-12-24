/**
 * The lists a counselor moves between, on one line over the roster.
 *
 * Each tab is a whole list and says how many rows it holds, so the numbers on
 * this line can be checked against the screen and against each other: the first
 * tab is always the other two added up. The grades sit at the end of the line
 * behind one button, because narrowing to a grade is the rarer job.
 *
 * Underlined words on a phone, where they sit on the rule over the list. On a
 * wide screen they share the search box's line, and are pills the size of it.
 *
 * Tabs rather than the filter chips this used to be. A chip that is on can be
 * pressed again to turn it off, and what that showed was a third list nobody
 * had named. A tab only ever goes to the list it is called after; the wider
 * lists are the button under the roster, which says in words what it will show.
 */
import { GradeFilter } from '@/features/checkin/GradeFilter';
import type { GradeChoice, GradeCount, RosterFocus } from '@/features/roster/predictiveRoster';
import { cn } from '@/lib/cn';
import { useTranslations } from 'use-intl';

export interface RosterTab {
  focus: RosterFocus;
  /** The word on the tab. */
  label: string;
  /** What it does, for a screen reader: "Show checked-in students only". */
  hint: string;
  /** How many rows the list holds. Left out while that is not known yet. */
  count?: number;
}

export interface RosterTabsProps {
  tabs: readonly RosterTab[];
  /**
   * The list on screen. Not always one of the tabs: a search, or one of the
   * wider lists, leaves every tab unlit, and pressing one is the way back.
   */
  active: RosterFocus;
  onSelect: (focus: RosterFocus) => void;
  grades: readonly GradeChoice[];
  onGradesChange: (grades: readonly GradeChoice[]) => void;
  /** The grades on this gathering's list. See `GradeFilter`. */
  availableGrades: readonly GradeCount[];
}

export function RosterTabs({
  tabs,
  active,
  onSelect,
  grades,
  onGradesChange,
  availableGrades,
}: RosterTabsProps) {
  const t = useTranslations('CheckIn');

  return (
    /* The grade button sits *outside* the scroller on purpose. Its panel is
       absolutely positioned, and `overflow-x-auto` clips in both axes — the
       panel would open into a hidden strip. */
    <div className="flex items-stretch gap-3 lg:gap-2">
      <div className="scroll-touch flex min-w-0 flex-1 overflow-x-auto lg:flex-initial">
        <div role="group" aria-label={t('filterGroup')} className="flex shrink-0 gap-5 lg:gap-1">
          {tabs.map((tab) => {
            const on = tab.focus === active;
            return (
              <button
                key={tab.focus}
                type="button"
                onClick={() => onSelect(tab.focus)}
                aria-pressed={on}
                aria-label={tab.hint}
                /* On a phone the underline is the tab's own bottom border, and
                   the row's rule starts right under it, so the two read as one
                   line. */
                className={cn(
                  'flex min-h-11 shrink-0 items-center gap-1.5 whitespace-nowrap border-b-2 text-sm font-semibold transition-colors',
                  'lg:gap-2 lg:rounded-full lg:border-b-0 lg:px-4 xl:text-[15px]',
                  on
                    ? 'border-brand-400 text-ink-50 lg:bg-brand-500/20 lg:text-brand-200'
                    : 'border-transparent text-ink-400 hover:text-ink-200 active:text-ink-200',
                )}
              >
                {tab.label}
                {tab.count !== undefined ? (
                  <span
                    aria-hidden="true"
                    className={cn(
                      'text-xs font-medium tabular-nums',
                      on ? 'text-brand-300' : 'text-ink-500',
                    )}
                  >
                    {tab.count}
                  </span>
                ) : null}
              </button>
            );
          })}
        </div>
      </div>

      <GradeFilter grades={grades} onChange={onGradesChange} available={availableGrades} />
    </div>
  );
}
