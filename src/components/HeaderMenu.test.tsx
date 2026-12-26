import { describe, expect, it, vi } from 'vitest';
import userEvent from '@testing-library/user-event';
import { HeaderMenu, HeaderMenuItem } from '@/components/HeaderMenu';
import { render, screen } from '@/test/rtl';

function setup() {
  const onPress = vi.fn();
  const { container } = render(
    <HeaderMenu label="More" trigger="…">
      <p>A note</p>
      <HeaderMenuItem onPress={onPress}>Do it</HeaderMenuItem>
    </HeaderMenu>,
  );
  return { onPress, container, user: userEvent.setup(), button: screen.getByRole('button', { name: 'More' }) };
}

const panel = () => screen.queryByRole('group', { name: 'More' });

describe('HeaderMenu', () => {
  it('opens and closes on its own button', async () => {
    const { user, button } = setup();
    expect(button).toHaveAttribute('aria-expanded', 'false');
    await user.click(button);
    expect(button).toHaveAttribute('aria-expanded', 'true');
    expect(button).toHaveAttribute('aria-controls', panel()!.id);
    await user.click(button);
    expect(panel()).toBeNull();
  });

  it('closes on a choice, and not on the words beside it', async () => {
    const { user, button, onPress } = setup();
    await user.click(button);
    await user.click(screen.getByText('A note'));
    expect(panel()).not.toBeNull();
    await user.click(screen.getByRole('button', { name: 'Do it' }));
    expect(onPress).toHaveBeenCalledTimes(1);
    expect(panel()).toBeNull();
  });

  it('takes the press outside it, so nothing underneath does', async () => {
    const { user, button, container } = setup();
    await user.click(button);
    await user.click(container.querySelector('[aria-hidden="true"]')!);
    expect(panel()).toBeNull();
  });

  it('closes on Escape and gives the keyboard back', async () => {
    const { user, button } = setup();
    await user.click(button);
    await user.tab();
    await user.keyboard('a');
    expect(panel()).not.toBeNull();
    await user.keyboard('{Escape}');
    expect(panel()).toBeNull();
    expect(button).toHaveFocus();
  });
});
