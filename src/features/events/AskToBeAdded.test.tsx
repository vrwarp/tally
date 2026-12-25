/**
 * The ask, and the three things about it that are the design rather than the
 * feature.
 *
 * It says what it did and what to do with your feet, never a status — anything
 * shaped like a workflow would be a promise nobody made. Pressing twice is one
 * ask, because the document is the pair. And a clear is not silence: the row
 * comes back naming who answered and when, because without that the asker
 * cannot tell "nobody looked" from "somebody said no", and presses again next
 * week instead of walking across the lobby.
 */
import { act, render, screen, waitFor } from '@/test/rtl';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AuthContext, type AuthContextValue } from '@/context/authContext';
import { ToastProvider } from '@/context/ToastProvider';
import { AskToBeAdded } from '@/features/events/AskToBeAdded';
import { makeUser } from '../../../tests/factories';
import type { AccessRequest, UserProfile } from '@/types';

const askToBeAdded = vi.hoisted(() => vi.fn(async () => {}));
const askAgain = vi.hoisted(() => vi.fn(async () => {}));
const subscribeChainRequests = vi.hoisted(() =>
  vi.fn((_chain: string, _onChange: (next: AccessRequest[]) => void) => () => {}),
);

vi.mock('@/services/accessRequests', () => ({
  askToBeAdded,
  askAgain,
  subscribeChainRequests,
  clearAccessRequest: vi.fn(async () => {}),
  isOutstanding: () => true,
  ACCESS_REQUEST_LIFE_MS: 7 * 86_400_000,
  ASK_AGAIN_AFTER_MS: 8 * 3_600_000,
}));

let roster: UserProfile[] = [];
vi.mock('@/services/users', () => ({
  subscribeUsers: (onChange: (members: UserProfile[]) => void) => {
    onChange(roster);
    return () => {};
  },
}));

const SAM = makeUser({ id: 'sam', displayName: 'Sam Whitfield', email: 'sam@example.org' });
const MIRIAM = makeUser({
  id: 'miriam',
  displayName: 'Miriam Achebe',
  role: 'core',
  email: 'miriam@example.org',
});
const DANA = makeUser({
  id: 'dana',
  displayName: 'Dana Ruiz',
  role: 'admin',
  email: 'dana@example.org',
});

const auth = {
  profile: SAM,
  can: (required: string) => required === 'counselor',
} as unknown as AuthContextValue;

/** Publishes one snapshot of the collection to whatever subscribed. */
function publish(rows: AccessRequest[]) {
  subscribeChainRequests.mockImplementation(
    (_chain: string, onChange: (next: AccessRequest[]) => void) => {
      onChange(rows);
      return () => {};
    },
  );
}

function show(approvers: UserProfile[] = [MIRIAM, DANA]) {
  render(
    <AuthContext.Provider value={auth}>
      <ToastProvider>
        <AskToBeAdded chain="sunday-school" approvers={approvers} />
      </ToastProvider>
    </AuthContext.Provider>,
  );
}

beforeEach(() => {
  roster = [SAM, MIRIAM, DANA];
  publish([]);
  askToBeAdded.mockClear();
});

describe('pressing it', () => {
  it('names whose list it landed on, and says to go and find them', async () => {
    const user = userEvent.setup();
    show();

    await user.click(screen.getByRole('button', { name: 'Ask to be added' }));

    expect(askToBeAdded).toHaveBeenCalledWith('sunday-school', 'sam', 'Sam Whitfield');
    expect(
      await screen.findByText(
        /No notification is sent\. Miriam Achebe and Dana Ruiz.*find them in person/,
      ),
    ).toBeInTheDocument();
  });

  it('still says something useful when the screen could name nobody', async () => {
    const user = userEvent.setup();
    show([]);

    await user.click(screen.getByRole('button', { name: 'Ask to be added' }));

    expect(await screen.findByText(/ask a leader in person/)).toBeInTheDocument();
  });

  it('says the ask failed rather than pretending it landed', async () => {
    askToBeAdded.mockRejectedValueOnce(new Error('offline'));
    const user = userEvent.setup();
    show();

    await user.click(screen.getByRole('button', { name: 'Ask to be added' }));

    expect(await screen.findByText(/Couldn’t send your request/)).toBeInTheDocument();
  });
});

describe('once it is on the list', () => {
  it('offers no second press the same evening, because it is the same document', async () => {
    publish([
      {
        id: 'sunday-school__sam',
        chainKey: 'sunday-school',
        uid: 'sam',
        name: 'Sam Whitfield',
        askedAt: new Date(Date.now() - 60 * 60_000),
        clearedBy: null,
        clearedAt: null,
      },
    ]);
    show();

    // Dated, and followed by the fact that nobody is coming. A bare "your name
    // is on the Add list", set like the directory of people above it, is the
    // shape of a status — and a status is a promise nothing here makes.
    await waitFor(() =>
      expect(screen.getByText(/Your name went on the Add list/)).toBeInTheDocument(),
    );
    expect(
      screen.getByText(/No notification is sent\. Miriam Achebe and Dana Ruiz will see it/),
    ).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Ask/ })).not.toBeInTheDocument();
  });

  it('lets somebody nobody answered ask again, under what they did last time', async () => {
    publish([
      {
        id: 'sunday-school__sam',
        chainKey: 'sunday-school',
        uid: 'sam',
        name: 'Sam Whitfield',
        askedAt: new Date(Date.now() - 9 * 3_600_000),
        clearedBy: null,
        clearedAt: null,
      },
    ]);
    show();

    expect(await screen.findByText(/Your name went on the Add list 9 hours ago/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Ask again' }));

    expect(askAgain).toHaveBeenCalledWith('sunday-school', 'sam', 'Sam Whitfield');
    expect(askToBeAdded).not.toHaveBeenCalled();
  });

  it('does not say the name is on the list before the server has it', async () => {
    // The local echo of a write that has not landed: no server time yet. With
    // no signal it can stand for minutes, and nobody else can see the row.
    publish([
      {
        id: 'sunday-school__sam',
        chainKey: 'sunday-school',
        uid: 'sam',
        name: 'Sam Whitfield',
        askedAt: null,
        clearedBy: null,
        clearedAt: null,
      },
    ]);
    show();

    expect(screen.queryByText(/on the Add list/)).not.toBeInTheDocument();
    expect(screen.queryByText(/will see it/)).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Ask to be added/ })).toBeDisabled();
  });

  it('offers no press until the list has said whether there is one', async () => {
    // The row is write-once for its asker, so a press that beats the first
    // snapshot is refused by the rules — and reported as a failed ask for an
    // ask that already exists.
    subscribeChainRequests.mockImplementation(() => () => {});
    show();

    expect(screen.getByRole('button', { name: 'Ask to be added' })).toBeDisabled();
  });

  it('says who answered it and when, so silence and a no are not the same', async () => {
    publish([
      {
        id: 'sunday-school__sam',
        chainKey: 'sunday-school',
        uid: 'sam',
        name: 'Sam Whitfield',
        askedAt: new Date('2026-09-06T18:00:00'),
        clearedBy: 'miriam',
        clearedAt: new Date(),
      },
    ]);
    show();

    expect(
      await screen.findByText(/Miriam Achebe cleared this request at .*\. Ask them in person/),
    ).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Ask to be added' })).not.toBeInTheDocument();
  });

  it('does not pass off an answer from another day as one from tonight', async () => {
    // The row stands for a week, so a clear on Friday is read on Sunday, where
    // a bare "at 7:01 PM" is a time that has not happened yet.
    publish([
      {
        id: 'sunday-school__sam',
        chainKey: 'sunday-school',
        uid: 'sam',
        name: 'Sam Whitfield',
        askedAt: new Date(Date.now() - 2 * 86_400_000),
        clearedBy: 'miriam',
        clearedAt: new Date(Date.now() - 2 * 86_400_000),
      },
    ]);
    show();

    expect(
      await screen.findByText('Miriam Achebe cleared this request 2 days ago. Ask them in person.'),
    ).toBeInTheDocument();
  });

  function clearedAgo(ms: number) {
    publish([
      {
        id: 'sunday-school__sam',
        chainKey: 'sunday-school',
        uid: 'sam',
        name: 'Sam Whitfield',
        askedAt: new Date(Date.now() - ms - 60_000),
        clearedBy: 'miriam',
        clearedAt: new Date(Date.now() - ms),
      },
    ]);
  }

  it('lets somebody ask again the next morning, under the answer they were given', async () => {
    clearedAgo(11 * 3_600_000);
    show();

    expect(await screen.findByText(/Miriam Achebe cleared this/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Ask again' }));

    // Not a first ask over the top of it, which would lose the answer.
    expect(askAgain).toHaveBeenCalledWith('sunday-school', 'sam', 'Sam Whitfield');
  });

  it('says nothing of a clear to somebody who was added, and has come off since', async () => {
    publish([
      {
        id: 'sunday-school__sam',
        chainKey: 'sunday-school',
        uid: 'sam',
        name: 'Sam Whitfield',
        askedAt: new Date(Date.now() - 60_000),
        clearedBy: 'miriam',
        clearedAt: new Date(),
        added: true,
      },
    ]);
    show();

    expect(await screen.findByRole('button', { name: 'Ask to be added' })).toBeEnabled();
    expect(screen.queryByText(/cleared this/)).not.toBeInTheDocument();
  });

  it('does not send somebody to find a leader whose access has ended', async () => {
    roster = [SAM, { ...MIRIAM, active: false }, DANA];
    clearedAgo(60_000);
    show();

    expect(await screen.findByText(/Someone cleared this request at/)).toBeInTheDocument();
  });

  it('brings the button back on a phone left on the gathering, without a reload', () => {
    vi.useFakeTimers();
    try {
      clearedAgo(8 * 3_600_000 - 60_000);
      show();
      expect(screen.queryByRole('button', { name: 'Ask again' })).not.toBeInTheDocument();

      act(() => vi.advanceTimersByTime(90_000));

      expect(screen.getByRole('button', { name: 'Ask again' })).toBeEnabled();
    } finally {
      vi.useRealTimers();
    }
  });

  it('still says it was answered when the directory cannot name who did it', async () => {
    publish([
      {
        id: 'sunday-school__sam',
        chainKey: 'sunday-school',
        uid: 'sam',
        name: 'Sam Whitfield',
        askedAt: new Date('2026-09-06T18:00:00'),
        clearedBy: 'somebody-who-left',
        clearedAt: new Date(),
      },
    ]);
    show();

    expect(await screen.findByText(/Someone cleared this request at/)).toBeInTheDocument();
  });
});
