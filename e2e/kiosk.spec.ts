/**
 * The lobby kiosk, which had no end-to-end coverage at all before this.
 *
 * `src/kiosk/services.ts`, `KioskApp.tsx` and every screen were untested —
 * only the pure logic in `binding.ts` and `search.ts` was covered. Adding
 * self-serve pickup to that was the wrong order, so the first half of this
 * spec is about the kiosk as it already worked, and the second is the new
 * flow.
 *
 * Everything here runs against the real handshake: `startKioskPairing` is
 * unauthenticated, a staff member approves the code from their own session,
 * and the kiosk signs in with a minted custom token. Nothing is stubbed.
 */
import type { Page } from '@playwright/test';
import { gotoReady } from './support/auth';
import { deleteDocument, readCollection, writeDocument } from './support/emulator';
import { expect, test } from './support/fixtures';
import {
  bindTo,
  expectLabelCount,
  hold,
  KIOSK_VIEWPORT,
  leaveGathering,
  openKiosk,
  pairKiosk,
  readPairingCode,
  recordLabels,
  recordedLabels,
  typeOnKiosk,
} from './support/kiosk';

/**
 * `PULSE_DEBOUNCE_MS` from `functions/src/kiosk/pulse.ts`, restated rather than
 * imported: this file runs against the built functions in an emulator, not
 * against their source, and the e2e project does not compile `functions/`.
 */
const PULSE_DEBOUNCE_MS = 30_000;

/** A seeded gathering by title, with its document id. */
async function eventNamed(title: string): Promise<{ id: string; title: string }> {
  const events = await readCollection('events');
  const found = events.find((doc) => doc.data.title === title);
  if (!found) throw new Error(`The seed produced no "${title}"; see scripts/seed.ts.`);
  return { id: found.id, title };
}

/**
 * A gathering that finished half an hour ago and is still checking children out.
 *
 * `endAt` in the past, `checkInClosesAt` an hour out — the exact window a
 * nursery kiosk lives in while parents arrive.
 */
async function seedCheckingOutGathering(): Promise<string> {
  const id = 'nursery-checking-out';
  const now = Date.now();
  const minutes = (offset: number) => new Date(now + offset * 60_000);

  await writeDocument(`events/${id}`, {
    title: 'Nursery (pickup)',
    description: null,
    icon: null,
    mode: 'oneoff',
    seriesId: null,
    recurrence: null,
    recurrenceRootId: null,
    predictFromChain: null,
    startAt: minutes(-120),
    endAt: minutes(-30),
    checkInOpensAt: minutes(-150),
    checkInClosesAt: minutes(60),
    location: null,
    notes: null,
    requiresRsvp: false,
    requiresCheckOut: true,
    status: 'scheduled',
    createdAt: minutes(-200),
    updatedAt: minutes(-200),
    createdBy: 'seed',
  });

  return id;
}

/**
 * A child per test, searched by name.
 *
 * The suite runs one worker against one dataset and `checkout.spec.ts` sorts
 * ahead of this file, so anyone it checked out is already past the point these
 * tests want to start from. Distinct names keep each flow starting from
 * "absent".
 *
 * All of them are regulars of the seeded gatherings, which is now a
 * requirement rather than a coincidence: the kiosk's search is scoped to the
 * children who have been to the gathering it is bound to, so a name picked
 * from the wrong end of the roster would fail here for a reason that has
 * nothing to do with what the test is about. The child the scope *does*
 * exclude has a test of her own — see "a child this gathering has never seen".
 */
const CHECKED_IN = 'Josiah Mensah';
const COLLECTED = 'Caleb Okafor';
/** Checked in on the Nursery, which prints, and then checked out. */
const LABELLED = 'Nia Washington';
/** Checked in on Friday Fellowship, which does not print. */
const UNLABELLED = 'Micah Sullivan';
/**
 * Checked in on the Nursery and then given a second sticker from the staff
 * gate. Hers rather than `LABELLED`'s for the reason at the top of this block:
 * the reprint walk starts by checking somebody in, and the printing test above
 * has already spent `LABELLED` on the same gathering — a reprint test that
 * inherited her would meet *Already checked in* where it expects a *Check in*,
 * and only when the two happened to land in that order.
 */
const REPRINTED = 'Zoe Lindqvist';

/** Searches by name and returns that student's row. */
async function findOnKiosk(kiosk: Page, name: string) {
  await typeOnKiosk(kiosk, name.split(' ')[0]!);
  const row = kiosk.getByRole('button', { name: new RegExp(name, 'i') }).first();
  await expect(row).toBeVisible({ timeout: 15_000 });
  return row;
}

test.describe('the kiosk', () => {
  /**
   * Portrait only, and a tablet knocked onto its side is told so.
   *
   * The code a staff member is reading off stays mounted under the screen that
   * covers it: turning the tablet back finds the same code, not a new one,
   * because the kiosk was made inert rather than unmounted.
   */
  test('covers itself while it is wider than it is tall', async ({ browser }) => {
    const { context, page: kiosk } = await openKiosk(browser, {
      viewport: { width: 1280, height: 800 },
    });

    try {
      await expect(kiosk.getByRole('alertdialog', { name: /turn the screen upright/i })).toBeVisible();

      await kiosk.setViewportSize(KIOSK_VIEWPORT);
      await expect(kiosk.getByText(/turn the screen upright/i)).toBeHidden();
      const code = await readPairingCode(kiosk);

      await kiosk.setViewportSize({ width: 1280, height: 800 });
      await expect(kiosk.getByText(/turn the screen upright/i)).toBeVisible();
      await kiosk.setViewportSize(KIOSK_VIEWPORT);
      expect(await readPairingCode(kiosk)).toBe(code);
    } finally {
      await context.close();
    }
  });

  test('pairs, binds and checks somebody in', async ({ browser, page, signedInAs, firestore }) => {
    await signedInAs('core');
    const { context, page: kiosk } = await openKiosk(browser);

    try {
      await pairKiosk(kiosk, page);

      const nursery = await eventNamed('Nursery');
      await bindTo(kiosk, /nursery/i);

      const row = await findOnKiosk(kiosk, CHECKED_IN);
      await row.click();

      await kiosk.getByRole('button', { name: /^Check in$/ }).click();
      await expect(kiosk.getByText(/welcome/i)).toBeVisible();

      // Written by the kiosk, under its own `kiosk_<deviceId>` uid, and marked
      // as such — `method: 'kiosk'` is what tells a lobby tap from a counselor's.
      await firestore.until(
        `events/${nursery.id}/attendance`,
        (docs) => docs.some((doc) => doc.data.method === 'kiosk'),
        `a kiosk check-in for ${CHECKED_IN}`,
      );
    } finally {
      await context.close();
    }
  });

  /**
   * The setup gesture a volunteer actually makes.
   *
   * Binding used to be a tap on a row and then a hold on a button at the other
   * end of a tablet, which is two gestures and a journey for the one thing this
   * screen exists to do. Holding the row is the whole of it — and it has to be
   * a *hold*, because the same rows scroll under the same thumb.
   */
  test('binds from a hold on the gathering itself', async ({ browser, page, signedInAs }) => {
    await signedInAs('core');
    const { context, page: kiosk } = await openKiosk(browser);

    try {
      await pairKiosk(kiosk, page);

      const nursery = kiosk.getByRole('button', { name: /nursery/i }).first();
      await expect(nursery).toBeVisible({ timeout: 30_000 });

      // Nothing has been picked — the primary button stays disabled until a gathering is chosen.
      await expect(kiosk.getByRole('button', { name: /set kiosk/i })).toBeDisabled();

      await hold(kiosk, nursery);

      await expect(kiosk.getByText(/^type your child’s name$/i)).toBeVisible({
        timeout: 30_000,
      });
    } finally {
      await context.close();
    }
  });

  test('renders a present child as checkable out, and records the pickup', async ({
    browser,
    page,
    signedInAs,
    firestore,
  }) => {
    await signedInAs('core');
    const { context, page: kiosk } = await openKiosk(browser);

    try {
      await pairKiosk(kiosk, page);
      const nursery = await eventNamed('Nursery');
      await bindTo(kiosk, /nursery/i);

      // The check-out spec runs first and leaves pickups of its own behind.
      const before = await firestore.until(`events/${nursery.id}/attendance`, () => true, 'the register');
      const collected = new Set(
        before.filter((doc) => doc.data.checkedOutAt != null).map((doc) => doc.id),
      );
      const isNewPickup = (doc: (typeof before)[number]) =>
        doc.data.checkedOutAt != null && !collected.has(doc.id);

      // Check in, land back on a cleared home screen, search again, check out.
      const row = await findOnKiosk(kiosk, COLLECTED);
      await row.click();
      await kiosk.getByRole('button', { name: /^Check in$/ }).click();
      await kiosk.getByText(/welcome/i).click();

      // The placeholder is the proof: the query the check-in came from is gone.
      await expect(kiosk.getByText(/^type your child’s name$/i)).toBeVisible();
      await findOnKiosk(kiosk, COLLECTED);

      // The row that used to be inert now says what a tap would do.
      const checkOutRow = kiosk.getByText(/tap to check out/i).first();
      await expect(checkOutRow).toBeVisible({ timeout: 15_000 });
      await checkOutRow.click();

      // One press, the same as the arrival — the gesture the pickup used to
      // cost is gone; see the note at the top of ConfirmScreen for the trade.
      // A real press rather than a synthesised click, because the button
      // commits on the lift and only if the lift lands inside it.
      const button = kiosk.getByRole('button', { name: /^Check out$/ });
      await expect(button).toBeVisible();
      const box = (await button.boundingBox())!;
      await kiosk.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
      await kiosk.mouse.down();
      await kiosk.mouse.up();

      await expect(kiosk.getByText(/see you next time/i)).toBeVisible();

      const records = await firestore.until(
        `events/${nursery.id}/attendance`,
        (docs) => docs.some(isNewPickup),
        'a kiosk pickup',
      );
      const record = records.find(isNewPickup)!;
      // The check-in it hangs off is untouched — that is what the rules'
      // narrow key set is for.
      expect(record.data.method).toBe('kiosk');
      expect(record.data.checkedInAt).toBeTruthy();
    } finally {
      await context.close();
    }
  });

  /**
   * The regression that would only ever appear on a real Sunday.
   *
   * The binding used to die at `endAt` and `listKioskEvents` used to drop
   * anything ended, so a kiosk unbound itself the moment parents arrived and
   * could not be sent back — it sat at an empty chooser while a queue formed.
   *
   * Arranged here rather than seeded: a gathering whose check-in window is
   * open is a gathering every other spec's chooser would have to reason
   * about, and this one exists for exactly one assertion. Removed on the way
   * out, the way the Attendees specs sweep up after themselves.
   */
  test('still offers a gathering that has ended but is still checking children out', async ({
    browser,
    page,
    signedInAs,
  }) => {
    await signedInAs('core');
    const id = await seedCheckingOutGathering();
    const { context, page: kiosk } = await openKiosk(browser);

    try {
      await pairKiosk(kiosk, page);

      const row = kiosk.getByRole('button', { name: /nursery \(pickup\)/i });
      await expect(row).toBeVisible({ timeout: 15_000 });
      await expect(row).toContainText(/ended — pickup only/i);

      // And it can actually be bound to, which is the half that matters: a
      // labelled row nobody can select is still a lobby with a queue in it.
      await bindTo(kiosk, /nursery \(pickup\)/i);
    } finally {
      await context.close();
      await deleteDocument(`events/${id}`);
    }
  });

  test('leaves a present child inert where check-out is off', async ({
    browser,
    page,
    signedInAs,
  }) => {
    await signedInAs('core');
    const { context, page: kiosk } = await openKiosk(browser);

    try {
      await pairKiosk(kiosk, page);
      await bindTo(kiosk, /friday fellowship/i);

      const row = await findOnKiosk(kiosk, CHECKED_IN);
      await row.click();

      // The confirm screen offers a check-in or says they are already done.
      // What it must never offer here is a pickup: the flag gates the flow,
      // and this gathering does not carry it.
      await expect(kiosk.getByRole('button', { name: /^Check out/ })).toHaveCount(0);
      await expect(
        kiosk.getByRole('button', { name: /^Check in$/ }).or(kiosk.getByText(/already checked in/i)),
      ).toBeVisible();

      await kiosk.getByRole('button', { name: /back/i }).click();
      await expect(kiosk.getByText(/tap to check out/i)).toHaveCount(0);
    } finally {
      await context.close();
    }
  });

  /**
   * The family who were registered while they queued.
   *
   * The kiosk's roster is a cache that refreshes every six hours — and nobody
   * presses anything to *update* it any more. Writing the student document
   * fires the real `onStudentCreated` trigger in the emulator, the trigger
   * bumps the real pulse, and the kiosk's thirty-second poll refetches the
   * roster by itself. Each link is asserted separately: the bump is watched
   * landing on the sentinel, and then the sweep's "Still no match" headline is
   * asserted *absent* — the sweep only fires when the full roster comes up
   * empty, so a quiet sweep is proof the refetch already delivered the child,
   * and nothing else could have (nothing was typed while the poll worked, and
   * the refresh buttons no longer exist). The one tap left, "Search everyone",
   * is scope first: a brand-new child has no attendance, so the gathering's
   * attendance-built pool rightly lacks them, and the row must appear too fast
   * for any read to be behind it. That tap *can* also re-read the church, but
   * only when widening comes up empty — which here it does not, and the
   * argument above stands on the absent "Still no match" either way.
   *
   * Written straight into Firestore rather than through the app, because what
   * is being tested is a roster that changed *after* this kiosk cached one —
   * the moment, not the mechanism that made it.
   */
  test('notices a family the cached roster does not hold, with no refresh pressed', async ({
    browser,
    page,
    signedInAs,
    firestore,
  }) => {
    test.setTimeout(120_000);
    await signedInAs('core');
    const studentId = 'student-late-arrival';
    const nursery = await eventNamed('Nursery');
    const { context, page: kiosk } = await openKiosk(browser);

    try {
      await pairKiosk(kiosk, page);
      await bindTo(kiosk, /nursery/i);

      // Where the sentinel stands before the write, so the bump is provable.
      const rosterRev = async (): Promise<number> => {
        const docs = await firestore.collection('kioskIndex');
        const held = docs.find((doc) => doc.id === 'pulse')?.data.roster as
          | { rev?: number }
          | undefined;
        return held?.rev ?? 0;
      };
      const before = await rosterRev();

      /*
       * Wait out the trigger's debounce before writing, or this asserts
       * something the product does not promise.
       *
       * `onStudentCreated` bumps the roster channel with
       * `debounceMs: PULSE_DEBOUNCE_MS` (30s, `functions/src/kiosk/pulse.ts`):
       * if the channel was already marked changed inside that window it skips
       * the write, because every kiosk is going to refetch on the *existing*
       * rev anyway and a list import must not cost four hundred pulse writes.
       * So a strictly-greater rev is only owed when the channel is stale — and
       * whether it is depends on whatever ran before this test. Earlier specs
       * in this file rebuild the phone index, which bumps `roster` with no
       * debounce at all, and that is what made this pass alone and fail in the
       * file.
       *
       * Usually zero. When it is not, it is the honest wait.
       */
      const rosterMarkedAt = async (): Promise<Date | null> => {
        const docs = await firestore.collection('kioskIndex');
        const held = docs.find((doc) => doc.id === 'pulse')?.data.roster as
          | { at?: string }
          | undefined;
        return held?.at ? new Date(held.at) : null;
      };
      const markedAt = await rosterMarkedAt();
      if (markedAt) {
        const remaining = PULSE_DEBOUNCE_MS - (Date.now() - markedAt.getTime());
        if (remaining > 0) await page.waitForTimeout(remaining + 500);
      }

      const now = new Date();
      await writeDocument(`students/${studentId}`, {
        firstName: 'Quill',
        lastName: 'Marsden',
        grade: 7,
        notes: null,
        status: 'active',
        isVisitor: true,
        searchName: 'quill marsden',
        firstAttendedAt: null,
        lastAttendedAt: null,
        pcoPersonId: null,
        upstreamPushPending: false,
        createdAt: now,
        updatedAt: now,
        createdBy: 'e2e',
        updatedBy: null,
      });

      // Link one, server-side: the trigger saw the write and bumped the pulse.
      await firestore.until(
        'kioskIndex',
        (docs) => {
          const held = docs.find((doc) => doc.id === 'pulse')?.data.roster as
            | { rev?: number }
            | undefined;
          return (held?.rev ?? 0) > before;
        },
        "the on-create trigger's bump of the pulse",
      );

      // Link two, kiosk-side. Nothing is typed while the poll works, so the
      // silent sweep cannot be the courier: one interval (PULSE_POLL_MS is
      // thirty seconds) plus slack for the refetch to land.
      await kiosk.waitForTimeout(40_000);

      await typeOnKiosk(kiosk, 'quill');
      // The scoped pool rightly lacks a child with no attendance, so the
      // no-match panel is correct — but its headline must stay plain. "Still
      // no match" is the sweep's trace, the sweep fires only when the FULL
      // roster is empty of quill, and the pulse has already delivered him.
      await expect(kiosk.getByText(/^no match$/i)).toBeVisible({
        timeout: 10_000,
      });
      await kiosk.waitForTimeout(3_000);
      await expect(kiosk.getByText(/Still no match/i)).toHaveCount(0);

      // Scope first, and scope alone here: the widening answers, so the press
      // never reaches its church-wide read. Two seconds is no time to fetch
      // anything — the row can only come from what is already held.
      await kiosk.getByRole('button', { name: /Search everyone/i }).click();
      const row = kiosk.getByRole('button', { name: /quill marsden/i }).first();
      await expect(row).toBeVisible({ timeout: 2_000 });

      await row.click();
      await kiosk.getByRole('button', { name: /^Check in$/ }).click();
      await expect(kiosk.getByText(/welcome/i)).toBeVisible();

      await firestore.until(
        `events/${nursery.id}/attendance`,
        (docs) => docs.some((doc) => doc.id === studentId),
        'a check-in for the family the refresh found',
      );
    } finally {
      await context.close();
      // Both halves, so the next spec sees the ministry the seed built.
      await deleteDocument(`students/${studentId}`);
      await deleteDocument(`events/${nursery.id}/attendance/${studentId}`);
    }
  });

  /**
   * A child this gathering has never seen.
   *
   * The lobby screen used to search every active student in the ministry, which
   * is not the population standing in front of it. Bree was met on the lock-in
   * bus and has been to nothing since (see the `oneOffGuest` band in
   * `scripts/seed.ts`), so a parent at Friday Fellowship typing her name is
   * asking about somebody who does not come here — and four digits being four
   * digits, the same search could hand a newcomer a stranger's child, correctly
   * spelled.
   *
   * The two assertions are a pair, and the second is the one that keeps this
   * honest: narrowing a search is only safe if the way back out is on the
   * screen already. "Search everyone" is that way out, and it finally says
   * what it does — the old escape hatch widened as a side effect of a button
   * about network refreshes.
   */
  test('scopes the search to the gathering, and widens it on request', async ({
    browser,
    page,
    signedInAs,
  }) => {
    await signedInAs('core');
    const { context, page: kiosk } = await openKiosk(browser);

    try {
      await pairKiosk(kiosk, page);
      await bindTo(kiosk, /friday fellowship/i);

      await typeOnKiosk(kiosk, 'bree');
      await expect(kiosk.getByText(/no match/i)).toBeVisible({ timeout: 15_000 });
      await expect(kiosk.getByRole('button', { name: /bree sandoval/i })).toHaveCount(0);

      await kiosk.getByRole('button', { name: /Search everyone/i }).click();

      // Instantly — the wider list is already on the device, so no retyping
      // and no waiting on a read.
      await expect(kiosk.getByRole('button', { name: /bree sandoval/i }).first()).toBeVisible({
        timeout: 15_000,
      });
    } finally {
      await context.close();
    }
  });

  /*
   * Label printing, as far as a browser without a printer can take it.
   *
   * The transport is the only stubbed part — there is no way to hand Playwright
   * a USB device — and everything before it is real: a real worker starts, a
   * real `OffscreenCanvas` measures and draws text in real system fonts, and
   * `createJob` emits a real Brother raster job. That is the half the unit tests
   * cannot reach, because jsdom has no canvas and Node has no worker, so a
   * recorded job here is worth more than its assertion looks.
   *
   * The seeded Nursery carries a template (see `scripts/seed.ts`); Friday
   * Fellowship deliberately does not.
   */
  test('prints one label for a check-in, and none for a check-out', async ({
    browser,
    browserName,
    page,
    signedInAs,
  }) => {
    // WebUSB is Chromium-only and always will be — Safari and Firefox have both
    // declined to implement it — so a printing kiosk is a Chromium kiosk. The
    // rasteriser would probably run under WebKit, but asserting that it does is
    // asserting something the feature will never rely on.
    test.skip(browserName !== 'chromium', 'WebUSB is Chromium-only.');
    await signedInAs('core');
    const { context, page: kiosk } = await openKiosk(browser);

    try {
      await recordLabels(kiosk);
      // The init script has to be in place before the app boots.
      await kiosk.reload();

      await pairKiosk(kiosk, page);
      await bindTo(kiosk, /nursery/i);

      const row = await findOnKiosk(kiosk, LABELLED);
      await row.click();
      await kiosk.getByRole('button', { name: /^Check in$/ }).click();
      await expect(kiosk.getByText(/welcome/i)).toBeVisible();

      await expectLabelCount(kiosk, 1);

      const [label] = await recordedLabels(kiosk);
      // 62x29mm at 300 dpi is 696x271 dots: a raster row per dot row plus the
      // QL-800 series' 400-byte preamble. The rows go out PackBits-compressed
      // (see `printing/compression.ts`), so a blank label would be under two
      // kilobytes and one with a name and a grade on it is a few. The bound is
      // loose on purpose — the claim is "a real job with something drawn on
      // it", not a byte count that would break the first time a font renders
      // differently.
      expect(label!.pageCount).toBe(1);
      expect(label!.bytes).toBeGreaterThan(3_000);
      expect(label!.bytes).toBeLessThan(40_000);

      // Now check the same child out — searched for again, because the tick
      // returns to an empty screen. Handing them back produces no sticker — the
      // label went on at the door — so the count must not move.
      await kiosk.getByText(/welcome/i).click();
      await findOnKiosk(kiosk, LABELLED);
      const checkOutRow = kiosk.getByText(/tap to check out/i).first();
      await expect(checkOutRow).toBeVisible({ timeout: 15_000 });
      await checkOutRow.click();
      await kiosk.getByRole('button', { name: /^Check out$/ }).click();
      await expect(kiosk.getByText(/checked out/i)).toBeVisible({ timeout: 15_000 });

      expect(await recordedLabels(kiosk)).toHaveLength(1);
    } finally {
      await context.close();
    }
  });

  /**
   * A second sticker for a named child, and the two things it must not cost.
   *
   * The reprint this replaced could not be aimed — it re-sent whatever came out
   * last — and reaching it meant leaving the gathering, so a volunteer printing
   * one label shut the door on everybody queueing at the kiosk. Both of those
   * are asserted here in the negative: the binding survives, and the register
   * does not move.
   */
  test('reprints a named child from the staff gate, and leaves the register alone', async ({
    browser,
    browserName,
    page,
    signedInAs,
  }) => {
    test.skip(browserName !== 'chromium', 'WebUSB is Chromium-only.');
    await signedInAs('core');
    const { context, page: kiosk } = await openKiosk(browser);

    try {
      await recordLabels(kiosk);
      await kiosk.reload();

      await pairKiosk(kiosk, page);
      await bindTo(kiosk, /nursery/i);

      // Check one in the ordinary way, so there is an evening to reprint from.
      const row = await findOnKiosk(kiosk, REPRINTED);
      await row.click();
      await kiosk.getByRole('button', { name: /^Check in$/ }).click();
      await expect(kiosk.getByText(/welcome/i)).toBeVisible();
      await expectLabelCount(kiosk, 1);
      await kiosk.getByText(/welcome/i).click();

      // The staff gate, and the door that was not there before.
      await hold(kiosk, '[data-key="clear"]');
      await kiosk.getByRole('button', { name: /Reprint a name tag/i }).click();
      await expect(kiosk.getByText(/reprint a name tag/i).first()).toBeVisible();

      const reprintRow = await findOnKiosk(kiosk, REPRINTED);
      await reprintRow.click();

      /*
       * The confirm shows what will print before the tape moves — and the
       * commit is addressed by its accessible name rather than by its face,
       * which is the stronger assertion of the two. The button reads "Print name
       * tag" because the sticker beside it says whose; its `aria-label` carries
       * the child, so what a screen reader and a test both get is "Print Zoe
       * Lindqvist's name tag". Matching that proves the confirm is bound to the
       * row that was tapped.
       */
      const commit = kiosk.getByRole('button', {
        name: new RegExp(`Print ${REPRINTED}’s name tag`, 'i'),
      });
      await expect(commit).toBeVisible();
      await commit.click();

      await expectLabelCount(kiosk, 2);

      // Back to the parent's screen, on the same gathering it never left.
      await kiosk.getByRole('button', { name: /back to check-in/i }).click();
      await expect(kiosk.getByText(/^type your child’s name$/i)).toBeVisible();
    } finally {
      await context.close();
    }
  });

  test('prints nothing for a gathering with no label template', async ({
    browser,
    browserName,
    page,
    signedInAs,
  }) => {
    test.skip(browserName !== 'chromium', 'WebUSB is Chromium-only.');
    await signedInAs('core');
    const { context, page: kiosk } = await openKiosk(browser);

    try {
      await recordLabels(kiosk);
      await kiosk.reload();

      await pairKiosk(kiosk, page);
      // Friday Fellowship prints nothing, which is the default and the reason a
      // printer plugged in for the nursery does not spray labels at youth group.
      await bindTo(kiosk, /friday fellowship/i);

      const row = await findOnKiosk(kiosk, UNLABELLED);
      await row.click();
      await kiosk.getByRole('button', { name: /^Check in$/ }).click();
      await expect(kiosk.getByText(/welcome/i)).toBeVisible();

      await expectLabelCount(kiosk, 0);
    } finally {
      await context.close();
    }
  });

  /*
   * The whole path in one gesture: hue names on the event document, resolved to
   * hex by the callable that builds the chooser row, carried into the binding,
   * and set on <html>. Nothing here is stubbed, so this is also the check that
   * the four names never reach the kiosk as names.
   */
  test('wears the gathering’s colours, and takes them off again', async ({
    browser,
    page,
    signedInAs,
  }) => {
    await signedInAs('core');
    const { context, page: kiosk } = await openKiosk(browser);

    try {
      await pairKiosk(kiosk, page);

      const accent = () =>
        kiosk.evaluate(() =>
          getComputedStyle(document.documentElement).getPropertyValue('--color-brand-400').trim(),
        );

      // Unbound, on the chooser: the kiosk that shipped. Read rather than
      // asserted against a literal, so this stays true if the stylesheet moves.
      await expect(kiosk.locator('html')).toHaveAttribute('data-theme', 'dark');
      const shipped = await accent();
      expect(shipped).toMatch(/^#[0-9a-f]{6}$/i);

      // The seeded nursery is the themed one — light ground, ember accent.
      await bindTo(kiosk, /nursery/i);
      await expect(kiosk.locator('html')).toHaveAttribute('data-theme', 'light');
      const themed = await accent();
      expect(themed).toMatch(/^#[0-9a-f]{6}$/i);
      expect(themed).not.toBe(shipped);

      // And it survives the reload, applied before the first paint rather than
      // from an effect afterwards.
      await kiosk.reload();
      await expect(kiosk.locator('html')).toHaveAttribute('data-theme', 'light');
      expect(await accent()).toBe(themed);

      // Rebinding to an unthemed gathering puts it all back. The staff gate is
      // a two-second hold on Clear, then Change event, then leaving.
      await leaveGathering(kiosk);
      await bindTo(kiosk, /friday fellowship/i);

      await expect(kiosk.locator('html')).toHaveAttribute('data-theme', 'dark');
      expect(await accent()).toBe(shipped);
    } finally {
      await context.close();
    }
  });

  test('survives a reload, painting the roster before Firebase resolves', async ({
    browser,
    page,
    signedInAs,
  }) => {
    await signedInAs('core');
    const { context, page: kiosk } = await openKiosk(browser);

    try {
      await pairKiosk(kiosk, page);
      await bindTo(kiosk, /nursery/i);

      await kiosk.reload();
      // Straight back to the search screen: the binding, the roster and the
      // phone index all come out of localStorage before the SDK loads.
      await expect(kiosk.getByText(/^type your child’s name$/i)).toBeVisible({
        timeout: 30_000,
      });
    } finally {
      await context.close();
    }
  });

  /**
   * The staff gate, in a real browser — the only place its progress is real.
   *
   * The unit tests own the behaviour: a tap clears, a hold asks, a slide-off
   * cancels. What they cannot see is the thing that decides whether anybody
   * ever completes the gesture, because jsdom computes no pixels. The fill is
   * CSS on `:active` (the keyboard subtree must not re-render), so it is
   * invisible to every assertion except a screenshot — and a fill that
   * composites to the pressed key's own colour is precisely the bug
   * `expectProgressShows` was written for, which `hold` runs here.
   */
  test('changes event on a held Clear key, after asking', async ({
    browser,
    page,
    signedInAs,
  }) => {
    await signedInAs('core');
    const { context, page: kiosk } = await openKiosk(browser);

    try {
      await pairKiosk(kiosk, page);
      await bindTo(kiosk, /nursery/i);

      // The hold is the gate, and what it opens is the doors: a volunteer who
      // came to print a name tag never touches the one that shuts the kiosk.
      await hold(kiosk, '[data-key="clear"]');
      await expect(kiosk.getByText('Staff')).toBeVisible();
      await expect(kiosk.getByRole('button', { name: /Label printer/i })).toBeVisible();
      /*
       * This kiosk was never given a printer, so the reprint door is a sentence
       * rather than a dead control — a greyed slab that answers a press with
       * nothing is a frozen tablet as far as anybody standing there can tell.
       * The kiosk that *does* print is the one in the reprint test above.
       */
      await expect(kiosk.getByText(/No printer on this kiosk/i)).toBeVisible();
      await expect(kiosk.getByRole('button', { name: /Reprint a name tag/i })).toHaveCount(0);

      // The warning belongs to the choice rather than to the act of looking, so
      // it is on the far side of Change event.
      await kiosk.getByRole('button', { name: /Change gathering/i }).click();
      await expect(kiosk.getByText(/Change gathering\?/i)).toBeVisible();
      await expect(kiosk.getByText(/Nobody can check in here/i)).toBeVisible();

      /*
       * Declining lands back on the menu it was opened from, not out at the
       * front door — a volunteer who mis-tapped the row above the one they
       * wanted is one tap from the right one, rather than another two-second
       * hold with a parent standing there. The way out of the menu is its own
       * tap, and that one does reach the search screen, still on the gathering:
       * the queue loses the seconds and nothing else.
       */
      await kiosk.getByRole('button', { name: /Keep checking in/i }).click();
      await expect(kiosk.getByText(/Change gathering\?/i)).toHaveCount(0);
      await expect(kiosk.getByText('Staff')).toBeVisible();

      await kiosk.getByRole('button', { name: /Keep checking in/i }).click();
      await expect(kiosk.getByText(/^type your child’s name$/i)).toBeVisible();

      await leaveGathering(kiosk);
      await expect(kiosk.getByText(/which gathering/i)).toBeVisible();
    } finally {
      await context.close();
    }
  });
});

/**
 * A family nobody has met, at the kiosk.
 *
 * The whole point is that this runs against the real callable: a kiosk session
 * cannot create a usable student itself — the rules pin what it may write to
 * the eight keys a check-in's date patch touches — so if `registerFamily` is
 * not doing the work, nothing here can pass.
 */
test.describe('registering a family at the kiosk', () => {
  /**
   * Distinct per run, so a re-run does not meet its own last family — and
   * letters only, because the name fields refuse digits on purpose (a phone
   * number typed into a name box would end up on a sticker).
   *
   * Written in the case the wizard produces: the kiosk keyboard is capitals
   * only and the readout title-cases as it goes, so this is what a parent sees
   * and what lands on the roster.
   *
   * The stem must not be a prefix of anything another test searches for. These
   * families are checked in and never cleaned up, and a checked-in child is
   * findable whatever the search is scoped to — so "Quill" here quietly
   * answered the "quill marsden" search above whenever the suite ran twice
   * against one emulator, and the failure read as a broken refresh.
   */
  const SURNAME = `Vantry${'abcdefghijklmnopqrstuvwxyz'
    .split('')
    .sort(() => Math.random() - 0.5)
    .slice(0, 4)
    .join('')}`;

  /** One child through the three questions, up to any allergy note. */
  async function enterChild(kiosk: Page, first: string, last: string, grade: string) {
    await typeOnKiosk(kiosk, first);
    await kiosk.getByRole('button', { name: /^Next$/ }).click();
    await kiosk.locator('[data-key="clear"]').click();
    await typeOnKiosk(kiosk, last);
    await kiosk.getByRole('button', { name: /^Next$/ }).click();
    await kiosk.getByRole('button', { name: grade, exact: true }).click();
    // The grade commits like every other answer; a chip selects, it does not
    // advance.
    await kiosk.getByRole('button', { name: /^Next$/ }).click();
  }

  /** The adult, who is asked once, after the first child. */
  async function enterGuardian(kiosk: Page, first: string, last: string, phone: string) {
    await typeOnKiosk(kiosk, first);
    await kiosk.getByRole('button', { name: /^Next$/ }).click();
    await kiosk.locator('[data-key="clear"]').click();
    await typeOnKiosk(kiosk, last);
    await kiosk.getByRole('button', { name: /^Next$/ }).click();
    await typeOnKiosk(kiosk, phone);
    await kiosk.getByRole('button', { name: /^Next$/ }).click();
  }

  test('adds two children and one adult, checks them in, and prints for each', async ({
    browser,
    browserName,
    page,
    signedInAs,
    firestore,
  }) => {
    // WebUSB is Chromium-only, so a printing kiosk is a Chromium kiosk — same
    // reasoning as the check-in label test above.
    test.skip(browserName !== 'chromium', 'WebUSB is Chromium-only.');
    await signedInAs('core');
    const { context, page: kiosk } = await openKiosk(browser);

    try {
      await recordLabels(kiosk);
      // The init script has to be in place before the app boots.
      await kiosk.reload();

      await pairKiosk(kiosk, page);
      const nursery = await eventNamed('Nursery');
      await bindTo(kiosk, /nursery/i);

      await kiosk.getByRole('button', { name: /Register your child/i }).click();
      await enterChild(kiosk, 'Wren', SURNAME, '4th grade');
      await enterGuardian(kiosk, 'Dana', SURNAME, '5550147788');

      // A second child is added from the confirm, where the family is written
      // out — the screen that used to ask "anybody else?" before anyone could
      // see who "else" already meant.
      await kiosk.getByRole('button', { name: /Add another child/i }).click();
      // The second child's surname arrives already filled in from the first —
      // typing it again is the tax this flow exists to remove.
      await typeOnKiosk(kiosk, 'Fox');
      await kiosk.getByRole('button', { name: /^Next$/ }).click();
      // The readout, not the list: the list is showing the same surname on the
      // first child's row and on the adult's, which is the point of it.
      await expect(kiosk.getByTestId('readout')).toHaveText(SURNAME);
      await kiosk.getByRole('button', { name: /^Next$/ }).click();
      await kiosk.getByRole('button', { name: '2nd grade', exact: true }).click();
      await kiosk.getByRole('button', { name: /^Next$/ }).click();

      // The confirm screen: the run itself, still on the glass, and a commit
      // that names exactly who it is about to check in.
      await expect(kiosk.getByTestId('question-child-0-child-first')).toContainText('Wren');
      await expect(kiosk.getByTestId('question-child-1-child-first')).toContainText('Fox');
      await expect(kiosk.getByTestId('question-child-1-child-last')).toContainText(SURNAME);
      // The adult is on the screen and is not in the button — they never get
      // an attendance row, and "everyone" used to say otherwise.
      await expect(kiosk.getByTestId('question-adult-guardian-first')).toContainText('Dana');
      await kiosk.getByRole('button', { name: 'Check in Wren and Fox' }).click();

      await expect(kiosk.getByText('Wren and Fox are checked in. Welcome!')).toBeVisible({
        timeout: 20_000,
      });
      // The sentence that makes the next visit a four-digit one.
      await expect(kiosk.getByText('7788')).toBeVisible();

      const attendance = await firestore.until(
        `events/${nursery.id}/attendance`,
        (docs) => docs.filter((doc) => doc.data.method === 'kiosk' && doc.data.isFirstEver).length >= 2,
        'two self-registered children checked in',
      );
      expect(attendance.length).toBeGreaterThanOrEqual(2);

      // The Nursery prints, so two children are two stickers.
      await expectLabelCount(kiosk, 2);

      // And the family is searchable by the digits they just gave, on this
      // kiosk, without a refetch: the response carried the answer.
      await kiosk.getByRole('button', { name: /^Done$/ }).click();
      await typeOnKiosk(kiosk, '7788');
      await expect(kiosk.getByRole('button', { name: new RegExp(`Wren ${SURNAME}`, 'i') })).toBeVisible();
      await expect(kiosk.getByRole('button', { name: new RegExp(`Fox ${SURNAME}`, 'i') })).toBeVisible();
    } finally {
      await context.close();
    }
  });


  test('offers the door where the dead end used to be', async ({ browser, page, signedInAs }) => {
    await signedInAs('core');
    const { context, page: kiosk } = await openKiosk(browser);

    try {
      await pairKiosk(kiosk, page);
      await bindTo(kiosk, /nursery/i);

      await typeOnKiosk(kiosk, 'Zzzq');
      await expect(kiosk.getByText(/^No match$/i)).toBeVisible();
      // The way forward after a name that matched nobody: the phone's four
      // digits, or a person — a leader is still offered, just not first.
      await expect(kiosk.getByText(/or ask a leader/i)).toBeVisible();
    } finally {
      await context.close();
    }
  });

  /*
   * A name already on the roster is not a refusal any more.
   *
   * The kiosk used to stop the whole registration and say "search for their
   * name instead", which is an instruction to check in a different child of
   * the same name — on an unattended screen, with a queue behind. The
   * suspicion is recorded on the review record for a core-team member to act
   * on, and the family walks away checked in. See
   * functions/src/kiosk/registration.ts.
   */
  test('registers a family whose name is already on the roster, and checks them in', async ({
    browser,
    page,
    signedInAs,
  }) => {
    await signedInAs('core');
    const { context, page: kiosk } = await openKiosk(browser);

    try {
      await pairKiosk(kiosk, page);
      await bindTo(kiosk, /nursery/i);

      await kiosk.getByRole('button', { name: /Register your child/i }).click();
      // Somebody the seed already put on the roster.
      const [first, last] = CHECKED_IN.split(' ') as [string, string];
      await enterChild(kiosk, first, last, '4th grade');
      await enterGuardian(kiosk, 'Dana', last, '5550199001');
      await kiosk.getByRole('button', { name: `Check in ${first}` }).click();

      await expect(kiosk.getByText(/is checked in\. Welcome!/i)).toBeVisible({ timeout: 20_000 });
      // And the handoff they will use next week, which the refusal never got to.
      await expect(kiosk.getByText(/9001/)).toBeVisible();
    } finally {
      await context.close();
    }
  });

  /*
   * The allergies question exists exactly where the answer can land.
   *
   * The wizard asks it only when the binding says the people backend takes
   * full write-back — the same gate the retired phone form kept — and the
   * binding learns that at bind time, which is why the config is written
   * before the kiosk binds. The note travels the whole way: typed on the
   * glass, echoed on the confirm, held on the review record for the person
   * who decides the family.
   *
   * The suite's own default (PCO_WRITE_BACK=create) is what every other
   * wizard spec runs under, so "the step never appears" is already pinned by
   * each of them; this is the one world where it does.
   */
  test('asks about allergies only where the church database can hold the answer', async ({
    browser,
    page,
    signedInAs,
    firestore,
  }) => {
    await signedInAs('core');
    // Before the kiosk binds: the capability rides the event row into the
    // binding, so a config written after binding would not be seen tonight.
    await writeDocument('config/planningCenter', { writeBack: 'full' });
    const { context, page: kiosk } = await openKiosk(browser);

    try {
      await pairKiosk(kiosk, page);
      await bindTo(kiosk, /nursery/i);

      await kiosk.getByRole('button', { name: /Register your child/i }).click();

      await enterChild(kiosk, 'Juniper', 'Aldercroft', '4th grade');
      // The fourth question, which the write-back capability just unlocked.
      await expect(kiosk.getByText(/Any allergies the leaders should know about/i)).toBeVisible();
      /*
       * Typed lowercase; stored capped. The step shares the name keyboard's
       * auto-shift, which capitalises at every word boundary — so what the
       * family reads back, and what the record holds, is "Peanuts And Bee
       * Stings". The assertions below use that form on purpose: the record
       * equality is exact, and it is the one check the screen's
       * case-insensitive text matching cannot quietly pass for the wrong
       * string.
       */
      await typeOnKiosk(kiosk, 'peanuts and bee stings');
      await kiosk.getByRole('button', { name: /^Next$/ }).click();

      await enterGuardian(kiosk, 'Dana', 'Aldercroft', '5550142299');

      await kiosk.getByRole('button', { name: /Add another child/i }).click();
      await enterChild(kiosk, 'Rowan', 'Aldercroft', '2nd grade');
      // The common answer is its own button, beside Next rather than under
      // forty keys — and it answers and moves on in the one press.
      await kiosk.getByRole('button', { name: /^No allergies$/ }).click();

      // The family checking their own typing, before it becomes a record —
      // under the label that asked for it, on a row that is still a button.
      await expect(kiosk.getByTestId('question-child-0-child-allergies')).toContainText(
        'Peanuts And Bee Stings',
      );
      await kiosk.getByRole('button', { name: 'Check in Juniper and Rowan' }).click();
      await expect(kiosk.getByText(/are checked in\. Welcome!/i)).toBeVisible({
        timeout: 20_000,
      });

      // The note landed on the registration record — for the reviewer, and
      // nowhere else. Student documents refuse the key by rule. Matched by
      // the note, not by "has an allergies array": every registration carries
      // the array now (nulls for none), so the earlier specs' records qualify
      // too, and this suite shares one emulator.
      const carriesNote = (doc: { data: Record<string, unknown> }) =>
        Array.isArray(doc.data.allergies) && doc.data.allergies[0] === 'Peanuts And Bee Stings';
      const records = await firestore.until(
        'kioskRegistrations',
        (docs) => docs.some(carriesNote),
        'the registration record carrying the allergy note',
      );
      expect(records.find(carriesNote)!.data.allergies).toEqual(['Peanuts And Bee Stings', null]);

      // And the reviewer sees it on the card, beside the child it belongs to.
      await gotoReady(page, '/review');
      await expect(page.getByText('Peanuts And Bee Stings')).toBeVisible({ timeout: 30_000 });
    } finally {
      // The suite is serial on one emulator: a leaked write-back=full would
      // flip this question on (and contact-writing behaviour) for every spec
      // after this one.
      await deleteDocument('config/planningCenter');
      await context.close();
    }
  });

});

test.describe('pairing', () => {
  test('refuses a code nobody issued', async ({ page, signedInAs }) => {
    await signedInAs('core');
    await gotoReady(page, '/pair-kiosk');

    await page.getByLabel(/pairing code/i).fill('ZZZZZZ');
    await page.getByRole('button', { name: /approve this kiosk/i }).click();

    await expect(page.getByText(/no kiosk is showing that code/i)).toBeVisible();
  });
});
