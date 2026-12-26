/**
 * The notice at the top of the calendar: who can let the reader in, per chain.
 */
import { render, screen, within } from '@/test/rtl';
import { describe, expect, it, vi } from 'vitest';
import { AuthContext, type AuthContextValue } from '@/context/authContext';
import { DataContext, type DataContextValue } from '@/context/dataContext';
import { NotYoursNotice } from '@/features/events/NotYoursNotice';
import type { UserProfile } from '@/types';
import { makeEvent, makeUser, onlyOn } from '../../../tests/factories';

let roster: UserProfile[] = [];
vi.mock('@/services/users', () => ({
  subscribeUsers: (onChange: (members: UserProfile[]) => void) => {
    onChange(roster);
    return () => {};
  },
}));

const RAVI = makeUser({ id: 'ravi', displayName: 'Ravi Menon', role: 'admin' });
const SAM = makeUser({ id: 'sam', displayName: 'Sam Okafor', role: 'counselor' });
const FRIDAY = makeEvent({ id: 'fri', title: 'Friday Fellowship', seriesId: 'friday' });

function show(team: UserProfile[]) {
  roster = team;
  render(
    <AuthContext.Provider value={{ can: () => false } as unknown as AuthContextValue}>
      <DataContext.Provider
        value={
          { access: new Map(), groups: new Map(), canWork: () => false } as unknown as DataContextValue
        }
      >
        <NotYoursNotice events={[FRIDAY]} />
      </DataContext.Provider>
    </AuthContext.Provider>,
  );
  return within(screen.getByRole('listitem'));
}

describe('who can let the reader in', () => {
  it('is somebody on it, and then an admin', () => {
    const line = show([RAVI, onlyOn(SAM, 'friday')]);

    expect(line.getByText(/Sam can add you/)).toHaveTextContent('or any admin: Ravi Menon');
  });

  it('is an admin alone when nobody else is on it', () => {
    const line = show([RAVI, onlyOn(SAM)]);

    expect(line.getByText(/Ask an admin/)).toHaveTextContent('or any admin: Ravi Menon');
    expect(line.queryByText(/can add you/)).not.toBeInTheDocument();
  });
});

describe('on a phone', () => {
  it('wraps the names rather than cutting the way out off the end', () => {
    show([RAVI, onlyOn(SAM, 'friday')]);

    // Unprefixed `truncate` is the phone's; `lg:truncate` is the wide layout's.
    const row = screen.getByRole('listitem');
    const cut = [row, ...row.querySelectorAll('*')].filter((one) =>
      one.classList.contains('truncate'),
    );
    expect(cut).toEqual([]);
  });
});
