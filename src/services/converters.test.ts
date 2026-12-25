/**
 * Unit tests for the Firestore -> domain mappers.
 *
 * These run against a hand-rolled snapshot stub rather than the emulator: the
 * behaviour worth pinning is what the mappers do with *bad or in-flight* data —
 * a stale denormalised flag, a `serverTimestamp()` that has not landed yet, a
 * role nobody recognises — and none of that needs a real database.
 */
import { describe, expect, it } from 'vitest';
import { Timestamp, type DocumentData, type DocumentSnapshot } from 'firebase/firestore';
import {
  fromRosterPerson,
  toAttendance,
  toDate,
  toDateOrNull,
  toEvent,
  toEventSeries,
  toRsvp,
  toSettings,
  toStudent,
  toUserProfile,
} from '@/services/converters';
import { DEFAULT_SETTINGS, type PcoRosterPerson } from '@/types';

/**
 * The minimum of `DocumentSnapshot` the converters actually touch. Cast rather
 * than mocked, so a converter reaching for anything else fails loudly.
 */
function fakeSnapshot(options: {
  id?: string;
  data?: DocumentData;
  exists?: boolean;
  hasPendingWrites?: boolean;
} = {}): DocumentSnapshot<DocumentData> {
  const { id = 'doc-1', data = {}, exists = true, hasPendingWrites = false } = options;
  return {
    id,
    data: () => (exists ? data : undefined),
    exists: () => exists,
    metadata: { hasPendingWrites, fromCache: hasPendingWrites },
  } as unknown as DocumentSnapshot<DocumentData>;
}

const ts = (date: Date) => Timestamp.fromDate(date);

/* -------------------------------------------------------------------------- */
/* Primitive coercion                                                          */
/* -------------------------------------------------------------------------- */

describe('toDate / toDateOrNull', () => {
  const when = new Date(2026, 1, 13, 19, 0);

  it('accepts Timestamps, Dates and epoch millis', () => {
    expect(toDate(ts(when), new Date(0))).toEqual(when);
    expect(toDate(when, new Date(0))).toEqual(when);
    expect(toDate(when.getTime(), new Date(0))).toEqual(when);
  });

  it('falls back for anything else', () => {
    const fallback = new Date(2020, 0, 1);
    expect(toDate(null, fallback)).toBe(fallback);
    expect(toDate(undefined, fallback)).toBe(fallback);
    expect(toDate('2026-02-13', fallback)).toBe(fallback);
    expect(toDateOrNull(null)).toBeNull();
    expect(toDateOrNull('nope')).toBeNull();
  });
});

/* -------------------------------------------------------------------------- */
/* toStudent                                                                   */
/* -------------------------------------------------------------------------- */

describe('toStudent', () => {
  it('reads a stored gender, and anything unrecognised as none', () => {
    expect(toStudent(fakeSnapshot({ data: { gender: 'male' } })).gender).toBe('male');
    expect(toStudent(fakeSnapshot({ data: { gender: 'X' } })).gender).toBeNull();
    expect(toStudent(fakeSnapshot({ data: {} })).gender).toBeNull();
  });

  it('shows the day of a staged birthday, never its year', () => {
    expect(toStudent(fakeSnapshot({ data: { birthday: '2015-03-14' } })).birthday).toBe('03-14');
    expect(toStudent(fakeSnapshot({ data: { birthday: '03-14' } })).birthday).toBe('03-14');
    expect(toStudent(fakeSnapshot({ data: { birthday: 'March 14' } })).birthday).toBeNull();
    expect(toStudent(fakeSnapshot({ data: {} })).birthday).toBeNull();
  });

  it('never claims a profile is complete', () => {
    // Only Planning Center knows whether a parent can be reached, and a Tally
    // document is not Planning Center. A leftover `profileComplete: true` from
    // before this collection stopped being a mirror must not be believed —
    // it would hide a student from the list the core team uses to chase
    // missing contact details.
    const understated = toStudent(
      fakeSnapshot({
        data: { profileComplete: true, contactPhone: '555-0100', contactEmail: 'a@b.org' },
      }),
    );

    expect(understated.profileComplete).toBe(false);
    expect(understated.fromPlanningCenter).toBe(false);
  });

  it('stops answering for a visitor once their push has landed', () => {
    /*
     * `false` means "nobody can be reached about them", and a document is only
     * entitled to say that while there is nowhere upstream for a parent to
     * live. After the push there is: the answer belongs to Planning Center, and
     * `null` — nobody asked — is what lets it be given.
     *
     * Said `false` regardless once, on the reasoning that a roster entry wins
     * as soon as Planning Center knows them. It does, while the roster is
     * carrying them; it is not in the gap after a push, nor for anybody the
     * roster read could not resolve. In that gap a contact Tally had just
     * written upstream could not clear the flag, so the student stayed on the
     * "incomplete profiles" list permanently.
     */
    const pushed = toStudent(fakeSnapshot({ data: { pcoPersonId: '4200099' } }));

    expect(pushed.profileComplete).toBeNull();
    // Still Tally's document, whatever it now points at.
    expect(pushed.fromPlanningCenter).toBe(false);
  });

  it('answers for a visitor who exists nowhere else', () => {
    const own = toStudent(fakeSnapshot({ data: { pcoPersonId: null } }));

    expect(own.profileComplete).toBe(false);
  });

  it('stops answering once an Attendees push has landed, in that spelling of the link', () => {
    /*
     * The push to Attendees writes the generic pair and never `pcoPersonId`
     * — `upstreamBackend` / `upstreamPersonId` is the contract. Reading only
     * the Planning Center spelling left every visitor pushed there saying
     * `false` for good, for the same reason the test above exists.
     */
    const pushed = toStudent(
      fakeSnapshot({ data: { upstreamBackend: 'a32', upstreamPersonId: '8c1f2c34' } }),
    );

    expect(pushed.profileComplete).toBeNull();

    // Half a pair is no link, and neither is a backend nobody has heard of.
    expect(toStudent(fakeSnapshot({ data: { upstreamBackend: 'a32' } })).profileComplete).toBe(
      false,
    );
    expect(
      toStudent(fakeSnapshot({ data: { upstreamPersonId: '8c1f2c34' } })).profileComplete,
    ).toBe(false);
    expect(
      toStudent(fakeSnapshot({ data: { upstreamBackend: 'Object', upstreamPersonId: '1' } }))
        .profileComplete,
    ).toBe(false);
  });

  it('answers null for a document that holds no grade, rather than inventing a 6', () => {
    // An annotation written against somebody the backend holds no grade for.
    // This used to answer 6 with a `gradeOnFile: false` flag beside it, which
    // every screen had to remember to consult before printing the number.
    const annotated = toStudent(fakeSnapshot({ data: { pcoPersonId: '4200099', notes: 'Drives' } }));

    expect(annotated.grade).toBeNull();
  });

  it('takes a grade a human typed at face value', () => {
    const visitor = toStudent(fakeSnapshot({ data: { grade: 9 } }));

    expect(visitor.grade).toBe(9);
  });

  it('answers null for a grade outside what Tally can represent', () => {
    // Honest rather than confident: a 14 is not a 12, and saying so beats
    // rounding somebody into the band and asserting it as a fact.
    expect(toStudent(fakeSnapshot({ data: { grade: 14 } })).grade).toBeNull();
  });

  it('leaves attendance markers null until the student has been checked in', () => {
    const student = toStudent(fakeSnapshot({ data: {} }));
    expect(student.firstAttendedAt).toBeNull();
    expect(student.lastAttendedAt).toBeNull();
  });

  it('reads only a real boolean as a yes', () => {
    /*
     * Every one of these decides something a leader sees: the visitor badge,
     * whether a push is still owed, whether the row is waiting on somebody to
     * look at it. A string, a 1, or an older spelling of the field must read as
     * "no" rather than as "yes" — an unset flag is the ordinary case, and a
     * screen full of badges nobody can clear is worse than no badge.
     */
    const wrong = toStudent(
      fakeSnapshot({
        data: {
          isVisitor: 'yes',
          upstreamPushPending: 1,
          upstreamRecordMissing: 'true',
          pendingReview: {},
        },
      }),
    );

    expect(wrong).toMatchObject({
      isVisitor: false,
      upstreamPushPending: false,
      upstreamRecordMissing: false,
      pendingReview: false,
    });

    const right = toStudent(fakeSnapshot({ data: { isVisitor: true, pendingReview: true } }));
    expect(right).toMatchObject({ isVisitor: true, pendingReview: true });
  });

  it('is active unless the document says the one word that means otherwise', () => {
    // "inactive" is the only value that takes somebody off the roster, so
    // anything else — including a typo, and including nothing — leaves them on
    // it. Getting this the other way round empties a ministry's roster.
    expect(toStudent(fakeSnapshot({ data: { status: 'inactive' } })).status).toBe('inactive');
    expect(toStudent(fakeSnapshot({ data: { status: 'active' } })).status).toBe('active');
    expect(toStudent(fakeSnapshot({ data: { status: 'archived' } })).status).toBe('active');
    expect(toStudent(fakeSnapshot({ data: {} })).status).toBe('active');
  });

  it('folds both spellings of "merged from" into one list, without repeats', () => {
    /*
     * `mergedFromStudentId` predates a keeper being able to absorb more than
     * one duplicate. Both spellings can be on the same document — the older
     * merge wrote one, a later one wrote the other — and the list is what every
     * screen reads to know which ids now point here.
     */
    const keeper = toStudent(
      fakeSnapshot({
        data: {
          mergedFromStudentIds: ['pco_1', 'pco_2', 7, null],
          mergedFromStudentId: 'pco_1',
        },
      }),
    );

    expect(keeper.mergedFromStudentIds).toEqual(['pco_1', 'pco_2']);
  });

  it('reads the older single field on its own', () => {
    const keeper = toStudent(fakeSnapshot({ data: { mergedFromStudentId: 'pco_9' } }));
    expect(keeper.mergedFromStudentIds).toEqual(['pco_9']);

    // And a document that absorbed nobody has an empty list, not a list with
    // something in it: the badge counts this.
    expect(toStudent(fakeSnapshot({ data: {} })).mergedFromStudentIds).toEqual([]);
    expect(
      toStudent(fakeSnapshot({ data: { mergedFromStudentIds: 'pco_1' } })).mergedFromStudentIds,
    ).toEqual([]);
  });

  it('prefers the stored search key over one rebuilt from the name', () => {
    // The stored key is what the server wrote and what a roster search matches
    // on; rebuilding it here would quietly disagree with the index on any name
    // the two normalise differently.
    const stored = toStudent(
      fakeSnapshot({ data: { firstName: 'Jamie', lastName: 'Rivera', searchName: 'jamie r' } }),
    );
    expect(stored.searchName).toBe('jamie r');

    // And builds one when the document has none, so an older write is findable.
    const rebuilt = toStudent(fakeSnapshot({ data: { firstName: 'Jamie', lastName: 'Rivera' } }));
    expect(rebuilt.searchName).toBe('jamie rivera');
  });
});

/* -------------------------------------------------------------------------- */
/* fromRosterPerson                                                            */
/* -------------------------------------------------------------------------- */

describe('fromRosterPerson', () => {
  const NOW = new Date(2026, 1, 13, 19, 0);

  function person(overrides: Partial<PcoRosterPerson> = {}): PcoRosterPerson {
    return {
      id: 'pco_500',
      pcoPersonId: '500',
      firstName: 'Bree',
      lastName: 'Sandoval',
      grade: 7,
      status: 'active',
      searchName: 'bree sandoval',
      profileComplete: true,
      hasAllergies: false,
      birthday: null,
      ...overrides,
    };
  }

  it('is upstream’s row, not Tally’s: no visitor badge and nothing to push', () => {
    // The mirror image of `toStudent`. This row came *from* the backend, so
    // there is nothing owed to it and nobody added them at a door.
    expect(fromRosterPerson(person(), NOW)).toMatchObject({
      fromPlanningCenter: true,
      isVisitor: false,
      upstreamPushPending: false,
    });
  });

  it('carries the linkage on the row, so a grafted student still names a backend', () => {
    /*
     * `mergeRoster` moves this row under a visitor document's id, where the
     * `pco_`/`a32_` prefix stops answering — so the backend has to travel as a
     * field. A stored roster written before the field existed is Planning
     * Center's, because nothing else existed then.
     */
    expect(fromRosterPerson(person({ backendId: 'a32', id: 'a32_9f0c' }), NOW)).toMatchObject({
      upstreamBackend: 'a32',
      createdBy: 'attendees32',
    });

    expect(fromRosterPerson(person({ id: 'a32_9f0c' }), NOW)).toMatchObject({
      upstreamBackend: 'a32',
      // Not the backend of the id: the sentinel says which *sync* wrote the
      // row, and only an explicit `backendId` says that.
      createdBy: 'planning-center',
    });

    expect(fromRosterPerson(person({ id: 'legacy-id' }), NOW)).toMatchObject({
      upstreamBackend: 'pco',
      createdBy: 'planning-center',
    });
  });

  it('dates the row to the epoch, so nobody predates the gatherings they missed', () => {
    /*
     * `createdAt` has one job: deciding whether a student could plausibly have
     * attended a past gathering. Stamping somebody the church already had on
     * file with the moment we happened to read them would put every event
     * before every student, and the MIA list would be empty for ever.
     */
    expect(fromRosterPerson(person(), NOW).createdAt).toEqual(new Date(0));
    expect(fromRosterPerson(person(), NOW).updatedAt).toEqual(NOW);
  });

  it('reads a missing birthday as none rather than as undefined', () => {
    // A roster parked in local storage by a build that predates the field
    // comes back without it, and `undefined` reaches the badge as "not
    // missing" — which is the one answer nobody can act on.
    const { birthday: _dropped, ...older } = person();

    expect(fromRosterPerson(older as PcoRosterPerson, NOW).birthday).toBeNull();
  });

  it('carries gender through, and reads a missing one as none', () => {
    expect(fromRosterPerson(person({ gender: 'male' }), NOW).gender).toBe('male');
    // An older server, or a roster parked before the field existed.
    expect(fromRosterPerson(person(), NOW).gender).toBeNull();
  });
});

/* -------------------------------------------------------------------------- */
/* toAttendance — the pending serverTimestamp case                             */
/* -------------------------------------------------------------------------- */

describe('toAttendance', () => {
  it('reads when a kiosk record reached Tally, and the entries an earlier tap replaced', () => {
    const tap = new Date(2026, 8, 27, 9, 41);
    const monday = new Date(2026, 8, 28, 9, 2);
    const counselor = new Date(2026, 8, 27, 10, 5);
    const record = toAttendance(
      fakeSnapshot({
        data: {
          checkedInAt: ts(tap),
          recordedAt: ts(monday),
          checkedOutRecordedAt: ts(monday),
          laterCheckIn: { at: ts(counselor), by: 'uid-casey', method: 'search' },
          laterCheckOut: { at: null, by: 7 },
        },
      }),
      'event-1',
    );
    expect(record.recordedAt).toEqual(monday);
    expect(record.checkedOutRecordedAt).toEqual(monday);
    expect(record.laterCheckIn).toEqual({ at: counselor, by: 'uid-casey' });
    // A displaced entry is read defensively, as every stored value is.
    expect(record.laterCheckOut).toEqual({ at: null, by: null });
  });

  it('carries a kiosk time Tally cannot vouch for as exactly that, and nothing else as it', () => {
    const tap = ts(new Date(2026, 8, 27, 9, 41));
    const flagged = toAttendance(
      fakeSnapshot({ data: { checkedInAt: tap, timeUncertain: true, checkedOutTimeUncertain: true } }),
      'event-1',
    );
    expect(flagged.timeUncertain).toBe(true);
    expect(flagged.checkedOutTimeUncertain).toBe(true);

    for (const value of [false, 'true', 1, null]) {
      const record = toAttendance(
        fakeSnapshot({ data: { checkedInAt: tap, timeUncertain: value, checkedOutTimeUncertain: value } }),
        'event-1',
      );
      expect(record, JSON.stringify(value)).not.toHaveProperty('timeUncertain');
      expect(record, JSON.stringify(value)).not.toHaveProperty('checkedOutTimeUncertain');
    }
  });

  it('leaves them off a record the kiosk never sent, rather than reading them as null', () => {
    const tap = ts(new Date(2026, 8, 27, 9, 41));
    for (const data of [
      { checkedInAt: tap, laterCheckIn: 'x', laterCheckOut: null },
      { checkedInAt: tap, laterCheckIn: [], laterCheckOut: [{ at: tap, by: 'uid-casey' }] },
    ]) {
      const record = toAttendance(fakeSnapshot({ data }), 'event-1');
      for (const key of ['recordedAt', 'checkedOutRecordedAt', 'laterCheckIn', 'laterCheckOut']) {
        expect(record).not.toHaveProperty(key);
      }
    }
  });

  it('dates a locally-pending check-in to now, not to the epoch', () => {
    // What `onSnapshot` delivers between the tap and the server ack.
    const before = Date.now();
    const record = toAttendance(
      fakeSnapshot({
        id: 'student-7',
        data: { studentId: 'student-7', checkedInAt: null, method: 'tap' },
        hasPendingWrites: true,
      }),
      'event-1',
    );
    const after = Date.now();

    expect(record.checkedInAt.getTime()).toBeGreaterThanOrEqual(before);
    expect(record.checkedInAt.getTime()).toBeLessThanOrEqual(after);
    expect(Number.isNaN(record.checkedInAt.getTime())).toBe(false);
    expect(record.checkedInAt.getTime()).toBeGreaterThan(0);
  });

  it('does not invent a time for a confirmed record that is genuinely missing one', () => {
    const record = toAttendance(
      fakeSnapshot({ data: { studentId: 'student-7' }, hasPendingWrites: false }),
      'event-1',
    );
    expect(record.checkedInAt.getTime()).toBe(0);
  });

  it('uses the server timestamp once it lands', () => {
    const checkedInAt = new Date(2026, 1, 13, 19, 32);
    const record = toAttendance(
      fakeSnapshot({ data: { checkedInAt: ts(checkedInAt) } }),
      'event-1',
    );
    expect(record.checkedInAt).toEqual(checkedInAt);
  });

  /*
   * The four states of `checkedOutAt`, and why they have to stay apart.
   *
   * An absent key is the whole "still in the room" state, so it cannot share
   * an encoding with anything else — which is why the undo deletes the field
   * rather than nulling it, and why a pending write is distinguishable from a
   * document somebody hand-wrote in the console.
   */
  it('reads an absent check-out as still in the room', () => {
    const record = toAttendance(fakeSnapshot({ data: { studentId: 'student-7' } }), 'event-1');
    expect(record.checkedOutAt).toBeNull();
    expect(record.checkedOutBy).toBeNull();
  });

  it('uses the pickup time once it lands', () => {
    const checkedOutAt = new Date(2026, 1, 13, 20, 45);
    const record = toAttendance(
      fakeSnapshot({ data: { checkedOutAt: ts(checkedOutAt), checkedOutBy: 'counselor-2' } }),
      'event-1',
    );
    expect(record.checkedOutAt).toEqual(checkedOutAt);
    expect(record.checkedOutBy).toBe('counselor-2');
  });

  it('dates a locally-pending check-out to now, so the row leaves the room at once', () => {
    // Without this the child would stay in the Present view until the server
    // answered — the one thing the pickup flow must not do.
    const before = Date.now();
    const record = toAttendance(
      fakeSnapshot({
        data: { studentId: 'student-7', checkedOutAt: null, checkedOutBy: 'counselor-2' },
        hasPendingWrites: true,
      }),
      'event-1',
    );
    const after = Date.now();

    expect(record.checkedOutAt).not.toBeNull();
    expect(record.checkedOutAt!.getTime()).toBeGreaterThanOrEqual(before);
    expect(record.checkedOutAt!.getTime()).toBeLessThanOrEqual(after);
  });

  it('treats a confirmed null as no check-out at all', () => {
    // A document somebody hand-wrote in the console. It says no more than an
    // absent key would, and must not read as a pickup with no time.
    const record = toAttendance(
      fakeSnapshot({ data: { studentId: 'student-7', checkedOutAt: null }, hasPendingWrites: false }),
      'event-1',
    );
    expect(record.checkedOutAt).toBeNull();
  });

  it('falls back to the document id for studentId and to the argument for eventId', () => {
    const record = toAttendance(fakeSnapshot({ id: 'student-7', data: {} }), 'event-99');
    expect(record.id).toBe('student-7');
    expect(record.studentId).toBe('student-7');
    expect(record.eventId).toBe('event-99');
  });

  it('keeps every method the app can actually produce', () => {
    // Each of these is a different door: the roster search, the quick-add
    // modal, a leader typing up a register, an import, and the lobby kiosk.
    // Folding any of them into "tap" loses the only record of how a child
    // arrived, which is what the insights screen counts.
    for (const method of ['search', 'quick-add', 'manual', 'import', 'kiosk'] as const) {
      expect(toAttendance(fakeSnapshot({ data: { method } }), 'e').method).toBe(method);
    }
  });

  it('coerces an unrecognised check-in method to "tap"', () => {
    expect(toAttendance(fakeSnapshot({ data: { method: 'telepathy' } }), 'e').method).toBe('tap');
    expect(toAttendance(fakeSnapshot({ data: {} }), 'e').method).toBe('tap');
    expect(toAttendance(fakeSnapshot({ data: { method: 'quick-add' } }), 'e').method).toBe(
      'quick-add',
    );
  });

  it('keeps "import" — a row that came from Check-Ins history, not a thumb', () => {
    // Coercing it to "tap" would silently claim a counselor tapped two years
    // of kiosk records, which is exactly what `method` exists to distinguish.
    expect(toAttendance(fakeSnapshot({ data: { method: 'import' } }), 'e').method).toBe('import');
  });
});

/* -------------------------------------------------------------------------- */
/* toEvent                                                                     */
/* -------------------------------------------------------------------------- */

describe('toEvent', () => {
  it('defaults a one-off to requiring RSVPs when the flag is absent', () => {
    expect(toEvent(fakeSnapshot({ data: { mode: 'oneoff' } })).requiresRsvp).toBe(true);
  });

  it('does not default a recurring event to requiring RSVPs', () => {
    expect(toEvent(fakeSnapshot({ data: { mode: 'recurring' } })).requiresRsvp).toBe(false);
    expect(toEvent(fakeSnapshot({ data: {} })).requiresRsvp).toBe(false);
  });

  it('honours an explicit flag in either direction', () => {
    expect(
      toEvent(fakeSnapshot({ data: { mode: 'oneoff', requiresRsvp: false } })).requiresRsvp,
    ).toBe(false);
    expect(
      toEvent(fakeSnapshot({ data: { mode: 'recurring', requiresRsvp: true } })).requiresRsvp,
    ).toBe(true);
  });

  it('reads an extra date, and drops any rule left on it', () => {
    const rule = { frequency: 'weekly', interval: 1, weekdays: [5], monthlyMode: 'dayOfMonth', until: null, count: null };
    const extra = toEvent(fakeSnapshot({ data: { mode: 'recurring', extra: true, recurrence: rule } }));
    expect(extra.extra).toBe(true);
    expect(extra.recurrence).toBeNull();

    // Only a night of a chain can be one, and only an explicit true counts.
    expect(toEvent(fakeSnapshot({ data: { mode: 'oneoff', extra: true } })).extra).toBe(false);
    expect(toEvent(fakeSnapshot({ data: { mode: 'recurring', extra: 'yes' } })).extra).toBe(false);
    expect(toEvent(fakeSnapshot({ data: {} })).extra).toBe(false);
  });

  it('reads a description, and treats an empty one as absent', () => {
    expect(toEvent(fakeSnapshot({ data: { description: 'Pizza and a talk.' } })).description).toBe(
      'Pizza and a talk.',
    );
    expect(toEvent(fakeSnapshot({ data: { description: '' } })).description).toBeNull();
    expect(toEvent(fakeSnapshot({ data: {} })).description).toBeNull();
  });

  it('keeps an icon the app can actually draw', () => {
    expect(toEvent(fakeSnapshot({ data: { icon: 'church' } })).icon).toBe('church');
  });

  it('drops an icon that is not in the catalogue', () => {
    // A name from a future version, or one somebody typed into the console. An
    // empty tile in a list of full ones reads as a bug; no tile reads as "this
    // gathering has no icon", which is true.
    expect(toEvent(fakeSnapshot({ data: { icon: 'rocket_launch_2000' } })).icon).toBeNull();
    expect(toEvent(fakeSnapshot({ data: { icon: 42 } })).icon).toBeNull();
    expect(toEvent(fakeSnapshot({ data: {} })).icon).toBeNull();
  });

  it('coerces an unknown mode to recurring', () => {
    expect(toEvent(fakeSnapshot({ data: { mode: 'festival' } })).mode).toBe('recurring');
  });

  it('cascades missing window boundaries off the start time', () => {
    const startAt = new Date(2026, 1, 13, 19, 0);
    const event = toEvent(fakeSnapshot({ data: { startAt: ts(startAt) } }));

    expect(event.startAt).toEqual(startAt);
    expect(event.endAt).toEqual(startAt);
    expect(event.checkInOpensAt).toEqual(startAt);
    expect(event.checkInClosesAt).toEqual(startAt);
  });

  it('names an untitled event rather than rendering a blank row', () => {
    expect(toEvent(fakeSnapshot({ data: {} })).title).toBe('Untitled event');
  });

  it('normalises a stored recurrence against the event’s own start', () => {
    const startAt = new Date(2026, 6, 24, 19, 0); // a Friday
    const event = toEvent(
      fakeSnapshot({
        data: {
          startAt: ts(startAt),
          recurrence: { frequency: 'weekly', interval: 0, weekdays: [5, 5, 9], count: 13 },
        },
      }),
    );

    expect(event.recurrence).toEqual({
      frequency: 'weekly',
      interval: 1,
      weekdays: [5],
      monthlyMode: 'dayOfMonth',
      monthlyPosition: null,
      until: null,
      count: 13,
    });
  });

  it('keeps the weekday reading a monthly rule was written with', () => {
    // 28 Aug 2026 is the fourth Friday and the last. A rule saved as "the
    // fourth" stays the fourth on that night; one written before the field
    // existed, or with a reading the date cannot carry, takes the date's own.
    const startAt = new Date(2026, 7, 28, 19, 0);
    const read = (recurrence: Record<string, unknown>) =>
      toEvent(fakeSnapshot({ data: { startAt: ts(startAt), recurrence } })).recurrence
        ?.monthlyPosition;
    const monthly = { frequency: 'monthly', interval: 1, weekdays: [], monthlyMode: 'dayOfWeek' };

    expect(read({ ...monthly, monthlyPosition: 4 })).toBe(4);
    expect(read({ ...monthly, monthlyPosition: -1 })).toBe(-1);
    expect(read(monthly)).toBe(-1);
    expect(read({ ...monthly, monthlyPosition: 2 })).toBe(-1);
    expect(read({ ...monthly, monthlyPosition: 'fourth' })).toBe(-1);
    expect(read({ ...monthly, monthlyMode: 'dayOfMonth', monthlyPosition: 4 })).toBeNull();
  });

  it('reads anything that is not a recurrence rule as "does not repeat"', () => {
    const cases = [undefined, null, 'weekly', 42, [], {}, { frequency: 'fortnightly' }];
    for (const recurrence of cases) {
      expect(toEvent(fakeSnapshot({ data: { recurrence } })).recurrence).toBeNull();
    }
  });

  it('drops a malformed end date rather than making a live series look finished', () => {
    const event = toEvent(
      fakeSnapshot({ data: { recurrence: { frequency: 'weekly', until: '2026-02-31' } } }),
    );
    expect(event.recurrence?.until).toBeNull();
  });

  it('reads a legacy "daily" rule as the every-weekday rule it always meant', () => {
    const event = toEvent(
      fakeSnapshot({ data: { recurrence: { frequency: 'daily', interval: 1 } } }),
    );

    expect(event.recurrence?.frequency).toBe('weekly');
    expect(event.recurrence?.weekdays).toEqual([0, 1, 2, 3, 4, 5, 6]);
  });

  it('ignores a recurrence on a one-off, which happens once by definition', () => {
    expect(
      toEvent(fakeSnapshot({ data: { mode: 'oneoff', recurrence: { frequency: 'weekly' } } }))
        .recurrence,
    ).toBeNull();
  });

  it('keeps a monthly rule’s mode, and reads anything else as day-of-month', () => {
    // "The third Tuesday" and "the 15th" are different gatherings. Only the one
    // word means the former, so a missing or garbled value has to fall to the
    // date — which is the rule the editor writes by default.
    const byWeekday = toEvent(
      fakeSnapshot({
        data: { recurrence: { frequency: 'monthly', monthlyMode: 'dayOfWeek' } },
      }),
    );
    expect(byWeekday.recurrence?.monthlyMode).toBe('dayOfWeek');

    for (const monthlyMode of [undefined, 'dayofweek', 'weekday', 3]) {
      const event = toEvent(
        fakeSnapshot({ data: { recurrence: { frequency: 'monthly', monthlyMode } } }),
      );
      expect(event.recurrence?.monthlyMode).toBe('dayOfMonth');
    }
  });

  it('keeps an end date that is a date', () => {
    // The other half of the malformed-`until` test below it: a real one has to
    // survive, or a series a leader ended would repeat for ever.
    const event = toEvent(
      fakeSnapshot({ data: { recurrence: { frequency: 'weekly', until: '2026-06-26' } } }),
    );
    expect(event.recurrence?.until).toBe('2026-06-26');

    // And a value that is not even a string is not an end date.
    expect(
      toEvent(fakeSnapshot({ data: { recurrence: { frequency: 'weekly', until: 20260626 } } }))
        .recurrence?.until,
    ).toBeNull();
  });

  it('reads an interval and a count only when they are numbers', () => {
    const event = toEvent(
      fakeSnapshot({
        data: { recurrence: { frequency: 'weekly', interval: 'two', count: 'ten' } },
      }),
    );

    // One week, no end: the rule the editor produces when nobody says
    // otherwise, rather than a rule with `NaN` in it that projects nothing.
    expect(event.recurrence).toMatchObject({ interval: 1, count: null });

    // And a number that is not finite is not a number of anything. Firestore
    // can hold a NaN or an Infinity, and either would make the projection
    // silently produce no occurrences at all.
    const notFinite = toEvent(
      fakeSnapshot({
        data: { recurrence: { frequency: 'weekly', interval: Number.NaN, count: Infinity } },
      }),
    );
    expect(notFinite.recurrence).toMatchObject({ interval: 1, count: null });

    const real = toEvent(
      fakeSnapshot({ data: { recurrence: { frequency: 'weekly', interval: 2, count: 10 } } }),
    );
    expect(real.recurrence).toMatchObject({ interval: 2, count: 10 });
  });

  it('lets only a trip borrow a prediction', () => {
    /*
     * A recurring gathering predicts from its own chain. A stray
     * `predictFromChain` on one would silently point the lobby screen at
     * another gathering's regulars — the wrong children ticked, at a door.
     */
    expect(
      toEvent(fakeSnapshot({ data: { mode: 'oneoff', predictFromChain: 'friday' } }))
        .predictFromChain,
    ).toBe('friday');
    expect(
      toEvent(fakeSnapshot({ data: { mode: 'recurring', predictFromChain: 'friday' } }))
        .predictFromChain,
    ).toBeNull();
  });

  it('never turns check-out on because of the shape of a gathering', () => {
    // A nursery is something somebody switches on. An RSVP list is not: a trip
    // with a fixed list is why one-offs have a roster story at all.
    expect(toEvent(fakeSnapshot({ data: { mode: 'oneoff' } }))).toMatchObject({
      requiresRsvp: true,
      requiresCheckOut: false,
    });
    expect(toEvent(fakeSnapshot({ data: { mode: 'recurring' } }))).toMatchObject({
      requiresRsvp: false,
      requiresCheckOut: false,
    });
    expect(
      toEvent(fakeSnapshot({ data: { mode: 'recurring', requiresCheckOut: true } }))
        .requiresCheckOut,
    ).toBe(true);
  });

  it('reads a missing or malformed grade range as every grade', () => {
    const read = (gradeRange?: unknown) =>
      toEvent(fakeSnapshot({ data: { mode: 'recurring', gradeRange } })).gradeRange;
    expect(read()).toBeNull();
    expect(read({ from: 6, to: 1, includeNoGrade: false })).toBeNull();
    expect(read({ from: 1, to: 6, includeNoGrade: true })).toEqual({
      from: 1,
      to: 6,
      includeNoGrade: true,
    });
  });

  it('is a document, so it is materialised by definition', () => {
    // The other half of the calendar is projected in memory and says `false`.
    // A screen decides whether it can edit a row from this.
    expect(toEvent(fakeSnapshot({ data: {} })).materialized).toBe(true);
  });

  it('only honours an explicit "cancelled" status', () => {
    expect(toEvent(fakeSnapshot({ data: {} })).status).toBe('scheduled');
    expect(toEvent(fakeSnapshot({ data: { status: 'postponed' } })).status).toBe('scheduled');
    expect(toEvent(fakeSnapshot({ data: { status: 'cancelled' } })).status).toBe('cancelled');
  });

  it('leaves seriesId null for a one-off', () => {
    expect(toEvent(fakeSnapshot({ data: { mode: 'oneoff' } })).seriesId).toBeNull();
  });
});

/* -------------------------------------------------------------------------- */
/* toRsvp                                                                      */
/* -------------------------------------------------------------------------- */

describe('toRsvp', () => {
  it('coerces an unrecognised status to "yes" and preserves the real ones', () => {
    expect(toRsvp(fakeSnapshot({ data: { status: 'perhaps' } }), 'e').status).toBe('yes');
    expect(toRsvp(fakeSnapshot({ data: { status: 'no' } }), 'e').status).toBe('no');
    expect(toRsvp(fakeSnapshot({ data: { status: 'maybe' } }), 'e').status).toBe('maybe');
  });

  it('takes the student id from the document id, and the event id from the path', () => {
    const rsvp = toRsvp(fakeSnapshot({ id: 'student-3', data: {} }), 'retreat');
    expect(rsvp).toMatchObject({
      id: 'student-3',
      studentId: 'student-3',
      eventId: 'retreat',
      notes: null,
    });
  });
});

/* -------------------------------------------------------------------------- */
/* toUserProfile                                                               */
/* -------------------------------------------------------------------------- */

describe('toUserProfile', () => {
  it('falls back to the least-privileged role for an unknown value', () => {
    expect(toUserProfile(fakeSnapshot({ data: { role: 'superuser' } })).role).toBe('counselor');
    expect(toUserProfile(fakeSnapshot({ data: { role: 'owner' } })).role).toBe('counselor');
    expect(toUserProfile(fakeSnapshot({ data: { role: null } })).role).toBe('counselor');
    expect(toUserProfile(fakeSnapshot({ data: {} })).role).toBe('counselor');
  });

  it('preserves the roles it does recognise', () => {
    expect(toUserProfile(fakeSnapshot({ data: { role: 'admin' } })).role).toBe('admin');
    expect(toUserProfile(fakeSnapshot({ data: { role: 'core' } })).role).toBe('core');
  });

  it('defaults `active` to false, so a malformed doc grants nothing', () => {
    expect(toUserProfile(fakeSnapshot({ data: {} })).active).toBe(false);
    expect(toUserProfile(fakeSnapshot({ data: { active: true } })).active).toBe(true);
  });

  it('uses the document id as the auth uid', () => {
    expect(toUserProfile(fakeSnapshot({ id: 'uid-abc', data: {} })).id).toBe('uid-abc');
  });

  it('dates a stamp the server has not acknowledged yet, because null means never', () => {
    // Offline, the reader's own sign-in heartbeat stays pending, and null drew
    // "Never signed in" on the row of the person holding the phone.
    const at = new Date('2026-09-13T09:05:00Z');
    const pending = {
      id: 'uid-abc',
      data: (options?: { serverTimestamps?: string }) => {
        const stamp = options?.serverTimestamps === 'estimate' ? ts(at) : null;
        return { active: false, lastSeenAt: stamp, accessEndedAt: stamp };
      },
      exists: () => true,
      metadata: { hasPendingWrites: true, fromCache: true },
    } as unknown as DocumentSnapshot<DocumentData>;

    expect(toUserProfile(pending)).toMatchObject({ lastSeenAt: at, accessEndedAt: at });
  });
});



/* -------------------------------------------------------------------------- */
/* toEventSeries                                                               */
/* -------------------------------------------------------------------------- */

describe('toEventSeries', () => {
  it('supplies workable defaults for a half-written series', () => {
    expect(toEventSeries(fakeSnapshot({ id: 'friday', data: {} }))).toEqual({
      id: 'friday',
      title: 'friday',
      dayOfWeek: 0,
      startTime: '19:00',
      endTime: '21:00',
      checkInOpensMinutesBefore: 60,
      checkInClosesMinutesAfter: 60,
      active: true,
      order: 0,
    });
  });
});

/* -------------------------------------------------------------------------- */
/* toSettings                                                                  */
/* -------------------------------------------------------------------------- */

describe('toSettings', () => {
  it('returns the defaults for a document that does not exist yet', () => {
    expect(toSettings(fakeSnapshot({ exists: false }))).toEqual(DEFAULT_SETTINGS);
  });

  it('clamps predictiveOfLastN into 1..12', () => {
    expect(toSettings(fakeSnapshot({ data: { predictiveOfLastN: 0 } })).predictiveOfLastN).toBe(1);
    expect(toSettings(fakeSnapshot({ data: { predictiveOfLastN: -4 } })).predictiveOfLastN).toBe(1);
    expect(toSettings(fakeSnapshot({ data: { predictiveOfLastN: 99 } })).predictiveOfLastN).toBe(12);
    expect(toSettings(fakeSnapshot({ data: { predictiveOfLastN: 5 } })).predictiveOfLastN).toBe(5);
  });

  it('never lets predictiveMinAttended exceed the window it is measured against', () => {
    const settings = toSettings(
      fakeSnapshot({ data: { predictiveOfLastN: 3, predictiveMinAttended: 9 } }),
    );
    expect(settings.predictiveMinAttended).toBe(3);

    // The clamp follows the *clamped* window, not the raw one.
    const overshoot = toSettings(
      fakeSnapshot({ data: { predictiveOfLastN: 99, predictiveMinAttended: 50 } }),
    );
    expect(overshoot).toMatchObject({ predictiveOfLastN: 12, predictiveMinAttended: 12 });
  });

  it('keeps predictiveMinAttended at one or above', () => {
    expect(
      toSettings(fakeSnapshot({ data: { predictiveMinAttended: 0 } })).predictiveMinAttended,
    ).toBe(1);
    expect(
      toSettings(fakeSnapshot({ data: { predictiveMinAttended: -2 } })).predictiveMinAttended,
    ).toBe(1);
  });

  it('keeps the MIA and visitor windows at one or above', () => {
    const settings = toSettings(
      fakeSnapshot({ data: { miaConsecutiveMisses: 0, newVisitorWindowDays: -3 } }),
    );
    expect(settings.miaConsecutiveMisses).toBe(1);
    expect(settings.newVisitorWindowDays).toBe(1);
  });

  it('falls back to the defaults for non-numeric values', () => {
    const settings = toSettings(
      fakeSnapshot({
        data: {
          predictiveOfLastN: 'three',
          predictiveMinAttended: null,
          miaConsecutiveMisses: NaN,
          newVisitorWindowDays: undefined,
        },
      }),
    );
    expect(settings).toMatchObject({
      predictiveOfLastN: DEFAULT_SETTINGS.predictiveOfLastN,
      predictiveMinAttended: DEFAULT_SETTINGS.predictiveMinAttended,
      miaConsecutiveMisses: DEFAULT_SETTINGS.miaConsecutiveMisses,
      newVisitorWindowDays: DEFAULT_SETTINGS.newVisitorWindowDays,
    });
  });

  it('maps the audit fields, leaving them null on an unedited document', () => {
    const updatedAt = new Date(2026, 1, 1, 10, 0);
    expect(
      toSettings(fakeSnapshot({ data: { updatedAt: ts(updatedAt), updatedBy: 'uid-1' } })),
    ).toMatchObject({ updatedAt, updatedBy: 'uid-1' });
    expect(toSettings(fakeSnapshot({ data: {} }))).toMatchObject({
      updatedAt: null,
      updatedBy: null,
    });
  });
});
