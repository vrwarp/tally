/**
 * What the register says about a lobby kiosk that has gone quiet.
 *
 * When a kiosk set to this gathering goes quiet on its day, the check-ins and
 * pickups made there since are on the tablet, not on this list — and the
 * counselor holding the list is the one who needs to know that a child wearing
 * today's name tag was checked in (docs/kiosk-offline-recovery.md §7). No
 * counts: the owner chose the smaller option for counselors. Nothing at all
 * while every kiosk is reporting, or if the copy it reads is late or refused —
 * this is help, never a reason to draw an error on the register.
 *
 * Reads `kioskPresence/{chain}`, the one-way copy of the device rows that
 * anybody on the gathering may read, and judges it with the same rule the
 * event page uses (`quietOn`), so the two cannot tell different stories.
 */
import { useEffect, useState } from 'react';
import { useTranslations } from 'use-intl';
import { useTimeFormats } from '@/hooks/useTimeFormats';
import { quietOn } from '@/lib/kioskQuiet';
import { chainKey } from '@/lib/materialize';
import { subscribeKioskPresence, type KioskPresence } from '@/services/kioskPresence';
import type { TallyEvent } from '@/types';

/** One sentence for each kiosk gone quiet. See `BarNotice` for where they go. */
export function useQuietKiosks(event: TallyEvent | null, now: Date): string[] {
  const t = useTranslations('CheckIn');
  const time = useTimeFormats();
  const chain = event ? chainKey(event) : null;
  const [presence, setPresence] = useState<{ chain: string | null; kiosks: KioskPresence[] }>({
    chain: null,
    kiosks: [],
  });

  useEffect(() => {
    if (chain === null) return;
    return subscribeKioskPresence(chain, (kiosks) => setPresence({ chain, kiosks }));
  }, [chain]);

  // Another gathering's kiosks are not this one's, for the moment before its own arrive.
  if (!event || presence.chain !== chain) return [];
  return presence.kiosks
    .filter((kiosk) => quietOn(kiosk.lastSeenAt, event, now.getTime()))
    .map((kiosk) =>
      t('kioskQuiet', {
        named: kiosk.name ? 'yes' : 'no',
        kiosk: kiosk.name ?? '',
        when:
          kiosk.lastSeenAt!.toDateString() === now.toDateString()
            ? time.clock(kiosk.lastSeenAt!)
            : time.weekdayDate(kiosk.lastSeenAt!),
      }),
    );
}
