/**
 * The event calendar, read from where the leader is standing.
 *
 * Four bands, and they are shaped differently because they answer different
 * questions rather than because variety is nice.
 *
 *  - **Today** is the hero. If something is on, it is almost certainly what the
 *    screen was opened for, so it gets its icon, its description and a card the
 *    size of a decision.
 *  - **Next seven days** is a glance: rows, one line of detail each. This is
 *    the horizon a Friday is planned to.
 *  - **Later** is everything else the recurrence rules put on the calendar
 *    before the horizon. It is not one of the three bands the redesign asked
 *    for, and it is here anyway, because without it a retreat four weeks out
 *    would simply be missing from the events screen.
 *  - **Past gatherings** is a search. It pages into the ministry's whole
 *    history and carries a head count per row — see `PastGatherings`.
 *
 * Someone has to create next Friday every single week, so that path keeps its
 * shortcut: a quick action per active series materialises the next occurrence
 * and hands it straight to the editor, which makes scheduling two taps instead
 * of a form.
 *
 * Those actions come from `eventSeries` documents, and nothing in the app
 * creates one — `scripts/seed.ts` is the only writer — so an install that was
 * never seeded has none of them. That is survivable here in a way it was not in
 * the event editor, where the same collection fed a picker that was removed for
 * it: this list renders only when it has entries, so an install without series
 * sees no shortcut rather than an empty one. Anything added below that refers to
 * the shortcuts has to hold when there are none — see the empty state.
 *
 * RSVP counts deliberately do not appear on a row. They live in a subcollection
 * this screen does not subscribe to, and a plausible-looking wrong number is
 * worse than no number when it is what a leader is chasing.
 */
import {
  memo,
  useCallback,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { Link } from 'react-router-dom';
import { Badge, Button, EmptyState, EventIcon, SkeletonRows } from '@/components/ui';
import { chainOfPlace } from '@/lib/eventAccess';
import { PageFrame } from '@/components/PageFrame';
import { useAuth, useChurchLeader } from '@/context/authContext';
import { useData } from '@/context/dataContext';
import { useToast } from '@/context/toastContext';
import { EventEditorModal } from '@/features/events/EventEditorModal';
import { EventHeroCard } from '@/features/events/EventHeroCard';
import { AttendanceGridModal } from '@/features/events/AttendanceGridModal';
import { ImportCheckInsModal } from '@/features/events/ImportCheckInsModal';
import { LockedChainGroup } from '@/features/events/LockedChainGroup';
import { partitionBand, type LockedChain } from '@/features/events/lockedChains';
import { NotYoursNotice } from '@/features/events/NotYoursNotice';
import { PastGatherings } from '@/features/events/PastGatherings';
import { useEventSnapshots } from '@/hooks/useEventSnapshots';
import { useNow } from '@/hooks/useNow';
import {
  isCheckInOpen,
  nextSeriesOccurrence,
  startOfDay,
} from '@/lib/time';
import { cn } from '@/lib/cn';
import { isPermissionDenied } from '@/lib/permissionDenied';
import { setEventStatus, type EventDraft } from '@/services/events';
import type { EventSeries, TallyEvent } from '@/types';
import { useTranslations } from 'use-intl';
import { useTimeFormats } from '@/hooks/useTimeFormats';

/** How far "this week" reaches. Seven days is the horizon a Friday plans to. */
const WEEK_DAYS = 7;

interface EditorTarget {
  event: TallyEvent | null;
  defaults?: Partial<EventDraft>;
}

function sameDay(a: Date, b: Date): boolean {
  return startOfDay(a).getTime() === startOfDay(b).getTime();
}

/* -------------------------------------------------------------------------- */
/* Rows                                                                        */
/* -------------------------------------------------------------------------- */

/**
 * One gathering ahead, redrawn only when it changes or the day does.
 *
 * Every minute tick and every dialog opened on this page redrew every row, and
 * "Later" runs to the recurrence horizon. The clock is compared by its day
 * because that is all a row reads off it: today, tomorrow, or a date.
 */
const EventRow = memo(
  function EventRow({
    event,
    now,
    onUncancel,
    uncancelling,
  }: {
    event: TallyEvent;
    now: Date;
    /** Absent for a viewer, who reads that a gathering was cancelled and cannot undo it. */
    onUncancel?: (event: TallyEvent) => void;
    uncancelling: boolean;
  }) {
    const time = useTimeFormats();
    const t = useTranslations('Events');
    const cancelled = event.status === 'cancelled';
    const badges = [
      event.mode === 'oneoff' ? <Badge key="oneoff" tone="brand">{t('badgeOneOff')}</Badge> : null,
      // A Friday gathering on a Saturday reads as a mistake unless it says why.
      event.extra ? <Badge key="extra" tone="brand">{t('badgeExtraDate')}</Badge> : null,
      cancelled ? <Badge key="cancelled" tone="danger">{t('badgeCancelled')}</Badge> : null,
      // Neutral, not `warn`. Amber is the token for something the reader has to
      // act on, and on a page whose subject is which gatherings are blocked it was
      // the only warm mark on the screen — out-shouting the title of the one row
      // that is not blocked. `Check-out` beside it already sets the precedent: a
      // mode a gathering runs in is not a caution.
      event.requiresRsvp ? <Badge key="rsvp" tone="neutral">{t('badgeRsvpOnly')}</Badge> : null,
      event.requiresCheckOut ? (
        <Badge key="checkout" tone="neutral">{t('badgeCheckOut')}</Badge>
      ) : null,
    ].filter(Boolean);

    return (
      // `min-w-0` at every level of the flex chain: a flex item defaults to
      // `min-width: auto`, which refuses to shrink below its content and pushes
      // the whole page sideways when an event has a long location.
      <li className="flex min-w-0 items-stretch gap-2">
        <Link
          to={`/events/${event.id}`}
          className="flex min-h-16 min-w-0 flex-1 items-center gap-3 rounded-xl bg-ink-900 px-3 py-3 ring-1 ring-ink-800 hover:bg-ink-800/40 active:bg-ink-800"
        >
          <EventIcon name={event.icon} size="md" />

          <span className="min-w-0 flex-1">
            <span
              className={cn(
                'block truncate font-semibold',
                cancelled ? 'text-ink-500 line-through' : 'text-ink-100',
              )}
            >
              {event.title}
            </span>

            {/* Five of these rows say "Friday Fellowship" and five say "Sunday
                School", so the date is the only thing that tells them apart — and
                it used to be the quietest mark in the row.

                Allowed to wrap, too. Truncating this line dropped the room off
                every row, at a different point on each one because the dates are
                different widths: a ragged column of ellipses promising a location
                twenty times and delivering it never. The locked heads below wrap
                for the same reason, and there was no reason the rows the reader
                can actually open should keep the recipe rejected next door. */}
            <span className="mt-0.5 block text-xs leading-snug text-ink-400">
              {event.location
                ? t('whenWithLocation', {
                    when: t('when', {
                      day: time.eventDay(event.startAt, now),
                      window: time.eventWindow(event),
                    }),
                    location: event.location,
                  })
                : t('when', {
                    day: time.eventDay(event.startAt, now),
                    window: time.eventWindow(event),
                  })}
            </span>

            {/*
              Only what makes this row different from the sixteen around it.

              Every recurring row carried a grey "Recurring" chip on a line of its
              own — a badge on every row is not information, it is a repeated
              word, and it cost a line of height each while the one genuinely
              different gathering, a retreat with an RSVP list, had to compete
              with sixteen decoys wearing the same chip shape.
            */}
            {badges.length > 0 ? (
              <span className="mt-1.5 flex flex-wrap items-center gap-1">{badges}</span>
            ) : null}
          </span>

          {/* `ink-400`, not `ink-600`. At 2.67:1 against the page this was below
              the floor for a non-text indicator, on the mark that distinguishes a
              row which navigates from a group head which expands in place. */}
          <span aria-hidden="true" className="shrink-0 text-lg text-ink-400">
            ›
          </span>
        </Link>

        {/* Outside the link rather than inside it: nesting a button in an anchor
            makes both targets ambiguous to a thumb and to a screen reader. */}
        {cancelled && onUncancel ? (
          <button
            type="button"
            onClick={() => onUncancel(event)}
            disabled={uncancelling}
            aria-label={t('unCancelAria', { title: event.title })}
            className="min-h-16 shrink-0 rounded-xl bg-ink-800 px-3 text-xs font-semibold text-brand-300 ring-1 ring-ink-700 active:bg-ink-700 disabled:opacity-50"
          >
            {t('unCancel')}
          </button>
        ) : null}
      </li>
    );
  },
  (previous, next) =>
    previous.event === next.event &&
    previous.uncancelling === next.uncancelling &&
    previous.onUncancel === next.onUncancel &&
    sameDay(previous.now, next.now),
);

function RowSection({
  title,
  events,
  now,
  onUncancel,
  uncancelling,
  children,
}: {
  title: string;
  events: readonly TallyEvent[];
  now: Date;
  onUncancel: (event: TallyEvent) => void;
  uncancelling: string | null;
  /** Rendered after the rows, inside the band — the *show more* control. */
  children?: ReactNode;
}) {
  const { canOn, canWork } = useData();
  const { own, locked } = partitionBand(events, canWork, 'asc');

  // No rows is not nothing to say. "Later" asks before it lists past the
  // horizon, and the control it asks with is this band's child — so a retreat
  // past the horizon with nothing nearer has a control and no row, and a band
  // that returned null for having no rows took the only way to it off the
  // screen, and told the reader nothing was scheduled.
  if (events.length === 0 && !children) return null;

  return (
    <section aria-labelledby={`events-${title.replace(/\s+/g, '-').toLowerCase()}`}>
      <h2
        id={`events-${title.replace(/\s+/g, '-').toLowerCase()}`}
        className="pb-2 text-xs font-bold uppercase tracking-wider text-ink-400"
      >
        {title}
      </h2>
      <ul className="flex flex-col gap-2">
        {own.map((event) => (
          <EventRow
            key={event.id}
            event={event}
            now={now}
            onUncancel={canOn(event, 'core') ? onUncancel : undefined}
            uncancelling={uncancelling === event.id}
          />
        ))}
      </ul>

      <LockedBlock chains={locked} dividing={own.length > 0} />

      {children}
    </section>
  );
}

/**
 * The demoted half of a band: everybody else's gatherings, one group per chain.
 *
 * The rule above it is the demotion boundary and only draws when there is
 * something to demote it *from* — a hairline under nothing is a hairline about
 * nothing, and this page allows the mark exactly one meaning.
 */
function LockedBlock({ chains, dividing }: { chains: readonly LockedChain[]; dividing: boolean }) {
  if (chains.length === 0) return null;

  return (
    <ul className={cn('flex flex-col gap-2', dividing && 'mt-2 border-t border-ink-800 pt-2')}>
      {chains.map((chain) => (
        <LockedChainGroup
          key={chain.key}
          chain={chain}
          lead="next"
          // When a band is entirely somebody else's, the group *is* the band, and
          // a reader looking at an apparently empty week needs to see what is
          // actually on it. `LockedGatherings` makes the same call.
          defaultOpen={!dividing && chains.length === 1}
        />
      ))}
    </ul>
  );
}

/* -------------------------------------------------------------------------- */
/* Today                                                                       */
/* -------------------------------------------------------------------------- */

function Today({ events, now }: { events: readonly TallyEvent[]; now: Date }) {
  const t = useTranslations('Events');
  const { canWork } = useData();
  const { own, locked } = useMemo(
    () => partitionBand(events, canWork, 'asc'),
    [events, canWork],
  );
  // Head counts, but only for the gatherings that have finished. See the note
  // on `present` in `EventHeroCard`.
  const finished = useMemo(
    () => events.filter((event) => event.checkInClosesAt < now),
    [events, now],
  );
  /*
   * Narrowed to the gatherings this counselor may actually work, before the
   * read rather than after.
   *
   * Not an optimisation. `fetchAttendanceByEvent` tolerates a refusal per
   * event, but a refusal is still a round trip and still a console error on a
   * screen that has nothing to say about it — and asking at all for a register
   * the reader cannot have is asking a question whose answer would be
   * misleading if it arrived.
   */
  const workable = useMemo(() => finished.filter(canWork), [finished, canWork]);
  const { snapshots } = useEventSnapshots(workable);
  const present = useMemo(
    () => new Map(snapshots.map((s) => [s.event.id, s.presentStudentIds.size])),
    [snapshots],
  );

  if (events.length === 0) return null;

  return (
    <section aria-labelledby="events-today">
      <h2
        id="events-today"
        className="pb-2 text-xs font-bold uppercase tracking-wider text-ink-400"
      >
        {t('today')}
      </h2>
      {/*
        A card is the size of a decision, and there is no decision behind a wall.

        A gathering the reader is not on used to render here as a full hero card
        — icon, description, and a full-width brand-blue "Open this gathering"
        that led to a page refusing them. It was the loudest object on the screen
        promising the one thing the screen could not do. `ChooseEvent` already
        makes this partition on the counselor's side; this is the same call on
        the other screen that renders these cards.

        The order is untouched. Round 1 of the refinement asked whether Today
        should re-sort by ownership and the answer was no: what is *visible* in a
        band stays in date order, and the demoted block is a separate container
        below a rule.

        Two abreast once there are two, and only then.

        A hero card is ~232px tall and the Upcoming column is ~480px wide on a
        1280px laptop, so two gatherings on one night cost 490px of column
        before anything else — and what they push under the fold is "Next in
        each series", the two-tap shortcut for the thing somebody has to do
        every single week (see the note at the top of this file). Side by side
        they cost one card's height and the shortcut stays on screen.

        `xl:` rather than `lg:`, because the column is only wide enough for two
        cards abreast once the window is: at `lg` the same grid gives two 230px
        cards whose titles wrap mid-word.

        And only from two cards up. One card in a two-column grid is a hero
        occupying half a column with a hole beside it; a single gathering is one
        answer and takes the whole width, which is what the stack already does.
      */}
      <div
        className={cn(
          'flex flex-col gap-3',
          own.length > 1 && 'xl:grid xl:grid-cols-2 xl:gap-3',
        )}
      >
        {own.map((event) => (
          <EventHeroCard
            key={event.id}
            event={event}
            now={now}
            present={present.get(event.id)}
            to={`/events/${event.id}`}
            cta={t('openThisGathering')}
            density="compact"
          />
        ))}
      </div>

      <LockedBlock chains={locked} dividing={own.length > 0} />
    </section>
  );
}

/* -------------------------------------------------------------------------- */
/* Quick actions                                                               */
/* -------------------------------------------------------------------------- */

function QuickAction({
  series,
  now,
  existing,
  onSchedule,
}: {
  series: EventSeries;
  now: Date;
  existing: TallyEvent | null;
  onSchedule: (series: EventSeries) => void;
}) {
  const time = useTimeFormats();
  const t = useTranslations('Events');
  const occurrence = nextSeriesOccurrence(series, now);
  const when = t('when', {
    day: time.eventDay(occurrence.startAt, now),
    window: time.eventWindow(occurrence),
  });

  if (existing) {
    return (
      <li>
        <Link
          to={`/events/${existing.id}`}
          className="flex min-h-14 items-center gap-3 rounded-xl bg-ink-900 px-4 py-2 ring-1 ring-ink-800 active:bg-ink-800"
        >
          <span aria-hidden="true" className="text-present-400">
            ✓
          </span>
          <span className="min-w-0 flex-1">
            <span className="block truncate text-sm font-semibold text-ink-300">
              {t('isScheduled', { title: series.title })}
            </span>
            <span className="block truncate text-xs text-ink-500">{when}</span>
          </span>
        </Link>
      </li>
    );
  }

  return (
    <li>
      <button
        type="button"
        onClick={() => onSchedule(series)}
        className="flex min-h-14 w-full items-center gap-3 rounded-xl bg-brand-500/10 px-4 py-2 text-left ring-1 ring-brand-500/30 active:bg-brand-500/20"
      >
        <span aria-hidden="true" className="text-lg leading-none text-brand-300">
          +
        </span>
        <span className="min-w-0 flex-1">
          <span className="block truncate text-sm font-semibold text-brand-200">
            {t('scheduleNext', { title: series.title })}
          </span>
          <span className="block truncate text-xs text-ink-400">{when}</span>
        </span>
      </button>
    </li>
  );
}

/* -------------------------------------------------------------------------- */

export function EventsPage() {
  const tCommon = useTranslations('Common');
  const tErrors = useTranslations('Errors');
  const t = useTranslations('Events');
  const { events, series, loading, canOn, streamErrors } = useData();
  // A calendar that could not be read is not an empty one.
  const calendarUnread = streamErrors?.events !== undefined;
  const { user } = useAuth();
  /*
   * A viewer reads the calendar — tonight, the week, what was held — and makes
   * none of it: no new event, no import, no next Friday scheduled, nothing
   * un-cancelled. Export stays, because a file changes nothing.
   */
  const { profile } = useAuth();
  const churchLeader = useChurchLeader();
  // Anywhere but on one event by name, which is nowhere to put a new one.
  const makesEvents =
    churchLeader || (profile?.memberOf.core ?? []).some((place) => chainOfPlace(place) === null);
  const { show } = useToast();
  const now = useNow(60_000);

  const [editor, setEditor] = useState<EditorTarget | null>(null);
  /*
   * The editor waits for its first press. It is the longest form in the app and
   * a shut one drew all of it — on arrival, on every minute tick, and for
   * viewers, who can never open it. Kept once it has been up, so a save still
   * in flight behind a closed dialog keeps the state that says so.
   */
  const editorWanted = useRef(false);
  if (editor !== null) editorWanted.current = true;
  const [importing, setImporting] = useState(false);
  const [gridOpen, setGridOpen] = useState(false);
  const [uncancelling, setUncancelling] = useState<string | null>(null);

  /*
   * How far "Later" reaches before it asks.
   *
   * The recurrence rules project months ahead, so "Later" was an unbounded
   * list — sixteen rows and growing, alternating between two series, and the
   * single thing setting the page's height. On a phone it put the past half six
   * flicks away; on a laptop it made the two columns wildly different lengths,
   * so the page collapsed back into one column with the other half blank. A
   * month boundary rather than a row count, so it stays honest as the calendar
   * fills.
   */
  const [allLater, setAllLater] = useState(false);

  const { dayStart, today, thisWeek, later, laterHidden } = useMemo(() => {
    /*
     * The day boundary, not the current instant.
     *
     * A gathering that finished at four this afternoon is still today's, and a
     * leader looking at it at six should find it at the top of the screen
     * rather than in the history. `PastGatherings` reads back from the same
     * boundary, so nothing appears twice and nothing falls between them.
     */
    const dayStart = startOfDay(now);
    // The next midnight, not twenty-four hours on: across a clock change the
    // two differ by an hour, and a gathering in the last hour of the day the
    // clocks go back is still today's.
    const dayEnd = new Date(dayStart);
    dayEnd.setDate(dayEnd.getDate() + 1);
    /*
     * Inclusive of day seven, and that off-by-one was worth a finding of its own.
     *
     * The band is called "next seven days" and it excluded the seventh, so on a
     * Friday the following Friday fell into "Later". A leader whose weekly
     * question is *is next Friday on the calendar* read a band that named their
     * gathering's own weekday, did not contain it, and looked complete.
     */
    const weekEnd = new Date(dayStart);
    weekEnd.setDate(weekEnd.getDate() + WEEK_DAYS + 1);

    const byStart = (a: TallyEvent, b: TallyEvent) => a.startAt.getTime() - b.startAt.getTime();
    const between = (from: Date, to: Date | null) =>
      events
        .filter((event) => event.startAt >= from && (to === null || event.startAt < to))
        .sort(byStart);

    // The end of the month after this one: "the rest of this month and next".
    const horizon = new Date(dayStart.getFullYear(), dayStart.getMonth() + 2, 1);

    const everythingLater = between(weekEnd, null);
    const nearLater = allLater
      ? everythingLater
      : everythingLater.filter((event) => event.startAt < horizon);

    // A gathering that began before midnight and is still open — a lock-in at
    // half past twelve, a retreat on its Saturday — is today's, whatever day
    // it started on. By the calendar it is history, and the history reads
    // back from the same boundary, so without this it was filed there.
    const running = events
      .filter((event) => event.startAt < dayStart && isCheckInOpen(event, now))
      .sort(byStart);

    return {
      dayStart,
      today: [...running, ...between(dayStart, dayEnd)],
      thisWeek: between(dayEnd, weekEnd),
      later: nearLater,
      laterHidden: everythingLater.length - nearLater.length,
    };
  }, [events, now, allLater]);

  /*
   * Only the series this reader may actually write to.
   *
   * `events: create` is gated on `onChain`, so "Schedule next Friday Fellowship"
   * on a chain somebody is not on opens a pre-filled editor, takes a title, a
   * room, two dates and a recurrence rule, and is refused at save. It is the
   * most-repeated act on this page and it was a trap — the shortcut goes where
   * the write can go. Nothing disappears from the calendar by this: every Friday
   * is still listed below. It is the affordance that narrows, not the record.
   */
  const quickActions = useMemo(
    () =>
      series
        .filter((candidate) => candidate.active)
        .filter((candidate) =>
          canOn({ id: candidate.id, seriesId: candidate.id, recurrenceRootId: null }, 'viewer'),
        )
        .map((candidate) => {
          const occurrence = nextSeriesOccurrence(candidate, now);
          const existing =
            events.find(
              (event) =>
                event.seriesId === candidate.id &&
                event.status !== 'cancelled' &&
                sameDay(event.startAt, occurrence.startAt),
            ) ?? null;
          return { series: candidate, existing };
        })
        // Somebody who only looks keeps the "already scheduled" rows, which are
        // links, and loses the "schedule next" ones, which are writes.
        .filter(
          ({ series: { id }, existing }) =>
            existing !== null || canOn({ id, seriesId: id, recurrenceRootId: null }, 'core'),
        ),
    [series, events, now, canOn],
  );

  const handleSchedule = (candidate: EventSeries) => {
    const occurrence = nextSeriesOccurrence(candidate, now);
    setEditor({
      event: null,
      defaults: {
        title: candidate.title,
        mode: 'recurring',
        seriesId: candidate.id,
        // A series is a weekly slot by definition, so the editor opens on
        // "Weekly on Friday" already filled in rather than on a blank pattern
        // the leader would have to restate.
        recurrence: {
          frequency: 'weekly',
          interval: 1,
          weekdays: [candidate.dayOfWeek],
          monthlyMode: 'dayOfMonth',
          until: null,
          count: null,
        },
        ...occurrence,
      },
    });
  };

  const handleUncancel = async (event: TallyEvent) => {
    if (!user) return;
    setUncancelling(event.id);
    try {
      await setEventStatus(event.id, 'scheduled', user.uid);
      show(t('backOn', { title: event.title }), { tone: 'success' });
    } catch (cause) {
      show(isPermissionDenied(cause) ? tErrors('changeRefused') : t('unCancelFailed'), {
        tone: 'error',
      });
    } finally {
      setUncancelling(null);
    }
  };

  // One function for as long as the page is up, calling whatever the latest
  // render made. A fresh one per render would redraw every row it is handed to.
  const latestUncancel = useRef(handleUncancel);
  useLayoutEffect(() => {
    latestUncancel.current = handleUncancel;
  });
  const uncancel = useCallback((target: TallyEvent) => void latestUncancel.current(target), []);

  if (loading && events.length === 0) {
    return (
      <div className="mx-auto max-w-3xl px-4 py-4">
        <SkeletonRows count={4} />
      </div>
    );
  }

  // Something behind the "Later" control is still something scheduled.
  const nothingAhead =
    today.length === 0 && thisWeek.length === 0 && later.length === 0 && laterHidden === 0;

  return (
    <PageFrame gap="lg" className="pb-8">
      <header className="flex items-center justify-between gap-3">
        <h1 className="text-xl font-bold text-ink-50">{t('title')}</h1>
        <div className="flex items-center gap-2">
          {/* Same weight as Import, and for the same reason: a grid is
              something a leader builds at the end of a term, not weekly. */}
          <Button variant="secondary" onClick={() => setGridOpen(true)}>
            {t('export')}
          </Button>
          {/* Quieter than "New event" on purpose: importing history happens a
              handful of times in an install's life, scheduling happens weekly. */}
          {churchLeader ? (
            <Button variant="secondary" onClick={() => setImporting(true)}>
              {t('import')}
            </Button>
          ) : null}
          {makesEvents ? (
            <Button onClick={() => setEditor({ event: null })}>{t('newEvent')}</Button>
          ) : null}
        </div>
      </header>

      {/*
        Said once, above both columns, instead of on every row that is not
        theirs. See `NotYoursNotice` — it renders nothing at all in the ordinary
        case, which is a ministry that has never restricted anything.
      */}
      <NotYoursNotice events={events} />

      {/*
        Ahead on the left, behind on the right — side by side where there is a
        pointer, stacked where there is a thumb.

        The half of this page that gets hunted through was the half that was
        furthest away: "find the Friday from three weeks ago" meant scrolling
        past a hero card for the gathering happening right now and then past
        sixteen future occurrences, about 2,500px, before the first past night
        appeared. Ten of them are on the fold now, beside the whole of what is
        coming. The phone keeps the original order, because there is only one
        column there and the calendar reads forwards.
      */}
      <div className="flex flex-col gap-8 lg:grid lg:grid-cols-2 lg:gap-8">
        <section aria-labelledby="events-upcoming" className="flex min-w-0 flex-col">
          {/* Three ranks, three treatments. The two halves of the calendar are
              the loudest, the groups inside them a step down, the month
              captions inside those a step down again. "Past gatherings" owned
              half the page and was set like a group inside the other half.

              The heading is the section's first child with its own padding,
              rather than a negative margin cancelling the parent's gap — the
              shape `PastGatherings` already had, so both halves of the page are
              built the same way and the next person to add a band does not have
              to know about a hack. */}
          <h2 id="events-upcoming" className="pb-3 text-lg font-bold text-ink-50">
            {t('upcoming')}
          </h2>

          <div className="flex flex-col gap-8">
          <Today events={today} now={now} />

          {/*
            Below tonight, not above it.

            This is the maintenance shortcut — schedule next Friday — and it sat
            first on the page wearing the loudest heading on it, so the card you
            touch when you notice something is missing outranked the gathering
            that is on tonight. Its rows already read "✓ … is scheduled" or
            "+ Schedule next …", so the explainer under the title was forty
            pixels restating them.
          */}
          {quickActions.length > 0 ? (
            <section aria-labelledby="events-series">
              <h3
                id="events-series"
                className="pb-2 text-xs font-bold uppercase tracking-wider text-ink-400"
              >
                {t('nextInEachSeries')}
              </h3>
              <ul className="flex flex-col gap-2">
                {quickActions.map(({ series: candidate, existing }) => (
                  <QuickAction
                    key={candidate.id}
                    series={candidate}
                    now={now}
                    existing={existing}
                    onSchedule={handleSchedule}
                  />
                ))}
              </ul>
            </section>
          ) : null}

          {nothingAhead ? (
            <EmptyState
              icon="🗓"
              title={calendarUnread ? tErrors('calendarUnreadTitle') : t('emptyTitle')}
              // The empty state has to point somewhere real, and the quick
              // actions above it are not always there: they come from
              // `eventSeries` documents, which only a seeded database has. An
              // install with none was being told to use a shortcut that was not
              // on the screen, on the one screen where nothing else was either.
              description={
                calendarUnread
                  ? tErrors('calendarUnreadBody')
                  : !makesEvents
                    ? undefined
                    : quickActions.length > 0
                      ? t('emptyBodyQuick')
                      : t('emptyBody')
              }
            />
          ) : null}

          <RowSection
            title={t('nextSevenDays')}
            events={thisWeek}
            now={now}
            onUncancel={uncancel}
            uncancelling={uncancelling}
          />
          <RowSection
            title={tCommon('later')}
            events={later}
            now={now}
            onUncancel={uncancel}
            uncancelling={uncancelling}
          >
            {/* Inside the band it extends, at row distance from it — the same
                idiom `PastGatherings` uses at the other end of the calendar, so
                both ends of the page ask the same way. As a sibling of the bands
                it inherited their 32px separation and read as a fourth,
                unlabelled band rather than as the foot of this one. */}
            {laterHidden > 0 ? (
              <button
                type="button"
                onClick={() => setAllLater(true)}
                className="mt-2 min-h-12 w-full rounded-xl bg-ink-900 text-sm font-semibold text-ink-300 ring-1 ring-ink-800 hover:bg-ink-800/40 active:bg-ink-800 pointer-fine:min-h-9"
              >
                {t('showLater', { count: laterHidden })}
              </button>
            ) : null}
          </RowSection>
          </div>
        </section>

        {/*
          The gutter, stated.

          The two columns are a forward projection and a paged history and will
          never be the same length, so the answer was not to equalise them but to
          draw the boundary that was missing. `lg:items-start` is gone from the
          grid so the rule runs the height of the taller column.

          That rule is also why this wrapper is not itself the sticky thing.
          A grid item stretches to the row's height, which is what draws the
          hairline all the way down; `position: sticky` on a box that is already
          as tall as its container has nowhere to travel, and `lg:self-start`
          would buy the travel back by cutting the rule short. So the stretched
          wrapper keeps the rule and the *inner* block sticks inside it.

          The wrapper is never empty, either: `PastGatherings` states its own
          first run rather than returning null, so a ministry with no history
          gets a sentence beside the rule instead of a full-height hairline
          drawn down the side of nothing. See the note on `empty` there.
        */}
        <div className="flex min-w-0 flex-col lg:border-l lg:border-ink-800 lg:pl-8">
          {/*
            Above `lg` the history stays put while the future scrolls past it.

            The left column runs to the recurrence horizon and the right one is
            a history that ends, so the short one used to leave ~512px of a
            1280px window — 42% of the screen, full height — blank while eight
            future rows were still on the other side of the rule. Sticky, the
            history is on screen for the whole of that scroll, which is the
            column somebody is cross-referencing *against* the future when they
            ask "did we already do this last month".

            With its own overflow, because a paged list is not guaranteed to be
            the shorter column: past the second or third page it outgrows the
            viewport, and a sticky box taller than the screen has a bottom
            nobody can ever reach. `100dvh` less the frame's own `lg:py-6` at
            each end, so it lines up with the page rather than bleeding off it.
          */}
          <div className="lg:sticky lg:top-6 lg:max-h-[calc(100dvh_-_3rem)] lg:overflow-y-auto">
            <PastGatherings before={dayStart} />
          </div>
        </div>
      </div>

      {editorWanted.current ? (
        <EventEditorModal
          open={editor !== null}
          onClose={() => setEditor(null)}
          event={editor?.event ?? null}
          defaults={editor?.defaults}
        />
      ) : null}

      <ImportCheckInsModal open={importing} onClose={() => setImporting(false)} />

      <AttendanceGridModal open={gridOpen} onClose={() => setGridOpen(false)} />
    </PageFrame>
  );
}
