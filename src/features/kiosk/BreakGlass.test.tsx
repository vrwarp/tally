import { userEvent } from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { BreakGlass, BreakGlassRow } from '@/services/kioskBreakGlass';
import { render, screen, waitFor } from '@/test/rtl';

let role = 'admin';
vi.mock('@/context/authContext', () => ({
  useAuth: () => ({ can: (needed: string) => role === needed }),
}));
vi.mock('@/lib/firebase', () => ({ db: {} }));
let state: BreakGlass | null = null;
vi.mock('@/hooks/useBreakGlass', () => ({
  useBreakGlass: (enabled: boolean) => (enabled ? state : null),
}));
const change = vi.fn((_: { change: string }) => Promise.resolve({ data: { status: 'ok' } }));
vi.mock('@/services/functions', () => ({
  changeKioskBreakGlass: (data: { change: string }) => change(data),
}));

const { BreakGlassNotice, BreakGlassSection } = await import('./BreakGlass');

const row = (over: Partial<BreakGlassRow> = {}): BreakGlassRow => ({
  id: 'd__records',
  deviceId: 'd',
  name: 'Lobby',
  use: 'records',
  letThrough: true,
  count: 3,
  lastAt: new Date(),
  ...over,
});
const inAnHour = () => new Date(Date.now() + 3_600_000);
const say = (rows: BreakGlassRow[], until: Date | null = null, unseen = rows) => {
  state = { until, rows, unseen };
};
const show = (what: 'notice' | 'section') =>
  render(
    <MemoryRouter>{what === 'notice' ? <BreakGlassNotice /> : <BreakGlassSection />}</MemoryRouter>,
  );

beforeEach(() => {
  role = 'admin';
  state = null;
  change.mockClear();
});

describe('the notice', () => {
  it('does not read out the id of a kiosk nobody has named', () => {
    say([row({ name: null, deviceId: 'kiosk-d5a2f6a5c3' })], inAnHour());
    show('notice');
    expect(screen.getByRole('alert')).toHaveTextContent('A kiosk with no name was refused');
    expect(screen.getByRole('alert')).not.toHaveTextContent('d5a2');
  });

  it('names each kiosk once, and goes when an admin has seen it', async () => {
    say([row(), row({ id: 'd__register', use: 'register' })], inAnHour());
    show('notice');
    expect(screen.getAllByText(/Lobby was refused .* got through/)).toHaveLength(1);
    expect(screen.getByRole('link', { name: 'What was refused' })).toHaveAttribute(
      'href',
      '/pair-kiosk#break-glass',
    );
    await userEvent.click(screen.getByRole('button', { name: 'I’ve seen this' }));
    expect(change).toHaveBeenCalledWith({ change: 'seen' });
  });

  it('offers to turn break glass on when a kiosk is being stopped', async () => {
    say([row({ letThrough: false })]);
    show('notice');
    expect(screen.getByText(/Lobby is being refused .* break glass is off/)).toBeVisible();
    await userEvent.click(screen.getByRole('button', { name: 'Turn on for a day' }));
    expect(change).toHaveBeenCalledWith({ change: 'open' });
  });

  it('says when a press did not take', async () => {
    change.mockRejectedValueOnce(new Error('no'));
    say([row()], inAnHour());
    show('notice');
    await userEvent.click(screen.getByRole('button', { name: 'I’ve seen this' }));
    await waitFor(() => expect(screen.getByText(/didn’t save/)).toBeVisible());
  });

  it('is not there with nothing new, or for anybody but an admin', () => {
    say([row()], inAnHour(), []);
    const { container, unmount } = show('notice');
    expect(container).toBeEmptyDOMElement();
    unmount();
    role = 'core';
    say([row()], inAnHour());
    expect(show('notice').container).toBeEmptyDOMElement();
  });
});

describe('the section on the Kiosk page', () => {
  it('lists what was refused and how often, and turns off', async () => {
    say([row(), row({ id: 'x', use: 'register', letThrough: false, count: 1 })], inAnHour());
    show('section');
    expect(screen.getByText(/Saving check-ins and pickups: 3 times/)).toBeVisible();
    expect(screen.getByText('not let through')).toBeVisible();
    await userEvent.click(screen.getByRole('button', { name: 'Turn off' }));
    expect(change).toHaveBeenCalledWith({ change: 'close' });
  });

  it('is off once its day is over', () => {
    say([], new Date(Date.now() - 1));
    show('section');
    expect(screen.getByText('Off')).toBeVisible();
    expect(screen.getByText('No kiosk has been refused.')).toBeVisible();
  });
});
