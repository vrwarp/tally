/**
 * A freshly minted invite link, shown the one time it can be shown.
 *
 * Tally stores a hash of the token and nothing else, so the string in
 * `minted.token` exists in this component and nowhere else in the world. That
 * single fact shapes everything here:
 *
 * - It replaces the form rather than sitting beside it, and it goes away on a
 *   deliberate **Done**. Nothing dismisses it on a timer, and no other control
 *   on the card can navigate over it.
 * - It says out loud that this is the only showing, and where a new one comes
 *   from — **Extend** on the row, which mints a fresh token and retires this
 *   one. A person who has lost a link should not be left wondering whether
 *   they are looking for it in the wrong place.
 * - The URL is a selectable field as well as a Copy button, because a
 *   clipboard that refuses (http origins, some in-app browsers) must not leave
 *   somebody with a token they can see and cannot take.
 *
 * The same panel serves all three ways a token appears — created, extended,
 * turned into a QR — because they are the same object with different lifetimes,
 * and a person who has learned to read one has learned to read all three.
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { Button } from '@/components/ui';
import { ROLE_LABEL } from '@/features/team/Identity';
import type { InviteLife } from '@/services/functions';
import type { Role } from '@/types';
import { useNow } from '@/hooks/useNow';
import { useTimeFormats } from '@/hooks/useTimeFormats';
import { useLocale, useTranslations } from 'use-intl';

/** How long "Copied" stays up. Long enough to read, short enough not to lie. */
const COPIED_FEEDBACK_MS = 2000;

export interface MintedLink {
  /** The invitation's new id — a re-mint gives the row a new one. */
  id: string;
  token: string;
  /** Epoch millis, from the server. */
  expiresAt: number;
  /** Who the inviter said it was for. */
  label: string;
  /** `qr` is the ten-minute token, minted because both people are in the room. */
  life: InviteLife;
  /** What it lets them in as. Said only when that is more than counselor. */
  role: Role;
  /** The gatherings the link will place them on, by title. Often empty. */
  gatherings: readonly string[];
  /** Extend or QR: making this one ended the link that may already be sent. */
  replaces?: boolean;
}

/**
 * The QR, drawn from a module grid rather than fetched as an image.
 *
 * Black on white, always, whatever the app's theme is doing around it: a
 * scanner looks for a dark pattern on a light field, and an inverted QR is one
 * a good half of phone cameras will not read at all. The white border is the
 * quiet zone `qrPath` leaves — four modules of nothing, without which the
 * pattern has no edge to be found by.
 *
 * The path arrives already built, from the same dynamic import that drew the
 * symbol: `qrPath` lives beside the encoder, and pulling it in statically here
 * would put the encoder's bytes back into the bundle this import exists to
 * keep them out of.
 *
 * A step smaller on a phone. At 224px the square's bottom edge landed on the
 * tab bar, so the thing being held out to somebody was cut off by the app's
 * own navigation; 192px is still about three pixels a module, which is a
 * comfortable read for a camera held at arm's length.
 */
function QrSquare({ path, label }: { path: { d: string; extent: number }; label: string }) {
  const { d, extent } = path;
  return (
    <svg
      role="img"
      aria-label={label}
      viewBox={`0 0 ${extent} ${extent}`}
      className="h-48 w-48 rounded-xl bg-white sm:h-56 sm:w-56"
      shapeRendering="crispEdges"
    >
      <path d={d} fill="#000" />
    </svg>
  );
}

/** What the QR is doing: nothing yet, working, drawn, or beyond this encoder. */
type QrState =
  | { status: 'idle' }
  | { status: 'loading' }
  | { status: 'ready'; path: { d: string; extent: number } }
  | { status: 'failed' };

export function InviteLinkPanel({
  minted,
  usedBy = null,
  onDismiss,
}: {
  minted: MintedLink;
  /** Who has joined with this link while it was on screen, once somebody has. */
  usedBy?: string | null;
  onDismiss: () => void;
}) {
  const t = useTranslations('Team');
  const tCommon = useTranslations('Common');
  const time = useTimeFormats();
  const locale = useLocale();
  const names = useMemo(
    () => new Intl.ListFormat(locale, { style: 'long', type: 'conjunction' }),
    [locale],
  );
  const [copied, setCopied] = useState<'idle' | 'copied' | 'failed'>('idle');
  const [qr, setQr] = useState<QrState>({ status: 'idle' });
  const copyTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const square = useRef<HTMLDivElement>(null);
  const field = useRef<HTMLTextAreaElement>(null);

  const url = `${window.location.origin}/join/${minted.token}`;
  const expiresAt = new Date(minted.expiresAt);
  // Ten minutes is short enough to run out while the phone is being held up,
  // and a dead code looks exactly like a live one to whoever is scanning it.
  const now = useNow(minted.life === 'qr' ? 5_000 : 30_000);
  const expired = now.getTime() >= minted.expiresAt;

  useEffect(() => () => {
    if (copyTimer.current) clearTimeout(copyTimer.current);
  }, []);

  /*
   * Moved to when a token appears. Extend sits on a row that can be a screen
   * below this panel, and the press has already retired the link that was sent:
   * without this the new one arrives out of sight, and unannounced.
   */
  useEffect(() => {
    heading.current?.focus();
  }, [minted.token]);

  /*
   * A QR that was drawn for the previous token must never be left on screen
   * beside a new one: pressing QR on a row re-mints, and the old square would
   * then be a picture of a link that has just stopped working.
   *
   * A ten-minute token draws itself. Somebody who pressed **QR** on a row has
   * already said what they want, and the clock on that token started at the
   * mint rather than at the press — making them ask a second time spends the
   * thing they were given.
   */
  useEffect(() => {
    setCopied('idle');
    if (minted.life !== 'qr') {
      setQr({ status: 'idle' });
      return;
    }
    let live = true;
    setQr({ status: 'loading' });
    void (async () => {
      try {
        const { encodeQr, qrPath } = await import('@/lib/qr');
        const { modules } = encodeQr(`${window.location.origin}/join/${minted.token}`);
        if (live) setQr({ status: 'ready', path: qrPath(modules) });
      } catch {
        if (live) setQr({ status: 'failed' });
      }
    })();
    return () => {
      live = false;
    };
  }, [minted.token, minted.life]);

  /*
   * Scrolled to when it appears, because a code you cannot see all of is a
   * code that will not decode.
   *
   * On a phone the panel sits far enough down the Team screen that the
   * square's bottom third lands under the tab bar — and the posture this
   * button exists for is holding the phone out at arm's length, which is
   * exactly when scrolling with the other hand is not available.
   */
  useEffect(() => {
    if (qr.status !== 'ready') return;
    square.current?.scrollIntoView({ block: 'center', behavior: 'smooth' });
  }, [qr.status]);

  const flash = (state: 'copied' | 'failed') => {
    setCopied(state);
    if (copyTimer.current) clearTimeout(copyTimer.current);
    copyTimer.current = setTimeout(() => setCopied('idle'), COPIED_FEEDBACK_MS);
  };

  const copy = async () => {
    if (!navigator.clipboard) {
      // Select it instead, so the next act is a long-press rather than
      // twenty-two characters read off the glass.
      field.current?.select();
      flash('failed');
      return;
    }
    try {
      await navigator.clipboard.writeText(url);
      flash('copied');
    } catch {
      field.current?.select();
      flash('failed');
    }
  };

  const share = async () => {
    try {
      await navigator.share({ title: t('shareTitle'), text: t('shareText'), url });
    } catch {
      /* Dismissed the sheet, or the platform refused. Neither is news: the
         link is still on screen with Copy beside it. */
    }
  };

  /*
   * The encoder is ~6KB and most invitations never become a QR — the link goes
   * into a text message and that is the end of it — so it is fetched on the
   * press rather than bundled into the screen. See `src/lib/qr.ts`.
   */
  const showQr = async () => {
    setQr({ status: 'loading' });
    try {
      const { encodeQr, qrPath } = await import('@/lib/qr');
      setQr({ status: 'ready', path: qrPath(encodeQr(url).modules) });
    } catch {
      setQr({ status: 'failed' });
    }
  };

  if (usedBy || expired) {
    return (
      <div className="flex flex-col items-start gap-3 border-b border-ink-800 px-4 py-3">
        <h3 ref={heading} tabIndex={-1} className="text-sm font-semibold text-ink-50">
          {t('linkReadyTitle', { label: minted.label })}
        </h3>
        <p role="status" className={usedBy ? 'text-sm text-ink-300' : 'text-sm text-warn-400'}>
          {usedBy ? t('linkUsedNow', { name: usedBy }) : t('linkRanOut')}
        </p>
        <Button variant="secondary" onClick={onDismiss}>
          {tCommon('done')}
        </Button>
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-3 border-b border-ink-800 px-4 py-3">
      <div>
        <h3
          ref={heading}
          tabIndex={-1}
          className="scroll-mt-20 text-sm font-semibold text-ink-50 focus:outline-none"
        >
          {t('linkReadyTitle', { label: minted.label })}
        </h3>
        <p className="mt-0.5 text-xs text-ink-400">
          {minted.life === 'qr'
            ? t('linkLifeQr', { when: time.relative(expiresAt, now) })
            : t('linkLifeLink', { when: time.weekdayDate(expiresAt) })}
        </p>
        {/*
          * What the link puts them on, restated after the press.
          *
          * The form says this before the press, in a line that on a phone sits
          * under the keyboard while the form's one field has focus — and the
          * keyboard's own Go key is that form's submit. So the person who
          * needs the sentence most is the one who never sees it there. Here it
          * cannot be missed, and the link has not been sent yet.
          */}
        <p className="mt-0.5 text-xs text-ink-400">
          {minted.gatherings.length > 0
            ? t('linkPutsOn', { gatherings: names.format([...minted.gatherings]) })
            : t('linkPutsOnNothing')}
        </p>
        {/* Extending makes this the reader's word for it, on a row whose role
            somebody else may have picked. */}
        {minted.role === 'core' || minted.role === 'admin' ? (
          <p className="mt-0.5 text-xs text-ink-400">
            {t('linkRole', { role: t(ROLE_LABEL[minted.role]) })}
          </p>
        ) : null}
        {minted.replaces ? (
          <p className="mt-0.5 text-xs text-warn-400">{t('linkReplacesOld')}</p>
        ) : null}
      </div>

      {/*
        * Wrapped, not scrolled. A single-line field clipped this mid-token
        * against its own right edge with no ellipsis — on the one screen in the
        * app that says out loud the value can never be shown again. Somebody
        * who does not trust Copy, or whose clipboard refused, reads it off the
        * glass, and half a token is a different link.
        */}
      <textarea
        ref={field}
        readOnly
        rows={2}
        value={url}
        aria-label={t('linkFieldLabel')}
        onFocus={(event) => event.currentTarget.select()}
        className="w-full resize-none break-all rounded-xl bg-ink-950 px-3 py-2.5 font-mono text-xs leading-relaxed text-ink-100 ring-1 ring-ink-700 focus:outline-none focus:ring-2 focus:ring-brand-400"
      />

      {/* Above the controls, not below them. It is the reason the row exists —
          an admin who reads Copy, Show QR and Done first has already decided
          what to press by the time they meet the sentence that says what Done
          costs. */}
      <p className="text-xs leading-snug text-ink-400">{t('linkShownOnce')}</p>

      <div className="flex flex-wrap items-center gap-2">
        <Button onClick={() => void copy()}>
          {copied === 'copied' ? t('copied') : t('copy')}
        </Button>
        {/* Only where the platform actually has a share sheet. A button that
            opens nothing is worse than one that was never offered. */}
        {typeof navigator.share === 'function' ? (
          <Button variant="secondary" onClick={() => void share()}>
            {t('share')}
          </Button>
        ) : null}
        {qr.status === 'idle' || qr.status === 'failed' ? (
          <Button variant="secondary" onClick={() => void showQr()}>
            {t('showQr')}
          </Button>
        ) : (
          /* The same weight as Show QR. A toggle whose two states wear
             different chrome makes the open state look like the weaker one,
             and the row's rhythm collapses the moment the code appears. */
          <Button variant="secondary" onClick={() => setQr({ status: 'idle' })}>
            {t('hideQr')}
          </Button>
        )}
        <Button variant="ghost" className="ml-auto" onClick={onDismiss}>
          {tCommon('done')}
        </Button>
      </div>

      {copied === 'failed' ? (
        <p role="status" className="text-xs text-warn-400">
          {t('copyByHand')}
        </p>
      ) : null}

      {qr.status === 'loading' ? (
        <p role="status" className="text-xs text-ink-400">
          {t('qrLoading')}
        </p>
      ) : null}
      {qr.status === 'failed' ? (
        <p role="status" className="text-xs text-warn-400">
          {t('qrFailed')}
        </p>
      ) : null}
      {qr.status === 'ready' ? (
        /*
         * The sentence goes above the square, and the square sits on the
         * card's own left edge.
         *
         * Both for the same reason. On a phone the code's bottom edge lands on
         * the tab bar, so anything under it is below the fold — and what was
         * under it was the line distinguishing a square that is safe to hold
         * up from a fortnight-long credential drawn as a picture. The admin
         * was holding the phone out with that sentence off screen. Two
         * lifetimes, two sentences: **Show QR** on a fourteen-day link draws
         * that link, and saying "ten minutes" over it would be a security
         * claim the token does not honour.
         */
        <div ref={square} className="flex flex-col items-start gap-2">
          <p className="text-xs leading-snug text-ink-400">
            {minted.life === 'qr' ? t('qrExplain') : t('qrExplainLink')}
          </p>
          <QrSquare path={qr.path} label={t('qrAlt', { label: minted.label })} />
        </div>
      ) : null}

    </div>
  );
}
