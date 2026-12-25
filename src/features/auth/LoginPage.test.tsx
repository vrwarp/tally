/**
 * The sign-in screen while there is no answer yet.
 *
 * /login waits on the same session and profile as the rest of the app, so a
 * wait that never ends has to have a way out here too.
 */
import { MemoryRouter } from 'react-router-dom';
import { act, fireEvent, render, screen } from '@/test/rtl';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LoginPage } from '@/features/auth/LoginPage';

const useAuth = vi.hoisted(() => vi.fn());
vi.mock('@/context/authContext', () => ({
  useAuth,
  useCanSee: () => () => false,
  useReadOnly: () => false,
}));
vi.mock('@/services/functions', () => ({ provisionAccess: vi.fn() }));
vi.mock('@/lib/firebase', () => ({ firebaseApp: { options: {} } }));

const signOut = vi.fn(async () => undefined);

function waitOn(stage: 'session' | 'profile') {
  useAuth.mockReturnValue({ status: 'loading', stage, error: null, signOut });
  render(
    <MemoryRouter>
      <LoginPage />
    </MemoryRouter>,
  );
}

describe('a sign-in that is taking too long', () => {
  beforeEach(() => {
    signOut.mockClear();
    vi.useFakeTimers();
  });
  afterEach(() => vi.useRealTimers());

  it('offers a real way out when the profile never arrives', () => {
    waitOn('profile');
    expect(screen.queryByRole('button')).not.toBeInTheDocument();

    act(() => void vi.advanceTimersByTime(8000));
    fireEvent.click(screen.getByRole('button', { name: 'Sign in again' }));

    // Not a link back to this same wait: the session has to end first.
    expect(signOut).toHaveBeenCalledTimes(1);
  });

  it('offers only a reload when the session itself is stuck', () => {
    waitOn('session');
    act(() => void vi.advanceTimersByTime(8000));

    expect(screen.getByRole('button', { name: 'Reload' })).toBeInTheDocument();
    expect(screen.queryByText('Sign in again')).not.toBeInTheDocument();
  });
});
