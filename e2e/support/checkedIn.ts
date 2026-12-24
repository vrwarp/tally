/**
 * A student who is here, at either width, and how to take that back.
 *
 * A phone draws a line with a check mark at the end of it, and the mark undoes.
 * From `lg` up it is a tile, the mark is only a mark, and Undo is on the card
 * the tile opens. Both call the target that opens the rest "More actions for
 * …", which is what makes "is this child checked in?" one question here.
 */
import type { Locator, Page } from '@playwright/test';
import { expect } from './fixtures';

/** The row or tile of a student who is here. `scope` narrows it to one list. */
export function checkedIn(scope: Page | Locator, name: string): Locator {
  return scope.getByRole('button', { name: new RegExp(`^More actions for ${name}`) }).first();
}

/** Whether this window draws tiles. */
async function hasTiles(page: Page): Promise<boolean> {
  return page.evaluate(() => window.matchMedia('(min-width: 64rem)').matches);
}

/**
 * Presses a checked-in student until what it opens is on screen, and hands back
 * the part of the page that holds it.
 *
 * Until, because a second press inside a third of a second of the check-in is
 * taken for the rest of a double tap and does nothing. A person is never that
 * quick on purpose and a test always is.
 */
export async function openActions(page: Page, name: string): Promise<Page | Locator> {
  await expect(checkedIn(page, name)).toBeVisible();
  if (!(await hasTiles(page))) {
    await checkedIn(page, name).click();
    return page;
  }
  const card = page.getByRole('dialog', { name });
  await expect(async () => {
    if (!(await card.isVisible())) await checkedIn(page, name).click({ timeout: 2_000 });
    await expect(card).toBeVisible({ timeout: 1_000 });
  }).toPass();
  return card;
}

/** Takes a check-in back by the shortest way this width has. */
export async function undoCheckIn(page: Page, name: string): Promise<void> {
  if (await hasTiles(page)) {
    const card = await openActions(page, name);
    await card.getByRole('button', { name: `Undo the check-in for ${name}` }).click();
    return;
  }
  await page
    .getByRole('button', { name: new RegExp(`^Undo check-in for ${name}`) })
    .first()
    .click();
}
