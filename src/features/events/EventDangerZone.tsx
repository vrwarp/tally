/**
 * The foot of the event page: the things that cannot be undone.
 *
 * Tally leads with cancelling everywhere, and that is still right — it is
 * reversible, and it keeps the attendance the predictive roster and the
 * dashboard are built from. But a ministry accumulates two things cancelling
 * cannot fix. A night recorded by mistake: the wrong Friday, a duplicate, a
 * test event with eleven students checked into it, which stays in the trend
 * strip and in every average forever. And a gathering that has stopped
 * happening: its recurrence rule keeps projecting Fridays onto the calendar,
 * and there is no "off" — only cancelling each one as it arrives, one week at a
 * time, forever.
 *
 * So there are two deletes here, and they are different sizes.
 *
 *  - **This gathering.** One night and the check-ins filed under it. Offered
 *    whether or not anybody attended — which is the change; it used to be
 *    refused outright the moment one student was checked in, which is precisely
 *    the case the mistaken night is.
 *  - **Every gathering in this repeat.** The whole chain: the nights already
 *    recorded, and the ones ahead, which stop being projected the moment the
 *    last instance they were being projected from is gone.
 *
 * Both are typed confirmations rather than a second tap — see
 * `deleteConfirmation.ts` for why, and why the chain asks for a longer one. The
 * one thing that stays a two-tap is deleting a gathering nobody attended: there
 * is nothing to lose, and a leader who has just created next Friday twice
 * should not have to spell anything to fix it.
 */
import { useEffect, useState } from 'react';
import { Button, Card, CardHeader, ErrorBanner, Modal, TextField } from '@/components/ui';
import { useToast } from '@/context/toastContext';
import { confirmationPhrase, matchesConfirmation } from '@/features/events/deleteConfirmation';
import { chainKey } from '@/lib/materialize';
import { isPermissionDenied } from '@/lib/permissionDenied';
import {
  deleteEvents,
  previewEventDeletion,
  type DeletionSummary,
} from '@/services/events';
import type { TallyEvent } from '@/types';
import { useTranslations } from 'use-intl';
import { useTimeFormats } from '@/hooks/useTimeFormats';

type Scope = 'event' | 'chain';

/**
 * The consequence lines, as whole ICU-plural sentences.
 *
 * There used to be a `plural(count, one, many)` helper here that appended an
 * English noun to a number. Chinese has no plural form and puts the measure
 * word elsewhere, so each line is its own key with its own plural rule.
 */

/* -------------------------------------------------------------------------- */
/* The confirmation                                                            */
/* -------------------------------------------------------------------------- */

/**
 * What the delete would take, as a list rather than a sentence.
 *
 * A paragraph saying "this will delete 34 gatherings and 512 check-ins" is read
 * as reassurance — the shape of a warning, skimmed. The same facts as separate
 * lines are counted, and counting is the behaviour this box is trying to
 * provoke.
 */
function Consequences({ summary, scope }: { summary: DeletionSummary; scope: Scope }) {
  const t = useTranslations('DangerZone');
  const lines = [
    // Only worth counting for a chain. On one night it would say "1 gathering"
    // above the title of the gathering it is asking about.
    scope === 'chain' ? t('consequenceEvents', { count: summary.events }) : null,
    t('consequenceCheckIns', { count: summary.checkIns }),
    summary.rsvps > 0 ? t('consequenceRsvps', { count: summary.rsvps }) : null,
    summary.unlinked > 0 ? t('consequenceUnlinked', { count: summary.unlinked }) : null,
  ].filter((line): line is string => line !== null);

  return (
    <ul className="flex flex-col gap-1 rounded-xl bg-ink-950 p-3 text-sm text-ink-200 ring-1 ring-ink-800">
      {lines.map((line) => (
        <li key={line} className="flex gap-2">
          <span aria-hidden="true" className="text-ink-600">
            •
          </span>
          {line}
        </li>
      ))}
    </ul>
  );
}

interface ConfirmProps {
  open: boolean;
  scope: Scope;
  event: TallyEvent;
  /** Live attendance for this one gathering, or null when the page could not read it. */
  checkedIn: number | null;
  /** What the whole chain is called — see `gatheringTitle` on the card. */
  chainTitle: string;
  onClose: () => void;
  onDeleted: () => void;
}

function DeleteGatheringModal({
  open,
  scope,
  event,
  checkedIn,
  chainTitle,
  onClose,
  onDeleted,
}: ConfirmProps) {
  const time = useTimeFormats();
  const t = useTranslations('DangerZone');
  const tCommon = useTranslations('Common');
  const tErrors = useTranslations('Errors');
  const { show } = useToast();
  const chain = chainKey(event);
  const eventId = event.id;
  const unread = checkedIn === null;

  const [typed, setTyped] = useState('');
  const [summary, setSummary] = useState<DeletionSummary | null>(null);
  const [counting, setCounting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  // The chain's own name for a chain delete: on an extra date the night may be
  // called "Christmas Party", and the phrase has to name what is about to go.
  const phrase = confirmationPhrase({ scope, title: scope === 'chain' ? chainTitle : event.title });
  const ready = matchesConfirmation(typed, phrase);

  /*
   * Ask the server what a chain delete would take, every time the box opens.
   *
   * The app cannot answer this itself. It holds a few months of the calendar,
   * not the two years of Fridays behind it, and it never loads the attendance
   * under a night nobody opened — so a count assembled here would be a
   * confident understatement of what is about to be destroyed. One gathering is
   * different: its attendance is on the screen behind this dialog — unless the
   * register could not be read, and then the server is asked about that too.
   */
  useEffect(() => {
    if (!open) return;

    setTyped('');
    setError(null);

    if (scope !== 'chain' && !unread) {
      setSummary(null);
      return;
    }

    let cancelled = false;
    setCounting(true);
    previewEventDeletion(
      scope === 'chain' ? { scope: 'chain', chain } : { scope: 'event', eventId },
    )
      .then((result) => {
        if (!cancelled) setSummary(result);
      })
      .catch((cause: unknown) => {
        if (cancelled) return;
        setError(isPermissionDenied(cause) ? tErrors('changeRefused') : t('summaryFailed'));
      })
      .finally(() => {
        if (!cancelled) setCounting(false);
      });

    return () => {
      cancelled = true;
    };
  }, [open, scope, chain, eventId, unread, t, tErrors]);

  const handleDelete = async () => {
    if (!ready) return;
    setBusy(true);
    setError(null);

    try {
      const result = await deleteEvents(
        scope === 'chain' ? { scope: 'chain', chain } : { scope: 'event', eventId: event.id },
      );

      show(
        scope === 'chain'
          ? t('deletedChain', {
              gatherings: t('consequenceEvents', { count: result.events }),
              checkIns: t('consequenceCheckIns', { count: result.checkIns }),
            })
          : result.checkIns > 0
            ? t('deletedEventWithCheckIns', {
                title: event.title,
                checkIns: t('consequenceCheckIns', { count: result.checkIns }),
              })
            : t('deletedEvent', { title: event.title }),
        { tone: 'success' },
      );
      onDeleted();
    } catch (cause) {
      setError(isPermissionDenied(cause) ? tErrors('changeRefused') : t('deleteFailed'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      size="sm"
      title={
        scope === 'chain'
          ? t('confirmTitleChain', { title: chainTitle })
          : t('confirmTitleEvent', { title: event.title })
      }
      description={
        scope === 'chain'
          ? t('confirmDescriptionChain')
          : // The date in full, so a confirmation about one night out of a
            // column of near-identical Fridays says which one.
            time.dateTime(event.startAt)
      }
      footer={
        <>
          <Button variant="ghost" onClick={onClose} disabled={busy}>
            {t('keepIt')}
          </Button>
          <Button
            variant="danger"
            onClick={() => void handleDelete()}
            disabled={!ready || counting}
            loading={busy}
          >
            {tCommon('delete')}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-3">
        {scope === 'chain' ? (
          <>
            {counting ? (
              <p className="text-sm text-ink-400">{t('workingOut')}</p>
            ) : summary ? (
              <Consequences summary={summary} scope="chain" />
            ) : null}
            <p className="text-sm leading-relaxed text-ink-300">
              {t('datesAheadGo', { title: chainTitle })}
            </p>
          </>
        ) : checkedIn === null ? (
          counting ? (
            <p className="text-sm text-ink-400">{t('workingOut')}</p>
          ) : summary ? (
            <Consequences summary={summary} scope="event" />
          ) : null
        ) : (
          <Consequences
            scope="event"
            summary={{ events: 1, checkIns: checkedIn, rsvps: 0, unlinked: 0, title: event.title }}
          />
        )}

        <p className="text-sm leading-relaxed text-ink-300">
          {t('cannotBeUndone')}{' '}
          {scope === 'chain'
            ? t('compareChain')
            : t('compareEvent')}
        </p>

        {error ? <ErrorBanner message={error} /> : null}

        <TextField
          label={t('typeToConfirm', { phrase })}
          hint={t('capitalsHint')}
          value={typed}
          onChange={(changed) => setTyped(changed.target.value)}
          autoComplete="off"
          autoCorrect="off"
          autoCapitalize="none"
          spellCheck={false}
          disabled={busy}
        />
      </div>
    </Modal>
  );
}

/* -------------------------------------------------------------------------- */
/* The card                                                                    */
/* -------------------------------------------------------------------------- */

export interface EventDangerZoneProps {
  event: TallyEvent;
  /**
   * How many students are checked in, from the page's live subscription — or
   * null while that has not answered, or was refused. Not zero: zero is what
   * earns the one-tap delete, and a register nobody could read may be a full one.
   */
  checkedIn: number | null;
  /** Called once the gathering is gone, so the page can leave. */
  onDeleted: () => void;
  /**
   * What the whole repeat is called, when that is not this night's own title.
   *
   * Only ever different on an extra date, which a leader may well have renamed
   * — "Friday Fellowship Christmas Party" — while the gathering ending it would
   * remove is still Friday Fellowship. Defaults to the night's own title.
   */
  gatheringTitle?: string;
}

export function EventDangerZone({
  event,
  checkedIn,
  onDeleted,
  gatheringTitle = event.title,
}: EventDangerZoneProps) {
  const t = useTranslations('DangerZone');
  const tErrors = useTranslations('Errors');
  const tCommon = useTranslations('Common');
  const { show } = useToast();
  const [confirming, setConfirming] = useState<Scope | null>(null);
  const [confirmingEmpty, setConfirmingEmpty] = useState(false);
  const [busy, setBusy] = useState(false);

  /*
   * The cheap path, kept cheap.
   *
   * A gathering nobody attended holds nothing anybody can lose, and the usual
   * reason to remove one is that it was just created by mistake. Making that a
   * spelling test would put the friction on the harmless case and teach the
   * habit that carries into the harmful one.
   */
  const deleteEmpty = async () => {
    setBusy(true);
    try {
      const result = await deleteEvents({ scope: 'event', eventId: event.id });
      show(
        result.checkIns > 0
          ? t('deletedEventWithCheckIns', {
              title: event.title,
              checkIns: t('consequenceCheckIns', { count: result.checkIns }),
            })
          : t('deletedEvent', { title: event.title }),
        { tone: 'success' },
      );
      onDeleted();
    } catch (cause) {
      // The confirmation stays up: a failure here is almost always a hallway
      // connection, and asking again should be one tap rather than two.
      show(isPermissionDenied(cause) ? tErrors('changeRefused') : t('deleteEventFailed'), {
        tone: 'error',
      });
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <Card>
        <CardHeader title={t('heading')} />
        <div className="flex flex-col gap-2 p-4">
          {!event.materialized ? (
            /*
             * Nothing to delete, and nothing that deleting would achieve: this
             * gathering is the recurrence rule speaking, so removing it would
             * hand back exactly the same night on the next read. Cancelling is
             * what records the decision — it writes the one document that says
             * this Friday is off, which the projection then defers to. Ending
             * the whole repeat is a different question, and it is below.
             */
            <p className="text-sm text-ink-400">
              {t('projectedNote')}
            </p>
          ) : checkedIn === null ? (
            <Button variant="secondary" onClick={() => setConfirming('event')}>
              {t('deleteEvent')}
            </Button>
          ) : checkedIn > 0 ? (
            <>
              <p className="text-sm text-ink-400">
                {t('hasAttendance', { count: checkedIn })}
              </p>
              <Button variant="secondary" onClick={() => setConfirming('event')}>
                {t('deleteWithCheckIns')}
              </Button>
            </>
          ) : confirmingEmpty ? (
            <>
              <p className="text-sm text-ink-300">
                {t('deleteEmptyAsk', { title: event.title })}
              </p>
              <div className="flex gap-2">
                <Button
                  variant="secondary"
                  className="flex-1"
                  onClick={() => setConfirmingEmpty(false)}
                >
                  {t('keepIt')}
                </Button>
                <Button
                  variant="danger"
                  className="flex-1"
                  loading={busy}
                  onClick={() => void deleteEmpty()}
                >
                  {tCommon('delete')}
                </Button>
              </div>
            </>
          ) : (
            <>
              <p className="text-sm text-ink-400">
                {t('emptyNote')}
              </p>
              <Button variant="secondary" onClick={() => setConfirmingEmpty(true)}>
                {t('deleteEvent')}
              </Button>
            </>
          )}

          {/*
            Ending the gathering itself.

            Offered on a projected occurrence as well as a materialised one,
            deliberately: the screen a leader is most likely to be on when they
            decide a weekly gathering is over is next Friday's, and next Friday
            is usually a night no document exists for yet.
          */}
          {event.mode === 'recurring' ? (
            <div className="mt-2 flex flex-col gap-2 border-t border-ink-800 pt-4">
              {/* On an extra date the chain action is named, not "this repeat":
                  the reader is looking at one night that does not repeat, and the
                  button below the single-night delete must not read as another
                  way of removing it. */}
              <p className="text-sm text-ink-400">
                {event.extra
                  ? t('repeatsNoteExtra', { title: gatheringTitle })
                  : t('repeatsNote', { title: event.title })}
              </p>
              <Button variant="secondary" onClick={() => setConfirming('chain')}>
                {event.extra ? t('deleteChainNamed', { title: gatheringTitle }) : t('deleteChain')}
              </Button>
            </div>
          ) : null}
        </div>
      </Card>

      {/* Mounted only while it is open, unlike the editor. A dialog holding a
          confirmation phrase and a delete button should not be sitting in the
          page — reachable by a stray tab, and re-counting a chain — the rest of
          the time. */}
      {confirming !== null ? (
        <DeleteGatheringModal
          open
          scope={confirming}
          event={event}
          checkedIn={checkedIn}
          chainTitle={gatheringTitle}
          onClose={() => setConfirming(null)}
          onDeleted={() => {
            setConfirming(null);
            onDeleted();
          }}
        />
      ) : null}
    </>
  );
}
