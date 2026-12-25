/**
 * How often the kiosk searches the church, counted.
 *
 * A search is a pass over the whole pool with the typo matrix behind it, the
 * most expensive thing this screen does (docs/kiosk-performance.md). It is owed
 * once per letter, and once when the pool really changes; every other time is a
 * parent's keystroke or a family's tick paying for an answer already on the
 * glass.
 */
import { act, fireEvent, render, screen } from '@/test/rtl';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { KioskApp, PULSE_POLL_MS, type KioskServices } from '@/kiosk/KioskApp';
import { KIOSK_KEYS, KIOSK_ROSTER_VERSION } from '@/kiosk/storage';
import type { KioskBinding } from '@/kiosk/binding';
import type * as SearchModule from '@/kiosk/search';
import { searchStudents, type KioskStudent } from '@/kiosk/search';
import { landEverything } from '@/test/kioskLanding';
import { createUploader } from '@/kiosk/uploader';

vi.mock('@/kiosk/search', async (importOriginal) => {
  const real = await importOriginal<typeof SearchModule>();
  return { ...real, searchStudents: vi.fn(real.searchStudents) };
});

function student(id: string, firstName: string): KioskStudent {
  return {
    id,
    firstName,
    lastName: 'Adeyemi',
    grade: 6,
    searchName: `${firstName} Adeyemi`.toLowerCase(),
    hasAllergies: false,
  };
}

const NOAH = student('s-noah', 'Noah');
/** On the roster, and has never come to this gathering. */
const SOFIA = student('s-sofia', 'Sofia');

/** Fresh objects every time, as a read or a parse hands them over. */
const roster = () => [{ ...NOAH }, { ...SOFIA }];
let present = new Set<string>();
let pulse = { roster: 1, phones: 1, participation: 1, printServer: 1 };

function binding(): KioskBinding {
  const now = Date.now();
  return {
    eventId: 'friday-today',
    seriesId: null,
    predictsFrom: 'friday-fellowship',
    title: 'Friday Fellowship',
    startAtMs: now - 60_000,
    endAtMs: now + 3_600_000,
    checkInClosesAtMs: now + 3_600_000,
    requiresCheckOut: false,
    labelTemplate: null,
    boundAtMs: now,
  };
}

const services = {
  restoredSession: vi.fn(async () => ({ uid: 'kiosk_kiosk-test-device', reason: null })),
  reportStanding: vi.fn(async () => 'live' as const),
  unpair: vi.fn(async () => {}),
  loadRoster: vi.fn(async () => roster()),
  loadPhoneIndex: vi.fn(async () => ({ '5150': ['s-noah', 's-sofia'] })),
  loadParticipation: vi.fn(async () => ({
    participated: new Set(['s-noah']),
    recent: new Set(['s-noah']),
  })),
  fetchPulse: vi.fn(async () => pulse),
  rememberPulse: vi.fn(),
  refetchRoster: vi.fn(async (onUpdate: (students: KioskStudent[]) => void) => {
    onUpdate(roster());
  }),
  refetchPhoneIndex: vi.fn(async (onUpdate: (last4: Record<string, string[]>) => void) => {
    onUpdate({ '5150': ['s-noah', 's-sofia'] });
  }),
  refetchParticipation: vi.fn(async () => {}),
  fetchAttendance: vi.fn(async () => ({
    present: new Set(present),
    checkedOut: new Set<string>(),
    arrivals: new Map<string, string>(),
  })),
  refreshDirectory: vi.fn(async () => {}),
  landRecords: vi.fn(landEverything),
  reachTally: vi.fn(async () => true),
  createUploader,
} as unknown as KioskServices;

vi.mock('@/kiosk/services', () => services);

const searches = () => vi.mocked(searchStudents).mock.calls.length;

async function settle(): Promise<void> {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
  });
}

async function advance(ms: number): Promise<void> {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
  await settle();
}

async function mount(): Promise<void> {
  localStorage.setItem(KIOSK_KEYS.binding, JSON.stringify(binding()));
  localStorage.setItem(
    KIOSK_KEYS.roster,
    JSON.stringify({ version: KIOSK_ROSTER_VERSION, fetchedAtMs: Date.now(), students: roster() }),
  );
  render(<KioskApp />);
  await settle();
}

async function type(text: string): Promise<void> {
  for (const key of text.toUpperCase()) {
    await act(async () => {
      fireEvent.pointerDown(screen.getByText(key, { selector: '[data-key]' }));
    });
  }
  await settle();
}

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  vi.clearAllMocks();
  localStorage.clear();
  present = new Set();
  pulse = { roster: 1, phones: 1, participation: 1, printServer: 1 };
});

afterEach(() => {
  vi.useRealTimers();
  localStorage.clear();
});

describe('a name this gathering does not hold', () => {
  it('is one search a letter, and the whole church once the typing stops', async () => {
    await mount();
    vi.mocked(searchStudents).mockClear();

    await type('sofia');
    expect(searches()).toBe(5);

    await advance(2_100);
    // The second look finds her on this tablet already, so nothing is swept.
    expect(searches()).toBe(6);
    expect(services.refreshDirectory).not.toHaveBeenCalled();
  });
});

describe('a read that says what the kiosk already holds', () => {
  it('lands without searching again', async () => {
    await mount();
    await advance(PULSE_POLL_MS);
    await type('noah');
    vi.mocked(searchStudents).mockClear();

    pulse = { roster: 2, phones: 2, participation: 1, printServer: 1 };
    await advance(PULSE_POLL_MS);

    expect(services.refetchRoster).toHaveBeenCalledTimes(1);
    expect(services.refetchPhoneIndex).toHaveBeenCalledTimes(1);
    expect(searches()).toBe(0);
    expect(screen.getByText('Noah Adeyemi')).toBeTruthy();
  });

  it('does not search again for a warm boot landing its own caches', async () => {
    // Everything the loaders answer with is already on the disk.
    localStorage.setItem(
      KIOSK_KEYS.phoneIndex,
      JSON.stringify({ fetchedAtMs: Date.now(), last4: { '5150': ['s-noah', 's-sofia'] } }),
    );
    localStorage.setItem(
      KIOSK_KEYS.participation,
      JSON.stringify({
        fetchedAtMs: Date.now(),
        chains: { 'friday-fellowship': { participated: ['s-noah'], recent: ['s-noah'] } },
      }),
    );
    await mount();
    expect(services.loadRoster).toHaveBeenCalledTimes(1);
    // One for the first render, and nothing since that had anything to say.
    expect(searches()).toBe(1);
  });
});

describe('who is in the room', () => {
  it('is not a new search when the register reads the same as last time', async () => {
    present = new Set(['s-noah']);
    await mount();
    await type('noah');
    vi.mocked(searchStudents).mockClear();

    await advance(5 * 60_000);
    expect(services.fetchAttendance).toHaveBeenCalledTimes(2);
    expect(searches()).toBe(0);

    // And is one, when somebody has come in since.
    present = new Set(['s-noah', 's-sofia']);
    await advance(5 * 60_000);
    expect(searches()).toBe(1);
  });

  it('changes once for a check-in, not again as the record lands', async () => {
    // Nobody else on his number, so the confirm is about him alone.
    vi.mocked(services.loadPhoneIndex).mockResolvedValueOnce({});
    await mount();
    await type('noah');
    const tap = async (text: string) => {
      const button = screen.getByText(text).closest('button')!;
      await act(async () => {
        fireEvent.pointerDown(button);
        fireEvent.pointerUp(button);
      });
      await settle();
    };
    await tap('Noah Adeyemi');
    vi.mocked(searchStudents).mockClear();

    await tap('Check in');
    await advance(1_000);
    expect(services.landRecords).toHaveBeenCalledTimes(1);
    expect(searches()).toBe(1);
  });
});
