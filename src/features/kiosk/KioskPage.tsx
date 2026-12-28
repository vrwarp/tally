/**
 * The lobby kiosk, from the team's side.
 *
 * Not to be confused with `src/kiosk/`, which is the kiosk itself — its own
 * entry, its own installable app, its own byte budget. This is the screen in
 * *Tally* that somebody opens while standing next to one.
 *
 * It used to be two places. Approving a code was `/pair-kiosk`, reachable only
 * from a text link inside a paragraph on the third card of Settings; everything
 * else was that card. Settings is core-team only, so the counselor the kiosk's
 * own screen sends here could not get here at all. See `docs/refinements.md`
 * for the journey and the four rounds that shaped what follows.
 *
 * The page is one job and some reference material, and the composition says so:
 * the form is the page rather than a card on it, and everything below the rule
 * is a subordinate register at one body size, ranked by contrast.
 *
 * Who sees what:
 *
 * - **A viewer** is told that pairing is not theirs, and whose it is. The app
 *   never links one here, but the kiosk's own screen names this page.
 * - **Counselors and up** get the code field, the reasons a paired kiosk might
 *   still be waiting, and the footnotes. A kiosk gets an identity of its own
 *   rather than the approver's, so approving asks nothing of the approver's
 *   rank — and the person setting up the lobby screen on a Friday evening is
 *   usually a counselor.
 * - **Core team** also gets the deployment's signing status and the phone-index
 *   rebuild. `getKioskStatus` is guarded by `requireCoreTeam` on the server, so
 *   asking as a counselor would be putting a question whose answer is known.
 */
import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { Button, TextField } from '@/components/ui';
import { PageFrame } from '@/components/PageFrame';
import { useAuth, useChurchLeader } from '@/context/authContext';
import { useToast } from '@/context/toastContext';
import { useNow } from '@/hooks/useNow';
import { cn } from '@/lib/cn';
import { KIOSK_NAME_MAX, kioskName } from '@/lib/kioskName';
import {
  approveKioskPairing,
  createKioskPairingLink,
  getKioskStatus,
  refreshKioskPhoneIndex,
  type KioskStatus,
} from '@/services/functions';
import { useTranslations } from 'use-intl';
import { useTimeStrings } from '@/hooks/useTimeFormats';
import { KioskDeviceRow } from '@/features/kiosk/KioskDeviceRow';
import {
  isKioskLive,
  kioskLabel,
  kioskOutOfTouchSince,
  subscribeKioskDevices,
} from '@/services/kioskDevices';
import type { KioskDevice } from '@/types';
import { formatRelative, type TimeStrings } from '@/lib/time';

const COPY_FEEDBACK_MS = 2000;

/** The length of a pairing code, and the only thing that enables the button. */
const CODE_LENGTH = 6;

/**
 * The code out of whatever was typed or pasted: no spaces, in capitals.
 *
 * Trimmed here rather than by `maxLength`, which counts the spaces: a code
 * texted as "K7M Q2X" was cut to "K7M Q2", enabled the button, and was refused
 * as a code no kiosk is showing.
 */
function typedCode(raw: string): string {
  return raw.replace(/[\s-]+/g, '').toUpperCase().slice(0, CODE_LENGTH);
}

type CopyState = 'idle' | 'copied' | 'failed';

type Outcome = 'approved' | 'not-found' | 'expired' | 'failed' | null;

/**
 * What the reader is told after a submit.
 *
 * These replace the standing hint under the button rather than joining it —
 * one line, one place, so nothing on the page moves when the answer arrives.
 * That is also why `expired` and `not-found` restate the ten-minute life of a
 * code: the hint that carried it is the element they are written into.
 *
 * "Approved" is as far as this may go. Approving a code and the kiosk actually
 * signing in are two different server calls, and the second can fail on a
 * deployment that cannot mint tokens — so a claim that the lobby screen is
 * working is not this screen's to make.
 */
const OUTCOME_LINES = {
  approved: { tone: 'good', line: 'outcomeApproved' },
  'not-found': { tone: 'bad', line: 'outcomeNotFound' },
  expired: { tone: 'bad', line: 'outcomeExpired' },
  failed: { tone: 'bad', line: 'outcomeFailed' },
} as const satisfies Record<Exclude<Outcome, null>, { tone: 'good' | 'bad'; line: string }>;

export function KioskPage() {
  const t = useTranslations('KioskPair');
  const { can } = useAuth();
  const core = useChurchLeader();
  // Pairing is a write: `approveKioskPairing` refuses a viewer, so the field
  // would only ever answer that the server could not be reached.
  const pairs = can('counselor');
  const signing = useSigningStatus(core);

  return (
    /*
     * Two measures, because they are two different pages. With the core-team
     * register there is a second column to spend the window on; without it the
     * page is one form and some small print, and a 1152px column of that is a
     * phone layout that grew. `AppShell`'s rail-less header keeps the same
     * measure so the wordmark and the heading share a left edge.
     */
    <PageFrame width="lg" widen={core} className={cn('gap-6', !core && 'lg:max-w-2xl')}>
      <header className="flex flex-col gap-1">
        <h1 className="text-xl font-bold text-ink-50">{t('title')}</h1>
        <p className="max-w-prose text-sm text-ink-300">
          {pairs
            ? t.rich('intro', {
                mono: (chunks) => <span className="font-mono text-ink-100">{chunks}</span>,
              })
            : t('viewerCannotPair')}
        </p>
      </header>

      {pairs ? <PairForm blocked={signing.status?.state === 'denied'} /> : null}

      {/* Above the list: that arrives late, and would push it off the screen. */}
      {core ? <KioskList /> : null}

      {/* The shell draws neither a rail nor a tab bar for a role with one
          destination, so this page is a dead end without its own way out — and
          the counselor who has just paired the kiosk is due at the door. */}
      {core ? null : (
        <div>
          <Link
            to="/"
            className="inline-flex min-h-12 items-center gap-2 text-base font-medium text-brand-300 hover:text-brand-200 pointer-fine:min-h-9 pointer-fine:text-sm"
          >
            <span aria-hidden="true">✓</span>{t('backToCheckIn')}
          </Link>
        </div>
      )}

      {core ? (
        <div className="flex flex-col gap-6 border-t border-ink-800 pt-6 lg:grid lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)] lg:items-start lg:gap-8">
          <SigningSection {...signing} />
          <div className="flex flex-col gap-6">
            <StagingLinkSection />
            <StuckKioskSection granted={signing.status?.state !== 'denied'} />
            <PhoneSearchSection />
          </div>
        </div>
      ) : pairs ? (
        <StuckKioskSection granted className="border-t border-ink-800 pt-6" />
      ) : null}

      <div className="flex flex-col gap-2 border-t border-ink-800 pt-6">
        <p className="max-w-prose text-xs leading-relaxed text-ink-500">
          {t.rich('whatIsKiosk', {
            mono: (chunks) => <span className="font-mono text-ink-300">{chunks}</span>,
          })}
        </p>
        {/* The other half of staging a tablet, and the half this page has never
            mentioned: everything in the *tablet's* settings lives at `/setup`.
            A plain anchor rather than a `Link`, because that page is its own
            entry (`setup.html`) and not a route this router knows — and a new
            tab, because somebody reading this is usually mid-pairing. */}
        <p className="max-w-prose text-xs leading-relaxed text-ink-500">
          {t.rich('setupPage', {
            link: (chunks) => (
              <a
                href="/setup"
                target="_blank"
                rel="noreferrer"
                className="text-brand-300 underline hover:text-brand-200"
              >
                {chunks}
              </a>
            ),
          })}
        </p>
        <p className="max-w-prose text-xs leading-relaxed text-ink-500">
          {core ? t('retireCore') : t('retire')}
        </p>
      </div>
    </PageFrame>
  );
}

/**
 * Every kiosk, and what Tally can say about each — the list this page never
 * had (docs/kiosk-offline-recovery.md §7). Before it, a kiosk was findable
 * only inside the panel of whoever paired it, as a hex id.
 *
 * Core and up, as the device rows are: they say who paired a tablet and what
 * it still holds. The kiosks that matter on a Sunday come first — recording
 * now, then out of touch — and retired ones wait behind their own toggle: the
 * rows are kept as provenance, and a list that grew by one every time a tablet
 * was replaced would bury the ones in the lobby.
 */
function KioskList() {
  const t = useTranslations('KioskPair');
  const now = useNow(30_000);
  const [devices, setDevices] = useState<KioskDevice[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [showRetired, setShowRetired] = useState(false);

  useEffect(
    () =>
      subscribeKioskDevices(
        (rows) => {
          setFailed(false);
          setDevices(rows);
        },
        () => setFailed(true),
      ),
    [],
  );

  const nowMs = now.getTime();
  const rank = (device: KioskDevice) =>
    isKioskLive(device, nowMs) ? 0 : kioskOutOfTouchSince(device, nowMs) ? 1 : 2;
  const standing = (devices ?? [])
    .filter((device) => !device.retiredAt)
    .sort((a, b) => rank(a) - rank(b) || kioskLabel(a).localeCompare(kioskLabel(b)));
  const retired = (devices ?? [])
    .filter((device) => device.retiredAt)
    .sort((a, b) => (b.retiredAt?.getTime() ?? 0) - (a.retiredAt?.getTime() ?? 0));

  return (
    <section className="flex flex-col gap-3 border-t border-ink-800 pt-6">
      <h2 className="text-sm font-semibold text-ink-200">{t('kiosksHeading')}</h2>
      {failed ? (
        <p className="text-sm text-warn-400">{t('kiosksNotLoaded')}</p>
      ) : devices === null ? null : standing.length === 0 ? (
        <p className="text-sm text-ink-400">{t('kiosksNone')}</p>
      ) : (
        <ul className="flex max-w-3xl flex-col gap-3">
          {standing.map((device) => (
            <KioskDeviceRow key={device.id} device={device} now={now} showPairedBy />
          ))}
        </ul>
      )}
      {retired.length > 0 ? (
        <div className="flex flex-col gap-3">
          <button
            type="button"
            aria-expanded={showRetired}
            onClick={() => setShowRetired((shown) => !shown)}
            className="self-start text-xs text-ink-400 underline-offset-2 hover:text-ink-200 hover:underline"
          >
            {showRetired
              ? t('hideRetiredKiosks')
              : t('showRetiredKiosks', { count: retired.length })}
          </button>
          {showRetired ? (
            <ul className="flex max-w-3xl flex-col gap-3">
              {retired.map((device) => (
                <KioskDeviceRow key={device.id} device={device} now={now} showPairedBy />
              ))}
            </ul>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}

/**
 * The job: six characters off a screen across the room.
 *
 * The field is set at the size of what it receives and capped to its own
 * content above `lg`, because a `maxlength=6` box the width of a laptop lies
 * about what it wants. Below `lg` it takes the column and the button takes it
 * too — the thumb is the input device and the button is where the hand ends up.
 */
function PairForm({ blocked }: { blocked: boolean }) {
  const t = useTranslations('KioskPair');
  const id = useId();
  const [code, setCode] = useState('');
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const [outcome, setOutcome] = useState<Outcome>(null);

  const approve = async () => {
    if (busy || code.trim().length === 0) return;
    setBusy(true);
    setOutcome(null);
    try {
      const named = kioskName(name);
      const { data } = await approveKioskPairing({
        code: code.trim(),
        ...(named === null ? {} : { name: named }),
      });
      setOutcome(data.status);
      if (data.status === 'approved') {
        setCode('');
        setName('');
      }
    } catch {
      setOutcome('failed');
    } finally {
      setBusy(false);
    }
  };

  const verdict = outcome ? OUTCOME_LINES[outcome] : null;

  return (
    <section className="flex flex-col gap-3">
      <form
        className="flex flex-col gap-3"
        onSubmit={(event) => {
          event.preventDefault();
          void approve();
        }}
      >
        {/* Read before the six characters are typed rather than after them: a
            code lives ten minutes, and finding out from the block below that
            none of them can work is a wasted trip to the lobby and back. */}
        {blocked ? (
          <p className="max-w-prose text-sm text-danger-400">
            {t('blocked')}
          </p>
        ) : null}

        <div className="flex flex-col gap-3 lg:flex-row lg:items-end lg:gap-4">
          <div className="flex min-w-0 flex-col gap-1.5 pointer-fine:gap-1">
            <label htmlFor={id} className="text-sm font-medium text-ink-200">
              {t('codeLabel')}
            </label>
            {/* `indent-[0.2em]` puts back what the tracking takes: letter-spacing
                is applied after the last glyph too, so a centred six-character
                value sits half a space left of the box's middle without it. */}
            <input
              id={id}
              aria-describedby={`${id}-hint`}
              value={code}
              onChange={(event) => setCode(typedCode(event.target.value))}
              autoCapitalize="characters"
              autoComplete="off"
              autoCorrect="off"
              spellCheck={false}
              placeholder={'•'.repeat(CODE_LENGTH)}
              className="w-full rounded-xl bg-ink-800 px-4 py-3 text-center font-mono text-3xl tracking-[0.2em] indent-[0.2em] text-ink-50 ring-1 ring-ink-600 placeholder:text-ink-400 focus:ring-2 focus:ring-brand-400 focus:outline-none disabled:opacity-50 lg:max-w-[7em]"
            />
          </div>
          {/*
           * A disabled primary that keeps its brand identity, so it reads as
           * waiting for a code rather than as furniture. The shared
           * `disabled:bg-ink-800` would make it the same grey as the secondary
           * buttons further down the page — which are enabled, and would
           * therefore out-shout the one control this screen exists for.
           */}
          <Button
            type="submit"
            size="lg"
            fullWidth
            disabled={busy || code.trim().length < CODE_LENGTH}
            className="min-h-12 disabled:bg-brand-500/10 disabled:text-brand-300 lg:w-auto"
          >
            {busy ? t('approving') : t('approve')}
          </Button>
        </div>

        {/* Below the code and quieter than it: the six characters are the
            job, and a name is something whoever is pairing may know — *Lobby*
            — or may leave for the core team, who can rename it on this page. */}
        <TextField
          className="lg:max-w-sm"
          label={t('nameLabel')}
          hint={t('nameHint')}
          value={name}
          maxLength={KIOSK_NAME_MAX}
          autoComplete="off"
          onChange={(event) => setName(event.target.value)}
        />

        {/* One line, one place: the verdict replaces the hint rather than
            arriving beneath it, so the page does not move under a thumb while
            somebody is looking at the kiosk rather than at their phone. */}
        <p
          id={`${id}-hint`}
          aria-live="polite"
          className={cn(
            'max-w-prose text-sm leading-snug',
            verdict?.tone === 'good'
              ? 'text-present-400'
              : verdict?.tone === 'bad'
                ? 'text-danger-400'
                : 'text-ink-400',
          )}
        >
          {verdict ? t(verdict.line) : t('codeHint')}
        </p>
      </form>
    </section>
  );
}

/**
 * A pairing link for a tablet that will come up with nobody standing at it.
 *
 * The pairing form above assumes a volunteer holding a tablet that is already
 * showing six characters. A managed tablet is the other shape entirely — reset
 * in an office, staged from `docs/tablet-management.md`, booting into the kiosk
 * by itself — so the pairing is minted ready and travels in the tablet's start
 * URL instead.
 *
 * Core and up only, not because the act needs more authority than approving a
 * code does (it does not — both are `requireMember` on the server) but because
 * staging tablets is their job and this page is already dense for everyone
 * else.
 *
 * The link is held in state and never anywhere else. It is a credential: any
 * device that opens it becomes a kiosk, and the warning under it says so in
 * those words rather than in security language nobody reads.
 */
function StagingLinkSection() {
  const t = useTranslations('KioskPair');
  const [link, setLink] = useState<string | null>(null);
  const [name, setName] = useState('');
  const [problem, setProblem] = useState<'busy' | 'failed' | null>(null);
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);

  const make = async () => {
    if (busy) return;
    setBusy(true);
    setProblem(null);
    setCopied(false);
    try {
      const named = kioskName(name);
      const { data } = await createKioskPairingLink(named === null ? {} : { name: named });
      if (data.status === 'busy') {
        setLink(null);
        setProblem('busy');
        return;
      }
      setLink(`${window.location.origin}/kiosk?pair=${data.code}.${data.secret}`);
    } catch {
      setLink(null);
      setProblem('failed');
    } finally {
      setBusy(false);
    }
  };

  const copy = async () => {
    if (!link) return;
    try {
      await navigator.clipboard.writeText(link);
      setCopied(true);
    } catch {
      // The value is on screen and selectable. A failed copy is not a failure
      // worth a red line on a page somebody is using to set a tablet up.
    }
  };

  return (
    <section className="flex flex-col gap-2">
      <h2 className="text-sm font-semibold text-ink-200">{t('stagingHeading')}</h2>
      <p className="max-w-prose text-sm text-ink-400">{t('stagingWhat')}</p>

      {/* Staging is often several tablets in a row, so the name stays for the
          next link rather than clearing: change it, make another. */}
      <TextField
        label={t('nameLabel')}
        hint={t('stagingNameHint')}
        value={name}
        maxLength={KIOSK_NAME_MAX}
        autoComplete="off"
        onChange={(event) => setName(event.target.value)}
      />

      {link ? (
        <>
          {/* `break-all` because it is one unbroken token and a lobby laptop is
              not wide. `select-all` so a failed clipboard still leaves one tap
              between the reader and the value. */}
          <code className="block rounded-lg bg-ink-800 px-3 py-2 font-mono text-xs break-all select-all text-ink-100">
            {link}
          </code>
          <p className="max-w-prose text-xs leading-relaxed text-warn-400">
            {t('stagingShownOnce')}
          </p>
          <div className="flex flex-wrap gap-2">
            <Button variant="secondary" onClick={() => void copy()}>
              {copied ? t('stagingCopied') : t('stagingCopy')}
            </Button>
            <Button variant="ghost" disabled={busy} onClick={() => void make()}>
              {busy ? t('stagingMaking') : t('stagingAgain')}
            </Button>
          </div>
        </>
      ) : (
        <div>
          <Button variant="secondary" disabled={busy} onClick={() => void make()}>
            {busy ? t('stagingMaking') : t('stagingMake')}
          </Button>
        </div>
      )}

      {problem ? (
        <p aria-live="polite" className="max-w-prose text-sm text-danger-400">
          {t(problem === 'busy' ? 'stagingBusy' : 'stagingFailed')}
        </p>
      ) : null}
    </section>
  );
}

interface SigningState {
  status: KioskStatus | null;
  checkedAt: Date | null;
  checking: boolean;
  check: () => void;
}

/**
 * Whether this deployment can sign kiosk tokens.
 *
 * Asked on open, and again whenever somebody presses the button. A failure is
 * left silent: it means the question could not be put, which is not the same as
 * an answer of "broken" and must not be dressed up as one.
 *
 * `checkedAt` is the client's own record of when it last asked, which is the
 * fact the reader wants — the loop this serves is grant the role in another
 * tab, come back, check again, and an IAM grant takes a minute or two to
 * propagate. Without a time, two consecutive refusals are the same pixels and
 * the button looks broken.
 */
function useSigningStatus(enabled: boolean): SigningState {
  const [status, setStatus] = useState<KioskStatus | null>(null);
  const [checkedAt, setCheckedAt] = useState<Date | null>(null);
  const [checking, setChecking] = useState(false);
  const live = useRef(true);

  useEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
    };
  }, []);

  const check = useCallback(async () => {
    if (!enabled) return;
    setChecking(true);
    try {
      const { data } = await getKioskStatus();
      if (!live.current) return;
      setStatus(data);
      setCheckedAt(new Date());
    } catch {
      if (live.current) setStatus(null);
    } finally {
      if (live.current) setChecking(false);
    }
  }, [enabled]);

  useEffect(() => {
    void check();
  }, [check]);

  return { status, checkedAt, checking, check: () => void check() };
}

/**
 * How long ago the deployment was asked.
 *
 * "0 seconds ago" is what a strict relative time says about a check that has
 * just landed, which is both ugly and the state this line spends its first
 * minute in. Under three quarters of a minute it is "just now"; after that the
 * app's ordinary relative wording takes over, because by then the number is the
 * point — this line is read by somebody waiting on an IAM grant to propagate.
 */
const JUST_NOW_MS = 45_000;

function describeCheck(
  t: (key: 'justNow') => string,
  strings: TimeStrings,
  at: Date,
): string {
  return Date.now() - at.getTime() < JUST_NOW_MS ? t('justNow') : formatRelative(strings, at);
}

/** The deployment's own answer, and the errand it hands over when it is no. */
function SigningSection({ status, checkedAt, checking, check }: SigningState) {
  const t = useTranslations('KioskPair');
  const timeStrings = useTimeStrings();
  const [copied, setCopied] = useState<CopyState>('idle');
  const copyTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  // So "checked 20 seconds ago" becomes "2 minutes ago" while somebody is off
  // in another tab granting the role. Without it the line is frozen at the
  // moment of the call and quietly lies for as long as the page is open.
  useNow(30_000);

  useEffect(() => {
    return () => {
      if (copyTimer.current) clearTimeout(copyTimer.current);
    };
  }, []);

  /*
   * The command is on screen either way, so a clipboard that refuses (http
   * origins, some in-app browsers) is worth saying out loud rather than
   * silently doing nothing: the reader can still select it by hand.
   */
  const copyCommand = async () => {
    const command = status?.command;
    if (!command) return;
    const flash = (state: CopyState) => {
      setCopied(state);
      if (copyTimer.current) clearTimeout(copyTimer.current);
      copyTimer.current = setTimeout(() => setCopied('idle'), COPY_FEEDBACK_MS);
    };
    if (!navigator.clipboard) {
      flash('failed');
      return;
    }
    try {
      await navigator.clipboard.writeText(command);
      flash('copied');
    } catch {
      flash('failed');
    }
  };

  if (!status) return null;

  const verdict =
    status.state === 'ok'
      ? { line: t('readyToPair'), tone: 'text-ink-100' }
      : status.state === 'denied'
        ? { line: t('cannotSign'), tone: 'text-danger-400' }
        : { line: t('signingUnverified'), tone: 'text-warn-400' };

  const projectDetails = (
    <dl className="flex flex-col gap-2 text-xs lg:flex-row lg:gap-8">
      <div className="flex flex-col gap-0.5">
        <dt className="text-ink-500">{t('project')}</dt>
        <dd className="font-mono text-ink-200">{status.project ?? t('unknown')}</dd>
      </div>
      <div className="flex flex-col gap-0.5">
        <dt className="text-ink-500">{t('serviceAccount')}</dt>
        <dd className="break-all font-mono text-ink-200">{status.serviceAccount ?? t('unknown')}</dd>
      </div>
    </dl>
  );

  return (
    <section className="flex flex-col gap-2">
      <h2 className="text-sm font-semibold text-ink-200">{t('deploymentHeading')}</h2>
      <div className="flex flex-col gap-3">
        <div className="flex flex-col gap-1">
          <p className={cn('text-sm font-semibold', verdict.tone)}>{verdict.line}</p>
          <p
            className={cn(
              'max-w-prose text-xs leading-relaxed',
              status.problem ? 'text-ink-300' : 'text-ink-400',
            )}
          >
            {status.problem
              ? status.remedy
                ? t('problemWithRemedy', { problem: status.problem, remedy: status.remedy })
                : status.problem
              : t('signingOk')}
          </p>
        </div>

        {/* The remedy sits above the command rather than under it: the command
            is read and copied, the buttons are aimed at, and on a phone the
            block runs past the thumb bar. What passes under it should be the
            reference material, not the control this loop presses twice. */}
        <div className="flex flex-col gap-2">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
            {status.command ? (
              <Button variant="ghost" onClick={() => void copyCommand()} className="ring-1 ring-ink-700">
                {t('copyCommand')}
              </Button>
            ) : null}
            <Button
              variant="ghost"
              onClick={check}
              loading={checking}
              className="ring-1 ring-ink-700"
            >
              {t('checkAgain')}
            </Button>
          </div>
          <p aria-live="polite" className="min-h-5 text-xs leading-relaxed text-ink-400">
            {copied === 'copied'
              ? t('commandCopied')
              : copied === 'failed'
                ? t('copyFailed')
                : checking
                  ? t('checking')
                  : checkedAt
                    ? t('checkedAt', { when: describeCheck(t, timeStrings, checkedAt) })
                    : ''}
          </p>
        </div>

        {status.command ? (
          /*
           * Selectable and wrapped at its own continuations: a broken line in a
           * gcloud command is a command that fails halfway, and a browser left
           * to choose the break puts it inside the service account's own
           * address. `select-text` opts back out of the app-wide selection lock
           * in src/index.css, for the same reason the copy button announces its
           * own failure. It hangs into the gutter above `lg`, where there is
           * one; below `lg` it keeps the page's single left edge.
           */
          <pre className="w-fit select-text whitespace-pre-wrap break-words rounded-lg bg-ink-900 px-3 py-2 font-mono text-xs leading-relaxed text-ink-200 ring-1 ring-ink-800 lg:-mx-3">
            {status.command}
          </pre>
        ) : null}

        {status.state === 'ok' ? (
          <details className="text-xs text-ink-400">
            <summary className="cursor-pointer select-none hover:text-ink-200">
              {t('technicalDetails')}
            </summary>
            <div className="mt-2">{projectDetails}</div>
          </details>
        ) : (
          projectDetails
        )}
      </div>
    </section>
  );
}

/**
 * The question somebody actually arrives with, answered where they arrive.
 *
 * Every one of these is a fact the app already knew, and none of them is a
 * call — which is why this is not behind the core gate. Two of the two are a
 * counselor's failure modes: she pairs the iPad, it says approved, and the
 * lobby screen keeps asking, because installing it to the home screen gave it
 * storage of its own. The third cause a kiosk waits — a code that expired
 * before it was typed — is not here on purpose: it cannot be why a kiosk that
 * *accepted* a code is still waiting, and it is already said twice beside the
 * field, at rest and on refusal.
 */
function StuckKioskSection({ granted, className }: { granted: boolean; className?: string }) {
  const t = useTranslations('KioskPair');
  return (
    <section className={cn('flex flex-col gap-2', className)}>
      <h2 className="text-sm font-semibold text-ink-200">
        {t('stuckHeading')}
      </h2>
      {/* Sequenced behind the grant rather than withheld: after it propagates,
          these two are exactly what is left. */}
      {granted ? null : (
        <p className="max-w-prose text-xs leading-relaxed text-ink-300">
          {t('stuckPending')}
        </p>
      )}
      <ul
        className={cn(
          'flex max-w-prose flex-col gap-2 text-xs leading-relaxed text-ink-400',
          !granted && 'mt-1',
        )}
      >
        <li>
          {t('stuckHomeScreen')}
        </li>
        <li>
          {t('stuckDeactivated')}
        </li>
      </ul>
    </section>
  );
}

/**
 * The search-by-phone index.
 *
 * It rebuilds itself nightly and whenever a kiosk finds it stale, so the button
 * exists for exactly one moment: a family's number was just fixed upstream and
 * they are standing at the kiosk now.
 */
function PhoneSearchSection() {
  const t = useTranslations('KioskPair');
  const { show } = useToast();
  const [rebuilding, setRebuilding] = useState(false);

  const rebuild = async () => {
    if (rebuilding) return;
    setRebuilding(true);
    try {
      const { data } = await refreshKioskPhoneIndex({ force: true });
      show(t('rebuilt', { students: data.students, entries: data.entries }), {
        tone: 'success',
      });
    } catch {
      show(t('rebuildFailed'), {
        tone: 'error',
      });
    } finally {
      setRebuilding(false);
    }
  };

  return (
    <section className="flex flex-col gap-2">
      <h2 className="text-sm font-semibold text-ink-200">{t('phoneSearchHeading')}</h2>
      <p className="max-w-prose text-xs leading-relaxed text-ink-400">
        {t('phoneSearchNote')}
      </p>
      <div>
        <Button
          variant="ghost"
          onClick={() => void rebuild()}
          loading={rebuilding}
          className="ring-1 ring-ink-700"
        >
          {t('rebuildIndex')}
        </Button>
      </div>
    </section>
  );
}
