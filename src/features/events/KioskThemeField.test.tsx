/**
 * Choosing what the lobby screen looks like.
 *
 * A disclosure, like the icon picker, so the same two things hold: it states the
 * current choice while shut, and opening it does not cost the reader their place
 * in the form.
 *
 * Beyond that, one assertion here is not about the control at all. The confirm
 * row must not offer the amber band, because `warn` is fixed at amber — it is
 * what an allergy line is painted in — and a tick in the same colour would put
 * two amber things on one screen meaning opposite things. The fence in
 * `sanitizeKioskTheme` already refuses it; this checks nobody is ever asked.
 */
import { useState } from 'react';
import { render, screen, within } from '@/test/rtl';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { KioskThemeField } from '@/features/events/KioskThemeField';
import { DEFAULT_KIOSK_THEME, type KioskTheme } from '@/lib/kioskTheme';
import type * as KioskPreview from '@/features/events/kioskPreview';

/**
 * Counting the round trips, because the cost is invisible in the output.
 *
 * `painted()` is a whole palette rotation through oklch for one hex and the
 * swatch grid asks for 24 of them, but recomputing them changes nothing on
 * screen — so counting the calls is the only way to hold that line. The counter
 * only records: the real `painted` still runs and returns, so every assertion
 * about colour below is untouched by it. It is a bare counter rather than a
 * spy with an implementation on purpose, because `mockReset` in the workspace
 * config wipes implementations between tests but not this closure.
 */
const paintings = vi.hoisted(() => vi.fn());

vi.mock('@/features/events/kioskPreview', async (importOriginal) => {
  const actual = await importOriginal<typeof KioskPreview>();
  return {
    painted: (theme: KioskTheme) => {
      paintings(theme);
      return actual.painted(theme);
    },
  };
});

function Harness({ initial = null }: { initial?: KioskTheme | null }) {
  const [value, setValue] = useState<KioskTheme | null>(initial);
  return <KioskThemeField value={value} onChange={setValue} />;
}

/**
 * The field as it is really used: one of several controls in a form that is
 * being typed into. Separate from `Harness` because the extra text box would
 * otherwise sit in every test above for no reason.
 */
function FormHarness() {
  const [value, setValue] = useState<KioskTheme | null>(null);
  const [name, setName] = useState('');
  return (
    <>
      <input
        aria-label="Gathering name"
        value={name}
        onChange={(changed) => setName(changed.target.value)}
      />
      <KioskThemeField value={value} onChange={setValue} />
    </>
  );
}

const trigger = () => screen.getByRole('button', { name: /^Kiosk colors/ });
const group = (name: string) => screen.getByRole('group', { name });

describe('KioskThemeField', () => {
  it('says the gathering uses Tally’s own colours until somebody changes that', () => {
    render(<Harness />);

    expect(trigger()).toHaveTextContent('Tally’s own');
    expect(trigger()).toHaveAttribute('aria-expanded', 'false');
  });

  it('names the ground and the accent once there is a theme', () => {
    render(<Harness initial={{ ...DEFAULT_KIOSK_THEME, ground: 'light', accent: 'ember' }} />);
    expect(trigger()).toHaveTextContent('Light · Ember');
  });

  it('records a ground', async () => {
    const user = userEvent.setup();
    render(<Harness />);
    await user.click(trigger());

    // Named by the catalogue, as the summary already was — it used to be the
    // raw value, capitalised by CSS and read out lower case.
    await user.click(within(group('Ground')).getByRole('button', { name: 'Light' }));
    expect(trigger()).toHaveTextContent('Light');
  });

  it('records each of the three slots separately', async () => {
    const user = userEvent.setup();
    render(<Harness />);
    await user.click(trigger());

    await user.click(within(group('What you touch')).getByRole('button', { name: 'Ember' }));
    await user.click(within(group('What just happened')).getByRole('button', { name: 'Teal' }));
    await user.click(within(group('The room')).getByRole('button', { name: 'Amber' }));

    expect(within(group('What you touch')).getByRole('button', { name: 'Ember' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    expect(within(group('What just happened')).getByRole('button', { name: 'Teal' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    expect(within(group('The room')).getByRole('button', { name: 'Amber' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
  });

  it('never offers an amber tick', async () => {
    const user = userEvent.setup();
    render(<Harness />);
    await user.click(trigger());

    const confirm = within(group('What just happened'));
    expect(confirm.queryByRole('button', { name: 'Amber' })).not.toBeInTheDocument();
    expect(confirm.queryByRole('button', { name: 'Ember' })).not.toBeInTheDocument();
    // Still on the other two rows, which have no warning colour to collide with.
    expect(within(group('What you touch')).getByRole('button', { name: 'Amber' })).toBeVisible();
  });

  it('shows that the allergy line does not move', async () => {
    // The one colour a gathering may not touch, shown in the preview so that is
    // discovered here rather than in a lobby.
    const user = userEvent.setup();
    render(<Harness />);
    await user.click(trigger());

    expect(screen.getByText(/allergies: peanuts/i)).toBeVisible();
  });

  it('hands back to Tally’s own colours, and shuts', async () => {
    const user = userEvent.setup();
    render(<Harness initial={{ ...DEFAULT_KIOSK_THEME, accent: 'ember' }} />);
    await user.click(trigger());

    await user.click(screen.getByRole('button', { name: /use tally’s default colors/i }));

    expect(trigger()).toHaveTextContent('Tally’s own');
    expect(trigger()).toHaveAttribute('aria-expanded', 'false');
  });

  /**
   * This field sits inside the event editor's form, which re-renders on every
   * keystroke in the title box. The swatch grid is 24 circles and each one was
   * a fresh `painted()` — so with the picker open, 24 palette rotations per
   * character typed, on the phones a leader actually fills this form in on.
   * With it shut the grid is not rendered and the cost was always zero, which
   * is why this test opens it first. Nothing about a swatch depends on what is
   * being typed, so the right number of rotations for a keystroke is none.
   */
  it('does not repaint the grid when something else in the form changes', async () => {
    const user = userEvent.setup();
    render(<FormHarness />);
    await user.click(trigger());

    // Opening is allowed to cost the rotations — that is the tap that asked for
    // them. What follows must not.
    expect(paintings).toHaveBeenCalled();
    paintings.mockClear();

    await user.type(screen.getByRole('textbox', { name: 'Gathering name' }), 'Retreat');

    expect(paintings).not.toHaveBeenCalled();
  });

  it('repaints only the preview when a hue is picked', async () => {
    const user = userEvent.setup();
    render(<Harness initial={{ ...DEFAULT_KIOSK_THEME, backdrop: 'ember' }} />);
    await user.click(trigger());
    const circles = () =>
      screen.getAllByRole('button').map((button) => (button as HTMLElement).style.background);
    const before = circles().slice(1);
    paintings.mockClear();

    await user.click(within(group('What you touch')).getByRole('button', { name: 'Ember' }));

    // A circle shows its own hue on this ground, whatever else is chosen.
    expect(circles().slice(1, before.length + 1)).toEqual(before);
    expect(paintings).toHaveBeenCalledTimes(1);
  });

  it('still asks for one rotation per circle when the ground changes', async () => {
    const user = userEvent.setup();
    render(<Harness />);
    await user.click(trigger());
    paintings.mockClear();

    await user.click(screen.getByRole('button', { name: 'Light' }));

    // Nine hues on the accent row, six on the confirm row (no amber band), nine
    // on the backdrop row — and one more for the preview strip, which is
    // memoised on the theme and the theme is exactly what just changed.
    expect(paintings).toHaveBeenCalledTimes(25);
  });
});

describe('KioskThemeField, in another language', () => {
  it('says nothing in English to a leader reading Chinese', async () => {
    // The trigger's verb, the legend and the two ground buttons were English
    // literals beside a summary that was already translated.
    const user = userEvent.setup();
    const { container } = render(<Harness />, { locale: 'zh-Hant' });
    const button = container.querySelector('button[aria-expanded]') as HTMLButtonElement;
    expect(button).not.toHaveTextContent('Change');
    expect(button).toHaveTextContent('變更');

    await user.click(button);

    expect(button).not.toHaveTextContent('Done');
    expect(screen.queryByText('Ground')).not.toBeInTheDocument();
    expect(within(group('底色')).getByRole('button', { name: '淺色' })).toBeInTheDocument();
    expect(within(group('底色')).getByRole('button', { name: '深色' })).toBeInTheDocument();
  });
});
