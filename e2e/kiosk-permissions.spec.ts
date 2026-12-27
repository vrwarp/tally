/**
 * The lobby kiosk against Tally's permissions, on the real rules and functions.
 *
 * `kiosk.spec.ts` covers what the kiosk does. This is about who and what it
 * depends on: that it works at every kind of event, whoever paired it and
 * whatever has happened to them since, and that when permissions do go wrong it
 * keeps taking check-ins and says so (functions/src/kiosk/breakGlass.ts).
 *
 * The faults are real ones. The rules the emulator is running are swapped for
 * a copy that turns every kiosk away, or the kiosk's row is taken from under it.
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import type { Page, TestInfo } from '@playwright/test';
import { E2E } from '../playwright.config';
import { gotoReady, signIn } from './support/auth';
import {
  CAST,
  FRIDAY_CHAIN,
  NURSERY_CHAIN,
  NURSERY_TEAM,
  put,
  putChurchBack,
  putGroupsOn,
  resetCast,
  setUpCast,
  todaysEvents,
  uidOfCast,
  type CastName,
} from './support/cast';
import { callFunction, deleteDocument, patchDocument, readCollection } from './support/emulator';
import { expect, test } from './support/fixtures';
import { bindTo, openKiosk, pairKiosk, readPairingCode, typeOnKiosk } from './support/kiosk';

const CHILD = 'Josiah Mensah';
const OTHER = 'Caleb Okafor';

let nursery = '';
let friday = '';

const register = (id: string) => readCollection(`events/${id}/attendance`);
const uses = () => readCollection('kioskBreakGlassUses');

async function breakGlass(change: 'open' | 'close' | 'seen'): Promise<void> {
  await callFunction(
    'changeKioskBreakGlass',
    { change },
    { uid: uidOfCast('dana'), email: CAST.dana.email },
  );
}

async function useRules(content: string): Promise<void> {
  const response = await fetch(
    `http://127.0.0.1:${E2E.firestore}/emulator/v1/projects/demo-tally:securityRules`,
    {
      method: 'PUT',
      headers: { 'content-type': 'application/json', authorization: 'Bearer owner' },
      body: JSON.stringify({ rules: { files: [{ name: 'firestore.rules', content }] } }),
    },
  );
  if (!response.ok) throw new Error(`Could not load the rules: ${await response.text()}`);
}

const RULES = readFileSync('firestore.rules', 'utf8');
/** The rules with one mistake in them: no session is ever a kiosk's. */
const BROKEN = RULES.replace(
  /function isKioskSession\(\) \{\s*return /,
  (start) => `${start}false && `,
);

/* The last pages of the walkthrough `e2e/cujs.spec.ts` takes the rest of. */
const TAKING_PICTURES = Boolean(process.env.WALKTHROUGH);
const PICTURES = 'docs/walkthrough/cujs';
const shots: { file: string; cuj: string; who: string; caption: string }[] = [];

async function picture(page: Page, info: TestInfo, caption: string): Promise<void> {
  if (!TAKING_PICTURES) return;
  const size = info.project.name.includes('mobile') ? 'phone' : 'desktop';
  const file = `kiosk-${size}-${shots.length + 1}.jpg`;
  mkdirSync(`${PICTURES}/shots`, { recursive: true });
  await page.waitForTimeout(600);
  await page.screenshot({ path: `${PICTURES}/shots/${file}`, type: 'jpeg', quality: 80 });
  const cuj = 'CUJ 31: a kiosk is refused, takes the check-in anyway, and tells every Admin';
  shots.push({ file, cuj, who: CAST.dana.name, caption });
  writeFileSync(`${PICTURES}/kiosk-${size}.json`, `${JSON.stringify(shots, null, 2)}\n`);
}

// Sharp enough to be looked at. A phone project already has its own.
if (TAKING_PICTURES) {
  test.use({
    deviceScaleFactor: async ({ deviceScaleFactor }, use, info) => {
      await use(info.project.name.includes('mobile') ? deviceScaleFactor : 2);
    },
  });
}

/** Finds a child on the glass and presses them in or out. */
async function tap(kiosk: Page, name: string, verb: 'Check in' | 'Check out'): Promise<void> {
  await expect(kiosk.getByText(/^type your child’s name$/i)).toBeVisible({ timeout: 30_000 });
  await typeOnKiosk(kiosk, name.split(' ')[0]!);
  const row = kiosk.getByRole('button', { name: new RegExp(name, 'i') }).first();
  if (verb === 'Check out') await expect(row).toContainText(/tap to check out/i);
  await row.click();
  await kiosk.getByRole('button', { name: new RegExp(`^${verb}$`) }).click();
  await kiosk.getByText(verb === 'Check in' ? /welcome/i : /see you next time/i).click();
}

const landed = (id: string, how: 'checkedInAt' | 'checkedOutAt', count = 1) =>
  expect
    .poll(
      async () =>
        (await register(id)).filter(
          ({ data }) => String(data.checkedInBy).startsWith('kiosk_') && data[how] != null,
        ).length,
      { timeout: 45_000 },
    )
    .toBe(count);

test.describe('the kiosk and permissions', () => {
  test.beforeAll(async () => {
    expect(BROKEN).not.toBe(RULES);
    await setUpCast();
    await resetCast();
    ({ nursery, friday } = await todaysEvents());
  });

  test.beforeEach(async () => {
    await useRules(RULES);
    await resetCast();
    await breakGlass('close');
    for (const { id } of await uses()) await deleteDocument(`kioskBreakGlassUses/${id}`);
    for (const event of [nursery, friday]) {
      for (const { id, data } of await register(event)) {
        if (String(data.checkedInBy).startsWith('kiosk_')) {
          await deleteDocument(`events/${event}/attendance/${id}`);
        }
      }
    }
  });

  test.afterAll(async () => {
    await useRules(RULES);
    await breakGlass('close');
    for (const { id } of await uses()) await deleteDocument(`kioskBreakGlassUses/${id}`);
    await putChurchBack();
  });

  /* ---- Who paired it, and what the event has on it ------------------------ */

  const PAIRED_BY: { who: CastName; what: string }[] = [
    { who: 'dana', what: 'an Admin' },
    { who: 'miriam', what: 'a Church-wide Leader' },
    { who: 'noah', what: 'a Counselor in a group' },
    { who: 'omar', what: 'a Counselor added by name' },
  ];
  for (const { who, what } of PAIRED_BY) {
    test(`paired by ${what}, takes arrivals and pickups at an event with a group on it`, async ({
      browser,
      page,
    }) => {
      await signIn(page, CAST[who].email);
      const { context, page: kiosk } = await openKiosk(browser);
      try {
        await pairKiosk(kiosk, page);
        await bindTo(kiosk, /nursery/i);
        await tap(kiosk, CHILD, 'Check in');
        await landed(nursery, 'checkedInAt');
        await tap(kiosk, CHILD, 'Check out');
        await landed(nursery, 'checkedOutAt');
        expect(await uses(), 'nothing was refused on the way').toEqual([]);
      } finally {
        await context.close();
      }
    });
  }

  test('works at an event its pairer is locked out of, and at one with nothing added', async ({
    browser,
    page,
  }) => {
    await putGroupsOn(FRIDAY_CHAIN, []);
    await signIn(page, CAST.noah.email);
    const { context, page: kiosk } = await openKiosk(browser);
    try {
      await pairKiosk(kiosk, page);
      await bindTo(kiosk, /friday fellowship/i);
      await tap(kiosk, 'Micah Sullivan', 'Check in');
      await landed(friday, 'checkedInAt');
      expect(await uses()).toEqual([]);
    } finally {
      await context.close();
    }
  });

  test('carries on when everything about its pairer and its event changes', async ({
    browser,
    page,
  }) => {
    await signIn(page, CAST.noah.email);
    const { context, page: kiosk } = await openKiosk(browser);
    try {
      await pairKiosk(kiosk, page);
      await bindTo(kiosk, /nursery/i);
      await tap(kiosk, CHILD, 'Check in');
      await landed(nursery, 'checkedInAt');

      // Out of their group, the group off the event, and then off the team.
      await put('noah', NURSERY_TEAM, null);
      await putGroupsOn(NURSERY_CHAIN, []);
      await patchDocument(`users/${uidOfCast('noah')}`, { active: false });
      await kiosk.reload();

      await tap(kiosk, OTHER, 'Check in');
      await landed(nursery, 'checkedInAt', 2);
      await tap(kiosk, CHILD, 'Check out');
      await landed(nursery, 'checkedOutAt');
      expect(await uses()).toEqual([]);
    } finally {
      await context.close();
    }
  });

  test('keeps what it took offline, and sends it when the internet is back', async ({
    browser,
    page,
  }) => {
    await signIn(page, CAST.miriam.email);
    const { context, page: kiosk } = await openKiosk(browser);
    try {
      await pairKiosk(kiosk, page);
      await bindTo(kiosk, /nursery/i);
      await context.setOffline(true);
      await tap(kiosk, CHILD, 'Check in');
      await tap(kiosk, OTHER, 'Check in');
      await tap(kiosk, CHILD, 'Check out');
      expect(await register(nursery).then((rows) => rows.filter(({ data }) => String(data.checkedInBy).startsWith('kiosk_')))).toEqual([]);
      await context.setOffline(false);
      await landed(nursery, 'checkedInAt', 2);
      await landed(nursery, 'checkedOutAt');
    } finally {
      await context.close();
    }
  });

  /* ---- When permissions go wrong ------------------------------------------ */

  test('gets through rules that refuse every kiosk, and tells every admin', async ({
    browser,
    page,
  }, info) => {
    await signIn(page, CAST.dana.email);
    const { context, page: kiosk } = await openKiosk(browser);
    try {
      await pairKiosk(kiosk, page);
      await breakGlass('open');
      await useRules(BROKEN);

      // From cold, with nothing the kiosk could be remembering.
      await kiosk.evaluate(() => {
        for (const key of Object.keys(localStorage)) {
          if (/roster|phone|participation/i.test(key)) localStorage.removeItem(key);
        }
      });
      await kiosk.reload();
      await bindTo(kiosk, /nursery/i);
      await tap(kiosk, CHILD, 'Check in');
      await landed(nursery, 'checkedInAt');
      // Read back off the register through the same refusal, after a restart.
      await kiosk.reload();
      await tap(kiosk, CHILD, 'Check out');
      await landed(nursery, 'checkedOutAt');
      await expect
        .poll(async () => (await uses()).map(({ data }) => data.use).sort())
        .toEqual(expect.arrayContaining(['register', 'roster', 'search', 'standing']));

      // On a screen that has nothing to do with kiosks.
      await gotoReady(page, '/events');
      const notice = page.getByRole('alert').filter({ hasText: 'break glass' });
      await expect(notice).toContainText('got through on break glass');
      await picture(page, info, 'A kiosk was refused, and got through on break glass. Every admin is told, on every page.');
      await notice.getByRole('link', { name: 'What was refused' }).click();
      await expect(page.getByText(/Reading who is here: \d+ time/)).toBeInViewport();
      await picture(page, info, 'On the Kiosk page: how long break glass stays on, and what was refused.');

      await useRules(RULES);
      await page.waitForTimeout(1_000);
      await page.getByRole('button', { name: 'I’ve seen this' }).click();
      await expect(notice).toHaveCount(0);
    } finally {
      await useRules(RULES);
      await context.close();
    }
  });

  test('lands check-ins although Tally has lost the kiosk’s row', async ({ browser, page }) => {
    await signIn(page, CAST.dana.email);
    const { context, page: kiosk } = await openKiosk(browser);
    try {
      await pairKiosk(kiosk, page);
      await bindTo(kiosk, /nursery/i);
      await breakGlass('open');
      const [row] = (await readCollection('kioskDevices')).filter(
        ({ data }) => data.boundChain === NURSERY_CHAIN && data.retiredAt == null,
      ).sort((a, b) => String(b.data.pairedAt).localeCompare(String(a.data.pairedAt)));
      await deleteDocument(`kioskDevices/${row!.id}`);

      await tap(kiosk, CHILD, 'Check in');
      await landed(nursery, 'checkedInAt');
      expect((await uses()).find(({ data }) => data.use === 'records')?.data).toMatchObject({
        letThrough: true,
      });
    } finally {
      await context.close();
    }
  });

  test('with break glass off, keeps its pairing and its records until an admin turns it on', async ({
    browser,
    page,
  }) => {
    await signIn(page, CAST.dana.email);
    const { context, page: kiosk } = await openKiosk(browser);
    try {
      await pairKiosk(kiosk, page);
      await bindTo(kiosk, /nursery/i);
      await useRules(BROKEN);
      await kiosk.reload();
      await tap(kiosk, CHILD, 'Check in');
      await expect(kiosk.getByTestId('kiosk-pairing-code')).toHaveCount(0);
      // The one road for records does not go through the rules.
      await landed(nursery, 'checkedInAt');

      const notice = page.getByRole('alert').filter({ hasText: 'break glass is off' });
      await expect(notice).toBeVisible({ timeout: 30_000 });
      await notice.getByRole('button', { name: 'Turn on for a day' }).click();
      await expect(notice.getByRole('button', { name: 'Turn on for a day' })).toHaveCount(0);

      await kiosk.reload();
      await tap(kiosk, CHILD, 'Check out');
      await landed(nursery, 'checkedOutAt');
    } finally {
      await useRules(RULES);
      await context.close();
    }
  });

  test('lets nothing past a retirement, break glass or not', async ({ browser, page }) => {
    await signIn(page, CAST.dana.email);
    const { context, page: kiosk } = await openKiosk(browser);
    try {
      await pairKiosk(kiosk, page);
      await bindTo(kiosk, /nursery/i);
      await breakGlass('open');
      const live = (await readCollection('kioskDevices'))
        .filter(({ data }) => data.boundChain === NURSERY_CHAIN && data.retiredAt == null)
        .map(({ id }) => id);
      for (const id of live) {
        await patchDocument(`kioskDevices/${id}`, {
          retiredAt: new Date(),
          retiredBy: uidOfCast('dana'),
        });
      }
      await kiosk.reload();
      await readPairingCode(kiosk);
      expect(await uses()).toEqual([]);
    } finally {
      await context.close();
    }
  });
});
