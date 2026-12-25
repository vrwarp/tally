/**
 * "Which gathering are you at?" — the first screen of the check-in tab.
 *
 * Tally used to answer this itself, from the clock, and open straight into the
 * roster. That was one fewer tap and one more way to be wrong: on a night with
 * two things on, or a gathering running late, or a phone whose clock had
 * drifted, the app made a confident silent choice and a counselor could tap
 * forty students into it before noticing. Now it asks. The cards are large
 * because the answer is the whole job of the screen, and because the person
 * answering is holding the phone one-handed with a queue in front of them.
 *
 * Today, plus whatever is open. The gathering somebody is standing at is nearly
 * always on today, and a list that also offered next month would be a calendar —
 * which is what the Events tab is for. The exception is the night that runs past
 * midnight: a window still open outranks the calendar day it opened on.
 *
 * The one exception is the tail at the bottom. Taking the register for a
 * Friday somebody forgot is a real job, and the Events tab is core-team only,
 * so a counselor would otherwise have no route to it at all.
 */
import { useMemo } from 'react';
import { Link } from 'react-router-dom';
import { PageFrame } from '@/components/PageFrame';
import { EmptyState } from '@/components/ui';
import { useAuth, useCanSee, useReadOnly } from '@/context/authContext';
import { EventHeroCard } from '@/features/events/EventHeroCard';
import { LockedGatherings } from '@/features/events/LockedGatherings';
import { PastEventRow } from '@/features/events/PastGatherings';
import { useEventSnapshots } from '@/hooks/useEventSnapshots';
import { useData } from '@/context/dataContext';
import { usePastEvents, type PastEventsResult } from '@/hooks/usePastEvents';
import { isCheckInOpen, startOfDay } from '@/lib/time';
import { cn } from '@/lib/cn';
import type { TallyEvent } from '@/types';
import { useTranslations } from 'use-intl';

/**
 * How many finished gatherings the catch-up tail offers.
 *
 * Deliberately short. This is an escape hatch, not the history — the full
 * paging list lives on the Events tab. Five reaches back over a fortnight of a
 * twice-weekly ministry, which covers "last Friday" and the one before it.
 */
const CATCH_UP = 5;

export interface ChooseEventProps {
  /** The projected calendar: last month plus everything ahead. */
  events: readonly TallyEvent[];
  now: Date;
}

/* -------------------------------------------------------------------------- */

function CatchUp({ past, now }: { past: PastEventsResult; now: Date }) {
  const t = useTranslations('ChooseEvent');
  const { events, loading } = past;
  const { canWork } = useData();
  const readOnly = useReadOnly();

  /*
   * "Before midnight" and "finished" are not the same thing.
   *
   * This list reads back from the start of today, so a gathering that began
   * last night and is still open for check-in comes back in it — and it is
   * already up top as the one happening now. Catching up is for gatherings
   * nobody can still be standing at.
   *
   * Narrowed before the head counts are read rather than after, so a gathering
   * that is not going to be shown is not paid for either.
   */
  const finished = useMemo(
    () => events.filter((event) => !isCheckInOpen(event, now)),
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

  const counts = useMemo(
    () => new Map(snapshots.map((s) => [s.event.id, s.presentStudentIds.size])),
    [snapshots],
  );

  if (loading && finished.length === 0) return null;
  if (finished.length === 0) return null;

  return (
    <section aria-labelledby="catch-up">
      <h2
        id="catch-up"
        className="pb-1 text-xs font-bold uppercase tracking-wider text-ink-400"
      >
        {t('catchUpTitle')}
      </h2>
      <p className="pb-2 text-xs text-ink-500">
        {/* The catch-up is an errand for somebody at a door. For a viewer the
            same rows are just the recent registers, and saying "add them now"
            asks for the one thing they cannot do. */}
        {readOnly ? t('catchUpBodyViewer') : t('catchUpBody')}
      </p>
      <ul className="flex flex-col gap-2">
        {finished.map((event) => (
          <PastEventRow
            key={event.id}
            event={event}
            count={counts.get(event.id)}
            locked={!canWork(event)}
          />
        ))}
      </ul>
    </section>
  );
}

/* -------------------------------------------------------------------------- */

/**
 * What to do first, for whoever set Tally up.
 *
 * "Go to events" was the only way on from here, and three of the four things a
 * new ministry needs are not there — two of them are behind the account menu.
 * It goes once the first gathering is on the calendar, because from then on
 * this screen has its real job to do.
 */
function GettingStarted({ rosterEmpty }: { rosterEmpty: boolean }) {
  const t = useTranslations('ChooseEvent');
  const steps = [
    { to: '/events', label: t('startGathering') },
    ...(rosterEmpty ? [{ to: '/students', label: t('startStudents') }] : []),
    { to: '/team', label: t('startTeam') },
    { to: '/pair-kiosk', label: t('startKiosk') },
  ];

  return (
    <div>
      <EmptyState
        className="pb-4 pt-8"
        icon="🗓"
        title={t('emptyTitle')}
        description={t('startBody')}
      />
      <ul aria-label={t('startAria')} className="mx-auto flex max-w-sm flex-col gap-2">
        {steps.map((step) => (
          <li key={step.to}>
            <Link
              to={step.to}
              className="flex min-h-12 items-center justify-between gap-3 rounded-xl bg-ink-900 px-4 text-sm font-semibold text-ink-100 ring-1 ring-ink-800 hover:bg-ink-800"
            >
              {step.label}
              <span aria-hidden className="text-ink-500">
                ›
              </span>
            </Link>
          </li>
        ))}
      </ul>
    </div>
  );
}

export function ChooseEvent({ events, now }: ChooseEventProps) {
  const t = useTranslations('ChooseEvent');
  const canSee = useCanSee();
  const tErrors = useTranslations('Errors');
  const readOnly = useReadOnly();
  const { can } = useAuth();
  const { canWork, streamErrors, students } = useData();
  // A refused calendar arrives as an empty one, and "Nothing on today" over it
  // sends a volunteer home from a gathering that is happening behind the door.
  const calendarUnread = streamErrors?.events !== undefined;

  const { dayStart, today } = useMemo(() => {
    /*
     * The day boundary, not the current instant.
     *
     * A gathering that finished at four this afternoon is still today's, and a
     * counselor catching up at teatime should find it here rather than in the
     * tail below. The catch-up list reads back from the same boundary, so
     * nothing appears twice.
     *
     * Open beats the boundary, though. A lock-in that started at eleven and is
     * still going at half past midnight is on *yesterday* by the calendar, and
     * the counselor holding the door is checking people into it right now — so
     * a window that is open puts a gathering here whichever day it began on.
     * Without that, the one screen whose whole job is to open a gathering was
     * the one screen that could not see it.
     */
    const dayStart = startOfDay(now);
    // The next midnight, not twenty-four hours on: the day the clocks go back
    // is twenty-five, and a gathering in its last hour is still today's.
    const dayEnd = new Date(dayStart);
    dayEnd.setDate(dayEnd.getDate() + 1);

    return {
      dayStart,
      today: events
        .filter(
          (event) =>
            (event.startAt >= dayStart && event.startAt < dayEnd) || isCheckInOpen(event, now),
        )
        // Whatever is open right now goes to the top: on a Sunday with a class
        // at half nine and a lunch at one, the one happening is the one being
        // reached for.
        .sort((a, b) => {
          const open = Number(isCheckInOpen(b, now)) - Number(isCheckInOpen(a, now));
          return open !== 0 ? open : a.startAt.getTime() - b.startAt.getTime();
        }),
    };
  }, [events, now]);

  const past = usePastEvents(dayStart, CATCH_UP);

  /*
   * The first evening of an install: nothing ahead, and history answered and
   * had nothing in it either. Both, because a ministry back from a long summer
   * has an empty calendar and does not need telling how to begin — and only
   * for somebody who may do what the steps ask.
   */
  const brandNew =
    can('core') &&
    !calendarUnread &&
    events.length === 0 &&
    !past.loading &&
    past.error === null &&
    past.events.length === 0;

  /*
   * Yours, and everybody else's.
   *
   * The partition is the whole feature. What was one list of hero cards is now
   * the counselor's own gatherings — unchanged, still hero cards, still the
   * answer to the question the screen asks — and, below a divider, the ones
   * they are not on, demoted rather than hidden. See `LockedGatherings` for why
   * hiding them would be the worse bug.
   */
  const { mine, locked } = useMemo(
    () => ({
      mine: today.filter(canWork),
      locked: today.filter((event) => !canWork(event)),
    }),
    [today, canWork],
  );

  return (
    /*
     * Same frame, and the same width as the roster it leads to — these two are
     * one tab and must not move under a counselor who taps from one to the
     * other, which is what the shared band is for.
     *
     * At `lg` it becomes two columns. This screen was a phone screen at laptop
     * size: one 714px column of 219px hero cards, one per row, of which about
     * three fitted on a 1440×900 window with the catch-up tail below the fold.
     * A leader who has to scroll to compare tonight's gatherings is a leader
     * who picks the wrong one, and this screen exists to make that impossible.
     * So the cards go two to a row and the two demoted sections — the
     * gatherings that are not this counselor's, and the nights nobody took the
     * register for — sit beside them rather than under them.
     *
     * `contents` on the two wrappers keeps the phone exactly as it was: below
     * `lg` they are not boxes at all, so their children are the frame's own
     * children again and a section that renders nothing still costs no gap.
     */
    <PageFrame gap="lg" className="pb-8 lg:flex-row lg:items-start lg:gap-8">
      <div className="contents lg:flex lg:min-w-0 lg:flex-1 lg:flex-col lg:gap-8">
        {mine.length > 0 ? (
          <section aria-labelledby="choose-heading">
            <h1 id="choose-heading" className="pb-1 text-xl font-bold text-ink-50">
              {mine.length === 1 ? t('headingOne') : t('headingMany')}
            </h1>
            <p className="pb-3 text-sm text-ink-500">
              {mine.length === 1
                ? t('descriptionOne')
                : t('descriptionMany')}
            </p>

            {/* Two to a row once there are two. A lone card keeps the column —
                "On today" is a one-answer question and half a band of empty
                beside the only answer would read as a second card missing. */}
            <div className={cn('flex flex-col gap-3', mine.length > 1 && 'lg:grid lg:grid-cols-2')}>
              {mine.map((event) => (
                <EventHeroCard
                  key={event.id}
                  event={event}
                  now={now}
                  to={`/event/${event.id}`}
                  cta={
                    // A viewer opens the same roster, and ticks nobody in on it.
                    readOnly
                      ? t('ctaOpenRegister')
                      : isCheckInOpen(event, now)
                        ? t('ctaStart')
                        : t('ctaTakeAttendance')
                  }
                />
              ))}
            </div>
          </section>
        ) : calendarUnread && locked.length === 0 ? (
          <EmptyState
            className="py-8"
            icon="🗓"
            title={tErrors('calendarUnreadTitle')}
            description={tErrors('calendarUnreadBody')}
          />
        ) : brandNew ? (
          <GettingStarted rosterEmpty={students.length === 0} />
        ) : (
          <EmptyState
            className="py-8"
            icon={locked.length > 0 ? '🔒' : '🗓'}
            /*
             * "Nothing you're on" is a different sentence from "nothing on", and
             * the difference is the difference between an app that is empty and
             * one that is refusing. A counselor who reads the first goes and asks
             * somebody; one who reads the second concludes Tally is broken.
             */
            title={locked.length > 0 ? t('emptyLockedTitle') : t('emptyTitle')}
            description={
              locked.length > 0
                ? t('emptyLockedBody', { count: locked.length })
                : canSee('core')
                  ? t('emptyCoreBody')
                  : t('emptyBody')
            }
            action={
              canSee('core') ? (
                <Link
                  to="/events"
                  className="inline-flex min-h-11 items-center rounded-xl bg-ink-800 px-4 text-sm font-semibold text-ink-100 ring-1 ring-ink-700 hover:bg-ink-700"
                >
                  {t('goToEvents')}
                </Link>
              ) : undefined
            }
          />
        )}
      </div>

      {/* The column the answer is *not* in. Both of these are escape hatches —
          "you have not been added to that one", "nobody took the register on
          Friday" — and beside the cards they stay one glance away without ever
          competing with them, which is the same demotion they had when they
          were underneath. */}
      <div className="contents lg:flex lg:w-96 lg:shrink-0 lg:flex-col lg:gap-8">
        <LockedGatherings events={locked} hasOwn={mine.length > 0} />

        <CatchUp past={past} now={now} />
      </div>
    </PageFrame>
  );
}
