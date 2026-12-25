/**
 * The kiosk that used to wait forever without saying so.
 *
 * With the runtime signing grant missing, every poll throws and pairing can
 * never complete — but the screen kept showing its code as though the approval
 * simply had not happened yet. These tests are about the difference between
 * patience and silence: a blip still says nothing, a persistent stall
 * eventually does.
 *
 * They also pin the thing that is deliberately *not* claimed. The screen never
 * says why it stalled, because it cannot tell: the Functions SDK reports a
 * failed fetch with the same `internal` code as a server-side throw. What it
 * knows for certain is where it got to, and that is all it reports.
 *
 * Time is driven rather than waited through, so the poll interval can grow
 * without these getting slower.
 */
import { act, fireEvent, render, screen, within } from '@/test/rtl';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PairingScreen, POLL_MS, TROUBLE_AFTER_FAILURES } from '@/kiosk/screens/PairingScreen';
import type { KioskServices } from '@/kiosk/KioskApp';
import type { Locale } from '@/lib/locales';

function servicesWith(poll: KioskServices['pollPairing']): KioskServices {
  return {
    beginPairing: vi.fn(async () => ({ code: 'HJ4K2P', secret: 's3cret', expiresInSeconds: 600 })),
    pollPairing: poll,
  } as unknown as KioskServices;
}

/** What the Functions SDK throws for both a dead network and a server 500. */
function callableFailure(): Error {
  const error = new Error('internal');
  (error as { code?: string }).code = 'functions/internal';
  return error;
}

/** Let pending promises settle, and optionally run the clock forward. */
async function tick(ms = 0): Promise<void> {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

/** Run `count` poll cycles. */
async function polls(count: number): Promise<void> {
  await tick(POLL_MS * count);
}

const STUCK = /pairing isn’t completing/;
const NO_CODE = /Can’t reach Tally right now/;

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

describe('PairingScreen', () => {
  it('shows the code it was given', async () => {
    const poll = vi.fn(async () => 'pending' as const);
    render(<PairingScreen services={servicesWith(poll)} onPaired={vi.fn()} />);
    await tick();

    expect(screen.getByText('HJ4K2P')).toBeInTheDocument();
  });

  it('says nothing about a single dropped poll', async () => {
    let count = 0;
    const poll = vi.fn(async () => {
      count += 1;
      if (count === 1) throw callableFailure();
      return 'pending' as const;
    });

    render(<PairingScreen services={servicesWith(poll)} onPaired={vi.fn()} />);
    await tick();
    await polls(TROUBLE_AFTER_FAILURES + 2);

    expect(screen.queryByText(STUCK)).not.toBeInTheDocument();
    expect(screen.queryByText(NO_CODE)).not.toBeInTheDocument();
  });

  it('stays quiet until the failures stop looking like a blip', async () => {
    const poll = vi.fn(async () => {
      throw callableFailure();
    });

    render(<PairingScreen services={servicesWith(poll)} onPaired={vi.fn()} />);
    await tick();
    await polls(TROUBLE_AFTER_FAILURES - 1);

    expect(screen.queryByText(STUCK)).not.toBeInTheDocument();

    await polls(1);
    expect(screen.getByText(STUCK)).toBeInTheDocument();
  });

  it('points a leader at the kiosk screen once the pairing will not complete', async () => {
    // What a missing token-signing grant produces, on every poll, forever.
    const poll = vi.fn(async () => {
      throw callableFailure();
    });

    render(<PairingScreen services={servicesWith(poll)} onPaired={vi.fn()} />);
    await tick();
    await polls(TROUBLE_AFTER_FAILURES);

    expect(screen.getByText(STUCK).textContent).toContain('choose Kiosk,');
    // The code stays up: it is still the right code, and a leader may be
    // mid-approval.
    expect(screen.getByText('HJ4K2P')).toBeInTheDocument();
  });

  it('says there are no codes left, and the way round, rather than blaming the wifi', async () => {
    const services = servicesWith(vi.fn(async () => 'pending' as const));
    const begin = vi.mocked(services.beginPairing);
    begin.mockRejectedValueOnce(
      Object.assign(new Error('Too many kiosks are pairing right now.'), {
        code: 'functions/resource-exhausted',
        details: { code: 'backend.pairingBusy' },
      }),
    );
    render(<PairingScreen services={services} onPaired={vi.fn()} />);
    await tick();

    expect(screen.getByText(/Too many kiosks are asking for a code/)).toBeInTheDocument();
    expect(screen.queryByText(NO_CODE)).not.toBeInTheDocument();

    // And it goes on asking.
    await tick(30_000);
    expect(screen.getByText('HJ4K2P')).toBeInTheDocument();
  });

  it('goes on saying it cannot reach Tally of a server too loaded to answer', async () => {
    // The same status, from in front of the function rather than from it.
    const services = servicesWith(vi.fn(async () => 'pending' as const));
    vi.mocked(services.beginPairing).mockRejectedValueOnce(
      Object.assign(new Error('429'), { code: 'functions/resource-exhausted' }),
    );
    render(<PairingScreen services={services} onPaired={vi.fn()} />);
    await tick();

    expect(screen.getByText(NO_CODE)).toBeInTheDocument();
  });

  it('does not claim to know why it stalled', async () => {
    const poll = vi.fn(async () => {
      throw callableFailure();
    });

    render(<PairingScreen services={servicesWith(poll)} onPaired={vi.fn()} />);
    await tick();
    await polls(TROUBLE_AFTER_FAILURES);

    // An `internal` code means either a dead network or a broken deployment,
    // so the screen must not blame Tally — nor the lobby wifi.
    const text = screen.getByText(STUCK).textContent ?? '';
    expect(text).not.toMatch(/can’t reach|offline|network/i);
    expect(text).not.toMatch(/permission|IAM|broken/i);
  });

  it('goes quiet again once polling recovers', async () => {
    let count = 0;
    const poll = vi.fn(async () => {
      count += 1;
      if (count <= TROUBLE_AFTER_FAILURES) throw callableFailure();
      return 'pending' as const;
    });

    render(<PairingScreen services={servicesWith(poll)} onPaired={vi.fn()} />);
    await tick();
    await polls(TROUBLE_AFTER_FAILURES);
    expect(screen.getByText(STUCK)).toBeInTheDocument();

    await polls(1);
    expect(screen.queryByText(STUCK)).not.toBeInTheDocument();
  });

  it('hands the uid up once the pairing is approved', async () => {
    const onPaired = vi.fn();
    const poll = vi.fn(async () => ({ uid: 'kiosk-uid' }));

    render(<PairingScreen services={servicesWith(poll)} onPaired={onPaired} />);
    await tick();
    await polls(1);

    expect(onPaired).toHaveBeenCalledWith('kiosk-uid');
  });

  it('says something different when it cannot even get a code', async () => {
    const services = {
      beginPairing: vi.fn(async () => {
        throw callableFailure();
      }),
      pollPairing: vi.fn(),
    } as unknown as KioskServices;

    render(<PairingScreen services={services} onPaired={vi.fn()} />);
    await tick();

    // Nothing has been handed to a leader yet, so there is nothing to go and
    // check — this one really is just "try again".
    expect(screen.getByText(NO_CODE)).toBeInTheDocument();
    expect(screen.queryByText('HJ4K2P')).not.toBeInTheDocument();
  });
});

describe('the reason a paired kiosk is here again', () => {
  it('says nothing above the code for a kiosk that was never paired', async () => {
    const poll = vi.fn(async () => 'pending' as const);
    render(<PairingScreen services={servicesWith(poll)} onPaired={vi.fn()} />);
    await tick();

    expect(screen.queryByTestId('kiosk-pairing-reason')).not.toBeInTheDocument();
  });

  it('says Tally was updated, so nobody reads a bare code as "somebody unpaired us"', async () => {
    const poll = vi.fn(async () => 'pending' as const);
    render(
      <PairingScreen
        services={servicesWith(poll)}
        reason={{ kind: 'updated' }}
        onPaired={vi.fn()}
      />,
    );
    await tick();

    expect(screen.getByTestId('kiosk-pairing-reason')).toHaveTextContent(/Tally was updated/);
    expect(screen.getByText('HJ4K2P')).toBeInTheDocument();
  });

  it('says when a retired kiosk stopped recording, so the register can be checked from then', async () => {
    const poll = vi.fn(async () => 'pending' as const);
    render(
      <PairingScreen
        services={servicesWith(poll)}
        reason={{ kind: 'retired', atMs: new Date('2026-09-06T09:12:00').getTime() }}
        onPaired={vi.fn()}
      />,
    );
    await tick();

    const reason = screen.getByTestId('kiosk-pairing-reason');
    expect(reason).toHaveTextContent(/retired/);
    expect(reason).toHaveTextContent(/9:12/);
    expect(reason).toHaveTextContent(/leader’s phone/);
  });
});

/*
 * What a retired or signed-out kiosk still holds. Pairing it again is the way
 * those records reach Tally, and this is the screen somebody reaches for the
 * reset on — so it says both, and stops offering the one thing that would
 * strand them: on iOS an installed copy of the kiosk starts with empty storage.
 */
describe('check-ins still on the tablet', () => {
  afterEach(() => {
    Reflect.deleteProperty(window.navigator as object, 'standalone');
  });

  /** iOS Safari, where the install offer is a line of instructions. */
  function asIosSafari(): void {
    Object.defineProperty(window.navigator, 'standalone', { value: false, configurable: true });
  }

  it('says how many are waiting, and that pairing sends them', async () => {
    const poll = vi.fn(async () => 'pending' as const);
    render(<PairingScreen services={servicesWith(poll)} onPaired={vi.fn()} waiting={12} />);
    await tick();

    expect(
      screen.getByText('12 check-ins waiting. Pair this tablet to send them.'),
    ).toBeInTheDocument();
  });

  it('offers to install only while nothing waits', async () => {
    asIosSafari();
    const poll = vi.fn(async () => 'pending' as const);
    const { unmount } = render(<PairingScreen services={servicesWith(poll)} onPaired={vi.fn()} />);
    await tick();
    expect(screen.getByText(/Add to Home Screen/)).toBeInTheDocument();
    unmount();

    render(<PairingScreen services={servicesWith(poll)} onPaired={vi.fn()} waiting={1} />);
    await tick();
    expect(screen.queryByText(/Add to Home Screen/)).not.toBeInTheDocument();
    expect(screen.getByText(/^1 check-in waiting\./)).toBeInTheDocument();
  });
});

/*
 * What this lobby speaks, chosen by whoever mounts the tablet. A different
 * fact from the picker above it — that one is the volunteer's own reading
 * language — and kept by the kiosk, not by this screen.
 */
describe('the lobby’s languages', () => {
  const pending = () => vi.fn(async () => 'pending' as const);

  function pressIn(group: HTMLElement, name: string): void {
    const button = within(group).getByRole('button', { name });
    act(() => {
      fireEvent.pointerDown(button);
      fireEvent.pointerUp(button);
    });
  }

  it('offers the pins only to a screen that can keep them', async () => {
    render(<PairingScreen services={servicesWith(pending())} onPaired={vi.fn()} />);
    await tick();
    expect(screen.queryByTestId('language-pins')).toBeNull();
  });

  it('pins a language in the order it was tapped, and unpins it again', async () => {
    const onPins = vi.fn();
    render(
      <PairingScreen
        services={servicesWith(pending())}
        onPaired={vi.fn()}
        pins={['zh-Hant']}
        onPins={onPins}
      />,
    );
    await tick();
    const pins = screen.getByTestId('language-pins');
    expect(within(pins).getByRole('button', { name: '繁體中文' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    pressIn(pins, 'Español');
    expect(onPins).toHaveBeenLastCalledWith(['zh-Hant', 'es-MX']);
    pressIn(pins, '繁體中文');
    expect(onPins).toHaveBeenLastCalledWith([]);
  });

  it('never offers English as a pin — it is on the switch regardless', async () => {
    render(
      <PairingScreen services={servicesWith(pending())} onPaired={vi.fn()} pins={[]} onPins={vi.fn()} />,
    );
    await tick();
    const pins = screen.getByTestId('language-pins');
    expect(within(pins).queryByRole('button', { name: 'English' })).toBeNull();
    // Nothing to preview until something is pinned.
    expect(screen.queryByTestId('language-switch')).toBeNull();
  });

  it('keeps every chosen language pressable at the cap, so a swap is possible', async () => {
    const onPins = vi.fn();
    const pins: Locale[] = ['zh-Hant', 'es-MX', 'zh-Hans'];
    render(
      <PairingScreen
        services={servicesWith(pending())}
        onPaired={vi.fn()}
        pins={pins}
        onPins={onPins}
      />,
    );
    await tick();
    const group = screen.getByTestId('language-pins');
    // Taking one off is the way to make room, so it must still answer.
    pressIn(group, '繁體中文');
    expect(onPins).toHaveBeenCalledWith(['es-MX', 'zh-Hans']);
  });

  it('shows the volunteer the switch a family will see', async () => {
    render(
      <PairingScreen
        services={servicesWith(pending())}
        onPaired={vi.fn()}
        pins={['zh-Hant', 'es-MX']}
        onPins={vi.fn()}
      />,
    );
    await tick();
    const preview = screen.getByTestId('language-switch');
    expect(Array.from(preview.querySelectorAll('button')).map((cell) => cell.textContent)).toEqual([
      'English',
      '繁體中文',
      'Español',
    ]);
  });
});
