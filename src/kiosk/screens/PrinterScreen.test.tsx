/**
 * Setting a kiosk up by connecting a printer rather than by answering a list.
 *
 * The screen used to open with two selects and a **Check the printer** button
 * that offered chips somebody could ignore. Both selects defaulted to the last
 * kiosk's answer, and getting either wrong is a badge that comes out at the
 * wrong size or does not come out at all — on a Sunday, in front of a queue,
 * for a volunteer who has no way to know which of the two was wrong.
 *
 * So connecting asks the printer. What these pin is the half that is not the
 * asking: that the screen adopts what came back rather than what it was
 * showing, and that it *says* when an answer was a guess — an ambiguous roll
 * silently chosen is exactly the wrong-roll Sunday the detection was supposed
 * to prevent.
 */
import { act, fireEvent, render, screen, within } from '@/test/rtl';
import type { ComponentProps } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { PrinterScreen } from '@/kiosk/screens/PrinterScreen';
import type { KioskPrinting } from '@/kiosk/KioskApp';
import type {
  Label,
  PrinterConfig,
  PrinterDetection,
  PrinterLogEntry,
  PrinterNote,
  PrinterState,
  PrinterStatus,
  ServerPrinterChoice,
} from '@/kiosk/printing';
import { describeAge, describeEntry } from '@/kiosk/printing/log';
import { labelsForModel } from '@vrwarp/brother-ql-webusb/labels';

/**
 * A label, as far as this screen reads one: something to identify and a name to
 * put on a chip. The tables themselves are `detect.test.ts`.
 */
function label(identifier: string, name: string): Label {
  return { identifier, name } as unknown as Label;
}

const PLAIN_NAME = '62mm endless';
const RED_NAME = '62mm endless (black/red/white)';
const BADGE_NAME = '62mm x 29mm die-cut';
const PLAIN_62 = label('62', PLAIN_NAME);
const RED_62 = label('62red', RED_NAME);
const BADGE = label('62x29', BADGE_NAME);

/** A status packet, as far as this screen reads one. */
function status(overrides: Record<string, unknown> = {}): PrinterStatus {
  return {
    mediaWidthMm: 62,
    mediaType: 'continuous',
    errors: [] as { byte: number; bit: number; message: string }[],
    ...overrides,
  } as unknown as PrinterStatus;
}

function detection(overrides: Partial<PrinterDetection> = {}): PrinterDetection {
  return {
    config: { model: 'QL-810W', label: '62x29' },
    modelFromPrinter: true,
    matched: [BADGE],
    status: status({ mediaType: 'die-cut' }),
    ...overrides,
  };
}

/**
 * The printing handle, with the two doors onto the printer scripted.
 *
 * The real one is a rasteriser, a worker and a WebUSB device; this screen wants
 * a list of models, a list of media, a state, and an answer from whichever
 * button was pressed.
 */
function handleWith(found: PrinterDetection | null, events: PrinterLogEntry[] = []) {
  const printing = {
    modelIdentifiers: () => ['QL-810W', 'QL-800'],
    labelsForModel: () => [PLAIN_62, RED_62, BADGE],
    labelName: (entry?: { name?: string }) => entry?.name ?? '',
    subscribe: () => () => {},
    currentState: () => ({ kind: 'ready' as const, config: { model: 'QL-810W', label: '62x29' } }),
    configure: vi.fn(async () => {}),
    setCompression: vi.fn((enabled: boolean): PrinterConfig | null =>
      enabled ? { model: 'QL-810W', label: '62x29' } : { model: 'QL-810W', label: '62x29', compress: false },
    ),
    pairPrinter: vi.fn(async () => found),
    checkPrinter: vi.fn(async () => found),
    forgetPrinter: vi.fn(async (): Promise<PrinterConfig | null> => null),
    testPrint: vi.fn(),
    ready: vi.fn(async () => ({ kind: 'trouble' as const, message: { key: 'troubleNotFound' as const }, advice: null })),
    LOOK_AGAIN: 'look-again',
    printerLog: () => events,
    printerLogText: () => 'the whole record',
    describeAge,
    describeEntry,
    /* The print server: none, unless a suite hands one over. */
    readPrintServer: vi.fn((): { url: string; token: string; rev: number } | null => null),
    listServerPrinters: vi.fn(async (): Promise<ServerPrinterChoice[]> => []),
    pairServerPrinter: vi.fn(async () => found),
    describeFailure: vi.fn(
      (): { message: PrinterNote; advice: PrinterNote | null } => ({
        message: { key: 'troubleNoPrintServer' },
        advice: null,
      }),
    ),
  };
  return printing as unknown as KioskPrinting & typeof printing;
}

function mount(
  printing: KioskPrinting,
  config: PrinterConfig = { model: 'QL-800', label: '62' },
  extra: Partial<ComponentProps<typeof PrinterScreen>> = {},
  locale?: 'zh-Hant',
) {
  render(
    <PrinterScreen
      printing={printing}
      config={config}
      // Set-up mode on a kiosk that already has a printer, which is what these
      // suites are about: they press connect and check and read what comes back.
      hasConfig
      printedTonight={[]}
      onReprint={vi.fn()}
      onDone={vi.fn()}
      {...extra}
    />,
    locale ? { locale } : undefined,
  );
}

/**
 * A real tap: down and up on the same control, as a finger makes it.
 *
 * At the origin because `useTap` asks whether the lift landed inside the
 * control's box, and jsdom lays nothing out — every `getBoundingClientRect` is
 * a zero-sized box at 0,0, so 0,0 is the only point inside one.
 */
async function press(name: RegExp, scope?: HTMLElement): Promise<void> {
  const button = (scope ? within(scope) : screen).getByRole('button', { name });
  await act(async () => {
    fireEvent.pointerDown(button, { pointerId: 1, clientX: 0, clientY: 0 });
    fireEvent.pointerUp(button, { pointerId: 1, clientX: 0, clientY: 0 });
  });
}

/**
 * The fold whose summary reads this, as something to search inside.
 *
 * Two of them now carry a **Copy** button, and a query across the whole screen
 * cannot say which — which is the test noticing the same thing a volunteer
 * would, so the answer is to name the section rather than to number the button.
 */
function fold(summary: string): HTMLElement {
  const details = screen.getByText(summary).closest('details');
  if (!details) throw new Error(`no fold titled ${summary}`);
  return details;
}

/** The same, for a control found by its words rather than its role. */
async function pressText(text: string): Promise<void> {
  const button = screen.getByText(text, { selector: 'button' });
  await act(async () => {
    fireEvent.pointerDown(button, { pointerId: 1, clientX: 0, clientY: 0 });
    fireEvent.pointerUp(button, { pointerId: 1, clientX: 0, clientY: 0 });
  });
}

/** The same handle, stuck in a state where the printer is not currently there. */
function handleUnpaired(): KioskPrinting {
  const printing = handleWith(null);
  return {
    ...printing,
    currentState: (): PrinterState => ({ kind: 'unpaired', searching: false }),
  } as unknown as KioskPrinting;
}

/**
 * The same handle, reading the library's own table for the roll list.
 *
 * Stubbed everywhere else here because the tables are `detect.test.ts`'s
 * business; what this one is for is what the real table does with a model it
 * does not carry, which is throw.
 */
function handleWithRealTables(): KioskPrinting {
  const printing = handleWith(null);
  return {
    ...printing,
    labelsForModel,
    currentState: (): PrinterState => ({
      kind: 'ready',
      config: { model: 'QL-9999', label: '62x29' },
    }),
  } as unknown as KioskPrinting;
}

describe('a stored model the tables do not carry', () => {
  /*
   * `readPrinterConfig` asks only for a non-empty string, so a config edited by
   * hand — or written by a kiosk whose tables still had the model — reaches
   * this screen saying whatever it says. The library throws on it, and a throw
   * from a render took the whole kiosk down with it, on the one screen that
   * would have let somebody pick a model the tables do know.
   */
  const UNKNOWN: PrinterConfig = { model: 'QL-9999', label: '62x29' };

  it('opens rather than throwing, with the model still somebody’s to pick', () => {
    expect(() => mount(handleWithRealTables(), UNKNOWN)).not.toThrow();

    const select = screen.getByLabelText('Printer model');
    expect(within(select).getByRole('option', { name: 'QL-810W' })).toBeInTheDocument();
  });

  it('says so where the roll would have been', () => {
    mount(handleWithRealTables(), UNKNOWN);

    expect(
      screen.getByText(/QL-9999 · Can’t find the printer this kiosk is set up for/),
    ).toBeInTheDocument();
  });

  it('writes a roll that fits as soon as a real model is picked', () => {
    const printing = handleWithRealTables();
    mount(printing, UNKNOWN);

    fireEvent.change(screen.getByLabelText('Printer model'), { target: { value: 'QL-810W' } });

    expect(printing.configure).toHaveBeenCalledWith({ model: 'QL-810W', label: '62x29' });
  });
});

describe('a printer the tablet policy granted', () => {
  /*
   * A managed kiosk has no set-up step, and on the screen where one would have
   * been that reads as a step somebody skipped. The note exists to say the
   * absence is the design — and to say it in the state that sends a volunteer
   * looking, which is the one where the printer is not currently answering.
   */

  it('says so when the printer is not there, so nobody hunts for a missed step', () => {
    mount(handleUnpaired(), { model: 'QL-810W', label: '62x29', viaPolicy: true });

    expect(screen.getByText(/no setup is needed/i)).toBeInTheDocument();
  });

  it('says nothing of the sort on a kiosk somebody paired by hand', () => {
    mount(handleUnpaired(), { model: 'QL-810W', label: '62x29' });

    expect(screen.queryByText(/no setup is needed/i)).not.toBeInTheDocument();
  });

  it('leaves the advice that is actually actionable in place beside it', () => {
    // The note is a reference line, not a replacement: plugging the printer
    // back in is still the repair, and the screen still says so.
    mount(handleUnpaired(), { model: 'QL-810W', label: '62x29', viaPolicy: true });

    expect(screen.getByText(/power and cable/i)).toBeInTheDocument();
  });
});

describe('which dialog Connect is about to open', () => {
  /*
   * The sentence under *Connect* used to promise, unconditionally, a browser
   * window listing USB devices to pick the QL from. On a tablet whose origin
   * already holds the printer — which is every managed one, and any that has
   * been paired before — Chrome opens no list at all, and the only dialog is
   * Android's own *Allow Chrome to access QL-810W?*. So the screen was telling
   * somebody to pick from a list that was never going to appear, at the one
   * moment they are standing there wondering what they are looking at.
   *
   * The test drives the real `hasGrantedPrinter` through a stubbed bus rather
   * than mocking the module, because what is being pinned is the *condition* —
   * a Brother device already granted to this origin — and a mock would pin only
   * that the branch exists.
   */

  function granting(devices: { vendorId: number }[]) {
    Object.defineProperty(navigator, 'usb', {
      configurable: true,
      value: { getDevices: async () => devices },
    });
  }

  afterEach(() => {
    Reflect.deleteProperty(navigator as unknown as Record<string, unknown>, 'usb');
  });

  it('names Android when the browser already holds the printer', async () => {
    granting([{ vendorId: 0x04f9 }]);
    mount(handleUnpaired(), { model: 'QL-810W', label: '62x29' }, { hasConfig: false });

    expect(await screen.findByText(/tap “Allow” when Android asks/i)).toBeInTheDocument();
    expect(screen.queryByText(/browser list of USB devices/i)).not.toBeInTheDocument();
  });

  it('still promises the chooser where there is no grant to skip it', async () => {
    granting([]);
    mount(handleUnpaired(), { model: 'QL-810W', label: '62x29' }, { hasConfig: false });

    expect(await screen.findByText(/browser list of USB devices/i)).toBeInTheDocument();
    expect(screen.queryByText(/tap “Allow” when Android asks/i)).not.toBeInTheDocument();
  });

  it('is not fooled by some other vendor on the bus', async () => {
    // The tablet policy pre-grants Zebra and Dymo too, and a grant for a
    // printer this kiosk cannot drive is not a reason to promise no chooser:
    // connecting one still opens the list.
    granting([{ vendorId: 0x0a5f }]);
    mount(handleUnpaired(), { model: 'QL-810W', label: '62x29' }, { hasConfig: false });

    expect(await screen.findByText(/browser list of USB devices/i)).toBeInTheDocument();
  });
});

describe('checking whether the tablet policy took', () => {
  /*
   * The one control on this screen aimed at a question rather than at a
   * printer. A page cannot tell a policy grant from a chooser grant — the
   * browser returns the same device for both — so the module infers it from
   * "granted here, and nobody set one up", which a hand-paired kiosk has
   * already spent. This puts the kiosk back in that position on purpose.
   *
   * What these pin is that the three answers stay three: granted, nothing, and
   * could-not-ask. Collapsing the last two is how a tablet that is correctly
   * staged gets staged again.
   */

  const GRANTED: PrinterConfig = {
    model: 'QL-810W',
    label: '62x29',
    guessed: true,
    viaPolicy: true,
  };

  function handleThatAnswers(answer: PrinterConfig | null) {
    const printing = handleWith(detection());
    printing.forgetPrinter = vi.fn(async () => answer);
    return printing;
  }

  it('reports a grant as a grant', async () => {
    mount(handleThatAnswers(GRANTED));

    await press(/ask the tablet/i);

    expect(screen.getByText(/Printer access granted by tablet settings/i)).toBeInTheDocument();
  });

  it('reports an empty answer without saying which cause it was', async () => {
    mount(handleThatAnswers(null));

    await press(/ask the tablet/i);

    const said = screen.getByText(/No printer access came from tablet settings/i);
    expect(said).toBeInTheDocument();
    // Not in force, or not plugged in. The screen cannot tell, and the one
    // thing that can is named rather than guessed at.
    expect(said).toHaveTextContent('chrome://policy');
  });

  it('says a check it could not run established nothing, rather than nothing found', async () => {
    const printing = handleWith(detection());
    printing.forgetPrinter = vi.fn(async () => {
      throw new Error('the bus never answered');
    });
    mount(printing);

    await press(/ask the tablet/i);

    expect(screen.getByText(/Couldn’t run the check/i)).toBeInTheDocument();
    expect(screen.queryByText(/No printer access came from tablet settings/i)).not.toBeInTheDocument();
  });

  it('carries the condition that makes the answer worth anything', () => {
    // An old chooser grant produces a pass indistinguishable from the real
    // one, and this screen cannot check whether it was revoked. Saying so is
    // the whole difference between a check and a false pass.
    mount(handleWith(detection()));

    expect(screen.getByText(/revoke this site’s USB permission/i)).toBeInTheDocument();
  });

  it('answers the press while it is still asking', async () => {
    let answer: (config: PrinterConfig | null) => void = () => {};
    const printing = handleWith(detection());
    printing.forgetPrinter = vi.fn(
      () =>
        new Promise<PrinterConfig | null>((resolve) => {
          answer = resolve;
        }),
    );
    mount(printing);

    await press(/ask the tablet/i);
    expect(screen.getByText('Asking…')).toBeInTheDocument();

    await act(async () => {
      answer(GRANTED);
    });
    expect(screen.getByText(/Printer access granted by tablet settings/i)).toBeInTheDocument();
  });

  it('tells whoever holds the config that this kiosk no longer has one', async () => {
    const onConfigChange = vi.fn();
    mount(handleThatAnswers(null), { model: 'QL-800', label: '62' }, { onConfigChange });

    await press(/ask the tablet/i);

    // `hasConfig` is what stops the screen drawing a model and a roll it does
    // not have. Nothing else this screen writes can take the config away, so
    // nothing else has to report before Done.
    expect(onConfigChange).toHaveBeenCalledWith(null);
  });

  it('adopts what came back rather than what the selects were holding', async () => {
    mount(handleThatAnswers(GRANTED), { model: 'QL-800', label: '62' });

    await press(/ask the tablet/i);

    expect(screen.getByLabelText('Printer model')).toHaveValue('QL-810W');
    expect(screen.getByLabelText('Loaded label')).toHaveValue('62x29');
  });
});

describe('connecting a printer', () => {
  it('asks the printer what it is, rather than taking what the screen showed', async () => {
    const printing = handleWith(detection());
    mount(printing);

    await press(/Connect the printer|Connect this printer again|Connect a different printer/);

    // The screen was set up as a QL-800 with 62mm tape, which is what the
    // selects would have sent. What the printer said is what the kiosk is now.
    expect(printing.pairPrinter).toHaveBeenCalledWith({ model: 'QL-800', label: '62' });
    expect(screen.getByLabelText('Printer model')).toHaveValue('QL-810W');
    expect(screen.getByLabelText('Loaded label')).toHaveValue('62x29');
  });

  it('says what it read, so somebody can see it is right', async () => {
    mount(handleWith(detection()));

    await press(/Connect the printer|Connect this printer again|Connect a different printer/);

    /*
     * Once, and in two halves: the head says where the values came from, the
     * model row carries the values. They used to be printed three times — the
     * state line, a notice under it, and the row — loudest where they were
     * least use, and the notice's job was really the *other* branch, the one
     * where something had to be guessed.
     */
    expect(screen.getByText('Connected. Model and roll detected automatically.')).toBeInTheDocument();
    expect(screen.getByText(/QL-810W · 62mm x 29mm die-cut/)).toBeInTheDocument();
  });

  it('does not call an untested printer ready', async () => {
    /*
     * Connected is a fact the bus can prove; ready is not. It said "Connected
     * and ready." with nothing yet through the machine, and the only line that
     * said anything was outstanding appeared *after* a test label — so the
     * state that most needed to say "you are not finished" was the one that
     * read as finished.
     */
    mount(handleWith(detection()));

    await press(/Connect the printer|Connect this printer again|Connect a different printer/);

    expect(screen.queryByText(/ready/)).not.toBeInTheDocument();
    expect(
      screen.getByText('Print a test label to be sure, then go back and set the kiosk.'),
    ).toBeInTheDocument();
  });

  it('reports a test label as sent rather than as printed', async () => {
    // `testPrint` returns void and enqueues, so a line claiming one came out
    // would be a claim about the tape painted before the rasteriser had run.
    const printing = handleWith(detection());
    mount(printing);

    await press(/Connect the printer|Connect this printer again|Connect a different printer/);
    await press(/Print a test label/);

    expect(printing.testPrint).toHaveBeenCalled();
    expect(
      screen.getByText('Test label sent. Check that it printed cleanly.'),
    ).toBeInTheDocument();
    expect(
      screen.getByText('This kiosk still needs a gathering. Tap “Back to the gatherings”.'),
    ).toBeInTheDocument();
  });

  it('says so when the roll had to be guessed, and offers the other one', async () => {
    /*
     * 62mm tape is both `62` and `62red` and the packet cannot see the
     * difference. Choosing silently is how a church with the black/red roll
     * finds out on a Sunday; this is the sentence that stops that.
     */
    const printing = handleWith(
      detection({
        config: { model: 'QL-810W', label: '62' },
        matched: [PLAIN_62, RED_62],
        status: status(),
      }),
    );
    mount(printing);

    await press(/Connect the printer|Connect this printer again|Connect a different printer/);

    expect(
      screen.getByText(/62 mm continuous is loaded, and more than one roll is that size/),
    ).toBeInTheDocument();
    expect(screen.getByText(/Set to 62mm endless/)).toBeInTheDocument();

    // And the other one is one press away, not a select somebody has to open.
    await pressText(RED_NAME);
    expect(printing.configure).toHaveBeenCalledWith({ model: 'QL-810W', label: '62red' });
    expect(screen.getByText(/Set to 62mm endless \(black\/red\/white\)/)).toBeInTheDocument();
  });

  it('says so when the printer would not name itself', async () => {
    // The list is still somebody's to answer, and they have to be told that.
    mount(handleWith(detection({ modelFromPrinter: false })));

    await press(/Connect the printer|Connect this printer again|Connect a different printer/);

    expect(
      screen.getByText(/Couldn’t detect the printer model\. Check that QL-810W is right/),
    ).toBeInTheDocument();
  });

  it('says so when the roll is one no printer here takes', async () => {
    mount(handleWith(detection({ matched: [], status: status({ mediaWidthMm: 38 }) })));

    await press(/Connect the printer|Connect this printer again|Connect a different printer/);

    expect(
      screen.getByText(/38 mm continuous is loaded, which doesn’t match any roll size this printer supports/),
    ).toBeInTheDocument();
  });

  it('leaves the screen as it was when the chooser was dismissed', async () => {
    // Nothing was connected, so nothing is claimed about what is connected.
    mount(handleWith(null));

    await press(/Connect the printer|Connect this printer again|Connect a different printer/);

    expect(screen.getByLabelText('Printer model')).toHaveValue('QL-800');
    expect(screen.queryByText(/Read off the printer:/)).not.toBeInTheDocument();
  });
});

describe('checking a printer that is already connected', () => {
  /*
   * Mid-evening, which is where this control lives now. The set-up screen's
   * ready state has one secondary — the one that re-pairs — because a volunteer
   * standing there has come to connect a printer and prove it prints, and a
   * second benign check beside the proof is a control with nothing to do.
   */
  const midEvening = { onReprintByName: vi.fn(), gatheringPrints: true };

  it('offers the compression switch, on by default, and tells the module and the app when it changes', async () => {
    const printing = handleWith(detection());
    const onConfigChange = vi.fn();
    mount(printing, { model: 'QL-810W', label: '62x29' }, { ...midEvening, onConfigChange });

    const box = screen.getByRole('checkbox', { name: /Compress labels/ });
    expect(box).toBeChecked();
    fireEvent.click(box);
    expect(box).not.toBeChecked();
    expect(printing.setCompression).toHaveBeenCalledWith(false);
    expect(onConfigChange).toHaveBeenCalledWith({ model: 'QL-810W', label: '62x29', compress: false });

    fireEvent.click(box);
    expect(box).toBeChecked();
    expect(printing.setCompression).toHaveBeenLastCalledWith(true);
  });

  it('shows the switch off when the kiosk was told no', () => {
    mount(handleWith(detection()), { model: 'QL-810W', label: '62x29', compress: false }, midEvening);
    expect(screen.getByRole('checkbox', { name: /Compress labels/ })).not.toBeChecked();
  });

  it('goes down the same path, which is what a changed roll needs', async () => {
    const printing = handleWith(
      detection({
        config: { model: 'QL-810W', label: '62' },
        matched: [PLAIN_62],
        status: status(),
      }),
    );
    mount(printing, undefined, midEvening);

    await press(/Check the printer/);

    expect(printing.checkPrinter).toHaveBeenCalled();
    expect(screen.getByLabelText('Loaded label')).toHaveValue('62');
  });

  it('repeats whatever the printer is complaining about', async () => {
    mount(
      handleWith(
        detection({
          status: status({
            mediaType: 'die-cut',
            errors: [{ byte: 1, bit: 0, message: 'The cover is open.' }],
          }),
        }),
      ),
      undefined,
      midEvening,
    );

    await press(/Check the printer/);

    expect(screen.getByText('The cover is open.')).toBeInTheDocument();
  });
});

describe('a press this screen never received', () => {
  /*
   * The staff screen's rows act on `pointerup`, so the *click* that finishes
   * the same tap is dispatched after this screen has already mounted under the
   * finger — and both screens centre their column, which put the unbind within
   * a few pixels of the `Label printer` row at every viewport the kiosk runs
   * at. On a bare `onClick` that opened the browser's device chooser every
   * single time somebody looked at a printer that was already connected.
   *
   * jsdom cannot stage the swap — it does not hit-test a click against the DOM
   * that replaced the one the press landed on — so what is pinned here is the
   * property that makes the swap harmless: a click with no press of its own on
   * the control is not an act. Every control on this screen has to hold it,
   * which is why they are all guarded rather than only the one that was caught.
   */
  it('does not open the chooser for a click with no press behind it', async () => {
    const printing = handleWith(detection());
    mount(printing);

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /Connect a different printer/ }));
    });

    expect(printing.pairPrinter).not.toHaveBeenCalled();
  });

  it('does not read the printer, print, or change the roll for one either', async () => {
    const printing = handleWith(
      detection({ config: { model: 'QL-810W', label: '62' }, matched: [PLAIN_62, RED_62] }),
    );
    // Mid-evening, because that is the mount that draws all three of these.
    mount(printing, undefined, { onReprintByName: vi.fn(), gatheringPrints: true });
    // Connect so the roll rows are on screen, then click without pressing.
    await press(/Connect the printer|Connect this printer again|Connect a different printer/);
    printing.pairPrinter.mockClear();

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /Check the printer/ }));
      fireEvent.click(screen.getByRole('button', { name: /Print a test label/ }));
      fireEvent.click(screen.getByText(RED_NAME, { selector: 'button' }));
    });

    expect(printing.checkPrinter).not.toHaveBeenCalled();
    expect(printing.testPrint).not.toHaveBeenCalled();
    expect(printing.configure).not.toHaveBeenCalled();
  });
});

describe('what has happened to the printer', () => {
  /*
   * The record is the module's; this screen is the one place it is read. What
   * is pinned is that it reads newest first in words a volunteer can take in,
   * and that the whole of it can leave the tablet — on the clipboard where
   * there is one, and as selectable text where there is not.
   */
  const now = Date.now();
  const events: PrinterLogEntry[] = [
    { t: now - 120_000, category: 'usb', name: 'disconnect', data: { ours: true } },
    {
      t: now - 5_000,
      category: 'transport',
      name: 'open',
      data: { interfaceNumber: 0 },
    },
  ];

  afterEach(() => {
    Reflect.deleteProperty(navigator, 'clipboard');
  });

  it('lists recent events, newest first, with how long ago', () => {
    // The ages are from when the events were written, not from however long a
    // loaded machine took to get here.
    const clock = vi.spyOn(Date, 'now').mockReturnValue(now);
    mount(handleWith(detection(), events));

    const rows = screen.getAllByText(/ago|just now/).map((node) => node.textContent);
    expect(rows).toEqual(['just now', '2 min ago']);
    expect(screen.getByText('transport open interfaceNumber=0')).toBeInTheDocument();
    expect(screen.getByText('usb disconnect ours=true')).toBeInTheDocument();
    clock.mockRestore();
  });

  it('says so when nothing has been written down yet', () => {
    mount(handleWith(detection()));

    expect(screen.getByText('Nothing has been written down yet.')).toBeInTheDocument();
  });

  it('puts the whole record on the clipboard with one press', async () => {
    const writeText = vi.fn(async () => {});
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    mount(handleWith(detection(), events));

    await press(/^Copy$/, fold('Recent printer events'));

    expect(writeText).toHaveBeenCalledWith('the whole record');
    expect(
      within(fold('Recent printer events')).getByRole('button', { name: /^Copied$/ }),
    ).toBeInTheDocument();
  });

  it('shows the text to select by hand where copying is blocked', async () => {
    mount(handleWith(detection(), events));

    await press(/^Copy$/, fold('Recent printer events'));

    expect(screen.getByText(/Copying is blocked on this device/)).toBeInTheDocument();
    expect(screen.getByLabelText('Printer events')).toHaveValue('the whole record');
  });
});

describe('the setting that gives a managed tablet its printer', () => {
  /*
   * The value goes into Chrome's configuration on the tablet, so it is offered
   * on the tablet: the management app is one task-switch away from this screen,
   * and anything that lives only on a laptop page gets typed by hand instead —
   * a quote-heavy one-liner, on an on-screen keyboard, that fails silently when
   * it is wrong.
   */
  const ORIGIN = window.location.origin;
  const VALUE = `[{"devices":[{"vendor_id":1273},{"vendor_id":2655},{"vendor_id":2338}],"urls":["${ORIGIN}"]}]`;

  afterEach(() => {
    Reflect.deleteProperty(navigator, 'clipboard');
  });

  it('shows the key and the value, written for wherever this kiosk is served from', () => {
    mount(handleWith(detection()));

    const section = fold('Tablet printer setting');
    expect(within(section).getByText('WebUsbAllowDevicesForUrls')).toBeInTheDocument();
    expect(within(section).getByText(VALUE)).toBeInTheDocument();
  });

  it('offers it on the unpaired screen too, which is the tablet that needs it', () => {
    // The kiosk this is for is the one where nothing about the printer works
    // yet, so the fold cannot be conditional on a printer answering.
    mount(handleUnpaired(), { model: 'QL-810W', label: '62x29' });

    expect(within(fold('Tablet printer setting')).getByText(VALUE)).toBeInTheDocument();
  });

  it('copies the value rather than the printer log', async () => {
    const writeText = vi.fn(async () => {});
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    mount(handleWith(detection()));

    await press(/^Copy$/, fold('Tablet printer setting'));

    expect(writeText).toHaveBeenCalledWith(VALUE);
  });

  it('does not let one Copy button answer for the other', async () => {
    // Two buttons under one flag said "Copied" together, which is a claim about
    // text nobody copied — and here the wrong text is a printer log where
    // somebody is watching for a policy line.
    const writeText = vi.fn(async () => {});
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    mount(handleWith(detection()));

    await press(/^Copy$/, fold('Tablet printer setting'));
    expect(
      within(fold('Tablet printer setting')).getByRole('button', { name: /^Copied$/ }),
    ).toBeInTheDocument();
    expect(
      within(fold('Recent printer events')).getByRole('button', { name: /^Copy$/ }),
    ).toBeInTheDocument();
  });

  it('does not let it answer the other way either', async () => {
    const writeText = vi.fn(async () => {});
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    mount(handleWith(detection()));

    await press(/^Copy$/, fold('Recent printer events'));

    expect(
      within(fold('Tablet printer setting')).getByRole('button', { name: /^Copy$/ }),
    ).toBeInTheDocument();
  });

  it('leaves the value readable where copying is blocked', async () => {
    // No clipboard, and no textarea either: the whole value is on screen and
    // short enough to select by hand, which is what `select-text` is for.
    mount(handleWith(detection()));

    const section = fold('Tablet printer setting');
    await press(/^Copy$/, section);

    expect(within(section).getByText(/Copying is blocked on this device/)).toBeInTheDocument();
    expect(within(section).getByText(VALUE)).toBeInTheDocument();
  });

  it('says where the rest of the tablet settings are', () => {
    mount(handleWith(detection()));

    expect(
      within(fold('Tablet printer setting')).getByText(
        `The rest of the tablet settings, and what each one is for, are at ${ORIGIN}/setup.`,
      ),
    ).toBeInTheDocument();
  });
});

describe('pressing Look again', () => {
  it('tells the printing module it was a press, so the owed hand-off can follow', async () => {
    // The call used to go out bare, which the module reads as a boot: the
    // record said 'boot' and the hand-off that waits for a press never fired.
    const printing = handleWith(null);
    Object.assign(printing, {
      currentState: () => ({ kind: 'trouble', message: { key: 'troubleNotFound' }, advice: null }),
    });
    mount(printing);

    await press(/look again/i);

    expect(printing.ready).toHaveBeenCalledWith('look-again');
  });
});

describe('the printer screen, in another language', () => {
  it('labels its folds and its copy button in the kiosk’s language', async () => {
    // Change, Show and Copy were the only English words left on a staff
    // screen whose every other line was translated.
    const printing = handleWith(null, [
      { atMs: Date.now(), kind: 'state', detail: 'ready' } as unknown as PrinterLogEntry,
    ]);
    mount(printing, undefined, {}, 'zh-Hant');

    for (const word of ['Change', 'Show', 'Copy']) {
      expect(screen.queryByText(word)).not.toBeInTheDocument();
    }
    expect(screen.getByText('變更')).toBeInTheDocument();
    expect(screen.getAllByText('顯示').length).toBeGreaterThan(0);
  });
});

/**
 * The second way in: a printer on Tally's print server.
 *
 * Offered only where Tally has handed this kiosk a print server, beside the
 * USB door rather than instead of it; what the press shows is the server's
 * list, and a row on it pairs through the module's own door.
 */
describe('using the print server', () => {
  const SERVER = { url: 'wss://print.church.example/ws', token: 'bql_t', rev: 1 };
  const SHIPPING: ServerPrinterChoice = {
    id: 'p1',
    name: 'Shipping desk',
    model: 'QL-810W',
    statusMode: 'snmp',
    eligible: true,
  };
  const OLD: ServerPrinterChoice = { id: 'p2', name: 'Old QL-700', model: null, statusMode: 'none', eligible: false };

  function handleWithServer(found: PrinterDetection | null, state?: PrinterState) {
    const printing = handleWith(found);
    printing.readPrintServer.mockReturnValue(SERVER);
    printing.listServerPrinters.mockResolvedValue([SHIPPING, OLD]);
    if (state) printing.currentState = (() => state) as typeof printing.currentState;
    return printing;
  }

  it('is not offered on a kiosk Tally gave no print server', () => {
    mount(handleWith(null), { model: 'QL-800', label: '62' }, { hasConfig: false });

    expect(screen.queryByText('Use the print server')).not.toBeInTheDocument();
  });

  it('lists what the server has, greying a printer the kiosk will not take', async () => {
    const printing = handleWithServer(null, { kind: 'idle' });
    mount(printing, { model: 'QL-800', label: '62' }, { hasConfig: false });

    expect(screen.getByText(/can print over Wi-Fi with nothing plugged in/)).toBeInTheDocument();
    await pressText('Use the print server');

    expect(screen.getByText('Which printer should this kiosk use?')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Shipping desk' })).toBeInTheDocument();
    expect(screen.getByText(/Old QL-700 \(can’t report status, unavailable\)/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Old QL-700/ })).not.toBeInTheDocument();
    expect(printing.pairServerPrinter).not.toHaveBeenCalled();
  });

  it('pairs the printer somebody picked, through the module, with what the screen was showing', async () => {
    const found = detection({
      config: { model: 'QL-810W', label: '62x29', connection: { kind: 'server', printerId: 'p1', printerName: 'Shipping desk' } },
    });
    const printing = handleWithServer(found, { kind: 'idle' });
    mount(printing, { model: 'QL-800', label: '62' }, { hasConfig: false });

    await pressText('Use the print server');
    await press(/^Shipping desk$/);

    expect(printing.pairServerPrinter).toHaveBeenCalledWith(SHIPPING, { model: 'QL-800', label: '62' });
    // Adopted as a USB pairing's answer is: the selects follow what came back.
    expect(screen.getByText(/QL-810W ·/)).toBeInTheDocument();
    expect(printing.pairPrinter).not.toHaveBeenCalled();
  });

  it('says why the list could not be had, in the kiosk’s own words', async () => {
    const printing = handleWithServer(null, { kind: 'idle' });
    printing.listServerPrinters.mockRejectedValue({ code: 'bridge', reason: 'unauthorized' });
    printing.describeFailure.mockReturnValue({
      message: { key: 'troublePrintServerRefusedKey' },
      advice: { key: 'adviceKeyInSettings' },
    });
    mount(printing, { model: 'QL-800', label: '62' }, { hasConfig: false });

    await pressText('Use the print server');

    expect(
      screen.getByText(/The print server refused this kiosk’s key\. Paste the print server’s current token/),
    ).toBeInTheDocument();
  });

  it('names the server’s printer in the state line and the fold, and keeps the USB door', () => {
    const config: PrinterConfig = {
      model: 'QL-810W',
      label: '62x29',
      connection: { kind: 'server', printerId: 'p1', printerName: 'Shipping desk' },
    };
    const printing = handleWithServer(null, { kind: 'ready', config });
    mount(printing, config);

    expect(screen.getByText('Connected to Shipping desk via the print server. Model and roll detected automatically.')).toBeInTheDocument();
    expect(screen.getByText(/· via the print server/)).toBeInTheDocument();
    expect(screen.getByText('Connect a different printer')).toBeInTheDocument();
    expect(screen.getByText('Use the print server')).toBeInTheDocument();
  });

  it('says so when the kiosk is printing over USB because the server could not be reached', () => {
    const config: PrinterConfig = {
      model: 'QL-810W',
      label: '62x29',
      connection: { kind: 'server', printerId: 'p1', printerName: 'Shipping desk' },
    };
    mount(handleWithServer(null, { kind: 'ready', config, fallback: 'usb' }), config);

    expect(screen.getByText('Printing over USB because the print server couldn’t be reached.')).toBeInTheDocument();
  });

  it('offers Look again rather than the USB chooser when the server’s printer is in trouble', () => {
    const config: PrinterConfig = {
      model: 'QL-810W',
      label: '62x29',
      connection: { kind: 'server', printerId: 'p1', printerName: 'Shipping desk' },
    };
    mount(
      handleWithServer(null, {
        kind: 'trouble',
        message: { key: 'troublePrintServerUnreachable' },
        advice: { key: 'advicePrintServer' },
      }),
      config,
    );

    expect(screen.getByText(/Couldn’t reach the print server\./)).toBeInTheDocument();
    expect(screen.getByText('Look again')).toBeInTheDocument();
    expect(screen.queryByText('Connect this printer again')).not.toBeInTheDocument();
    expect(screen.getByText('Use the print server')).toBeInTheDocument();
  });
});
