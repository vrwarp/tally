/**
 * Getting to the controls on /students that are not on the screen until asked for.
 *
 * Adding a student is behind the header's **Add**, and the export is behind the
 * three dots beside it, at every width. Every spec that reaches one of them
 * comes through here, so that where they live is written down once.
 */
import type { Locator, Page } from '@playwright/test';
import { gotoReady } from './auth';

/**
 * The roster with everybody on it.
 *
 * The screen opens on the students who have been coming lately. A spec that
 * looks for somebody it has just put on the roster, or proves that somebody is
 * *not* on it, has to look at the whole of it.
 */
export async function gotoRoster(page: Page): Promise<void> {
  await gotoReady(page, '/students');
  await page.getByRole('button', { name: /^everyone\b/i }).click();
}

export interface RosterActionOptions {
  /**
   * How long to wait for the control to be there.
   *
   * Several callers allow 20s because the label they are waiting for only
   * becomes correct once the roster's backends have answered — "Add from
   * Planning Center" is renamed "Add from directory" the moment a second
   * backend is connected. Omitted, Playwright's own defaults apply.
   */
  timeout?: number;
}

/**
 * Opens the menu `name` is in and hands back its button, unpressed.
 *
 * Unpressed because the export is not simply clicked: its accessible name
 * carries the count of what would be written, which `export.spec.ts` reads, and
 * its click has to be raced with the download. The menu closes itself on the
 * press, so callers must not dismiss it.
 *
 * `name` is matched against the accessible name, so pass a pattern rather than
 * a string.
 */
export async function rosterAction(
  page: Page,
  name: RegExp,
  { timeout }: RosterActionOptions = {},
): Promise<Locator> {
  const menu = /add/i.test(name.source) ? 'Add' : 'More';
  // The header's own, and not an "Add" on a student in the list under it.
  await page.locator('main header').getByRole('button', { name: menu, exact: true }).click({ timeout });
  const button = page.getByRole('group', { name: menu, exact: true }).getByRole('button', { name });
  await button.waitFor({ state: 'visible', timeout });
  return button;
}
