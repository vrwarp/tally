/**
 * Said once, at the top, instead of thirty-one times down the margin.
 *
 * A core member who has not been added to the weekly gatherings sees the whole
 * calendar and can work almost none of it, and the first version of this screen
 * told them so one row at a time: a padlock and the words *not yours*, eleven
 * pixels high, at the right-hand edge of every past row. Fourteen copies of a
 * sentence that never varies is not information, it is texture — and the word it
 * used was about possession when the fact is about permission and the fix is a
 * person.
 *
 * So the state is a property of the page and lives here, and the rows below
 * carry only what differs. Three things had to be true of it:
 *
 *  - **It names the chains.** "Some gatherings are hidden" is the sentence that
 *    makes somebody think the app is broken.
 *  - **It names people, per chain.** `approvers()` keys on `chainKey` precisely
 *    because two chains in one ministry routinely have two different sets of
 *    people on them; one pair for the whole page is half an answer aimed at
 *    somebody who cannot help, with no way to tell which half.
 *  - **The names are the bright half.** The chain labels are a lookup key and
 *    the headline has just said both of them; the person who can let you in
 *    exists nowhere else on the screen.
 *
 * It does not dismiss. The fact is permanent for as long as it is true, and the
 * day somebody adds this reader to Friday, the notice disappearing is the signal.
 */
import { useMemo } from 'react';
import { useAuth } from '@/context/authContext';
import { useData } from '@/context/dataContext';
import { approvers, approversFallback, rankApprovers } from '@/features/events/approvers';
import { useTeam } from '@/features/events/useTeam';
import { chainKey } from '@/lib/materialize';
import type { TallyEvent } from '@/types';
import { useLocale, useTranslations } from 'use-intl';

export interface NotYoursNoticeProps {
  /**
   * Everything on the calendar this screen can see. The notice narrows it
   * itself rather than taking a list of chains, because the question it answers
   * — *which gatherings on this page are not mine* — is about what is drawn.
   */
  events: readonly TallyEvent[];
}

/**
 * "Friday Fellowship or Sunday School", "A, B or C".
 *
 * A *disjunction* — these are alternatives, not a list of things all true —
 * which `Intl.ListFormat` spells differently per language and, in English,
 * differently from the "and" everywhere else in the app.
 */
function join(locale: string, names: readonly string[]): string {
  if (names.length <= 1) return names[0] ?? '';
  return new Intl.ListFormat(locale, { type: 'disjunction' }).format(names);
}

export function NotYoursNotice({ events }: NotYoursNoticeProps) {
  const t = useTranslations('Events');
  const locale = useLocale();
  const { access, canWork } = useData();
  const { can } = useAuth();

  /*
   * One entry per restricted chain on the calendar, in the order they were met.
   *
   * Over the events rather than over `access`, deliberately: an access document
   * survives its chain, and naming a gathering that is not on this page would be
   * an answer to a question nobody asked.
   */
  const chains = useMemo(() => {
    const seen = new Map<string, TallyEvent>();
    for (const event of events) {
      const key = chainKey(event);
      if (!seen.has(key) && !canWork(event)) seen.set(key, event);
    }
    return [...seen.entries()].map(([key, event]) => ({ key, event }));
  }, [events, canWork]);

  // Only ask for the directory when a name is actually going to be printed.
  const { members: team, byUid } = useTeam(chains.length > 0);

  // An admin passes `canWorkChain` unconditionally, so this is already empty for
  // them; the guard is for the ordinary case, which is a ministry with nothing
  // restricted at all.
  if (chains.length === 0 || can('admin')) return null;

  const titles = [...new Set(chains.map(({ event }) => event.title))];
  const now = new Date();

  return (
    <section
      aria-labelledby="not-yours"
      className="flex flex-col gap-2 rounded-xl bg-ink-900 px-4 py-3 ring-1 ring-ink-800 lg:flex-row lg:items-center lg:gap-8"
    >
      <span className="flex min-w-0 items-start gap-3 lg:flex-1">
        <span aria-hidden="true" className="shrink-0 text-sm grayscale opacity-70">
          🔒
        </span>
        <span className="min-w-0 flex-1">
          <span id="not-yours" className="block text-sm font-semibold text-ink-100">
            {t('notOnGatherings', { titles: join(locale, titles) })}
          </span>
          {/* The phone gets the headline and the names and nothing else: the
              qualifier is the sentence that teaches the row language, and it is
              read once, on a viewport where the notice already costs half a
              fold. */}
          <span className="mt-0.5 hidden text-xs leading-relaxed text-ink-400 lg:block">
            {t('notYoursDates')}
          </span>
        </span>
      </span>

      {/* No rule of its own, in either direction. The page allows a hairline
          exactly one meaning — below this line, not yours — and inside a panel
          that is already ringed, 8px says the same thing without competing with
          the demotion mark or with the column divider underneath. */}
      <ul className="flex shrink-0 flex-col gap-1 pl-7 pt-2 text-xs lg:pl-8 lg:pt-0">
        {chains.map(({ key, event }) => {
          const who = approvers(t, event, access, byUid, { now });
          // Per chain, because it is whoever this line has not just named.
          const named = rankApprovers(access.get(key)?.members ?? [], byUid, now).slice(0, 2);
          const fallback = approversFallback(t, team, { now, named });
          return (
            /*
             * Running text on a phone, a row of two where there is a pointer.
             *
             * As one truncated line, "Friday Fellowship · Miriam or Dana can
             * add you" was the width of the phone, and what fell off the end
             * was the admin; under a longer title it was everybody. The names
             * are the reason this line exists, so they wrap instead.
             */
            <li key={key} className="min-w-0 break-words lg:flex lg:items-baseline lg:gap-2">
              <span className="font-semibold text-ink-400 lg:min-w-32 lg:shrink-0">
                {event.title}
              </span>{' '}
              <span className="text-ink-200 lg:min-w-0 lg:truncate">
                {who ?? t('askAnAdmin')}
                {/* Always, after the names — see `approversFallback`. Its own
                    span, quieter, so the person on the list stays the bright
                    half and the fallback reads as the alternative it is. */}
                {fallback ? <span className="text-ink-400"> · {fallback}</span> : null}
              </span>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
