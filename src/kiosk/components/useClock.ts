/**
 * "6:41 PM", and one formatter for a whole list of them.
 *
 * `toLocaleTimeString` resolves its options into an `Intl.DateTimeFormat` on
 * every call, which is most of what formatting a time costs — so a staff list
 * with a time on each row was building one per row, and again for every row on
 * every render. The screens under this are lists: a Sunday of check-ins that
 * have not gone up yet, the gatherings on the chooser, the last few name tags.
 *
 * Held by the screen rather than by the module, so it lives exactly as long as
 * somebody is looking at it and follows the kiosk's language.
 */
import { useMemo } from 'react';

export function useClock(locale: string): (ms: number) => string {
  return useMemo(() => {
    const format = new Intl.DateTimeFormat(locale, { hour: 'numeric', minute: '2-digit' });
    return (ms: number) => format.format(ms);
  }, [locale]);
}
