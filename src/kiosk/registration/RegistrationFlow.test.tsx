/**
 * What one letter costs the wizard, counted.
 *
 * Its rules are pinned in steps.test.ts and what happens around it in
 * `KioskApp.registration.test.tsx`; these are render counts, for the reason
 * `renderTally.ts` gives.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { fireEvent, render, screen } from '@/test/rtl';
import type { KioskBinding } from '@/kiosk/binding';
import { RegistrationFlow } from '@/kiosk/registration/RegistrationFlow';

const BINDING = {
  eventId: 'evt_1',
  title: 'Friday Fellowship',
  startAtMs: 0,
  endAtMs: 3_600_000,
  checkInClosesAtMs: 3_600_000,
} as KioskBinding;

let renders: Record<string, number>;

beforeEach(() => {
  renders = {};
  (window as { __kioskPerf?: unknown }).__kioskPerf = { renders };
});

afterEach(() => {
  delete (window as { __kioskPerf?: unknown }).__kioskPerf;
});

function type(letters: string): void {
  for (const letter of letters) {
    fireEvent.pointerDown(document.querySelector(`[data-key="${letter}"]`)!);
  }
}

function press(name: string): void {
  const button = screen.getByRole('button', { name });
  fireEvent.pointerDown(button);
  fireEvent.pointerUp(button);
}

function open(onClose = () => undefined) {
  return render(
    <RegistrationFlow
      binding={BINDING}
      registrationId="reg_1"
      submit={() => new Promise(() => undefined)}
      onRegistered={() => undefined}
      onEarlyPrint={() => undefined}
      onClose={onClose}
    />,
  );
}

describe('RegistrationFlow, one letter at a time', () => {
  it('leaves the header out of the keystroke, and Next once it is lit', () => {
    open();
    type('R');
    const lit = { ...renders };
    type('OBIN');

    expect(screen.getByTestId('readout')).toHaveTextContent('Robin');
    expect(renders.RegistrationHeader).toBe(1);
    expect(renders.RegistrationButton).toBe(lit.RegistrationButton);
  });

  it('still goes back from where the parent is, not from where the header was drawn', () => {
    open();
    type('ROBIN');
    press('Next');
    type('LEE');
    press('← Back');

    expect(screen.getByTestId('readout')).toHaveTextContent('Robin');
  });

  it('redraws only the two rows a step moves between', () => {
    open();
    type('ROBIN');
    const asked = renders.QuestionRow!;
    press('Next');

    expect(screen.getByTestId('question-child-0-child-first')).toHaveTextContent('Robin');
    expect(renders.QuestionRow! - asked).toBe(2);
  });

  it('closes from the first question', () => {
    let closed = 0;
    open(() => {
      closed += 1;
      return undefined;
    });
    type('RO');
    press('← Back');

    expect(closed).toBe(1);
  });
});
