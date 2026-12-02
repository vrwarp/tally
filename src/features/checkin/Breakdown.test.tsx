/**
 * The breakdown's surfaces: the line under the header count, the phone's sheet
 * and the laptop's table. The arithmetic is `breakdownCounts.test.ts`; this pins
 * what a counselor sees and what a tap does.
 */
import { render, screen, within } from '@/test/rtl';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { ToastContext, type ToastContextValue } from '@/context/toastContext';
import { BreakdownBand, BreakdownSheet, GenderSummary } from '@/features/checkin/Breakdown';
import type { GenderCounts, GradeBreakdown } from '@/features/roster/predictiveRoster';
import type { Grade } from '@/types';

const counts = (male: number, female: number, unset = 0): GenderCounts => ({ male, female, unset });

function row(grade: Grade | null, present: GenderCounts, usual: number, inRoom = present): GradeBreakdown {
  return { grade, present, inRoom, usual, firstTime: 0 };
}

const ROWS: GradeBreakdown[] = [
  row(1, counts(1, 2), 2),
  row(2, counts(0, 1), 3),
  row(3, counts(1, 1), 2),
];

describe('GenderSummary', () => {
  it('says the split in a children’s ministry’s words and opens the breakdown', async () => {
    const onPress = vi.fn();
    render(<GenderSummary sum={counts(4, 5)} expanded={false} onPress={onPress} />);
    const button = screen.getByRole('button', { name: '4 boys · 5 girls' });
    await userEvent.click(button);
    expect(onPress).toHaveBeenCalledOnce();
  });

  it('adds “not set” only when somebody has no gender on file', () => {
    render(<GenderSummary sum={counts(1, 1, 1)} expanded={false} onPress={() => {}} />);
    expect(screen.getByRole('button', { name: '1 boy · 1 girl · 1 not set' })).toBeInTheDocument();
  });

  it('draws nothing while nobody is here', () => {
    const { container } = render(<GenderSummary sum={counts(0, 0)} expanded={false} onPress={() => {}} />);
    expect(container).toBeEmptyDOMElement();
  });

  it('draws nothing when the backend holds no gender at all', () => {
    const { container } = render(<GenderSummary sum={counts(0, 0, 9)} expanded={false} onPress={() => {}} />);
    expect(container).toBeEmptyDOMElement();
  });
});

describe('BreakdownSheet', () => {
  function open(props: Partial<Parameters<typeof BreakdownSheet>[0]> = {}) {
    const onPickGrade = vi.fn();
    const onClose = vi.fn();
    render(
      <BreakdownSheet
        open
        onClose={onClose}
        rows={ROWS}
        tracksCheckOut={false}
        selected={[]}
        onPickGrade={onPickGrade}
        {...props}
      />,
    );
    return { onPickGrade, onClose };
  }

  it('titles itself in the header’s unit', () => {
    open();
    expect(screen.getByRole('dialog', { name: 'Present by grade' })).toBeInTheDocument();
  });

  it('follows the room on a gathering that hands children back', () => {
    open({
      tracksCheckOut: true,
      rows: [row(1, counts(1, 2), 2, counts(0, 2))],
    });
    expect(screen.getByRole('dialog', { name: 'In room by grade' })).toBeInTheDocument();
    expect(screen.getByText('1 checked out')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /^Show only 1st: 0 boys, 2 girls, 2 here of 2 usual/ })).toBeInTheDocument();
  });

  it('reads each grade as a sentence, and a tap narrows the roster and closes the sheet', async () => {
    const { onPickGrade, onClose } = open();
    await userEvent.click(screen.getByRole('button', { name: 'Show only 2nd: 0 boys, 1 girl, 1 here of 3 usual' }));
    expect(onPickGrade).toHaveBeenCalledWith(2);
    expect(onClose).toHaveBeenCalled();
  });

  it('marks the grade the roster is already narrowed to', () => {
    open({ selected: [3] });
    expect(screen.getByRole('button', { name: /^Show only 3rd/ })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByRole('button', { name: /^Show only 1st/ })).toHaveAttribute('aria-pressed', 'false');
  });

  it('counts “no grade” without offering to filter to it', () => {
    open({ rows: [...ROWS, row(null, counts(0, 0, 1), 0)] });
    const dialog = screen.getByRole('dialog');
    expect(within(dialog).getByText('No grade')).toBeInTheDocument();
    expect(within(dialog).queryByRole('button', { name: /No grade/ })).not.toBeInTheDocument();
    expect(within(dialog).getByText('Not set')).toBeInTheDocument();
  });

  it('drops the gender columns when nobody here has one on file', () => {
    open({ rows: [row(1, counts(0, 0, 3), 2)] });
    const dialog = screen.getByRole('dialog');
    expect(within(dialog).queryByText('Boys')).not.toBeInTheDocument();
    expect(within(dialog).queryByText('Girls')).not.toBeInTheDocument();
  });
});

describe('BreakdownBand', () => {
  function band(selected: Grade[] = []) {
    const show = vi.fn();
    const onPickGrade = vi.fn();
    const onHide = vi.fn();
    render(
      <ToastContext.Provider value={{ show, dismiss: vi.fn() } as unknown as ToastContextValue}>
        <BreakdownBand rows={ROWS} tracksCheckOut={false} selected={selected} onPickGrade={onPickGrade} onHide={onHide} />
      </ToastContext.Provider>,
    );
    return { show, onPickGrade, onHide };
  }

  it('lays the grades across and the split down, with totals', () => {
    band();
    const table = screen.getByRole('table');
    const boys = within(table).getByRole('row', { name: /^Boys/ });
    expect(within(boys).getAllByRole('cell').map((cell) => cell.textContent)).toEqual(['1', '–', '1', '2']);
    const usual = within(table).getByRole('row', { name: /^Usual/ });
    expect(within(usual).getAllByRole('cell').at(-1)).toHaveTextContent('7');
  });

  it('narrows the roster from a grade heading', async () => {
    const { onPickGrade } = band();
    await userEvent.click(screen.getByRole('button', { name: '2nd' }));
    expect(onPickGrade).toHaveBeenCalledWith(2);
  });

  it('copies the table as tab-separated text for a spreadsheet', async () => {
    const user = userEvent.setup();
    const { show } = band();
    await user.click(screen.getByRole('button', { name: 'Copy' }));
    const text = await navigator.clipboard.readText();
    expect(text.split('\n')[0]).toBe('\t1st\t2nd\t3rd\tAll');
    expect(text).toContain('Boys\t1\t0\t1\t2');
    expect(show).toHaveBeenCalledWith('Copied the table', { tone: 'success' });
  });

  it('hides', async () => {
    const { onHide } = band();
    await userEvent.click(screen.getByRole('button', { name: 'Hide' }));
    expect(onHide).toHaveBeenCalled();
  });
});
