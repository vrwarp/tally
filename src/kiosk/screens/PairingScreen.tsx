/**
 * The kiosk waiting to be claimed.
 *
 * Shows the pairing code as large as the screen allows and polls for the
 * approval a staff member performs from their own signed-in session. The code
 * is public by design; the secret behind it never leaves this device. An
 * expired pairing silently starts a fresh one — the screen is a shelf, and
 * nobody is there to press "retry".
 */
import { useEffect, useRef, useState } from 'react';
import type { KioskServices } from '../KioskApp';
import { InstallPrompt } from '../components/InstallPrompt';
import { LanguagePicker } from '../components/LanguagePicker';
import { LanguagePins } from '../components/LanguagePins';
import type { Locale } from '@/lib/locales';
import type { PairingReason } from '../session';
import { useLocale, useTranslations } from 'use-intl';

/** Exported so tests can drive the poll loop rather than wait through it. */
export const POLL_MS = 2000;

/**
 * How many consecutive failures before the screen says anything.
 *
 * At a two-second poll this is roughly six seconds of silence — longer than any
 * blip worth mentioning, shorter than a leader's patience after tapping approve.
 */
export const TROUBLE_AFTER_FAILURES = 3;

/** How long to wait before asking for a code again, after a start that failed. */
const RESTART_MS = 30_000;

/**
 * Which of the two waits this is. The distinction is *where* it stalled, which
 * the screen knows for certain, rather than *why*, which it cannot know.
 *
 * The tempting version of this reads the Firebase error code and reports a
 * server fault on `internal`. It does not work: the Functions SDK gives a
 * failed fetch an HTTP status of 0 and maps both 0 and a real 500 to
 * `internal`, so a kiosk with its network unplugged is indistinguishable by
 * code from a deployment that cannot sign tokens. Asserting a cause from that
 * would send a leader to edit IAM over a dropped connection.
 *
 * Having a code is a fact, and a useful one: this device reached Tally, Tally
 * answered, and the handshake began. Only the second half is failing.
 *
 * `full` is the one cause it can know, because Tally says so in as many words:
 * there are no codes left to give. That used to read "Can’t reach Tally", which
 * sent a leader to look at wifi that was working.
 */
type PairingTrouble = 'no-code' | 'full' | 'stuck';

/** Tally's own refusal by name, not the 429 it shares with an overloaded server. */
function noCodesLeft(cause: unknown): boolean {
  const details = (cause as { details?: { code?: unknown } | null } | null)?.details;
  return details?.code === 'backend.pairingBusy';
}

/**
 * Addressed to the leader standing at the kiosk — no parent sees this screen
 * while it is pairing. The `stuck` line states what is observably true and
 * hands off to the one screen that *can* name a cause, rather than guessing at
 * one here.
 */
const TROUBLE_KEYS = {
  'no-code': 'noCode',
  full: 'full',
  stuck: 'stuck',
} as const satisfies Record<PairingTrouble, 'noCode' | 'full' | 'stuck'>;

/** One frozen empty list, so a screen given no pins does not re-render on a fresh one. */
const NO_PINS: readonly Locale[] = [];

export function PairingScreen({
  services,
  reason = null,
  onPaired,
  pins = NO_PINS,
  onPins,
  waiting = 0,
}: {
  services: KioskServices;
  /**
   * Why a kiosk that was paired is showing this screen again, or null for one
   * that never was. Said above the code, because a bare code at a quarter
   * past nine reads as "somebody unpaired us" — see `PairingReason`.
   */
  reason?: PairingReason | null;
  onPaired: (uid: string) => void;
  /** The languages this lobby offers beside English. Order is `sanitizePins`'. */
  pins?: readonly Locale[];
  /** Absent on a harness that only wants the code; the chips are drawn only with it. */
  onPins?: (pins: Locale[]) => void;
  /**
   * How many check-ins made on this tablet have not reached Tally — kept on
   * the tablet, and sent once it is paired again (see `journal.ts`).
   */
  waiting?: number;
}) {
  const t = useTranslations('Pairing');
  const locale = useLocale();
  const [code, setCode] = useState<string | null>(null);
  const [trouble, setTrouble] = useState<PairingTrouble | null>(null);
  const pairedRef = useRef(onPaired);
  pairedRef.current = onPaired;

  useEffect(() => {
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | null = null;

    const run = async () => {
      try {
        setTrouble(null);
        const pairing = await services.beginPairing();
        if (cancelled) return;
        setCode(pairing.code);

        /*
         * Consecutive, not cumulative: one failure in an otherwise healthy
         * hour is the lobby wifi, and a kiosk that has been failing since it
         * was switched on is a fault. Only an unbroken run means anything.
         */
        let failures = 0;

        const poll = async () => {
          if (cancelled) return;
          try {
            const outcome = await services.pollPairing(pairing.code, pairing.secret);
            if (cancelled) return;
            if (typeof outcome === 'object') {
              pairedRef.current(outcome.uid);
              return;
            }
            if (outcome === 'gone') {
              // Expired or swept — start over with a fresh code.
              void run();
              return;
            }
            failures = 0;
            setTrouble(null);
          } catch {
            if (cancelled) return;
            // Still patient with a dropped poll — but no longer silent once
            // the failures stop looking like a blip.
            failures += 1;
            if (failures >= TROUBLE_AFTER_FAILURES) setTrouble('stuck');
          }
          timer = setTimeout(poll, POLL_MS);
        };
        timer = setTimeout(poll, POLL_MS);
      } catch (cause) {
        if (cancelled) return;
        // Could not even start a pairing — network down, or the cap reached.
        setCode(null);
        setTrouble(noCodesLeft(cause) ? 'full' : 'no-code');
        timer = setTimeout(run, RESTART_MS);
      }
    };

    void run();
    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
    };
  }, [services]);

  return (
    <div className="flex h-full flex-col items-center justify-center gap-8 p-8 text-center">
      <div className="text-lg font-medium text-ink-400">{t('title')}</div>
      {/*
        * The reason, before the code. Addressed to whoever walked over to see
        * why the lobby screen is asking to be paired: a leader who did not
        * retire it, or a greeter on the morning after an update. The retired
        * sentence carries the moment, so the register can be checked from
        * then; both end in the same instruction, which the line under the
        * code already gives.
        */}
      {reason ? (
        <div
          data-testid="kiosk-pairing-reason"
          className={`max-w-md text-lg leading-relaxed ${
            reason.kind === 'retired' ? 'text-warn-400' : 'text-ink-200'
          }`}
        >
          {reason.kind === 'retired'
            ? t('retired', {
                time: new Date(reason.atMs).toLocaleTimeString(locale, {
                  hour: 'numeric',
                  minute: '2-digit',
                }),
              })
            : t('updated')}
        </div>
      ) : null}
      {code ? (
        <>
          {/*
            * Sized to the glass, not to a breakpoint.
            *
            * `text-8xl` is right on the 10" tablet the kiosk lives on and far
            * too wide on a phone, where the code ran off both edges and the
            * first and last characters were simply missing — the one thing on
            * the screen that has to be read. Phones reach this screen often
            * enough to matter: it is the URL a leader opens to see what a kiosk
            * is asking for, and the first thing a new device shows before
            * anyone decides what it will be.
            *
            * The width is knowable rather than guessed. The code is always
            * `CODE_LENGTH` (6) characters, monospace, so every glyph advances
            * the same ~0.6em, plus the 0.3em of tracking after each — call it
            * 5.6em for the whole string with a little room for the widest
            * monospace face in the stack. Divide the space actually available
            * (the viewport less this screen's `p-8` on both sides) by that and
            * the code fills the line exactly, then stops growing at the 6rem
            * `text-8xl` was already giving the tablet.
            *
            * The negative inline-end margin takes back the trailing letter-space
            * that tracking adds after the final character, which would otherwise
            * hang off the right and push the code visibly left of centre.
            */}
          <div
            data-testid="kiosk-pairing-code"
            className="-me-[0.3em] font-mono text-[length:min(6rem,calc((100vw_-_4rem)/5.6))] font-bold tracking-[0.3em] text-ink-50"
          >
            {code}
          </div>
          {/*
            * The instruction has to name a screen the reader can actually
            * open. It used to say "Settings → Pair a kiosk", and Settings is
            * core-team only — so on the Friday evenings when the person next to
            * the kiosk is a counselor, which is most of them, this sentence
            * named a door they had no key to. Kiosk is in the account menu for
            * every active member; see `docs/refinements.md`.
            */}
          <div className="max-w-md text-lg leading-relaxed text-ink-300">
            {t.rich('howTo', {
              kiosk: (chunks) => <span className="font-semibold text-ink-100">{chunks}</span>,
            })}
          </div>
          {/* The code stays up: it is still the right code, and a leader may be
              mid-approval. This only adds why nothing is happening. */}
          {trouble ? (
            <div className="max-w-md text-base leading-relaxed text-warn-400">
              {t(TROUBLE_KEYS[trouble])}
            </div>
          ) : null}
        </>
      ) : trouble ? (
        <div className="max-w-md text-lg text-ink-300">{t(TROUBLE_KEYS[trouble])}</div>
      ) : (
        <div className="text-lg text-ink-400">{t('gettingCode')}</div>
      )}

      {/*
        * What this lobby speaks, chosen by the person setting the kiosk up.
        *
        * Here rather than in a setting somewhere, because this screen is the
        * one moment a member of staff is standing at the device with a
        * decision to make about it — and because the kiosk's language is a
        * property of the room, not of whoever last touched the glass. The
        * search screen carries the same control in its quiet weight for the
        * family whose language is not the room's.
        *
        * Set before pairing, so the first screen a parent ever meets is
        * already in the right language. It is kept under
        * `KIOSK_LOCALE_STORAGE_KEY`, which survives pairing, unpairing and the
        * ~4am reload alike.
        */}
      <LanguagePicker />

      {/*
        * What this lobby speaks, beside what this volunteer reads.
        *
        * The picker above is the setup language — whoever is mounting the
        * tablet, reading this screen. These chips are a different fact about
        * a different set of people: the languages the families in this lobby
        * read, which the check-in screen then offers at its top in their own
        * names (`LanguageSwitch`), in the order tapped. Set here because it
        * belongs with the rest of the mount — a property of the tablet on the
        * wall, like its printer — and taken off again from the staff gate.
        *
        * A miniature of the switch as it will stand, once anything is chosen:
        * the volunteer is deciding what a family will see, and the honest way
        * to show a layout is the layout.
        */}
      {onPins && (
        <div className="flex w-full max-w-md flex-col items-center gap-3">
          <div className="text-base font-medium text-ink-300">{t('pinLanguages')}</div>
          {/*
            * The same control the staff gate opens onto — see `LanguagePins`.
            * Shared rather than copied because the gate's copy is the one that
            * has to stay true: a tablet staged with a pairing link in its
            * start URL never draws this screen at all, so on a managed fleet
            * that screen is the only one of the two that exists.
            */}
          <LanguagePins pins={pins} onPins={onPins} preview />
        </div>
      )}

      {/*
        * The records this tablet still holds, and why pairing is the way to
        * them: a retired or signed-out kiosk has no session to send with, and
        * pairing it again — the same device id, so the same kiosk — is what
        * lets them go. Said here because this is the screen somebody reaches
        * for the reset on.
        */}
      {waiting > 0 && (
        <div className="max-w-md text-lg leading-relaxed text-warn-400">
          {t('waiting', { count: waiting })}
        </div>
      )}

      {/*
        * The best moment to install, and the reason the offer is here rather
        * than only on the chooser: this device is unpaired, so installing now
        * costs nothing, while installing after pairing costs a second code on
        * iOS — where the installed app gets storage of its own and comes up
        * knowing nothing about the pairing done in Safari. Renders nothing when
        * the kiosk is already installed, which is every boot after the first.
        *
        * Not while records wait, because then it does cost something: on iOS
        * the installed app starts with empty storage, and the records stay
        * behind in Safari, where nothing will ever send them.
        */}
      {waiting === 0 && <InstallPrompt className="max-w-md" />}
    </div>
  );
}
