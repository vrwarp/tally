/**
 * The two things a tile promises: gray checks in and green never undoes, and
 * whatever is in it, it is the size of every other one.
 */
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { StudentTile, type StudentTileProps } from '@/features/checkin/StudentTile';
import { fireEvent, render, screen, within } from '@/test/rtl';
import { makeAttendance, makeStudent } from '../../../tests/factories';
import type { RosterEntry, RosterWarning } from '@/types';

const JORDAN = makeStudent({ id: 'jordan', firstName: 'Jordan', lastName: 'Reyes', grade: 9 });
const IN = new Date('2026-02-13T19:30:00');
const OUT = new Date('2026-02-13T20:45:00');

function entry(at: 'away' | 'here' | 'gone' = 'away', warnings: RosterWarning[] = []): RosterEntry {
  return {
    student: JORDAN,
    former: false,
    attendance:
      at === 'away'
        ? null
        : makeAttendance({
            studentId: JORDAN.id,
            checkedInAt: IN,
            checkedOutAt: at === 'gone' ? OUT : null,
          }),
    rsvp: null,
    isRecent: false,
    hasParticipated: false,
    warnings,
    recentHits: 0,
    recentWindow: 0,
  };
}

function show(props: Partial<StudentTileProps> = {}) {
  const calls = {
    onPress: vi.fn(),
    onClose: vi.fn(),
    onUndo: vi.fn(),
    onSwap: vi.fn(),
    onCheckOut: vi.fn(),
    onUndoCheckOut: vi.fn(),
  };
  const view = render(
    <MemoryRouter>
      <ul>
        <StudentTile entry={entry()} {...calls} {...props} />
      </ul>
    </MemoryRouter>,
  );
  return { ...view, ...calls };
}

const card = () => screen.getByRole('dialog', { name: /Jordan Reyes/ });

afterEach(() => vi.useRealTimers());

describe('StudentTile', () => {
  it('is one button while they are not here', () => {
    const { onPress } = show();
    const buttons = screen.getAllByRole('button');
    expect(buttons).toHaveLength(1);
    expect(buttons[0]).toHaveAccessibleName(/^Check in Jordan Reyes/);
    fireEvent.click(buttons[0]!);
    expect(onPress).toHaveBeenCalledTimes(1);
  });

  it('is still one button once they are, and it does not undo', () => {
    const { onPress, onUndo } = show({ entry: entry('here') });
    const buttons = screen.getAllByRole('button');
    expect(buttons).toHaveLength(1);
    expect(buttons[0]).toHaveAttribute('aria-expanded', 'false');
    fireEvent.click(buttons[0]!);
    expect(onPress).toHaveBeenCalledTimes(1);
    expect(onUndo).not.toHaveBeenCalled();
  });

  it('is the same height whatever is in it', () => {
    const { container, unmount } = show();
    const plain = container.querySelector('[data-tile]')!.className;
    expect(plain).toContain('h-19');
    unmount();
    const busy = show({ entry: entry('here', ['allergy', 'incomplete-profile']) });
    expect(busy.container.querySelector('[data-tile]')!.className).toContain('h-19');
  });

  it('opens a card with the time, the whole allergy note and the corrections', () => {
    const { onUndo, onSwap } = show({
      entry: entry('here', ['allergy']),
      expanded: true,
      allergyNote: 'Tree nuts. Carries an inhaler in the front pocket.',
      canOpenProfile: true,
    });
    expect(card()).toHaveTextContent('Checked in at 7:30 PM');
    expect(card()).toHaveTextContent('Tree nuts. Carries an inhaler in the front pocket.');
    expect(within(card()).getByRole('link', { name: /Jordan Reyes/ })).toHaveAttribute(
      'href',
      '/students/jordan',
    );

    fireEvent.click(within(card()).getByRole('button', { name: 'Undo the check-in for Jordan Reyes' }));
    expect(onUndo).toHaveBeenCalledTimes(1);
    fireEvent.click(within(card()).getByText('Move check-in'));
    expect(onSwap).toHaveBeenCalledTimes(1);
  });

  it('puts the keyboard on the card, not on Undo', () => {
    show({ entry: entry('here'), expanded: true });
    expect(card()).toContainElement(document.activeElement as HTMLElement);
    expect(document.activeElement?.tagName).toBe('DIV');
  });

  it('closes on a tap outside, on Escape and on nothing else', () => {
    vi.useFakeTimers();
    const { onClose } = show({ entry: entry('here'), expanded: true });
    // The rest of the double tap that opened it.
    fireEvent.click(card());
    expect(onClose).not.toHaveBeenCalled();

    vi.advanceTimersByTime(400);
    fireEvent.click(within(card()).getByText(/Checked in at/));
    expect(onClose).not.toHaveBeenCalled();
    fireEvent.click(card());
    expect(onClose).toHaveBeenCalledTimes(1);
    fireEvent(card(), new Event('cancel', { cancelable: true }));
    expect(onClose).toHaveBeenCalledTimes(2);
  });

  it('gives nothing to the rest of a double tap that closed it', () => {
    vi.useFakeTimers();
    const next = vi.fn();
    const wall = (open: boolean) => (
      <MemoryRouter>
        <ul>
          <StudentTile
            entry={entry('here')}
            onPress={vi.fn()}
            onClose={vi.fn()}
            onUndo={vi.fn()}
            expanded={open}
          />
        </ul>
        <button type="button" onClick={next}>
          Whoever was under the card
        </button>
      </MemoryRouter>
    );
    const closeWithUndo = () => {
      const view = render(wall(true));
      const undo = within(card()).getByRole('button', { name: /^Undo/ });
      fireEvent.click(undo, { detail: 1, clientX: 300, clientY: 400 });
      view.rerender(wall(false));
      return view;
    };
    const press = (init: MouseEventInit) =>
      fireEvent.click(screen.getByText('Whoever was under the card'), init);

    const first = closeWithUndo();
    press({ detail: 2, clientX: 303, clientY: 398 });
    expect(next).not.toHaveBeenCalled();
    // Somewhere else on the screen is somebody on their way to the next name.
    press({ detail: 1, clientX: 700, clientY: 398 });
    expect(next).toHaveBeenCalledTimes(1);
    first.unmount();

    closeWithUndo();
    vi.advanceTimersByTime(400);
    press({ detail: 1, clientX: 303, clientY: 398 });
    expect(next).toHaveBeenCalledTimes(2);
  });

  it('gives a viewer something to read and nothing to press', () => {
    const { rerender } = show({ readOnly: true });
    expect(screen.getByRole('button')).toBeDisabled();
    rerender(
      <MemoryRouter>
        <ul>
          <StudentTile
            entry={entry('here')}
            onPress={vi.fn()}
            onClose={vi.fn()}
            onUndo={vi.fn()}
            onSwap={vi.fn()}
            readOnly
            expanded
          />
        </ul>
      </MemoryRouter>,
    );
    expect(card()).toHaveTextContent('Checked in at 7:30 PM');
    expect(within(card()).queryByText('Undo check-in')).toBeNull();
    expect(within(card()).queryByText('Move check-in')).toBeNull();
  });

  it('keeps Out as a button of its own where children are handed back', () => {
    const { onCheckOut, onPress } = show({ entry: entry('here'), tracksCheckOut: true });
    fireEvent.click(screen.getByRole('button', { name: /^Check out Jordan Reyes/ }));
    expect(onCheckOut).toHaveBeenCalledTimes(1);
    expect(onPress).not.toHaveBeenCalled();
  });

  it('puts a child back in the room from the same place', () => {
    const { onUndoCheckOut } = show({ entry: entry('gone'), tracksCheckOut: true, expanded: true });
    expect(card()).toHaveTextContent('Checked in at 7:30 PM · Out 8:45 PM');
    const [, back] = screen.getAllByRole('button', { hidden: true });
    fireEvent.click(back!);
    expect(onUndoCheckOut).toHaveBeenCalledTimes(1);
  });

  it('opens nothing while a check-in is being moved', () => {
    show({ entry: entry('here'), mode: 'swap', expanded: true });
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.getByRole('button')).toBeDisabled();
  });
});
