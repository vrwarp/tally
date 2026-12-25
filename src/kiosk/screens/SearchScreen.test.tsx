/**
 * What one letter costs the search screen, counted.
 *
 * Every assertion here is a render count, for the reason `renderTally.ts` gives:
 * a stopwatch cannot see one component leave a keystroke, and a count sees
 * exactly that on any machine. The screen's words and doors are covered by the
 * `KioskApp` suites, which drive the whole thing.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen } from '@/test/rtl';
import type { KioskBinding } from '@/kiosk/binding';
import type { Locale } from '@/lib/locales';
import type { KioskSearchOutcome } from '@/kiosk/search';
import { SearchScreen } from '@/kiosk/screens/SearchScreen';

const START = new Date(2026, 7, 12, 18, 30).getTime();

const BINDING: KioskBinding = {
  eventId: 'evt_1',
  title: 'Wednesday Night',
  startAtMs: START,
  endAtMs: START + 90 * 60_000,
  checkInOpensAtMs: START - 3_600_000,
  checkInClosesAtMs: START + 7_200_000,
} as KioskBinding;

const NOBODY = new Set<string>();
const NO_PINS: readonly Locale[] = [];

/** The app as this screen meets it: handlers rebuilt on every keystroke. */
function at(buffer: string, outcome: KioskSearchOutcome, pins = NO_PINS) {
  return (
    <SearchScreen
      binding={BINDING}
      buffer={buffer}
      onKey={vi.fn()}
      outcome={outcome}
      presentIds={NOBODY}
      checkedOutIds={NOBODY}
      tracksCheckOut={false}
      mark={null}
      onMark={noop}
      owedNotice={0}
      onOwedNotice={noop}
      offlineNotice={false}
      onOfflineNotice={noop}
      backdrop={false}
      refresh="idle"
      widening={false}
      onWiden={() => undefined}
      onPick={() => undefined}
      onRegister={() => undefined}
      onStaffGate={noop}
      pins={pins}
    />
  );
}

const noop = () => undefined;
const miss: KioskSearchOutcome = { mode: 'name', results: [] };
const found = (...names: string[]): KioskSearchOutcome => ({
  mode: 'name',
  results: names.map((firstName) => ({
    id: firstName,
    firstName,
    lastName: 'Alvarez',
    grade: null,
  })) as KioskSearchOutcome['results'],
});

let renders: Record<string, number>;

beforeEach(() => {
  renders = {};
  (window as { __kioskPerf?: unknown }).__kioskPerf = { renders };
});

afterEach(() => {
  delete (window as { __kioskPerf?: unknown }).__kioskPerf;
});

describe('SearchScreen, one letter at a time', () => {
  it('draws the language chips once however many letters are typed', () => {
    const view = render(at('R', found('Ramona', 'Rosa')));
    view.rerender(at('RA', found('Ramona')));
    view.rerender(at('RAM', found('Ramona')));

    expect(renders.SearchScreen).toBe(3);
    expect(renders.LanguagePicker).toBe(1);
  });

  it('keeps the chips out of the keystroke where the lobby has pinned its own', () => {
    const pins: readonly Locale[] = ['es-MX'];
    const view = render(at('R', found('Ramona', 'Rosa'), pins));
    view.rerender(at('RA', found('Ramona'), pins));
    view.rerender(at('RAM', found('Ramona'), pins));

    expect(renders.LanguagePicker).toBe(1);
  });

  it('leaves the no-match panel alone while the parent keeps typing', () => {
    const view = render(at('ZZ', miss));
    view.rerender(at('ZZQ', { ...miss }));
    view.rerender(at('ZZQX', { ...miss }));

    expect(screen.getByText('ZZQX')).toBeInTheDocument();
    expect(renders.NoMatchPanel).toBe(1);
  });
});
