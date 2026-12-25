/**
 * One date under a gathering the reader is not on, as a link somebody can tell
 * from the dates under the next gathering without seeing the head above it.
 */
import { MemoryRouter } from 'react-router-dom';
import { render, screen } from '@/test/rtl';
import { expect, it } from 'vitest';
import { LockedEventRow } from '@/features/events/LockedEventRow';
import { makeEvent } from '../../../tests/factories';

it('says which gathering the date belongs to, and that it is not theirs', () => {
  render(
    <MemoryRouter>
      <ul>
        <LockedEventRow
          event={makeEvent({ id: 'fri', title: 'Friday Fellowship' })}
          sharedWeekday
          detail="7:00 PM"
        />
      </ul>
    </MemoryRouter>,
  );

  expect(screen.getByRole('link', { name: /Not yours · Friday Fellowship .*\d/ })).toHaveAttribute(
    'href',
    '/events/fri',
  );
});
