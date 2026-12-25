/**
 * The header's two answers to "who is on this gathering", and the select that
 * demotes rather than hides.
 *
 * The chip names the sheet it opens and carries the count, leaving the
 * suspended out — a counselor acts on that number. The select keeps every
 * gathering, the ones the reader is not on under "Not yours" at the foot, and
 * choosing one of those must do two things and not a third: open the sheet
 * for that gathering, keep reading the night being worked, and never navigate
 * — a select reading "Sunday School" over a Friday roster for even a moment is
 * the mistake the whole app is built around.
 */
import { useState, type ReactNode } from 'react';
import { MemoryRouter } from 'react-router-dom';
import type * as Router from 'react-router-dom';
import { act, fireEvent, render, screen, within } from '@/test/rtl';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { AuthContext, type AuthContextValue } from '@/context/authContext';
import { DataContext, type DataContextValue } from '@/context/dataContext';
import { ToastContext, type ToastContextValue } from '@/context/toastContext';
import { EventHeader, type EventHeaderProps } from '@/features/checkin/EventHeader';
import type { EventAccess, TallyEvent, UserProfile } from '@/types';
import { makeEvent, makeUser, NOW } from '../../../tests/factories';

const navigate = vi.fn();

vi.mock('react-router-dom', async (importOriginal) => ({
  ...(await importOriginal<typeof Router>()),
  useNavigate: () => navigate,
}));

/*
 * Asking to be added reaches Firestore, and every screen that draws a locked
 * gathering now offers it. Mocked at the service boundary the way the access
 * writes above are — `src/services/accessRequests.test.ts` is where the writes
 * themselves are pinned, and an unmocked import loads Firebase and throws on
 * the config.
 */
vi.mock('@/services/accessRequests', () => ({
  subscribeChainRequests,
  askToBeAdded: vi.fn(async () => {}),
  clearAccessRequest: vi.fn(async () => {}),
  isOutstanding: () => true,
  ACCESS_REQUEST_LIFE_MS: 7 * 86_400_000,
}));

vi.mock('@/services/eventAccess', () => ({
  restrictChain: async () => {},
  reopenChain: async () => {},
  addChainMembers: async () => {},
  removeChainMember: async () => {},
  recentRegisterTakers: async () => new Set<string>(),
}));

const team: UserProfile[] = [
  makeUser({ id: 'miriam', displayName: 'Miriam Achebe', role: 'core' }),
  makeUser({ id: 'sam', displayName: 'Sam Okafor' }),
  makeUser({ id: 'dana', displayName: 'Dana Brooks', active: false }),
];

const directory = vi.hoisted(() => ({ unreadable: false }));

vi.mock('@/services/users', () => ({
  subscribeUsers: (onChange: (members: UserProfile[]) => void, onError: () => void) => {
    if (directory.unreadable) onError();
    else onChange(team);
    return () => {};
  },
}));

const friday: TallyEvent = makeEvent({
  id: 'friday-2026-02-13',
  title: 'Friday Fellowship',
  seriesId: 'friday-fellowship',
});
const sunday: TallyEvent = makeEvent({
  id: 'sunday-2026-02-15',
  title: 'Sunday School',
  seriesId: 'sunday-school',
  startAt: new Date('2026-02-15T09:30:00'),
  endAt: new Date('2026-02-15T11:00:00'),
});
const wednesday: TallyEvent = makeEvent({
  id: 'wednesday-2026-02-18',
  title: 'Wednesday Small Group',
  seriesId: 'wednesday-small-group',
  startAt: new Date('2026-02-18T19:00:00'),
  endAt: new Date('2026-02-18T20:30:00'),
});

function list(chain: string, members: string[]): [string, EventAccess] {
  return [
    chain,
    {
      id: chain,
      chainKey: chain,
      restricted: true,
      members: new Set(members),
      updatedAt: NOW,
      updatedBy: 'admin',
    },
  ];
}

/** The page's half: it owns which gathering the sheet is open for. */
function Harness({ children }: { children: (sheet: SheetState) => ReactNode }) {
  const [accessSheet, setAccessSheet] = useState<TallyEvent | null>(null);
  return <>{children({ accessSheet, onAccessSheetChange: setAccessSheet })}</>;
}

interface SheetState {
  accessSheet: TallyEvent | null;
  onAccessSheetChange: (event: TallyEvent | null) => void;
}

function show({
  event = friday,
  access = new Map<string, EventAccess>(),
  locked = [] as string[],
  breakdown = {} as Partial<EventHeaderProps>,
  now = NOW,
  viewer = false,
}: {
  viewer?: boolean;
  now?: Date;
  event?: TallyEvent;
  access?: Map<string, EventAccess>;
  locked?: string[];
  breakdown?: Partial<EventHeaderProps>;
} = {}) {
  const data = {
    access,
    events: [friday, sunday, wednesday],
    canWork: (candidate: TallyEvent) => !locked.includes(candidate.id),
  } as unknown as DataContextValue;
  const auth = {
    user: { uid: 'miriam' },
    profile: team[0],
    can: (role: string) => (viewer ? role === 'viewer' : role !== 'admin'),
  } as unknown as AuthContextValue;
  const toast: ToastContextValue = { toasts: [], show: toastShown, dismiss: vi.fn() };

  const page = (at: Date, on: TallyEvent = event) => (
    <AuthContext.Provider value={auth}>
      <DataContext.Provider value={data}>
        <ToastContext.Provider value={toast}>
          <MemoryRouter>
            <Harness>
              {(sheet) => (
                <EventHeader
                  event={on}
                  selectableEvents={[friday, sunday, wednesday]}
                  now={at}
                  present={3}
                  eligible={12}
                  {...breakdown}
                  {...sheet}
                />
              )}
            </Harness>
          </MemoryRouter>
        </ToastContext.Provider>
      </DataContext.Provider>
    </AuthContext.Provider>
  );
  const view = render(page(now));
  return {
    ...view,
    withAccess: (next: Map<string, EventAccess>) => {
      Object.assign(data, { access: next });
      view.rerender(page(new Date(now.getTime() + 1)));
    },
    at: (later: Date) => view.rerender(page(later)),
    goTo: (next: TallyEvent) => view.rerender(page(now, next)),
  };
}

/** What the header asked the toast provider to say. */
const toastShown = vi.hoisted(() => vi.fn());

const subscribeChainRequests = vi.hoisted(() =>
  vi.fn((_chain: string, _onChange: (next: unknown[]) => void) => () => {}),
);

/** Publishes one snapshot of the asks on whatever chain subscribed. */
function asking(rows: Record<string, unknown>[]) {
  subscribeChainRequests.mockImplementation(
    (_chain: string, onChange: (next: unknown[]) => void) => {
      onChange(rows);
      return () => {};
    },
  );
}

const select = () =>
  screen.getByRole('combobox', { name: 'Go to another date or gathering' }) as HTMLSelectElement;
/** The dialog that is up. The access sheet is mounted shut, so there can be two. */
const dialog = () => document.querySelector<HTMLDialogElement>('dialog[open]')!;
/**
 * The gathering's name, which is the menu.
 *
 * Pressed well away from the corner jsdom puts everything in: a dialog that
 * closed on a press swallows the next click in the same spot, and that dialog
 * may have been the last test's.
 */
const openMenu = () =>
  fireEvent.click(screen.getByRole('button', { name: /^Friday Fellowship/ }), {
    clientX: 200,
    clientY: 200,
  });

describe('the menu behind the name', () => {
  it('keeps everything about choosing a gathering off the screen until it is asked for', () => {
    show();

    expect(screen.queryByRole('combobox')).not.toBeInTheDocument();
    expect(screen.queryByText(/Who’s on/)).not.toBeInTheDocument();

    openMenu();

    expect(select().value).toBe(friday.id);
    expect(screen.getByRole('link', { name: 'Today’s gatherings' })).toHaveAttribute('href', '/');
  });
});

/*
 * Check-in opens and closes by the clock, with people working the list under
 * this. A line that came or went then would move every name on it.
 */
describe('the line about a shut window', () => {
  const CLOSED = /^The check-in window is closed/;
  const before = new Date(friday.checkInOpensAt.getTime() - 60_000);
  const during = new Date(friday.checkInOpensAt.getTime() + 60_000);
  const after = new Date(friday.checkInClosesAt.getTime() + 60_000);

  it('keeps its room once check-in has opened', () => {
    const { at } = show({ now: before });
    expect(screen.getByText(CLOSED)).not.toHaveClass('invisible');
    at(during);
    expect(screen.getByText(CLOSED)).toHaveClass('invisible');
  });

  it('is said on the line already there when check-in closes', () => {
    const { at } = show({ now: during });
    expect(screen.queryByText(CLOSED)).toBeNull();
    at(after);
    expect(within(screen.getByRole('heading', { level: 1 })).getByText(CLOSED)).toBeVisible();
  });
});

describe('who is on the gathering', () => {
  it('names the sheet it opens, and says "everyone" on an open gathering', () => {
    show();
    openMenu();

    expect(screen.getByRole('button', { name: /everyone on the team/ })).toHaveTextContent(
      'Who’s on · everyone',
    );
  });

  it('counts the people on a narrowed gathering, leaving the suspended out', () => {
    // Three on the list; Dana is suspended and cannot take attendance.
    show({ access: new Map([list('friday-fellowship', ['miriam', 'sam', 'dana'])]) });
    openMenu();

    expect(screen.getByRole('button', { name: /2 people/ })).toHaveTextContent('Who’s on · 2');
  });

  it('carries a dot while somebody is asking, and no word and no target', async () => {
    /*
     * Eight pixels after the gathering's name is the whole of how the roster
     * says this. A strip above the first row would push every name down under
     * a thumb already descending, which is the mechanism Journey 1 was rebuilt
     * to prevent. The menu carries it on to Who's on, where the ask lives.
     */
    asking([
      {
        id: 'friday-fellowship__sam',
        chainKey: 'friday-fellowship',
        uid: 'sam',
        name: 'Sam Whitfield',
        askedAt: new Date('2026-02-13T18:00:00'),
        clearedAt: null,
        clearedBy: null,
      },
    ]);
    show({ access: new Map([list('friday-fellowship', ['miriam'])]) });

    const name = screen.getByRole('button', { name: /^Friday Fellowship/ });
    expect(within(name).getByTestId('ask-waiting')).toBeInTheDocument();
    expect(name).toHaveAccessibleDescription('Someone is asking to be added');

    openMenu();
    expect(screen.getByRole('button', { name: /asking to be added/ })).toHaveTextContent(
      'Who’s on · 1',
    );
  });

  it('announces an ask that lands while the roster is open, with one way to see it', async () => {
    /*
     * The row this exists for. An earlier version took its baseline from the
     * first *ask* it saw rather than the first snapshot, which swallowed
     * exactly this one: the arriving row looked like history and the nudge
     * never fired for the case it was written for.
     */
    let deliver: ((rows: unknown[]) => void) | null = null;
    subscribeChainRequests.mockImplementation((_chain: string, onChange: (next: unknown[]) => void) => {
      deliver = onChange;
      onChange([]);
      return () => {};
    });
    show({ access: new Map([list('friday-fellowship', ['miriam'])]) });

    await act(async () => {
      deliver?.([
        {
          id: 'friday-fellowship__sam',
          chainKey: 'friday-fellowship',
          uid: 'sam',
          // What Sam's own browser wrote. The leader is told who the account is.
          name: 'Ruth Kim',
          askedAt: new Date('2026-02-13T18:40:00'),
          clearedAt: null,
          clearedBy: null,
        },
      ]);
    });

    expect(toastShown).toHaveBeenCalledWith(
      'Sam Okafor is asking to be added',
      expect.objectContaining({ action: expect.objectContaining({ label: 'See' }) }),
    );
  });

  it('announces somebody asking again after a clear, on a roster open since', async () => {
    toastShown.mockClear();
    let deliver: ((rows: unknown[]) => void) | null = null;
    subscribeChainRequests.mockImplementation((_chain: string, onChange: (next: unknown[]) => void) => {
      deliver = onChange;
      onChange([]);
      return () => {};
    });
    show({ access: new Map([list('friday-fellowship', ['miriam'])]) });
    const asked = (at: string) => ({
      id: 'friday-fellowship__sam',
      chainKey: 'friday-fellowship',
      uid: 'sam',
      name: 'Sam Whitfield',
      askedAt: new Date(at),
      clearedAt: null,
      clearedBy: null,
    });

    await act(async () => deliver?.([asked('2026-02-13T08:00:00')]));
    // The same ask drawn again is not news; one made since is.
    await act(async () => deliver?.([asked('2026-02-13T08:00:00')]));
    expect(toastShown).toHaveBeenCalledTimes(1);
    await act(async () => deliver?.([asked('2026-02-13T18:40:00')]));

    expect(toastShown).toHaveBeenCalledTimes(2);
  });

  it('does not announce what was already waiting on the next gathering opened', () => {
    // The header stays mounted while the night in it changes, and an ask from
    // Tuesday on the second gathering is history there as much as on the first.
    toastShown.mockClear();
    subscribeChainRequests.mockImplementation(
      (chain: string, onChange: (next: unknown[]) => void) => {
        onChange(
          chain === 'sunday-school'
            ? [
                {
                  id: 'sunday-school__sam',
                  chainKey: 'sunday-school',
                  uid: 'sam',
                  name: 'Sam Whitfield',
                  askedAt: new Date('2026-02-13T18:00:00'),
                  clearedAt: null,
                  clearedBy: null,
                },
              ]
            : [],
        );
        return () => {};
      },
    );
    const { goTo } = show({
      access: new Map([
        list('friday-fellowship', ['miriam']),
        list('sunday-school', ['miriam']),
      ]),
    });

    goTo(sunday);

    expect(screen.getByTestId('ask-waiting')).toBeInTheDocument();
    expect(toastShown).not.toHaveBeenCalled();
  });

  it('does not announce an old ask when its asker is taken off again', () => {
    // Added by name, which leaves the ask unmarked, then removed in the sheet.
    toastShown.mockClear();
    asking([
      {
        id: 'friday-fellowship__sam',
        chainKey: 'friday-fellowship',
        uid: 'sam',
        name: 'Sam Whitfield',
        askedAt: new Date('2026-02-13T18:00:00'),
        clearedAt: null,
        clearedBy: null,
      },
    ]);
    const { withAccess } = show({
      access: new Map([list('friday-fellowship', ['miriam', 'sam'])]),
    });
    expect(screen.queryByTestId('ask-waiting')).not.toBeInTheDocument();

    withAccess(new Map([list('friday-fellowship', ['miriam'])]));

    expect(screen.getByTestId('ask-waiting')).toBeInTheDocument();
    expect(toastShown).not.toHaveBeenCalled();
  });

  /** One ask of Sam's to be on Friday Fellowship, waiting when the roster opens. */
  const samAsked = (askedAt: string) =>
    asking([
      {
        id: 'friday-fellowship__sam',
        chainKey: 'friday-fellowship',
        uid: 'sam',
        name: 'Sam Whitfield',
        askedAt: new Date(askedAt),
        clearedAt: null,
        clearedBy: null,
      },
    ]);

  it('says nothing to a viewer, who cannot add anybody', () => {
    samAsked('2026-02-13T18:00:00');
    show({ viewer: true, access: new Map([list('friday-fellowship', ['miriam'])]) });

    expect(screen.queryByTestId('ask-waiting')).not.toBeInTheDocument();
  });

  it('draws the dot for an ask made today, not one from earlier in the week', () => {
    samAsked('2026-02-10T18:40:00');
    show({ access: new Map([list('friday-fellowship', ['miriam'])]) });

    expect(screen.queryByTestId('ask-waiting')).not.toBeInTheDocument();
  });

  it('gives the size of the list when the team cannot be read, not nobody', () => {
    directory.unreadable = true;
    try {
      show({ access: new Map([list('friday-fellowship', ['miriam', 'sam'])]) });
      openMenu();
      expect(screen.getByRole('button', { name: /2 people/ })).toHaveTextContent('Who’s on · 2');
    } finally {
      directory.unreadable = false;
    }
  });

  it('draws no dot on an open gathering, where nobody would ask', () => {
    asking([]);
    show();

    expect(screen.queryByTestId('ask-waiting')).not.toBeInTheDocument();
  });

  it('opens the sheet for this gathering', async () => {
    const user = userEvent.setup();
    show();
    openMenu();

    await user.click(screen.getByRole('button', { name: /everyone on the team/ }));

    // The menu has gone, and the sheet it named is the one that is up.
    expect(screen.queryByRole('combobox')).not.toBeInTheDocument();
    expect(within(dialog()).getByText('Friday Fellowship')).toBeInTheDocument();
  });
});

describe('the select', () => {
  it('keeps the gatherings the reader is not on, under "Not yours", with a lock', () => {
    show({ locked: [sunday.id] });
    openMenu();

    const group = screen.getByRole('group', { name: 'Not yours' });
    expect(within(group).getByRole('option', { name: /🔒 .*Sunday School/ })).toBeInTheDocument();
    // The others sit above it, unmarked.
    expect(screen.getByRole('option', { name: /Wednesday Small Group/ })).not.toHaveTextContent(
      '🔒',
    );
    expect(screen.getByRole('option', { name: /Friday Fellowship/ })).not.toHaveTextContent('🔒');
  });

  it('has no group at all when everything is the reader\'s', () => {
    show();
    openMenu();

    expect(screen.queryByRole('group', { name: 'Not yours' })).not.toBeInTheDocument();
  });

  it('navigates when an own gathering is chosen', () => {
    show({ locked: [sunday.id] });
    openMenu();

    fireEvent.change(select(), { target: { value: wednesday.id } });

    expect(navigate).toHaveBeenCalledWith(`/event/${wednesday.id}`);
    expect(screen.queryByRole('combobox')).not.toBeInTheDocument();
  });

  it('opens the sheet for a demoted gathering instead of going there', () => {
    show({
      locked: [sunday.id],
      access: new Map([list('sunday-school', ['sam'])]),
    });
    openMenu();

    fireEvent.change(select(), { target: { value: sunday.id } });

    expect(navigate).not.toHaveBeenCalled();
    // The screen goes on saying which night is being worked.
    expect(screen.getByRole('button', { name: /^Friday Fellowship/ })).toBeInTheDocument();
    // And the sheet is open on the other one — who can add you.
    expect(within(dialog()).getByText('Sunday School')).toBeInTheDocument();
    expect(within(dialog()).getByText('Ask one of these to add you')).toBeInTheDocument();
    expect(within(dialog()).getByText('Sam Okafor')).toBeInTheDocument();
  });
});

/**
 * The memo, proven by counting rather than by looking at the wrapper.
 *
 * This header sits beside the search box on the check-in screen, so every
 * letter a counselor types re-renders its parent — and the header carries the
 * select over the whole calendar and the access sheet below it. The bail-out
 * is what keeps that off the keystroke path, and nothing about the rendered
 * output says whether it happened, so the tests below need something the
 * header asks for once it has started rendering.
 *
 * `canWork` is that something: the select asks it about every gathering it is
 * offered, on every render, to decide which ones go under "Not yours". Its
 * call count is therefore a render counter, and what these assert is the
 * shape of the count — that it stops growing when nothing this component was
 * given has changed — rather than any particular number of calls per render.
 */
describe('the breakdown', () => {
  it('leaves the count as plain text when there is no breakdown to open', () => {
    show();
    expect(screen.queryByRole('button', { name: /Show by grade/ })).not.toBeInTheDocument();
  });

  it('makes the count, and the boys/girls line under it, open the breakdown', async () => {
    const onShowBreakdown = vi.fn();
    show({ breakdown: { onShowBreakdown, genderSum: { male: 1, female: 2, unset: 0 } } });
    const count = screen.getByRole('button', { name: /3 of 12 .*Show by grade/ });
    expect(count).toHaveAttribute('aria-expanded', 'false');
    await userEvent.click(count);
    await userEvent.click(screen.getByRole('button', { name: '1 boy · 2 girls' }));
    expect(onShowBreakdown).toHaveBeenCalledTimes(2);
  });
});

describe('the memo', () => {
  /*
   * The props are module constants and the context values are built once,
   * outside the component that re-renders. That is the whole point of the
   * harness: a memo only holds if the parent hands back the same props, and a
   * `selectableEvents={[...]}` literal or a fresh context object rebuilt on
   * each tick would defeat it here in a way it is not defeated on the page —
   * where `CheckInPage` holds all of these steady.
   */
  const everyGathering = [friday, sunday, wednesday];

  function mountBesideARepaintingParent() {
    const canWork = vi.fn(() => true);
    const data = {
      access: new Map<string, EventAccess>(),
      events: everyGathering,
      canWork,
    } as unknown as DataContextValue;
    const auth = {
      user: { uid: 'miriam' },
      profile: team[0],
      can: () => true,
    } as unknown as AuthContextValue;
    const toast: ToastContextValue = { toasts: [], show: toastShown, dismiss: vi.fn() };

    /** Stands in for the search box: state of the parent's that is not the header's. */
    let type: (() => void) | null = null;
    /** And one prop of the header's own, so the counter is shown to move at all. */
    let arrive: (() => void) | null = null;

    function Page() {
      const [query, setQuery] = useState('');
      const [present, setPresent] = useState(3);
      const [accessSheet, setAccessSheet] = useState<TallyEvent | null>(null);
      type = () => setQuery((current) => `${current}a`);
      arrive = () => setPresent((current) => current + 1);
      return (
        <>
          <input aria-label="Search" value={query} readOnly />
          <EventHeader
            event={friday}
            selectableEvents={everyGathering}
            now={NOW}
            present={present}
            eligible={12}
            accessSheet={accessSheet}
            onAccessSheetChange={setAccessSheet}
          />
        </>
      );
    }

    render(
      <AuthContext.Provider value={auth}>
        <DataContext.Provider value={data}>
          <ToastContext.Provider value={toast}>
            <MemoryRouter>
              <Page />
            </MemoryRouter>
          </ToastContext.Provider>
        </DataContext.Provider>
      </AuthContext.Provider>,
    );

    return {
      canWork,
      type: () => act(() => type?.()),
      arrive: () => act(() => arrive?.()),
    };
  }

  it('sits out a parent render that changes none of its props', () => {
    const { canWork, type } = mountBesideARepaintingParent();
    const drawn = canWork.mock.calls.length;
    expect(drawn).toBeGreaterThan(0);

    type();

    // The parent really did re-render — the letter is on screen — and the
    // header did not go round again for it.
    expect(screen.getByLabelText('Search')).toHaveValue('a');
    expect(canWork.mock.calls.length).toBe(drawn);
  });

  it('still redraws when a count it is given actually changes', () => {
    const { canWork, arrive } = mountBesideARepaintingParent();
    const drawn = canWork.mock.calls.length;

    arrive();

    // The other half of the claim: a memo that never re-rendered would pass
    // the test above while leaving the header reading "3 of 12" all night.
    expect(canWork.mock.calls.length).toBeGreaterThan(drawn);
    expect(screen.getByText('4 of 12 students checked in')).toBeInTheDocument();
  });
});
