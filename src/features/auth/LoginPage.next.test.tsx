/**
 * A link opened without a session, followed through sign-in to where it goes.
 *
 * Both halves together — the gate that sends somebody to sign in and the page
 * that sends them on — because the defect was in neither alone: each did
 * something reasonable and the address was lost between them.
 */
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { render, screen } from '@/test/rtl';
import { describe, expect, it, vi } from 'vitest';
import { AuthGate } from '@/features/auth/AuthGate';
import { LoginPage } from '@/features/auth/LoginPage';
import { pathAfterLogin } from '@/features/auth/loginNext';

const auth = vi.hoisted(() => ({ status: 'signedOut' }));
vi.mock('@/context/authContext', () => ({
  useAuth: () => ({ status: auth.status, stage: null, error: null, signInWithGoogle: vi.fn() }),
  useCanSee: () => () => false,
  useReadOnly: () => false,
}));
vi.mock('@/services/functions', () => ({ provisionAccess: vi.fn() }));
vi.mock('@/lib/firebase', () => ({ firebaseApp: { options: {} } }));

function Where() {
  const { pathname, search } = useLocation();
  return <p>{`at ${pathname}${search}`}</p>;
}

function app() {
  return (
    <Routes>
      <Route path="/login" element={<LoginPage />} />
      <Route
        path="/*"
        element={
          <AuthGate>
            <Where />
          </AuthGate>
        }
      />
    </Routes>
  );
}

function open(path: string, status: string) {
  auth.status = status;
  const tree = () => <MemoryRouter initialEntries={[path]}>{app()}</MemoryRouter>;
  const view = render(tree());
  return (next: string) => {
    auth.status = next;
    view.rerender(tree());
  };
}

describe('a link opened before signing in', () => {
  it('opens the page it names once they have signed in', () => {
    const become = open('/events/friday?tab=who', 'signedOut');
    expect(screen.getByRole('button', { name: /Google/ })).toBeInTheDocument();

    become('ready');

    expect(screen.getByText('at /events/friday?tab=who')).toBeInTheDocument();
  });

  it('does not send the next person to the page somebody signed out on', () => {
    const become = open('/team', 'ready');
    expect(screen.getByText('at /team')).toBeInTheDocument();

    become('signedOut');
    become('ready');

    expect(screen.getByText('at /')).toBeInTheDocument();
  });

  it('goes nowhere outside the app, and never back to sign-in', () => {
    const after = (next: string) => pathAfterLogin(new URLSearchParams({ next }));
    for (const bad of ['//evil.example', '/\\evil.example', 'https://evil.example', '/login', '/login?next=/team', '/\t/evil.example']) {
      expect(after(bad)).toBe('/');
    }
    expect(after('/students/pco_1')).toBe('/students/pco_1');
  });
});
