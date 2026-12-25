/**
 * Firestore rules suite (PRD 4.5).
 *
 * Each `describe` names one collection so a red test names the rule that broke.
 * The recurring shape is: who may read, who may write, and which shape
 * constraints hold regardless of role — the last being where the interesting
 * bugs live, because a counselor's UI never tries to forge a `pcoPersonId` but
 * a compromised browser would.
 */
import { afterAll, beforeAll, beforeEach, describe, it } from 'vitest';
import { assertFails, assertSucceeds, type RulesTestEnvironment } from '@firebase/rules-unit-testing';
import {
  Bytes,
  Timestamp,
  arrayRemove,
  collection,
  type Firestore,
  collectionGroup,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  orderBy,
  query,
  deleteField,
  serverTimestamp,
  writeBatch,
  setDoc,
  updateDoc,
  where,
} from 'firebase/firestore';
import { kioskUid } from '@/lib/kioskDevice';
import { DEFAULT_LABEL_TEMPLATE } from '@/lib/labelTemplate';
import { COLLECTIONS, paths } from '@/lib/paths';
import {
  DEVICE,
  ID,
  UID,
  a32ConfigDoc,
  asAnonymous,
  asKiosk,
  asKioskDevice,
  asUser,
  attendanceDoc,
  eventDoc,
  initTestEnv,
  invitationDoc,
  kioskDeviceDoc,
  pcoConfigDoc,
  rsvpDoc,
  seedAll,
  settingsDoc,
  studentDoc,
  userDoc,
} from './helpers';

let env: RulesTestEnvironment;

beforeAll(async () => {
  env = await initTestEnv();
});

afterAll(async () => {
  await env.cleanup();
});

beforeEach(async () => {
  await env.clearFirestore();
  await seedAll(env);
});

describe('unauthenticated access', () => {
  it('denies every read', async () => {
    const db = asAnonymous(env);
    await assertFails(getDoc(doc(db, paths.student(ID.student))));
    await assertFails(getDoc(doc(db, paths.event(ID.event))));
    await assertFails(getDoc(doc(db, paths.user(UID.counselor))));
    await assertFails(getDoc(doc(db, paths.settings())));
  });

  it('denies every write', async () => {
    const db = asAnonymous(env);
    await assertFails(setDoc(doc(db, paths.student('student-anon')), studentDoc()));
    await assertFails(setDoc(doc(db, paths.event('event-anon')), eventDoc()));
    await assertFails(
      setDoc(doc(db, paths.attendance(ID.event, ID.otherStudent)), attendanceDoc()),
    );
    await assertFails(setDoc(doc(db, paths.settings()), settingsDoc()));
  });
});

describe('authorisation gate', () => {
  it('denies a signed-in user with no users document (the pending state)', async () => {
    const db = asUser(env, UID.stranger);
    await assertFails(getDoc(doc(db, paths.student(ID.student))));
    await assertFails(getDocs(collection(db, paths.events())));
    await assertFails(setDoc(doc(db, paths.student('student-new')), studentDoc()));
  });

  it('lets a pending user read their own (missing) profile so AuthProvider can resolve', async () => {
    const db = asUser(env, UID.stranger);
    await assertSucceeds(getDoc(doc(db, paths.user(UID.stranger))));
  });

  it('denies a user whose profile is active:false', async () => {
    const db = asUser(env, UID.inactive);
    await assertFails(getDoc(doc(db, paths.student(ID.student))));
    await assertFails(getDoc(doc(db, paths.settings())));
    await assertFails(
      setDoc(doc(db, paths.attendance(ID.event, ID.otherStudent)), attendanceDoc()),
    );
  });

  it('still lets a deactivated user read their own profile', async () => {
    const db = asUser(env, UID.inactive);
    await assertSucceeds(getDoc(doc(db, paths.user(UID.inactive))));
  });
});

describe('users', () => {
  it('lets any authorised user list the team', async () => {
    await assertSucceeds(getDocs(collection(asUser(env, UID.counselor), paths.users())));
  });

  it('denies listing the team to a pending user', async () => {
    await assertFails(getDocs(collection(asUser(env, UID.stranger), paths.users())));
  });

  it('lets a user stamp their own lastSeenAt', async () => {
    const db = asUser(env, UID.counselor);
    await assertSucceeds(
      updateDoc(doc(db, paths.user(UID.counselor)), { lastSeenAt: serverTimestamp() }),
    );
  });

  it('takes a heartbeat of now, and no other date', async () => {
    const own = doc(asUser(env, UID.counselor), paths.user(UID.counselor));
    await assertFails(updateDoc(own, { lastSeenAt: new Date('2025-01-05T09:00:00Z') }));
    await assertFails(updateDoc(own, { lastSeenAt: new Date('2099-01-05T09:00:00Z') }));
    await assertFails(updateDoc(own, { lastSeenAt: 'now' }));
    await assertFails(updateDoc(own, { lastSeenAt: deleteField() }));
  });

  it('rejects a counselor touching a field outside the heartbeat', async () => {
    const db = asUser(env, UID.counselor);
    await assertFails(
      updateDoc(doc(db, paths.user(UID.counselor)), { displayName: 'Renamed' }),
    );
  });

  it('rejects a counselor stamping the heartbeat on someone else', async () => {
    const db = asUser(env, UID.counselor);
    await assertFails(
      updateDoc(doc(db, paths.user(UID.core)), { lastSeenAt: new Date() }),
    );
  });

  it('rejects a counselor smuggling a role change alongside the heartbeat', async () => {
    const db = asUser(env, UID.counselor);
    await assertFails(
      updateDoc(doc(db, paths.user(UID.counselor)), {
        lastSeenAt: new Date(),
        role: 'admin',
      }),
    );
  });

  it('rejects a counselor promoting themselves', async () => {
    const db = asUser(env, UID.counselor);
    await assertFails(updateDoc(doc(db, paths.user(UID.counselor)), { role: 'admin' }));
  });

  it('rejects a counselor reactivating themselves', async () => {
    const db = asUser(env, UID.inactive);
    await assertFails(updateDoc(doc(db, paths.user(UID.inactive)), { active: true }));
  });

  it('rejects a counselor editing anything else on their own document', async () => {
    const db = asUser(env, UID.counselor);
    await assertFails(
      updateDoc(doc(db, paths.user(UID.counselor)), { displayName: 'Sam the Admin' }),
    );
  });

  it("rejects a counselor writing another user's document", async () => {
    const db = asUser(env, UID.counselor);
    await assertFails(updateDoc(doc(db, paths.user(UID.core)), { role: 'counselor' }));
  });

  it('rejects a core member granting roles', async () => {
    const db = asUser(env, UID.core);
    await assertFails(updateDoc(doc(db, paths.user(UID.counselor)), { role: 'core' }));
  });

  it("lets an admin change another user's role", async () => {
    const db = asUser(env, UID.admin);
    await assertSucceeds(updateDoc(doc(db, paths.user(UID.counselor)), { role: 'core' }));
  });

  it('lets an admin invite a new team member', async () => {
    const db = asUser(env, UID.admin);
    await assertSucceeds(
      setDoc(doc(db, paths.user('uid-new')), userDoc({ email: 'new@example.org' })),
    );
  });

  it('rejects an unknown role value', async () => {
    const db = asUser(env, UID.admin);
    await assertFails(updateDoc(doc(db, paths.user(UID.counselor)), { role: 'superuser' }));
  });

  it('is deleted by nobody: a suspended person would be let back in by their invitation', async () => {
    const db = asUser(env, UID.admin);
    await assertFails(deleteDoc(doc(db, paths.user(UID.inactive))));
    await assertFails(deleteDoc(doc(db, paths.user(UID.counselor))));
  });

  it('rejects an admin changing their own role or active flag', async () => {
    const db = asUser(env, UID.admin);
    await assertFails(updateDoc(doc(db, paths.user(UID.admin)), { role: 'counselor' }));
    await assertFails(updateDoc(doc(db, paths.user(UID.admin)), { active: false }));
  });
});

/**
 * The allowlist that decides who may sign in at all.
 *
 * It moved out of Planning Center because a List is generated from filter
 * rules, so "these particular twelve adults may see a roster of minors" was
 * only expressible by inventing a custom field on every person in the church —
 * an access decision stored in a system edited by a different set of people
 * from the ones who should be making it.
 */
describe('invitations', () => {
  const key = 'newcomer@example,org';
  /** A link's id is the hash of its token; the token itself is never stored. */
  const linkKey = 'link_0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';

  it('lets an admin invite somebody', async () => {
    const db = asUser(env, UID.admin);
    await assertSucceeds(setDoc(doc(db, paths.invitation(key)), invitationDoc()));
    await assertSucceeds(getDoc(doc(db, paths.invitation(key))));
    await assertSucceeds(deleteDoc(doc(db, paths.invitation(key))));
  });

  it('rejects a role nobody wrote code for', async () => {
    // The invitation decides the role somebody arrives with, so a made-up value
    // here is an attempt to arrive as something the app does not model.
    await assertFails(
      setDoc(
        doc(asUser(env, UID.admin), paths.invitation(key)),
        invitationDoc({ role: 'superuser' as never }),
      ),
    );
  });

  it('rejects an invitation with no address on it', async () => {
    await assertFails(
      setDoc(doc(asUser(env, UID.admin), paths.invitation(key)), invitationDoc({ email: '' })),
    );
  });

  it('refuses fields the shape does not admit', async () => {
    // Closed on purpose: an invitation is an access decision, and a field
    // nobody validates is a field somebody will later trust.
    await assertFails(
      setDoc(doc(asUser(env, UID.admin), paths.invitation(key)), {
        ...invitationDoc(),
        grantsEverything: true,
      }),
    );
  });

  it('lets an admin change the role on an address already invited', async () => {
    const db = asUser(env, UID.admin);
    await assertSucceeds(setDoc(doc(db, paths.invitation(key)), invitationDoc()));
    await assertSucceeds(
      setDoc(doc(db, paths.invitation(key)), {
        ...invitationDoc({ role: 'core' }),
        sentBy: UID.admin,
      }),
    );
  });

  it('still admits a document carrying the retired active flag', async () => {
    // The pause switch is gone and nothing reads the field, but invitations
    // written before it went still carry it. A merge over one of those keeps it
    // on the document, and rejecting the shape would strand the address on a
    // screen whose only other control deletes it.
    const db = asUser(env, UID.admin);
    await assertSucceeds(
      setDoc(doc(db, paths.invitation(key)), { ...invitationDoc(), active: false }),
    );
  });

  /*
   * The governance change, and the reason for it in one sentence: a children's
   * director recruiting her own nursery team needed to be made an admin over
   * everyone's access to a roster of minors, because she had one
   * nineteen-year-old to add.
   */
  describe('a core member', () => {
    it('may invite a counselor, and see the pending list', async () => {
      const db = asUser(env, UID.core);
      await assertSucceeds(
        setDoc(doc(db, paths.invitation(key)), invitationDoc({ invitedBy: UID.core })),
      );
      await assertSucceeds(getDoc(doc(db, paths.invitation(key))));
      await assertSucceeds(getDocs(collection(db, paths.invitations())));
    });

    it('may not invite core or admin, in either direction', async () => {
      const core = asUser(env, UID.core);
      for (const role of ['core', 'admin'] as const) {
        await assertFails(
          setDoc(doc(core, paths.invitation(key)), invitationDoc({ role, invitedBy: UID.core })),
        );
      }

      // Nor edit one that already says so — the row an admin wrote is not a
      // counselor invitation to be re-pointed.
      await assertSucceeds(
        setDoc(doc(asUser(env, UID.admin), paths.invitation(key)), invitationDoc({ role: 'admin' })),
      );
      await assertFails(
        setDoc(doc(core, paths.invitation(key)), invitationDoc({ role: 'counselor' })),
      );
    });

    it('may withdraw what they invited, and nobody else’s', async () => {
      const core = asUser(env, UID.core);
      await assertSucceeds(
        setDoc(doc(core, paths.invitation(key)), invitationDoc({ invitedBy: UID.core })),
      );
      await assertSucceeds(deleteDoc(doc(core, paths.invitation(key))));

      await assertSucceeds(
        setDoc(doc(asUser(env, UID.admin), paths.invitation(key)), invitationDoc()),
      );
      await assertFails(deleteDoc(doc(core, paths.invitation(key))));
      // The admin who wrote it still can.
      await assertSucceeds(deleteDoc(doc(asUser(env, UID.admin), paths.invitation(key))));
    });
  });

  it('keeps the whole collection away from counselors', async () => {
    /*
     * The line moved from admin-only to core, and this is where it stopped.
     * `users` is already listable by every active member, so the argument for
     * hiding it — a counselor's phone has no business holding staff addresses —
     * was only ever true of *pending* invitations, which is exactly this.
     */
    const db = asUser(env, UID.counselor);
    await assertFails(getDocs(collection(db, paths.invitations())));
    await assertFails(getDoc(doc(db, paths.invitation(key))));
    await assertFails(setDoc(doc(db, paths.invitation(key)), invitationDoc()));
  });

  describe('who invited whom', () => {
    it('is write-once: an update may not re-point it', async () => {
      const db = asUser(env, UID.admin);
      await assertSucceeds(setDoc(doc(db, paths.invitation(key)), invitationDoc()));
      await assertFails(
        setDoc(doc(db, paths.invitation(key)), invitationDoc({ invitedBy: UID.core })),
      );
    });

    it('lets an admin re-invite an address a core member invited, by leaving it alone', async () => {
      /*
       * The write `inviteToTally` makes on a re-invite: every client field but
       * `invitedBy`, merged. Naming the admin there instead is refused by the
       * write-once line above, which is how changing the role on a core
       * member's invitation used to fail.
       */
      await assertSucceeds(
        setDoc(doc(asUser(env, UID.core), paths.invitation(key)), invitationDoc({ invitedBy: UID.core })),
      );
      const admin = asUser(env, UID.admin);
      const reinvite = {
        email: 'newcomer@example.org',
        role: 'core',
        active: deleteField(),
        invitedAt: serverTimestamp(),
        sentBy: UID.admin,
        gatherings: [],
      };
      await assertFails(
        setDoc(doc(admin, paths.invitation(key)), { ...reinvite, invitedBy: UID.admin }, { merge: true }),
      );
      await assertSucceeds(setDoc(doc(admin, paths.invitation(key)), reinvite, { merge: true }));
    });

    it('can be filled in on a row that never had one, as the person re-inviting', async () => {
      // `inviteToTally` names the writer when the row names nobody; reading the
      // missing field raised, so that re-invite could never land.
      await env.withSecurityRulesDisabled(async (context) => {
        const db = context.firestore() as unknown as Firestore;
        const { invitedBy: _none, ...unattributed } = invitationDoc();
        await setDoc(doc(db, paths.invitation(key)), unattributed);
      });
      const admin = doc(asUser(env, UID.admin), paths.invitation(key));
      const raised = { role: 'core', sentBy: UID.admin };
      await assertFails(updateDoc(admin, { ...raised, invitedBy: UID.core }));
      await assertSucceeds(updateDoc(admin, { ...raised, invitedBy: UID.admin }));
    });

    it('must be somebody on a create, so no row arrives unattributed', async () => {
      await assertFails(
        setDoc(doc(asUser(env, UID.admin), paths.invitation(key)), invitationDoc({ invitedBy: '' })),
      );
    });
  });

  describe('whose an invitation is now', () => {
    const reinvite = (over: Record<string, unknown> = {}) => ({
      email: 'newcomer@example.org',
      role: 'counselor',
      invitedAt: serverTimestamp(),
      gatherings: [],
      ...over,
    });
    const at = (uid: string) => doc(asUser(env, uid), paths.invitation(key));
    const seedMiriams = () =>
      assertSucceeds(
        setDoc(at(UID.core), { ...invitationDoc({ invitedBy: UID.core }), sentBy: UID.core }),
      );

    it('is only ever the person writing it', async () => {
      await assertFails(setDoc(at(UID.admin), { ...invitationDoc(), sentBy: UID.core }));
      await seedMiriams();
      await assertFails(
        setDoc(at(UID.admin), reinvite({ sentBy: UID.outsiderCore }), { merge: true }),
      );
      await assertFails(updateDoc(at(UID.admin), { sentBy: deleteField() }));
      await assertSucceeds(
        setDoc(at(UID.outsiderCore), reinvite({ sentBy: UID.outsiderCore }), { merge: true }),
      );
    });

    it('is whoever gives a role above counselor, so it stops when they do', async () => {
      await seedMiriams();
      for (const role of ['core', 'admin']) {
        await assertFails(updateDoc(at(UID.admin), { role }));
      }
      await assertSucceeds(updateDoc(at(UID.admin), { role: 'admin', sentBy: UID.admin }));
    });

    it('cannot be left off an invitation written in somebody else’s name', async () => {
      // Which an admin may do, to put a withdrawn one back.
      await assertFails(setDoc(at(UID.admin), invitationDoc({ invitedBy: UID.core })));
      await assertSucceeds(
        setDoc(at(UID.admin), { ...invitationDoc({ invitedBy: UID.core }), sentBy: UID.admin }),
      );
    });

    it('may be left alone by a browser from before it was kept', async () => {
      await seedMiriams();
      await assertSucceeds(setDoc(at(UID.admin), reinvite(), { merge: true }));
    });
  });

  describe('the gatherings an invitation is for', () => {
    it('are not a core member’s to hand out in an admin’s name', async () => {
      // A redemption places people on the inviter's standing, and an admin's
      // passes every gathering: naming one was a way onto a list this core
      // member is not on.
      const outsider = asUser(env, UID.outsiderCore);
      const invitation = { gatherings: [ID.restrictedSeries] };
      await assertFails(
        setDoc(
          doc(outsider, paths.invitation(key)),
          invitationDoc({ ...invitation, invitedBy: UID.admin }),
        ),
      );
      await assertSucceeds(
        setDoc(
          doc(outsider, paths.invitation(key)),
          invitationDoc({ ...invitation, invitedBy: UID.outsiderCore }),
        ),
      );
    });

    it('come back under the original inviter when an admin undoes a withdrawal', async () => {
      await assertSucceeds(
        setDoc(
          doc(asUser(env, UID.admin), paths.invitation(key)),
          { ...invitationDoc({ invitedBy: UID.core }), sentBy: UID.admin },
        ),
      );
    });

    it('are the inviter’s to set', async () => {
      await assertSucceeds(
        setDoc(
          doc(asUser(env, UID.core), paths.invitation(key)),
          invitationDoc({ invitedBy: UID.core, gatherings: [ID.restrictedSeries] }),
        ),
      );
    });

    it('grow, on somebody else’s invitation, only by what the writer is on', async () => {
      // The row is placed on its original inviter's standing — here an admin's,
      // which passes every gathering — so whoever adds a gathering to it has to
      // be on that gathering themselves.
      await assertSucceeds(
        setDoc(doc(asUser(env, UID.admin), paths.invitation(key)), invitationDoc()),
      );
      const add = (uid: string, gatherings: string[]) =>
        setDoc(
          doc(asUser(env, uid), paths.invitation(key)),
          { email: 'newcomer@example.org', role: 'counselor', gatherings },
          { merge: true },
        );
      await assertFails(add(UID.outsiderCore, [ID.restrictedSeries]));
      await assertFails(add(UID.outsiderCore, [ID.series, ID.restrictedSeries]));
      // An open gathering is anybody's to name, and core is on the narrowed one.
      await assertSucceeds(add(UID.outsiderCore, [ID.series]));
      // Five at once is the most, and has to fit the rules' expression limit.
      const five = ['a', 'b', 'c', 'd', ID.restrictedSeries];
      await assertFails(add(UID.outsiderCore, five));
      await assertSucceeds(add(UID.core, five));
      // What is already there is not being handed out again.
      await assertSucceeds(add(UID.outsiderCore, five));
    });

    it('are capped, so one invitation cannot name the whole calendar', async () => {
      await assertFails(
        setDoc(
          doc(asUser(env, UID.admin), paths.invitation(key)),
          invitationDoc({ gatherings: Array.from({ length: 21 }, (_, i) => `chain-${i}`) }),
        ),
      );
    });
  });

  describe('what a redemption wrote', () => {
    /*
     * The server's half of the document. A client that could write `resolvedAt`
     * could quietly cancel an invitation; one that could write `label` or
     * `tokenExpiresAt` could extend somebody else's link. So the whole set is
     * refused on a create and unchangeable on an update — which is also what
     * stops a browser minting a link at all.
     */
    const serverHalf = {
      kind: 'link',
      label: 'Jo, nursery',
      tokenExpiresAt: Timestamp.fromDate(new Date('2026-03-01T00:00:00Z')),
      resolvedAt: Timestamp.fromDate(new Date('2026-02-14T00:00:00Z')),
      redeemedBy: UID.counselor,
      redeemedEmail: 'jo@example.org',
      redeemedName: 'Jo Smith',
      placed: [ID.restrictedSeries],
      skipped: [],
    };

    it('cannot be created from a browser, admin included', async () => {
      const db = asUser(env, UID.admin);
      for (const [field, value] of Object.entries(serverHalf)) {
        await assertFails(
          setDoc(doc(db, paths.invitation(key)), { ...invitationDoc(), [field]: value }),
        );
      }
    });

    it('cannot be changed from a browser once the server has written it', async () => {
      await env.withSecurityRulesDisabled(async (context) => {
        const db = context.firestore() as unknown as Firestore;
        await setDoc(doc(db, paths.invitation(key)), { ...invitationDoc(), ...serverHalf });
      });

      const admin = asUser(env, UID.admin);
      // The client's own fields still merge over it — re-inviting an address
      // somebody has since been suspended on must not be a dead end.
      await assertSucceeds(
        setDoc(doc(admin, paths.invitation(key)), { note: 'nursery, Sundays' }, { merge: true }),
      );
      await assertFails(
        setDoc(doc(admin, paths.invitation(key)), { resolvedAt: null }, { merge: true }),
      );
      await assertFails(
        setDoc(doc(admin, paths.invitation(key)), { placed: [] }, { merge: true }),
      );
      await assertFails(
        setDoc(
          doc(admin, paths.invitation(key)),
          { tokenExpiresAt: Timestamp.fromDate(new Date('2030-01-01T00:00:00Z')) },
          { merge: true },
        ),
      );
    });

    it('cannot be minted from a browser under a link’s own id', async () => {
      // A link is addressed by the hash of its token, and one with no
      // `tokenExpiresAt` never expires: an address invitation written at that id
      // was a permanent link nobody could see was one.
      for (const uid of [UID.core, UID.admin]) {
        await assertFails(
          setDoc(
            doc(asUser(env, uid), paths.invitation(linkKey)),
            invitationDoc({ invitedBy: uid }),
          ),
        );
      }
      // An address that merely starts the same way is still an address.
      await assertSucceeds(
        setDoc(
          doc(asUser(env, UID.core), paths.invitation('link_smith@example,org')),
          invitationDoc({ email: 'link_smith@example.org', invitedBy: UID.core }),
        ),
      );
    });

    it('cannot have a link rewritten under it, spent or not', async () => {
      await env.withSecurityRulesDisabled(async (context) => {
        const db = context.firestore() as unknown as Firestore;
        await setDoc(doc(db, paths.invitation(linkKey)), {
          ...invitationDoc({ invitedBy: UID.core }),
          ...serverHalf,
        });
      });
      for (const uid of [UID.core, UID.admin]) {
        await assertFails(
          updateDoc(doc(asUser(env, uid), paths.invitation(linkKey)), {
            email: 'somebody-else@example.org',
          }),
        );
      }
    });

    it('is kept: a redeemed invitation is the record of who arrived', async () => {
      await env.withSecurityRulesDisabled(async (context) => {
        const db = context.firestore() as unknown as Firestore;
        await setDoc(doc(db, paths.invitation(linkKey)), {
          ...invitationDoc({ invitedBy: UID.core }),
          ...serverHalf,
        });
      });

      // Withdrawing would evict nobody and would delete the only account of it.
      await assertFails(deleteDoc(doc(asUser(env, UID.core), paths.invitation(linkKey))));
      // An admin may still tidy one away — the break-glass, as everywhere else.
      await assertSucceeds(deleteDoc(doc(asUser(env, UID.admin), paths.invitation(linkKey))));
    });
  });
});

describe('students', () => {
  it('lets a counselor read the roster', async () => {
    const db = asUser(env, UID.counselor);
    await assertSucceeds(getDoc(doc(db, paths.student(ID.student))));
    await assertSucceeds(getDocs(collection(db, paths.students())));
  });

  it('lets a counselor quick-add a student with no Planning Center id', async () => {
    const db = asUser(env, UID.counselor);
    await assertSucceeds(
      setDoc(
        doc(db, paths.student('student-new')),
        studentDoc({ isVisitor: true, pcoPersonId: null, upstreamPushPending: true }),
      ),
    );
  });

  it('rejects a forged pcoPersonId on create', async () => {
    const db = asUser(env, UID.counselor);
    await assertFails(
      setDoc(doc(db, paths.student('student-forged')), studentDoc({ pcoPersonId: 'pco-999' })),
    );
  });

  it('rejects claiming a pcoPersonId on update', async () => {
    const db = asUser(env, UID.counselor);
    await assertFails(updateDoc(doc(db, paths.student(ID.student)), { pcoPersonId: 'pco-999' }));
  });

  /*
   * The generic linkage pair is the same claim in its backend-agnostic shape
   * — `upstreamBackend: 'a32'` binds a Tally row onto a person in the
   * Attendees database exactly the way a forged `pcoPersonId` would bind one
   * onto a Planning Center person. Server-written only, both halves.
   */
  it('rejects a forged upstream linkage on create', async () => {
    const db = asUser(env, UID.counselor);
    await assertFails(
      setDoc(
        doc(db, paths.student('student-forged-upstream')),
        { ...studentDoc({ pcoPersonId: null }), upstreamBackend: 'a32', upstreamPersonId: '9f0c' },
      ),
    );
  });

  it('rejects claiming an upstream linkage on update', async () => {
    const db = asUser(env, UID.counselor);
    await assertFails(
      updateDoc(doc(db, paths.student(ID.student)), {
        upstreamBackend: 'a32',
        upstreamPersonId: '9f0c',
      }),
    );
    await assertFails(
      updateDoc(doc(db, paths.student(ID.student)), { upstreamPersonId: '9f0c' }),
    );
  });

  /*
   * The mirror removal, made enforceable.
   *
   * Parent contact and allergies live in Planning Center and nowhere else. A
   * future screen that "just" saves a phone number here would be rebuilding the
   * copy this design exists to remove — one document at a time, and without
   * anybody deciding to. The database says no, so it cannot happen quietly.
   */
  it('refuses to store a minor\'s parent contact', async () => {
    const db = asUser(env, UID.counselor);

    await assertFails(
      updateDoc(doc(db, paths.student(ID.student)), { contactPhone: '555-0100' }),
    );
    await assertFails(
      updateDoc(doc(db, paths.student(ID.student)), { contactEmail: 'parent@example.org' }),
    );
    await assertFails(
      updateDoc(doc(db, paths.student(ID.student)), { contactName: 'Alex Rivera' }),
    );
  });

  /*
   * The names those three fields carried before the terminology change. The
   * rule denies both spellings, and it has to: a deny-list that tracked only
   * the current name would let the next rename quietly reopen the hole. Nothing
   * in the app writes these any more, which is exactly why the rule is the only
   * thing left holding the line.
   */
  it('refuses the pre-rename spellings of the same three fields', async () => {
    const db = asUser(env, UID.counselor);

    await assertFails(
      updateDoc(doc(db, paths.student(ID.student)), { parentPhone: '555-0100' }),
    );
    await assertFails(
      updateDoc(doc(db, paths.student(ID.student)), { parentEmail: 'adult@example.org' }),
    );
    await assertFails(
      updateDoc(doc(db, paths.student(ID.student)), { parentName: 'Alex Rivera' }),
    );
  });

  it('refuses to store medical notes', async () => {
    const db = asUser(env, UID.counselor);
    await assertFails(updateDoc(doc(db, paths.student(ID.student)), { allergies: 'Peanuts' }));
  });

  it('refuses them on create too, not only on update', async () => {
    const db = asUser(env, UID.counselor);
    await assertFails(
      setDoc(doc(db, paths.student('student-contact')), {
        ...studentDoc(),
        contactPhone: '555-0100',
      }),
    );
  });

  it('lets a counselor annotate a Planning Center student', async () => {
    // `students/pco_*` documents are created on demand — most students never
    // have one until somebody annotates them or checks them in.
    const db = asUser(env, UID.counselor);
    await assertSucceeds(
      setDoc(doc(db, paths.student('pco_4100010')), {
        firstName: 'Amara',
        lastName: 'Okonkwo',
        grade: 8,
        searchName: 'amara okonkwo',
        notes: 'Plays trumpet.',
        updatedAt: new Date(),
        updatedBy: UID.counselor,
      }),
    );
  });

  it('lets check-in stamp the attendance dates', async () => {
    const db = asUser(env, UID.counselor);
    await assertSucceeds(
      updateDoc(doc(db, paths.student(ID.student)), {
        firstAttendedAt: new Date(),
        lastAttendedAt: new Date(),
      }),
    );
  });

  it('rejects grades outside Pre-K..12', async () => {
    const db = asUser(env, UID.counselor);
    // Off-model on purpose: `Grade` makes these unrepresentable in TypeScript,
    // which is exactly why the rule has to say it too. Below Pre-K there is no
    // grade at all — that is an absent field, not a smaller negative one.
    await assertFails(
      setDoc(doc(db, paths.student('student-gneg')), { ...studentDoc(), grade: -2 }),
    );
    await assertFails(
      setDoc(doc(db, paths.student('student-g13')), { ...studentDoc(), grade: 13 }),
    );
  });

  it('accepts the boundary grades', async () => {
    const db = asUser(env, UID.counselor);
    // -1 is Pre-K and 0 is kindergarten — a children's ministry roster, on the
    // same rules.
    await assertSucceeds(setDoc(doc(db, paths.student('student-gpk')), studentDoc({ grade: -1 })));
    await assertSucceeds(setDoc(doc(db, paths.student('student-gk')), studentDoc({ grade: 0 })));
    await assertSucceeds(setDoc(doc(db, paths.student('student-g12')), studentDoc({ grade: 12 })));
  });

  it('accepts male or female for gender, and nothing else — not even null', async () => {
    const db = asUser(env, UID.counselor);
    await assertSucceeds(setDoc(doc(db, paths.student('student-gm')), studentDoc({ gender: 'male' })));
    await assertSucceeds(setDoc(doc(db, paths.student('student-gf')), studentDoc({ gender: 'female' })));
    await assertFails(setDoc(doc(db, paths.student('student-gx')), { ...studentDoc(), gender: 'X' }));
    await assertFails(setDoc(doc(db, paths.student('student-gn')), { ...studentDoc(), gender: null }));
  });

  it('accepts a staged birthday with or without a year, in those two shapes only', async () => {
    const db = asUser(env, UID.counselor);
    await assertSucceeds(setDoc(doc(db, paths.student('student-b1')), { ...studentDoc(), birthday: '03-14' }));
    await assertSucceeds(setDoc(doc(db, paths.student('student-b2')), { ...studentDoc(), birthday: '2015-03-14' }));
    await assertFails(setDoc(doc(db, paths.student('student-b3')), { ...studentDoc(), birthday: 'March 14' }));
    await assertFails(setDoc(doc(db, paths.student('student-b4')), { ...studentDoc(), birthday: null }));
  });

  it('rejects an empty name', async () => {
    const db = asUser(env, UID.counselor);
    await assertFails(setDoc(doc(db, paths.student('student-blank')), studentDoc({ firstName: '' })));
    await assertFails(
      setDoc(doc(db, paths.student('student-blank2')), studentDoc({ lastName: '' })),
    );
  });

  it('rejects an unknown status', async () => {
    const db = asUser(env, UID.counselor);
    await assertFails(updateDoc(doc(db, paths.student(ID.student)), { status: 'archived' }));
  });

  it('lets a counselor deactivate a student', async () => {
    const db = asUser(env, UID.counselor);
    await assertSucceeds(updateDoc(doc(db, paths.student(ID.student)), { status: 'inactive' }));
  });

  it('denies deletion to everyone, because attendance references students', async () => {
    await assertFails(deleteDoc(doc(asUser(env, UID.counselor), paths.student(ID.student))));
    await assertFails(deleteDoc(doc(asUser(env, UID.core), paths.student(ID.student))));
    await assertFails(deleteDoc(doc(asUser(env, UID.admin), paths.student(ID.student))));
  });
});

describe('events', () => {
  it('lets a counselor read events but not write them', async () => {
    const db = asUser(env, UID.counselor);
    await assertSucceeds(getDoc(doc(db, paths.event(ID.event))));
    await assertFails(setDoc(doc(db, paths.event('event-new')), eventDoc()));
    await assertFails(updateDoc(doc(db, paths.event(ID.event)), { startAt: new Date() }));
    await assertFails(deleteDoc(doc(db, paths.event(ID.event))));
  });

  it('lets core create and update events', async () => {
    const db = asUser(env, UID.core);
    await assertSucceeds(setDoc(doc(db, paths.event('event-new')), eventDoc()));
    await assertSucceeds(updateDoc(doc(db, paths.event(ID.event)), { title: 'Renamed' }));
  });

  /**
   * Deleting a gathering is offered — it just cannot happen from a browser.
   *
   * The document is only half of a gathering; its attendance is a subcollection
   * that a document delete leaves standing, unreachable and still counted. So
   * the whole act goes through `deleteEvents`, which runs on the Admin SDK and
   * bypasses this rule, and the rule closes the half-way door behind it.
   */
  it('lets nobody delete an event from a client, including an admin', async () => {
    await assertFails(deleteDoc(doc(asUser(env, UID.core), paths.event(ID.event))));
    await assertFails(deleteDoc(doc(asUser(env, UID.admin), paths.event(ID.event))));
  });

  it('rejects a non-timestamp schedule', async () => {
    const db = asUser(env, UID.core);
    await assertFails(updateDoc(doc(db, paths.event(ID.event)), { startAt: '2026-02-13' }));
  });

  it('rejects an unknown mode', async () => {
    const db = asUser(env, UID.core);
    await assertFails(
      setDoc(doc(db, paths.event('event-bad')), { ...eventDoc(), mode: 'retreat' }),
    );
  });

  it('accepts an event that does not repeat', async () => {
    const db = asUser(env, UID.core);
    await assertSucceeds(
      setDoc(doc(db, paths.event('event-plain')), { ...eventDoc(), recurrence: null }),
    );
  });

  it('rejects a malformed recurrence rule', async () => {
    const db = asUser(env, UID.core);
    const base = eventDoc().recurrence!;

    for (const recurrence of [
      { ...base, frequency: 'fortnightly' },
      { ...base, interval: 0 },
      { ...base, interval: 'weekly' },
      { ...base, weekdays: 'MO' },
      { ...base, monthlyMode: 'whenever' },
      // Which weekday of the month: 1–4 or -1, nothing else.
      { ...base, monthlyPosition: 5 },
      { ...base, monthlyPosition: 0 },
      { ...base, monthlyPosition: 'fourth' },
      // RFC 5545: an end date and an occurrence tally must not both apply.
      { ...base, until: '2026-10-20', count: 13 },
      'weekly',
    ]) {
      await assertFails(
        setDoc(doc(db, paths.event('event-bad-recurrence')), { ...eventDoc(), recurrence }),
      );
    }
  });

  it('accepts a monthly rule that says which weekday of the month it means', async () => {
    const db = asUser(env, UID.core);
    const base = { ...eventDoc().recurrence!, frequency: 'monthly', weekdays: [], monthlyMode: 'dayOfWeek' };

    for (const monthlyPosition of [4, -1, null]) {
      await assertSucceeds(
        setDoc(doc(db, paths.event('event-monthly-weekday')), {
          ...eventDoc(),
          recurrence: { ...base, monthlyPosition },
        }),
      );
    }
  });

  it('accepts a gathering that prints no label', async () => {
    const db = asUser(env, UID.core);
    await assertSucceeds(
      setDoc(doc(db, paths.event('event-no-label')), { ...eventDoc(), labelTemplate: null }),
    );
  });

  it('accepts a well-formed label template', async () => {
    const db = asUser(env, UID.core);
    await assertSucceeds(
      setDoc(doc(db, paths.event('event-labelled')), {
        ...eventDoc(),
        labelTemplate: DEFAULT_LABEL_TEMPLATE,
      }),
    );
  });

  it('rejects a malformed label template', async () => {
    // The client expands this on a shelf in a lobby with nobody watching, so
    // the shape is pinned here as well as in lib/labelTemplate.ts.
    const db = asUser(env, UID.core);

    for (const labelTemplate of [
      { ...DEFAULT_LABEL_TEMPLATE, lines: 'the name' },
      // Empty means "prints nothing", which is written as null, not as this.
      { ...DEFAULT_LABEL_TEMPLATE, lines: [] },
      { ...DEFAULT_LABEL_TEMPLATE, lines: Array.from({ length: 7 }, () => ({ text: 'x' })) },
      { ...DEFAULT_LABEL_TEMPLATE, copies: 0 },
      { ...DEFAULT_LABEL_TEMPLATE, copies: 99 },
      { ...DEFAULT_LABEL_TEMPLATE, copies: 'two' },
      { lines: DEFAULT_LABEL_TEMPLATE.lines },
      'the first name, big',
    ]) {
      await assertFails(
        setDoc(doc(db, paths.event('event-bad-label')), { ...eventDoc(), labelTemplate }),
      );
    }
  });

  it('accepts the grades a gathering is for, and a gathering for every grade', async () => {
    const db = asUser(env, UID.core);
    for (const gradeRange of [
      null,
      { from: 0, to: 5, includeNoGrade: false },
      { from: -1, to: -1, includeNoGrade: true },
      { from: -1, to: 12, includeNoGrade: false },
    ]) {
      await assertSucceeds(
        setDoc(doc(db, paths.event('event-grades')), { ...eventDoc(), gradeRange }),
      );
    }
  });

  it('rejects grades that are not a range', async () => {
    const db = asUser(env, UID.core);
    const good = { from: 0, to: 5, includeNoGrade: false };
    for (const gradeRange of [
      { ...good, from: 6 },
      { ...good, from: -2 },
      { ...good, to: 13 },
      { ...good, from: '0' },
      { ...good, includeNoGrade: 'no' },
      { ...good, stray: true },
      { from: 0, to: 5 },
      'K-5',
    ]) {
      await assertFails(
        setDoc(doc(db, paths.event('event-bad-grades')), { ...eventDoc(), gradeRange }),
      );
    }
  });

  it('accepts a gathering that lends the kiosk no colours', async () => {
    const db = asUser(env, UID.core);
    await assertSucceeds(
      setDoc(doc(db, paths.event('event-unthemed')), { ...eventDoc(), kioskTheme: null }),
    );
  });

  it('accepts a well-formed kiosk theme', async () => {
    const db = asUser(env, UID.core);
    await assertSucceeds(
      setDoc(doc(db, paths.event('event-themed')), {
        ...eventDoc(),
        kioskTheme: { ground: 'light', accent: 'ember', confirm: 'teal', backdrop: 'amber' },
      }),
    );
  });

  it('rejects a malformed kiosk theme', async () => {
    /*
     * Only the ground and the bounds are pinned; the hue wheel is not, because
     * `sanitizeKioskTheme` already reads a name it does not ship as that slot's
     * default. So `accent: 'chartreuse'` is *accepted* here on purpose and lands
     * as sky — what the fence stops is the shape that makes the document
     * nonsense, and a field big enough to be something other than a name.
     */
    const db = asUser(env, UID.core);
    const good = { ground: 'dark', accent: 'sky', confirm: 'forest', backdrop: 'indigo' };

    for (const kioskTheme of [
      { ...good, ground: 'sepia' },
      { ...good, ground: 7 },
      { ...good, accent: 42 },
      { ...good, confirm: '' },
      { ...good, backdrop: 'x'.repeat(33) },
      'ember',
    ]) {
      await assertFails(
        setDoc(doc(db, paths.event('event-bad-theme')), { ...eventDoc(), kioskTheme }),
      );
    }
  });

  it('lets a hue it has never heard of through, for the reader to fall back on', async () => {
    const db = asUser(env, UID.core);
    await assertSucceeds(
      setDoc(doc(db, paths.event('event-future-hue')), {
        ...eventDoc(),
        kioskTheme: { ground: 'dark', accent: 'chartreuse', confirm: 'forest', backdrop: 'indigo' },
      }),
    );
  });

  it('accepts a kiosk backdrop pointer, and its absence', async () => {
    const db = asUser(env, UID.core);
    await assertSucceeds(
      setDoc(doc(db, paths.event('event-photo')), {
        ...eventDoc(),
        kioskBackdropId: 'b0123456789abcdef',
      }),
    );
    await assertSucceeds(
      setDoc(doc(db, paths.event('event-no-photo')), { ...eventDoc(), kioskBackdropId: null }),
    );
  });

  it('rejects a backdrop pointer that is not the shape this repo mints', async () => {
    /*
     * Tighter than a hue name because of where the value travels: the kiosk
     * turns it into a `kioskBackdrops/{id}` document path and a cache key.
     * See `lib/kioskBackdrop.ts`.
     */
    const db = asUser(env, UID.core);
    for (const kioskBackdropId of [
      42,
      '',
      'b0123', // too short to be a digest prefix
      'B0123456789ABCDEF', // minted lowercase; a second spelling is a second path
      'b0123456789abcdeg', // not hex
      'kioskBackdrops/b0123456789abcdef', // a path, not an id
    ]) {
      await assertFails(
        setDoc(doc(db, paths.event('event-bad-photo')), { ...eventDoc(), kioskBackdropId }),
      );
    }
  });

  describe('the chain references', () => {
    /*
     * `seriesId`, `recurrenceRootId` and `predictFromChain` are the three
     * fields `chainKey()` chooses between, and whichever it picks becomes a
     * document id — `skippedNights/{chainKey}`, `eventAccess/{chainKey}`, and
     * the path these rules interpolate to find a gathering's access list.
     *
     * Nothing here is an escalation: every malformed value fails closed. What
     * they are is an outage one core member can write from the event editor,
     * on the one gathering whose ACL then cannot be found.
     */
    it('accepts null, which is what most gatherings carry', async () => {
      const db = asUser(env, UID.core);
      await assertSucceeds(
        setDoc(doc(db, paths.event('event-no-chain')), {
          ...eventDoc(),
          seriesId: null,
          recurrenceRootId: null,
          predictFromChain: null,
        }),
      );
    });

    it('accepts an ordinary chain id', async () => {
      const db = asUser(env, UID.core);
      await assertSucceeds(
        setDoc(doc(db, paths.event('event-chained')), {
          ...eventDoc(),
          seriesId: 'sunday-school',
          recurrenceRootId: 'event-root-1',
          predictFromChain: 'friday-fellowship',
        }),
      );
    });

    it('rejects a value that would slice into a different path', async () => {
      const db = asUser(env, UID.core);

      for (const seriesId of [
        // The one that matters: a slash makes `eventAccess/$(key)` name a
        // document two levels down that the writer chose.
        'sunday/school',
        '../events/event-1',
        // `.` does not match a newline, so a slash after one must still count.
        'sunday\n/school/x',
        // Relative-path names: legal strings, illegal document ids.
        '.',
        '..',
        // Non-strings do not interpolate at all.
        42,
        true,
        { seriesId: 'sunday-school' },
        ['sunday-school'],
        // Empty is not a document id either, and `?? ` would not fall through
        // it — `chainKey()` uses `??`, so '' wins over the root and the id.
        '',
        'x'.repeat(201),
      ]) {
        await assertFails(
          setDoc(doc(db, paths.event('event-bad-chain')), { ...eventDoc(), seriesId }),
        );
      }
    });

    it('rejects it on recurrenceRootId and predictFromChain too', async () => {
      // Same field, three names. `chainKey()` falls through seriesId to the
      // root, and the roster reads `predictFromChain` to borrow another
      // gathering's history — all three end up as ids.
      const db = asUser(env, UID.core);

      await assertFails(
        setDoc(doc(db, paths.event('event-bad-root')), {
          ...eventDoc(),
          seriesId: null,
          recurrenceRootId: 'sunday/school',
        }),
      );
      await assertFails(
        setDoc(doc(db, paths.event('event-bad-predict')), {
          ...eventDoc(),
          predictFromChain: 'sunday/school',
        }),
      );
    });
  });
});

describe('events: extra dates', () => {
  /*
   * A night added to a chain by hand. The rules pin its shape because the
   * projection trusts it: an extra carrying a rule would become the template
   * every later night is projected from, and one with no chain link would sit
   * outside the access list of the gathering it claims to belong to.
   */
  it('accepts an extra date: no rule, and a chain to belong to', async () => {
    const db = asUser(env, UID.core);
    await assertSucceeds(
      setDoc(doc(db, paths.event('extra-ok')), { ...eventDoc(), extra: true, recurrence: null }),
    );
    await assertSucceeds(
      setDoc(doc(db, paths.event('extra-ok-root')), {
        ...eventDoc(),
        extra: true,
        recurrence: null,
        seriesId: null,
        recurrenceRootId: 'event-root-1',
      }),
    );
  });

  it('accepts an explicit false, which every ordinary save writes', async () => {
    const db = asUser(env, UID.core);
    await assertSucceeds(setDoc(doc(db, paths.event('extra-false')), { ...eventDoc(), extra: false }));
  });

  it('refuses an extra date carrying a rule', async () => {
    const db = asUser(env, UID.core);
    await assertFails(setDoc(doc(db, paths.event('extra-rule')), { ...eventDoc(), extra: true }));
  });

  it('refuses an extra date that belongs to no chain, or is a one-off', async () => {
    const db = asUser(env, UID.core);
    await assertFails(
      setDoc(doc(db, paths.event('extra-orphan')), {
        ...eventDoc(),
        extra: true,
        recurrence: null,
        seriesId: null,
        recurrenceRootId: null,
      }),
    );
    await assertFails(
      setDoc(doc(db, paths.event('extra-oneoff')), {
        ...eventDoc(),
        mode: 'oneoff',
        extra: true,
        recurrence: null,
      }),
    );
  });

  it('refuses anything but a boolean', async () => {
    const db = asUser(env, UID.core);
    await assertFails(
      setDoc(doc(db, paths.event('extra-string')), { ...eventDoc(), extra: 'yes', recurrence: null }),
    );
  });

  it('refuses turning an ordinary night into an extra one that keeps its rule', async () => {
    const db = asUser(env, UID.core);
    await assertFails(updateDoc(doc(db, paths.event(ID.event)), { extra: true }));
  });
});

describe('attendance', () => {
  it('lets a counselor check a student in', async () => {
    const db = asUser(env, UID.counselor);
    await assertSucceeds(
      setDoc(
        doc(db, paths.attendance(ID.event, ID.otherStudent)),
        attendanceDoc({ studentId: ID.otherStudent, checkedInBy: UID.counselor }),
      ),
    );
  });

  it('rejects a document whose id does not match studentId', async () => {
    const db = asUser(env, UID.counselor);
    await assertFails(
      setDoc(
        doc(db, paths.attendance(ID.event, ID.otherStudent)),
        attendanceDoc({ studentId: ID.student, checkedInBy: UID.counselor }),
      ),
    );
  });

  it('rejects an eventId that does not match the parent event', async () => {
    const db = asUser(env, UID.counselor);
    await assertFails(
      setDoc(
        doc(db, paths.attendance(ID.event, ID.otherStudent)),
        attendanceDoc({ studentId: ID.otherStudent, eventId: 'event-elsewhere' }),
      ),
    );
  });

  it("rejects checking someone in under another counselor's uid", async () => {
    const db = asUser(env, UID.counselor);
    await assertFails(
      setDoc(
        doc(db, paths.attendance(ID.event, ID.otherStudent)),
        attendanceDoc({ studentId: ID.otherStudent, checkedInBy: UID.core }),
      ),
    );
  });

  /*
   * `arrivalId` decides which siblings a pickup screen arrives pre-ticked for,
   * and the only thing that writes it is an unattended screen in a lobby. So
   * the shape is the database's business: an opaque bounded string, absent, or
   * refused.
   */
  it('takes an arrival id, and takes its absence', async () => {
    const db = asUser(env, UID.counselor);
    await assertSucceeds(
      setDoc(
        doc(db, paths.attendance(ID.event, ID.otherStudent)),
        { ...attendanceDoc({ studentId: ID.otherStudent }), arrivalId: 'a-9f0c3d' },
      ),
    );
    await assertSucceeds(
      setDoc(
        doc(db, paths.attendance(ID.event, ID.otherStudent)),
        attendanceDoc({ studentId: ID.otherStudent }),
      ),
    );
  });

  it('refuses an arrival id that is not an opaque bounded string', async () => {
    const db = asUser(env, UID.counselor);
    const record = attendanceDoc({ studentId: ID.otherStudent });
    const at = doc(db, paths.attendance(ID.event, ID.otherStudent));

    // A list here would be a lobby session smuggling structure into a read the
    // next parent acts on.
    await assertFails(setDoc(at, { ...record, arrivalId: [ID.student] }));
    await assertFails(setDoc(at, { ...record, arrivalId: { id: 'a-1' } }));
    await assertFails(setDoc(at, { ...record, arrivalId: 7 }));
    await assertFails(setDoc(at, { ...record, arrivalId: '' }));
    await assertFails(setDoc(at, { ...record, arrivalId: 'a'.repeat(65) }));
  });

  it('lets a counselor read and undo a check-in', async () => {
    const db = asUser(env, UID.counselor);
    await assertSucceeds(getDocs(collection(db, paths.attendanceCollection(ID.event))));
    await assertSucceeds(deleteDoc(doc(db, paths.attendance(ID.event, ID.student))));
  });

  it('denies attendance to unauthorised callers', async () => {
    await assertFails(
      getDocs(collection(asAnonymous(env), paths.attendanceCollection(ID.event))),
    );
    await assertFails(
      getDocs(collection(asUser(env, UID.stranger), paths.attendanceCollection(ID.event))),
    );
  });

  /*
   * The collection-group read behind a student's full history.
   *
   * It needs a rule at a wildcard path — the nested rule above cannot authorise
   * a collection-group query however permissive it is — so this is the test
   * that the wildcard exists and is scoped to the same people.
   */
  it('is now refused to everybody, including the core team', async () => {
    /*
     * The wildcard rule this used to assert is gone, and its absence is the
     * feature rather than a regression.
     *
     * `attendance` documents carry `seriesId`, and `firestore.indexes.json`
     * declares a collection-group index on it — so this exact query, with the
     * filter changed, returned an entire restricted gathering's register, every
     * night of it, to anybody with a browser console. A rule at a wildcard path
     * cannot narrow that: there is no single parent event to ask about, which
     * is also why it was silently overriding the per-event gate.
     *
     * The profile's history now goes through `getStudentAttendance`, which runs
     * on the Admin SDK, reads each record's parent event and drops what the
     * caller may not see. The indexes stay declared, because that callable uses
     * them.
     */
    for (const db of [asUser(env, UID.counselor), asUser(env, UID.core), asUser(env, UID.admin)]) {
      await assertFails(
        getDocs(
          query(
            collectionGroup(db, COLLECTIONS.attendance),
            where('studentId', '==', ID.student),
            orderBy('checkedInAt', 'desc'),
          ),
        ),
      );
    }
  });

  it('denies that same sweep to everyone else', async () => {
    for (const db of [asAnonymous(env), asUser(env, UID.stranger)]) {
      await assertFails(
        getDocs(
          query(
            collectionGroup(db, COLLECTIONS.attendance),
            where('studentId', '==', ID.student),
            orderBy('checkedInAt', 'desc'),
          ),
        ),
      );
    }
  });
});

/**
 * Recording that somebody checked a child out.
 *
 * `ID.student` is seeded as already checked in, by `UID.counselor`. The claim
 * that matters most here is the first one: the volunteer who takes a child in
 * is rarely the one who hands them back, so a check-out must not be gated on
 * `checkedInBy == uid` the way an ordinary attendance update is.
 */
describe('check-out', () => {
  it('lets a different counselor record the pickup', async () => {
    await assertSucceeds(
      updateDoc(doc(asUser(env, UID.core), paths.attendance(ID.event, ID.student)), {
        checkedOutAt: serverTimestamp(),
        checkedOutBy: UID.core,
      }),
    );
  });

  it('refuses a pickup recorded under somebody else\'s name', async () => {
    await assertFails(
      updateDoc(doc(asUser(env, UID.core), paths.attendance(ID.event, ID.student)), {
        checkedOutAt: serverTimestamp(),
        checkedOutBy: UID.counselor,
      }),
    );
  });

  it('refuses the same from whoever made the check-in, and on a new record', async () => {
    // The seeded arrival is this counselor's own, which is what used to let the
    // pickup through as an ordinary update of the record.
    const db = asUser(env, UID.counselor);
    const forged = { checkedOutAt: serverTimestamp(), checkedOutBy: UID.core };
    await assertFails(updateDoc(doc(db, paths.attendance(ID.event, ID.student)), forged));
    await assertFails(
      setDoc(doc(db, paths.attendance(ID.event, ID.otherStudent)), {
        ...attendanceDoc({ studentId: ID.otherStudent }),
        ...forged,
      }),
    );
  });

  it('lets a check-in be rewritten around a pickup somebody else recorded', async () => {
    await assertSucceeds(
      updateDoc(doc(asUser(env, UID.core), paths.attendance(ID.event, ID.student)), {
        checkedOutAt: serverTimestamp(),
        checkedOutBy: UID.core,
      }),
    );
    await assertSucceeds(
      updateDoc(doc(asUser(env, UID.counselor), paths.attendance(ID.event, ID.student)), {
        method: 'manual',
      }),
    );
  });

  it('refuses a check-out that also rewrites the check-in', async () => {
    // The whole point of the narrow key set: the rest of the record is a fact
    // about the arrival and has to survive being handed to a second volunteer.
    //
    // Deliberately not testing `checkedInBy` here. Claiming a record as your
    // own has always been a legal *ordinary* attendance update — `validAttendance`
    // asks only that the caller name themselves — so it succeeds by that path
    // rather than this one, and asserting otherwise would be asserting a rule
    // Tally does not have.
    for (const extra of [
      { checkedInAt: serverTimestamp() },
      { method: 'manual' },
      { isFirstEver: true },
    ]) {
      await assertFails(
        updateDoc(doc(asUser(env, UID.core), paths.attendance(ID.event, ID.student)), {
          checkedOutAt: serverTimestamp(),
          checkedOutBy: UID.core,
          ...extra,
        }),
      );
    }
  });

  it('lets a counselor put somebody back in the room', async () => {
    const db = asUser(env, UID.core);
    await assertSucceeds(
      updateDoc(doc(db, paths.attendance(ID.event, ID.student)), {
        checkedOutAt: serverTimestamp(),
        checkedOutBy: UID.core,
      }),
    );
    // Both fields deleted, naming nobody — which is why the authorship check
    // only applies when a time is being written.
    await assertSucceeds(
      updateDoc(doc(db, paths.attendance(ID.event, ID.student)), {
        checkedOutAt: deleteField(),
        checkedOutBy: deleteField(),
      }),
    );
  });

  it('refuses a pickup for a child nobody checked in', async () => {
    // `updateDoc` on a document that does not exist. A half-record invented by
    // a pickup is a bug, not a shortcut.
    await assertFails(
      updateDoc(doc(asUser(env, UID.core), paths.attendance(ID.event, ID.otherStudent)), {
        checkedOutAt: serverTimestamp(),
        checkedOutBy: UID.core,
      }),
    );
  });

  it('refuses one from somebody with no role at all', async () => {
    await assertFails(
      updateDoc(doc(asUser(env, UID.stranger), paths.attendance(ID.event, ID.student)), {
        checkedOutAt: serverTimestamp(),
        checkedOutBy: UID.stranger,
      }),
    );
  });
});

/**
 * What only `landKioskRecords` writes onto a record — when it reached Tally, the
 * record it came from, the later entry an earlier tap replaced, a time the
 * server could not vouch for. A client may carry them forward or remove them;
 * it may never set them. See functions/src/kiosk/landing.ts.
 */
describe('the server’s own attendance fields', () => {
  const LANDED = Timestamp.fromDate(new Date('2026-02-14T17:00:00Z'));

  /** A record as the late road leaves it: a pickup, with everything beside it. */
  async function seedLandedPickup(): Promise<void> {
    await env.withSecurityRulesDisabled(async (context) => {
      await setDoc(doc(context.firestore(), paths.attendance(ID.event, ID.student)), {
        ...attendanceDoc(),
        recordedAt: LANDED,
        kioskRecordId: 'record-00000001',
        laterCheckIn: { at: LANDED, by: UID.counselor, method: 'tap' },
        checkedOutAt: LANDED,
        checkedOutBy: kioskUid(DEVICE.live),
        checkedOutRecordedAt: LANDED,
        laterCheckOut: { at: LANDED, by: UID.core },
      });
    });
  }

  it('refuses a check-in that claims when it reached Tally, from a counselor or a kiosk', async () => {
    await assertFails(
      setDoc(
        doc(asUser(env, UID.counselor), paths.attendance(ID.event, ID.otherStudent)),
        attendanceDoc({ studentId: ID.otherStudent, checkedInBy: UID.counselor, recordedAt: LANDED } as never),
      ),
    );
    await assertFails(
      setDoc(
        doc(asKioskDevice(env, DEVICE.live), paths.attendance(ID.event, ID.otherStudent)),
        attendanceDoc({
          studentId: ID.otherStudent,
          checkedInBy: kioskUid(DEVICE.live),
          kioskRecordId: 'record-00000002',
        } as never),
      ),
    );
  });

  it('refuses an update that invents an earlier entry or doubts a time', async () => {
    for (const forged of [
      { laterCheckIn: { at: LANDED, by: UID.core, method: 'tap' } },
      { timeUncertain: true },
      { checkedOutRecordedAt: LANDED },
    ]) {
      await assertFails(
        updateDoc(doc(asUser(env, UID.counselor), paths.attendance(ID.event, ID.student)), forged),
      );
    }
  });

  it('lets a counselor put a child back in the room, taking the server’s pickup fields with it', async () => {
    await seedLandedPickup();
    await assertSucceeds(
      updateDoc(doc(asUser(env, UID.core), paths.attendance(ID.event, ID.student)), {
        checkedOutAt: deleteField(),
        checkedOutBy: deleteField(),
        checkedOutRecordedAt: deleteField(),
        laterCheckOut: deleteField(),
        checkedOutTimeUncertain: deleteField(),
      }),
    );
  });

  it('refuses an undo that rewrites the server’s fields instead of removing them', async () => {
    await seedLandedPickup();
    await assertFails(
      updateDoc(doc(asUser(env, UID.core), paths.attendance(ID.event, ID.student)), {
        checkedOutAt: deleteField(),
        checkedOutBy: deleteField(),
        checkedOutRecordedAt: serverTimestamp(),
      }),
    );
  });

  it('lets an ordinary pickup land on a record that carries them, untouched', async () => {
    await env.withSecurityRulesDisabled(async (context) => {
      await setDoc(doc(context.firestore(), paths.attendance(ID.event, ID.student)), {
        ...attendanceDoc(),
        recordedAt: LANDED,
        kioskRecordId: 'record-00000001',
      });
    });
    await assertSucceeds(
      updateDoc(doc(asUser(env, UID.core), paths.attendance(ID.event, ID.student)), {
        checkedOutAt: serverTimestamp(),
        checkedOutBy: UID.core,
      }),
    );
  });
});

describe('kioskParkedRecords', () => {
  const at = (db: Firestore) => doc(db, 'kioskParkedRecords', `check-in:${ID.event}:${ID.student}`);

  beforeEach(async () => {
    await env.withSecurityRulesDisabled(async (context) => {
      await setDoc(at(context.firestore() as unknown as Firestore), {
        kind: 'check-in',
        eventId: ID.event,
        studentId: ID.student,
        reason: 'frozen',
      });
    });
  });

  it('is read by the core team, and by nobody below it or at the door', async () => {
    await assertSucceeds(getDoc(at(asUser(env, UID.core))));
    await assertSucceeds(getDocs(collection(asUser(env, UID.admin), 'kioskParkedRecords')));
    await assertFails(getDoc(at(asUser(env, UID.counselor))));
    await assertFails(getDoc(at(asKioskDevice(env, DEVICE.live))));
  });

  it('is written by the server alone', async () => {
    await assertFails(setDoc(at(asUser(env, UID.admin)), { reason: 'frozen' }));
    await assertFails(deleteDoc(at(asUser(env, UID.admin))));
    await assertFails(setDoc(at(asKioskDevice(env, DEVICE.live)), { reason: 'frozen' }));
  });

  it('is settled by the server alone — Let it go has a name on it only if Tally writes it', async () => {
    await assertFails(
      updateDoc(at(asUser(env, UID.admin)), {
        settledAt: serverTimestamp(),
        settledBy: UID.admin,
        decision: 'let-go',
      }),
    );
  });
});

describe('kioskPresence', () => {
  const presence = (db: Firestore, chain: string) => doc(db, paths.kioskPresence(chain));

  beforeEach(async () => {
    await env.withSecurityRulesDisabled(async (context) => {
      const db = context.firestore() as unknown as Firestore;
      for (const chain of [ID.series, ID.restrictedSeries]) {
        await setDoc(presence(db, chain), {
          devices: {
            [DEVICE.live]: {
              name: 'Lobby',
              lastSeenAt: Timestamp.fromDate(new Date('2026-02-13T19:41:00Z')),
            },
          },
        });
      }
    });
  });

  it('is read by anybody on the gathering, as its register is', async () => {
    await assertSucceeds(getDoc(presence(asUser(env, UID.counselor), ID.series)));
    await assertSucceeds(getDoc(presence(asUser(env, UID.outsider), ID.series)));
    await assertSucceeds(getDoc(presence(asUser(env, UID.counselor), ID.restrictedSeries)));
    await assertSucceeds(getDoc(presence(asUser(env, UID.admin), ID.restrictedSeries)));
  });

  it('is not read by anybody off the gathering, signed out, inactive, or at the door', async () => {
    await assertFails(getDoc(presence(asUser(env, UID.outsider), ID.restrictedSeries)));
    await assertFails(getDoc(presence(asUser(env, UID.outsiderCore), ID.restrictedSeries)));
    await assertFails(getDoc(presence(asUser(env, UID.inactive), ID.series)));
    await assertFails(getDoc(presence(asUser(env, UID.stranger), ID.series)));
    await assertFails(getDoc(presence(asAnonymous(env), ID.series)));
    await assertFails(getDoc(presence(asKioskDevice(env, DEVICE.live), ID.series)));
  });

  it('is written by nobody but its trigger, and listed by nobody', async () => {
    await assertFails(
      setDoc(presence(asUser(env, UID.admin), ID.series), { devices: {} }),
    );
    await assertFails(deleteDoc(presence(asUser(env, UID.admin), ID.series)));
    await assertFails(
      setDoc(presence(asKioskDevice(env, DEVICE.live), ID.series), { devices: {} }),
    );
    await assertFails(getDocs(collection(asUser(env, UID.admin), COLLECTIONS.kioskPresence)));
  });
});

describe('the attendance freeze (upstreamRecordMissing)', () => {
  /** Server-writes a student whose Planning Center record is known gone. */
  async function seedFrozenStudent(studentId: string): Promise<void> {
    await env.withSecurityRulesDisabled(async (context) => {
      await setDoc(
        doc(context.firestore(), paths.student(studentId)),
        studentDoc({ pcoPersonId: '77001', upstreamPushPending: false, upstreamRecordMissing: true }),
      );
    });
  }

  it('refuses to check a frozen student in — past events included', async () => {
    await seedFrozenStudent(ID.otherStudent);
    const db = asUser(env, UID.counselor);
    await assertFails(
      setDoc(
        doc(db, paths.attendance(ID.event, ID.otherStudent)),
        attendanceDoc({ studentId: ID.otherStudent, checkedInBy: UID.counselor }),
      ),
    );
  });

  it('refuses to undo a frozen student’s existing check-in', async () => {
    await seedFrozenStudent(ID.student);
    const db = asUser(env, UID.counselor);
    await assertFails(deleteDoc(doc(db, paths.attendance(ID.event, ID.student))));
  });

  /*
   * The third verb, and the one the old name hid. `attendanceFrozen()` guards
   * `create`, `update` and `delete` alike — it was called `checkInFrozen()`
   * while it did all three, which read as though a pickup slipped through.
   * It does not, and should not: a collection recorded against a student the
   * system of record no longer holds is exactly as unreconcilable as an
   * arrival, and the volunteer at the door would never learn it had failed.
   */
  it('refuses to check out a frozen student', async () => {
    await seedFrozenStudent(ID.student);
    const db = asUser(env, UID.counselor);
    await assertFails(
      updateDoc(doc(db, paths.attendance(ID.event, ID.student)), {
        checkedOutAt: serverTimestamp(),
        checkedOutBy: UID.counselor,
      }),
    );
  });

  it('still lets a student with no document be checked in (quick-add creates it)', async () => {
    const db = asUser(env, UID.counselor);
    await assertSucceeds(
      setDoc(
        doc(db, paths.attendance(ID.event, 'brand-new-student')),
        attendanceDoc({ studentId: 'brand-new-student', checkedInBy: UID.counselor }),
      ),
    );
  });

  it('rejects a client asserting the flag on create', async () => {
    const db = asUser(env, UID.counselor);
    await assertFails(
      setDoc(
        doc(db, paths.student('forged-frozen')),
        studentDoc({ upstreamRecordMissing: true }),
      ),
    );
  });

  it('rejects a client thawing the flag by update', async () => {
    await seedFrozenStudent(ID.otherStudent);
    const db = asUser(env, UID.counselor);
    await assertFails(
      updateDoc(doc(db, paths.student(ID.otherStudent)), { upstreamRecordMissing: false }),
    );
  });

  it('rejects a client freezing somebody else by update', async () => {
    const db = asUser(env, UID.counselor);
    await assertFails(
      updateDoc(doc(db, paths.student(ID.student)), { upstreamRecordMissing: true }),
    );
  });
});

describe('the review hold (pendingReview)', () => {
  /*
   * The hold is the *only* thing that keeps a self-registered family out of the
   * church's people database (functions/src/backends/pendingReview.ts). A
   * client that could clear it would have a direct, unreviewed line into
   * Planning Center; one that could set it could quietly freeze a student a
   * leader added by hand. Neither direction, then — and the database is what
   * says so, not a reviewer.
   */
  async function seedHeldStudent(studentId: string): Promise<void> {
    await env.withSecurityRulesDisabled(async (context) => {
      await setDoc(
        doc(context.firestore(), paths.student(studentId)),
        studentDoc({ upstreamPushPending: true, pendingReview: true }),
      );
    });
  }

  it('rejects a client holding a student it creates', async () => {
    const db = asUser(env, UID.counselor);
    await assertFails(
      setDoc(doc(db, paths.student('forged-hold')), studentDoc({ pendingReview: true })),
    );
  });

  it('rejects a client approving a held student itself', async () => {
    await seedHeldStudent(ID.otherStudent);
    const db = asUser(env, UID.admin);
    await assertFails(
      updateDoc(doc(db, paths.student(ID.otherStudent)), { pendingReview: false }),
    );
  });

  it('rejects a kiosk clearing its own registration’s hold', async () => {
    await seedHeldStudent(ID.otherStudent);
    const db = asKiosk(env, UID.counselor);
    await assertFails(
      updateDoc(doc(db, paths.student(ID.otherStudent)), { pendingReview: false }),
    );
  });

  it('still lets an ordinary edit through on a held student', async () => {
    await seedHeldStudent(ID.otherStudent);
    const db = asUser(env, UID.counselor);
    // A counselor correcting a name must not be blocked by the hold: it gates
    // the push, not the roster.
    await assertSucceeds(
      updateDoc(doc(db, paths.student(ID.otherStudent)), { firstName: 'Robin' }),
    );
  });
});

describe('rsvps', () => {
  it('rejects a counselor changing the RSVP status', async () => {
    const db = asUser(env, UID.counselor);
    await assertFails(updateDoc(doc(db, paths.rsvp(ID.event, ID.student)), { status: 'no' }));
  });

  it('rejects a counselor adding or removing someone from the trip', async () => {
    const db = asUser(env, UID.counselor);
    await assertFails(
      setDoc(
        doc(db, paths.rsvp(ID.event, ID.otherStudent)),
        rsvpDoc({ studentId: ID.otherStudent }),
      ),
    );
    await assertFails(deleteDoc(doc(db, paths.rsvp(ID.event, ID.student))));
  });

  it('lets core create, restatus and delete RSVPs', async () => {
    const db = asUser(env, UID.core);
    await assertSucceeds(
      setDoc(
        doc(db, paths.rsvp(ID.event, ID.otherStudent)),
        rsvpDoc({ studentId: ID.otherStudent }),
      ),
    );
    await assertSucceeds(updateDoc(doc(db, paths.rsvp(ID.event, ID.student)), { status: 'no' }));
    await assertSucceeds(deleteDoc(doc(db, paths.rsvp(ID.event, ID.student))));
  });

  it('rejects an RSVP whose id does not match studentId', async () => {
    const db = asUser(env, UID.core);
    await assertFails(
      setDoc(doc(db, paths.rsvp(ID.event, ID.otherStudent)), rsvpDoc({ studentId: ID.student })),
    );
  });

  it('lets any authorised user read RSVPs', async () => {
    await assertSucceeds(
      getDocs(collection(asUser(env, UID.counselor), paths.rsvpCollection(ID.event))),
    );
  });
});

describe('reference data', () => {
  it('lets counselors read the series but not write them', async () => {
    const db = asUser(env, UID.counselor);
    await assertSucceeds(getDocs(collection(db, paths.eventSeries())));
    await assertFails(
      setDoc(doc(db, paths.series('series-new')), {
        title: 'Wednesday',
        dayOfWeek: 3,
        startTime: '19:00',
        endTime: '21:00',
        checkInOpensMinutesBefore: 60,
        checkInClosesMinutesAfter: 60,
        active: true,
        order: 2,
      }),
    );
  });

  it('lets core write the series', async () => {
    const db = asUser(env, UID.core);
    await assertSucceeds(
      setDoc(doc(db, paths.series('series-new')), {
        title: 'Wednesday',
        dayOfWeek: 3,
        startTime: '19:00',
        endTime: '21:00',
        checkInOpensMinutesBefore: 60,
        checkInClosesMinutesAfter: 60,
        active: true,
        order: 2,
      }),
    );
  });
});

describe('config/settings', () => {
  it('lets any authorised user read settings', async () => {
    await assertSucceeds(getDoc(doc(asUser(env, UID.counselor), paths.settings())));
  });

  it('rejects a counselor writing settings', async () => {
    await assertFails(setDoc(doc(asUser(env, UID.counselor), paths.settings()), settingsDoc()));
  });

  it('lets core write settings', async () => {
    await assertSucceeds(setDoc(doc(asUser(env, UID.core), paths.settings()), settingsDoc()));
  });

  it('rejects a window smaller than the threshold it gates', async () => {
    const db = asUser(env, UID.core);
    await assertFails(
      setDoc(
        doc(db, paths.settings()),
        settingsDoc({ predictiveMinAttended: 4, predictiveOfLastN: 3 }),
      ),
    );
  });

  it('rejects a zero threshold', async () => {
    const db = asUser(env, UID.core);
    await assertFails(
      setDoc(
        doc(db, paths.settings()),
        settingsDoc({ predictiveMinAttended: 0, predictiveOfLastN: 3 }),
      ),
    );
  });
});

/**
 * The Planning Center settings, which are the closest thing Tally has to a
 * control that reaches outside itself: they decide which children the app can
 * see, and how much of the church's permanent database it may write to.
 */
describe('config/planningCenter', () => {
  it('lets core read and write the settings', async () => {
    const db = asUser(env, UID.core);
    await assertSucceeds(setDoc(doc(db, paths.planningCenter()), pcoConfigDoc()));
    await assertSucceeds(getDoc(doc(db, paths.planningCenter())));
  });

  it('keeps it away from counselors entirely', async () => {
    // Nothing a door volunteer's screen does depends on this document — the
    // server resolves the configuration before answering any callable — so
    // there is no reason for their device to hold it.
    const db = asUser(env, UID.counselor);
    await assertFails(getDoc(doc(db, paths.planningCenter())));
    await assertFails(setDoc(doc(db, paths.planningCenter()), pcoConfigDoc()));
  });

  it('rejects a write-back mode nobody wrote code for', async () => {
    // The stakes are asymmetric: an unrecognised mode that fell through to
    // `full` would start editing the church's real people database.
    await assertFails(
      setDoc(
        doc(asUser(env, UID.core), paths.planningCenter()),
        pcoConfigDoc({ writeBack: 'everything' as never }),
      ),
    );
  });

  it('rejects a grade band outside the grades the app understands', async () => {
    const db = asUser(env, UID.core);
    // -1 is Pre-K, the bottom of the range; -2 is nothing.
    await assertFails(setDoc(doc(db, paths.planningCenter()), pcoConfigDoc({ minGrade: -2 })));
    await assertFails(setDoc(doc(db, paths.planningCenter()), pcoConfigDoc({ maxGrade: 13 })));
    await assertSucceeds(setDoc(doc(db, paths.planningCenter()), pcoConfigDoc({ minGrade: -1 })));
  });

  it('rejects a band whose top is below its bottom', async () => {
    await assertFails(
      setDoc(
        doc(asUser(env, UID.core), paths.planningCenter()),
        pcoConfigDoc({ minGrade: 10, maxGrade: 8 }),
      ),
    );
  });

  it('refuses to let a cache become a mirror', async () => {
    const db = asUser(env, UID.core);
    await assertFails(setDoc(doc(db, paths.planningCenter()), pcoConfigDoc({ cacheTtlSeconds: 86_400 })));
    await assertFails(setDoc(doc(db, paths.planningCenter()), pcoConfigDoc({ cacheTtlSeconds: -1 })));
  });

  it('stops the core team pointing Tally at another host', async () => {
    /*
     * The API root decides where the church's Personal Access Token gets sent
     * on every request. Core team runs the ministry; choosing the address the
     * credentials travel to is an admin decision.
     */
    await assertFails(
      setDoc(
        doc(asUser(env, UID.core), paths.planningCenter()),
        pcoConfigDoc({ baseUrl: 'https://not-planning-center.example/people/v2' }),
      ),
    );
  });

  it('lets an admin set the API root, and only to an http(s) address', async () => {
    const db = asUser(env, UID.admin);
    await assertSucceeds(
      setDoc(doc(db, paths.planningCenter()), pcoConfigDoc({ baseUrl: 'https://proxy.example.org/people/v2' })),
    );
    await assertFails(
      setDoc(doc(db, paths.planningCenter()), pcoConfigDoc({ baseUrl: 'ftp://files.example.org' })),
    );
  });

  it('lets core keep editing everything else once an admin has set the root', async () => {
    // The guard is on *changing* the address, not on the document containing
    // one: otherwise one admin decision would lock the core team out of the
    // roster settings for good.
    await env.withSecurityRulesDisabled(async (context) => {
      await setDoc(
        doc(context.firestore(), paths.planningCenter()),
        pcoConfigDoc({ baseUrl: 'https://proxy.example.org/people/v2' }),
      );
    });

    await assertSucceeds(
      setDoc(
        doc(asUser(env, UID.core), paths.planningCenter()),
        pcoConfigDoc({ baseUrl: 'https://proxy.example.org/people/v2', minGrade: 7 }),
      ),
    );
  });

  it('never lets credentials into the document, whoever is asking', async () => {
    /*
     * The token pair lives in Secret Manager. A document a browser can write is
     * a document a browser can read, so an admin who could stash credentials
     * here would be handing them to every core-team device that opens Settings.
     */
    await assertFails(
      setDoc(doc(asUser(env, UID.admin), paths.planningCenter()), {
        ...pcoConfigDoc(),
        appId: 'app-id',
        secret: 'secret',
      }),
    );
  });
});

/**
 * The Attendees configuration document — the `config/planningCenter`
 * reasoning applied to the second backend, with the same sharp edge: the
 * base URL decides where the integration token gets sent.
 */
describe('config/attendees32', () => {
  it('lets core read and write the settings', async () => {
    const db = asUser(env, UID.core);
    await assertSucceeds(setDoc(doc(db, paths.attendees32()), a32ConfigDoc()));
    await assertSucceeds(getDoc(doc(db, paths.attendees32())));
  });

  it('keeps it away from counselors entirely', async () => {
    const db = asUser(env, UID.counselor);
    await assertFails(getDoc(doc(db, paths.attendees32())));
    await assertFails(setDoc(doc(db, paths.attendees32()), a32ConfigDoc()));
  });

  it('rejects a write-back mode nobody wrote code for', async () => {
    await assertFails(
      setDoc(doc(asUser(env, UID.core), paths.attendees32()), a32ConfigDoc({ writeBack: 'everything' })),
    );
  });

  it('rejects a grade band outside the grades the app understands', async () => {
    const db = asUser(env, UID.core);
    // Parity with the Planning Center band above, on the same range.
    await assertFails(setDoc(doc(db, paths.attendees32()), a32ConfigDoc({ minGrade: -2 })));
    await assertFails(setDoc(doc(db, paths.attendees32()), a32ConfigDoc({ maxGrade: 13 })));
    await assertSucceeds(setDoc(doc(db, paths.attendees32()), a32ConfigDoc({ minGrade: -1 })));
  });

  it('refuses to let a cache become a mirror', async () => {
    await assertFails(
      setDoc(
        doc(asUser(env, UID.core), paths.attendees32()),
        a32ConfigDoc({ cacheTtlSeconds: 86_400 }),
      ),
    );
  });

  it('stops the core team pointing Tally at another host', async () => {
    // Every Attendees request carries the integration token; the address it
    // travels to is an admin decision, exactly like the Planning Center root.
    await assertFails(
      setDoc(
        doc(asUser(env, UID.core), paths.attendees32()),
        a32ConfigDoc({ baseUrl: 'https://attendees.example.org' }),
      ),
    );
  });

  it('lets an admin set the host, and only to an http(s) address', async () => {
    const db = asUser(env, UID.admin);
    await assertSucceeds(
      setDoc(doc(db, paths.attendees32()), a32ConfigDoc({ baseUrl: 'https://attendees.example.org' })),
    );
    await assertFails(
      setDoc(doc(db, paths.attendees32()), a32ConfigDoc({ baseUrl: 'ftp://files.example.org' })),
    );
  });

  it('never lets the token into the document, whoever is asking', async () => {
    await assertFails(
      setDoc(doc(asUser(env, UID.admin), paths.attendees32()), {
        ...a32ConfigDoc(),
        token: 'drf-token',
      }),
    );
  });
});

/** Cross-backend settings: one enum, closed shape, core-owned. */
describe('config/backends', () => {
  it('lets core choose where new students get pushed', async () => {
    const db = asUser(env, UID.core);
    await assertSucceeds(
      setDoc(doc(db, paths.backends()), { defaultPushBackend: 'a32', updatedAt: serverTimestamp(), updatedBy: UID.core }),
    );
    await assertSucceeds(getDoc(doc(db, paths.backends())));
  });

  it('rejects a backend nobody wrote code for', async () => {
    await assertFails(
      setDoc(doc(asUser(env, UID.core), paths.backends()), { defaultPushBackend: 'other' }),
    );
  });

  it('keeps the shape closed', async () => {
    await assertFails(
      setDoc(doc(asUser(env, UID.core), paths.backends()), {
        defaultPushBackend: 'pco',
        token: 'stashed',
      }),
    );
  });

  it('keeps it away from counselors', async () => {
    const db = asUser(env, UID.counselor);
    await assertFails(getDoc(doc(db, paths.backends())));
    await assertFails(setDoc(doc(db, paths.backends()), { defaultPushBackend: 'pco' }));
  });
});

/**
 * The print server: the address the core team can see, and the token nobody
 * can. Both are written by a function, so every client write is refused — the
 * one way to keep "the token is never in a client-readable document" a fact
 * the database enforces rather than a habit.
 */
describe('config/printServer', () => {
  const stored = { url: 'wss://print.church.example/ws', rev: 1, updatedBy: UID.core };

  it('lets core read the address and nobody write it', async () => {
    await assertSucceeds(getDoc(doc(asUser(env, UID.core), paths.printServer())));
    await assertFails(setDoc(doc(asUser(env, UID.core), paths.printServer()), stored));
    await assertFails(setDoc(doc(asUser(env, UID.admin), paths.printServer()), stored));
  });

  it('keeps the address away from counselors and kiosks', async () => {
    // A kiosk is handed the address by `getKioskEvents`, with the token; it
    // has no business reading the document the core team edits from.
    await assertFails(getDoc(doc(asUser(env, UID.counselor), paths.printServer())));
    await assertFails(getDoc(doc(asKioskDevice(env, DEVICE.live), paths.printServer())));
  });
});

describe('private/printServer', () => {
  it('is read by no identity at all', async () => {
    for (const db of [
      asUser(env, UID.admin),
      asUser(env, UID.core),
      asUser(env, UID.counselor),
      asKioskDevice(env, DEVICE.live),
      asAnonymous(env),
    ]) {
      await assertFails(getDoc(doc(db, paths.printServerSecret())));
      await assertFails(setDoc(doc(db, paths.printServerSecret()), { token: 'bql_x' }));
    }
  });
});

/*
 * `config/pcoSync` and `accessRoster` had their own suites here.
 *
 * Both collections are gone: there is no scheduled sync to track, and the
 * allowlist is a live Planning Center lookup rather than a mirrored list. The
 * "default deny" suite below is what now covers them — an attempt to write
 * either path is an unmodelled collection, which is exactly the right answer.
 */

/**
 * Which nights nobody came to.
 *
 * Derived data with a counselor's name on the writes, which is unusual enough in
 * this ruleset to be worth pinning. The justification is that every claim in the
 * document can be re-derived from registers the same counselor may already read,
 * so the worst a forged entry can do is cost the reads it was meant to save — but
 * that only holds while the document stays derived, so the shape is checked and
 * wholesale deletion is refused.
 */
describe('upstreamEdits', () => {
  /**
   * A browser may ask for work and may never claim work was done.
   *
   * Everything below is that one sentence, tested from both sides: the shape a
   * fresh job has to have, and every field a client would have to lie about to
   * pretend a job had run.
   */
  const editPath = (id = 'edit-1') => `${COLLECTIONS.upstreamEdits}/${id}`;

  const job = (over: Record<string, unknown> = {}) => ({
    studentId: ID.student,
    patch: { lastName: 'Chen-Ito' },
    baseline: { lastName: 'Chen' },
    state: 'queued',
    attempts: 0,
    nextAttemptAt: null,
    leaseUntil: null,
    failure: null,
    message: null,
    field: null,
    observed: null,
    primaryPersonId: null,
    primaryName: null,
    createdAt: serverTimestamp(),
    createdBy: UID.core,
    createdByName: 'Dana Ruiz',
    updatedAt: serverTimestamp(),
    startedAt: null,
    settledAt: null,
    ...over,
  });

  it('lets the core team queue an edit', async () => {
    const db = asUser(env, UID.core);
    await assertSucceeds(setDoc(doc(db, editPath()), job()));
  });

  /**
   * A counselor's one screen is check-in, and nothing on it reaches the
   * church's people database. The listener is never even opened for them.
   */
  it('refuses a counselor, on read and on write', async () => {
    const db = asUser(env, UID.counselor);
    await assertFails(setDoc(doc(db, editPath()), job()));
    await assertFails(getDoc(doc(db, editPath())));
  });

  it('refuses a job somebody else claims to have queued', async () => {
    const db = asUser(env, UID.core);
    await assertFails(setDoc(doc(db, editPath()), job({ createdBy: UID.admin })));
  });

  /** Every one of these is a client pretending the drain has already run. */
  it('refuses a job that arrives already done', async () => {
    const db = asUser(env, UID.core);
    await assertFails(setDoc(doc(db, editPath()), job({ state: 'landed' })));
    await assertFails(setDoc(doc(db, editPath()), job({ attempts: 3 })));
    await assertFails(setDoc(doc(db, editPath()), job({ failure: 'auth' })));
    await assertFails(setDoc(doc(db, editPath()), job({ message: 'Saved.' })));
    await assertFails(setDoc(doc(db, editPath()), job({ primaryPersonId: '377' })));
    await assertFails(setDoc(doc(db, editPath()), job({ settledAt: serverTimestamp() })));
  });

  it('refuses a job with nothing in it to do', async () => {
    const db = asUser(env, UID.core);
    await assertFails(setDoc(doc(db, editPath()), job({ patch: {} })));
  });

  /**
   * The queue may not carry `status`. Who is on the roster is Tally's own list
   * and is never written upstream in any mode, so a job that could name it
   * would be a way to reach the church's database with a decision that was
   * never theirs.
   */
  it('refuses a field the queue does not carry', async () => {
    const db = asUser(env, UID.core);
    await assertFails(setDoc(doc(db, editPath()), job({ patch: { status: 'inactive' } })));
    await assertFails(setDoc(doc(db, editPath()), job({ patch: { notes: 'anything' } })));
  });

  it('refuses a grade outside Pre-K to 12', async () => {
    const db = asUser(env, UID.core);
    await assertFails(setDoc(doc(db, editPath()), job({ patch: { grade: 13 } })));
    await assertFails(setDoc(doc(db, editPath()), job({ patch: { grade: -2 } })));
    await assertSucceeds(setDoc(doc(db, editPath('pre-k')), job({ patch: { grade: -1 } })));
  });

  it('carries gender, as male or female only', async () => {
    const db = asUser(env, UID.core);
    await assertSucceeds(setDoc(doc(db, editPath('gender')), job({ patch: { gender: 'female' } })));
    await assertFails(setDoc(doc(db, editPath()), job({ patch: { gender: null } })));
    await assertFails(setDoc(doc(db, editPath()), job({ patch: { gender: 'X' } })));
  });

  it('lets a leader cancel a job nothing has claimed', async () => {
    const db = asUser(env, UID.core);
    await assertSucceeds(setDoc(doc(db, editPath()), job()));
    await assertSucceeds(
      updateDoc(doc(db, editPath()), {
        state: 'cancelled',
        updatedAt: serverTimestamp(),
        settledAt: serverTimestamp(),
      }),
    );
  });

  /**
   * The patch may already be on its way, so a cancel here cannot keep its
   * promise — and the screen does not offer one.
   */
  it('refuses a cancel once a worker holds it', async () => {
    await env.withSecurityRulesDisabled(async (context) => {
      await setDoc(doc(context.firestore(), editPath()), job({ state: 'sending' }));
    });
    const db = asUser(env, UID.core);
    await assertFails(
      updateDoc(doc(db, editPath()), { state: 'cancelled', updatedAt: serverTimestamp() }),
    );
  });

  it('lets a leader send a refused edit again', async () => {
    await env.withSecurityRulesDisabled(async (context) => {
      await setDoc(
        doc(context.firestore(), editPath()),
        job({ state: 'failed', attempts: 8, failure: 'validation', message: 'No.' }),
      );
    });
    const db = asUser(env, UID.core);
    await assertSucceeds(
      updateDoc(doc(db, editPath()), {
        state: 'queued',
        attempts: 0,
        failure: null,
        message: null,
        field: null,
        nextAttemptAt: null,
        leaseUntil: null,
        settledAt: null,
        updatedAt: serverTimestamp(),
      }),
    );
  });

  it('refuses a retry that also rewrites what the edit says', async () => {
    await env.withSecurityRulesDisabled(async (context) => {
      await setDoc(doc(context.firestore(), editPath()), job({ state: 'failed', attempts: 8 }));
    });
    const db = asUser(env, UID.core);
    await assertFails(
      updateDoc(doc(db, editPath()), {
        state: 'queued',
        attempts: 0,
        patch: { lastName: 'Somebody Else' },
        updatedAt: serverTimestamp(),
      }),
    );
  });

  /** The sweeper owns removal: a job a client could delete is one whose
      failure a client could hide. */
  it('refuses a delete from anybody', async () => {
    await env.withSecurityRulesDisabled(async (context) => {
      await setDoc(doc(context.firestore(), editPath()), job());
    });
    await assertFails(deleteDoc(doc(asUser(env, UID.core), editPath())));
    await assertFails(deleteDoc(doc(asUser(env, UID.admin), editPath())));
  });
});

describe('skippedNights', () => {
  const chain = ID.series;
  const registry = (over: Record<string, unknown> = {}) => ({
    chainKey: chain,
    skipped: [],
    examinedFrom: Timestamp.fromDate(new Date('2025-08-02T00:00:00Z')),
    updatedAt: serverTimestamp(),
    ...over,
  });

  it('lets a counselor write down a chain it has just examined', async () => {
    const db = asUser(env, UID.counselor);
    await assertSucceeds(
      setDoc(doc(db, paths.skippedNights(chain)), registry({ skipped: ['event-1'] })),
    );
  });

  it('lets a counselor clear one night without touching the rest', async () => {
    const db = asUser(env, UID.counselor);
    await assertSucceeds(
      setDoc(doc(db, paths.skippedNights(chain)), registry({ skipped: ['event-1'] })),
    );
    await assertSucceeds(
      setDoc(
        doc(db, paths.skippedNights(chain)),
        { chainKey: chain, skipped: arrayRemove('event-1'), updatedAt: serverTimestamp() },
        { merge: true },
      ),
    );
  });

  it('lets any active member read it', async () => {
    await assertSucceeds(getDoc(doc(asUser(env, UID.counselor), paths.skippedNights(chain))));
    await assertSucceeds(getDoc(doc(asUser(env, UID.core), paths.skippedNights(chain))));
  });

  it('refuses somebody with no active membership', async () => {
    await assertFails(getDoc(doc(asUser(env, UID.inactive), paths.skippedNights(chain))));
    await assertFails(
      setDoc(doc(asUser(env, UID.inactive), paths.skippedNights(chain)), registry()),
    );
    await assertFails(setDoc(doc(asAnonymous(env), paths.skippedNights(chain)), registry()));
  });

  it('refuses a document filed under the wrong chain', async () => {
    // The id is the chain. A document whose body disagrees with its path would
    // answer for a gathering it is not about.
    const db = asUser(env, UID.counselor);
    await assertFails(
      setDoc(doc(db, paths.skippedNights(chain)), registry({ chainKey: 'some-other-chain' })),
    );
  });

  it('refuses a skipped list that is not a list', async () => {
    const db = asUser(env, UID.counselor);
    await assertFails(
      setDoc(doc(db, paths.skippedNights(chain)), registry({ skipped: 'event-1' })),
    );
  });

  it('refuses a watermark that is not a timestamp', async () => {
    // The watermark is what separates "nobody came" from "nobody has looked".
    // A string there would be read as no coverage at best and misread at worst.
    const db = asUser(env, UID.counselor);
    await assertFails(
      setDoc(doc(db, paths.skippedNights(chain)), registry({ examinedFrom: 'last August' })),
    );
  });

  it('refuses deleting the whole chain, even for an admin', async () => {
    // Forgetting the document silently un-examines a year. Correcting one night
    // is removing one night.
    await assertSucceeds(
      setDoc(doc(asUser(env, UID.counselor), paths.skippedNights(chain)), registry()),
    );
    await assertFails(deleteDoc(doc(asUser(env, UID.admin), paths.skippedNights(chain))));
  });
});

describe('transitions', () => {
  const chain = ID.series;
  const path = paths.transition(chain, ID.student);
  const release = (over: Record<string, unknown> = {}) => ({
    chainKey: chain,
    studentId: ID.student,
    reason: 'moved-on',
    note: null,
    releasedBy: UID.core,
    releasedByName: 'Dana Ruiz',
    releasedAt: serverTimestamp(),
    ...over,
  });

  it('lets core release a student from a gathering, and change the answer', async () => {
    const db = asUser(env, UID.core);
    await assertSucceeds(setDoc(doc(db, path), release()));
    // Re-performing the act replaces the one document — a changed mind about
    // the reason, with a note, is the same address.
    await assertSucceeds(setDoc(doc(db, path), release({ reason: 'departed', note: 'graduated' })));
  });

  it('refuses a counselor — who a gathering expects is the call list’s own rank', async () => {
    const db = asUser(env, UID.counselor);
    await assertFails(setDoc(doc(db, path), release({ releasedBy: UID.counselor })));
  });

  it('refuses a document filed under the wrong pair', async () => {
    // The composite id is the address and the fields are the claim; a document
    // disagreeing with its own path would answer for a pair it is not about.
    const db = asUser(env, UID.core);
    await assertFails(
      setDoc(doc(db, paths.transition(chain, 'someone-else')), release()),
    );
    await assertFails(setDoc(doc(db, path), release({ chainKey: 'another-chain' })));
  });

  it('refuses a forged author', async () => {
    // The ledger says who decided; that has to be the session that wrote it.
    const db = asUser(env, UID.core);
    await assertFails(setDoc(doc(db, path), release({ releasedBy: UID.admin })));
  });

  it('refuses any reason outside the two that differ in effect', async () => {
    const db = asUser(env, UID.core);
    await assertFails(setDoc(doc(db, path), release({ reason: 'other' })));
    await assertFails(setDoc(doc(db, path), release({ reason: null })));
  });

  it('refuses extra keys — a seed cannot be smuggled onto the record', async () => {
    const db = asUser(env, UID.core);
    await assertFails(setDoc(doc(db, path), release({ seeded: true })));
  });

  it('lets core undo, and nobody below', async () => {
    await assertSucceeds(setDoc(doc(asUser(env, UID.core), path), release()));
    await assertFails(deleteDoc(doc(asUser(env, UID.counselor), path)));
    await assertSucceeds(deleteDoc(doc(asUser(env, UID.core), path)));
  });

  it('lets any active member read it, and nobody outside', async () => {
    await assertSucceeds(setDoc(doc(asUser(env, UID.core), path), release()));
    await assertSucceeds(getDoc(doc(asUser(env, UID.counselor), path)));
    await assertFails(getDoc(doc(asUser(env, UID.inactive), path)));
    await assertFails(getDoc(doc(asAnonymous(env), path)));
  });
});

/**
 * Who may work one gathering.
 *
 * This block governs the access list itself, not the gatherings it protects —
 * the gates on `events`, `attendance` and `rsvps` are tested where they live.
 * The distinction matters because the interesting failures here are about
 * *changing the fence*, and a fence somebody outside can move is not a fence.
 *
 * `sunday-school` is seeded restricted to `counselor` and `core`. `outsider`
 * and `outsiderCore` are active members in good standing who are simply not on
 * it, which is what separates this fence from the app's front door.
 */
describe('eventAccess', () => {
  const chain = ID.restrictedSeries;
  const openChain = ID.series;

  const acl = (over: Record<string, unknown> = {}) => ({
    chainKey: chain,
    restricted: true,
    members: [UID.counselor, UID.core],
    updatedAt: serverTimestamp(),
    updatedBy: UID.core,
    ...over,
  });

  describe('reading it', () => {
    it('is readable by any active member, including one not on the gathering', async () => {
      // This is what lets the locked screen say "Miriam or Dana can add you"
      // instead of just refusing. Locked, not hidden.
      await assertSucceeds(getDoc(doc(asUser(env, UID.outsider), paths.eventAccess(chain))));
      await assertSucceeds(getDoc(doc(asUser(env, UID.counselor), paths.eventAccess(chain))));
    });

    it('refuses somebody with no active membership', async () => {
      await assertFails(getDoc(doc(asUser(env, UID.inactive), paths.eventAccess(chain))));
      await assertFails(getDoc(doc(asAnonymous(env), paths.eventAccess(chain))));
    });
  });

  describe('restricting a gathering that was open', () => {
    it('lets a core member close one, keeping themselves on it', async () => {
      const db = asUser(env, UID.core);
      await assertSucceeds(
        setDoc(doc(db, paths.eventAccess(openChain)), acl({ chainKey: openChain })),
      );
    });

    it('refuses a counselor', async () => {
      // Adding somebody to a gathering you work hands out access you already
      // have. Closing one takes access away from everybody else, which is a
      // decision about the gathering rather than about a person.
      const db = asUser(env, UID.counselor);
      await assertFails(
        setDoc(
          doc(db, paths.eventAccess(openChain)),
          acl({ chainKey: openChain, members: [UID.counselor], updatedBy: UID.counselor }),
        ),
      );
    });

    it('refuses closing the door from outside it', async () => {
      // The lockout this feature makes easiest: restrict Friday Fellowship,
      // leave yourself off, and nobody below an admin can reopen it — because
      // reopening requires being on it.
      const db = asUser(env, UID.core);
      await assertFails(
        setDoc(
          doc(db, paths.eventAccess(openChain)),
          acl({ chainKey: openChain, members: [UID.counselor] }),
        ),
      );
    });

    it('refuses a document that claims nothing', async () => {
      // `restricted: false` with no prior document is a no-op that would cost
      // a billed read on every gated request forever. Absence is how a
      // gathering says it is open.
      const db = asUser(env, UID.core);
      await assertFails(
        setDoc(
          doc(db, paths.eventAccess(openChain)),
          acl({ chainKey: openChain, restricted: false }),
        ),
      );
    });

    it('refuses a document filed under the wrong chain', async () => {
      const db = asUser(env, UID.core);
      await assertFails(setDoc(doc(db, paths.eventAccess(openChain)), acl()));
    });

    it('refuses signing somebody else name to the write', async () => {
      const db = asUser(env, UID.core);
      await assertFails(
        setDoc(
          doc(db, paths.eventAccess(openChain)),
          acl({ chainKey: openChain, updatedBy: UID.admin }),
        ),
      );
    });

    it('refuses a malformed list', async () => {
      const db = asUser(env, UID.core);

      for (const over of [
        { members: UID.core },
        { members: Array.from({ length: 201 }, (_, i) => `uid-${i}`).concat(UID.core) },
        { restricted: 'yes' },
        { updatedAt: 'now' },
      ]) {
        await assertFails(
          setDoc(doc(db, paths.eventAccess(openChain)), acl({ chainKey: openChain, ...over })),
        );
      }
    });
  });

  describe('adding somebody', () => {
    it('lets a counselor already on it add another', async () => {
      // Priya is on Friday Fellowship, Jo turns up at the door, and Priya adds
      // her without finding an admin. The permissive half, working as intended.
      const db = asUser(env, UID.counselor);
      await assertSucceeds(
        updateDoc(doc(db, paths.eventAccess(chain)), {
          members: [UID.counselor, UID.core, UID.outsider],
          updatedAt: serverTimestamp(),
          updatedBy: UID.counselor,
        }),
      );
    });

    it('refuses a counselor who is not on it', async () => {
      // Otherwise the fence is a door with the handle on the outside.
      const db = asUser(env, UID.outsider);
      await assertFails(
        updateDoc(doc(db, paths.eventAccess(chain)), {
          members: [UID.counselor, UID.core, UID.outsider],
          updatedAt: serverTimestamp(),
          updatedBy: UID.outsider,
        }),
      );
    });

    it('refuses a core member who is not on it', async () => {
      // Rank is not a way in. Core removes and reopens, but only on the
      // gatherings they work; the break-glass is admin.
      const db = asUser(env, UID.outsiderCore);
      await assertFails(
        updateDoc(doc(db, paths.eventAccess(chain)), {
          members: [UID.counselor, UID.core, UID.outsiderCore],
          updatedAt: serverTimestamp(),
          updatedBy: UID.outsiderCore,
        }),
      );
    });
  });

  describe('removing somebody', () => {
    it('lets a core member on it remove a helper', async () => {
      const db = asUser(env, UID.core);
      await assertSucceeds(
        updateDoc(doc(db, paths.eventAccess(chain)), {
          members: [UID.core],
          updatedAt: serverTimestamp(),
          updatedBy: UID.core,
        }),
      );
    });

    it('refuses a counselor, who may only add', async () => {
      // Not symmetric with adding: a counselor handing out the access they
      // have is one thing, a counselor evicting the person who set the
      // gathering up is another.
      const db = asUser(env, UID.counselor);
      await assertFails(
        updateDoc(doc(db, paths.eventAccess(chain)), {
          members: [UID.counselor],
          updatedAt: serverTimestamp(),
          updatedBy: UID.counselor,
        }),
      );
    });

    it('refuses removing yourself, whatever your rank', async () => {
      // Same lockout as closing the door from outside, arrived at one edit
      // later.
      const db = asUser(env, UID.core);
      await assertFails(
        updateDoc(doc(db, paths.eventAccess(chain)), {
          members: [UID.counselor],
          updatedAt: serverTimestamp(),
          updatedBy: UID.core,
        }),
      );
    });
  });

  describe('reopening it', () => {
    it('lets a core member on it reopen, keeping the list', async () => {
      // Keeping the list is the point: changing your mind twice should not
      // mean rebuilding four names from memory.
      const db = asUser(env, UID.core);
      await assertSucceeds(
        updateDoc(doc(db, paths.eventAccess(chain)), {
          restricted: false,
          members: [UID.counselor, UID.core],
          updatedAt: serverTimestamp(),
          updatedBy: UID.core,
        }),
      );
    });

    it('refuses a counselor, who may not flip the switch', async () => {
      const db = asUser(env, UID.counselor);
      await assertFails(
        updateDoc(doc(db, paths.eventAccess(chain)), {
          restricted: false,
          members: [UID.counselor, UID.core],
          updatedAt: serverTimestamp(),
          updatedBy: UID.counselor,
        }),
      );
    });

    it('refuses deleting the document, even for an admin', async () => {
      // Deleting reopens the gathering to everybody — the same outcome as
      // `restricted: false`, reached by a verb the rules would have handed
      // over for free had this been written `allow write:`.
      await assertFails(deleteDoc(doc(asUser(env, UID.admin), paths.eventAccess(chain))));
      await assertFails(deleteDoc(doc(asUser(env, UID.core), paths.eventAccess(chain))));
    });
  });

  describe('the break-glass', () => {
    it('lets an admin who is not on it fix a lockout', async () => {
      // The scenario: one core member restricted the gathering the whole
      // ministry works and left everybody off. Somebody has to be able to undo
      // that without a database console.
      const db = asUser(env, UID.admin);
      await assertSucceeds(
        updateDoc(doc(db, paths.eventAccess(chain)), {
          restricted: false,
          members: [UID.counselor, UID.core],
          updatedAt: serverTimestamp(),
          updatedBy: UID.admin,
        }),
      );
    });

    it('lets an admin rewrite the list without joining it', async () => {
      // An admin tidying somebody else's gathering is not locking themselves
      // out, because they never needed to be on it.
      const db = asUser(env, UID.admin);
      await assertSucceeds(
        updateDoc(doc(db, paths.eventAccess(chain)), {
          members: [UID.core],
          updatedAt: serverTimestamp(),
          updatedBy: UID.admin,
        }),
      );
    });
  });
});

/**
 * The gates themselves — what an access list actually closes.
 *
 * Everything above tests the fence; this tests what stands behind it. The
 * shape of every case is the same pair: `outsider` is refused on
 * `sunday-school`, and the identical operation on `event-1` — which nobody has
 * restricted — still succeeds. The second half is the one that matters most. A
 * feature that protects a restricted gathering by breaking every open one is
 * not a feature.
 */
describe('asking to be added', () => {
  /*
   * The thinnest thing that works, on purpose. What these pin is that it can
   * never become a workflow by accident: nobody writes an ask for somebody
   * else, nobody deletes one, and clearing marks rather than erases — which is
   * the only reason the asker can tell "nobody looked" from "somebody said no".
   */
  const ask = (chainKey: string = ID.restrictedSeries, uid: string = UID.outsider) => ({
    chainKey,
    uid,
    name: 'Sam Whitfield',
    askedAt: serverTimestamp(),
  });
  const at = (db: Firestore, chainKey: string = ID.restrictedSeries, uid: string = UID.outsider) =>
    doc(db, paths.accessRequest(chainKey, uid));

  async function seedAsk(
    chainKey: string = ID.restrictedSeries,
    uid: string = UID.outsider,
    answer: {
      askedAt?: Timestamp;
      clearedBy?: string;
      clearedAt?: Timestamp;
      added?: boolean;
    } = {},
  ): Promise<void> {
    await env.withSecurityRulesDisabled(async (context) => {
      const db = context.firestore() as unknown as Firestore;
      await setDoc(doc(db, paths.accessRequest(chainKey, uid)), {
        chainKey,
        uid,
        name: 'Sam Whitfield',
        askedAt: Timestamp.fromDate(new Date('2026-02-13T19:00:00Z')),
        ...answer,
      });
    });
  }

  const hoursAgo = (hours: number) => Timestamp.fromMillis(Date.now() - hours * 3_600_000);

  /** Sam's ask, cleared by a leader on the gathering that many hours ago. */
  const seedCleared = (hours: number, chainKey?: string, uid?: string) =>
    seedAsk(chainKey, uid, { clearedBy: UID.counselor, clearedAt: hoursAgo(hours) });

  it('is written by the person asking, about a gathering they are not on', async () => {
    await assertSucceeds(setDoc(at(asUser(env, UID.outsider)), ask()));
  });

  it('is not written for somebody else, however senior the writer', async () => {
    // A row somebody else can create is a name on a roster that the person
    // named never put there.
    await assertFails(
      setDoc(at(asUser(env, UID.admin), ID.restrictedSeries, UID.outsider), ask()),
    );
    await assertFails(
      setDoc(
        at(asUser(env, UID.outsider), ID.restrictedSeries, UID.outsiderCore),
        ask(ID.restrictedSeries, UID.outsiderCore),
      ),
    );
  });

  it('is not written about a gathering the asker can already work', async () => {
    // Noise on somebody else's screen: `counselor` is on the restricted chain,
    // and every member can work an unrestricted one.
    await assertFails(setDoc(at(asUser(env, UID.counselor)), ask()));
    await assertFails(
      setDoc(at(asUser(env, UID.outsider), ID.series, UID.outsider), ask(ID.series)),
    );
  });

  it('cannot carry a clear it was born with, or an id that is not the pair', async () => {
    const db = asUser(env, UID.outsider);
    await assertFails(
      setDoc(at(db), { ...ask(), clearedBy: UID.core, clearedAt: serverTimestamp() }),
    );
    await assertFails(setDoc(doc(db, `accessRequests/whatever`), ask()));
  });

  it('is read by any active member, and by nobody outside the team', async () => {
    await seedAsk();
    await assertSucceeds(getDoc(at(asUser(env, UID.counselor))));
    await assertSucceeds(getDocs(collection(asUser(env, UID.core), paths.accessRequestsCollection())));
    await assertFails(getDoc(at(asUser(env, UID.stranger))));
    await assertFails(getDoc(at(asUser(env, UID.inactive))));
  });

  it('is cleared by somebody on the gathering, and not by the asker', async () => {
    // Taking it back would let them ask all evening with nobody answering, and
    // put their own name where a leader's no was.
    await seedAsk();
    await assertSucceeds(
      updateDoc(at(asUser(env, UID.counselor)), {
        clearedBy: UID.counselor,
        clearedAt: serverTimestamp(),
      }),
    );

    await seedAsk(ID.restrictedSeries, UID.outsiderCore);
    await assertFails(
      updateDoc(at(asUser(env, UID.outsiderCore), ID.restrictedSeries, UID.outsiderCore), {
        clearedBy: UID.outsiderCore,
        clearedAt: serverTimestamp(),
      }),
    );
  });

  it('is not cleared by a bystander, nor in somebody else’s name', async () => {
    await seedAsk();
    await assertFails(
      updateDoc(at(asUser(env, UID.outsiderCore)), {
        clearedBy: UID.outsiderCore,
        clearedAt: serverTimestamp(),
      }),
    );
    await assertFails(
      updateDoc(at(asUser(env, UID.counselor)), {
        clearedBy: UID.core,
        clearedAt: serverTimestamp(),
      }),
    );
  });

  it('is never rewritten under cover of a clear', async () => {
    await seedAsk();
    await assertFails(
      updateDoc(at(asUser(env, UID.counselor)), {
        clearedBy: UID.counselor,
        clearedAt: serverTimestamp(),
        name: 'Somebody else',
      }),
    );
  });

  /** Asking again: the moment moves, and the answer stays on the row. */
  const again = (over: Record<string, unknown> = {}) => ({
    name: 'Sam Whitfield',
    askedAt: serverTimestamp(),
    ...over,
  });

  it('can be made again once an answer has stood for eight hours, and not before', async () => {
    const sam = asUser(env, UID.outsider);
    await seedCleared(7.9);
    await assertFails(updateDoc(at(sam), again()));

    await seedCleared(8.1);
    await assertSucceeds(updateDoc(at(sam), again()));
    // Once, until somebody answers that one too.
    await assertFails(updateDoc(at(sam), again()));
  });

  it('does not lose the answer to the last one', async () => {
    // Priya, who sees the new ask, is the one who needs to know Miriam said no.
    const sam = asUser(env, UID.outsider);
    await seedCleared(24);
    await assertFails(setDoc(at(sam), ask()));
    await assertFails(updateDoc(at(sam), again({ clearedBy: null, clearedAt: null })));
    await assertFails(
      updateDoc(at(sam), { clearedBy: UID.outsider, clearedAt: serverTimestamp() }),
    );
  });

  it('is answered again once it has been made again', async () => {
    await seedCleared(24);
    await assertSucceeds(updateDoc(at(asUser(env, UID.outsider)), again()));
    await assertSucceeds(
      updateDoc(at(asUser(env, UID.counselor)), {
        clearedBy: UID.counselor,
        clearedAt: serverTimestamp(),
      }),
    );
    await assertFails(updateDoc(at(asUser(env, UID.outsider)), again()));
  });

  it('keeps nobody waiting whose answer was a yes', async () => {
    // Added on Friday and taken off since: that was never a no.
    await seedAsk();
    await assertSucceeds(
      updateDoc(at(asUser(env, UID.counselor)), {
        clearedBy: UID.counselor,
        clearedAt: serverTimestamp(),
        added: true,
      }),
    );
    await assertSucceeds(updateDoc(at(asUser(env, UID.outsider)), again()));
  });

  it('does not take the asker’s word that they were added', async () => {
    await seedAsk();
    await assertFails(
      updateDoc(at(asUser(env, UID.outsider)), {
        clearedBy: UID.outsider,
        clearedAt: serverTimestamp(),
        added: true,
      }),
    );
  });

  it('waits the same eight hours when nobody has answered it', async () => {
    const sam = asUser(env, UID.outsider);
    await seedAsk(undefined, undefined, { askedAt: hoursAgo(7.9) });
    await assertFails(updateDoc(at(sam), again()));

    await seedAsk(undefined, undefined, { askedAt: hoursAgo(8.1) });
    await assertFails(setDoc(at(sam), { ...ask(), clearedBy: null }));
    await assertFails(updateDoc(at(sam), again({ askedAt: hoursAgo(9) })));
    await assertSucceeds(updateDoc(at(sam), again()));
    await assertFails(updateDoc(at(sam), again()));
  });

  it('is cleared at the moment it is cleared, whoever does it', async () => {
    // A backdated clear is a wait already served.
    await seedAsk();
    await assertFails(
      updateDoc(at(asUser(env, UID.counselor)), {
        clearedBy: UID.counselor,
        clearedAt: hoursAgo(24),
      }),
    );
  });

  it('is stamped with the moment it was made, the first time and again', async () => {
    const sam = asUser(env, UID.outsider);
    await assertFails(setDoc(at(sam), { ...ask(), askedAt: hoursAgo(-24) }));

    await seedCleared(24);
    await assertFails(updateDoc(at(sam), again({ askedAt: hoursAgo(-24) })));
    await assertFails(updateDoc(at(sam), again({ name: 'x'.repeat(121) })));
  });

  it('is asked again only by the person it is about', async () => {
    await seedCleared(24);
    for (const uid of [UID.admin, UID.counselor, UID.outsiderCore]) {
      await assertFails(updateDoc(at(asUser(env, uid)), again()));
    }
    await assertFails(
      updateDoc(at(asUser(env, UID.outsider)), again({ uid: UID.outsiderCore })),
    );
  });

  it('is not asked again by somebody who has been put on the gathering since', async () => {
    await seedCleared(24, ID.restrictedSeries, UID.counselor);
    await assertFails(
      updateDoc(at(asUser(env, UID.counselor), ID.restrictedSeries, UID.counselor), again()),
    );
  });

  it('is not asked again by somebody whose access has ended', async () => {
    await seedCleared(24, ID.restrictedSeries, UID.inactive);
    await assertFails(
      updateDoc(at(asUser(env, UID.inactive), ID.restrictedSeries, UID.inactive), again()),
    );
  });

  it('is not edited after the fact, however long the answer has stood', async () => {
    // Asking again is not a way to edit what was said the first time.
    await seedCleared(24);
    const sam = asUser(env, UID.outsider);
    await assertFails(updateDoc(at(sam), { name: 'Somebody else' }));
    await assertFails(setDoc(at(sam), { ...ask(), clearedBy: UID.core }));
  });

  it('is deleted by nobody: a clear that leaves no trace is what the mark prevents', async () => {
    await seedAsk();
    for (const uid of [UID.admin, UID.core, UID.counselor, UID.outsider]) {
      await assertFails(deleteDoc(at(asUser(env, uid))));
    }
  });
});

describe('working a restricted gathering', () => {
  const locked = ID.restrictedEvent;
  const open = ID.event;

  describe('the register', () => {
    it('refuses somebody who is not on the gathering', async () => {
      const db = asUser(env, UID.outsider);

      await assertFails(getDoc(doc(db, paths.attendance(locked, ID.student))));
      await assertFails(
        setDoc(
          doc(db, paths.attendance(locked, ID.otherStudent)),
          attendanceDoc({
            studentId: ID.otherStudent,
            eventId: locked,
            checkedInBy: UID.outsider,
          }),
        ),
      );
      await assertFails(deleteDoc(doc(db, paths.attendance(locked, ID.student))));
    });

    it('admits somebody who is', async () => {
      const db = asUser(env, UID.counselor);

      await assertSucceeds(getDocs(collection(db, paths.attendanceCollection(locked))));
      await assertSucceeds(
        setDoc(
          doc(db, paths.attendance(locked, ID.otherStudent)),
          attendanceDoc({
            studentId: ID.otherStudent,
            eventId: locked,
            checkedInBy: UID.counselor,
          }),
        ),
      );
    });

    it('leaves an unrestricted gathering exactly as it was', async () => {
      // The regression that matters most in the whole feature.
      const db = asUser(env, UID.outsider);

      await assertSucceeds(getDocs(collection(db, paths.attendanceCollection(open))));
      await assertSucceeds(
        setDoc(
          doc(db, paths.attendance(open, ID.otherStudent)),
          attendanceDoc({ studentId: ID.otherStudent, checkedInBy: UID.outsider }),
        ),
      );
    });

    it('lets an admin through regardless', async () => {
      await assertSucceeds(
        getDocs(collection(asUser(env, UID.admin), paths.attendanceCollection(locked))),
      );
    });

    it('refuses a list of the register too, which took denying the wildcard', async () => {
      /*
       * This was the last hole, and it was not in the nested rule.
       *
       * `match /{path=**}/attendance/{studentId}` existed so a student's
       * profile could run one collection-group query instead of a read per
       * night — but a wildcard path also matches an ordinary subcollection
       * query at `events/{id}/attendance`, and rules are OR'd across every
       * matching path. Its `allow list: if isActive()` was granting exactly
       * what the nested rule denied: `get` on one record was refused and
       * `list` of the whole register was not.
       *
       * It could not be narrowed — rules cannot tell a collection-group query
       * from a subcollection one, which is why the wildcard had to exist — so
       * it is denied outright and the profile's two questions go through
       * `getStudentAttendance`, which can read the parent event and filter.
       */
      await assertFails(
        getDocs(collection(asUser(env, UID.outsider), paths.attendanceCollection(locked))),
      );
    });

    it('lets somebody on the gathering list it', async () => {
      // The other half: denying the wildcard must not cost a member the read
      // they are entitled to through the nested rule.
      await assertSucceeds(
        getDocs(collection(asUser(env, UID.counselor), paths.attendanceCollection(locked))),
      );
    });
  });

  describe('a night of the repeat that has no document yet', () => {
    // Projected, as every week ahead is: only its id says whose night it is.
    const night = `${ID.restrictedSeries}-2026-02-22`;
    const record = (eventId: string, checkedInBy: string) =>
      attendanceDoc({ eventId, seriesId: null, checkedInBy });

    it('keeps its register and its RSVPs to the people on the gathering', async () => {
      const outsider = asUser(env, UID.outsider);
      await assertFails(
        setDoc(doc(outsider, paths.attendance(night, ID.student)), record(night, UID.outsider)),
      );
      await assertFails(getDocs(collection(outsider, paths.attendanceCollection(night))));
      await assertFails(getDocs(collection(outsider, paths.rsvpCollection(night))));
      await assertFails(
        setDoc(
          doc(asUser(env, UID.outsiderCore), paths.rsvp(night, ID.student)),
          rsvpDoc({ eventId: night, updatedBy: UID.outsiderCore }),
        ),
      );
    });

    it('is open to somebody on it, and an open gathering’s night to everybody', async () => {
      await assertSucceeds(
        getDocs(collection(asUser(env, UID.counselor), paths.attendanceCollection(night))),
      );
      const friday = `${ID.series}-2026-02-20`;
      await assertSucceeds(
        setDoc(
          doc(asUser(env, UID.outsider), paths.attendance(friday, ID.student)),
          record(friday, UID.outsider),
        ),
      );
    });

    it('still gives a kiosk nothing, even the one bound to the gathering', async () => {
      await assertFails(
        getDocs(collection(asKioskDevice(env, DEVICE.elsewhere), paths.attendanceCollection(night))),
      );
    });
  });

  describe('the RSVP list', () => {
    it('refuses an outsider and admits a member', async () => {
      await assertFails(getDoc(doc(asUser(env, UID.outsider), paths.rsvp(locked, ID.student))));
      await assertSucceeds(getDoc(doc(asUser(env, UID.core), paths.rsvp(locked, ID.student))));
    });

    it('refuses a core member who is not on it', async () => {
      // RSVP writes are core-only, so this is the case where rank alone would
      // have been enough before.
      await assertFails(
        setDoc(
          doc(asUser(env, UID.outsiderCore), paths.rsvp(locked, ID.otherStudent)),
          rsvpDoc({ studentId: ID.otherStudent, eventId: locked, updatedBy: UID.outsiderCore }),
        ),
      );
    });
  });

  describe('the skipped-nights registry', () => {
    it('is gated on the chain, without an event lookup', async () => {
      // The chain *is* the document id here, which is why this one costs one
      // billed read rather than two.
      const registry = {
        chainKey: ID.restrictedSeries,
        skipped: [],
        examinedFrom: Timestamp.fromDate(new Date('2025-08-02T00:00:00Z')),
        updatedAt: serverTimestamp(),
      };

      await assertFails(
        setDoc(doc(asUser(env, UID.outsider), paths.skippedNights(ID.restrictedSeries)), registry),
      );
      await assertFails(
        getDoc(doc(asUser(env, UID.outsider), paths.skippedNights(ID.restrictedSeries))),
      );
      await assertSucceeds(
        setDoc(doc(asUser(env, UID.counselor), paths.skippedNights(ID.restrictedSeries)), registry),
      );
    });
  });

  describe('editing the gathering', () => {
    it('refuses a core member who is not on it', async () => {
      await assertFails(
        setDoc(
          doc(asUser(env, UID.outsiderCore), paths.event(locked)),
          eventDoc({ title: 'Renamed', seriesId: ID.restrictedSeries }),
        ),
      );
    });

    it('refuses escaping the ACL by switching the gathering to a one-off', async () => {
      /*
       * The front door this closes. `buildEventPayload` nulls `seriesId` and
       * `recurrenceRootId` when `mode` becomes `'oneoff'` — a supported action
       * in the event editor. Without checking the *old* chain too, a core
       * member outside the gathering could collapse its `chainKey` to its own
       * event id, for which no access document exists, and walk out with the
       * gathering and its whole register.
       */
      await assertFails(
        setDoc(
          doc(asUser(env, UID.outsiderCore), paths.event(locked)),
          eventDoc({
            title: 'Sunday School',
            mode: 'oneoff',
            seriesId: null,
            recurrenceRootId: null,
            recurrence: null,
          }),
        ),
      );
    });

    it('refuses repointing it at a chain the writer can read', async () => {
      // The same escape by a different verb: keep the event, change which
      // gathering it claims to belong to.
      await assertFails(
        setDoc(
          doc(asUser(env, UID.outsiderCore), paths.event(locked)),
          eventDoc({ title: 'Sunday School', seriesId: ID.series }),
        ),
      );
    });

    it('lets somebody on the gathering edit it', async () => {
      await assertSucceeds(
        setDoc(
          doc(asUser(env, UID.core), paths.event(locked)),
          eventDoc({ title: 'Sunday School, 9am', seriesId: ID.restrictedSeries }),
        ),
      );
    });

    it('still lets a core member create an ordinary gathering', async () => {
      // `create` has no old chain to leave, and an unrestricted new one waves
      // straight through — which is every event anybody makes.
      await assertSucceeds(
        setDoc(doc(asUser(env, UID.outsiderCore), paths.event('event-new')), eventDoc()),
      );
    });

    it('refuses an outsider’s gathering put at the id of the repeat’s next night', async () => {
      // `materializeOccurrence` finds a document there and calls it the night, so
      // the team would file its register under a gathering everybody can read.
      const night = paths.event(`${ID.restrictedSeries}-2026-02-22`);
      const oneOff = eventDoc({ mode: 'oneoff', seriesId: null, recurrence: null });
      await assertFails(setDoc(doc(asUser(env, UID.outsiderCore), night), oneOff));
      await assertFails(setDoc(doc(asUser(env, UID.outsiderCore), night), eventDoc()));
      await assertSucceeds(
        setDoc(
          doc(asUser(env, UID.core), night),
          eventDoc({ seriesId: ID.restrictedSeries }),
        ),
      );
    });

    it('refuses an outsider renaming or deleting its series', async () => {
      const at = (uid: string) => doc(asUser(env, uid), paths.series(ID.restrictedSeries));
      await assertSucceeds(setDoc(at(UID.core), { title: 'Sunday School', order: 1 }));
      await assertFails(updateDoc(at(UID.outsiderCore), { title: 'Closed' }));
      await assertFails(deleteDoc(at(UID.outsiderCore)));
      await assertSucceeds(updateDoc(at(UID.admin), { title: 'Sunday School, 9am' }));
    });
  });

  describe('the lookup budget', () => {
    it('still commits a batch the size the RSVP screen writes', async () => {
      /*
       * `addRsvps` writes up to 400 documents in one batch, and every one of
       * them now costs an `eventAccess` lookup on top of the profile and the
       * event. Rules cache accesses by path within a request, so this should be
       * three lookups rather than twelve hundred — and if that ever stops being
       * true, this is the test that says so rather than a leader discovering it
       * on a retreat sign-up sheet.
       */
      const db = asUser(env, UID.core);
      const batch = writeBatch(db as never);

      for (let index = 0; index < 400; index += 1) {
        batch.set(
          doc(db, paths.rsvp(open, `bulk-student-${index}`)),
          rsvpDoc({ studentId: `bulk-student-${index}` }),
        );
      }

      await assertSucceeds(batch.commit());
    });
  });
});

describe('kiosk', () => {
  /*
   * A kiosk session is the kiosk's own: a uid minted for its device id,
   * carrying `kiosk: true` and that id, operated by the public in a lobby.
   * Its standing is its `kioskDevices` row — see `src/lib/kioskDevice.ts` —
   * and its reach is the chain that row says it is bound to. These tests pin
   * the narrowing: it may create a check-in and write the date patch that
   * rides on one, for the gathering it stands at, and nothing else.
   */
  const KIOSK = kioskUid(DEVICE.live);


  describe('kioskIndex', () => {
    it('is readable by active members, kiosk sessions included', async () => {
      await assertSucceeds(getDoc(doc(asUser(env, UID.counselor), 'kioskIndex/phones')));
      await assertSucceeds(getDoc(doc(asKioskDevice(env, DEVICE.live), 'kioskIndex/phones')));
    });

    it('is denied to strangers and signed-out callers', async () => {
      await assertFails(getDoc(doc(asUser(env, UID.stranger), 'kioskIndex/phones')));
      await assertFails(getDoc(doc(asAnonymous(env), 'kioskIndex/phones')));
    });

    it('is written by nobody — a client that could write it could make any four digits answer any student', async () => {
      await assertFails(
        setDoc(doc(asUser(env, UID.admin), 'kioskIndex/phones'), { last4: { '0134': ['x'] } }),
      );
      await assertFails(
        setDoc(doc(asKioskDevice(env, DEVICE.live), 'kioskIndex/phones'), { last4: {} }),
      );
    });

    /*
     * The pulse rides the same block, pinned by name because its threat is
     * different: writing it would let a client spoof "your caches changed"
     * onto every lobby screen and drive every kiosk into refetch loops.
     */
    it('covers the pulse: kiosk sessions read it, nobody writes it', async () => {
      await assertSucceeds(getDoc(doc(asKioskDevice(env, DEVICE.live), 'kioskIndex/pulse')));
      await assertSucceeds(getDoc(doc(asUser(env, UID.counselor), 'kioskIndex/pulse')));
      await assertFails(getDoc(doc(asUser(env, UID.stranger), 'kioskIndex/pulse')));
      await assertFails(getDoc(doc(asAnonymous(env), 'kioskIndex/pulse')));
      await assertFails(
        setDoc(doc(asUser(env, UID.admin), 'kioskIndex/pulse'), { roster: { rev: 999 } }),
      );
      await assertFails(
        setDoc(doc(asKioskDevice(env, DEVICE.live), 'kioskIndex/pulse'), {
          roster: { rev: 999 },
        }),
      );
    });
  });

  describe('kioskBackdrops', () => {
    /** A well-formed photograph, small enough to write in a test. */
    const backdropDoc = (updatedBy: string) => ({
      image: Bytes.fromUint8Array(new Uint8Array([137, 1, 2, 3])),
      contentType: 'image/webp',
      width: 1920,
      height: 1200,
      updatedAt: serverTimestamp(),
      updatedBy,
    });
    const at = (db: Firestore, id = 'b0123456789abcdef') => doc(db, 'kioskBackdrops', id);

    it('is readable by active members, kiosk sessions included', async () => {
      await assertSucceeds(getDoc(at(asUser(env, UID.counselor))));
      await assertSucceeds(getDoc(at(asKioskDevice(env, DEVICE.live))));
      await assertFails(getDoc(at(asUser(env, UID.stranger))));
      await assertFails(getDoc(at(asAnonymous(env))));
    });

    it('is never listed — ids arrive on the binding, not by browsing', async () => {
      await assertFails(getDocs(collection(asUser(env, UID.admin), 'kioskBackdrops')));
    });

    it('is created by core with a well-formed image, and by nobody below', async () => {
      await assertSucceeds(setDoc(at(asUser(env, UID.core)), backdropDoc(UID.core)));
      await assertFails(
        setDoc(at(asUser(env, UID.counselor), 'b89abcdef0123456'), backdropDoc(KIOSK)),
      );
      await assertFails(
        setDoc(at(asKioskDevice(env, DEVICE.live), 'b89abcdef0123456'), backdropDoc(KIOSK)),
      );
    });

    it('rejects an id that is not the content-addressed shape', async () => {
      const db = asUser(env, UID.core);
      for (const id of ['photo', 'B0123456789ABCDEF', 'b0123', 'b0123456789abcdeg']) {
        await assertFails(setDoc(at(db, id), backdropDoc(UID.core)));
      }
    });

    it('rejects a malformed image, oversize included', async () => {
      const db = asUser(env, UID.core);
      const good = backdropDoc(UID.core);
      for (const bad of [
        { ...good, image: 'not bytes' },
        { ...good, image: Bytes.fromUint8Array(new Uint8Array(0)) },
        // One byte past KIOSK_BACKDROP_MAX_BYTES — the rules' copy of the cap.
        { ...good, image: Bytes.fromUint8Array(new Uint8Array(600_001)) },
        { ...good, contentType: 'image/png' },
        { ...good, width: 0 },
        { ...good, height: 2048 },
        { ...good, updatedAt: 'today' },
        // Attribution is the writer's own uid, not a claim about somebody else.
        { ...good, updatedBy: UID.admin },
      ]) {
        await assertFails(setDoc(at(db, 'b456789abcdef012'), bad));
      }
    });

    it('is create-only: under a content-addressed id, an update is a lie', async () => {
      await assertSucceeds(setDoc(at(asUser(env, UID.core), 'bfedcba9876543210'), backdropDoc(UID.core)));
      await assertFails(
        setDoc(at(asUser(env, UID.admin), 'bfedcba9876543210'), backdropDoc(UID.admin)),
      );
      await assertFails(
        updateDoc(at(asUser(env, UID.admin), 'bfedcba9876543210'), { width: 800 }),
      );
      // And never deleted from a client: nothing records which gatherings
      // still wear an image, so a delete could undress somebody else's kiosk.
      await assertFails(deleteDoc(at(asUser(env, UID.admin), 'bfedcba9876543210')));
    });
  });

  describe('kioskPairings', () => {
    it('is invisible and untouchable, admins included', async () => {
      const db = asUser(env, UID.admin);
      await assertFails(getDoc(doc(db, 'kioskPairings/ABC234')));
      await assertFails(setDoc(doc(db, 'kioskPairings/ABC234'), { status: 'approved' }));
      await assertFails(getDocs(collection(db, 'kioskPairings')));
    });
  });

  describe('kioskRegistrations', () => {
    it('is invisible and untouchable, kiosks and admins alike', async () => {
      // Readable, it would say which families registered today and how many
      // children each brought. Writable, somebody could pre-claim an id and
      // make a family's registration hand them a stranger's students.
      for (const db of [asUser(env, UID.admin), asKioskDevice(env, DEVICE.live), asAnonymous(env)]) {
        await assertFails(getDoc(doc(db, 'kioskRegistrations/reg-1')));
        await assertFails(setDoc(doc(db, 'kioskRegistrations/reg-1'), { status: 'complete' }));
      }
      await assertFails(getDocs(collection(asUser(env, UID.admin), 'kioskRegistrations')));
    });
  });

  describe('students, from a kiosk session', () => {
    /*
     * The pin that makes the registration callable necessary in the first
     * place. A kiosk may write the eight-key date patch a check-in rides on and
     * nothing else — so it cannot create a usable roster document itself, and a
     * compromised lobby screen cannot mint students carrying whatever it likes.
     *
     * If this test ever starts failing because somebody widened the key set to
     * "make registration simpler", the thing to widen instead is the callable.
     */
    it('may not create a student carrying the fields a registration needs', async () => {
      const db = asKioskDevice(env, DEVICE.live);
      const base = {
        firstName: 'Robin',
        lastName: 'Fields',
        grade: 4,
        searchName: 'robin fields',
        updatedAt: serverTimestamp(),
        updatedBy: KIOSK,
      };

      await assertFails(setDoc(doc(db, paths.student('lobby-invented')), { ...base, status: 'active' }));
      await assertFails(setDoc(doc(db, paths.student('lobby-invented')), { ...base, isVisitor: true }));
      await assertFails(
        setDoc(doc(db, paths.student('lobby-invented')), { ...base, upstreamPushPending: true }),
      );
      await assertFails(
        setDoc(doc(db, paths.student('lobby-invented')), { ...base, registrationId: 'reg-1' }),
      );
    });
  });

  describe('attendance, from a kiosk session', () => {
    it('may create a check-in under its own uid', async () => {
      await assertSucceeds(
        setDoc(
          doc(asKioskDevice(env, DEVICE.live), paths.attendance(ID.event, ID.otherStudent)),
          attendanceDoc({ studentId: ID.otherStudent, checkedInBy: KIOSK }),
        ),
      );
    });

    it('may not overwrite an existing check-in — a lobby tap must not move a counselor\'s record', async () => {
      // ID.student is seeded as already checked in; the same write from the
      // full session would be a legal update. Narrowed rather than dropped
      // when pickup arrived: a kiosk gained exactly one shape of update, and
      // this is still not it.
      await assertFails(
        setDoc(
          doc(asKioskDevice(env, DEVICE.live), paths.attendance(ID.event, ID.student)),
          attendanceDoc({ studentId: ID.student, checkedInBy: KIOSK }),
        ),
      );
    });

    it('may record a pickup that has not been recorded yet', async () => {
      await assertSucceeds(
        updateDoc(doc(asKioskDevice(env, DEVICE.live), paths.attendance(ID.event, ID.student)), {
          checkedOutAt: serverTimestamp(),
          checkedOutBy: KIOSK,
        }),
      );
    });

    it('may not move a pickup already standing', async () => {
      // Correcting a recorded collection is a staff decision made on the
      // roster, not something an unattended lobby screen does.
      const kiosk = asKioskDevice(env, DEVICE.live);
      await assertSucceeds(
        updateDoc(doc(kiosk, paths.attendance(ID.event, ID.student)), {
          checkedOutAt: serverTimestamp(),
          checkedOutBy: KIOSK,
        }),
      );
      await assertFails(
        updateDoc(doc(kiosk, paths.attendance(ID.event, ID.student)), {
          checkedOutAt: serverTimestamp(),
          checkedOutBy: KIOSK,
        }),
      );
    });

    it('may not undo a pickup either — the kiosk offers no undo at all', async () => {
      const kiosk = asKioskDevice(env, DEVICE.live);
      await assertSucceeds(
        updateDoc(doc(kiosk, paths.attendance(ID.event, ID.student)), {
          checkedOutAt: serverTimestamp(),
          checkedOutBy: KIOSK,
        }),
      );
      await assertFails(
        updateDoc(doc(kiosk, paths.attendance(ID.event, ID.student)), {
          checkedOutAt: deleteField(),
          checkedOutBy: deleteField(),
        }),
      );
    });

    it('may not smuggle a check-in rewrite in beside a pickup', async () => {
      await assertFails(
        updateDoc(doc(asKioskDevice(env, DEVICE.live), paths.attendance(ID.event, ID.student)), {
          checkedOutAt: serverTimestamp(),
          checkedOutBy: KIOSK,
          method: 'manual',
        }),
      );
    });

    it('may not undo anything', async () => {
      await assertFails(
        deleteDoc(doc(asKioskDevice(env, DEVICE.live), paths.attendance(ID.event, ID.student))),
      );
    });

    describe('once it has sent a record through Tally', () => {
      /*
       * `landKioskRecords` marks the row on the first call. From then on the
       * tablet runs the bundle that never writes here, and a direct write is
       * somebody else's; until then, it may still be the old bundle, booted
       * from its cache on a Sunday, which drops a refused tap behind a tick.
       */
      beforeEach(async () => {
        await env.withSecurityRulesDisabled(async (context) => {
          await updateDoc(doc(context.firestore() as unknown as Firestore, paths.kioskDevice(DEVICE.live)), {
            firstLandingAt: Timestamp.fromDate(new Date('2026-02-13T19:05:00Z')),
          });
        });
      });

      it('may not write the register directly — neither a check-in nor a pickup', async () => {
        const kiosk = asKioskDevice(env, DEVICE.live);
        await assertFails(
          setDoc(
            doc(kiosk, paths.attendance(ID.event, ID.otherStudent)),
            attendanceDoc({ studentId: ID.otherStudent, checkedInBy: KIOSK }),
          ),
        );
        await assertFails(
          updateDoc(doc(kiosk, paths.attendance(ID.event, ID.student)), {
            checkedOutAt: serverTimestamp(),
            checkedOutBy: KIOSK,
          }),
        );
      });

      it('may not patch a student\u2019s dates either', async () => {
        await assertFails(
          setDoc(
            doc(asKioskDevice(env, DEVICE.live), paths.student(ID.student)),
            { lastAttendedAt: Timestamp.fromDate(new Date('2026-02-13T19:00:00Z')), updatedBy: KIOSK },
            { merge: true },
          ),
        );
      });

      it('still reads its register, which is how it sees who is here', async () => {
        await assertSucceeds(
          getDocs(collection(asKioskDevice(env, DEVICE.live), paths.attendanceCollection(ID.event))),
        );
      });

      it('leaves every other kiosk the road it knows', async () => {
        // `elsewhere` has never called `landKioskRecords`.
        await assertSucceeds(
          setDoc(
            doc(asKioskDevice(env, DEVICE.elsewhere), paths.attendance(ID.restrictedEvent, ID.otherStudent)),
            attendanceDoc({
              studentId: ID.otherStudent,
              eventId: ID.restrictedEvent,
              checkedInBy: kioskUid(DEVICE.elsewhere),
            }),
          ),
        );
      });
    });
  });

  describe('students, from a kiosk session', () => {
    const datePatch = () => ({
      firstAttendedAt: Timestamp.fromDate(new Date('2026-02-13T19:00:00Z')),
      lastAttendedAt: Timestamp.fromDate(new Date('2026-02-13T19:00:00Z')),
      firstName: 'Jamie',
      lastName: 'Rivera',
      grade: 8,
      searchName: 'jamie rivera',
      updatedAt: serverTimestamp(),
      updatedBy: KIOSK,
    });

    it('may merge the check-in date patch onto an existing document', async () => {
      await assertSucceeds(
        setDoc(doc(asKioskDevice(env, DEVICE.live), paths.student(ID.student)), datePatch(), {
          merge: true,
        }),
      );
    });

    it('may create the document the patch usually creates', async () => {
      await assertSucceeds(
        setDoc(doc(asKioskDevice(env, DEVICE.live), paths.student('kiosk-new-student')), datePatch()),
      );
    });

    /**
     * The check-in the database itself used to refuse.
     *
     * A Pre-K child's grade rides on this patch, and the patch shares a batch
     * with their attendance record — so while this rule's floor was `0`, a
     * `grade: -1` failed validation, the batch failed with it, and a
     * four-year-old could not be checked in at all. The "-1th grade" on the
     * lobby screen was the visible half of that bug; this was the other half.
     */
    it('may check in a Pre-K child, whose grade rides on the patch', async () => {
      await assertSucceeds(
        setDoc(doc(asKioskDevice(env, DEVICE.live), paths.student('kiosk-prek-student')), {
          ...datePatch(),
          grade: -1,
        }),
      );
    });

    it('may not touch anything beyond the patch — notes, status, linkage', async () => {
      const db = asKioskDevice(env, DEVICE.live);
      await assertFails(
        setDoc(
          doc(db, paths.student(ID.student)),
          { ...datePatch(), notes: 'scribbled from a lobby' },
          { merge: true },
        ),
      );
      await assertFails(
        setDoc(doc(db, paths.student(ID.student)), { status: 'inactive' }, { merge: true }),
      );
      // The same writes from a counselor's full session are legal.
      await assertSucceeds(
        setDoc(
          doc(asUser(env, UID.counselor), paths.student(ID.student)),
          { notes: 'a counselor may' },
          { merge: true },
        ),
      );
    });
  });

  describe('users, from a kiosk session', () => {
    it('may not read profiles — not even the approver\'s', async () => {
      const db = asKioskDevice(env, DEVICE.live);
      await assertFails(getDoc(doc(db, paths.user(UID.counselor))));
      await assertFails(getDocs(collection(db, COLLECTIONS.users)));
    });
  });

  describe('the session itself', () => {
    /*
     * The row is the standing. Everything a kiosk may do above is gated on
     * `isLiveKiosk()` — the claim, a device id, the uid the server mints for
     * that id, and a `kioskDevices` row that exists and is not retired — and
     * each test here is one way of failing that.
     */
    const lobbyReads = async (db: Firestore) => {
      await assertFails(getDoc(doc(db, 'kioskIndex/phones')));
      await assertFails(
        getDocs(query(collection(db, paths.students()), where('status', '==', 'active'))),
      );
      await assertFails(getDocs(collection(db, paths.attendanceCollection(ID.event))));
    };

    it('admits a live device to the lobby reads', async () => {
      const db = asKioskDevice(env, DEVICE.live);
      await assertSucceeds(getDoc(doc(db, 'kioskIndex/phones')));
      await assertSucceeds(
        getDocs(query(collection(db, paths.students()), where('status', '==', 'active'))),
      );
      await assertSucceeds(getDocs(collection(db, paths.attendanceCollection(ID.event))));
    });

    it('admits nothing to a session minted before kiosks had identities — a member\'s uid with the claim', async () => {
      // Signed out by the kiosk itself at boot; the rules make sure of it too.
      const db = asKiosk(env, UID.counselor);
      await lobbyReads(db);
      await assertFails(
        setDoc(
          doc(db, paths.attendance(ID.event, ID.otherStudent)),
          attendanceDoc({ studentId: ID.otherStudent, checkedInBy: UID.counselor }),
        ),
      );
    });

    it('admits nothing to a retired device, however well-formed its session', async () => {
      const db = asKioskDevice(env, DEVICE.retired);
      await lobbyReads(db);
      await assertFails(
        setDoc(
          doc(db, paths.attendance(ID.event, ID.otherStudent)),
          attendanceDoc({ studentId: ID.otherStudent, checkedInBy: kioskUid(DEVICE.retired) }),
        ),
      );
    });

    it('admits nothing to a device with no row — a token is not a standing', async () => {
      const db = asKioskDevice(env, DEVICE.unknown);
      await lobbyReads(db);
      await assertFails(
        setDoc(
          doc(db, paths.attendance(ID.event, ID.otherStudent)),
          attendanceDoc({ studentId: ID.otherStudent, checkedInBy: kioskUid(DEVICE.unknown) }),
        ),
      );
    });

    it('admits nothing to a uid that is not the one minted for its device id', async () => {
      // The claim names a live device and the uid names another: nobody's.
      await lobbyReads(asKioskDevice(env, DEVICE.live, kioskUid(DEVICE.elsewhere)));
      await lobbyReads(asKioskDevice(env, DEVICE.live, UID.counselor));
    });
  });

  describe('its reach', () => {
    it('is the chain on its row, and no other — a fence on that chain included', async () => {
      const elsewhere = asKioskDevice(env, DEVICE.elsewhere);
      // Bound to Sunday School: the Friday register is not its business.
      await assertFails(getDocs(collection(elsewhere, paths.attendanceCollection(ID.event))));
      await assertFails(
        setDoc(
          doc(elsewhere, paths.attendance(ID.event, ID.otherStudent)),
          attendanceDoc({ studentId: ID.otherStudent, checkedInBy: kioskUid(DEVICE.elsewhere) }),
        ),
      );
      // The locked Sunday gathering *is* its business: a kiosk stands in
      // whichever room a leader pointed it at, and `eventAccess` is about
      // people. The pairer being on the list or off it changes nothing here.
      await assertSucceeds(
        getDocs(collection(elsewhere, paths.attendanceCollection(ID.restrictedEvent))),
      );
      await assertSucceeds(
        setDoc(
          doc(elsewhere, paths.attendance(ID.restrictedEvent, ID.otherStudent)),
          attendanceDoc({
            studentId: ID.otherStudent,
            eventId: ID.restrictedEvent,
            seriesId: ID.restrictedSeries,
            checkedInBy: kioskUid(DEVICE.elsewhere),
          }),
        ),
      );
    });

    it('is nothing at all between gatherings', async () => {
      const kiosk = asKioskDevice(env, DEVICE.live);
      await assertSucceeds(
        updateDoc(doc(kiosk, paths.kioskDevice(DEVICE.live)), {
          lastSeenAt: serverTimestamp(),
          boundTo: null,
          boundChain: null,
        }),
      );
      await assertFails(getDocs(collection(kiosk, paths.attendanceCollection(ID.event))));
    });
  });

  describe('kioskDevices', () => {
    const own = () => doc(asKioskDevice(env, DEVICE.live), paths.kioskDevice(DEVICE.live));

    it('takes the kiosk\'s own report: when it was seen, and what it is bound to', async () => {
      await assertSucceeds(
        updateDoc(own(), {
          lastSeenAt: serverTimestamp(),
          boundTo: 'Sunday School',
          boundChain: ID.restrictedSeries,
        }),
      );
      await assertSucceeds(updateDoc(own(), { lastSeenAt: serverTimestamp() }));
    });

    it('refuses a report that is not one — the wrong keys, a malformed moment, an oversize title, a self-retirement', async () => {
      await assertFails(updateDoc(own(), { lastSeenAt: serverTimestamp(), approvedBy: UID.admin }));
      await assertFails(updateDoc(own(), { lastSeenAt: 'now' }));
      await assertFails(
        updateDoc(own(), { lastSeenAt: serverTimestamp(), boundTo: 'x'.repeat(121) }),
      );
      // The bound the kiosk cuts a title to is itself accepted.
      await assertSucceeds(
        updateDoc(own(), { lastSeenAt: serverTimestamp(), boundTo: 'x'.repeat(120) }),
      );
      await assertFails(updateDoc(own(), { retiredAt: serverTimestamp(), retiredBy: KIOSK }));
    });

    it("takes the tablet's charge alongside the report, and does not require it", async () => {
      await assertSucceeds(
        updateDoc(own(), { lastSeenAt: serverTimestamp(), batteryLevel: 0.42, charging: false }),
      );
      // The boundaries, because a level is a fraction and not a percentage.
      await assertSucceeds(
        updateDoc(own(), { lastSeenAt: serverTimestamp(), batteryLevel: 0, charging: true }),
      );
      await assertSucceeds(
        updateDoc(own(), { lastSeenAt: serverTimestamp(), batteryLevel: 1, charging: true }),
      );
      // And the case that must keep working forever: an engine with no Battery
      // Status API, and every kiosk built before these fields existed.
      await assertSucceeds(updateDoc(own(), { lastSeenAt: serverTimestamp() }));
    });

    it('takes what the kiosk says about its printer, and does not require it', async () => {
      await assertSucceeds(
        updateDoc(own(), {
          lastSeenAt: serverTimestamp(),
          printerKind: 'server',
          printerState: 'ready',
          printerName: 'Shipping desk',
        }),
      );
      await assertSucceeds(
        updateDoc(own(), { lastSeenAt: serverTimestamp(), printerKind: 'usb', printerState: 'trouble', printerName: null }),
      );
      // A kiosk that lost its printer clears what it last said.
      await assertSucceeds(
        updateDoc(own(), { lastSeenAt: serverTimestamp(), printerKind: null, printerState: null, printerName: null }),
      );
    });

    it('refuses a printer report nobody wrote code for', async () => {
      await assertFails(updateDoc(own(), { lastSeenAt: serverTimestamp(), printerKind: 'bluetooth' }));
      await assertFails(updateDoc(own(), { lastSeenAt: serverTimestamp(), printerState: 'on fire' }));
      await assertFails(
        updateDoc(own(), { lastSeenAt: serverTimestamp(), printerName: 'x'.repeat(61) }),
      );
      // And a core member cannot write it on the kiosk's behalf.
      await assertFails(
        updateDoc(doc(asUser(env, UID.core), paths.kioskDevice(DEVICE.live)), {
          printerKind: 'usb',
          printerState: 'ready',
        }),
      );
    });

    it('refuses a charge that is not one', async () => {
      await assertFails(
        updateDoc(own(), { lastSeenAt: serverTimestamp(), batteryLevel: 87 }),
      );
      await assertFails(
        updateDoc(own(), { lastSeenAt: serverTimestamp(), batteryLevel: -0.1 }),
      );
      await assertFails(
        updateDoc(own(), { lastSeenAt: serverTimestamp(), batteryLevel: '42%' }),
      );
      await assertFails(
        updateDoc(own(), { lastSeenAt: serverTimestamp(), charging: 'yes' }),
      );
    });

    it('refuses a kiosk touching any row but its own', async () => {
      const kiosk = asKioskDevice(env, DEVICE.live);
      await assertFails(
        updateDoc(doc(kiosk, paths.kioskDevice(DEVICE.elsewhere)), { lastSeenAt: serverTimestamp() }),
      );
    });

    it('refuses a retired kiosk\'s report, so a retired tablet cannot report itself back', async () => {
      await assertFails(
        updateDoc(doc(asKioskDevice(env, DEVICE.retired), paths.kioskDevice(DEVICE.retired)), {
          lastSeenAt: serverTimestamp(),
        }),
      );
    });

    it('lets a kiosk read nothing about kiosks, its own row included', async () => {
      const kiosk = asKioskDevice(env, DEVICE.live);
      await assertFails(getDoc(doc(kiosk, paths.kioskDevice(DEVICE.live))));
      await assertFails(getDocs(collection(kiosk, paths.kioskDevicesCollection())));
    });

    it('is read by core and up, and not below', async () => {
      await assertSucceeds(getDoc(doc(asUser(env, UID.core), paths.kioskDevice(DEVICE.live))));
      await assertSucceeds(
        getDocs(collection(asUser(env, UID.admin), paths.kioskDevicesCollection())),
      );
      await assertFails(getDoc(doc(asUser(env, UID.counselor), paths.kioskDevice(DEVICE.live))));
      await assertFails(getDoc(doc(asUser(env, UID.inactive), paths.kioskDevice(DEVICE.live))));
    });

    it('is retired by core and up, in their own name', async () => {
      await assertSucceeds(
        updateDoc(doc(asUser(env, UID.core), paths.kioskDevice(DEVICE.live)), {
          retiredAt: serverTimestamp(),
          retiredBy: UID.core,
        }),
      );
      await assertSucceeds(
        updateDoc(doc(asUser(env, UID.admin), paths.kioskDevice(DEVICE.elsewhere)), {
          retiredAt: serverTimestamp(),
          retiredBy: UID.admin,
        }),
      );
    });

    it('refuses a retirement in somebody else\'s name, by a counselor, or carrying anything else', async () => {
      const core = asUser(env, UID.core);
      await assertFails(
        updateDoc(doc(core, paths.kioskDevice(DEVICE.live)), {
          retiredAt: serverTimestamp(),
          retiredBy: UID.admin,
        }),
      );
      await assertFails(
        updateDoc(doc(asUser(env, UID.counselor), paths.kioskDevice(DEVICE.live)), {
          retiredAt: serverTimestamp(),
          retiredBy: UID.counselor,
        }),
      );
      await assertFails(
        updateDoc(doc(core, paths.kioskDevice(DEVICE.live)), {
          retiredAt: serverTimestamp(),
          retiredBy: UID.core,
          boundChain: null,
        }),
      );
      // The kiosk's own three keys are the kiosk's.
      await assertFails(updateDoc(doc(core, paths.kioskDevice(DEVICE.live)), { boundTo: 'Nursery' }));
    });

    it('is renamed by core and up, and nothing else rides along', async () => {
      const core = asUser(env, UID.core);
      await assertSucceeds(updateDoc(doc(core, paths.kioskDevice(DEVICE.live)), { name: 'Lobby' }));
      await assertSucceeds(
        updateDoc(doc(asUser(env, UID.admin), paths.kioskDevice(DEVICE.elsewhere)), {
          name: 'x'.repeat(40),
        }),
      );
      // Taking a name away is a rename too; the screens fall back to the id.
      await assertSucceeds(updateDoc(doc(core, paths.kioskDevice(DEVICE.live)), { name: null }));
      await assertSucceeds(updateDoc(doc(core, paths.kioskDevice(DEVICE.live)), { name: deleteField() }));
      await assertFails(
        updateDoc(doc(core, paths.kioskDevice(DEVICE.live)), { name: 'Lobby', boundTo: 'Nursery' }),
      );
    });

    it('refuses a name that is not one, a rename below core, and a kiosk naming itself', async () => {
      const row = (db: Firestore) => doc(db, paths.kioskDevice(DEVICE.live));
      const core = asUser(env, UID.core);
      await assertFails(updateDoc(row(core), { name: '' }));
      await assertFails(updateDoc(row(core), { name: 'x'.repeat(41) }));
      await assertFails(updateDoc(row(core), { name: 7 }));
      await assertFails(updateDoc(row(asUser(env, UID.counselor)), { name: 'Lobby' }));
      await assertFails(updateDoc(own(), { lastSeenAt: serverTimestamp(), name: 'Lobby' }));
    });

    it('keeps the server\u2019s marks the server\u2019s: the counts, and that it sends through Tally', async () => {
      const admin = asUser(env, UID.admin);
      await assertFails(updateDoc(doc(admin, paths.kioskDevice(DEVICE.live)), { firstLandingAt: null }));
      await assertFails(updateDoc(own(), { lastSeenAt: serverTimestamp(), firstLandingAt: null }));
      await assertFails(updateDoc(own(), { lastSeenAt: serverTimestamp(), waitingCount: 0 }));
      await assertFails(
        updateDoc(doc(admin, paths.kioskDevice(DEVICE.live)), { waitingReportedAt: serverTimestamp() }),
      );
    });

    it('keeps who retired it, and when: a second Retire does not sign it again', async () => {
      await assertFails(
        updateDoc(doc(asUser(env, UID.core), paths.kioskDevice(DEVICE.retired)), {
          retiredAt: serverTimestamp(),
          retiredBy: UID.core,
        }),
      );
    });

    it('stays retired: nobody un-retires from a client — pairing again is the server\'s to do', async () => {
      await assertFails(
        updateDoc(doc(asUser(env, UID.admin), paths.kioskDevice(DEVICE.retired)), {
          retiredAt: null,
          retiredBy: null,
        }),
      );
    });

    it('is created and deleted by nobody from a client — the claim writes it, and the row is provenance', async () => {
      await assertFails(
        setDoc(doc(asUser(env, UID.admin), paths.kioskDevice('kiosk-minted-00000005')), kioskDeviceDoc()),
      );
      await assertFails(
        setDoc(
          doc(asKioskDevice(env, DEVICE.unknown), paths.kioskDevice(DEVICE.unknown)),
          kioskDeviceDoc(),
        ),
      );
      await assertFails(deleteDoc(doc(asUser(env, UID.admin), paths.kioskDevice(DEVICE.retired))));
    });
  });
});

/*
 * The read-only role. No rule names it: `rank()` gives it 0, so every write
 * gate refuses it, and every read open to an active member admits it. What
 * these pin is both halves — that it reads what the screens it opens need, and
 * that nothing it could write lands — plus the two role lists that let an admin
 * grant it at all.
 */
describe('the viewer role', () => {
  const viewer = () => asUser(env, UID.viewer);

  it('can be granted by an admin, on a profile and on an invitation', async () => {
    const admin = asUser(env, UID.admin);
    await assertSucceeds(updateDoc(doc(admin, paths.user(UID.outsider)), { role: 'viewer' }));
    await assertSucceeds(
      setDoc(
        doc(admin, paths.invitation('pastor@example,org')),
        invitationDoc({ email: 'pastor@example.org', role: 'viewer' }),
      ),
    );
  });

  it('is not a core member\'s to hand out — core invites counselors only', async () => {
    await assertFails(
      setDoc(
        doc(asUser(env, UID.core), paths.invitation('pastor@example,org')),
        invitationDoc({ email: 'pastor@example.org', role: 'viewer', invitedBy: UID.core }),
      ),
    );
  });

  it('reads the team, the roster, the calendar, a register and the settings', async () => {
    const db = viewer();
    await assertSucceeds(getDocs(collection(db, paths.users())));
    await assertSucceeds(getDocs(collection(db, paths.students())));
    await assertSucceeds(getDoc(doc(db, paths.event(ID.event))));
    await assertSucceeds(getDocs(collection(db, paths.attendanceCollection(ID.event))));
    await assertSucceeds(getDoc(doc(db, paths.settings())));
    await assertSucceeds(getDoc(doc(db, paths.eventAccess(ID.restrictedSeries))));
  });

  it('is fenced out of a narrowed gathering it is not on, like anybody else', async () => {
    await assertFails(
      getDocs(collection(viewer(), paths.attendanceCollection(ID.restrictedEvent))),
    );
  });

  it('leaves the core team\'s own reads with the core team', async () => {
    const db = viewer();
    await assertFails(getDocs(collection(db, paths.invitations())));
    await assertFails(getDoc(doc(db, paths.planningCenter())));
    await assertFails(getDocs(collection(db, paths.kioskDevicesCollection())));
    await assertFails(getDocs(collection(db, paths.upstreamEdits())));
  });

  it('checks nobody in, and undoes nothing', async () => {
    const db = viewer();
    await assertFails(
      setDoc(
        doc(db, paths.attendance(ID.event, ID.otherStudent)),
        attendanceDoc({ studentId: ID.otherStudent, checkedInBy: UID.viewer }),
      ),
    );
    await assertFails(deleteDoc(doc(db, paths.attendance(ID.event, ID.student))));
  });

  it('adds, edits and schedules nothing', async () => {
    const db = viewer();
    await assertFails(
      setDoc(
        doc(db, paths.student('student-new')),
        studentDoc({ isVisitor: true, pcoPersonId: null, upstreamPushPending: true }),
      ),
    );
    await assertFails(updateDoc(doc(db, paths.event(ID.event)), { title: 'Renamed' }));
    await assertFails(setDoc(doc(db, paths.rsvp(ID.event, ID.otherStudent)), rsvpDoc()));
    await assertFails(setDoc(doc(db, paths.settings()), settingsDoc()));
  });

  it('stamps its own heartbeat, and cannot promote itself', async () => {
    const db = viewer();
    await assertSucceeds(updateDoc(doc(db, paths.user(UID.viewer)), { lastSeenAt: serverTimestamp() }));
    await assertFails(updateDoc(doc(db, paths.user(UID.viewer)), { role: 'counselor' }));
  });

  it('clears nobody’s ask, its own included', async () => {
    const ask = (chainKey: string, uid: string) => ({
      chainKey,
      uid,
      name: 'Sam Whitfield',
      askedAt: Timestamp.fromDate(new Date('2026-02-13T19:00:00Z')),
    });
    await env.withSecurityRulesDisabled(async (context) => {
      const db = context.firestore() as unknown as Firestore;
      // On a gathering that has since been opened, so the fence admits anybody.
      await setDoc(doc(db, paths.accessRequest(ID.series, UID.outsider)), ask(ID.series, UID.outsider));
      await setDoc(
        doc(db, paths.accessRequest(ID.restrictedSeries, UID.viewer)),
        ask(ID.restrictedSeries, UID.viewer),
      );
    });
    const clear = { clearedBy: UID.viewer, clearedAt: serverTimestamp() };
    await assertFails(updateDoc(doc(viewer(), paths.accessRequest(ID.series, UID.outsider)), clear));
    await assertFails(
      updateDoc(doc(viewer(), paths.accessRequest(ID.restrictedSeries, UID.viewer)), clear),
    );
  });

  it('may ask to be added to a gathering it is not on', async () => {
    await assertSucceeds(
      setDoc(doc(viewer(), paths.accessRequest(ID.restrictedSeries, UID.viewer)), {
        chainKey: ID.restrictedSeries,
        uid: UID.viewer,
        name: 'Pat Moreno',
        askedAt: serverTimestamp(),
      }),
    );
  });
});

describe('default deny', () => {
  it('denies an unmodelled collection to every role', async () => {
    await assertFails(getDoc(doc(asUser(env, UID.admin), 'auditLog/entry-1')));
    await assertFails(setDoc(doc(asUser(env, UID.admin), 'auditLog/entry-1'), { note: 'hi' }));
  });

  it('denies the collections the Planning Center rework removed', async () => {
    // An admin who could recreate `accessRoster` could mint themselves an entry
    // and claim it; one who could write `config/pcoSync` could fake a healthy
    // sync. Neither path is modelled any more, and neither should come back by
    // accident.
    const db = asUser(env, UID.admin);
    await assertFails(setDoc(doc(db, 'accessRoster/mallory@example,org'), { role: 'admin' }));
    await assertFails(setDoc(doc(db, 'config/pcoSync'), { status: 'ok' }));
    await assertFails(getDocs(collection(db, 'accessRoster')));
  });
});
