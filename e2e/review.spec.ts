/**
 * The other end of the lobby kiosk — where a recorded family becomes a decision.
 *
 * The kiosk stops at Tally's roster on purpose: a family who registered
 * themselves is checked in and wearing a sticker, and *held*, so nothing about
 * them has reached the church's people database. That posture is only worth
 * anything if both halves are true end to end, which is what this spec is for:
 * the push really does not happen at the door, and the button on `/review`
 * really does make it happen afterwards.
 *
 * Everything runs against the real callables and the real Planning Center
 * simulator. The claim that "no push happened" is asserted against the
 * simulator's own request log rather than against a mock, because a mock would
 * only be re-stating the code under test.
 */
import type { Page } from '@playwright/test';
import { gotoReady } from './support/auth';
import { readCollection, simulatorPeople } from './support/emulator';
import { expect, test } from './support/fixtures';
import { bindTo, openKiosk, pairKiosk, typeOnKiosk } from './support/kiosk';

/**
 * A different family each run, and each test — the roster is seeded once and
 * this spec adds to it, so a fixed name would collide with the previous run's
 * leftovers and make "which Elio" ambiguous.
 *
 * Letters only. The kiosk keyboard has a digit row (the search takes phone
 * digits) but `applyKey` refuses digits into a *name*, so a numbered surname
 * would be typed and silently dropped, and the assertions would look for a
 * child the flow never created.
 */
const RUN = Array.from({ length: 4 }, () =>
  'abcdefghijklmnopqrstuvwxyz'[Math.floor(Math.random() * 26)],
).join('');
const PHONE = '5550163311';

/** The gatherings one student is on the register of. */
async function checkInsOf(studentId: string): Promise<string[]> {
  const events = await readCollection('events');
  const registers = await Promise.all(
    events.map(async ({ id }) => ({ id, rows: await readCollection(`events/${id}/attendance`) })),
  );
  return registers.filter(({ rows }) => rows.some((row) => row.id === studentId)).map(({ id }) => id);
}

async function enterChild(kiosk: Page, first: string, last: string, grade: string) {
  await typeOnKiosk(kiosk, first);
  await kiosk.getByRole('button', { name: /^Next$/ }).click();
  await kiosk.locator('[data-key="clear"]').click();
  await typeOnKiosk(kiosk, last);
  await kiosk.getByRole('button', { name: /^Next$/ }).click();
  await kiosk.getByRole('button', { name: grade, exact: true }).click();
  // A chip selects; Next commits, the same shape every other question has.
  await kiosk.getByRole('button', { name: /^Next$/ }).click();
}

/** Registers one child through the on-kiosk wizard, start to sticker. */
async function registerAtKiosk(kiosk: Page, first: string, surname: string): Promise<void> {
  // One tap: the wizard is the front door now that the QR screen is retired.
  await kiosk.getByRole('button', { name: /Register your child/i }).click();
  await enterChild(kiosk, first, surname, '4th grade');
  // The adult follows the child directly — the "anybody else?" fork moved onto
  // the confirm, where the family is written out.
  await typeOnKiosk(kiosk, 'Renata');
  await kiosk.getByRole('button', { name: /^Next$/ }).click();
  await kiosk.locator('[data-key="clear"]').click();
  await typeOnKiosk(kiosk, surname);
  await kiosk.getByRole('button', { name: /^Next$/ }).click();
  await typeOnKiosk(kiosk, PHONE);
  await kiosk.getByRole('button', { name: /^Next$/ }).click();
  // The commit names who it checks in, which is never the guardian.
  await kiosk.getByRole('button', { name: `Check in ${first}` }).click();

  await expect(kiosk.getByText(/is checked in\. Welcome!/i)).toBeVisible({ timeout: 30_000 });
}

test.describe('reviewing a family the kiosk recorded', () => {
  test('records at the door, pushes nothing, and pushes on approval', async ({
    browser,
    page,
    signedInAs,
  }) => {
    const SURNAME = `Marchetti${RUN}`;
    await signedInAs('core');
    const { context, page: kiosk } = await openKiosk(browser);

    try {
      await pairKiosk(kiosk, page);
      await bindTo(kiosk, /nursery/i);
      await registerAtKiosk(kiosk, 'Elio', SURNAME);

      /* ---- Nothing reached the church's database ------------------------- */

      const students = await readCollection('students');
      const held = students.find((doc) => doc.data.searchName === `elio ${SURNAME}`.toLowerCase());
      expect(held, 'the registered child is on Tally’s roster').toBeDefined();
      // The hold, and the only thing that gates the push.
      expect(held!.data.pendingReview).toBe(true);
      expect(held!.data.pcoPersonId).toBeNull();

      // Against the simulator itself, not against a mock of it: no person by
      // that name exists upstream, however the code got there.
      const before = await simulatorPeople();
      expect(before.some((person) => person.last_name === SURNAME)).toBe(false);

      /* ---- The review screen --------------------------------------------- */

      await gotoReady(page, '/review');
      const card = page.locator('section', { hasText: `Renata ${SURNAME}` }).first();
      await expect(card).toBeVisible({ timeout: 30_000 });
      // The one screen in Tally that shows a parent's number. It lives on a
      // functions-only document with a TTL — see docs/data-model.md. Matched
      // exactly, because the discard caption now names the number too — it
      // says what pressing it forgets.
      await expect(card.getByText('(555) 016-3311', { exact: true })).toBeVisible();
      await expect(card.getByText(`Elio ${SURNAME}`)).toBeVisible();

      /* ---- Approving is what pushes -------------------------------------- */

      /*
       * Two presses: the first arms and sends nothing, the second commits.
       * The commit deliberately does not sit where the arm button was, so a
       * repeat press on an apparently unresponsive control cancels rather than
       * pushing into a database with no delete.
       */
      await card.getByRole('button', { name: /Approve and add/i }).click();
      await card.getByRole('button', { name: /^Yes, add/i }).click();

      /*
       * The child, and only the child.
       *
       * This suite runs `PCO_WRITE_BACK=create` (functions/.env.demo-tally),
       * where there is no household to build and no adult to create — so the
       * guardian correctly goes nowhere, and approval is *finished* rather than
       * held open offering a retry that could never do anything. Asserting a
       * parent here would be asserting a deployment's configuration, not this
       * flow's behaviour; `review.test.ts` covers both modes against the seam.
       */
      await expect
        .poll(
          async () => (await simulatorPeople()).filter((p) => p.last_name === SURNAME).length,
          { timeout: 30_000, message: 'the child reaches Planning Center on approval' },
        )
        .toBe(1);

      /*
       * And *this* registration is gone, phone number and all.
       *
       * Deliberately not "the queue is empty": other specs in this suite
       * register families at the kiosk and leave them waiting, which is not
       * leftover mess but the exact state `/review` exists for. Asserting the
       * global empty state made this test a claim about every other spec's
       * housekeeping, and it failed the moment the suite ran in one go.
       */
      await expect(card).toBeHidden({ timeout: 30_000 });
      const left = await readCollection('kioskRegistrations');
      expect(left.filter((doc) => JSON.stringify(doc.data).includes(SURNAME))).toHaveLength(0);
    } finally {
      await context.close();
    }
  });

  test('corrects a misspelled child, and re-asks the roster about the corrected name', async ({
    browser,
    page,
    signedInAs,
  }) => {
    /*
     * The whole point of correcting on this screen, end to end.
     *
     * A parent typing on a lobby keyboard misspells their own child, and the
     * misspelling is *why* the door reported no collision: the duplicate scan
     * matched on the name as typed. Fixing it has to re-ask the roster in the
     * same breath, or a reviewer gets a clean-looking card and a released
     * approve button over a duplicate the fix itself created.
     */
    const SURNAME = `Okonkwo${RUN}`;
    await signedInAs('core');
    const { context, page: kiosk } = await openKiosk(browser);

    try {
      await pairKiosk(kiosk, page);
      await bindTo(kiosk, /nursery/i);
      // The one the church will already have, registered and approved first so
      // it is an ordinary roster row by the time the misspelling arrives.
      await registerAtKiosk(kiosk, 'Michael', SURNAME);

      await gotoReady(page, '/review');
      const first = page.locator('section', { hasText: `Renata ${SURNAME}` }).first();
      await expect(first).toBeVisible({ timeout: 30_000 });
      await first.getByRole('button', { name: /Approve and add/i }).click();
      await first.getByRole('button', { name: /^Yes, add/i }).click();
      await expect(first).toBeHidden({ timeout: 30_000 });

      // And now the typo, from a second run through the wizard.
      await registerAtKiosk(kiosk, 'Micheal', SURNAME);

      await gotoReady(page, '/review');
      const card = page.locator('section', { hasText: `Renata ${SURNAME}` }).first();
      await expect(card).toBeVisible({ timeout: 30_000 });
      // No collision, because `Micheal` collides with nobody.
      await expect(card.getByText(/shares this name/i)).toBeHidden();
      await expect(card.getByRole('button', { name: /Approve and add/i })).toBeEnabled();

      /* ---- The correction ------------------------------------------------ */

      await card.getByRole('button', { name: new RegExp(`Edit Micheal ${SURNAME}`, 'i') }).click();
      // Everything else on the card is held while a correction is open: its
      // facts are in flux, and the approve caption names children by names
      // somebody is in the middle of changing.
      await expect(card.getByRole('button', { name: /Approve and add/i })).toBeDisabled();

      const firstName = card.getByLabel('First name');
      await firstName.fill('Michael');
      await card.getByRole('button', { name: /Save the correction/i }).click();

      /* ---- What the correction cost -------------------------------------- */

      // The roster row moved with it, and so did the collision the door missed.
      await expect(card.getByText(`Michael ${SURNAME}`).first()).toBeVisible({ timeout: 30_000 });
      await expect(card.getByText(/shares this name/i)).toBeVisible({ timeout: 30_000 });
      // Held on a duplicate that did not exist thirty seconds ago, which is the
      // reason the caption above Save says the roster will be re-asked.
      await expect(card.getByRole('button', { name: /Approve and add/i })).toBeDisabled();
      // And the card stops claiming to be the form the family filled in.
      await expect(card.getByText(new RegExp(`Typed at the kiosk as Micheal ${SURNAME}`))).toBeVisible();

      const students = await readCollection('students');
      // By name rather than by "the held one": other specs leave families
      // waiting on this same screen, which is the state it exists for.
      const corrected = students.find(
        (doc) => doc.data.searchName === `michael ${SURNAME}`.toLowerCase() &&
          doc.data.pendingReview === true,
      );
      // The kiosk searches on `searchName`. A name corrected on Tuesday that
      // stopped being findable on Friday would be worse than the typo.
      expect(corrected, 'the corrected child is findable under the new name').toBeDefined();
      expect(corrected!.data.firstName).toBe('Michael');
    } finally {
      await context.close();
    }
  });

  test('takes a family off the roster, and forgets them, when the family does not belong on it', async ({
    browser,
    page,
    signedInAs,
  }) => {
    const SURNAME = `Baragli${RUN}`;
    await signedInAs('core');
    const { context, page: kiosk } = await openKiosk(browser);

    try {
      await pairKiosk(kiosk, page);
      await bindTo(kiosk, /nursery/i);
      await registerAtKiosk(kiosk, 'Nino', SURNAME);

      await gotoReady(page, '/review');
      const card = page.locator('section', { hasText: `Renata ${SURNAME}` }).first();
      await expect(card).toBeVisible({ timeout: 30_000 });

      // Two presses, because the number goes and the students come off the
      // roster — the second one is also where a reviewer says which kind.
      await card.getByRole('button', { name: /^Discard$/ }).click();
      const dialog = page.getByRole('dialog', { name: 'Discard Nino?' });
      // The sentence names the number it deletes rather than referring to it.
      await expect(dialog.getByText('Both choices delete (555) 016-3311.')).toBeVisible();
      await dialog.getByRole('button', { name: /^Take off the roster/ }).click();

      // This card, not the whole queue — see the note in the test above.
      await expect(card).toBeHidden({ timeout: 30_000 });

      const students = await readCollection('students');
      const discarded = students.find(
        (doc) => doc.data.searchName === `nino ${SURNAME}`.toLowerCase(),
      );
      // Inactive, never deleted: the check-in it already recorded points here.
      expect(discarded!.data.status).toBe('inactive');
      expect(discarded!.data.pendingReview).toBe(false);
      expect(await checkInsOf(discarded!.id)).toHaveLength(1);
      expect((await simulatorPeople()).some((person) => person.first_name === 'Nino')).toBe(false);
    } finally {
      await context.close();
    }
  });

  test('deletes a made-up name, and the check-in it was counted by', async ({
    browser,
    page,
    signedInAs,
  }) => {
    const SURNAME = `Madeup${RUN}`;
    await signedInAs('core');
    const { context, page: kiosk } = await openKiosk(browser);

    try {
      await pairKiosk(kiosk, page);
      await bindTo(kiosk, /nursery/i);
      await registerAtKiosk(kiosk, 'Zorp', SURNAME);

      const searchName = `zorp ${SURNAME}`.toLowerCase();
      const fake = (await readCollection('students')).find(
        (doc) => doc.data.searchName === searchName,
      );
      expect(await checkInsOf(fake!.id)).toHaveLength(1);

      await gotoReady(page, '/review');
      const card = page.locator('section', { hasText: `Renata ${SURNAME}` }).first();
      await expect(card).toBeVisible({ timeout: 30_000 });
      await card.getByRole('button', { name: /^Discard$/ }).click();
      await page
        .getByRole('dialog', { name: 'Discard Zorp?' })
        .getByRole('button', { name: /^Delete fake entry/ })
        .click();
      await expect(card).toBeHidden({ timeout: 30_000 });

      // Gone rather than inactive, because nothing is left that points at it.
      const after = await readCollection('students');
      expect(after.some((doc) => doc.id === fake!.id)).toBe(false);
      expect(await checkInsOf(fake!.id)).toEqual([]);
    } finally {
      await context.close();
    }
  });
});
