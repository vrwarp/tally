/**
 * Break glass, as an admin sees it: a red notice on every screen when a kiosk
 * has been refused on permissions, and the switch with its list on the Kiosk
 * page. Temporary, for the move to groups — see functions/src/kiosk/breakGlass.ts.
 */
import { useCallback, useState } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { useTranslations } from 'use-intl';
import { Button } from '@/components/ui';
import { useAuth } from '@/context/authContext';
import { useBreakGlass } from '@/hooks/useBreakGlass';
import { useNow } from '@/hooks/useNow';
import { useTimeFormats } from '@/hooks/useTimeFormats';
import { changeKioskBreakGlass } from '@/services/functions';
import type { BreakGlassRow } from '@/services/kioskBreakGlass';
import { kioskLabel } from '@/services/kioskDevices';

const labelOf = (row: BreakGlassRow) => kioskLabel({ id: row.deviceId, name: row.name });

function useChange() {
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const change = async (to: 'open' | 'close' | 'seen') => {
    setBusy(true);
    setFailed(false);
    try {
      await changeKioskBreakGlass({ change: to });
    } catch {
      setFailed(true);
    } finally {
      setBusy(false);
    }
  };
  return { busy, failed, change };
}

export function BreakGlassNotice() {
  const t = useTranslations('BreakGlass');
  const { can } = useAuth();
  const state = useBreakGlass(can('admin'));
  const now = useNow(30_000);
  const { dateTime } = useTimeFormats();
  const { busy, failed, change } = useChange();
  if (!state || state.unseen.length === 0) return null;

  // One sentence a kiosk, about the latest thing it was refused.
  const latest = new Map<string, BreakGlassRow>();
  for (const row of state.unseen) if (!latest.has(row.deviceId)) latest.set(row.deviceId, row);
  const open = state.until !== null && state.until > now;
  const stopped = [...latest.values()].some((row) => !row.letThrough);

  return (
    <div role="alert" className="flex flex-col gap-3 bg-danger-600 px-4 py-4 text-base text-white">
      {[...latest.values()].map((row) => (
        <p key={row.deviceId} className="font-semibold">
          {t(row.letThrough ? 'letThrough' : 'refused', {
            // An id is no use to somebody in a lobby. The list has it.
            kiosk: row.name ?? t('unnamed'),
            time: dateTime(row.lastAt),
          })}
        </p>
      ))}
      <div className="flex flex-wrap items-center gap-3">
        {stopped && !open ? (
          <Button variant="secondary" disabled={busy} onClick={() => void change('open')}>
            {t('openDay')}
          </Button>
        ) : null}
        <Button variant="secondary" disabled={busy} onClick={() => void change('seen')}>
          {t('seen')}
        </Button>
        <Link to="/pair-kiosk#break-glass" className="font-medium underline underline-offset-2">
          {t('what')}
        </Link>
      </div>
      {failed ? <p>{t('failed')}</p> : null}
    </div>
  );
}

export function BreakGlassSection() {
  const t = useTranslations('BreakGlass');
  const { hash } = useLocation();
  // The notice links here, and the router does not scroll to a hash.
  const arrive = useCallback(
    (section: HTMLElement | null) => {
      if (hash === '#break-glass') section?.scrollIntoView?.();
    },
    [hash],
  );
  const { can } = useAuth();
  const state = useBreakGlass(can('admin'));
  const now = useNow(30_000);
  const { dateTime } = useTimeFormats();
  const { busy, failed, change } = useChange();
  if (!state) return null;
  const open = state.until !== null && state.until > now;

  return (
    <section
      id="break-glass"
      ref={arrive}
      className="flex scroll-mt-20 flex-col gap-3 border-t border-ink-800 pt-6"
    >
      <h2 className="text-sm font-semibold text-ink-200">{t('heading')}</h2>
      <p className="max-w-prose text-sm text-ink-400">{t('explain')}</p>
      <div className="flex flex-wrap items-center gap-3">
        <span className="text-sm font-semibold text-ink-100">
          {open ? t('on', { time: dateTime(state.until!) }) : t('off')}
        </span>
        <Button
          variant="secondary"
          disabled={busy}
          onClick={() => void change(open ? 'close' : 'open')}
        >
          {open ? t('turnOff') : t('openDay')}
        </Button>
      </div>
      {failed ? <p className="text-sm text-danger-400">{t('failed')}</p> : null}
      {state.rows.length === 0 ? (
        <p className="text-sm text-ink-400">{t('none')}</p>
      ) : (
        <ul className="flex max-w-3xl flex-col gap-2">
          {state.rows.map((row) => (
            <li key={row.id} className="text-sm text-ink-300">
              <span className="font-semibold text-ink-100">{labelOf(row)}</span>
              {' · '}
              {t('line', {
                what: t(`use.${row.use}`),
                count: row.count,
                time: dateTime(row.lastAt),
              })}
              {' · '}
              <span className={row.letThrough ? undefined : 'font-semibold text-danger-400'}>
                {t(row.letThrough ? 'through' : 'stopped')}
              </span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
