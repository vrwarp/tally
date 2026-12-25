/**
 * The one button on a gathering somebody is not on.
 *
 * Deliberately not a workflow, and the copy carries most of that decision.
 * Nothing is notified, nothing waits on it, and nobody is obliged to answer —
 * so the words never say "request", "pending", "asked" or anything shaped like
 * a status, because a status is a promise the design does not make. What the
 * sentence after the press says instead is what actually happened and what to
 * do with your feet: your name is on a list, the people who can act on it will
 * see it when they open this roster, and if they are not here, go and find
 * them. That last clause is not a consolation; on most Friday evenings it *is*
 * the path, and the ask only makes the last step one tap instead of a search.
 *
 * **A clear is not silence.** The row the asker gets back after somebody
 * answers says who cleared it and when, because without that they cannot tell
 * "nobody has looked" from "somebody has said no" — and the second one, read
 * as the first, is how a person ends up pressing again next week instead of
 * walking across the lobby. An answer lasts the evening, not the week: after
 * `ASK_AGAIN_AFTER_MS` the button is back under it, because the next gathering
 * is a new question and a clear can be a slip of the thumb.
 */
import { useState, type ReactNode } from 'react';
import { Button } from '@/components/ui';
import { useAuth } from '@/context/authContext';
import { useToast } from '@/context/toastContext';
import { fullName, useTeam } from '@/features/events/useTeam';
import { useChainRequests } from '@/features/events/useAccessRequests';
import { startOfDay } from '@/lib/time';
import { ASK_AGAIN_AFTER_MS, askAgain, askToBeAdded } from '@/services/accessRequests';
import { useNow } from '@/hooks/useNow';
import { useTimeFormats } from '@/hooks/useTimeFormats';
import { useLocale, useTranslations } from 'use-intl';
import type { UserProfile } from '@/types';

export interface AskToBeAddedProps {
  /** The chain being asked about. Null while the caller has not resolved one. */
  chain: string | null;
  /**
   * Who would see the ask, already ranked by the caller — the same people it
   * has just named on the screen above. The sentence says them back, so the
   * person pressing knows exactly whose roster their name lands on.
   */
  approvers: readonly UserProfile[];
  /** The screen is on this gathering, so the listener is worth opening. */
  enabled?: boolean;
}

export function AskToBeAdded({ chain, approvers, enabled = true }: AskToBeAddedProps) {
  const t = useTranslations('Access');
  const locale = useLocale();
  const time = useTimeFormats();
  const { profile } = useAuth();
  const { show } = useToast();
  const { byUid } = useTeam(enabled);
  const { mine, settled } = useChainRequests(chain, enabled);
  const [busy, setBusy] = useState(false);

  if (!chain || !profile) return null;

  const names = new Intl.ListFormat(locale, { style: 'long', type: 'conjunction' }).format(
    approvers.map(fullName),
  );

  /*
   * The same sentence at the press and afterwards. It used to be two pairs —
   * a toast and a standing line, each naming the approvers and each spelling
   * the mechanism out again — which is four strings for one idea, and the idea
   * is that nobody is coming.
   */
  const said = approvers.length > 0 ? t('askedNamed', { names }) : t('askedNobody');

  const press = async () => {
    setBusy(true);
    try {
      await (mine ? askAgain : askToBeAdded)(chain, profile.id, fullName(profile));
      show(said, { tone: 'success' });
    } catch {
      show(t('askFailed'), { tone: 'error' });
    } finally {
      setBusy(false);
    }
  };

  const again = (
    <div className="pt-3">
      <Button variant="secondary" loading={busy} onClick={() => void press()}>
        {t('askAgain')}
      </Button>
    </div>
  );

  /*
   * Answered. The button goes for the evening — offering it at once would be
   * the app pretending the answer has not happened — and what stands in its
   * place is who answered and when. That sentence stays when it comes back.
   */
  if (mine?.clearedAt && !mine.added) {
    // Not somebody who has left the team since: "ask them in person" follows.
    const cleared = mine.clearedBy ? byUid.get(mine.clearedBy) : undefined;
    const who = cleared?.active ? cleared : undefined;
    /*
     * The clock alone only where the day is today. The row stands for a week,
     * and Friday's "cleared this at 7:01" read on Sunday is an answer nobody
     * gave this morning.
     */
    const today =
      startOfDay(mine.clearedAt).getTime() === startOfDay(new Date()).getTime();
    const when = today ? time.clock(mine.clearedAt) : time.relative(mine.clearedAt);
    return (
      <Standing>
        <p className="text-sm text-ink-200">
          {who
            ? t(today ? 'askCleared' : 'askClearedEarlier', { name: fullName(who), when })
            : t(today ? 'askClearedNoName' : 'askClearedEarlierNoName', { when })}
        </p>
        <OnceItHasStood since={mine.clearedAt}>
          {again}
        </OnceItHasStood>
      </Standing>
    );
  }

  /*
   * What the reader's own press did, said with the standing of an outcome: when
   * it happened, then that nobody is coming and the walk is still the path. It
   * used to be one grey line naming nobody and dated to nothing, which is the
   * shape of a status — and a status is a promise this design does not make.
   *
   * Only once the server has stamped it. The press echoes back locally before
   * it has gone anywhere, and with no signal at the door that echo stood here
   * saying a name was on a list that nobody else could see. Until then the
   * button below is still working on it.
   */
  if (mine?.askedAt && !mine.added) {
    return (
      <Standing>
        <p className="text-sm font-semibold text-ink-100">
          {t('askedAlready', { when: time.relative(mine.askedAt) })}
        </p>
        <p className="max-w-[52ch] pt-0.5 text-sm leading-snug text-ink-400">
          {said}
        </p>
        {/* Missed on Friday is not a no, and Sunday is a new roster. */}
        <OnceItHasStood since={mine.askedAt}>{again}</OnceItHasStood>
      </Standing>
    );
  }

  /*
   * Not pressable until the list has answered whether the reader is already
   * on it. The rules refuse its asker a second write while the row is
   * unanswered or freshly answered, so a press that lands before the first snapshot would be refused
   * as a failure for an ask that already exists.
   */
  return (
    <div className="pt-3">
      <Button
        variant="secondary"
        loading={busy || (mine !== null && !mine.added)}
        disabled={!settled}
        onClick={() => void press()}
      >
        {t('askToBeAdded')}
      </Button>
    </div>
  );
}

/**
 * What to show once an ask, or the answer to it, has stood its eight hours.
 *
 * A component so that only a standing row runs a clock, and a clock rather than
 * a look at the time, because the screen this is on is a phone left on a
 * gathering overnight.
 */
function OnceItHasStood({ since, children }: { since: Date; children: ReactNode }) {
  const now = useNow();
  return now.getTime() - since.getTime() >= ASK_AGAIN_AFTER_MS ? children : null;
}

/**
 * A rule and some air, so the outcome is not a fourth item of the directory
 * above it. The list is about other people; this is about the reader.
 */
function Standing({ children }: { children: ReactNode }) {
  return <div className="mt-3 border-t border-ink-800 pt-3">{children}</div>;
}
