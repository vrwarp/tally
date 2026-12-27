/**
 * What the kiosks were refused on permissions, and whether they may go past it.
 * Written by functions/src/kiosk/breakGlass.ts, read by admins.
 */
import { collection, doc, onSnapshot, type Unsubscribe } from 'firebase/firestore';
import { db } from '@/lib/firebase';
import { kioskName } from '@/lib/kioskName';
import { paths } from '@/lib/paths';
import { toDateOrNull } from '@/services/converters';

/** The server's `BREAK_GLASS_USES`; each has a phrase under `BreakGlass.use`. */
const USES = [
  'records',
  'register',
  'standing',
  'roster',
  'search',
  'gatherings',
  'registration',
  'allergies',
] as const;
export type BreakGlassUseName = (typeof USES)[number];

export interface BreakGlassRow {
  id: string;
  deviceId: string;
  name: string | null;
  use: BreakGlassUseName;
  letThrough: boolean;
  count: number;
  lastAt: Date;
}

export interface BreakGlass {
  until: Date | null;
  /** Everything a kiosk was refused, latest first. */
  rows: BreakGlassRow[];
  /** The ones since an admin last said they had seen the notice. */
  unseen: BreakGlassRow[];
}

function toRow(id: string, data: Record<string, unknown>): BreakGlassRow | null {
  const lastAt = toDateOrNull(data.lastAt);
  const use = USES.find((known) => known === data.use);
  if (!lastAt || !use || typeof data.deviceId !== 'string') return null;
  return {
    id,
    deviceId: data.deviceId,
    name: kioskName(data.name),
    use,
    letThrough: data.letThrough === true,
    count: typeof data.count === 'number' ? data.count : 1,
    lastAt,
  };
}

export function subscribeBreakGlass(
  onChange: (state: BreakGlass) => void,
  onError: (error: Error) => void,
): Unsubscribe {
  let config: Record<string, unknown> | undefined;
  let rows: BreakGlassRow[] | null = null;
  let configRead = false;
  const say = () => {
    if (!configRead || rows === null) return;
    const seenAt = toDateOrNull(config?.seenAt)?.getTime() ?? 0;
    onChange({
      until: toDateOrNull(config?.until),
      rows,
      unseen: rows.filter((row) => row.lastAt.getTime() > seenAt),
    });
  };
  const stops = [
    onSnapshot(
      doc(db, paths.kioskBreakGlass()),
      (snapshot) => {
        configRead = true;
        config = snapshot.data();
        say();
      },
      onError,
    ),
    onSnapshot(
      collection(db, paths.kioskBreakGlassUsesCollection()),
      (snapshot) => {
        rows = snapshot.docs
          .flatMap((row) => toRow(row.id, row.data()) ?? [])
          .sort((a, b) => b.lastAt.getTime() - a.lastAt.getTime());
        say();
      },
      onError,
    ),
  ];
  return () => stops.forEach((stop) => stop());
}
