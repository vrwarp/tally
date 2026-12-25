/**
 * Which event am I checking students into, and how many are here?
 *
 * ## The name is the menu
 *
 * Who's on, the way back to the chooser and the picker of dates used to stand
 * under the title as two rows of pills, on every phone, all night, between the
 * counselor and the first name on the list. None of the three is part of
 * working the queue. They are behind the gathering's name now, one tap away,
 * in a sheet with room to say what each one does. What stays out is what has
 * to be seen without being asked for: which night this is when it is not
 * tonight, and that somebody is waiting to be added.
 *
 * The date badge is the most important thing on this bar. Checking forty
 * students into last Friday is the worst failure this app has, and the event is
 * now chosen by hand rather than by the clock — so the screen has to keep
 * saying which night it is filing against, loudly, for as long as somebody is
 * tapping. "Today" is reassurance; anything else is a warning.
 *
 * ## The select demotes, never hides
 *
 * A gathering the reader is not on stays in the picker, under "Not yours" at
 * the foot, with a lock — hiding it is how a counselor concludes the app is
 * broken. Choosing one does not navigate: it opens the "Who's on" sheet in
 * place, for that gathering, so the night being worked is never unmounted, and
 * the select goes on reading the night being worked. It is a controlled select
 * whose value is always the current event for exactly that reason: a select
 * reading "Sunday School" over a Friday roster for even a moment is the one
 * mistake the app is built around.
 *
 * The sheet's state lives in `CheckInPage`, because the page has one more
 * reason to open the same sheet — a gathering that has refused three check-ins
 * — and two sheets for one question would be two answers.
 */
import { memo, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { Badge, EventIcon, Modal } from '@/components/ui';
import { useAuth } from '@/context/authContext';
import { useData } from '@/context/dataContext';
import { useToast } from '@/context/toastContext';
import { AccessSheet } from '@/features/events/AccessSheet';
import { useChainRequests } from '@/features/events/useAccessRequests';
import { askerName, useTeam } from '@/features/events/useTeam';
import { cn } from '@/lib/cn';
import { chainKey } from '@/lib/materialize';
import {
  isCheckInOpen,
} from '@/lib/time';
import {
  startOfDay,
} from '@/lib/time';
import { GenderSummary } from '@/features/checkin/Breakdown';
import type { GenderCounts } from '@/features/roster/predictiveRoster';
import type { AccessRequest, TallyEvent } from '@/types';
import { useTranslations } from 'use-intl';
import { useTimeFormats } from '@/hooks/useTimeFormats';

/** One ask, as against one person: the row is reused when they ask again. */
const askKey = (row: AccessRequest) => `${row.id}@${row.askedAt?.getTime() ?? ''}`;

const MENU_ROW =
  'flex min-h-14 w-full items-center justify-between gap-3 px-5 text-left text-base font-medium ' +
  'text-ink-100 hover:bg-ink-800 active:bg-ink-800 pointer-fine:min-h-11 pointer-fine:text-sm';

const CHEVRON = (
  <svg aria-hidden="true" viewBox="0 0 20 20" fill="none" className="size-4 shrink-0 text-ink-500">
    <path d="m8 5 5 5-5 5" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" />
  </svg>
);

export interface EventHeaderProps {
  event: TallyEvent;
  selectableEvents: readonly TallyEvent[];
  now: Date;
  present: number;
  eligible: number;
  /**
   * Checked in and not yet checked out, on a gathering that tracks check-out.
   *
   * When it does, this is the number the header leads with: it is the entire
   * reason the feature exists, and the attendance total moves beside it rather
   * than away.
   */
  inRoom?: number;
  tracksCheckOut?: boolean;
  /**
   * Which gathering the "Who's on" sheet is open for — `null` when it is shut.
   *
   * Usually this event, opened from the menu; a locked gathering when it was
   * chosen from the select's "Not yours" group. Owned by the page, see above.
   */
  accessSheet: TallyEvent | null;
  onAccessSheetChange: (event: TallyEvent | null) => void;
  /**
   * Tonight's head count split by gender, in the header's own unit — drawn as
   * the one line under the count. See `Breakdown`.
   */
  genderSum?: GenderCounts;
  /** Keep room for that line while there is nobody to count. */
  holdsGenderLine?: boolean;
  /** Whether the by-grade breakdown is showing, for `aria-expanded`. */
  breakdownOpen?: boolean;
  /**
   * Opens (or, on a laptop, toggles) the by-grade breakdown. The count itself
   * and the line under it both call it; without it the count is plain text.
   */
  onShowBreakdown?: () => void;
  /**
   * Room for a warning on a wide screen, between the name and the count, where
   * it takes no height from anything. See `BarNotice`.
   */
  noticeSlot?: (element: HTMLElement | null) => void;
}

/**
 * Memoised, because the bar sits beside the search box.
 *
 * Every keystroke a counselor types re-renders the page that owns both, and
 * this header is not cheap to reconcile: it carries the select over every
 * gathering on the calendar and, below it, the whole access sheet — which is
 * mounted shut and stays that way for almost every render of almost every
 * night. None of that depends on what is in the search box, so the comparison
 * is worth its cost. The props are the page's own state and a handful of
 * counts; `onAccessSheetChange` is the one that has to stay stable for this to
 * hold, and it does.
 *
 * Kept as a named function expression so it is still `EventHeader` in a stack
 * trace and in the profiler, which is the house form — see `StudentRow` and
 * `RosterList`.
 */
export const EventHeader = memo(function EventHeader({
  event,
  selectableEvents,
  now,
  present,
  eligible,
  inRoom = 0,
  tracksCheckOut = false,
  accessSheet,
  onAccessSheetChange,
  genderSum,
  holdsGenderLine = false,
  breakdownOpen = false,
  onShowBreakdown,
  noticeSlot,
}: EventHeaderProps) {
  const tBreakdown = useTranslations('Breakdown');
  const time = useTimeFormats();
  const t = useTranslations('EventHeader');
  const navigate = useNavigate();
  const { access, canWork } = useData();
  const { can } = useAuth();
  const { show } = useToast();
  const open = isCheckInOpen(event, now);
  const [menuOpen, setMenuOpen] = useState(false);

  const list = access.get(chainKey(event));
  const restricted = list?.restricted === true;
  /*
   * The directory, only for a restricted gathering, and only to leave the
   * suspended out of the count: a chip reading "3" over two people who can
   * take attendance is a number the counselor will act on. Until the directory
   * lands, or when it cannot be read, the raw size stands in, rather than a
   * "0" that reads as nobody.
   */
  const { byUid, loading: teamLoading } = useTeam(restricted);
  const onGathering = useMemo(() => {
    const members = [...(list?.members ?? [])];
    if (byUid.size === 0) return members.length;
    return members.filter((uid) => byUid.get(uid)?.active === true).length;
  }, [list, byUid]);
  /*
   * Whether anybody is asking to be put on this gathering.
   *
   * Subscribed on the roster rather than only in the sheet, because the dot is
   * the only signal there is — nothing is notified, so a leader who never opens
   * the sheet would never learn. Only for a restricted gathering: nobody asks
   * to be added to one everybody can already work. And only for a reader who
   * can add: the sheet shows a viewer no ask, so a dot would lead them nowhere.
   */
  const hearsAsks = restricted && can('counselor');
  const asks = useChainRequests(hearsAsks ? chainKey(event) : null, hearsAsks);
  /*
   * Somebody put on by another route leaves their ask unmarked; it draws no
   * dot. Nor does one from an earlier day: whoever asked on Sunday is not at
   * the door on Friday, and the sheet goes on listing them. A night still open
   * past midnight counts from the day it began.
   */
  const since = startOfDay(open && event.startAt < now ? event.startAt : now).getTime();
  const asking = asks.outstanding.some(
    (row) => !list?.members.has(row.uid) && (row.askedAt?.getTime() ?? since) >= since,
  );

  /*
   * The nudge, once, when an ask lands while somebody who can act on it has
   * the roster open.
   *
   * An ordinary toast: evictable, timed out like every other, and carrying one
   * action. The fact it announces lives in the sheet, which is what makes that
   * acceptable — a place for things that have just happened is not a place for
   * an outstanding item. Keyed on the row and when it was asked, so a re-render
   * never re-announces and somebody asking again after a clear is news,
   * and only for rows that arrive *after* the screen settled, so opening a
   * roster does not greet somebody with a week of history. Kept per gathering,
   * because the header stays mounted when the night in it is changed. Asks
   * from people since added are remembered too, or taking one of them off
   * again would announce their old ask as a new arrival.
   */
  const asksFor = chainKey(event);
  const announced = useRef<{ chain: string; ids: Set<string> } | null>(null);
  useEffect(() => {
    /*
     * The baseline is the first *snapshot*, not the first ask. Taking it from
     * the first ask would swallow exactly the row this exists to announce: on
     * a roster that opened with nobody asking, the one that arrives at 18:40
     * would look like history and be silently added to the set.
     */
    if (!asks.settled) return;
    if (announced.current?.chain !== asksFor) {
      announced.current = {
        chain: asksFor,
        ids: new Set(asks.outstanding.map(askKey)),
      };
      return;
    }
    // The directory is what says who somebody is, so an ask waits for it.
    if (teamLoading) return;
    for (const row of asks.outstanding) {
      const key = askKey(row);
      if (announced.current.ids.has(key)) continue;
      announced.current.ids.add(key);
      const name = askerName(row, byUid);
      show(name ? t('somebodyAsking', { name }) : t('askWaiting'), {
        action: { label: t('see'), onPress: () => onAccessSheetChange(event) },
      });
    }
  }, [asks.outstanding, asks.settled, asksFor, show, t, onAccessSheetChange, event, byUid, teamLoading]);

  const isToday = startOfDay(event.startAt).getTime() === startOfDay(now).getTime();

  /*
   * Whether this night has a line saying it is not tonight, or that its window
   * is shut, settled when the night is opened. Check-in opens and closes by the
   * clock while people are working the list under it, and a line that came or
   * went then would move every name. One that is no longer true keeps its room;
   * one that becomes true is said on the line that is already there.
   */
  const lines = { id: event.id, day: !isToday, closed: !open };
  const [atFirst, setAtFirst] = useState(lines);
  if (atFirst.id !== event.id) setAtFirst(lines);
  const holds = atFirst.id === event.id ? atFirst : lines;
  const closedSince = !holds.closed && !open;

  // The picker only offers the last month plus everything upcoming, so an event
  // reached by a deep link may not be in the list — its own option must exist or
  // the select would render someone else's event as selected.
  const options = selectableEvents.some((candidate) => candidate.id === event.id)
    ? selectableEvents
    : [event, ...selectableEvents];

  /*
   * The current night is always in the top group whatever `canWork` says:
   * this header only mounts over a roster the reader may work, and the select
   * has to be able to show its own value.
   */
  const own = options.filter((candidate) => candidate.id === event.id || canWork(candidate));
  const locked = options.filter((candidate) => candidate.id !== event.id && !canWork(candidate));

  /*
   * How many are here, and on a gathering that hands children back, how many of
   * those are still in the room.
   *
   * It used to read "11/391" on an ordinary night, over everybody the church
   * has a record of. Nobody is expecting 391 children, so the second number
   * said the night was going badly whatever the first one was. Who is still to
   * come has a tab of its own.
   */
  const count = (
    <>
      <span aria-hidden="true" className="text-2xl font-bold tabular-nums text-present-400 lg:text-4xl">
        {tracksCheckOut ? inRoom : present}
        {tracksCheckOut ? <span className="text-base text-ink-500 lg:text-xl">/{present}</span> : null}
      </span>
      {/* Both numbers, always: the room count is what the volunteer is
          working from, and the head count is what the evening will be
          remembered as. A screen reader user needs the same pair. */}
      <span className="sr-only">
        {tracksCheckOut
          ? t('spokenInRoom', { inRoom, present, eligible })
          : t('spokenPresent', { present, eligible })}
      </span>
      <span className="mt-1 block text-[11px] text-ink-400 lg:text-sm">
        {tracksCheckOut ? t('unitInRoom') : t('unitPresent')}
      </span>
    </>
  );

  return (
    <div>
      {/* The gutter is the page's, not this component's — see `BAND` in
          `CheckInPage`. Every band on the screen shares one left edge, and it
          is the same edge Insights, Events and Students start at. */}
      <div className="flex items-center gap-3">
        {/*
          The whole of it is the button, icon and date line included: a name can
          be one short word, and a target that shrinks to fit one is a target a
          thumb misses.
        */}
        <h1 className="min-w-0 flex-1">
          <button
            type="button"
            onClick={() => setMenuOpen(true)}
            aria-haspopup="dialog"
            aria-expanded={menuOpen}
            aria-description={asking ? t('askWaiting') : undefined}
            className="-m-1.5 flex max-w-full items-center gap-3 rounded-xl p-1.5 text-left hover:bg-ink-900 active:bg-ink-900"
          >
            {/* Small, and only here: the header scrolls away, so the icon's job
                is to make "am I in the right gathering?" answerable at a glance
                rather than to decorate a screen a counselor is about to work
                down. */}
            <EventIcon name={event.icon} size="sm" />
            <span className="min-w-0">
              <span className="flex items-center gap-1.5">
                <span className="truncate text-lg font-bold leading-tight text-ink-50 lg:text-2xl">
                  {event.title}
                </span>
                <svg
                  aria-hidden="true"
                  viewBox="0 0 20 20"
                  fill="none"
                  className="size-4 shrink-0 text-brand-300"
                >
                  <path
                    d="m5 8 5 5 5-5"
                    stroke="currentColor"
                    strokeWidth="2.5"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  />
                </svg>
                {/*
                  Somebody is asking to be added, and this is the whole of how
                  the roster says so: eight pixels, after the name, no word and
                  no target of its own. It cannot push a roster row under a
                  descending thumb, which is what ruled out every louder version
                  of this. The menu behind the name carries it on to Who's on,
                  which is where the ask actually lives.
                */}
                {asking ? (
                  <span
                    aria-hidden
                    data-testid="ask-waiting"
                    className="inline-block size-2 shrink-0 rounded-full bg-warn-400"
                  />
                ) : null}
              </span>
              <span
                className={cn(
                  'mt-0.5 block truncate text-xs font-normal lg:mt-1 lg:text-sm',
                  isToday && !closedSince ? 'text-ink-400' : 'text-warn-300',
                )}
              >
                {closedSince
                  ? t('windowClosed')
                  : event.location
                  ? t('whenWithLocation', {
                      when: time.eventDay(event.startAt, now),
                      window: time.eventWindow(event),
                      location: event.location,
                    })
                  : t('when', {
                      when: time.eventDay(event.startAt, now),
                      window: time.eventWindow(event),
                    })}
              </span>
            </span>
          </button>
        </h1>

        <div
          ref={noticeSlot}
          className="relative mr-2 hidden min-w-0 flex-1 self-stretch lg:block lg:max-w-md lg:empty:hidden"
        />

        {/* The count opens the breakdown by grade. A button only when there
            is one to open, so a caller that passes nothing keeps plain text. */}
        {onShowBreakdown ? (
          <button
            type="button"
            onClick={onShowBreakdown}
            aria-haspopup="dialog"
            aria-expanded={breakdownOpen}
            className="-m-1.5 shrink-0 rounded-xl p-1.5 text-right leading-none hover:bg-ink-900 active:bg-ink-900"
          >
            {count}
            <span className="sr-only">{tBreakdown('showByGrade')}</span>
          </button>
        ) : (
          <p className="shrink-0 text-right leading-none">{count}</p>
        )}
      </div>

      {genderSum && onShowBreakdown ? (
        <GenderSummary
          sum={genderSum}
          expanded={breakdownOpen}
          onPress={onShowBreakdown}
          holdsLine={holdsGenderLine}
        />
      ) : null}

      {/*
        Only when it is a warning.

        The line above already says which day this is, and "Today" twice says
        nothing new. What is not redundant is the warn-toned version: "Fri 7" up
        there is a date, and checking forty students into last Friday is the
        worst failure this app has, so that one gets a line of its own that no
        tap is needed to see.
      */}
      {holds.day || holds.closed ? (
        <div className="mt-2.5 flex flex-wrap items-center gap-x-2.5 gap-y-1.5">
          {holds.day ? (
            <Badge tone="warn" title={t('notTodayTitle')} className={cn(isToday && 'invisible')}>
              {event.startAt < now ? t('pastGathering') : t('notToday')}
            </Badge>
          ) : null}
          {holds.closed ? (
            <p className={cn('text-xs text-warn-300', open && 'invisible')}>{t('windowClosed')}</p>
          ) : null}
        </div>
      ) : null}

      {menuOpen ? (
        <Modal
          open
          onClose={() => setMenuOpen(false)}
          title={event.title}
          size="sm"
          autoFocusField={false}
        >
          <div className="flex flex-col gap-5 pb-safe">
            {/*
              A phone shows the picker as its own full-screen list, so all this
              needs to be is wide enough to read.
            */}
            <label className="flex flex-col gap-1.5">
              <span className="text-sm font-medium text-ink-300">{t('switchEvent')}</span>
              <select
                value={event.id}
                onChange={(changed) => {
                  setMenuOpen(false);
                  // A demoted option fires the sheet and nothing else; the value
                  // stays the night being worked. See the note at the top.
                  const chosen = locked.find((candidate) => candidate.id === changed.target.value);
                  if (chosen) {
                    onAccessSheetChange(chosen);
                    return;
                  }
                  navigate(`/event/${changed.target.value}`);
                }}
                className="min-h-12 w-full truncate rounded-xl bg-ink-950 px-3 text-base text-ink-100 ring-1 ring-ink-700 focus:outline-none focus:ring-2 focus:ring-brand-400 pointer-fine:min-h-10 pointer-fine:text-sm"
              >
                {own.map((candidate) => (
                  <option key={candidate.id} value={candidate.id}>
                    {time.shortDate(candidate.startAt)} · {candidate.title}
                  </option>
                ))}
                {locked.length > 0 ? (
                  <optgroup label={t('notYoursGroup')}>
                    {locked.map((candidate) => (
                      <option key={candidate.id} value={candidate.id}>
                        🔒 {time.shortDate(candidate.startAt)} · {candidate.title}
                      </option>
                    ))}
                  </optgroup>
                ) : null}
              </select>
            </label>

            <div className="-mx-5 flex flex-col border-y border-ink-800">
              {/*
                The only route a counselor has to who is on this gathering.

                They never reach the Events tab — it is core-team only — so
                without this the volunteer standing next to them at the door
                could not be added by the one person who is allowed to add them.
                It names the sheet it opens, a noun and no verb: the volunteer
                quick-adds visitors most weeks and read "Add" beside a roster as
                "add a child". The count is there because most of the time it is
                information.
              */}
              <button
                type="button"
                onClick={() => {
                  setMenuOpen(false);
                  onAccessSheetChange(event);
                }}
                aria-label={[
                  restricted ? t('whoCount', { count: onGathering }) : t('whoEveryone'),
                  asking ? t('askWaiting') : '',
                ]
                  .filter(Boolean)
                  .join(' ')}
                className={MENU_ROW}
              >
                <span className="flex min-w-0 items-center gap-2">
                  {restricted ? t('whosOnCount', { count: onGathering }) : t('whosOnEveryone')}
                  {asking ? (
                    <span
                      aria-hidden
                      className="inline-block size-2 shrink-0 rounded-full bg-warn-400"
                    />
                  ) : null}
                </span>
                {CHEVRON}
              </button>

              {/* The way back to the chooser. It is a link rather than a "back
                  to now" jump because there is no longer a "now" the app has
                  picked — somebody who is on the wrong night wants the question
                  again, not a second guess at the answer. */}
              <Link to="/" className={cn(MENU_ROW, 'border-t border-ink-800')}>
                {t('change')}
                {CHEVRON}
              </Link>
            </div>
          </div>
        </Modal>
      ) : null}

      <AccessSheet
        open={accessSheet !== null}
        onClose={() => onAccessSheetChange(null)}
        event={accessSheet ?? event}
        now={now}
      />
    </div>
  );
});
