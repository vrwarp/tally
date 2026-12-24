/**
 * Two lines of room, and everything there is to say behind them.
 */
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { DoorNotices, MovingNotice } from '@/features/checkin/BarNotice';
import { render, screen, within } from '@/test/rtl';

describe('DoorNotices', () => {
  it('draws nothing when there is nothing to say', () => {
    const { container } = render(<DoorNotices notices={[]} />);
    expect(container).toBeEmptyDOMElement();
  });

  it('shows the first, counts the rest, and opens onto all of them', async () => {
    const see = vi.fn();
    render(
      <DoorNotices
        notices={[
          {
            id: 'a',
            text: 'The roster could not be read.',
            urgent: true,
            action: (close) => (
              <button
                type="button"
                onClick={() => {
                  close();
                  see();
                }}
              >
                Try again
              </button>
            ),
          },
          { id: 'b', text: 'No word from Lobby since 9:41.' },
        ]}
      />,
    );
    const line = screen.getByRole('status');
    expect(line).toHaveTextContent('The roster could not be read.');
    expect(line).toHaveTextContent('and 1 more');
    expect(line).not.toHaveTextContent('Lobby');

    await userEvent.click(within(line).getByRole('button'));
    const sheet = screen.getByRole('dialog');
    expect(sheet).toHaveTextContent('No word from Lobby since 9:41.');
    await userEvent.click(within(sheet).getByRole('button', { name: 'Try again' }));
    expect(see).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('dialog')).toBeNull();
  });
});

describe('MovingNotice', () => {
  it('says whose check-in is being moved, and is the way out of it', async () => {
    const cancel = vi.fn();
    render(<MovingNotice name="Ada Byron" time="7:04 PM" onCancel={cancel} />);
    expect(screen.getByText('Who should this be?')).toBeVisible();
    expect(screen.getByText('Moving Ada Byron’s 7:04 PM check-in')).toBeVisible();
    await userEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(cancel).toHaveBeenCalledTimes(1);
  });
});
