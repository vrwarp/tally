import { useState } from 'react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { GradeFilter } from '@/features/checkin/GradeFilter';
import type { GradeChoice, GradeCount } from '@/features/roster/predictiveRoster';
import { render, screen } from '@/test/rtl';

const YOUTH: GradeCount[] = [
  { grade: 7, count: 4 },
  { grade: 8, count: 5 },
  { grade: 9, count: 1 },
  { grade: null, count: 2 },
];

function Harness({ available = YOUTH }: { available?: GradeCount[] }) {
  const [grades, setGrades] = useState<readonly GradeChoice[]>([]);
  return (
    <>
      <GradeFilter grades={grades} onChange={setGrades} available={available} />
      <output>{JSON.stringify(grades)}</output>
    </>
  );
}
const picked = () => JSON.parse(screen.getByRole('status').textContent) as GradeChoice[];
const trigger = () => screen.getByRole('button', { name: /^Filter by grade/ });

describe('GradeFilter', () => {
  it('offers the grades on the list and how many are in each', async () => {
    const user = userEvent.setup();
    render(<Harness />);
    await user.click(trigger());
    expect(screen.getByRole('group', { name: 'Grades' })).toHaveTextContent('7th48th59th1No grade2');
    expect(screen.getAllByRole('checkbox').map((box) => box.getAttribute('aria-label'))).toEqual([
      '7th grade',
      '8th grade',
      '9th grade',
      'No grade',
    ]);
  });

  it('takes effect at once, and names what is picked in grade order', async () => {
    const user = userEvent.setup();
    render(<Harness />);
    await user.click(trigger());
    await user.click(screen.getByRole('checkbox', { name: 'No grade' }));
    await user.click(screen.getByRole('checkbox', { name: '8th grade' }));
    expect(picked()).toEqual([8, null]);
    expect(trigger()).toHaveTextContent('8th, No grade');
    await user.click(screen.getByRole('checkbox', { name: 'No grade' }));
    expect(picked()).toEqual([8]);
  });

  it('goes back to everybody in one press, from the button or the panel', async () => {
    const user = userEvent.setup();
    render(<Harness />);
    await user.click(trigger());
    await user.click(screen.getByRole('checkbox', { name: '8th grade' }));
    await user.click(screen.getByRole('button', { name: 'Show all' }));
    expect(picked()).toEqual([]);

    await user.click(screen.getByRole('checkbox', { name: '9th grade' }));
    await user.click(screen.getByRole('button', { name: 'Show every grade' }));
    expect(picked()).toEqual([]);
    expect(screen.queryByRole('group')).toBeNull();
  });

  it('closes on Escape, and on a press anywhere else', async () => {
    const user = userEvent.setup();
    render(<Harness />);
    await user.click(trigger());
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('group')).toBeNull();
    expect(trigger()).toHaveFocus();

    await user.click(trigger());
    await user.click(document.body);
    expect(screen.queryByRole('group')).toBeNull();
  });

  it('is not there when there is nothing to choose between', () => {
    render(<Harness available={[{ grade: null, count: 9 }]} />);
    expect(screen.queryByRole('button')).toBeNull();
  });
});
