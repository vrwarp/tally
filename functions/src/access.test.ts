/**
 * The door between "signed in to Google" and "allowed to use Tally".
 *
 * Every test here is about a decision that, if wrong, either locks a volunteer
 * out of a check-in they are running or lets a stranger read a roster of minors.
 * There is no Planning Center in any of them any more: who may sign in is
 * Tally's own record, because a Planning Center List is a saved query and
 * "these particular twelve adults" is not a query.
 */
import { describe, expect, it } from 'vitest';
import { Timestamp } from 'firebase-admin/firestore';
import type { Firestore } from 'firebase-admin/firestore';
import { isGoogleSignIn, provisionAccessForCaller, redeemLinkForCaller } from './access.js';
import { ChainAccessReader, partitionStudentHistory } from './eventAccess.js';
import { createLink, mintToken, refreshLink } from './invitations.js';
import { PATHS } from './firestore.js';
import { emailKey } from './pco/mapping.js';
import { FakeFirestore } from './testing/fakeFirestore.js';
import { holding } from './testing/people.js';
import { eventPlace, type MemberOf } from './generated/eventAccess.js';

const NOW = new Date('2026-03-06T19:00:00Z');

const CALLER = {
  uid: 'uid-miriam',
  email: 'miriam.achebe@example.org',
  displayName: 'Miriam Achebe',
};

const ADMIN_EMAIL = 'dana.ruiz@example.org';

/** An invitation to Church-wide from Dana, who is in `church()` and an admin. */
const FROM_DANA = { invitedBy: 'uid-dana', groups: ['church-wide'] };

function church(): FakeFirestore {
  const db = new FakeFirestore();
  db.seed(`${PATHS.users}/uid-dana`, { email: ADMIN_EMAIL, role: 'admin', active: true });
  return db;
}

function invitationPath(email: string): string {
  return `${PATHS.invitations}/${emailKey(email)}`;
}

function userPath(uid = CALLER.uid): string {
  return `${PATHS.users}/${uid}`;
}

/** Lands an admin's change right after the first read of a profile. */
function suspendAfterRead(
  db: FakeFirestore,
  path: string,
  change: Record<string, unknown>,
): void {
  const original = db.doc.bind(db);
  let landed = false;
  db.doc = (asked: string) => {
    const ref = original(asked);
    if (asked !== path) return ref;
    return {
      ...ref,
      get: async () => {
        const snapshot = await ref.get();
        if (!landed) {
          landed = true;
          db.seed(path, { ...db.get(path), ...change });
        }
        return snapshot;
      },
    };
  };
}

describe('isGoogleSignIn', () => {
  it('accepts a Google account', () => {
    expect(isGoogleSignIn({ email: 'a@b.org', firebase: { sign_in_provider: 'google.com' } })).toBe(
      true,
    );
  });

  it('refuses an email link, however verified the address is', () => {
    /*
     * A magic link really does prove the address, and it was accepted for that
     * reason. It is refused now for a different one: one way in is one way to
     * explain at a church door, one set of failure modes, and no mailbox left
     * signed in on a shared phone.
     */
    expect(
      isGoogleSignIn({
        email: 'a@b.org',
        email_verified: true,
        firebase: { sign_in_provider: 'emailLink' },
      }),
    ).toBe(false);
  });

  it('refuses a password account, verified or not', () => {
    expect(
      isGoogleSignIn({
        email: 'a@b.org',
        email_verified: true,
        firebase: { sign_in_provider: 'password' },
      }),
    ).toBe(false);
  });

  it('refuses a token with no address at all', () => {
    expect(isGoogleSignIn({ firebase: { sign_in_provider: 'google.com' } })).toBe(false);
  });
});

describe('provisionAccessForCaller', () => {
  it('refuses somebody nobody has invited', async () => {
    const db = church();
    const result = await provisionAccessForCaller(db, CALLER, NOW, []);

    expect(result.status).toBe('not-on-roster');
    expect(result.message).toContain(CALLER.email);
    // Nothing written: a stranger signing in must not leave a profile behind.
    expect(db.get(userPath())).toBeUndefined();
  });

  it('takes an invitation written by hand at its word, in whole', async () => {
    const db = church();
    db.seed(invitationPath(CALLER.email), {
      role: 'core',
      groups: ['church-wide'],
      invitedBy: 'typed in the console',
    });
    const result = await provisionAccessForCaller(db, CALLER, NOW, []);
    expect(result).toMatchObject({ status: 'granted', role: 'core', skippedGroups: [] });
  });

  it('grants access on an invitation and creates the profile', async () => {
    const db = church();
    db.seed(invitationPath(CALLER.email), { role: 'core', ...FROM_DANA });

    const result = await provisionAccessForCaller(db, CALLER, NOW, []);

    expect(result).toMatchObject({ status: 'granted', role: 'core' });
    expect(db.get(userPath())).toMatchObject({
      email: CALLER.email,
      role: 'core',
      active: true,
      displayName: 'Miriam Achebe',
    });
  });

  it('defaults to the least privilege when an invitation names no role', async () => {
    const db = church();
    db.seed(invitationPath(CALLER.email), {});

    const result = await provisionAccessForCaller(db, CALLER, NOW, []);
    expect(result.role).toBe('counselor');
  });

  it('provisions a viewer as a viewer, never as the counselor default', async () => {
    // The default is for a role nobody recognises. A viewer is recognised, and
    // reading it as a counselor would hand somebody who may only look the
    // right to check children in.
    const db = church();
    db.seed(invitationPath(CALLER.email), { role: 'viewer', ...FROM_DANA });

    const result = await provisionAccessForCaller(db, CALLER, NOW, []);

    expect(result).toMatchObject({ status: 'granted', role: 'viewer' });
    expect(db.get(userPath())?.role).toBe('viewer');
  });

  it('refuses a role the invitation made up', async () => {
    // An invitation is written by an admin through the app, but it is still a
    // database document; a `role: "superuser"` must not become anything.
    const db = church();
    db.seed(invitationPath(CALLER.email), { role: 'superuser', ...FROM_DANA });

    expect((await provisionAccessForCaller(db, CALLER, NOW, [])).role).toBe('counselor');
  });

  it('ignores the retired pause flag on an invitation written before it went', async () => {
    /*
     * `active` was a switch on the Team screen that could refuse a first
     * sign-in. It is gone — it did nothing for anybody who already had a
     * profile, which was most of the rows it appeared on — and a stale `false`
     * left on a document must not go on refusing people at a door no admin can
     * see any more. Withdrawing the invitation is how the no is said now.
     */
    const db = church();
    db.seed(invitationPath(CALLER.email), { role: 'counselor', active: false, ...FROM_DANA });

    const result = await provisionAccessForCaller(db, CALLER, NOW, []);

    expect(result).toMatchObject({ status: 'granted', role: 'counselor' });
    expect(db.get(userPath())).toMatchObject({ active: true });
  });

  it('matches the invitation however the address was typed', async () => {
    const db = church();
    db.seed(invitationPath('Miriam.Achebe@Example.ORG'), { role: 'core', ...FROM_DANA });

    const result = await provisionAccessForCaller(
      db,
      { ...CALLER, email: '  MIRIAM.ACHEBE@example.org ' },
      NOW,
      [],
    );

    expect(result.status).toBe('granted');
    expect(db.get(userPath())?.email).toBe(CALLER.email);
  });

  describe('one mailbox, one key', () => {
    /*
     * Gmail ignores dots in the local part, treats `+tag` as an alias, and
     * answers to googlemail.com. Google's token carries the address as the
     * account registered it, so an invitation typed `josmith` used to fail the
     * `jo.smith` signing in on Sunday. Every other domain keeps its dots: a
     * rule that merged them on a Workspace domain would merge two real staff.
     */
    const GMAIL_CALLER = { ...CALLER, email: 'jo.smith@gmail.com' };

    it('matches a dotted Gmail sign-in to an invitation typed without dots', async () => {
      const db = church();
      db.seed(invitationPath('josmith@gmail.com'), { role: 'core', ...FROM_DANA });

      const result = await provisionAccessForCaller(db, GMAIL_CALLER, NOW, []);

      expect(result).toMatchObject({ status: 'granted', role: 'core' });
      // The profile carries the address the token did, not the one typed.
      expect(db.get(userPath())?.email).toBe('jo.smith@gmail.com');
    });

    it('matches a googlemail.com sign-in to a gmail.com invitation', async () => {
      const db = church();
      db.seed(invitationPath('josmith@gmail.com'), { role: 'counselor', ...FROM_DANA });

      const result = await provisionAccessForCaller(
        db,
        { ...CALLER, email: 'Jo.Smith+tally@googlemail.com' },
        NOW,
        [],
      );

      expect(result.status).toBe('granted');
    });

    it('does not match a Workspace address with dots to one without', async () => {
      const db = church();
      db.seed(invitationPath('josmith@church.org'), { role: 'core', ...FROM_DANA });

      const result = await provisionAccessForCaller(
        db,
        { ...CALLER, email: 'jo.smith@church.org' },
        NOW,
        [],
      );

      expect(result.status).toBe('not-on-roster');
      expect(db.get(userPath())).toBeUndefined();
    });

    it('finds an invitation written under the exact key, and moves it to the canonical one', async () => {
      // Written by the app before dots stopped counting: lowercased, dots to
      // commas, nothing else. It has to keep working, and it has to stop being
      // a second document the pending list would show beside the real one.
      const db = church();
      const legacyPath = `${PATHS.invitations}/jo,smith@gmail,com`;
      const written = { email: 'jo.smith@gmail.com', role: 'core', ...FROM_DANA };
      db.seed(legacyPath, written);

      const result = await provisionAccessForCaller(db, GMAIL_CALLER, NOW, []);

      expect(result).toMatchObject({ status: 'granted', role: 'core' });
      // The same invitation, under the canonical id — plus the stamp every
      // redemption leaves, which is what the pending list reads back as
      // "arrived this week".
      expect(db.get(`${PATHS.invitations}/josmith@gmail,com`)).toMatchObject(written);
      expect(db.get(`${PATHS.invitations}/josmith@gmail,com`)).toMatchObject({
        redeemedBy: GMAIL_CALLER.uid,
      });
      expect(db.get(legacyPath)).toBeUndefined();
    });

    it('reads the canonical invitation when both spellings exist', async () => {
      const db = church();
      db.seed(invitationPath('josmith@gmail.com'), { role: 'core', ...FROM_DANA });
      db.seed(`${PATHS.invitations}/jo,smith@gmail,com`, { role: 'counselor', ...FROM_DANA });

      const result = await provisionAccessForCaller(db, GMAIL_CALLER, NOW, []);

      expect(result.role).toBe('core');
      // The canonical one is stamped as redeemed; the legacy one is left where
      // it lies rather than moved onto it, which is what would merge two
      // invitations that disagree.
      expect(db.writtenPaths(PATHS.invitations)).toEqual([
        `${PATHS.invitations}/josmith@gmail,com`,
      ]);
    });

    it('does not move a non-Gmail invitation, whose two keys are the same', async () => {
      const db = church();
      db.seed(invitationPath(CALLER.email), { role: 'core', ...FROM_DANA });

      await provisionAccessForCaller(db, CALLER, NOW, []);

      // One write, and it is the redemption stamp rather than a move.
      expect(db.writtenPaths(PATHS.invitations)).toEqual([invitationPath(CALLER.email)]);
    });

    it('pins a Gmail admin however the variable spelled it', async () => {
      const db = church();
      const result = await provisionAccessForCaller(db, GMAIL_CALLER, NOW, ['josmith@gmail.com']);

      expect(result.role).toBe('admin');
    });
  });

  describe('the seeded admin', () => {
    it('is an admin without an invitation, because nobody could have sent one', async () => {
      // The bootstrap: on a fresh install there is no admin to grant the first
      // admin anything, and this is what breaks that circle.
      const db = church();
      const result = await provisionAccessForCaller(
        db,
        { ...CALLER, email: ADMIN_EMAIL },
        NOW,
        [ADMIN_EMAIL],
      );

      expect(result).toMatchObject({ status: 'granted', role: 'admin' });
      expect(db.get(userPath())).toMatchObject({ role: 'admin', active: true });
    });

    it('is an admin again even after somebody demoted them in the app', async () => {
      const db = church();
      db.seed(userPath(), { email: ADMIN_EMAIL, role: 'counselor', active: true });

      const result = await provisionAccessForCaller(
        db,
        { ...CALLER, email: ADMIN_EMAIL },
        NOW,
        [ADMIN_EMAIL],
      );

      expect(result.role).toBe('admin');
      expect(db.get(userPath())?.role).toBe('admin');
    });

    it('gets back in even after being deactivated, which is the whole point', async () => {
      /*
       * Deactivating the last admin is exactly the accident the standing grant
       * exists for. Honouring `active: false` here would mean the break-glass
       * breaks along with everything else.
       */
      const db = church();
      db.seed(userPath(), { email: ADMIN_EMAIL, role: 'admin', active: false });

      const result = await provisionAccessForCaller(
        db,
        { ...CALLER, email: ADMIN_EMAIL },
        NOW,
        [ADMIN_EMAIL],
      );

      expect(result.status).toBe('granted');
      expect(db.get(userPath())?.active).toBe(true);
    });

    it('is matched case-insensitively, the way an env var gets typed', async () => {
      const db = church();
      const result = await provisionAccessForCaller(
        db,
        { ...CALLER, email: 'Dana.Ruiz@Example.org' },
        NOW,
        [ADMIN_EMAIL],
      );

      expect(result.role).toBe('admin');
    });

    it('does not make everybody else an admin', async () => {
      const db = church();
      db.seed(invitationPath(CALLER.email), { role: 'counselor', ...FROM_DANA });

      const result = await provisionAccessForCaller(db, CALLER, NOW, [ADMIN_EMAIL]);
      expect(result.role).toBe('counselor');
    });
  });

  describe('somebody who has signed in before', () => {
    it('keeps the role an admin gave them, over the invitation they arrived on', async () => {
      const db = church();
      db.seed(invitationPath(CALLER.email), { role: 'counselor', ...FROM_DANA });
      db.seed(userPath(), { email: CALLER.email, role: 'core', active: true });

      const result = await provisionAccessForCaller(db, CALLER, NOW, []);

      expect(result.role).toBe('core');
      expect(db.get(userPath())?.role).toBe('core');
    });

    it('stays a viewer on every sign-in after the first', async () => {
      const db = church();
      db.seed(userPath(), { email: CALLER.email, role: 'viewer', active: true });

      const result = await provisionAccessForCaller(db, CALLER, NOW, []);

      expect(result.role).toBe('viewer');
      expect(db.get(userPath())?.role).toBe('viewer');
    });

    it('is refused once an admin deactivates them', async () => {
      const db = church();
      db.seed(userPath(), { email: CALLER.email, role: 'core', active: false });

      const result = await provisionAccessForCaller(db, CALLER, NOW, []);

      expect(result.status).toBe('inactive');
      expect(db.get(userPath())?.active).toBe(false);
    });

    it('gets in on their profile even after the invitation is gone', async () => {
      // Invitations are how somebody arrives, not what keeps them here. Tidying
      // the invitation list must not throw the team out of the app.
      const db = church();
      db.seed(userPath(), { email: CALLER.email, role: 'counselor', active: true });

      expect((await provisionAccessForCaller(db, CALLER, NOW, [])).status).toBe('granted');
    });

    it('does not undo a suspension that lands while the sign-in is running', async () => {
      // The app asks on every open. An admin suspending and demoting somebody
      // between this call's read and its write must win.
      const db = church();
      db.seed(userPath(), { email: CALLER.email, role: 'admin', active: true });
      suspendAfterRead(db, userPath(), { role: 'counselor', active: false, ...FROM_DANA });

      await provisionAccessForCaller(db, CALLER, NOW, []);

      expect(db.get(userPath())).toMatchObject({ role: 'counselor', active: false, ...FROM_DANA });
    });

    it('does not reset "member since"', async () => {
      const joined = Timestamp.fromDate(new Date('2025-09-01T00:00:00Z'));
      const db = church();
      db.seed(userPath(), { email: CALLER.email, role: 'core', active: true, createdAt: joined });

      await provisionAccessForCaller(db, CALLER, NOW, []);
      expect(db.get(userPath())?.createdAt).toBe(joined);
    });

    it('leaves a field the sign-in has no opinion about alone', async () => {
      // The write merges, so anything another screen set survives a sign-in.
      const db = church();
      db.seed(userPath(), {
        email: CALLER.email,
        role: 'core',
        active: true,
        pcoPersonId: '9100003',
      });

      await provisionAccessForCaller(db, CALLER, NOW, []);
      expect(db.get(userPath())?.pcoPersonId).toBe('9100003');
    });

    it('keeps the name it already had when the token carries none', async () => {
      const db = church();
      db.seed(userPath(), {
        email: CALLER.email,
        role: 'core',
        active: true,
        displayName: 'Miriam A.',
      });

      await provisionAccessForCaller(db, { ...CALLER, displayName: null }, NOW, []);
      expect(db.get(userPath())?.displayName).toBe('Miriam A.');
    });
  });
});

/* -------------------------------------------------------------------------- */
/* What an invitation is for, and what it did                                  */
/* -------------------------------------------------------------------------- */

const JO = { uid: 'uid-jo', email: 'jo.smith84@gmail.com', displayName: 'Jo Smith' };

const SCHOOL = eventPlace('sunday-school');

/** Miriam, who leads Sunday School, having invited somebody to it. */
function ministry(): FakeFirestore {
  const db = new FakeFirestore();
  db.seed(userPath('uid-miriam'), {
    email: 'miriam.achebe@example.org',
    displayName: 'Miriam Achebe',
    ...holding('core', SCHOOL),
    active: true,
  });
  db.seed('eventSeries/sunday-school', { title: 'Sunday School' });
  return db;
}

/** What somebody is on Sunday School itself. */
function onSchool(db: FakeFirestore, uid = 'uid-jo'): string | undefined {
  const held = db.get(userPath(uid))?.memberOf as MemberOf | undefined;
  return (['core', 'counselor', 'viewer'] as const).find((role) => held?.[role].includes(SCHOOL));
}

describe('an invitation that says what it is for', () => {
  it('puts a new member on it, and says so in titles the grant screen can print', async () => {
    const db = ministry();
    db.seed(invitationPath(JO.email), {
      email: JO.email,
      role: 'counselor',
      invitedBy: 'uid-miriam',
      gatherings: ['sunday-school'],
    });

    const result = await provisionAccessForCaller(db, JO, NOW, []);

    expect(result.status).toBe('granted');
    expect(result.placed).toEqual([{ title: 'Sunday School', oneOffAt: null }]);
    expect(result.skipped).toEqual([]);
    expect(onSchool(db)).toBe('counselor');
  });

  it('stamps the invitation with who arrived, so the inviter meets the name rather than hunting it', async () => {
    const db = ministry();
    db.seed(invitationPath(JO.email), {
      email: JO.email,
      role: 'counselor',
      invitedBy: 'uid-miriam',
      gatherings: ['sunday-school'],
    });

    await provisionAccessForCaller(db, JO, NOW, []);

    expect(db.get(invitationPath(JO.email))).toMatchObject({
      resolvedAt: Timestamp.fromDate(NOW),
      redeemedBy: 'uid-jo',
      redeemedEmail: JO.email,
      redeemedName: 'Jo Smith',
      placed: ['sunday-school'],
      skipped: [],
    });
  });

  it('reports the skip rather than swallowing it, when the inviter is no longer on the gathering', async () => {
    const db = ministry();
    await db.doc(userPath('uid-miriam')).update(holding('core', 'SomeOtherCrew'));
    db.seed(invitationPath(JO.email), {
      email: JO.email,
      role: 'counselor',
      invitedBy: 'uid-miriam',
      gatherings: ['sunday-school'],
    });

    const result = await provisionAccessForCaller(db, JO, NOW, []);

    expect(result.status).toBe('granted');
    expect(result.placed).toEqual([]);
    expect(result.skipped).toEqual([{ title: 'Sunday School', oneOffAt: null }]);
    // And it stays on the record, because somebody has to receive it.
    expect(db.get(invitationPath(JO.email))!.skipped).toEqual(['sunday-school']);
  });

  it('finishes the invitation on the next try when putting them on it failed', async () => {
    const db = ministry();
    db.seed(invitationPath(JO.email), {
      email: JO.email,
      role: 'counselor',
      invitedBy: 'uid-miriam',
      gatherings: ['sunday-school'],
    });
    // The profile and the stamp on the invitation are one transaction.
    const original = db.runTransaction.bind(db);
    db.runTransaction = () => Promise.reject(new Error('UNAVAILABLE'));

    await expect(provisionAccessForCaller(db, JO, NOW, [])).rejects.toThrow('UNAVAILABLE');
    db.runTransaction = original;
    const result = await provisionAccessForCaller(db, JO, NOW, []);

    expect(result.placed).toEqual([{ title: 'Sunday School', oneOffAt: null }]);
    expect(onSchool(db)).toBe('counselor');
    expect(db.get(invitationPath(JO.email))!.placed).toEqual(['sunday-school']);
  });

  it('says nothing about gatherings on an invitation that named none', async () => {
    const db = ministry();
    db.seed(invitationPath(JO.email), { email: JO.email, role: 'counselor', invitedBy: 'uid-miriam' });

    const result = await provisionAccessForCaller(db, JO, NOW, []);
    expect(result.placed).toEqual([]);
    expect(result.skipped).toEqual([]);
  });
});

describe('an invitation by address, and what became of its writer', () => {
  function invitedAs(
    role: string,
    inviter: Record<string, unknown>,
    row: Record<string, unknown> = {},
  ): FakeFirestore {
    const db = ministry();
    db.seed(userPath('uid-ada'), { email: 'ada@example.org', ...inviter });
    db.seed(userPath('uid-ruth'), { email: 'ruth@example.org', role: 'admin', active: true });
    db.seed(invitationPath(JO.email), {
      email: JO.email,
      role,
      invitedBy: 'uid-ada',
      groups: ['church-wide'],
      ...row,
    });
    return db;
  }
  const join = (db: FakeFirestore) => provisionAccessForCaller(db, JO, NOW, []);

  it.each(['viewer', 'counselor', 'core', 'admin'])(
    'lets nobody in as %s once the writer has been suspended, until they are back',
    async (role) => {
      const db = invitedAs(role, { role: 'admin', active: false });

      expect(await join(db)).toMatchObject({ status: 'not-on-roster', role: null });
      expect(db.get(userPath('uid-jo'))).toBeUndefined();

      db.seed(userPath('uid-ada'), { email: 'ada@example.org', role: 'admin', active: true });
      expect(await join(db)).toMatchObject({ status: 'granted', role });
    },
  );

  it('stands on whoever invited the address last, and the profile names them both', async () => {
    const db = invitedAs('core', { role: 'core', active: false }, { sentBy: 'uid-ruth' });

    expect(await join(db)).toMatchObject({ status: 'granted', role: 'core' });
    expect(db.get(userPath('uid-jo'))).toMatchObject({
      invitedBy: 'uid-ada',
      extendedBy: 'uid-ruth',
    });
  });

  it('stops with an admin who raised somebody else’s invitation', async () => {
    // The way back in: Marcus makes Ruth's counselor invitation an admin's,
    // and Ruth, whose name is still on it, is not the one suspended.
    const db = invitedAs('admin', { role: 'admin', active: false }, {
      invitedBy: 'uid-ruth',
      sentBy: 'uid-ada',
    });

    expect((await join(db)).status).toBe('not-on-roster');
  });

  it('makes nobody an admin once whoever offered it is not one', async () => {
    const ada = { ...holding('counselor'), active: true };
    const db = invitedAs('admin', ada, { sentBy: 'uid-ada' });

    // And what they do get is no more than Ada holds.
    expect((await join(db)).role).toBe('counselor');
  });


  it('goes on being the record of somebody who had already arrived on it', async () => {
    // Under a new account now, the inviter having left in between.
    const db = invitedAs(
      'admin',
      { role: 'admin', active: false },
      { resolvedAt: Timestamp.fromDate(new Date('2026-01-01T00:00:00Z')) },
    );

    expect((await join(db)).status).toBe('granted');
  });
});

describe('a new account for a mailbox that was here before', () => {
  // Deleting your own Firebase account and signing in again is a new uid with
  // no profile, while the invitation it first arrived on is still there.
  function returning(profile: Record<string, unknown>): FakeFirestore {
    const db = ministry();
    db.seed(invitationPath(JO.email), {
      email: JO.email,
      role: 'admin',
      invitedBy: 'uid-miriam',
      gatherings: ['sunday-school'],
      resolvedAt: Timestamp.fromDate(new Date('2026-01-01T00:00:00Z')),
      redeemedBy: 'uid-jo-before',
    });
    db.seed(userPath('uid-jo-before'), {
      email: 'josmith84@gmail.com',
      lastSeenAt: Timestamp.fromDate(new Date('2026-03-01T00:00:00Z')),
      ...profile,
    });
    return db;
  }

  it('is not a way back in for somebody suspended', async () => {
    const db = returning({ role: 'admin', active: false });

    expect((await provisionAccessForCaller(db, JO, NOW, [])).status).toBe('inactive');
    expect(db.get(userPath('uid-jo'))).toBeUndefined();

    const { token, id } = await createLink(db, {
      invitedBy: 'uid-miriam',
      label: 'Jo',
      gatherings: [],
      life: 'link',
      now: NOW,
    });
    expect((await redeemLinkForCaller(db, JO, token, NOW, [])).status).toBe('inactive');
    expect(db.get(userPath('uid-jo'))).toBeUndefined();
    expect(db.get(`invitations/${id}`)!.resolvedAt).toBeUndefined();
  });

  it('does not restore a role or a gathering an admin has since taken away', async () => {
    const db = returning({ ...holding('counselor', 'NurseryCrew1'), active: true });

    const result = await provisionAccessForCaller(db, JO, NOW, []);

    expect(result).toMatchObject({ status: 'granted', role: 'counselor' });
    expect(result).not.toHaveProperty('placed');
    expect(onSchool(db)).toBeUndefined();
    expect(db.get(userPath('uid-jo'))).toMatchObject(holding('counselor', 'NurseryCrew1'));
  });

  it('does not let a link restore a role an admin has since taken away', async () => {
    const db = returning({ ...holding('viewer'), active: true });
    const { token } = await createLink(db, {
      invitedBy: 'uid-miriam',
      label: 'Jo',
      gatherings: [],
      life: 'link',
      now: NOW,
    });

    expect((await redeemLinkForCaller(db, JO, token, NOW, [])).role).toBe('viewer');
    expect(db.get(userPath('uid-jo'))).toMatchObject({ role: 'viewer' });
  });

  it('puts them back on a gathering the earlier account is still on', async () => {
    const db = returning({ ...holding('counselor', SCHOOL), active: true });

    await provisionAccessForCaller(db, JO, NOW, []);

    expect(onSchool(db)).toBe('counselor');
  });

  it('listens to the account used last, not a suspended leftover', async () => {
    const db = returning({ role: 'counselor', active: true });
    db.seed(userPath('uid-jo-first'), {
      email: JO.email,
      role: 'counselor',
      active: false,
      lastSeenAt: Timestamp.fromDate(new Date('2025-03-01T00:00:00Z')),
    });

    expect((await provisionAccessForCaller(db, JO, NOW, [])).status).toBe('granted');
  });
});

describe('redeemLinkForCaller', () => {
  async function linkFor(db: FakeFirestore, gatherings: string[] = ['sunday-school']) {
    return createLink(db, {
      invitedBy: 'uid-miriam',
      label: 'Jo, nursery',
      gatherings,
      life: 'link',
      now: NOW,
    });
  }

  it('grants counselor, places, and spends the link once', async () => {
    const db = ministry();
    const { token, id } = await linkFor(db);

    const result = await redeemLinkForCaller(db, JO, token, NOW, []);

    expect(result).toMatchObject({ status: 'granted', role: 'counselor', linkStatus: 'ok' });
    expect(result.placed).toEqual([{ title: 'Sunday School', oneOffAt: null }]);
    expect(db.get(userPath('uid-jo'))).toMatchObject({ role: 'counselor', active: true });
    expect(db.get(`invitations/${id}`)!.redeemedEmail).toBe(JO.email);

    // A second person following the same link finds it spent, which is the
    // whole of "single-use" — a link that works twice is a password.
    const again = await redeemLinkForCaller(
      db,
      { uid: 'uid-sam', email: 'sam@example.org', displayName: 'Sam' },
      token,
      NOW,
      [],
    );
    expect(again.linkStatus).toBe('spent');
    expect(db.get(userPath('uid-sam'))).toBeUndefined();
  });

  it('refuses an expired link, and a token that opens nothing at all', async () => {
    const db = ministry();
    const { token } = await createLink(db, {
      invitedBy: 'uid-miriam',
      label: 'Jo at the door',
      gatherings: [],
      life: 'qr',
      now: NOW,
    });

    const late = new Date(NOW.getTime() + 3_600_000);
    expect((await redeemLinkForCaller(db, JO, token, late, [])).linkStatus).toBe('expired');
    expect((await redeemLinkForCaller(db, JO, mintToken(), NOW, [])).linkStatus).toBe('not-found');
    expect((await redeemLinkForCaller(db, JO, 'a/b', NOW, [])).linkStatus).toBe('not-found');
    expect(db.get(userPath('uid-jo'))).toBeUndefined();
  });

  it('leaves a member who follows a link where they were, and still puts them on the gathering', async () => {
    // "Miriam sent me a link for Sunday School" is a counselor being added to a
    // gathering. A link grants counselor; it does not demote an admin who
    // followed one.
    const db = ministry();
    db.seed(userPath('uid-jo'), {
      email: JO.email,
      role: 'admin',
      active: true,
      createdAt: Timestamp.fromDate(new Date('2025-01-01T00:00:00Z')),
    });
    const { token } = await linkFor(db);

    const result = await redeemLinkForCaller(db, JO, token, NOW, []);

    expect(result).toMatchObject({ status: 'granted', role: 'admin' });
    expect(result.placed).toEqual([{ title: 'Sunday School', oneOffAt: null }]);
    expect(onSchool(db)).toBe('counselor');
  });

  it('grants the role an admin minted the link for', async () => {
    const db = ministry();
    db.seed(userPath('uid-ada'), { email: 'ada@example.org', role: 'admin', active: true });
    const { token } = await createLink(db, {
      invitedBy: 'uid-ada',
      label: 'Jo, new coordinator',
      gatherings: [],
      groups: ['church-wide'],
      life: 'link',
      now: NOW,
      role: 'core',
    });

    const result = await redeemLinkForCaller(db, JO, token, NOW, []);

    expect(result).toMatchObject({ status: 'granted', role: 'core' });
    expect(db.get(userPath('uid-jo'))).toMatchObject({ role: 'core', active: true });
  });

  it('makes nobody an admin from a link whose maker is no longer one', async () => {
    // Handing out access you no longer hold is how a link becomes an
    // escalation, so the rank is re-checked at redemption, not trusted.
    const db = ministry();
    db.seed(userPath('uid-ada'), {
      email: 'ada@example.org',
      ...holding('counselor'),
      active: true,
    });
    const { token } = await createLink(db, {
      invitedBy: 'uid-ada',
      label: 'Jo',
      gatherings: [],
      groups: ['church-wide'],
      life: 'link',
      now: NOW,
      role: 'admin',
    });

    const result = await redeemLinkForCaller(db, JO, token, NOW, []);

    expect(result).toMatchObject({ status: 'granted', role: 'counselor' });
    expect(db.get(userPath('uid-jo'))).toMatchObject({ role: 'counselor' });
  });

  it('keeps a viewer link a viewer link when its maker is no longer an admin', async () => {
    const db = ministry();
    db.seed(userPath('uid-ada'), {
      email: 'ada@example.org',
      ...holding('counselor'),
      active: true,
    });
    const { token } = await createLink(db, {
      invitedBy: 'uid-ada',
      label: 'Jo',
      gatherings: [],
      groups: ['church-wide'],
      life: 'link',
      now: NOW,
      role: 'viewer',
    });

    const result = await redeemLinkForCaller(db, JO, token, NOW, []);

    expect(result).toMatchObject({ status: 'granted', role: 'viewer' });
  });

  it('makes no existing member an admin, whoever made the link', async () => {
    const db = ministry();
    db.seed(userPath('uid-ada'), { email: 'ada@example.org', role: 'admin', active: true });
    db.seed(userPath('uid-jo'), { email: JO.email, ...holding('counselor'), active: true });
    const { token } = await createLink(db, {
      invitedBy: 'uid-ada',
      label: 'Jo',
      gatherings: [],
      groups: ['church-wide'],
      life: 'link',
      now: NOW,
      role: 'admin',
    });

    const result = await redeemLinkForCaller(db, JO, token, NOW, []);

    // It still adds to what they hold: the role, in the place it names.
    expect(result).toMatchObject({ status: 'granted', role: 'core' });
  });

  it('refuses a suspended account, so a link is not a way back in', async () => {
    const db = ministry();
    db.seed(userPath('uid-jo'), { email: JO.email, role: 'counselor', active: false });
    const { token, id } = await linkFor(db);

    const result = await redeemLinkForCaller(db, JO, token, NOW, []);

    expect(result.status).toBe('inactive');
    // And the link is not burnt by the attempt: whoever it was for can use it.
    expect(db.get(`invitations/${id}`)!.resolvedAt).toBeUndefined();
  });

  it('lets nobody in on a link whose maker has been suspended, and does not spend it', async () => {
    const db = ministry();
    const { token, id } = await linkFor(db);
    await db.doc(userPath('uid-miriam')).update({ active: false });

    expect(await redeemLinkForCaller(db, JO, token, NOW, [])).toMatchObject({
      status: 'not-on-roster',
      role: null,
      linkStatus: 'stopped',
    });
    expect(db.get(userPath('uid-jo'))).toBeUndefined();
    expect(db.get(`invitations/${id}`)!.resolvedAt).toBeUndefined();

    // Undone, or given back later: the text Jo was sent works again.
    await db.doc(userPath('uid-miriam')).update({ active: true });
    expect((await redeemLinkForCaller(db, JO, token, NOW, [])).status).toBe('granted');
  });

  it('is no way back in for the person who made it, on another of their accounts', async () => {
    const db = ministry();
    const { token } = await linkFor(db);
    await db.doc(userPath('uid-miriam')).update({ active: false });

    const another = { uid: 'uid-m2', email: 'miriam.at.home@gmail.com', displayName: 'Miriam' };
    expect((await redeemLinkForCaller(db, another, token, NOW, [])).status).toBe('not-on-roster');
    expect(db.get(userPath('uid-m2'))).toBeUndefined();
  });

  it('goes by the admin who extended a link, not by whoever first made it', async () => {
    const db = ministry();
    db.seed(userPath('uid-ruth'), { email: 'ruth@example.org', role: 'admin', active: true });
    const first = await linkFor(db);
    await db.doc(userPath('uid-miriam')).update({ active: false });
    const extended = await refreshLink(db, {
      id: first.id,
      mintedBy: 'uid-ruth',
      life: 'link',
      now: NOW,
    });

    const result = await redeemLinkForCaller(db, JO, extended!.token, NOW, []);

    // Miriam can put nobody on Sunday School now. Ruth can, and Ruth pressed
    // Extend.
    expect(result.placed).toEqual([{ title: 'Sunday School', oneOffAt: null }]);
    expect(onSchool(db)).toBe('counselor');
    // And Jo's own record names both: Miriam's access had ended by then.
    expect(db.get(userPath('uid-jo'))).toMatchObject({
      invitedBy: 'uid-miriam',
      extendedBy: 'uid-ruth',
    });
  });

  it('grants the role an admin has vouched for since, where its first maker no longer could', async () => {
    const db = ministry();
    db.seed(userPath('uid-ada'), { email: 'ada@example.org', role: 'admin', active: true });
    db.seed(userPath('uid-ruth'), { email: 'ruth@example.org', role: 'admin', active: true });
    const adas = await createLink(db, {
      invitedBy: 'uid-ada',
      label: 'Jo, new coordinator',
      gatherings: [],
      groups: ['church-wide'],
      life: 'link',
      now: NOW,
      role: 'core',
    });
    await db.doc(userPath('uid-ada')).update(holding('counselor'));
    const extend = (id: string, mintedBy: string) =>
      refreshLink(db, { id, mintedBy, life: 'link', now: NOW });

    // Extended by Ada again, it grants what Ada may grant now, and no more.
    const again = await extend(adas.id, 'uid-ada');
    expect(await grants(db, again!.token)).toBe('counselor');

    const ruths = await extend(again!.id, 'uid-ruth');
    expect(await grants(db, ruths!.token)).toBe('core');
  });

  /** What a link would make somebody new, asked without spending it for real. */
  async function grants(db: FakeFirestore, token: string) {
    const copy = new FakeFirestore();
    for (const [path, data] of db.data) copy.seed(path, data);
    return (await redeemLinkForCaller(copy, JO, token, NOW, [])).role;
  }

  it('still provisions a seeded admin as an admin', async () => {
    const db = ministry();
    const { token } = await linkFor(db, []);

    const result = await redeemLinkForCaller(db, JO, token, NOW, ['josmith84@gmail.com']);

    expect(result).toMatchObject({ status: 'granted', role: 'admin' });
  });
});

describe('who let somebody in, stamped once', () => {
  it('records the inviter on the sign-in that admitted them', async () => {
    const db = ministry();
    db.seed(invitationPath(JO.email), {
      email: JO.email,
      role: 'counselor',
      invitedBy: 'uid-miriam',
    });

    await provisionAccessForCaller(db, JO, NOW, []);

    expect(db.get(userPath('uid-jo'))).toMatchObject({ invitedBy: 'uid-miriam' });
  });

  it('records the deployment for a pinned address, whom nobody could have invited', async () => {
    const db = new FakeFirestore();
    await provisionAccessForCaller(db, { ...CALLER, email: ADMIN_EMAIL }, NOW, [ADMIN_EMAIL]);

    expect(db.get(userPath())).toMatchObject({ invitedBy: 'deployment' });
  });

  it('never re-decides it: a later sign-in leaves the stamp alone', async () => {
    // A fact about a moment. Re-deciding it every time would let a withdrawn
    // invitation quietly rewrite how somebody arrived.
    const db = ministry();
    db.seed(userPath('uid-jo'), {
      email: JO.email,
      role: 'counselor',
      active: true,
      invitedBy: 'uid-dana',
      createdAt: Timestamp.fromDate(new Date('2025-01-01T00:00:00Z')),
    });
    const { token } = await createLink(db, {
      invitedBy: 'uid-miriam',
      label: 'Jo',
      gatherings: [],
      life: 'link',
      now: NOW,
    });

    await redeemLinkForCaller(db, JO, token, NOW, []);

    expect(db.get(userPath('uid-jo'))).toMatchObject({ invitedBy: 'uid-dana' });
    expect(db.get(userPath('uid-jo'))).not.toHaveProperty('extendedBy');
  });

  it('does not name the maker of a link a long-standing member followed', async () => {
    const db = ministry();
    db.seed(userPath('uid-jo'), { email: JO.email, ...holding('counselor'), active: true });
    const { token } = await createLink(db, {
      invitedBy: 'uid-miriam',
      label: 'Jo',
      gatherings: ['sunday-school'],
      life: 'link',
      now: NOW,
    });

    await redeemLinkForCaller(db, JO, token, NOW, []);

    expect(db.get(userPath('uid-jo'))).not.toHaveProperty('invitedBy');
  });

  it('leaves it absent for somebody who was already here, rather than guessing', async () => {
    const db = new FakeFirestore();
    db.seed(userPath(), { email: CALLER.email, role: 'core', active: true });

    await provisionAccessForCaller(db, CALLER, NOW, []);

    expect(db.get(userPath())).not.toHaveProperty('invitedBy');
  });
});

/* -------------------------------------------------------------------------- */
/* Reading the fence: how many times, and what a history call does with it      */
/* -------------------------------------------------------------------------- */

/**
 * The narrowest thing `ChainAccessReader` will take.
 *
 * It holds the full Admin SDK handle rather than the `FirestoreLike` the rest
 * of the suite fakes, because the callables that build it need `collectionGroup`
 * and `getAll`. All it asks of that handle is `doc(path).get()`, so this is a
 * stub of exactly that, recording every path it is asked for — the recording is
 * the point, because what these tests pin is the *number* of reads.
 */
function accessStore(documents: Record<string, Record<string, unknown>>): {
  firestore: Firestore;
  reads: string[];
} {
  const reads: string[] = [];
  const firestore = {
    doc: (path: string) => ({
      get: async () => {
        reads.push(path);
        const stored = documents[path];
        return { exists: stored !== undefined, data: () => stored };
      },
    }),
  } as unknown as Firestore;

  return { firestore, reads };
}

describe('ChainAccessReader', () => {
  it('reads each chain once however many callers ask at once', async () => {
    /*
     * The memo holds the promise, not the answer, so the second ask for a chain
     * still in flight joins the first rather than starting a second read. That
     * is what lets `getStudentAttendance` hand a year of nights to `partition`
     * without paying for the same `eventAccess` document a hundred times, and
     * it only holds under concurrency — a memo of resolved values would miss
     * every overlap and read once per ask.
     */
    const { firestore, reads } = accessStore({
      'eventAccess/friday': { groups: ['volunteers'] },
      'users/uid-miriam': holding('counselor', 'volunteers'),
    });
    const reader = new ChainAccessReader(firestore, 'uid-miriam', false);

    const [split] = await Promise.all([
      reader.partition(['sunday-school', 'friday', 'sunday-school']),
      reader.canWork('sunday-school'),
      reader.canWork('friday'),
    ]);

    expect([...reads].sort()).toEqual([
      'eventAccess/friday',
      'eventAccess/sunday-school',
      'users/uid-miriam',
    ]);
    // Sunday School has no document at all: nobody but Church-wide is on it.
    expect([...split.allowed]).toEqual(['friday']);
    expect([...split.denied]).toEqual(['sunday-school']);
  });

  it('answers an admin without reading anything', async () => {
    // The break-glass pass is decided on the role alone, which is exactly what
    // lets the history callable skip resolving its events for an admin.
    const { firestore, reads } = accessStore({});
    const reader = new ChainAccessReader(firestore, 'uid-dana', true);

    expect(await reader.canWork('sunday-school')).toBe(true);
    expect(await reader.partition(['sunday-school', 'friday'])).toMatchObject({
      denied: new Set(),
    });
    expect(reads).toEqual([]);
  });
});

describe('partitionStudentHistory', () => {
  const chains = new Map([
    ['sunday-2026-03-01', 'sunday-school'],
    ['sunday-2026-03-08', 'sunday-school'],
    ['friday-2026-03-06', 'friday-night'],
    ['camp-2026-02-14', 'camp'],
  ]);

  it('keeps the nights in the order the records arrived, once each', () => {
    // The query is newest first and there is one record per student per night,
    // so the repeats here are the same night seen twice — a second record for
    // the same event must not draw the night twice on the profile.
    const result = partitionStudentHistory(
      [
        'sunday-2026-03-08',
        'friday-2026-03-06',
        'sunday-2026-03-08',
        'sunday-2026-03-01',
        'friday-2026-03-06',
      ],
      chains,
      new Set(['sunday-school', 'friday-night']),
    );

    expect(result.eventIds).toEqual([
      'sunday-2026-03-08',
      'friday-2026-03-06',
      'sunday-2026-03-01',
    ]);
    expect(result.withheld).toEqual([]);
  });

  it('names each withheld chain once, and none of the nights on it', () => {
    const result = partitionStudentHistory(
      ['camp-2026-02-14', 'sunday-2026-03-08', 'camp-2026-02-14', 'friday-2026-03-06'],
      chains,
      new Set(['sunday-school']),
    );

    expect(result.eventIds).toEqual(['sunday-2026-03-08']);
    // The chain, not the event id: the profile shows "a night you cannot see"
    // per gathering, and the client only ever asks whether a chain is in here.
    expect(result.withheld).toEqual(['camp', 'friday-night']);
  });

  it('withholds a night whose event resolved to nothing, rather than showing it', () => {
    /*
     * A record pointing at an event document that is gone falls back to the
     * event id standing for its own chain, which is what the callable does for
     * a one-off with no series. Nobody is ever granted such a chain, so the
     * night is withheld — the failure mode worth having, as against a gap in
     * the map quietly reading as "allowed".
     */
    const result = partitionStudentHistory(
      ['deleted-night', 'sunday-2026-03-01'],
      chains,
      new Set(['sunday-school']),
    );

    expect(result.eventIds).toEqual(['sunday-2026-03-01']);
    expect(result.withheld).toEqual(['deleted-night']);
  });

  it('says nothing at all for a student with no records', () => {
    expect(partitionStudentHistory([], chains, new Set())).toEqual({
      eventIds: [],
      withheld: [],
    });
  });
});
