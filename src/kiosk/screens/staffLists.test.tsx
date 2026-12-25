/**
 * The two other lists somebody types into, counted a letter at a time.
 *
 * Render counts for the reason `renderTally.ts` gives. What the screens say and
 * do is covered by `KioskApp.reprint.test.tsx` and `KioskApp.family.test.tsx`.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { render, screen } from '@/test/rtl';
import type { KioskStudent } from '@/kiosk/search';
import { ReprintScreen } from '@/kiosk/screens/ReprintScreen';
import { SiblingScreen } from '@/kiosk/screens/SiblingScreen';

function child(firstName: string, lastName: string): KioskStudent {
  return {
    id: `${firstName}-${lastName}`,
    firstName,
    lastName,
    grade: 4,
    searchName: `${firstName} ${lastName}`.toLowerCase(),
  } as KioskStudent;
}

const RAMONA = child('Ramona', 'Alvarez');
const RAMON = child('Ramon', 'Bell');
const ROSA = child('Rosa', 'Chen');
const NOBODY: ReadonlySet<string> = new Set();
const noop = () => undefined;

let renders: Record<string, number>;

beforeEach(() => {
  renders = {};
  (window as { __kioskPerf?: unknown }).__kioskPerf = { renders };
});

afterEach(() => {
  delete (window as { __kioskPerf?: unknown }).__kioskPerf;
});

describe('ReprintScreen, one letter at a time', () => {
  const at = (buffer: string, results: KioskStudent[], sentId: string | null = null) => (
    <ReprintScreen
      buffer={buffer}
      outcome={{ results, total: results.length }}
      presentIds={NOBODY}
      sentId={sentId}
      printerNeedsAttention={false}
      onKey={noop}
      onPick={() => undefined}
      onDone={noop}
    />
  );

  it('draws a row once for as long as its child stays on the list', () => {
    const view = render(at('R', [RAMONA, RAMON, ROSA]));
    view.rerender(at('RA', [RAMONA, RAMON]));
    view.rerender(at('RAM', [RAMONA, RAMON]));

    expect(screen.getByText('Ramon Bell')).toBeInTheDocument();
    expect(renders.ReprintRow).toBe(3);
  });

  it('redraws only the row whose name tag just went', () => {
    const view = render(at('RA', [RAMONA, RAMON]));
    view.rerender(at('RA', [RAMONA, RAMON], RAMONA.id));

    expect(renders.ReprintRow).toBe(3);
  });
});

describe('SiblingScreen, one letter at a time', () => {
  const roster = [RAMONA, RAMON, ROSA];
  const at = (buffer: string) => (
    <SiblingScreen
      student={ROSA}
      buffer={buffer}
      onKey={noop}
      students={roster}
      excludeIds={new Set([ROSA.id])}
      presentIds={NOBODY}
      onPick={() => undefined}
      onRegister={noop}
      onBack={noop}
    />
  );

  it('draws a row once for as long as its child stays on the list', () => {
    const view = render(at('RAM'));
    view.rerender(at('RAMO'));
    view.rerender(at('RAMON'));

    expect(screen.getByText('Ramona Alvarez')).toBeInTheDocument();
    expect(renders.SiblingRow).toBe(2);
  });
});
