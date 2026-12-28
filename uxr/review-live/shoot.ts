/**
 * Photographs the corrections walkthrough from the live component.
 *
 * `e2e/walkthrough.spec.ts` does this for the screens that live behind the
 * emulator suite: sign in, walk there, shoot. The Review screen can be reached
 * that way too — `e2e/review.spec.ts` does — but a *walkthrough* of it needs
 * more than one family: it needs a misspelled child whose correct spelling is
 * already on the roster, an adult called MOM, and a transposed phone number,
 * arranged so that each frame is one step of one journey. Seeding that through
 * a kiosk wizard costs more than mounting the component against a fixture, and
 * buys nothing the frames are about.
 *
 * So this points the same shutter at a dev server. What it photographs is the
 * app's own `ReviewPage`, its own markup and its own stylesheet; what is faked
 * is Firestore and the three callables (see `stubs.tsx`), and the fakes follow
 * the server's rules because those consequences are the subject.
 *
 *   npx tsx uxr/review-live/shoot.ts
 *
 * Writes PNGs and a manifest into docs/walkthrough/corrections/, which
 * `scripts/build-corrections-walkthrough.ts` assembles into a page.
 */
import { mkdir, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, type Locator, type Page } from '@playwright/test';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { createServer } from 'vite';

/** Same fallback as `uxr/shoot.ts`: an image that ships its own Chromium. */
const executablePath =
  process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE ??
  ['/opt/pw-browsers/chromium/chrome-linux/chrome', '/opt/pw-browsers/chromium-1194/chrome-linux/chrome'].find(
    (path) => existsSync(path),
  );

/** The two shapes the walkthrough is read in, named the way it names them. */
const VIEWPORTS = {
  desktop: { width: 1440, height: 980, scale: 1, touch: false },
  phone: { width: 390, height: 844, scale: 2, touch: true },
} as const;

interface Shot {
  file: string;
  title: string;
  journey: string;
  caption: string;
  viewport: string;
}

const here = dirname(fileURLToPath(import.meta.url));
const projectRoot = dirname(dirname(here));
const OUT_DIR = join(projectRoot, 'docs', 'walkthrough', 'discard-pictures');
const src = join(projectRoot, 'src');

/**
 * The script, as data.
 *
 * Each step drives the page and then names the frame. Written once and run at
 * both viewports, so step N is the same moment on a laptop and on a phone —
 * which is what lets the page put them side by side.
 */
interface Step {
  journey: string;
  title: string;
  caption: string;
  /** What has to happen before the shutter. */
  run?: (page: Page, card: Locator) => Promise<void>;
}

const SURNAME = 'Pickle';

const STEPS: Step[] = [
  { journey: '', title: 'card', caption: '' },
  { journey: '', title: 'dialog', caption: '', run: async (page, card) => {
    await card.getByRole('button', { name: /^Discard$/ }).click();
    await page.getByRole('dialog').waitFor();
    await page.waitForTimeout(600);
  } },
];

/* -------------------------------------------------------------------------- */

await mkdir(join(OUT_DIR, 'shots'), { recursive: true });

const stubs = join(here, 'stubs.tsx');
const server = await createServer({
  configFile: false,
  root: projectRoot,
  plugins: [react(), tailwindcss()],
  resolve: {
    /*
     * Three aliases, and they are the point — they swap Firestore for the
     * fixture. Everything else is the app's build: the same React plugin, the
     * same Tailwind plugin, the same `@`, so the stylesheet this shoots with is
     * the stylesheet the app paints with.
     */
    alias: [
      { find: /^@\/services\/functions$/, replacement: stubs },
      { find: /^@\/context\/toastContext$/, replacement: stubs },
      { find: /^@\/context\/dataContext$/, replacement: stubs },
      { find: /^@\/features\/review\/KioskParkedSection$/, replacement: stubs },
      { find: /^@\//, replacement: `${src}/` },
    ],
  },
  // Without this the dependency scan crawls `index.html` — the app's entry, not
  // this one — and fails on the PWA plugin's virtual module.
  optimizeDeps: { entries: ['uxr/review-live/index.html'] },
  server: { port: 5198, strictPort: true, host: '127.0.0.1' },
  logLevel: 'error',
});
await server.listen();
const url = 'http://127.0.0.1:5198/uxr/review-live/index.html';

const browser = await chromium.launch(executablePath ? { executablePath } : {});
const shots: Shot[] = [];

for (const [name, view] of Object.entries(VIEWPORTS)) {
  const context = await browser.newContext({
    viewport: { width: view.width, height: view.height },
    deviceScaleFactor: view.scale,
    colorScheme: 'dark',
    hasTouch: view.touch,
    isMobile: view.touch,
  });
  const page = await context.newPage();
  page.on('console', (m) => console.log(m.text()));
  page.on('pageerror', (e) => console.log(String(e)));
  await page.goto(url, { waitUntil: 'networkidle' });

  const card = page.locator('section').filter({ hasText: SURNAME }).first();
  await card.waitFor({ timeout: 30_000 });

  for (const [index, step] of STEPS.entries()) {
    if (step.run) await step.run(page, card);
    const slug = step.title
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '');
    const file = `${name}-${String(index + 1).padStart(2, '0')}-${slug}.png`;
    // The card rather than the window: on a phone one review card is taller
    // than the screen, and a full-page shot of it would be a picture of a
    // scrollbar. `scrollIntoViewIfNeeded` keeps the frame on the part that
    // moved.
    await card.scrollIntoViewIfNeeded().catch(() => {});
    await page.waitForTimeout(250);
    await page.screenshot({ path: join(OUT_DIR, 'shots', file) });
    shots.push({ ...step, file, viewport: name });
  }

  await context.close();
}

await browser.close();
await server.close();

for (const viewport of Object.keys(VIEWPORTS)) {
  await writeFile(
    join(OUT_DIR, `corrections-${viewport}.json`),
    JSON.stringify(
      shots.filter((shot) => shot.viewport === viewport),
      null,
      2,
    ),
    'utf8',
  );
}

console.log(`${shots.length} frames → ${join(OUT_DIR, 'shots')}`);
