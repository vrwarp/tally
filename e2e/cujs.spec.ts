/**
 * Who may do what: the critical user journeys for roles and groups.
 *
 * `docs/cujs.md` is the list, in words, with these numbers on it. There is one
 * test here for each, and the two are meant to be read side by side.
 *
 * The same tests take the pictures for the walkthrough, so that a journey
 * cannot be shown that is not also checked:
 *
 *   npm run walkthrough:cujs
 *
 * `shot()` does nothing on an ordinary run.
 */
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Locator, Page } from '@playwright/test';
import { gotoReady, signIn } from './support/auth';
import {
  BY_NAME,
  CAST,
  CHURCH_WIDE,
  FRIDAY_CHAIN,
  NURSERY_CHAIN,
  NURSERY_TEAM,
  VOLUNTEERS,
  put,
  putChurchBack,
  putGroupsOn,
  resetCast,
  setUpCast,
  todaysEvents,
  uidOfCast,
  type CastName,
  type PlaceRole,
} from './support/cast';
import { callFunction, deleteDocument, readCollection } from './support/emulator';
import { expect, test } from './support/fixtures';

/* -------------------------------------------------------------------------- */
/* Pictures                                                                    */
/* -------------------------------------------------------------------------- */

const TAKING_PICTURES = Boolean(process.env.WALKTHROUGH);
const OUT_DIR = join(dirname(fileURLToPath(import.meta.url)), '..', 'docs', 'walkthrough', 'cujs');
const viewport = () => (test.info().project.name.includes('mobile') ? 'phone' : 'desktop');

const shots: { file: string; cuj: string; who: string; caption: string }[] = [];

/** `who` is whose screen it is. The journey is the test's own title. */
async function shot(page: Page, who: CastName | { name: string }, caption: string, on?: Locator): Promise<void> {
  if (!TAKING_PICTURES) return;
  if (on) await on.evaluate((element) => element.scrollIntoView({ block: 'center' }));
  await page.waitForTimeout(600);
  const cuj = test.info().title;
  const file = `${viewport()}-${String(shots.length + 1).padStart(2, '0')}.jpg`;
  await mkdir(join(OUT_DIR, 'shots'), { recursive: true });
  await page.screenshot({ path: join(OUT_DIR, 'shots', file), type: 'jpeg', quality: 80 });
  shots.push({ file, cuj, who: typeof who === 'string' ? CAST[who].name : who.name, caption });
}

// Sharp enough to be looked at. A phone project already has its own.
if (TAKING_PICTURES) {
  test.use({
    deviceScaleFactor: async ({ deviceScaleFactor }, use, info) => {
      await use(info.project.name.includes('mobile') ? deviceScaleFactor : 2);
    },
  });
}

/* -------------------------------------------------------------------------- */
/* What somebody finds when they open an event                                 */
/* -------------------------------------------------------------------------- */

type Level = 'locked' | PlaceRole;

const RANK: readonly Level[] = ['locked', 'viewer', 'counselor', 'core'];

let nursery = '';
let friday = '';
let miriam = '';

const roster = (page: Page) => page.getByLabel(/search students by name/i);
const lock = (page: Page) => page.getByText('Only people added to this gathering can take');
const addVisitor = (page: Page) => page.getByRole('button', { name: /quick add a visitor/i });
const sheet = (page: Page) => page.getByRole('dialog');

/** "Who has access" is behind the event's name at the top of its roster. */
async function openAccess(page: Page): Promise<void> {
  await page.locator('h1').getByRole('button').click();
  await sheet(page).getByRole('button', { name: 'Who has access' }).click();
  await expect(sheet(page).getByText('Church-wide', { exact: true })).toBeVisible();
}

/**
 * Checks, on an event's roster page, that the reader is what they should be.
 *
 * By what is on the screen rather than by any label: a viewer has the roster
 * and nothing to change it with, a counselor can add people but not change
 * anybody's role, a leader can do both.
 */
async function expectLevel(page: Page, level: Level): Promise<void> {
  if (level === 'locked') {
    await expect(lock(page)).toBeVisible({ timeout: 30_000 });
    await expect(roster(page)).toHaveCount(0);
    return;
  }
  await expect(roster(page)).toBeVisible({ timeout: 30_000 });
  await expect(lock(page)).toHaveCount(0);
  await expect(addVisitor(page)).toHaveCount(level === 'viewer' ? 0 : 1);

  await openAccess(page);
  await expect(sheet(page).getByLabel('Add someone')).toHaveCount(level === 'viewer' ? 0 : 1);
  // One or the other is there for a leader, however many of the groups are on it.
  const groupControls = sheet(page)
    .getByRole('button', { name: / from this event$/ })
    .or(sheet(page).getByRole('list', { name: 'Add a group' }));
  if (level === 'core') await expect(groupControls.first()).toBeVisible();
  else await expect(groupControls).toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(sheet(page)).toHaveCount(0);
}

async function openEvent(page: Page, id: string): Promise<void> {
  await gotoReady(page, `/event/${id}`);
}

const openMenu = (page: Page) => page.locator('[aria-haspopup="menu"]:visible').click();

/** A group on the Team page: its box, with everybody in it. */
const groupBox = (page: Page, name: string) =>
  page.locator('section').filter({ has: page.getByRole('heading', { level: 2, name: new RegExp(`^${name}`) }) });

/** The one card open on the Team page: a person, a group, or somebody to add. */
const card = (page: Page) => page.getByRole('dialog');

async function closeCard(page: Page): Promise<void> {
  await page.keyboard.press('Escape');
  await expect(card(page)).toHaveCount(0);
}

/** Opens somebody from the list of everybody, which has them once. */
async function openPerson(page: Page, name: string): Promise<Locator> {
  await page.getByRole('button', { name: /^Everyone/ }).click();
  // On the page: the account button beside it says the reader's own name.
  await page
    .getByRole('main')
    .getByRole('button', { name: new RegExp(`^${name}`) })
    .click();
  return page.getByRole('dialog', { name });
}

test.describe('roles and groups', () => {
  test.beforeAll(async () => {
    test.setTimeout(120_000);
    await setUpCast();
    ({ nursery, friday } = await todaysEvents());
    miriam = uidOfCast('miriam');
  });

  test.beforeEach(async ({ page }) => {
    await resetCast();
    if (TAKING_PICTURES) await page.emulateMedia({ colorScheme: 'light' });
  });

  test.afterAll(async () => {
    await putChurchBack();
    if (TAKING_PICTURES) {
      await writeFile(join(OUT_DIR, `${viewport()}.json`), `${JSON.stringify(shots, null, 2)}\n`);
    }
  });

  /* ------------------------------------------------------------------------ */
  /* 1–10. Every role, in every place                                          */
  /* ------------------------------------------------------------------------ */

  interface Standing {
    cuj: number;
    who: CastName;
    title: string;
    nursery: Level;
    friday: Level;
    /** Settings, Review and importing: for whoever looks after the church. */
    church: boolean;
    makesEvents: boolean;
    caption: string;
  }

  const STANDINGS: readonly Standing[] = [
    {
      cuj: 1,
      who: 'ken',
      title: 'a Church-wide Viewer sees every event and changes nothing',
      nursery: 'viewer',
      friday: 'viewer',
      church: false,
      makesEvents: false,
      caption: 'Ken can read every roster, and check nobody in.',
    },
    {
      cuj: 2,
      who: 'ruth',
      title: 'a Church-wide Counselor takes attendance at every event',
      nursery: 'counselor',
      friday: 'counselor',
      church: false,
      makesEvents: false,
      caption: 'Ruth works any event, because Church-wide is on all of them.',
    },
    {
      cuj: 3,
      who: 'miriam',
      title: 'a Church-wide Leader runs every event, and the church’s settings',
      nursery: 'core',
      friday: 'core',
      church: true,
      makesEvents: true,
      caption: 'Miriam leads every event and looks after the groups and settings.',
    },
    {
      cuj: 4,
      who: 'vera',
      title: 'a group’s Viewer sees that group’s events only',
      nursery: 'viewer',
      friday: 'locked',
      church: false,
      makesEvents: false,
      caption: 'Vera is a Viewer in Nursery team, so Nursery opens to read.',
    },
    {
      cuj: 5,
      who: 'noah',
      title: 'a group’s Counselor takes attendance at that group’s events only',
      nursery: 'counselor',
      friday: 'locked',
      church: false,
      makesEvents: false,
      caption: 'Noah is a Counselor in Nursery team, so Nursery is Noah’s to work.',
    },
    {
      cuj: 6,
      who: 'nadia',
      title: 'a group’s Leader runs that group’s events only',
      nursery: 'core',
      friday: 'locked',
      church: false,
      makesEvents: true,
      caption: 'Nadia leads Nursery team, and so leads Nursery.',
    },
    {
      cuj: 7,
      who: 'bea',
      title: 'a Viewer added by name sees that one event',
      nursery: 'viewer',
      friday: 'locked',
      church: false,
      makesEvents: false,
      caption: 'Bea is in no group. Being added to Nursery by name is what opens it.',
    },
    {
      cuj: 8,
      who: 'omar',
      title: 'a Counselor added by name takes attendance at that one event',
      nursery: 'counselor',
      friday: 'locked',
      church: false,
      makesEvents: false,
      caption: 'Omar helps with Nursery and nothing else, without joining the team.',
    },
    {
      cuj: 9,
      who: 'lena',
      title: 'a Leader added by name runs that one event',
      nursery: 'core',
      friday: 'locked',
      church: false,
      makesEvents: false,
      caption: 'Lena leads Nursery by name, and leads no group.',
    },
    {
      cuj: 10,
      who: 'dana',
      title: 'an Admin does everything, everywhere, from no group at all',
      nursery: 'core',
      friday: 'core',
      church: true,
      makesEvents: true,
      caption: 'Dana is in no group. Admin is separate from all of them.',
    },
  ];

  for (const standing of STANDINGS) {
    test(`CUJ ${standing.cuj}: ${standing.title}`, async ({ page }) => {
      const { who } = standing;
      await signIn(page, CAST[who].email);

      await openEvent(page, nursery);
      await expectLevel(page, standing.nursery);
      await shot(page, who, standing.caption);

      await openEvent(page, friday);
      await expectLevel(page, standing.friday);
      if (standing.friday === 'locked') {
        await shot(page, who, 'Friday Fellowship is somebody else’s. Its name and time still show.');
      }

      /* What the rest of the app offers them. */
      const reads = standing.nursery !== 'counselor';
      await gotoReady(page, '/');
      for (const name of ['Events', 'Students', 'Insights']) {
        await expect(page.getByRole('link', { name, exact: true })).toHaveCount(reads ? 1 : 0);
      }
      await openMenu(page);
      await expect(page.getByRole('menuitem', { name: 'Settings' })).toHaveCount(
        standing.church ? 1 : 0,
      );
      await expect(page.getByRole('menuitem', { name: 'Kiosk' })).toHaveCount(
        standing.nursery === 'viewer' ? 0 : 1,
      );
      await page.keyboard.press('Escape');

      if (reads) {
        await gotoReady(page, '/events');
        await expect(page.getByRole('heading', { name: 'Events', level: 1 })).toBeVisible();
        await expect(page.getByRole('button', { name: 'New event' })).toHaveCount(
          standing.makesEvents ? 1 : 0,
        );
        await gotoReady(page, `/events/${nursery}`);
        await expect(page.getByRole('button', { name: 'Edit', exact: true })).toHaveCount(
          standing.nursery === 'core' ? 1 : 0,
        );
      } else {
        await gotoReady(page, '/events');
        await expect(page.getByText('Leaders only')).toBeVisible();
      }
    });
  }

  test('CUJ 11: somebody in no group and on no event is told so, and what to do', async ({
    page,
  }) => {
    await signIn(page, CAST.tess.email);
    for (const id of [nursery, friday]) {
      await openEvent(page, id);
      await expectLevel(page, 'locked');
    }
    await expect(page.getByRole('button', { name: 'Ask to be added' })).toBeVisible();
    await shot(page, 'tess', 'Tess is on the team and in nothing yet. The page says who can help.');
  });

  /* ------------------------------------------------------------------------ */
  /* 12–13. Several roles at once                                              */
  /* ------------------------------------------------------------------------ */

  /*
   * All sixty-four: none, Viewer, Counselor or Leader, in each of Church-wide,
   * a group on the event, and the event by name. Walked so that each step
   * changes one of them, and read off a page that is never reloaded, which is
   * how it reaches a phone at a door.
   */
  for (const church of [0, 1, 2, 3]) {
    const asWhat = church === 0 ? 'not in it' : ['', 'Viewer', 'Counselor', 'Leader'][church];
    test(`CUJ 12: the highest role wins, wherever it comes from (Church-wide: ${asWhat})`, async ({
      page,
    }) => {
      test.setTimeout(120_000);
      if (church > 0) await put('tess', CHURCH_WIDE, RANK[church] as PlaceRole);
      await signIn(page, CAST.tess.email);
      // Only Church-wide can open this one for Tess.
      await openEvent(page, friday);
      await expectLevel(page, RANK[church]!);

      await openEvent(page, nursery);
      for (const group of [0, 1, 2, 3]) {
        await put('tess', NURSERY_TEAM, group === 0 ? null : (RANK[group] as PlaceRole));
        for (const named of group % 2 === 0 ? [0, 1, 2, 3] : [3, 2, 1, 0]) {
          await put('tess', BY_NAME, named === 0 ? null : (RANK[named] as PlaceRole));
          await test.step(`${RANK[group]} in the group, ${RANK[named]} by name`, () =>
            expectLevel(page, RANK[Math.max(church, group, named)]!));
        }
      }
    });
  }

  test('CUJ 12: a person’s page shows each role, and where it comes from', async ({ page }) => {
    await put('tess', CHURCH_WIDE, 'viewer');
    await put('tess', NURSERY_TEAM, 'counselor');
    await put('tess', BY_NAME, 'core');
    await signIn(page, CAST.miriam.email);
    await gotoReady(page, '/team');
    const row = await openPerson(page, 'Tess Moran');
    for (const [place, role] of [
      ['Church-wide', 'viewer'],
      ['Nursery team', 'counselor'],
      [/^What Tess Moran is in (Sunday School|Nursery)$/, 'core'],
    ] as const) {
      const label = typeof place === 'string' ? `What Tess Moran is in ${place}` : place;
      await expect(row.getByLabel(label)).toHaveValue(role);
    }
    await shot(
      page,
      'miriam',
      'Tess is a Viewer everywhere, a Counselor in Nursery team, and a Leader of Nursery by name. At Nursery, Leader wins.',
      row,
    );
  });

  test('CUJ 13: with two groups on one event, the higher role wins', async ({ page }) => {
    test.setTimeout(180_000);
    await putGroupsOn(NURSERY_CHAIN, [NURSERY_TEAM, VOLUNTEERS]);
    await signIn(page, CAST.tess.email);
    await openEvent(page, nursery);
    for (const one of [1, 2, 3]) {
      await put('tess', NURSERY_TEAM, RANK[one] as PlaceRole);
      for (const two of one % 2 ? [1, 2, 3] : [3, 2, 1]) {
        await put('tess', VOLUNTEERS, RANK[two] as PlaceRole);
        await test.step(`${RANK[one]} in one, ${RANK[two]} in the other`, () =>
          expectLevel(page, RANK[Math.max(one, two)]!));
      }
    }
  });

  /* ------------------------------------------------------------------------ */
  /* 14–17. Putting people in groups                                           */
  /* ------------------------------------------------------------------------ */

  test('CUJ 14: a Church-wide Leader makes a group, fills it, renames it and deletes it', async ({
    page,
  }) => {
    await signIn(page, CAST.miriam.email);
    await gotoReady(page, '/team');
    await page.getByRole('button', { name: 'New group' }).click();
    await card(page).getByLabel('Group name').fill('Camp crew');
    await card(page).getByRole('button', { name: 'Create', exact: true }).click();

    // Straight on to putting people in it.
    await card(page).getByLabel('Add someone to Camp crew').fill('Tess');
    await card(page).getByRole('button', { name: /Tess Moran.*Add as Counselor/ }).click();
    const crew = groupBox(page, 'Camp crew');
    await expect(crew.getByRole('list', { name: /Counselor/ })).toContainText('Tess Moran');
    await closeCard(page);

    await crew.getByRole('button', { name: /^Tess Moran/ }).click();
    await card(page).getByLabel('What Tess Moran is in Camp crew').selectOption({ label: 'Leader' });
    await expect(crew.getByRole('list', { name: /Leader/ })).toContainText('Tess Moran');
    await shot(page, 'miriam', 'A new group, with Tess in it as Leader.', crew);
    await closeCard(page);

    const [camp] = (await readCollection('groups')).filter(({ data }) => data.name === 'Camp crew');
    await putGroupsOn(FRIDAY_CHAIN, [VOLUNTEERS, camp!.id]);

    await crew.getByRole('button', { name: 'Rename or delete Camp crew' }).click();
    await card(page).getByLabel('Group name').fill('Summer camp crew');
    await card(page).getByRole('button', { name: 'Save' }).click();
    const renamed = groupBox(page, 'Summer camp crew');
    await expect(renamed).toBeVisible();
    // Its new name is drawn before the save is done, which is what closes the card.
    await expect(card(page)).toHaveCount(0);

    await renamed.getByRole('button', { name: 'Rename or delete Summer camp crew' }).click();
    await card(page).getByRole('button', { name: 'Delete group' }).click();
    await expect(card(page).getByText(/lose the access it gave them to 1 event/)).toBeVisible();
    await shot(page, 'miriam', 'Deleting one asks once, and says what it takes away.', renamed);
    await card(page).getByRole('button', { name: 'Yes, delete' }).click();
    await expect(groupBox(page, 'Summer camp crew')).toHaveCount(0);

    // Gone from the event and from Tess, and Tess is still on the team.
    await expect(async () => {
      const lists = await readCollection('eventAccess');
      expect(lists.find(({ id }) => id === FRIDAY_CHAIN)?.data.groups).toEqual([VOLUNTEERS]);
      const tess = (await readCollection('users')).find(({ id }) => id === uidOfCast('tess'))!;
      expect(JSON.stringify(tess.data.memberOf)).not.toContain(camp!.id);
      expect(tess.data.active).toBe(true);
    }).toPass({ timeout: 15_000 });
  });

  test('CUJ 15: a group’s Leader looks after who is in it, and no other group', async ({ page }) => {
    await signIn(page, CAST.nadia.email);
    await gotoReady(page, '/team');
    const mine = groupBox(page, 'Nursery team');

    await mine.getByRole('button', { name: /^Vera Santos/ }).click();
    await card(page).getByLabel('What Vera Santos is in Nursery team').selectOption({ label: 'Counselor' });
    await expect(mine.getByRole('list', { name: /Counselor/ })).toContainText('Vera Santos');
    await closeCard(page);

    await mine.getByRole('button', { name: 'Add someone to Nursery team' }).click();
    await card(page).getByLabel('Add someone to Nursery team').fill('Tess');
    await card(page).getByRole('button', { name: /Tess Moran/ }).click();
    await expect(mine.getByRole('button', { name: /^Tess Moran/ })).toBeVisible();
    await closeCard(page);
    await mine.getByRole('button', { name: /^Tess Moran/ }).click();
    await card(page).getByRole('button', { name: 'Remove Tess Moran from Nursery team' }).click();
    await expect(mine.getByRole('button', { name: /^Tess Moran/ })).toHaveCount(0);
    await closeCard(page);

    // Three roles to give, and Admin is not one of them, here or anywhere.
    await mine.getByRole('button', { name: /^Noah Park/ }).click();
    await expect(card(page).getByLabel('What Noah Park is in Nursery team').locator('option')).toHaveText([
      'Viewer',
      'Counselor',
      'Leader',
    ]);
    await shot(page, 'nadia', 'Nadia chooses what each person in Nursery team is.', mine);
    await closeCard(page);
    // Not their own, or a slip could not be undone.
    await mine.getByRole('button', { name: /^Nadia Farouk/ }).click();
    await expect(card(page).getByLabel(/^What Nadia Farouk is in/)).toHaveCount(0);
    await closeCard(page);

    for (const [name, somebody] of [
      ['Church-wide', 'Ruth Lindqvist'],
      ['Volunteers', 'Sam Whitfield'],
    ] as const) {
      const other = groupBox(page, name);
      await expect(other.getByLabel(/^Add someone to/)).toHaveCount(0);
      await other.getByRole('button', { name: new RegExp(`^${somebody}`) }).click();
      await expect(card(page).getByLabel(new RegExp(`is in ${name}$`))).toHaveCount(0);
      await closeCard(page);
    }
    await expect(page.getByRole('button', { name: 'New group' })).toHaveCount(0);
  });

  test('CUJ 16: a role changed in a group changes at once, on every event the group is on', async ({
    page,
    context,
  }) => {
    await putGroupsOn(FRIDAY_CHAIN, [VOLUNTEERS, NURSERY_TEAM]);
    await signIn(page, CAST.noah.email);
    await openEvent(page, nursery);
    const other = await context.newPage();
    await openEvent(other, friday);

    for (const role of ['counselor', 'viewer', 'core'] as const) {
      await put('noah', NURSERY_TEAM, role, 'nadia');
      await expectLevel(page, role);
      await expectLevel(other, role);
    }
    await put('noah', NURSERY_TEAM, null, 'nadia');
    await expectLevel(page, 'locked');
    await expectLevel(other, 'locked');
    await expect(page.getByText('You were just removed from this gathering.')).toBeVisible();
    await shot(page, 'noah', 'Taken out of the group while the roster was open. It closes by itself.');
  });

  test('CUJ 17: only an Admin makes an Admin, and never of themselves', async ({ page }) => {
    await signIn(page, CAST.dana.email);
    await gotoReady(page, '/team');
    const noah = await openPerson(page, 'Noah Park');
    await noah.getByText('History, kiosks, admin').click();
    await noah.getByRole('button', { name: 'Make admin' }).click();
    await expect(noah.getByText('Every event, and who’s on the team')).toBeVisible();
    await shot(page, 'dana', 'Admin sits apart from the groups. Noah keeps the role in Nursery team.', noah);
    await noah.getByRole('button', { name: 'Stop being admin' }).click();
    await expect(noah.getByText('Every event, and who’s on the team')).toHaveCount(0);
    await closeCard(page);

    const dana = await openPerson(page, 'Dana Ruiz');
    await expect(dana.getByText('Every event, and who’s on the team')).toBeVisible();
    await expect(dana.getByRole('button', { name: 'Stop being admin' })).toHaveCount(0);

    // Nobody else can, from the screen or from behind it.
    const refused = callFunction(
      'setMembership',
      { uid: uidOfCast('noah'), place: 'admins', role: 'admin' },
      { uid: miriam, email: CAST.miriam.email },
    );
    await expect(refused).rejects.toThrow(/403/);
  });

  /* ------------------------------------------------------------------------ */
  /* 18–22. Who has access to an event                                         */
  /* ------------------------------------------------------------------------ */

  test('CUJ 18: a Leader puts a group on an event, and everybody in it is on it', async ({
    page,
    browser,
  }) => {
    const theirs = await (await browser.newContext()).newPage();
    await signIn(theirs, CAST.sam.email);
    await openEvent(theirs, nursery);
    await expectLevel(theirs, 'locked');

    await signIn(page, CAST.nadia.email);
    await openEvent(page, nursery);
    await openAccess(page);
    await expect(sheet(page).getByRole('button', { name: /Remove Church-wide/ })).toHaveCount(0);
    await sheet(page).getByRole('button', { name: 'Add Volunteers' }).click();
    await expect(sheet(page).getByRole('button', { name: 'Remove Volunteers from this event' })).toBeVisible();
    await shot(page, 'nadia', 'Two groups are on Nursery now. Church-wide is always there.');
    await expectLevel(theirs, 'counselor');
    await shot(theirs, 'sam', 'Sam is a Counselor in Volunteers, so Nursery has just opened.');

    await sheet(page).getByRole('button', { name: 'Remove Volunteers from this event' }).click();
    await expectLevel(theirs, 'locked');
    await theirs.context().close();
  });

  test('CUJ 19: a Leader adds one person to an event by name, and chooses their role', async ({
    page,
  }) => {
    await signIn(page, CAST.lena.email);
    await openEvent(page, nursery);
    await openAccess(page);
    await sheet(page).getByLabel('Add someone').fill('Tess');
    await sheet(page).getByRole('button', { name: /Tess Moran.*Add as Counselor/ }).click();
    const role = sheet(page).getByLabel('What Tess Moran is here');
    await expect(role).toHaveValue('counselor');
    for (const label of ['Viewer', 'Leader'] as const) {
      await role.selectOption({ label });
      await expect(role).toHaveValue(label === 'Viewer' ? 'viewer' : 'core');
    }
    await shot(page, 'lena', 'Tess is on Nursery by name, as Leader, and in no group.');

    // A group already has Noah here. By name, Noah can be more than that.
    await sheet(page).getByLabel('Add someone').fill('Noah');
    await sheet(page).getByRole('button', { name: /Noah Park.*Add as Leader/ }).click();
    await expect(sheet(page).getByLabel('What Noah Park is here')).toHaveValue('core');

    await sheet(page).getByRole('button', { name: 'Remove Tess Moran' }).click();
    await expect(role).toHaveCount(0);
  });

  test('CUJ 20: a Counselor can add somebody, but not above Counselor', async ({ page }) => {
    await signIn(page, CAST.noah.email);
    await openEvent(page, nursery);
    await openAccess(page);
    await sheet(page).getByLabel('Add someone').fill('Tess');
    await sheet(page).getByRole('button', { name: /Tess Moran.*Add as Counselor/ }).click();
    await expect(sheet(page).getByText('Tess Moran', { exact: true })).toBeVisible();
    await expect(sheet(page).getByRole('combobox')).toHaveCount(0);
    await expect(sheet(page).getByRole('button', { name: /^Remove/ })).toHaveCount(0);
    await shot(page, 'noah', 'Noah brought Tess in. Changing roles is a Leader’s to do.');

    /* Every role somebody could try to give, in each place, from every role there. */
    const holds: [string, Record<PlaceRole, CastName>][] = [
      [CHURCH_WIDE, { viewer: 'ken', counselor: 'ruth', core: 'miriam' }],
      [NURSERY_TEAM, { viewer: 'vera', counselor: 'noah', core: 'nadia' }],
      [BY_NAME, { viewer: 'bea', counselor: 'omar', core: 'lena' }],
    ];
    for (const [place, who] of holds) {
      for (const mine of ['viewer', 'counselor', 'core'] as const) {
        for (const gives of ['viewer', 'counselor', 'core'] as const) {
          await put('tess', place, null);
          const giving = put('tess', place, gives, who[mine]);
          if (mine !== 'viewer' && RANK.indexOf(gives) <= RANK.indexOf(mine)) await giving;
          else await expect(giving, `${mine} giving ${gives} in ${place}`).rejects.toThrow(/403/);
        }
      }
    }
  });

  test('CUJ 21: somebody locked out asks, and somebody on the event adds them', async ({
    page,
    browser,
  }) => {
    await signIn(page, CAST.tess.email);
    await openEvent(page, nursery);
    await page.getByRole('button', { name: 'Ask to be added' }).click();
    await expect(page.getByText(/Your name went on the Add list/)).toBeVisible();
    await shot(page, 'tess', 'Tess has asked. The page says who will see it.');

    const door = await (await browser.newContext()).newPage();
    await signIn(door, CAST.noah.email);
    await openEvent(door, nursery);
    await openAccess(door);
    await expect(sheet(door).getByText('Tess Moran', { exact: true })).toBeVisible();
    await shot(door, 'noah', 'Noah, at the door, sees Tess asking at the top.');
    await sheet(door).getByRole('button', { name: 'Add', exact: true }).click();
    await door.waitForTimeout(500);

    // Nothing to press and nothing to reload.
    await expectLevel(page, 'counselor');
    await openEvent(page, friday);
    await expectLevel(page, 'locked');
    await door.context().close();
  });

  test('CUJ 22: an event with nothing added is for Church-wide and Admins', async ({ browser }) => {
    test.setTimeout(150_000);
    await putGroupsOn(NURSERY_CHAIN, []);
    for (const who of ['lena', 'omar', 'bea'] as const) await put(who, BY_NAME, null);
    const levels: [CastName, Level][] = [
      ['dana', 'core'],
      ['miriam', 'core'],
      ['ruth', 'counselor'],
      ['ken', 'viewer'],
      ['nadia', 'locked'],
      ['sam', 'locked'],
      ['lena', 'locked'],
    ];
    for (const [who, level] of levels) {
      const context = await browser.newContext();
      const page = await context.newPage();
      await signIn(page, CAST[who].email);
      await openEvent(page, nursery);
      await test.step(`${CAST[who].name}: ${level}`, () => expectLevel(page, level));
      if (who === 'miriam') {
        await openAccess(page);
        await shot(page, who, 'Nothing has been added, so Church-wide is the whole list.');
      }
      await context.close();
    }
  });

  /* ------------------------------------------------------------------------ */
  /* 23–24. Making an event                                                    */
  /* ------------------------------------------------------------------------ */

  async function fillNewEvent(page: Page, title: string): Promise<Locator> {
    await gotoReady(page, '/events');
    await page.getByRole('button', { name: 'New event' }).click();
    const form = sheet(page);
    await form.getByLabel('Title').fill(title);
    await form.getByLabel('Type').selectOption({ label: 'One-off — retreat, outing' });
    return form;
  }

  /** The event just made, and what is on it. */
  async function madeEvent(title: string): Promise<{ id: string; groups: unknown }> {
    let found: { id: string; groups: unknown } | null = null;
    await expect(async () => {
      const event = (await readCollection('events')).find(({ data }) => data.title === title);
      expect(event).toBeTruthy();
      const list = (await readCollection('eventAccess')).find(({ id }) => id === event!.id);
      found = { id: event!.id, groups: list?.data.groups ?? [] };
    }).toPass({ timeout: 15_000 });
    return found!;
  }

  test('CUJ 23: a group’s Leader makes an event for a group they lead', async ({ page }) => {
    await signIn(page, CAST.nadia.email);
    const form = await fillNewEvent(page, 'Nursery picnic');
    const own = form.getByLabel('Nursery team');
    await expect(own).toBeChecked();
    await shot(page, 'nadia', 'Nadia’s own group is ticked already.', own);

    await own.uncheck();
    await form.getByRole('button', { name: 'Schedule event' }).click();
    await expect(form.getByText(/Pick at least one group you lead/)).toBeVisible();
    await own.check();
    await form.getByLabel('Volunteers').check();
    await form.getByRole('button', { name: 'Schedule event' }).click();
    await expect(form).toHaveCount(0);

    const { id, groups } = await madeEvent('Nursery picnic');
    expect(groups).toEqual(expect.arrayContaining([NURSERY_TEAM, VOLUNTEERS]));
    await openEvent(page, id);
    await expectLevel(page, 'core');
    await deleteDocument(`events/${id}`);
    await deleteDocument(`eventAccess/${id}`);
  });

  test('CUJ 24: a Church-wide Leader makes an event for nobody else, and others see it locked', async ({
    page,
    browser,
  }) => {
    await signIn(page, CAST.miriam.email);
    const form = await fillNewEvent(page, 'Staff planning day');
    await expect(form.getByLabel('Volunteers')).not.toBeChecked();
    await form.getByRole('button', { name: 'Schedule event' }).click();
    await expect(form).toHaveCount(0);
    const { id, groups } = await madeEvent('Staff planning day');
    expect(groups).toEqual([]);

    const context = await browser.newContext();
    const theirs = await context.newPage();
    await signIn(theirs, CAST.nadia.email);
    await openEvent(theirs, id);
    await expectLevel(theirs, 'locked');
    await expect(theirs.getByRole('heading', { name: 'Staff planning day' })).toBeVisible();
    await gotoReady(theirs, '/events');
    await expect(theirs.getByText('Not yours').first()).toBeVisible();
    await shot(theirs, 'nadia', 'Nadia’s calendar: the events that are not Nadia’s are there, locked.');
    await context.close();
    await deleteDocument(`events/${id}`);
  });

  /* ------------------------------------------------------------------------ */
  /* 25–27. Inviting                                                           */
  /* ------------------------------------------------------------------------ */

  for (const [cuj, role, level] of [
    ['25', 'Viewer', 'viewer'],
    ['26', 'Counselor', 'counselor'],
    ['27', 'Leader', 'core'],
  ] as const) {
    test(`CUJ ${cuj}: a link puts somebody new straight into a group, as ${role}`, async ({
      page,
      browser,
    }) => {
      test.setTimeout(120_000);
      const name = `New ${role}`;
      const email = `new.${role.toLowerCase()}@example.org`;
      await signIn(page, CAST.nadia.email);
      await gotoReady(page, '/team');
      await page.getByRole('button', { name: 'Invite someone' }).click();
      await page.getByLabel('Who is this for?').fill(name);
      await page.getByRole('combobox', { name: 'Role', exact: true }).selectOption({ label: role });
      // Only where Nadia has a say.
      await expect(page.getByRole('checkbox', { name: 'Church-wide' })).toHaveCount(0);
      await expect(page.getByRole('checkbox', { name: 'Volunteers' })).toHaveCount(0);
      const tick = page.getByRole('checkbox', { name: 'Nursery team' });
      await tick.check();
      await shot(page, 'nadia', `An invitation says which group, and as what: here, ${role}.`, tick);
      await page.getByRole('button', { name: 'Create link' }).click();
      const link = await page.getByLabel('Invitation link').inputValue();

      const context = await browser.newContext();
      const theirs = await context.newPage();
      await signInThrough(theirs, link, email, name);
      await openEvent(theirs, nursery);
      await expectLevel(theirs, level);
      await shot(theirs, { name }, `Whoever used the link, a minute later: ${role} at Nursery.`);
      await openEvent(theirs, friday);
      await expectLevel(theirs, 'locked');
      await context.close();

      const joined = (await readCollection('users')).find(({ data }) => data.email === email)!;
      await deleteDocument(`users/${joined.id}`);
    });
  }

  /* ------------------------------------------------------------------------ */
  /* 28–30. The rest of the app                                                */
  /* ------------------------------------------------------------------------ */

  test('CUJ 28: an invitation cannot give more than the person sending it holds', async ({
    page,
  }) => {
    await signIn(page, CAST.nadia.email);
    const linkFor = (body: Record<string, unknown>) =>
      callFunction(
        'createInvitationLink',
        { label: 'Somebody', life: 'link', gatherings: [], groups: [], ...body },
        { uid: uidOfCast('nadia'), email: CAST.nadia.email },
      );
    await expect(linkFor({ role: 'admin' })).rejects.toThrow(/403/);
    for (const role of ['viewer', 'counselor', 'core']) {
      await expect(linkFor({ role, groups: [CHURCH_WIDE] })).rejects.toThrow(/403/);
      await expect(linkFor({ role, groups: [VOLUNTEERS] })).rejects.toThrow(/403/);
      await expect(linkFor({ role, gatherings: [FRIDAY_CHAIN] })).rejects.toThrow(/403/);
    }
  });

  test('CUJ 29: ending somebody’s access stops everything at once, and gives it all back', async ({
    page,
    browser,
  }) => {
    const theirs = await (await browser.newContext()).newPage();
    await signIn(theirs, CAST.nadia.email);
    await openEvent(theirs, nursery);
    await expectLevel(theirs, 'core');

    await signIn(page, CAST.dana.email);
    await gotoReady(page, '/team');
    await page.getByRole('button', { name: /^Everyone/ }).click();
    await page.getByRole('checkbox', { name: 'Nadia Farouk can sign in' }).click();
    const yes = page.getByRole('button', { name: 'Yes, end access' });
    await expect(yes).toBeVisible();
    await shot(page, 'dana', 'Dana ends Nadia’s access. It says what Nadia is in.', yes);
    await yes.click();
    await expect(theirs.getByText('Your access has been switched off')).toBeVisible({
      timeout: 30_000,
    });
    await shot(theirs, 'nadia', 'Nadia’s phone, the same moment.');

    await page.getByText(/^No longer on the team/).click();
    await page.getByRole('checkbox', { name: 'Nadia Farouk can sign in' }).click();
    await page.getByRole('button', { name: 'Yes, restore' }).click();
    await openEvent(theirs, nursery);
    await expectLevel(theirs, 'core');
    await theirs.context().close();
  });

  test('CUJ 30: what covers the whole church is for Church-wide Leaders and Admins', async ({
    page,
  }) => {
    await signIn(page, CAST.nadia.email);
    for (const path of ['/settings', '/review']) {
      await gotoReady(page, path);
      await expect(page.getByText('Church-wide leaders only')).toBeVisible();
    }
    await shot(page, 'nadia', 'Leading a group does not open the church’s settings.');

    // Insights is each person's own events.
    await gotoReady(page, '/dashboard');
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
    await expect(page.getByRole('main').getByText('Sunday School').first()).toBeVisible({
      timeout: 30_000,
    });
    // And says what it has left out, which is the only place Friday appears.
    await expect(page.getByRole('main').getByText('Friday Fellowship')).toHaveText(
      /Friday Fellowship aren’t shown because you’re not on them/,
    );
    await shot(page, 'nadia', 'Insights counts the events Nadia is on, and no others.');
  });
});

/** Follows an invitation link and joins with a Google account. */
async function signInThrough(page: Page, link: string, email: string, name: string) {
  await page.goto(new URL(link).pathname);
  await page.getByRole('button', { name: /continue with google/i }).waitFor();
  await page.waitForFunction(() => '__tallyEmulatorSignIn' in window);
  await page.evaluate(
    ([address, called]) =>
      (
        window as unknown as {
          __tallyEmulatorSignIn: (email: string, name: string) => Promise<void>;
        }
      ).__tallyEmulatorSignIn(address!, called!),
    [email, name] as const,
  );
  await page.getByRole('button', { name: 'Join', exact: true }).click();
  await page.getByRole('button', { name: 'Open Tally' }).click();
}
