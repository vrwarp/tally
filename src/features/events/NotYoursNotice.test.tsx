/**
 * The notice at the top of the calendar: who can let the reader in, per chain.
 */
import { render, screen, within } from '@/test/rtl';
import { describe, expect, it, vi } from 'vitest';
import { AuthContext, type AuthContextValue } from '@/context/authContext';
import { DataContext, type DataContextValue } from '@/context/dataContext';
import { NotYoursNotice } from '@/features/events/NotYoursNotice';
import type { UserProfile } from '@/types';
import { makeEvent, makeUser, NOW } from '../../../tests/factories';

let roster: UserProfile[] = [];
vi.mock('@/services/users', () => ({
  subscribeUsers: (onChange: (members: UserProfile[]) => void) => {
    onChange(roster);
    return () => {};
  },
}));

const RAVI = makeUser({ id: 'ravi', displayName: 'Ravi Menon', role: 'admin' });
const DANA = makeUser({ id: 'dana', displayName: 'Dana Ruiz', role: 'admin' });
const FRIDAY = makeEvent({ id: 'fri', title: 'Friday Fellowship', seriesId: 'friday' });

function show(members: string[]) {
  const access = new Map([
    [
      'friday',
      {
        id: 'friday',
        chainKey: 'friday',
        restricted: true,
        members: new Set(members),
        updatedAt: NOW,
        updatedBy: 'ravi',
      },
    ],
  ]);
  render(
    <AuthContext.Provider value={{ can: () => false } as unknown as AuthContextValue}>
      <DataContext.Provider
        value={{ access, canWork: () => false } as unknown as DataContextValue}
      >
        <NotYoursNotice events={[FRIDAY]} />
      </DataContext.Provider>
    </AuthContext.Provider>,
  );
  return within(screen.getByRole('listitem'));
}

describe('the admin after the names', () => {
  it('is another admin when the one on the list has just been named', () => {
    roster = [RAVI, DANA];
    const line = show(['ravi']);

    expect(line.getByText(/Ravi can add you/)).toHaveTextContent('or any admin: Dana Ruiz');
  });

  it('is left off when the only admin is the person already named', () => {
    roster = [RAVI];
    const line = show(['ravi']);

    expect(line.getByText('Ravi can add you')).toBeInTheDocument();
    expect(line.queryByText(/or any admin/)).not.toBeInTheDocument();
  });
});

describe('on a phone', () => {
  it('wraps the names rather than cutting the way out off the end', () => {
    roster = [RAVI, DANA];
    show(['ravi']);

    // Unprefixed `truncate` is the phone's; `lg:truncate` is the wide layout's.
    const row = screen.getByRole('listitem');
    const cut = [row, ...row.querySelectorAll('*')].filter((one) =>
      one.classList.contains('truncate'),
    );
    expect(cut).toEqual([]);
  });
});
