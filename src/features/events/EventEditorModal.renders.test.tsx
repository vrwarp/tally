/**
 * What the editor costs while nobody is asking it anything.
 *
 * Counted rather than timed. The hosts keep the form mounted beside a live
 * register, so what matters is that a shut one does no work, and that a
 * keystroke in one field is not paid for by every other.
 */
import type { ReactElement } from 'react';
import { render, screen } from '@/test/rtl';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AuthContext, type AuthContextValue } from '@/context/authContext';
import { DataContext, type DataContextValue } from '@/context/dataContext';
import { ToastContext, type ToastContextValue } from '@/context/toastContext';
import { EventEditorModal } from '@/features/events/EventEditorModal';
import type * as Gatherings from '@/lib/gatherings';
import { DEFAULT_LABEL_TEMPLATE } from '@/lib/labelTemplate';
import { makeEvent, makeSettings } from '../../../tests/factories';

const previews = vi.hoisted(() => vi.fn());
const listed = vi.hoisted(() => vi.fn());

vi.mock('@/services/events', () => ({
  createEvent: vi.fn(),
  updateEvent: vi.fn(),
  ensureMaterialized: vi.fn(),
}));
vi.mock('@/services/eventAccess', () => ({ addChainGroups: vi.fn() }));
vi.mock('@/services/groups', () => ({ setRoleIn: vi.fn() }));
vi.mock('@/services/users', () => ({ fetchPeopleNamedOn: vi.fn(async () => []) }));
vi.mock('@/services/kioskBackdrops', () => ({
  putKioskBackdrop: vi.fn(),
  fetchKioskBackdrop: vi.fn(async () => null),
}));
// Stands in for the label designer around it: it is drawn whenever that is.
vi.mock('@/features/events/LabelPreview', () => ({
  LabelPreview: () => {
    previews();
    return null;
  },
}));
vi.mock('@/lib/gatherings', async (original) => {
  const real = await original<typeof Gatherings>();
  return {
    ...real,
    gatheringOptions: (...args: Parameters<typeof real.gatheringOptions>) => {
      listed();
      return real.gatheringOptions(...args);
    },
  };
});

const friday = makeEvent({
  id: 'friday-1',
  title: 'Friday Fellowship',
  labelTemplate: DEFAULT_LABEL_TEMPLATE,
});

const data = {
  events: [friday],
  series: [],
  settings: makeSettings(),
  access: new Map(),
  groups: new Map(),
} as unknown as DataContextValue;
const auth = { user: { uid: 'core-1' }, can: () => true } as unknown as AuthContextValue;
const toast: ToastContextValue = { show: vi.fn(), dismiss: vi.fn(), toasts: [] };

const within = (children: ReactElement) => (
  <AuthContext.Provider value={auth}>
    <DataContext.Provider value={data}>
      <ToastContext.Provider value={toast}>{children}</ToastContext.Provider>
    </DataContext.Provider>
  </AuthContext.Provider>
);

// A fresh closure every time, which is what every host hands it.
const editor = (open: boolean) =>
  within(<EventEditorModal open={open} onClose={() => {}} event={friday} />);

beforeEach(() => {
  previews.mockClear();
  listed.mockClear();
});

describe('EventEditorModal, shut', () => {
  it('builds nothing until it is first opened', () => {
    const { container, rerender } = render(editor(false));
    expect(container.querySelector('dialog')).toBeNull();
    expect(previews).not.toHaveBeenCalled();

    rerender(editor(true));
    expect(screen.getByLabelText(/^Title/)).toHaveValue('Friday Fellowship');
  });

  it('is not rendered again by its host once it has been closed', () => {
    const { rerender } = render(editor(true));
    rerender(editor(false));
    previews.mockClear();

    rerender(editor(false));
    rerender(editor(false));
    expect(previews).not.toHaveBeenCalled();
  });

  it('comes back the way it was left', async () => {
    const user = userEvent.setup();
    const { rerender } = render(editor(true));
    await user.click(screen.getByRole('button', { name: /Check-in window/i }));

    rerender(editor(false));
    rerender(editor(true));
    expect(screen.getByRole('button', { name: /Check-in window/i })).toHaveAttribute(
      'aria-expanded',
      'true',
    );
  });
});

describe('EventEditorModal, being typed into', () => {
  it('leaves the label designer alone while somebody types a title', async () => {
    const user = userEvent.setup();
    render(editor(true));
    previews.mockClear();

    await user.type(screen.getByLabelText(/^Title/), ' Winter');

    expect(screen.getByLabelText(/^Title/)).toHaveValue('Friday Fellowship Winter');
    expect(previews).not.toHaveBeenCalled();
  });

  it('lists the gatherings to borrow from once, and only for a one-off', async () => {
    const user = userEvent.setup();
    render(editor(true));
    expect(listed).not.toHaveBeenCalled();

    await user.selectOptions(screen.getByLabelText('Type'), 'oneoff');
    await user.type(screen.getByLabelText(/^Title/), ' Retreat');

    expect(screen.getByRole('option', { name: 'Friday Fellowship' })).toBeInTheDocument();
    expect(listed).toHaveBeenCalledTimes(1);
  });
});
