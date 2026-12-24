/**
 * Journey 5: the Monday-evening review.
 *
 * The seed is built so these lists are never empty — 5 students absent 4+ weeks,
 * 2 first-timers in the last week, 5 profiles with no way to reach a parent.
 * An empty dashboard here means the seed or the derivations broke, which is
 * exactly what this should catch.
 */
import type { Page } from '@playwright/test';
import { gotoReady } from './support/auth';
import { expect, test } from './support/fixtures';

/** Student names go into a regex; `Ana Lucia` is fine, an apostrophe is not. */
function escapeForRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** Insights lists the gatherings; everything about one is a tap further in. */
async function openGathering(page: Page, title: string) {
  await gotoReady(page, '/dashboard');
  await page.getByRole('main').getByRole('link', { name: new RegExp(`^${title}`) }).click();
  await expect(page.getByRole('heading', { level: 1, name: title })).toBeVisible();
}

test.describe('dashboard', () => {
  test('gives every gathering a line, and a line opens its follow-up lists', async ({
    page,
    signedInAs,
  }) => {
    await signedInAs('core');
    await gotoReady(page, '/dashboard');

    await expect(page.getByRole('heading', { name: /insights/i })).toBeVisible();
    const friday = page.getByRole('main').getByRole('link', { name: /^Friday Fellowship/ });
    await expect(page.getByRole('main').getByRole('link', { name: /^Sunday School/ })).toBeVisible();

    // Not "the row rendered" but "the row has its answer": the counts, each
    // with its date, and whether anybody is new. Calls are on the page behind.
    await expect(friday).toContainText(/\d+[A-Z][a-z]{2} \d+/, { timeout: 20_000 });
    await expect(friday).toContainText(/[1-9]\d* new|Nobody new/, { timeout: 20_000 });
    await expect(friday).not.toContainText(/to call|usually/);

    await friday.click();
    await expect(page.getByRole('heading', { name: /^\d+ came$/ })).toBeVisible();
    for (const heading of [/stopped coming/i, /missed last time/i, /new faces/i]) {
      await expect(page.getByRole('heading', { name: heading })).toBeVisible();
    }

    // An empty call list is the failure mode that looks like success, so the
    // same names have to be behind the number the line gave.
    const mia = page.getByRole('heading', { name: /stopped coming/i });
    await expect
      .poll(async () => Number(/(\d+)/.exec(await mia.innerText())?.[1] ?? 0), {
        timeout: 20_000,
      })
      .toBeGreaterThan(0);
    await expect(page.locator('a[href^="/students/"]').first()).toBeVisible();

    await page.getByRole('link', { name: '‹ Insights' }).click();
    await expect(page.getByRole('main').getByRole('link', { name: /^Sunday School/ })).toBeVisible();
  });

  /*
   * A roster read reports `profileComplete: null` for everybody, so a count that
   * only accepted `false` was zero for every ministry on Planning Center while
   * the follow-up rows said "no contact for this student" in as many words. The
   * seed puts students with no reachable parent upstream for exactly this.
   */
  test('links to the students nobody can reach, with the count', async ({ page, signedInAs }) => {
    await signedInAs('core');
    await gotoReady(page, '/dashboard');

    const link = page.getByRole('link', { name: /[1-9]\d* students? ha(s|ve) no contact on file/ });
    await expect(link).toBeVisible({ timeout: 20_000 });
    const count = Number(/(\d+)/.exec(await link.innerText())![1]);
    await link.click();

    // The same question asked by the same predicate, so the same number.
    const chip = page.getByRole('button', { name: /incomplete profiles/i });
    await expect(chip).toHaveAttribute('aria-pressed', 'true');
    await expect(chip).toContainText(String(count), { timeout: 20_000 });
  });

  test('every follow-up row leads somewhere actionable', async ({ page, signedInAs }) => {
    await signedInAs('core');
    await openGathering(page, 'Friday Fellowship');

    /*
     * The PRD asks for actionable insights rather than a data table: a row that
     * cannot be acted on is a row somebody has to copy into their phone by hand.
     *
     * Contact details live in Planning Center and are read one person at a time,
     * which used to be spent as a tap: the row offered to fetch it. The reads
     * are cached now, so the row just fetches, and "actionable" means every one
     * of them settles on something a leader can act on.
     *
     * Every row, which is what the name of this test claims and what it used to
     * only pretend: it poked the first row and demanded a phone number. Which
     * student sorts first moves with the clock — `computeMia` orders by
     * consecutive misses, and the seed's `edge` band drifts across that
     * threshold as gatherings come and go. Two of those students have no adult
     * in Planning Center *on purpose* (Trevor Boyd's note says the office has
     * never reached one), so the old assertion passed or failed depending on
     * the hour the suite happened to run.
     */
    // Each block names its student, so a list that reveals everything at once
    // does not read as a run of loose phone numbers. That label is also the
    // only thing here that is stable while the contents are still loading.
    const blocks = page.getByRole('group', { name: /^Contact for / });
    await expect(blocks.first()).toBeVisible();

    const names = (
      await blocks.evaluateAll((groups) =>
        groups.map((group) => group.getAttribute('aria-label') ?? ''),
      )
    ).map((label) => label.replace(/^Contact for /, ''));

    const reachable: string[] = [];
    for (const name of names) {
      const block = page.getByRole('group', { name: `Contact for ${name}` }).first();

      /*
       * Three honest outcomes: a way to reach them, the form that adds one —
       * the pill is the whole statement on a phone, where the sentence beside
       * it is not printed — or a plain statement of why neither exists. What
       * must never happen is a row that resolves to nothing, or spins forever,
       * which is the unactionable row this test exists to catch.
       *
       * The first of those used to be the Call and Text links themselves, on
       * the row. They live in a dialog now — the row carries one button, so a
       * call list stays a list at 390px — and the row does not render that
       * dialog until somebody opens it, so there is nothing of it in the DOM
       * to assert against here in the first place. The claim a row makes is
       * its button: that there is a way to reach this family and one tap gets
       * to it. That the tap arrives somewhere is a claim about the
       * dialog rather than about any particular row, so it is made once,
       * below, by opening one.
       */
      const reachOut = block.getByRole('button', { name: `Contact the adult for ${name}` });
      const addOne = block.getByRole('button', {
        name: new RegExp(`^Add a contact for ${escapeForRegExp(name)}`),
      });
      const nobodyToCall = block.getByText(
        /is no longer in|Not in Planning Center yet/,
      );

      await expect(reachOut.or(addOne).or(nobodyToCall).first()).toBeVisible({ timeout: 20_000 });
      if ((await reachOut.count()) > 0) reachable.push(name);
    }

    // And at least one row really produced a number or an address, so this is
    // exercising the Planning Center read rather than tallying excuses. The
    // seed's `drifted` band — the five absent 4+ weeks — all have an adult.
    expect(reachable.length, 'not one follow-up row yielded any contact details').toBeGreaterThan(
      0,
    );

    /*
     * And the button is a way to reach somebody rather than a button that says
     * so. One row is enough: they are one component, and what is being checked
     * here is that the read Planning Center answered ends in a `tel:` or an
     * `sms:` a leader can press — the thing this whole card exists to produce.
     */
    const first = reachable[0]!;
    await page
      .getByRole('group', { name: `Contact for ${first}` })
      .first()
      .getByRole('button', { name: `Contact the adult for ${first}` })
      .click();

    await expect(
      page
        .getByRole('dialog')
        .getByRole('link', { name: new RegExp(`about ${escapeForRegExp(first)} at `, 'i') })
        .first(),
    ).toBeVisible({ timeout: 20_000 });
  });

  test('a student nobody can reach still has somewhere to press', async ({ page, signedInAs }) => {
    await signedInAs('core');
    await gotoReady(page, '/dashboard');

    /*
     * "Actionable" used to stop at *stating* the problem: a student with no
     * parent on file got a sentence saying nobody could follow up, on a list
     * where a quick-added visitor in exactly the same position got a button.
     * Both lead to the same form now, on this screen rather than in a Planning
     * Center tab. What the form then offers is the server's decision, so this
     * asserts the promise: a row with nobody to ring offers the way to fix it,
     * and pressing it lands somewhere that names the family.
     *
     * The seed puts unreachable first-timers in the visitor window on purpose,
     * and which gathering they walked into moves with the clock, so this opens
     * whichever row has somebody new, the one for no gathering included.
     */
    const withNew = page.getByRole('main').getByRole('link', { name: /[1-9]\d* new/ });
    await expect(withNew.first()).toBeVisible({ timeout: 20_000 });
    await withNew.first().click();

    // Each of these rows is one Planning Center read, so looking before they
    // land finds nothing, which is a pass-shaped failure. Wait for the first.
    const prompt = page.getByRole('button', { name: /^Add a contact for / }).first();
    await expect(prompt).toBeVisible({ timeout: 20_000 });

    await prompt.click();
    await expect(page.getByRole('dialog')).toBeVisible();
    await expect(
      page.getByRole('dialog').getByText(/Planning Center|adult/i).first(),
    ).toBeVisible({ timeout: 20_000 });
  });

  test('a counselor cannot reach it', async ({ page, signedInAs }) => {
    await signedInAs('counselor');

    await expect(page.getByRole('link', { name: /insights/i })).toHaveCount(0);

    await gotoReady(page, '/dashboard');
    await expect(page.getByRole('heading', { name: /insights/i })).toHaveCount(0);
    await expect(page.getByText(/core team/i).first()).toBeVisible();
  });

  test('opens a night from its bar, and exports from beside it', async ({ page, signedInAs }) => {
    await signedInAs('core');
    await openGathering(page, 'Friday Fellowship');

    // The export people come here looking for, already on this gathering.
    await page.getByRole('button', { name: 'Export attendance' }).click();
    const dialog = page.getByRole('dialog');
    await expect(dialog.getByRole('combobox').first()).toContainText('Friday Fellowship');
    await expect(dialog.getByRole('button', { name: /download csv/i })).toBeEnabled({
      timeout: 20_000,
    });
    await page.keyboard.press('Escape');

    await page.getByRole('link', { name: /^Open .* came$/ }).last().click();
    await expect(page).toHaveURL(/\/events\//);
  });

  /*
   * Friday and Sunday are different crowds — the check-in roster has always
   * predicted them separately, and the seed's Sunday-heavy and Friday-heavy
   * students exist to prove the dashboard does too. A page that does not narrow
   * its lists is the failure mode this catches.
   */
  test('keeps each gathering’s lists to that gathering', async ({ page, signedInAs }) => {
    await signedInAs('core');
    await openGathering(page, 'Friday Fellowship');

    await expect(
      page.getByText(/came to friday fellowship regularly, then missed \d+ or more in a row/i),
    ).toBeVisible();
    await expect(page.getByText(/first visit ever was to friday fellowship/i)).toBeVisible();
    await expect(page.getByText(/missing from sunday school/i)).toHaveCount(0);
  });

  /*
   * A retreat is an instance of nothing: nobody can miss it, and the students
   * met on it are on no gathering's page. The seed runs a lock-in three weeks
   * back with two guests who came to that and to nothing since, so they are
   * new faces that no row can name but the last one.
   */
  test('names the people met at a one-off, and keeps them on a page of their own', async ({
    page,
    signedInAs,
  }) => {
    await signedInAs('core');
    await gotoReady(page, '/dashboard');

    const others = page.getByRole('main').getByRole('link', { name: /^Not at any gathering/ });
    await expect(others).toContainText(/[1-9]\d* new/, { timeout: 20_000 });
    await others.click();

    await expect(page.getByRole('heading', { level: 1, name: 'Not at any gathering' })).toBeVisible();
    const faces = page
      .locator('section')
      .filter({ has: page.getByRole('heading', { name: /new faces/i }) })
      .first();
    await expect(faces.getByText('One-off').first()).toBeVisible();
    await page.getByRole('link', { name: '‹ Insights' }).click();
    await expect(others).toBeVisible();
  });

  /*
   * The same split, one student at a time. A pooled streak on this page was the
   * number a leader read just before phoning: it has to agree with the list.
   */
  test('a student’s attendance is grouped by gathering', async ({ page, signedInAs }) => {
    await signedInAs('core');
    await openGathering(page, 'Friday Fellowship');

    /*
     * Out of the MIA list specifically, rather than whichever student link the
     * page happens to render first.
     *
     * A first-timer
     * with one visit to their name is a perfectly good row and a useless
     * subject for this test: it is about a student with history at two
     * gatherings, and every row here has some by construction.
     */
    const mia = page
      .locator('section')
      .filter({ has: page.getByRole('heading', { name: /stopped coming/i }) })
      .first();
    await expect(mia).toBeVisible();
    await mia.locator('a[href^="/students/"]').first().click();

    const attendance = page.getByRole('heading', { name: 'Attendance' });
    await expect(attendance).toBeVisible();

    await expect(page.getByRole('heading', { name: 'Friday Fellowship' })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Sunday School' })).toBeVisible();
    // The streak tile names the gathering it is counting, rather than implying
    // the student has missed everything.
    await expect(page.getByText(/friday fellowship|sunday school/i).first()).toBeVisible();
  });
});
