/**
 * Attendees (attendees32), as a `PeopleBackend`.
 *
 * The same shape as ../pco/backend.ts: pure delegation to this directory's
 * flows, with everything Attendees-specific — the DRF client, the family
 * folks, the infos read-modify-write, the meet enrollment — behind the seam.
 * Registered with the backend registry at module load; importing this module
 * is what makes the backend available to a deployment.
 */
import { isHeldForReview } from '../backends/pendingReview.js';
import { registerA32Backend } from '../backends/registry.js';
import type { BackendContext, PeopleBackend } from '../backends/types.js';
import type { A32Config } from '../config.js';
import { BACKEND_PREFIXES } from '../generated/backendIds.js';
import { createA32Client } from './client.js';
import { a32RootEventId, importMeetHistory, listImportableMeets } from './history.js';
import { mergePeople, unmergePeople } from './merge.js';
import { collectPhoneLast4 } from './phoneIndex.js';
import {
  createAttendeeMemo,
  fetchAllergyNotes,
  fetchAdultContactStatus,
  fetchPersonDetails,
  fetchRoster,
  orgSweepCacheKey,
  personDetailsCacheKey,
  searchPeople,
} from './roster.js';
import { resetSharedCache, sharedCache } from './sharedCache.js';
import {
  addParent,
  checkPerson,
  createFamily,
  findAdultCandidates,
  findStudentCandidates,
  pushStudent,
  recreateStudent,
  setParentContact,
  updateStudentProfile,
} from './writes.js';

export const A32_DISPLAY_NAME = 'Attendees';

/**
 * Builds the Attendees backend for one request. Only for a configuration the
 * registry judged enabled — same contract as the Planning Center factory.
 */
export function createA32Backend(args: BackendContext & { config: A32Config }): PeopleBackend {
  const { db, config } = args;
  const client = createA32Client({ token: config.token, baseUrl: config.baseUrl });
  const cache = sharedCache(config);
  /*
   * One per request, because the adapter is one per request — a batch of
   * follow-up rows that shares an adult reads them once. See `AttendeeMemo`
   * for why it may not outlive the call, and why only the read path gets one.
   */
  const attendees = createAttendeeMemo();
  // A merge moves what two records hold; whatever was cached about either is stale.
  const forget = (...personIds: string[]) => {
    cache.invalidate(orgSweepCacheKey(config.baseUrl));
    for (const personId of personIds) cache.invalidate(personDetailsCacheKey(config.baseUrl, personId));
  };

  return {
    id: 'a32',
    prefix: BACKEND_PREFIXES.a32,
    displayName: A32_DISPLAY_NAME,
    capabilities: {
      writeBack: config.writeBack,
      adultCreatable: true,
      /*
       * True since attendees32 grew merges of its own: a merged-away attendee
       * answers `410` with `merged_into`, which is the same question Planning
       * Center's mirror answers and the only thing this flag is asking.
       */
      mergeAware: true,
      mergeSupported: true,
      listsSupported: false,
      historyImportSupported: true,
      attendancePushSupported: false,
    },

    fetchRoster: ({ personIds, force }) => fetchRoster({ client, config, cache, personIds, force }),
    searchPeople: ({ query, limit }) => searchPeople({ client, config, cache, query, limit }),
    fetchPersonDetails: ({ personId, force }) =>
      fetchPersonDetails({ client, config, cache, personId, force, attendees }),
    fetchAllergyNotes: ({ personIds, force }) =>
      fetchAllergyNotes({ client, config, cache, personIds, force }),
    fetchAdultContactStatus: ({ personIds, force }) =>
      fetchAdultContactStatus({ client, config, cache, personIds, force }),
    collectPhoneLast4: ({ personIds, force }) =>
      collectPhoneLast4({ client, config, cache, personIds, force }),
    checkPerson: ({ personId }) => checkPerson(client, personId),
    mergePeople: async ({ duplicatePersonId, primaryPersonId }) => {
      const result = await mergePeople(client, duplicatePersonId, primaryPersonId);
      if (result.status === 'done') forget(duplicatePersonId, primaryPersonId);
      return result;
    },
    unmergePeople: async ({ duplicatePersonId }) => {
      const result = await unmergePeople(client, duplicatePersonId);
      if (result.status === 'done') forget(duplicatePersonId);
      return result;
    },

    pushStudent: ({ studentId, personId, createNew, logger }) =>
      pushStudent({ db, client, config, cache, studentId, personId, createNew, logger }),
    pushPendingStudents: async ({ logger, limit }) => {
      // The same sweep the Planning Center flow does, against this backend's
      // own push: every active, unlinked, queued student. Only the fields the
      // filter looks at, since `pushStudent` reads each one it keeps again.
      const snapshot = await db
        .collection('students')
        .select('upstreamPushPending', 'pcoPersonId', 'upstreamPersonId', 'pendingReview')
        .get();
      const pending = snapshot.docs
        .filter((doc) => {
          const data = doc.data() ?? {};
          return (
            data.upstreamPushPending === true &&
            typeof data.pcoPersonId !== 'string' &&
            typeof data.upstreamPersonId !== 'string' &&
            // The same exclusion the Planning Center sweep makes: a family
            // waiting to be reviewed is not a stranded push. See
            // backends/pendingReview.ts.
            !isHeldForReview(data)
          );
        })
        .slice(0, limit ?? 100);

      const result = { pushed: 0, skipped: 0, errors: 0 };
      for (const doc of pending) {
        try {
          const outcome = await pushStudent({ db, client, config, cache, studentId: doc.id, logger });
          if (outcome.status === 'skipped') result.skipped += 1;
          else result.pushed += 1;
        } catch (error) {
          result.errors += 1;
          logger?.warn?.('Pending push to Attendees failed', {
            studentId: doc.id,
            error: String(error),
          });
        }
      }
      return result;
    },
    updateStudentProfile: ({ studentId, logger, ...patch }) =>
      updateStudentProfile({ db, client, config, cache, studentId, logger, ...patch }),
    setParentContact: ({ studentId, phone, email, logger }) =>
      setParentContact({ db, client, config, cache, studentId, phone, email, logger }),
    addParent: ({ studentId, personId, firstName, lastName, phone, email, createNew, logger }) =>
      addParent({
        db,
        client,
        config,
        cache,
        studentId,
        personId,
        firstName,
        lastName,
        phone,
        email,
        createNew,
        logger,
      }),
    createFamily: ({
      studentIds,
      anchorStudentIds,
      firstName,
      lastName,
      parentPersonId,
      createNewParent,
      householdChoice,
      phone,
      email,
      logger,
    }) =>
      createFamily({
        db,
        client,
        config,
        cache,
        studentIds,
        anchorStudentIds,
        firstName,
        lastName,
        parentPersonId,
        createNewParent,
        householdChoice,
        phone,
        email,
        logger,
      }),
    findAdultCandidates: ({ firstName, lastName, phone, excludePersonIds, logger }) =>
      findAdultCandidates({
        db,
        client,
        config,
        cache,
        firstName,
        lastName,
        phone,
        excludePersonIds,
        logger,
      }),
    findStudentCandidates: ({ firstName, lastName, grade, logger }) =>
      findStudentCandidates({ db, client, config, cache, firstName, lastName, grade, logger }),
    recreateStudent: ({ studentId, firstName, lastName, grade, logger }) =>
      recreateStudent({ db, client, config, cache, studentId, firstName, lastName, grade, logger }),

    listImportableEvents: () => listImportableMeets({ client, db }),
    importHistory: ({ upstreamEventId, uid, now, logger, existingStudentIds }) =>
      importMeetHistory({
        db,
        client,
        config,
        meetSlug: upstreamEventId,
        uid,
        now,
        logger,
        existingStudentIds,
      }),

    invalidatePersonDetails: (personId) =>
      cache.invalidate(personDetailsCacheKey(config.baseUrl, personId)),
    // The who-can-be-reached answer lives in the org sweep here, so that is
    // what a contact write drops.
    invalidateReachability: () => cache.invalidate(orgSweepCacheKey(config.baseUrl)),
    resetCache: () => resetSharedCache(),
  };
}

registerA32Backend(createA32Backend);

export { a32RootEventId };
