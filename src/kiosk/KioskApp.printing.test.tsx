/**
 * Which taps print, and — the part worth pinning — which do not.
 *
 * A check-out prints nothing. Handing a child back does not produce an artifact;
 * the sticker went on at the door two hours ago. Neither does tapping a child who
 * is already checked in, which is the runaway reprint loop: a parent who does not
 * see a label appear taps again, and again. A second copy is a staff action on the
 * printer screen, deliberately out of a parent's reach.
 *
 * None of that is visible in the UI, which is exactly why it is tested here. The
 * pickup flow will be edited again, and the failure mode is silent — a printer
 * quietly producing a label per check-out, and a roll gone by the end of the
 * service.
 *
 * The other claim is the one the whole design rests on: printing cannot break a
 * check-in. The tick is painted before the write and before the label, and a
 * printer that throws must leave that untouched.
 */
import { act, cleanup, fireEvent, render, screen } from '@/test/rtl';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { KioskApp, type KioskPrinting, type KioskServices } from '@/kiosk/KioskApp';
import { DEFAULT_LABEL_TEMPLATE } from '@/lib/labelTemplate';
import { KIOSK_KEYS, KIOSK_ROSTER_VERSION } from '@/kiosk/storage';
import type { KioskBinding } from '@/kiosk/binding';
import type { KioskStudent } from '@/kiosk/search';
import { landEverything, sentRecords } from '@/test/kioskLanding';
import { createUploader } from '@/kiosk/uploader';
import { BROTHER_VENDOR_ID } from '@/lib/printerVendor';

const ADA: KioskStudent = {
  id: 'student-ada',
  firstName: 'Ada',
  lastName: 'Lovelace',
  grade: 8,
  searchName: 'ada lovelace',
  hasAllergies: false,
};

/** Ada's brother — only her brother in the tests that say so. */
const BYRON: KioskStudent = {
  id: 'student-byron',
  firstName: 'Byron',
  lastName: 'Lovelace',
  grade: 5,
  searchName: 'byron lovelace',
  hasAllergies: false,
};

const ROSTER = [ADA, BYRON];

function binding(overrides: Partial<KioskBinding> = {}): KioskBinding {
  const now = Date.now();
  return {
    eventId: 'nursery-today',
    seriesId: null,
    title: 'Sunday Nursery',
    startAtMs: now - 60_000,
    endAtMs: now + 3_600_000,
    checkInClosesAtMs: now + 3_600_000,
    requiresCheckOut: true,
    labelTemplate: DEFAULT_LABEL_TEMPLATE,
    boundAtMs: now,
    ...overrides,
  };
}

const printing = {
  warmLabel: vi.fn(),
  printLabel: vi.fn(),
  forgetLabel: vi.fn(),
  setAllergySource: vi.fn(),
  forgetAllergies: vi.fn(),
  currentState: vi.fn(() => ({ kind: 'ready' as const, config: { model: 'QL-810W', label: '62x29' } })),
  subscribe: vi.fn(() => () => {}),
  ready: vi.fn(async () => ({ kind: 'ready' as const, config: { model: 'QL-810W', label: '62x29' } })),
  reprintLabel: vi.fn(),
  printedTonight: vi.fn(() => []),
  owedLabels: vi.fn(() => []),
  printOwedLabels: vi.fn(),
  settleOwed: vi.fn(),
  closePrinter: vi.fn(async () => {}),
  labelPreview: vi.fn(() => []),
  forgetGathering: vi.fn(),
  testPrint: vi.fn(),
  /* The print server: none, which is every kiosk these suites are about. */
  readPrintServer: () => null,
} as unknown as KioskPrinting;

/** Who the register says is already here. Reassigned per test. */
let present = new Set<string>();
let checkedOut = new Set<string>();
/** The family digits, so only the tests about families see one. */
let last4: Record<string, string[]> = {};

const services = {
  restoredSession: vi.fn(async () => ({ uid: 'kiosk_kiosk-test-device', reason: null })),
  reportStanding: vi.fn(async () => 'live' as const),
  unpair: vi.fn(async () => {}),
  loadRoster: vi.fn(async () => ROSTER),
  loadPhoneIndex: vi.fn(async () => last4),
  loadParticipation: vi.fn(async () => ({
    participated: new Set<string>(),
    recent: new Set<string>(),
  })),
  fetchAttendance: vi.fn(async () => ({ present, checkedOut, arrivals: new Map<string, string>() })),
  fetchPulse: vi.fn(async () => null),
  rememberPulse: vi.fn(),
  refetchRoster: vi.fn(async () => {}),
  refetchPhoneIndex: vi.fn(async () => {}),
  refetchParticipation: vi.fn(async () => {}),
  fetchAllergyNote: vi.fn(async () => null),
  landRecords: vi.fn(landEverything),
  reachTally: vi.fn(async () => true),
  createUploader,
} as unknown as KioskServices;

vi.mock('@/kiosk/services', () => services);
vi.mock('@/kiosk/printing', () => printing);

/**
 * `KioskApp` decides whether to load the printing module from localStorage
 * before importing it, so the fake is only reached when this key is set.
 */
function configurePrinter(): void {
  localStorage.setItem(KIOSK_KEYS.printer, JSON.stringify({ model: 'QL-810W', label: '62x29' }));
}

async function settle(): Promise<void> {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
  });
}

/** Boot the kiosk straight into a bound, ready screen. */
async function mount(bound: KioskBinding = binding()): Promise<void> {
  localStorage.setItem(KIOSK_KEYS.binding, JSON.stringify(bound));
  localStorage.setItem(
    KIOSK_KEYS.roster,
    JSON.stringify({ version: KIOSK_ROSTER_VERSION, fetchedAtMs: Date.now(), students: ROSTER }),
  );
  render(<KioskApp />);
  await settle();
}

/**
 * Search for Ada and open the confirm screen.
 *
 * `fireEvent` rather than a click throughout: jsdom has no `PointerEvent`
 * constructor, and the keyboard delegates a single listener on its container —
 * so the event has to be a real bubbling one on the key itself.
 *
 * The keys act on contact and everything else waits for the lift, which is why
 * the rows and the buttons here take the finger off again and the typing does
 * not (see components/tapGuard.ts).
 */
async function pickAda(): Promise<void> {
  for (const key of ['A', 'D', 'A']) {
    await act(async () => {
      fireEvent.pointerDown(screen.getByText(key, { selector: '[data-key]' }));
    });
  }
  const row = screen.getByText('Ada Lovelace').closest('button')!;
  await act(async () => {
    fireEvent.pointerDown(row);
    fireEvent.pointerUp(row);
  });
  await settle();
}

/** Tap a button by its visible text, the way the kiosk expects to be tapped. */
async function tap(text: RegExp | string): Promise<void> {
  // Down *and* up, because every button on the kiosk waits for the lift now —
  // a press alone is a gesture the control has not decided about yet (see
  // components/tapGuard.ts).
  const button = screen.getByText(text).closest('button')!;
  await act(async () => {
    fireEvent.pointerDown(button);
    fireEvent.pointerUp(button);
  });
  await settle();
}

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  vi.clearAllMocks();
  localStorage.clear();
  present = new Set();
  checkedOut = new Set();
  last4 = {};
  configurePrinter();
});

afterEach(() => {
  vi.useRealTimers();
  localStorage.clear();
});

describe('printing from the kiosk flow', () => {
  it('prints one label when a child is checked in', async () => {
    await mount();
    await pickAda();

    await tap('Check in');

    expect(printing.printLabel).toHaveBeenCalledTimes(1);
    expect(vi.mocked(printing.printLabel).mock.calls[0]?.[2].id).toBe(ADA.id);
  });

  it('warms the label when the confirm screen opens, before anything is tapped', async () => {
    await mount();
    await pickAda();

    // The whole reason a label is moving by the time the tick paints.
    expect(printing.warmLabel).toHaveBeenCalledTimes(1);
    expect(printing.printLabel).not.toHaveBeenCalled();
  });

  it('does not print when a child is checked out', async () => {
    // Ada is already here, and this gathering hands children back, so the tap
    // is a check-out.
    present = new Set([ADA.id]);
    await mount();
    await pickAda();

    expect(printing.warmLabel).not.toHaveBeenCalled();

    await tap(/check out/i);

    expect(printing.printLabel).not.toHaveBeenCalled();
    expect(sentRecords(services.landRecords, 'check-out')).toHaveLength(1);
  });

  it('does not print for a child who is already checked in', async () => {
    // Present, on a gathering that does not track check-out: the intent is
    // `done`, and tapping it again must not be a way to get another sticker.
    present = new Set([ADA.id]);
    await mount(binding({ requiresCheckOut: false }));
    await pickAda();

    expect(printing.warmLabel).not.toHaveBeenCalled();
    expect(printing.printLabel).not.toHaveBeenCalled();
  });

  it('does not print for a child who has already been checked out', async () => {
    present = new Set([ADA.id]);
    checkedOut = new Set([ADA.id]);
    await mount();
    await pickAda();

    expect(printing.warmLabel).not.toHaveBeenCalled();
    expect(printing.printLabel).not.toHaveBeenCalled();
  });

  it('forgets the warm label when the parent backs out of the confirm screen', async () => {
    await mount();
    await pickAda();

    await tap(/Back/);

    expect(printing.forgetLabel).toHaveBeenCalledWith(ADA.id);
    expect(printing.printLabel).not.toHaveBeenCalled();
  });

  it('still checks in when the label cannot be printed', async () => {
    // printLabel is documented never to throw, but the tick must not depend on
    // that being true.
    vi.mocked(printing.printLabel).mockImplementationOnce(() => {
      throw new Error('cover open');
    });

    await mount();
    await pickAda();

    await tap('Check in');

    expect(screen.getByText(/checked in/i)).toBeTruthy();
    expect(sentRecords(services.landRecords, 'check-in')).toHaveLength(1);
  });

  it('says nothing to a parent about the printer', async () => {
    vi.mocked(printing.currentState).mockReturnValue({
      kind: 'trouble',
      // The printer library's own words, which is one of the two notes that
      // is not a key of ours — see `PrinterNote`.
      message: { text: 'No media when printing' },
      advice: { text: 'Check the roll.' },
    });

    await mount();

    // The message belongs on the staff screen. A parent gets a dot in the
    // corner at most, and never the words.
    expect(screen.queryByText(/No media/)).toBeNull();
    expect(screen.queryByText(/Check the roll/)).toBeNull();
  });
});

describe('a gathering with no label template', () => {
  it('prints nothing, and does not even warm', async () => {
    await mount(binding({ labelTemplate: null }));
    await pickAda();

    await tap('Check in');

    expect(printing.warmLabel).not.toHaveBeenCalled();
    expect(printing.printLabel).not.toHaveBeenCalled();
    expect(sentRecords(services.landRecords, 'check-in')).toHaveLength(1);
  });
});

/**
 * A family is where the label rules and a bulk action meet, and where the
 * accounting has to stay exact: the queue holds eight, so a screen that warmed
 * a raster it never printed — or printed one nobody ticked — would be spending
 * the roll and the cache on a child who is not there.
 */
describe('a family checked in together', () => {
  /** Ada and Byron answer to the same two numbers, and nobody else does. */
  function asSiblings(): void {
    last4 = { '0134': [ADA.id, BYRON.id], '7788': [ADA.id, BYRON.id] };
  }

  /** A ticked sibling, unticked — a row in a list that scrolls, so on lift. */
  async function toggle(name: string): Promise<void> {
    const row = screen.getByText(name).closest('button')!;
    await act(async () => {
      fireEvent.pointerDown(row);
      fireEvent.pointerUp(row);
    });
    await settle();
  }

  it('warms both labels, and prints one each', async () => {
    asSiblings();
    await mount();
    await pickAda();

    /*
     * Only Ada, because only Ada is ticked. Warming follows the tick rather
     * than the offer: rasterising for every name the phone guess turned up
     * would spend a few hundred thousand pixels per child a parent was never
     * going to take, in the same worker the one they did take is queued behind.
     */
    expect(vi.mocked(printing.warmLabel).mock.calls.map((call) => call[2].id)).toEqual([ADA.id]);

    // The tick is what buys the sibling a head start, and it still lands ahead
    // of the thumb: a tick is followed by a look at the list, and the commit is
    // a separate press.
    await toggle('Byron Lovelace');
    expect(vi.mocked(printing.warmLabel).mock.calls.map((call) => call[2].id).sort()).toEqual(
      [ADA.id, BYRON.id].sort(),
    );

    await tap(/check in 2/i);

    expect(vi.mocked(printing.printLabel).mock.calls.map((call) => call[2].id).sort()).toEqual(
      [ADA.id, BYRON.id].sort(),
    );
  });

  it('forgets the label of a sibling the parent ticks and then thinks better of', async () => {
    asSiblings();
    await mount();
    await pickAda();

    await toggle('Byron Lovelace');
    await toggle('Byron Lovelace');
    await tap(/check in 1/i);

    expect(printing.forgetLabel).toHaveBeenCalledWith(BYRON.id);
    expect(printing.printLabel).toHaveBeenCalledTimes(1);
    expect(vi.mocked(printing.printLabel).mock.calls[0]?.[2].id).toBe(ADA.id);
  });

  it('warms nothing for a family being checked out', async () => {
    // Both are here, and this gathering hands children back: two check-outs,
    // and a check-out has never produced a sticker.
    asSiblings();
    present = new Set([ADA.id, BYRON.id]);
    await mount();
    await pickAda();

    expect(printing.warmLabel).not.toHaveBeenCalled();

    // Both still arrive ticked here, and deliberately: a pickup's ticks come
    // off the register — who actually walked in together — rather than off a
    // guess, so the change to the check-in tick leaves this alone.
    await tap(/check out 2/i);

    expect(printing.printLabel).not.toHaveBeenCalled();
    expect(sentRecords(services.landRecords, 'check-out')).toHaveLength(2);
  });
});

/**
 * The printing chunk may not import Firebase — that split is what
 * `check-kiosk-budget.mjs` defends — so the one callable a label needs is handed
 * across rather than reached for. A wire nobody connects is a label that quietly
 * prints `Allergy` instead of the peanut, which is the failure this pins.
 */
describe('the allergy lookup', () => {
  it('hands the printing module a way to read one child’s note', async () => {
    await mount();

    expect(printing.setAllergySource).toHaveBeenCalledWith(services.fetchAllergyNote);
  });

  it('takes it back when the kiosk tears down', async () => {
    await mount();

    cleanup();

    // A module held alive by a dynamic import must not go on holding a callable
    // bound to a session that has gone.
    expect(printing.setAllergySource).toHaveBeenLastCalledWith(null);
  });
});

/**
 * The printing chunk lands after the kiosk is already bound, on every boot of a
 * kiosk that prints. The roster, the indexes and the register have been read by
 * then, and its arrival is no reason to read them again.
 */
describe('the printing chunk landing on a bound kiosk', () => {
  it('reads nothing a second time', async () => {
    localStorage.removeItem(KIOSK_KEYS.printer);
    let answer: (devices: { vendorId: number }[]) => void = () => {};
    const granted = new Promise<{ vendorId: number }[]>((resolve) => {
      answer = resolve;
    });
    Object.defineProperty(navigator, 'usb', {
      configurable: true,
      value: { getDevices: () => granted, addEventListener: () => {} },
    });
    try {
      await mount();
      expect(services.loadRoster).toHaveBeenCalledTimes(1);
      expect(printing.subscribe).not.toHaveBeenCalled();

      answer([{ vendorId: BROTHER_VENDOR_ID }]);
      await settle();
      await settle();
      expect(printing.subscribe).toHaveBeenCalled();

      expect(services.loadRoster).toHaveBeenCalledTimes(1);
      expect(services.loadPhoneIndex).toHaveBeenCalledTimes(1);
      expect(services.loadParticipation).toHaveBeenCalledTimes(1);
      expect(services.fetchAttendance).toHaveBeenCalledTimes(1);
      expect(services.fetchPulse).toHaveBeenCalledTimes(1);
      expect(services.reportStanding).toHaveBeenCalledTimes(1);
    } finally {
      delete (navigator as { usb?: unknown }).usb;
    }
  });
});
