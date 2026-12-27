/**
 * What a counselor is told when the roster will not load.
 *
 * The sentence depends on which failure it was, and the server cannot know
 * that: it answers a callable, not "a roster read on a check-in screen". So the
 * mapping lives on this side, and these are the five sentences it produces.
 *
 * Two of them defer to the server instead, and that is the interesting half.
 * Rate-limiting and no-backend-configured are the cases where the server's own
 * message names *which* backend is in trouble — "Planning Center is
 * rate-limiting us", "Could not reach Attendees to load the roster" — which
 * this side has no way to work out. The fallbacks underneath them are for a
 * server that said nothing at all.
 *
 * The developer-facing message is never lost either way: `pcoErrorReport` keeps
 * it under `debug`, and the details panel shows it as "Underlying error".
 */
import { act, render, waitFor } from '@/test/rtl';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DataProvider } from '@/context/DataProvider';
import { useData, type DataContextValue } from '@/context/dataContext';
import { makeStudent } from '../../tests/factories';
import type { Student } from '@/types';

const fetchRoster = vi.hoisted(() => vi.fn());
const rememberRosterPerson = vi.hoisted(() => vi.fn());

/** `vi.mock` factories are hoisted, so anything they close over must be too. */
const quiet = vi.hoisted(() => (next: (value: never[]) => void) => {
  next([]);
  return () => {};
});

vi.mock('@/services/students', () => ({ subscribeStudents: quiet }));
vi.mock('@/services/upstreamEdits', () => ({ subscribeUpstreamEdits: quiet }));
vi.mock('@/services/groups', () => ({ subscribeGroups: () => () => {} }));
vi.mock('@/services/eventAccess', () => ({
  subscribeEventAccess: (next: (value: Map<string, never>) => void) => {
    next(new Map<string, never>());
    return () => {};
  },
}));
vi.mock('@/services/events', async () => {
  const { DEFAULT_SETTINGS } = await import('@/types');
  return {
    subscribeEvents: (next: (value: never[]) => void) => {
      next([]);
      return () => {};
    },
    subscribeEventSeries: quiet,
    subscribeSettings: (next: (value: unknown) => void) => {
      next(DEFAULT_SETTINGS);
      return () => {};
    },
  };
});
vi.mock('@/services/roster', () => ({
  fetchRoster,
  rememberRosterPerson,
  cachedRoster: () => null,
  mergeRoster: (roster: Student[]) => roster,
}));
vi.mock('@/context/authContext', () => ({
  useAuth: () => ({ profile: { id: 'uid-core' }, can: () => false }),
}));

let latest: DataContextValue | null = null;

function Probe() {
  latest = useData();
  return null;
}

function mount() {
  return render(
    <DataProvider>
      <Probe />
    </DataProvider>,
  );
}

/** A callable failure, as `httpsCallable` throws it. */
function callableError(code: string, message = '') {
  return Object.assign(new Error(message), { code });
}

async function sentenceFor(cause: unknown): Promise<string | undefined> {
  fetchRoster.mockRejectedValueOnce(cause);
  mount();
  await waitFor(() => expect(latest?.rosterError).not.toBeNull());
  return latest?.rosterError?.message;
}

/** The same, read by somebody whose Tally is not in English. */
async function sentenceInChineseFor(cause: unknown): Promise<string | undefined> {
  fetchRoster.mockRejectedValueOnce(cause);
  render(
    <DataProvider>
      <Probe />
    </DataProvider>,
    { locale: 'zh-Hant' },
  );
  await waitFor(() => expect(latest?.rosterError).not.toBeNull());
  return latest?.rosterError?.message;
}

/** A failure that named its sentence, as `reportBackendFailure` throws it. */
function namedError(code: string, serverCode: string, args: Record<string, string>, message: string) {
  return Object.assign(new Error(message), { code, details: { code: serverCode, args } });
}

beforeEach(() => {
  latest = null;
  fetchRoster.mockReset();
  fetchRoster.mockResolvedValue({ students: [], fetchedAt: new Date(), offline: false });
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('a failure the server named', () => {
  /*
   * The roster banner used to be the one screen in Tally that answered in
   * English whatever the reader reads. Every other screen routes a named
   * failure through `useServerText`; this one took the server's own sentence
   * and printed it, on exactly the failures most worth reading — a real outage
   * arrives as `backend.unreachable.roster`.
   */
  it('says it in the reader’s language rather than the server’s', async () => {
    expect(
      await sentenceInChineseFor(
        namedError(
          'functions/unavailable',
          'backend.unreachable.roster',
          { backend: 'Planning Center' },
          'Could not reach Planning Center to load the roster.',
        ),
      ),
    ).toBe('無法連線 Planning Center 讀取名單。請稍後再試。');
  });

  it('still names the backend, which is the part no catalogue can supply', async () => {
    expect(
      await sentenceFor(
        namedError(
          'functions/unavailable',
          'backend.unreachable.roster',
          { backend: 'Attendees' },
          'Could not reach Attendees to load the roster.',
        ),
      ),
    ).toBe('Couldn’t reach Attendees to load the roster. Try again in a moment.');
  });

  it('falls back to this module’s wording for a server too old to name anything', async () => {
    // The deploy window: hosting goes out before the functions finish being
    // created, so a browser holding the new bundle can be talking to a backend
    // that has never heard of a `ServerCode`.
    expect(await sentenceFor(callableError('functions/unavailable'))).toBe(
      'Couldn’t reach your church directory to load the roster. Check your Wi-Fi and try again.',
    );
  });
});

describe('the sentence for a failed roster read', () => {
  it('sends an expired session back to sign in', async () => {
    expect(await sentenceFor(callableError('functions/unauthenticated'))).toBe(
      'Your session expired. Sign in again.',
    );
  });

  it('tells a deactivated account what is actually wrong', async () => {
    expect(await sentenceFor(callableError('functions/permission-denied'))).toBe(
      'Your access to Tally isn’t active.',
    );
  });

  it('repeats what the server said about rate-limiting, because it names the backend', async () => {
    expect(
      await sentenceFor(
        callableError('functions/resource-exhausted', 'Planning Center is rate-limiting us.'),
      ),
    ).toBe('Planning Center is rate-limiting us.');
  });

  it('has its own words for rate-limiting when the server had none', async () => {
    expect(await sentenceFor(callableError('functions/resource-exhausted'))).toBe(
      'Your church directory asked Tally to slow down. The roster finishes loading on its own in a moment.',
    );
  });

  it('repeats what the server said about a missing backend', async () => {
    expect(
      await sentenceFor(
        callableError('functions/failed-precondition', 'Attendees is not configured.'),
      ),
    ).toBe('Attendees is not configured.');
  });

  it('has its own words for a missing backend when the server had none', async () => {
    expect(await sentenceFor(callableError('functions/failed-precondition'))).toBe(
      'No church directory is connected yet. An admin can connect one in Settings.',
    );
  });

  it('repeats what the server said when the backend was unreachable', async () => {
    expect(
      await sentenceFor(
        callableError('functions/unavailable', 'Could not reach Attendees to load the roster.'),
      ),
    ).toBe('Could not reach Attendees to load the roster.');
  });

  it('falls back to its own words when unavailable came with nothing to say', async () => {
    // `unavailable` alone is not more informative than the general case, so it
    // is deliberately not a sentence of its own.
    expect(await sentenceFor(callableError('functions/unavailable'))).toBe(
      'Couldn’t reach your church directory to load the roster. Check your Wi-Fi and try again.',
    );
  });

  it('has a sentence for a failure with no code at all', async () => {
    expect(await sentenceFor(new Error('socket hang up'))).toBe(
      'Couldn’t reach your church directory to load the roster. Check your Wi-Fi and try again.',
    );
  });

  it('has a sentence for something thrown that was not an error', async () => {
    expect(await sentenceFor('nope')).toBe(
      'Couldn’t reach your church directory to load the roster. Check your Wi-Fi and try again.',
    );
  });

  it('keeps the underlying message for the details panel', async () => {
    fetchRoster.mockRejectedValueOnce(callableError('functions/internal', 'PCO said 502'));
    mount();
    await waitFor(() => expect(latest?.rosterError).not.toBeNull());

    // The sentence a counselor reads is this side's; the one a developer needs
    // is still on the report.
    expect(latest?.rosterError?.message).toBe(
      'Couldn’t reach your church directory to load the roster. Check your Wi-Fi and try again.',
    );
    expect(latest?.rosterError?.code).toBe('functions/internal');
  });

  it('marks the roster offline and keeps whatever was on screen', async () => {
    const held = makeStudent({ id: 'pco_1', firstName: 'Amara' });
    fetchRoster.mockResolvedValueOnce({
      students: [held],
      fetchedAt: new Date(),
      offline: false,
    });
    mount();
    await waitFor(() => expect(latest?.students).toHaveLength(1));

    fetchRoster.mockRejectedValueOnce(new Error('offline'));
    await act(async () => {
      await latest?.refreshRoster(true);
    });

    // Whatever is already on screen is more useful than nothing, and
    // `rosterOffline` is what says where it came from.
    expect(latest?.students.map((student) => student.id)).toEqual(['pco_1']);
    expect(latest?.rosterOffline).toBe(true);
  });

  it('clears the failure once a read lands', async () => {
    fetchRoster.mockRejectedValueOnce(new Error('offline'));
    mount();
    await waitFor(() => expect(latest?.rosterError).not.toBeNull());

    await act(async () => {
      await latest?.refreshRoster(true);
    });

    expect(latest?.rosterError).toBeNull();
    expect(latest?.rosterOffline).toBe(false);
  });
});

describe('the per-backend report', () => {
  const report = (ok: boolean, people: number) => [
    { backendId: 'pco' as const, ok, error: null, people, unresolved: 0, missing: 0 },
  ];

  it('publishes what the read said about each backend', async () => {
    fetchRoster.mockResolvedValue({
      students: [],
      fetchedAt: new Date(),
      offline: false,
      perBackend: report(true, 12),
    });

    mount();
    await waitFor(() => expect(latest?.rosterBackends).toHaveLength(1));
    expect(latest?.rosterBackends[0]?.people).toBe(12);
  });

  it('holds the same array when two reads say the same thing', async () => {
    // Every read builds a fresh object; publishing it re-renders every screen
    // reading the context for a settings-screen line that has not changed.
    fetchRoster.mockImplementation(async () => ({
      students: [],
      fetchedAt: new Date('2026-02-13T19:30:00Z'),
      offline: false,
      perBackend: report(true, 12),
    }));

    mount();
    await waitFor(() => expect(latest?.rosterBackends).toHaveLength(1));
    const first = latest?.rosterBackends;

    await act(async () => {
      await latest?.refreshRoster(true);
    });

    expect(latest?.rosterBackends).toBe(first);
  });

  it('publishes a new one when a backend starts failing', async () => {
    fetchRoster.mockImplementationOnce(async () => ({
      students: [],
      fetchedAt: new Date('2026-02-13T19:30:00Z'),
      offline: false,
      perBackend: report(true, 12),
    }));

    mount();
    await waitFor(() => expect(latest?.rosterBackends).toHaveLength(1));
    const first = latest?.rosterBackends;

    fetchRoster.mockImplementationOnce(async () => ({
      students: [],
      fetchedAt: new Date('2026-02-13T19:30:00Z'),
      offline: false,
      perBackend: report(false, 12),
    }));
    await act(async () => {
      await latest?.refreshRoster(true);
    });

    expect(latest?.rosterBackends).not.toBe(first);
    expect(latest?.rosterBackends[0]?.ok).toBe(false);
  });

  it('publishes a new one when any one line of it moves', async () => {
    /*
     * The settings screen reads all six of these off each backend, and the
     * churn guard in front of them is a string comparison — so a field left
     * out of that string is a line that stops updating and never says so.
     */
    const base = {
      backendId: 'pco' as const,
      ok: true,
      error: null as string | null,
      people: 12,
      unresolved: 0,
      missing: 0,
    };
    const moves: Array<[string, Record<string, unknown>]> = [
      ['a backend that started failing', { ok: false }],
      ['a reason for the failure', { error: 'Rate-limited' }],
      ['somebody joining the roster', { people: 13 }],
      ['a row nobody could resolve', { unresolved: 2 }],
      ['a record that has gone missing upstream', { missing: 1 }],
      ['a different backend answering', { backendId: 'a32' as const }],
    ];

    for (const [what, move] of moves) {
      fetchRoster.mockReset();
      fetchRoster.mockImplementation(async () => ({
        students: [],
        fetchedAt: new Date('2026-02-13T19:30:00Z'),
        offline: false,
        perBackend: [base],
      }));

      const view = mount();
      await waitFor(() => expect(latest?.rosterBackends).toHaveLength(1));
      const first = latest?.rosterBackends;

      fetchRoster.mockImplementationOnce(async () => ({
        students: [],
        fetchedAt: new Date('2026-02-13T19:30:00Z'),
        offline: false,
        perBackend: [{ ...base, ...move }],
      }));
      await act(async () => {
        await latest?.refreshRoster(true);
      });

      expect(latest?.rosterBackends, what).not.toBe(first);
      view.unmount();
    }
  });

  it('tells one reason for failing from another', async () => {
    // `error` is the sentence the settings screen prints under the backend.
    // Collapsing two different ones to "there is an error" leaves a leader
    // reading last hour's explanation of this hour's outage.
    const failing = (error: string) => [
      { backendId: 'pco' as const, ok: false, error, people: 0, unresolved: 0, missing: 0 },
    ];
    fetchRoster.mockImplementationOnce(async () => ({
      students: [],
      fetchedAt: new Date('2026-02-13T19:30:00Z'),
      offline: false,
      perBackend: failing('Planning Center is rate-limiting us'),
    }));

    mount();
    await waitFor(() => expect(latest?.rosterBackends).toHaveLength(1));
    const first = latest?.rosterBackends;

    fetchRoster.mockImplementationOnce(async () => ({
      students: [],
      fetchedAt: new Date('2026-02-13T19:30:00Z'),
      offline: false,
      perBackend: failing('Planning Center is not connected'),
    }));
    await act(async () => {
      await latest?.refreshRoster(true);
    });

    expect(latest?.rosterBackends).not.toBe(first);
    expect(latest?.rosterBackends[0]?.error).toBe('Planning Center is not connected');
  });

  it('holds the same array when only the instant of the read moved', async () => {
    // `fetchedAt` is deliberately out of the signature: every read restamps it,
    // and restamping is not a change worth re-rendering every consumer for.
    fetchRoster.mockImplementationOnce(async () => ({
      students: [],
      fetchedAt: new Date('2026-02-13T19:30:00Z'),
      offline: false,
      perBackend: report(true, 12),
    }));

    mount();
    await waitFor(() => expect(latest?.rosterBackends).toHaveLength(1));
    const first = latest?.rosterBackends;

    fetchRoster.mockImplementationOnce(async () => ({
      students: [],
      fetchedAt: new Date('2026-02-13T20:30:00Z'),
      offline: false,
      perBackend: [{ ...report(true, 12)[0]!, fetchedAt: new Date('2026-02-13T20:30:00Z') }],
    }));
    await act(async () => {
      await latest?.refreshRoster(true);
    });

    expect(latest?.rosterBackends).toBe(first);
  });

  it('treats a read that reported no backends as an empty list', async () => {
    fetchRoster.mockResolvedValue({ students: [], fetchedAt: new Date(), offline: false });

    mount();
    await waitFor(() => expect(latest?.rosterSettled).toBe(true));
    expect(latest?.rosterBackends).toEqual([]);
  });
});
