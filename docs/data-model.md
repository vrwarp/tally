# Data model

Every collection Tally stores, what is in it, who is allowed to write it, and why it is shaped that
way.

`src/types/index.ts` is the contract. Types suffixed `Doc` are the stored Firestore shapes and use
`Timestamp`; the un-suffixed types are the hydrated application shapes, carrying a document `id` and
native `Date`. The converters in `src/services/converters.ts` translate between the two, so no
component ever handles a `Timestamp`. Access rules are in `firestore.rules`; the "who may write"
column below is a summary of them, not a substitute.

Roles rank `viewer` < `counselor` < `core` < `admin`; `core` is what every screen calls **Leader**. A
role is held in a place, and what somebody may do at an event is the highest they hold in any of the
places on it: see `users.memberOf` and `eventAccess` below, and [cujs.md](cujs.md) for what follows
from it. A `viewer` writes nothing but their own `lastSeenAt` and an `accessRequests` ask. "Active"
means a `users/{uid}` document exists and carries `active: true` — being signed in is not, by
itself, permission to read anything.

---

## Shape

```mermaid
erDiagram
    users ||--o{ attendance : "checkedInBy"
    eventSeries ||--o{ events : "seriesId"
    events ||--o{ attendance : "subcollection"
    events ||--o{ rsvps : "subcollection"
    students ||--o| attendance : "doc id = studentId"
    students ||--o| rsvps : "doc id = studentId"
    invitations ||--o| users : "provisionAccess"

    config_settings {
        int predictiveMinAttended
        int predictiveOfLastN
        int miaConsecutiveMisses
        int newVisitorWindowDays
    }
```

```
users/{uid}                              everybody on the team, and where each of them has a role
groups/{groupId}                         a named list of people
eventAccess/{chainKey}                   which groups are on a gathering
invitations/{emailKey | link_hash}       who may sign in: an address, or a link
eventSeries/{seriesId}                   recurring templates (friday-fellowship, sunday-school)
students/{studentId}                     the roster itself — a document is a membership
events/{eventId}                         a single dated gathering
events/{eventId}/attendance/{studentId}  who showed up
events/{eventId}/rsvps/{studentId}       who said they were coming (one-offs)
accessRequests/{chainKey}__{uid}         somebody asking to be put on a gathering
kioskDevices/{deviceId}                  a paired lobby kiosk's standing
kioskParkedRecords/{recordId}            a kiosk tap that reached Tally but not the register
kioskPresence/{chainKey}                 which kiosks are set to a gathering, for the people on it
transitions/{chainKey}__{studentId}      this gathering no longer expects this student
config/settings                          tunable thresholds
config/planningCenter                    the non-secret Planning Center settings
config/attendees32                       the non-secret Attendees settings
config/backends                          cross-backend choices (default push target)
```

All paths are built from `src/lib/paths.ts`. Nothing constructs a path by string concatenation.

---

## The decisions worth explaining

### 1. Attendance and RSVP documents are keyed by student id

`events/{eventId}/attendance/{studentId}` — the document id *is* the student id, not a generated one.

Check-in happens on several phones at once, at a door, on church wifi. Two counselors tapping the
same student a second apart with auto-generated ids would produce two attendance rows, a head count
one too high, and a "checked in twice" row somebody has to notice and delete. Keying on the student
makes the write idempotent by construction: both taps address the same document and the second
harmlessly overwrites the first. No transaction, no client-side coordination, no read-before-write.

`firestore.rules` enforces `request.resource.data.studentId == studentId` rather than trusting the
client to key correctly, because idempotency that depends on well-behaved callers is not idempotency.

The same reasoning applies to `events/{eventId}/rsvps/{studentId}`: adding a student to a trip list
twice — off a paper sign-up sheet and again from a text message — addresses one document rather than
producing two rows for the same kid.

The cost is that a student can be present at most once per event, which is exactly the invariant we
want, and that history cannot be re-keyed if a student record is merged — which is why students are
deactivated rather than deleted.

### 2. Three denormalised fields on `students`, each carrying an invariant

Everything else the app shows is derived on the client by pure functions. These three are stored,
and each one is stored for a specific reason:

| Field | Invariant | Why it is stored |
| --- | --- | --- |
| `profileComplete` | `true` exactly when `contactPhone` or `contactEmail` is non-empty. Always written via `computeProfileComplete`. | "Incomplete Profiles" must be an indexed query (`status` + `profileComplete` + `createdAt`), not a scan of the whole collection. The converter recomputes it on read as well, so a profile edited through the Firebase console cannot leave a stale flag behind. |
| `searchName` | Lowercased, single-spaced `"first last"`, written via `buildSearchName` — then widened by `withPinyin` when it holds Chinese: `蔡秉洲` is stored as `蔡秉洲 caibingzhou cbz tsaibingzhou`. | Firestore has no substring search. This is the key the roster's search bar matches against, without loading a secondary index. Recomputed on read if missing. Stored raw apart from case and spacing: accents, punctuation and typos are all folded at match time by `createSearchMatcher`, so the matching rules can change without a migration. The pinyin is there because the lobby kiosk's keyboard has no IME, so a Chinese name is otherwise unreachable by typing; the dictionary that produces it is close to a megabyte and lives only in the functions package (`functions/src/names/pinyin.ts`). Every server write path adds it, `onStudentNamed` catches what the client writes for itself, and `npm run pinyin:backfill` catches up rows nothing has touched. The token order is a contract: the canonical romanization comes first, and `nameSortKey` reads it to file the child under the letter a reader would look for. |
| `firstAttendedAt` | Written on a student's first ever check-in, and never moved *later*. | "New Visitors" asks "who arrived in the last seven days". Deriving that from attendance would need history older than the loaded window to prove it is really a *first*. Because the field never moves later, back-filling an older event does not retroactively unmake somebody a visitor. It does move *earlier*, and only the Check-Ins history import moves it: that import is the one thing that can discover a student was here long before the date on file, and keeping the later date would read as "first seen in July" above a row saying they were present in May — and put a two-year regular on the New Visitors list. Earlier is safe in the direction that matters, since it can only ever remove somebody from that list, never invent one. The import moves `createdAt` with it, for the reason in the row below. |

`lastAttendedAt` is a fourth, weaker case: a display convenience that only ever moves forward, so
checking a student into a historical event does not rewrite their "last seen" into the past. Undoing
a check-in deliberately leaves both dates alone — recomputing them would need a scan of every past
event, and the dashboard derives its real numbers from attendance documents anyway. These fields are
conveniences, not the ledger.

Which makes both of them high-water marks rather than sightings: they can name a night the register
does not, because a taken-back tap, a deleted gathering or a `markPresentOnly` write leaves them
standing. Every screen that shows one has to decide what to do about that, and the rule is the same
everywhere — the ledger wins wherever the ledger can speak, and the stored field covers the rest. The
MIA list already worked this way (`computeMiaFor` reports the night it found; `computeUnseen` falls
back to `lastAttendedAt` only when the window holds no sighting), and the profile does it through
`reconcileSeen`, which has a year of the student's own attendance documents in hand and so can
overrule a stored date by pointing at the very night it names. Screens with no history loaded — the
roster's last-seen column — show the field as-is, because there is nothing to check it against.

### 3. A gathering with no attendance is a cancelled one

`status: 'cancelled'` is the honest answer to "did this happen?" only when somebody remembered to open
Tally and say so. Gatherings are called off for weather, for a funeral, for a burst pipe in the hall —
and on that evening nobody is thinking about the attendance app. The field is therefore reliable when
it is `'cancelled'` and unreliable when it is `'scheduled'`.

What is always reliable is the attendance subcollection. A gathering that ran has somebody in it; a
gathering that never ran is empty. So every derivation over history treats a finished gathering with
no attendance as cancelled, whether or not it is marked. The rule is one predicate,
`src/lib/sessionHistory.ts`, applied everywhere history is read:

| Where | Without the rule | With it |
| --- | --- | --- |
| MIA list | Every student in the ministry gains a miss for a night that did not happen, and three snow weeks flag all of them. | The night is neither a miss nor a reprieve; streaks close over it. |
| Recent filter | The cancelled Friday consumes one of the last three slots, and "2 of 3" becomes unreachable for regulars. | The window filters *before* it slices, so it reaches a week further back for a third real Friday. |
| Trend strip | A zero bar mid-strip, which reads as attendance collapsing, and an average dragged down with it. | The gathering is simply not plotted. |
| Student page | A chip labelled "Missed", accusing a student of an absence at an event nobody attended. | A faded chip labelled "Cancelled" or "No one", and the streak beside it skips the night. |

The cost is that a gathering somebody genuinely forgot to take attendance at also stops counting. That
is unavoidable — the two cases are identical in the data — and it is the forgiving direction: nobody
receives a "we've missed you" phone call over a night with no record of anyone at all. The screens say
what they inferred rather than hiding it: the dashboard header notes how many scheduled gatherings had
nobody checked in, and the event page says the night is being counted as cancelled and offers both
repairs (take the attendance now, or cancel the event on purpose).

An explicit `'cancelled'` still wins over the inference, even when a few students were checked in
before the call was made. A leader saying "this did not happen" outranks a guess, and the alternative
would make un-cancelling the only way to stop a cancelled night counting as everyone else's absence.

### 4. Check-out is a ternary state, and it never touches attendance

`events/{eventId}.requiresCheckOut` turns the roster ternary: absent (no document), present
(a document with no `checkedOutAt`), checked out (a document with one). It is for a room children are
handed back from rather than a register of who came — a nursery, where the number a volunteer needs
mid-service is not how many arrived but how many are still here.

**A missed check-out is not a miss.** `presentStudentIds` still means everybody who was checked in,
so the head count, the MIA derivation, the trend strip and every dashboard metric read exactly what
they always read. The live number is a sibling, `inRoom`, and `inRoom + checkedOut === present` is
the invariant. Nothing on any screen marks a student without a pickup: no badge, no dash, no warning
colour. Half a nursery walking off without telling anybody is a normal morning.

**There is no sweeper.** Nothing ever invents a pickup time for a child somebody forgot to check
out. A fabricated timestamp on a custody record is worse than an absent one, and an absent one is
already the honest answer.

**Undo deletes the field rather than nulling it**, and that asymmetry is load-bearing. A pending
`serverTimestamp()` reads back as `null` in the optimistic local snapshot — the same substitution
`checkedInAt` needs — and `null` is exactly the state that means *still in the room*. Nulling an undo
would leave a child in the Present view until the server answered, and would make a hand-written
console document indistinguishable from a real pickup. So a check-out writes `serverTimestamp()` and
an undo writes `deleteField()`, and the converter can tell all four cases apart.

**A pickup is not gated on who did the check-in.** `validAttendance` demands
`checkedInBy == request.auth.uid`; a check-out deliberately does not, because a shift change would
otherwise either fail or overwrite the provenance of the arrival. It touches `checkedOutAt` and
`checkedOutBy` and nothing else, so the rest of the record survives being handed on.

**The kiosk may record a first pickup, and only that.** It may not move one already standing and may
not undo — correcting a recorded check-out is a staff decision made on the roster, not something an
unattended lobby screen does. The rules enforce that rather than trusting the client to.

### 5. Tally does not track money or paperwork

An earlier version of the RSVP feature carried `waiverSigned`, `paymentReceived`, `amountPaidCents`
and an event-level `feeCents`, and rendered a red "blocked" badge at check-in for anyone outstanding.
All of it is gone.

The honest reason is that it was specified more thoroughly than it was built, and the half-built state
was worse than nothing:

- The security rules carefully let a **counselor** flip `waiverSigned` and `paymentReceived` and
  nothing else — the bus-door case — but the only screen with those toggles lived behind a `core`
  route. The person the red badge was aimed at could see it and had no way to clear it.
- `amountPaidCents` was written by the seed and by no screen ever, so a part payment could not be
  recorded. The "outstanding" total assumed the full fee per head and was therefore confidently wrong
  for exactly the students it most mattered for.

Underneath that, the feature claimed an authority the app does not have. A signed waiver lives in a
folder and a cheque lives in a cash box; Tally reading from neither could only ever hold a stale
second copy, and a counselor who trusts a green tick over the clipboard is worse off than one who
never had the tick. Deciding whether a student may board is also not a call an attendance app should
appear to make.

What this buys, beyond the deletion: `isEligible` reduces to "checked in, or active and not
declined"; `RosterWarning` loses its red tier, so nothing on a roster row looks like a stop sign; and
Tally contains no currency handling at all, which turns [the privacy claim below](#what-is-not-stored)
from a promise into something the code makes self-evident.

The RSVP list itself stayed. Closing a trip roster to the students who signed up is eleven lines and
it earns them.

---

## Collections

### `users/{uid}`

The authorisation table. Document id is the Firebase Auth uid.

| Field | Type | Notes |
| --- | --- | --- |
| `email` | string | The verified address the session signed in with. |
| `displayName` | string \| null | From the auth token, else whatever the profile already held. |
| `memberOf` | map | Where they hold a role: `{ core: [place], counselor: [place], viewer: [place] }`. A place is `church-wide`, a group's id, or `event:{chainKey}` for one gathering by name. In each place once. Keyed by role rather than by place because the rules have no loops: "do they lead anything on this gathering?" is one `hasAny`. |
| `role` | `'viewer' \| 'counselor' \| 'core' \| 'admin' \| 'none'` | The highest role in `memberOf`, kept beside it in the same write, for what belongs to no one gathering. `admin` is the exception: it is not in `memberOf`, and is the whole of what an admin is. `none` is somebody in no place at all. |
| `active` | boolean | The switch. `false` means signed in but not admitted. |
| `createdAt` | Timestamp | Preserved across re-provisioning, so "member since" does not reset on every sign-in. |
| `lastSeenAt` | Timestamp \| null | Bumped by the app itself, always to the server's time — the rules take no other value from the person. |
| `pcoPersonId` | string \| null | The Planning Center person this counselor was matched to, by email. A leftover of the Planning Center allowlist: nothing writes it any more. |
| `invitedBy` | string, or absent | Who let them in: the inviter's uid, or `'deployment'` for an address in `TALLY_ADMIN_EMAILS`. Stamped once, on the sign-in that first admitted them. Absent on a profile older than the stamp whose invitation did not survive. |
| `accessEndedAt`, `accessEndedBy` | Timestamp, string, or absent | When somebody was last suspended, and by whom. Kept when they are let back in. |
| `accessRestoredAt` | Timestamp, or absent | When they were let back in. |

**Who writes:** created by the `provisionAccess` Cloud Function, or by `redeemInvitation` when
somebody arrives on an invite link (both Admin SDK). An admin changes other people's
`active` from the Team screen. `memberOf` and `role` are written only by the `setMembership`
function (`functions/src/membership.ts`), for admins too: "may this person hand that out?" is
answered in one place, and the rules refuse both fields to every browser. Nobody deletes one: access ends with `active: false`, because the invitation still
standing would re-create a deleted profile at the next sign-in. A user may update **only** `lastSeenAt` on their own.

Nobody, not even an admin, may change their **own** `active` or whether they are an admin. Those
are all that stand between a signed-in stranger and the whole ministry's data, so granting a role is
always an act performed on somebody else. Reading your own document is always allowed, even
unauthorised — the app subscribes to it before it knows whether you are a member, and needs to tell
"pending" apart from "error".

### `students/{studentId}`

The roster. Ids are generated by Firestore for a Tally-created visitor; a student added *from*
a backend gets that backend's prefixed id (`pco_{personId}`, `a32_{uuid}`) because there the id is
the membership claim itself. Either way linkage is data, not destiny — a student can exist in Tally
before they exist anywhere upstream.

| Field | Type | Notes |
| --- | --- | --- |
| `firstName`, `lastName` | string | Owned by the linked backend once linked; read live off the roster, and kept here only for a student no backend holds. |
| `grade` | -1–12, or absent | Owned by the linked backend; `-1` is Pre-K and `0` is kindergarten — Planning Center's own numbering, which Attendees carries too. **Absent is a real state**, and the honest one: a child below Pre-K has no grade, and neither does an adult on a hand-picked roster. It used to be a required number paired with a `gradeOnFile` boolean — a nullable field spelled as a sentinel plus a flag, which every reader had to remember to consult and which the sync set from whether the upstream value was *blank* rather than whether it had been clamped. A real 3rd grader therefore arrived asserting they were in 6th. Absent rather than `null` because `validStudent` reads `!('grade' in d.keys()) || d.grade is int`. Which grades a deployment actually *reads* is `minGrade`/`maxGrade`, still 6–12 by default. |
| `gender` | `male` \| `female`, or absent | Like `grade`, written only on a student Tally holds alone and sent upstream by the push; a linked student's comes from the backend and is never copied here. Absent, never `null`: `validStudent` reads `!('gender' in d.keys()) \|\| d.gender in ['male', 'female']`. |
| `birthday` | `MM-DD` \| `YYYY-MM-DD`, or absent | **Staged, not stored.** Typed at quick-add for a visitor no backend holds yet, sent upstream by the push (Planning Center gets 1885 for a missing year, Attendees `estimated_birthday` under 1800), and deleted from the document by the same write that records the link. While it waits, the roster shows only its `MM-DD`. See [Handling minors' data](minors-data.md). |
| `notes` | string \| null | Tally's own, free text. |
| `status` | `'active' \| 'inactive'` | Inactive students leave the roster but keep their history. |
| `isVisitor` | boolean | Set by quick-add. Cleared automatically once a contact exists. |
| `profileComplete`, `searchName`, `firstAttendedAt`, `lastAttendedAt` | — | Denormalised; see above. |
| `pcoPersonId` | string \| null | The **Planning Center** person, and only that — the field predates the second backend and keeps its meaning forever. Null for a student Planning Center does not hold. |
| `upstreamBackend`, `upstreamPersonId` | `'pco' \| 'a32'` \| string, or absent | The generic linkage pair: which people-backend holds this student, and as whom. Planning Center writes both fields *and* the legacy `pcoPersonId`; Attendees writes only these. Absent generics with a bare `pcoPersonId` still mean Planning Center, which is what makes the scheme migration-free. |
| `upstreamPushPending` | boolean | A Tally-created student still waiting to be pushed — to the deployment's **default push backend**, decided server-side at push time (`config/backends`). It queues for every backend, which is why it no longer names one. |
| `upstreamRecordMissing` | boolean, or absent | Server-written: the linked upstream record is known gone (deleted, or merged with the trail ending dead). While it stands the rules freeze the student's whole attendance record — check-in, un-check-in and pickup alike, past nights included. Freezes for every backend, same as above. |
| `registrationId` | string, or absent | Written only by `registerFamily`: this child arrived through the kiosk's "first time here" wizard rather than a leader's thumb. Provenance, and only that — it points back at the [review record](#kioskregistrationsregistrationid) a support question or a reviewer needs. It used to double as the push gate, on the reasoning that a self-registration pushed its own children; `pendingReview` below is that job now, and it is the job the field was doing by accident rather than by meaning. Not writable from a kiosk session: the key set pinned by `kioskDatePatchKeys()` does not include it. |
| `pendingReview` | boolean, or absent | **The hold.** `true` while a self-registered family is waiting for somebody to approve them, and the *only* thing that keeps them out of the church's people database: every push path consults it — both backends' `pushStudent`, both pending sweeps, `onStudentCreated`, and the re-create repair. `upstreamPushPending` stays `true` alongside it, because the child genuinely is queued; what the hold adds is that the queue does not drain on its own. Cleared by `approveRegistration`, which then pushes. Server-written in both directions: `reviewHoldUnchanged()` in the rules refuses a client that sets *or* clears it, because a kiosk that could clear its own hold would be a kiosk with a direct line into Planning Center. Counted apart from `queued` on the Settings card — a family waiting for a person is not a stuck queue. |
| `mergedIntoStudentId` | string, or absent | Set on the duplicate of a merge: this row is really the student it names. The document stays, inactive, because every attendance record points at it. |
| `mergeGraft` | map, or absent | Set beside it when the merge pointed a never-pushed duplicate at the keeper's person (`mergeStudents` grafts the keeper's linkage onto the fold so a dead row still resolves to somebody): `{ pendingReview, upstreamPushPending }` as they stood before the merge turned both off. An un-merge reads it, nulls the grafted `pcoPersonId`/`upstreamBackend`/`upstreamPersonId`, restores the two flags and nulls the marker — without it the reactivated row is a *linked* student, and a full write-back push would rewrite the keeper's upstream record with the name typed at the door. Absent on a duplicate that had its own linkage, which keeps it through both directions. |
| `upstreamMerge` | map, or absent | Set beside `mergedIntoStudentId` when the backend merged the two people as well: `{ backendId, duplicatePersonId, primaryPersonId }`. An un-merge asks that backend to undo its merge first, and nulls this. |
| `recreatedAsStudentId` | string, or absent | Set on a student whose Planning Center person was re-created (or re-linked) as a new document: this row is really the student it names, the same shape as a merge. Followed, with `mergedIntoStudentId`, when a kiosk record parked for the old id is settled. |
| `mergedFromStudentIds` | string[], or absent | Set on the winner: the rows folded into it. Attendance is never re-keyed by a merge — that would be a write per night against records already reported on — so the student's profile unions the histories at read time instead (`useStudentHistory`). A list rather than the older single-valued `mergedFromStudentId`, which silently overwrote the first duplicate when a keeper absorbed a second. |
| `createdAt`, `updatedAt`, `createdBy` | — | `createdBy` is a uid, or a source sentinel — `'planning-center'`, `'attendees32'` — for records an import created. For a student a history import touches, `createdAt` is their earliest attended gathering rather than the moment of import — `predictiveRoster` and the MIA derivation both drop history from before this date, so "created today" would excuse a student from every past night *and* leave their whole imported attendance somewhere no screen counts it. The import moves an existing `createdAt` earlier for the same reason: a student first checked in through Tally last week carries last week's date, and their two years of kiosk history sit before it. |

**A document here *is* the roster membership.** No document, not on the roster. For a student a
backend knows, that document holds the membership and Tally's own annotations only — the name, grade
and contact details are read live and stored nowhere. A prefixed id is a claim about which real
child the row refers to, so a client may not assert it: adding somebody goes through the
`addRosterMember` callable, which checks the person exists upstream first.

**Who writes:** any counselor may create and update. That is deliberate — quick-add happens at the
door, and check-in itself writes `firstAttendedAt` / `lastAttendedAt`.

**Nobody may delete.** Attendance documents reference students by id; deleting one would silently
orphan history and change past head counts. Set `status: 'inactive'` instead. The server makes one
exception, for a name somebody made up at the lobby kiosk: there the head count is what is wrong, so
the attendance goes with the student. See [`kioskRegistrations`](#kioskregistrationsregistrationid).

The linkage fields are the exception to counselor write access. A client may declare a student as
"mine, not yet pushed" (no linkage, `upstreamPushPending: true`) but may never assert an id — legacy
(`pcoPersonId`) or generic (`upstreamBackend` / `upstreamPersonId`). Forging one would let a browser
rebind a Tally student onto an arbitrary upstream person at the next read, so the rules require both
linkages to be unchanged on every client update and only the Cloud Functions (which bypass rules)
may set them. `upstreamRecordMissing` is guarded the same way, because it is what the attendance freeze
reads.

### `events/{eventId}`

One dated gathering.

| Field | Type | Notes |
| --- | --- | --- |
| `title` | string | |
| `description` | string \| null | A sentence for the people turning up — "Games, a talk and pizza". Distinct from `notes`, which is logistics for the other leaders; the description is what the check-in screen leads with when this is today's gathering. |
| `icon` | string \| null | A Material Symbols name from the bundled catalogue in `src/lib/eventIcons.ts`. Stored as the name, not as a glyph, and validated against the catalogue on read: an event carrying a name Tally no longer ships renders as one with no icon rather than as an empty tile. |
| `mode` | `'recurring' \| 'oneoff'` | Recurring is speed-first with a predictive roster. One-off does not repeat and never informs prediction — though it may borrow one, see `predictFromChain` — and its roster can be closed to the students who RSVP'd. |
| `seriesId` | string \| null | Optional link to an `eventSeries` template, on recurring events only. What it does is join this gathering to that template's chain; it is not what turns prediction on, which groups by `chainKey`. Nothing in the app creates a series document — they come from the seed — so an install that was never seeded leaves this null on every event. The editor has no control for it: the picker that offered one was removed once it became clear it could never have anything in it. The one path that still sets it is the Events screen's quick actions, which are built from the seeded series themselves; an edit then carries it forward untouched, because `chainKey` reads it before `recurrenceRootId` and dropping it would cut the night out of its own chain. |
| `predictFromChain` | string \| null | On one-off events only: the `chainKey` of the gathering whose regulars this trip borrows. A retreat has no history of its own, but the students on the coach are the ones who come on Friday nights, so a leader names that gathering and the trip's Recent filter reads its last few instances. A chain rather than a `seriesId`, so a weekly gathering created in the app can be borrowed too. Null means no prediction — the whole roster. |
| `recurrence` | object \| null | How the event repeats (RFC 5545 subset, anchored on `startAt`). Occurrences are projected at read time, not written ahead: a document exists only for a gathering somebody acted on — see `lib/materialize.ts` and `lib/eventProjection.ts`. A monthly rule on a weekday also carries `monthlyPosition` (1–4, or -1 for "last"), because a date can be both the fourth Friday and the last and the projection expands from whichever night was written down most recently; a rule written before the field existed is read off its own date. |
| `recurrenceRootId` | string \| null | The hand-made event a chain of repeats grew from, or null when this event *is* that root. Copied onto every occurrence, so the chain has an identity that outlives any one instance. |
| `extra` | boolean, optional | An **extra date**: a night added to a chain by hand — the Saturday party of a Friday gathering, a makeup night after a snow week. Always `mode: 'recurring'` with `recurrence: null` and the chain's own `seriesId` / `recurrenceRootId`, which the rules pin. So it shares everything keyed by `chainKey` (access, history, kiosk lookups, chain deletion) without ever being a night the projection takes its shape from, and it never claims its day in the projection's `taken` set, so it cannot hide a rule night. History reads it asymmetrically: it never takes a slot of the Recent window and absence from it is never a miss, but attending it ends an MIA streak. Absent on every document written before it existed, which reads as false. See [the proposal](proposals/extra-nights.md). |
| `startAt`, `endAt` | Timestamp | For a recurring event these are the *next* occurrence, not the first ever. Instances already held are their own documents and keep the times they ran at. |
| `checkInOpensAt`, `checkInClosesAt` | Timestamp | The window during which this event counts as live. It no longer *selects* the event — a counselor picks that on the check-in screen — but it is what ringes the gathering in the chooser and sorts it to the top. Materialised per event rather than recomputed from the series, so moving one Friday does not need the template edited. |
| `location` | string \| null | |
| `notes` | string \| null | For the core team. Shown on the event page only — see `description` above. |
| `requiresRsvp` | boolean | Closes a one-off's roster to the students who RSVP'd. A one-off with no explicit flag still defaults to one. |
| `requiresCheckOut` | boolean | Turns the roster ternary: children are checked in and then checked out. Off by default and unconditionally — unlike `requiresRsvp`, nothing about a gathering's shape implies it. Inherited by projected occurrences, because a nursery is exactly the kind of gathering that repeats. |
| `gradeRange` | object \| null, optional | The grades this gathering is for — `{ from, to, includeNoGrade }`, both ends inclusive, Pre-K as -1 and Kindergarten as 0. Decides whose names the check-in list opens on, and never who may be checked in. Null or absent means every grade. Inherited by projected occurrences and extra dates. Written as null on a one-off closed to its RSVPs, whose list is already exactly who is going. See [`src/lib/gatheringGrades.ts`](../src/lib/gatheringGrades.ts). |
| `labelTemplate` | object \| null | What the kiosk prints when a child is checked in here — `{ lines: [{ text, size, bold, align }], copies }`, where `text` may contain `{{firstName}}`-style tokens. Null means this gathering prints nothing, which is the default: a printer plugged in for the nursery must not start producing stickers at youth group. Content and layout only — no label size, no printer model, because which roll is loaded is a fact about the kiosk in the lobby and lives in *its* localStorage. Inherited by projected occurrences alongside `requiresCheckOut`, and carried onto the kiosk's chooser row because the kiosk never reads an event document. Shape pinned by the rules for the same reason `recurrence` is: a screen on a shelf expands it and nobody is standing there. See [`src/lib/labelTemplate.ts`](../src/lib/labelTemplate.ts). |
| `kioskTheme` | object \| null | What a lobby kiosk looks like while it is bound to this gathering — `{ ground, accent, confirm, backdrop }`, where the ground is `dark` or `light` and the other three are hue *names* from the wheel in [`src/lib/kioskTheme.ts`](../src/lib/kioskTheme.ts). Null is the ordinary answer and means the kiosk that shipped. The three slots are named for the job each does — what you touch, what just happened, the wash on the page — because the kiosk's palette is already semantic and has no second or third *tier* to rank. `warn` is deliberately not among them: it is what an allergy line is painted in, on screen and on the label, and no gathering may recolour it. Stored by name, like `icon`, so a colour can be corrected without rewriting anybody's events; an unknown name reads as that slot's default. Inherited by projected occurrences alongside `labelTemplate`. Never read by the kiosk in this form — `functions/src/kiosk/events.ts` turns the names into finished hex while building the chooser row, because OKLCH and a gamut search are not work for a screen on a shelf. |
| `kioskBackdropId` | string \| null | The photograph a lobby kiosk stands behind its idle screen while bound here, as the id of a [`kioskBackdrops/{backdropId}`](#kioskbackdropsbackdropid) document. The pointer and never the pixels, because this collection is read wholesale by the kiosk chooser and subscribed by the calendar — a photo riding those reads would bill every screen for one gathering's decoration. Content-addressed (`b` + a prefix of the image's SHA-256), so the id is also the revision and replacing the photo means a new id. Null is the ordinary answer. Inherited by projected occurrences alongside `kioskTheme`, and carried onto the chooser row as `backdropId`. See [`src/lib/kioskBackdrop.ts`](../src/lib/kioskBackdrop.ts). |
| `status` | `'scheduled' \| 'cancelled'` | Cancelled events are never offered as live and never inform prediction. A *finished* event with no attendance is treated as cancelled too — see [decision 3](#3-a-gathering-with-no-attendance-is-a-cancelled-one). |
| `pcoCheckInsEventId`, `pcoCheckInsPeriodId` | string, on imported events only | Which Planning Center Check-Ins event and event period this gathering was imported from. Provenance for a re-import and for whoever is reading the console; nothing in the app renders them. |
| `createdAt`, `updatedAt`, `createdBy` | — | `createdBy` is a uid, or `'planning-center'` for a gathering imported from Check-Ins history. |

**Who writes:** core and up. A counselor cannot create or move an event — changing a date mid-check-in
would swap the active event out from under every phone in the building at once. Cancelling is the
reversible option and the one the event page leads with.

**Hard deletion goes through a callable**, not through the rules that permit it. A document delete
leaves the `attendance` and `rsvps` subcollections behind — unreachable from every screen, and still
counted by every collection-group query — so `deleteEvents` (see
[`functions/src/eventDeletion.ts`](../functions/src/eventDeletion.ts)) enumerates the children and
removes them first. It takes either one event or a whole chain, grouped by the same `chainKey` the
projection and the predictive roster use. A chain delete needs no separate handling for the future:
occurrences ahead are not documents, they are the rule speaking, and the rule is read off the
chain's own instances — so removing the last one empties the calendar ahead. It also nulls
`predictFromChain` on any one-off left pointing at the chain that has gone.

### `events/{eventId}/attendance/{studentId}`

| Field | Type | Notes |
| --- | --- | --- |
| `studentId` | string | Equal to the document id. Enforced by rules. |
| `eventId` | string | Equal to the parent document id. Enforced by rules. |
| `seriesId` | string \| null | Copied from the event so a collection-group query can count a series without joining. |
| `checkedInAt` | Timestamp | `serverTimestamp()` for a check-in made in the app. Reads back as null in the optimistic local snapshot, which the converters handle. For imported history it is the instant the kiosk recorded, which can trail the gathering by days when attendance was taken late. For a lobby-kiosk record it is **the moment of the tap**, by the kiosk's clock, however late the record reached Tally — bounded by what could have happened (not before the gathering's check-in opened, not after the server's now; see `timeUncertain`). |
| `checkedInBy` | string | Must equal the caller's uid — enforced by rules for client writes. Rows imported from Planning Center Check-Ins carry the sentinel `'planning-center'` instead (written by the Admin SDK, which rules do not govern). |
| `method` | `'tap' \| 'search' \| 'quick-add' \| 'manual' \| 'import' \| 'kiosk'` | Purely diagnostic: it tells the core team whether the predictive roster is earning its keep. `import` marks a row that came from Check-Ins history rather than from anybody's thumb; `kiosk` marks a self-serve tap in the lobby. |
| `isFirstEver` | boolean | True when this was the student's first ever check-in. |
| `checkedOutAt` | Timestamp, or **absent** | When somebody checked them out, on an event with `requiresCheckOut`. The key being absent is the whole "still in the room" state, so it is never written as null — see below. |
| `checkedOutBy` | string, or absent | Who recorded the pickup. Deliberately not required to equal `checkedInBy`: the volunteer who takes a child in is rarely the one who hands them back. |
| `arrivalId` | string, or **absent** | Who came through the door together — the same opaque value on every child one press of the kiosk's confirm button put on the register. Written only by the kiosk; the main app checks students in one at a time and makes no claim. Rules pin it to a non-empty string of at most 64 characters. |
| `recordedAt` | Timestamp, or absent | When a kiosk record reached Tally — `landKioskRecords`' own now. Beside `checkedInAt` it says how late a record came in; absent on everything written in the app. |
| `kioskRecordId` | string, or absent | The id the kiosk minted for the tap. What makes a retried record idempotent. |
| `laterCheckIn` | `{ at, by, method }`, or absent | **Earlier wins.** When a kiosk's tap is earlier than the check-in the register already held — a counselor who recorded the same child on a phone at 9:52, say, while the kiosk was offline from 9:41 — the arrival moves back to the tap and the later entry is kept here, so nothing a counselor did disappears. A kiosk tap *later* than the register's changes nothing. |
| `timeUncertain` | `true`, or absent | The tap's time was outside what could have happened by more than fifteen minutes of ordinary clock drift, so the stored `checkedInAt` is the bound it was pulled to. Screens and the CSV say *time not known* instead of printing it. |
| `checkedOutRecordedAt`, `laterCheckOut`, `checkedOutTimeUncertain` | as above, or absent | The same three for a pickup: when it reached Tally, a later pickup the kiosk's earlier one displaced (`{ at, by }`), and a time Tally cannot vouch for. The main app's undo of a pickup deletes all of them with it. |

**Arrivals, and why absent is not empty.** A pickup asks "who else is going home with them", and
until this field existed the only answer available was the kiosk's guess at a family from four phone
digits — conservative by design, so it misses a child on a different number, and blind to a cousin
or a neighbour's boy who came in the same car. The arrival is a better answer because it is not a
guess: somebody stated it with their thumb an hour earlier. So the pickup screen ticks the arrival
and *lists* the phone guess unticked, since families do leave together after arriving apart.

The three states are distinct and all three matter. An arrival shared with others means "these came
in together". An arrival of one means "came alone", which is what stops a sibling dropped off half an
hour later from arriving pre-ticked for collection. **Absent** means nobody ever claimed either way —
every record predating the field, and everything the main app writes — and the kiosk reads it as
"fall back to the guess". Writing an empty string or a null for the solo case would collapse the
second into the third, so the key is omitted rather than emptied.

**Who writes:** any counselor may create, update and delete. Undoing a mistaken tap is a delete, and
has to be as fast as the tap was. A *check-out* is a second, narrower shape of update — two fields
and no others, permitted to any counselor rather than only the one who did the check-in.

**The lobby kiosk writes through one callable.** A kiosk journals every tap on its own storage and
sends it to `landKioskRecords` (`functions/src/kiosk/landing.ts`), which writes the record with the
Admin SDK in a transaction — the arrival, and the student's attendance dates against the server's
own copy of them — and answers for each record: landed, already recorded, waiting (a pickup whose
arrival has not reached Tally yet), or parked. The fields above that only the callable writes
(`recordedAt`, `kioskRecordId`, `laterCheckIn`, `timeUncertain` and their pickup twins) are refused
from every client by `serverFieldsUntouched()`, which is also what keeps a counselor's edit from
forging them. The rules that let a kiosk session create a check-in and a first pickup directly are
still there for kiosks running an older bundle, and go once none do — see
[kiosk-offline-recovery.md](./kiosk-offline-recovery.md).

### `events/{eventId}/rsvps/{studentId}`

| Field | Type | Notes |
| --- | --- | --- |
| `studentId`, `eventId` | string | Both enforced against the path. |
| `status` | `'yes' \| 'no' \| 'maybe'` | `no` removes a student from the roster; `yes` and `maybe` keep them on it. A declined student keeps their document, because a `no` is often reversed. |
| `notes` | string \| null | Why somebody is a maybe. Written by the seed only — no screen edits it yet. |
| `updatedAt`, `updatedBy` | — | |

**Who writes:** core, for everything. A counselor reads the list — with `requiresRsvp` it *is* their
roster — but never writes it: who is on the trip is decided before the door, not at it.

There is deliberately no waiver, fee or payment state here. An earlier version tracked all three;
they were removed because Tally cannot be the system of record for money or signed paper, and a
partial copy of both was worse than neither. See
[decision 5](#5-tally-does-not-track-money-or-paperwork).

### `eventSeries/{seriesId}`

Reference data. Series carry `title`, `dayOfWeek`, `startTime` / `endTime` as local `"HH:mm"`,
`checkInOpensMinutesBefore` / `checkInClosesMinutesAfter`, `active` and `order`.

**Who writes:** whoever leads the gathering — the id is the chain key. Readable by anyone active.

Nothing in the app writes one, though — `scripts/seed.ts` is the only writer in the repository, so a
deployment that was never seeded has none of these documents at all, permanently. That is worth
knowing before building on them. What still reads them degrades to nothing rather than to something
broken: the Events screen's quick actions render only when there are entries, the borrow-a-gathering
list on a one-off titles chains from them but is built from events, and the Settings threshold
sentence names a weekday from the first active one and says "gatherings" when there is none. A
"Series" picker in the event editor did not degrade — it showed an empty control on the most-used
form in the app — and was removed for it.

### `skippedNights/{chainKey}`

Derived data, and the only collection here that is not a record of something. It answers, for one
repeat chain, "which of its nights did nobody come to" — the question decision 3 above turns into a
rule, and the one a student's profile has to ask of every night in a year.

Asking it per night meant reading every night's attendance subcollection: a year across four
gatherings is a couple of hundred reads, on every profile, on every device, to re-derive a handful of
dates that never change. Here it is one document per gathering.

| Field | Meaning |
| --- | --- |
| `chainKey` | The chain this answers for. Matches the document id — the rules enforce it, because a document disagreeing with its path would answer for a gathering it is not about. |
| `skipped` | Event ids examined and found with nobody checked in. |
| `examinedFrom` | Every finished night of this chain starting at or after this instant has been examined. Before it, the document claims nothing. |

`examinedFrom` is what makes the rest safe. A night's absence from `skipped` means "somebody came"
*or* "nobody has ever looked", and those lead opposite places — read as held, an unexamined night
becomes an absence, and absences are what the MIA list phones families about. `outcomeOf` in
`src/services/skippedNights.ts` returns three answers rather than two, and callers read the register
directly for the third.

Nothing here is authoritative: every claim can be re-derived from the registers it summarises, which
is why a counselor may write it where they may not write an event, and why a wrong entry costs only
the reads it was meant to save. Two paths correct it, both cheap. A night that gains its first
check-in is removed at the moment of the tap, for the first few taps — that is the back-fill case. An
examination that finds a night held which the list calls skipped removes it too, which catches
attendance arriving by any route that never taps a phone, an import included.

Adds and removes are `arrayUnion` / `arrayRemove`, never a rewritten array, so a device examining a
year cannot undo a correction another device made while it was reading.

**Who writes:** counselor and up, on a gathering they work. Deletes are refused — forgetting the
document silently un-examines a year, and the way to correct one night is to remove one night.

**Who reads:** anyone active who works the gathering — `onChain(chainKey)`, the same gate as the
registers this summarises. So a counselor off one gathering is refused its registry, and that
refusal has to be a channel of its own rather than an absent document: absent means "nobody has
examined this chain", which sends the reader off to read its nights one register at a time, every
one of which the same gate refuses in turn. `fetchSkippedNights` returns the refused chains
alongside the ones it read, and a student's profile drops those nights — it does not fail the whole
year's read over them, and it does not call them cancelled.

### `upstreamEdits/{editId}`

One profile edit on its way to a people backend, and its whole life.

Top level rather than under `students` because the question it exists to answer —
which edits need somebody — is asked by a leader who does not know which of four
hundred students it was. That is one small live query here against a collection
group over four hundred parents anywhere else. The set stays small by
construction: everything in flight, plus failures nobody has resolved, plus a few
minutes of freshly-landed ones, which a sweep then deletes.

| Field | Notes |
| --- | --- |
| `studentId` | Who the edit is about. |
| `patch` | **Only the fields whose value differs from what the form opened on.** An untouched box is not an instruction: a second leader restating a value they never touched would patch the first leader's in-flight correction back out, and both would be told they succeeded. `status` may never appear here — who is on the roster is Tally's own list and is never written upstream. |
| `baseline` | What the form was showing for each patched field. This is what makes "somebody else changed this in between" answerable. |
| `state` | `queued`, `sending`, `waiting`, `landed`, `differs`, `merged`, `failed`, `orphaned`, `cancelled`. |
| `attempts`, `nextAttemptAt`, `leaseUntil` | The retry schedule, and the lease that lets a sweep reclaim a job whose worker died mid-request. |
| `failure`, `message`, `field` | Why it will not land, in the few classes a screen branches on — `auth` and `writeBackOff` fail every queued job at once, which is why the list can say it once rather than nine times. |
| `observed` | On `differs`: what the backend held instead. Dies with the job. |
| `primaryPersonId`, `primaryName` | On `merged`: who it actually landed on. Jobs settled before the rename carry these as `survivorPersonId`/`survivorName`, read as the same. |
| `createdBy`, `createdByName` | So a second leader is told *who* is editing, rather than being locked out. |

**Written by a browser, drained by a server.** The rules pin every field the
drain owns to its empty value on create, so a browser can ask for work and can
never claim work was done; the only two client transitions afterwards are
cancelling a job nothing has claimed and re-queueing one that failed. Deletion is
the sweeper's alone — a job a client could delete is a job whose failure a client
could hide.

**This is an instruction with a lifetime, not a mirror.** The values live here
only while the job does. That is what keeps it on the right side of
[what is not stored](#what-is-not-stored): a copy that outlived its job would be
re-pushed over somebody's later correction, which is the exact bug §4 of
[planning-center.md](planning-center.md) exists to prevent.

The reasoning, the states and what is deliberately *not* blocked are in
[profile-edits.md](profile-edits.md).

### `upstreamEditLeases/{studentId}`

Server-only, and one field wide: which edit holds this student, and until when.

It is how two edits of one child are kept in the order they were queued —
`create()` is atomic and rejects rather than overwriting, so two workers racing
for one student produce exactly one winner without a transaction. The expiry is
what makes a worker that died mid-request recoverable rather than a job nothing
will ever pick up.

### `groups/{groupId}`

A named list of people: `name`, `updatedAt`, `updatedBy`. The people are not in it. Each of them has
the group's id in their own `memberOf`, under the role they have there, so that one read of one
profile answers what somebody may do.

**Who writes:** Church-wide leaders and admins make and rename them. Deleting one is the
`deleteGroup` function's, because it has to come off every profile and every gathering as well.

Church-wide is a place and not a document here. It is on every gathering, always, and nobody can
rename or delete it.

### `eventAccess/{chainKey}`

Which groups are on one gathering. No document, or an empty list, means Church-wide and admins only.

Chain-keyed for the same reason `skippedNights` is. Most occurrences on the calendar are projected —
`eventProjection` expands a recurrence rule into occurrences with derived ids and no document until
somebody checks in — so a list on the event document could not cover next Friday, and nobody is going
to grant fifty-two Fridays one at a time.

| Field | Meaning |
| --- | --- |
| `chainKey` | The chain this governs. Matches the document id, as `skippedNights` does. |
| `groups` | Group ids, at most twenty. Church-wide is never listed: it is always on. |
| `updatedAt` / `updatedBy` | Who last changed it. |

People added by name are on their own profiles, as `event:{chainKey}`. Documents from before groups
may still carry `restricted` and `members`. Nothing reads them.

**Locked, not hidden.** A gathering you are not on still appears on the chooser, below a divider,
with a lock and the name of somebody who can add you. This is a deliberate limit on how much the
feature protects: a counselor standing at a door at 6:59pm who sees an empty screen concludes the app
is broken and files forty check-ins against the wrong thing, which is the worst failure this app has.
So what closes is check-in, undo, RSVPs, the register and editing. What stays open is that the
gathering exists, what it is called and when it is on.

**Who writes:** whoever leads the gathering adds and removes groups. A new gathering's list is
written just before the gathering is, and has to have a group on it that its maker leads, unless they
are a Church-wide leader or an admin. Adding a *person* is not a write here: it is `setMembership`,
open to any counselor on the gathering for roles up to their own, and to its leaders for the rest.
Deletes are refused.

**One `get()` note that is not a detail.** Every rule reading this collection asks `exists()` before
`get()`. A `get()` at a path with no document *raises* rather than returning null, and a raised
lookup denies. `firestore-tests/getSemantics.test.ts` pins that fact.

### `accessRequests/{chainKey}__{uid}`

Somebody asking to be put on a gathering they are not on — and **deliberately not a workflow**.
Nothing is notified, nothing waits on one, and pressing it obliges nobody. A counselor who asks
still walks over and asks out loud, exactly as today; what the row buys them is that their name is
one tap on the roster instead of a search through it. Every surface that reads this avoids
"request", "pending" and "asked" for that reason: anything shaped like a queue would be a promise
the design does not make.

| Field | Meaning |
| --- | --- |
| `chainKey`, `uid` | The pair. The document id is `{chainKey}__{uid}`, so pressing twice addresses the row that already exists rather than stacking a second claim on somebody else's screen. |
| `name` | Denormalised, so a roster can name the asker without reading `users`. |
| `askedAt` | When they asked, by the server's clock. The rules refuse the asker a second write of their own row until it, or the answer to it, has stood for eight hours, and the button is not offered then, or before the listener has said whether a row exists. |
| `clearedBy`, `clearedAt` | Set when somebody answers it, by the server's clock. An answer older than `askedAt` is to the ask before this one. |
| `added` | `true` when the answer was a yes. Somebody added, and since taken off, was never refused: no wait, and nobody is shown a clear. |

**Clearing marks; it does not delete.** Without the mark the asker cannot tell "nobody has looked"
from "somebody has said no", and presses again next week — so their own screen reads it back as
"Miriam cleared this at 7:01 — ask her in person". The rules therefore refuse every client delete,
and the ageing-out is a nightly job (`sweepOldAccessRequests`, 03:10) that removes anything older
than seven days, cleared or not: an ask is about tonight. The Add list shows an unanswered row
until that job has had its night to run, because the asker's own screen does too.

**An answer stands for eight hours.** After that the asker's screen offers the button again under
the same sentence, and pressing it moves `askedAt` past the answer. The answer stays on the row, so
whoever sees the new ask reads "Miriam Achebe cleared an earlier ask 13 hours ago": the person
holding the roster this time may not be the one who said no. Eight, because a no then lasts the
evening it was given on, and a clear on Saturday night has let go by Sunday morning. An ask nobody
answered can be made again after the same eight hours, so being missed is never worse than a no.

**Who writes:** the asker, as themselves, and only about a gathering they cannot already work — a
row from somebody who can work it is noise on somebody else's screen. Clearing is anybody on the
gathering who could add them (admins included, as everywhere; a viewer not), and may touch only the
clearing fields, so a clear can never quietly rewrite who asked. The asker cannot take an ask back:
that would be answering themselves. `name` is what the asker's own browser wrote, so
no screen shows it: a leader reads the directory's name for `uid`. **Who reads:** any active member.
That is wider than who may act on one, on purpose: the asker has to be able to read their own row
back to learn it was answered.

### What a lock does not protect

A fence whose gaps are undocumented is worse than none, so:

- **`students.lastAttendedAt` / `firstAttendedAt`.** Every check-in stamps the student document, and
  `students` is readable to any active member. Diffing those dates across the roster before and after
  a gathering you are not on reconstructs most of its register. There is no fix that keeps the dashboard
  working, and this is the real boundary of "locked, not hidden": it protects the ledger and the
  working surface, not the fact that a given student was somewhere on a given evening.
- **Orphan ACLs.** Deleting a one-off leaves `eventAccess/{eventId}` behind. Left deliberately —
  "delete and recreate to unlock" would be worse than an orphan, and a recreated event gets a new id.
- **A night that leaves its chain takes its people with it.** Turning one night of a repeat into a
  one-off keys it on its own id, so the event editor first copies the chain's groups, and the people
  added by name, across. The rules do not enforce this; a client that skipped it would leave the
  night to Church-wide.
- **Not a data-protection boundary.** The problem being solved is clutter on a nursery volunteer's
  screen, not secrecy. Anything that genuinely must not be seen by part of the team does not belong
  in Tally.

### `transitions/{chainKey}__{studentId}`

The aging-out record: one gathering no longer expects one student, and why. The design, its
five critique rounds and everything deliberately not built are
[docs/aging-out.md](aging-out.md); this entry is the collection as shipped.

Keyed by the pair, the way attendance is keyed by student: the id makes the act idempotent
(two leaders releasing the same student address one document; a changed mind replaces rather
than stacks) and the invariant structural — at most one release per (gathering, student). The
rules bind the fields to the path, so a document cannot answer for a pair it is not about.

| Field | Type | Notes |
| --- | --- | --- |
| `chainKey` | string | The chain that no longer expects them. Bound to the id. |
| `studentId` | string | Who. Bound to the id. Read through `mergedFromStudentIds` like history, so a release recorded before a merge still governs the winner. |
| `reason` | `'moved-on' \| 'departed'` | The one deliberately load-bearing bit. **Moved on within the ministry** means *we still expect to see them somewhere*: their pre-release sightings stop shielding them from the dashboard's "Not seen at any gathering" list, so a child who moved up and landed nowhere surfaces a few weeks after the act — anchored to the act, not the calendar. **No longer with us** means *this record is the resolution* (graduated, moved away, drifted) and suppresses that row while it stands. Nothing else ever reads the reason. |
| `note` | string \| null | Free text — "graduated", "moved to Austin". Never parsed. |
| `releasedBy`, `releasedByName` | string | Who decided. The name is denormalised at write time, as `upstreamEdits.createdByName` is, because the ledger has to say who and `users/` is not readable to everyone who reads this. |
| `releasedAt` | Timestamp | The act's own instant — there is deliberately no effective-date picker; with nothing to seed there is no reason to act early, and the bare timestamp cannot express the confusing backdated states a picker could. |

**A contradicted release is derived inert, never deleted.** While the chain holds attendance
for the student at or after `releasedAt`, every reader treats the record as absent — the
student's own presence outranks any declaration, no "void" write exists anywhere (least of
all on a lobby tablet), and back-filling an old register cannot undo a later act. The one
delete is a person pressing Undo.

**What reads it — three dashboard derivations, and nothing else.** A standing release
excludes the student from that chain's MIA list unconditionally (the act is usually performed
*late*, from the row itself, so it must resolve misses that predate it); the reason steers
the pooled unseen list as above, with the surfacing gate and the row's count both anchored at
`releasedAt`; and the ledger strip under the MIA list renders every release — reason, note,
author, date, inert ones *as* inert — with undo, even when the list above is empty. The
check-in screen and the kiosk read nothing here, by design: Recent decays on its own two
instances before the MIA row that prompts a release can even exist. Every reader fails open —
an unreadable release means "still expected", and the chain row it would have resolved is
the fallback for the pooled row it would have created.

**Who writes:** core and up, directly under the rules — by rank alone, deliberately not
`onChain`-gated: who a gathering *expects* is the call list's own question, `eventAccess`
governs who may *work* a gathering, and the pooled list must read releases across chains its
reader does not work. **Who reads:** any active member — the record holds no more than
`students.lastAttendedAt` already says to the same audience. Deletes are core and up, and
mean undo.

### `kioskPairings/{code}`

The self-serve kiosk's pairing handshake — how a browser on a lobby shelf acquires a session
without anybody signing in to Google on it. The kiosk (served at `/kiosk`) calls an
unauthenticated callable and puts the returned six-character code on screen; a staff member
approves that code from `/pair-kiosk` under their real session; the kiosk then redeems the code
*plus a secret only it holds* — and the device id it minted for itself — for a custom token minted
for **the kiosk's own uid**, `kiosk_<deviceId>`, carrying `{ kiosk: true, deviceId }`. The claim
also writes the kiosk's [`kioskDevices/{deviceId}`](#kioskdevicesdeviceid) row, which is its
standing from then on. Every check-in the kiosk writes is attributed to the kiosk, not to the
person who approved it: a lobby tap is nobody's eyewitness account, and the register export says
"Lobby kiosk" with the device id beside it.

**How long a kiosk stays on one gathering.** The binding lasts until
`max(endAt, checkInClosesAt)`. It used to end at `endAt`, which on a nursery Sunday is the moment
the parents arrive — the screen unbound itself, mid-queue, exactly when it was needed — and
`listKioskEvents` dropped anything ended, so it could not be sent back either. Both bounds moved
together; fixing only one leaves a kiosk that survives until somebody reloads it. `max` rather than
`checkInClosesAt` alone because the rules only require that field to be a timestamp, so a seed or a
migration can produce a window that closes before its event ends, and taking the later of the two
cannot shorten any binding. A gathering that has ended but is still checking children out appears in the
chooser labelled `Ended — pickup only`.

**And the kiosk hands itself back on its own.** A minute-by-minute clock in `KioskApp.tsx` puts the
gathering down once that window has passed — the binding, the register, the arrivals, the evening's
allergy notes and the log of who had a name tag printed, all of it, by the same `leaveGathering()`
the staff gate's **Leave** uses — and returns the screen to the chooser. It will not do this over
somebody's shoulder: a query typed, a confirm open or a wizard part-answered holds the binding, and
so does any touch inside the last two minutes. Only the second half of that is what makes the first
half true. A parent who taps a name and walks away leaves a half-finished screen behind them, and a
guard reading only the screen would take that for a person and keep the tablet on Sunday's nursery
until somebody reloaded it — with a child's name still on the glass.

**Three moments read that clock, because a tablet is not a page that runs uninterrupted.** The
interval is one. The **boot** is the second: a kiosk reloaded lands on the chooser, and now also
drops the dead binding from localStorage there rather than a minute later, so a tablet opened and
closed inside that minute stops carrying last week's gathering to the next boot. The **wake** is the
third, and it is the one an installed app actually meets: switched away from, or locked with the
browser behind it, a PWA comes back days later to *the same page* — same React state, same binding,
timers frozen by the platform the whole time and no reload anywhere in the journey. So
`visibilitychange` and `pageshow` run the same sweep, and the volunteer opening the app finds the
chooser rather than a gathering that finished last week.

| Field | Type | Notes |
| --- | --- | --- |
| `secretHash` | string | SHA-256 of the kiosk-held secret. The plaintext never touches Firestore — the code is public by design (it is on a screen in a lobby), and the secret is what stops a bystander who saw it from racing the kiosk for the token. |
| `status` | `'pending' \| 'approved'` | |
| `approvedBy`, `approvedAt` | — | The staff member who vouched for the code. They must still be active and more than a viewer when the kiosk first claims, or the pairing answers as expired. Copied onto the device row at claim time; from then on nothing about the kiosk's session reads their profile. |
| `link` | bool | `true` for a staging link, made by a leader for a tablet, rather than a code a kiosk is showing. The two are counted apart. |
| `claimedBy` | string or null | The device id the first claim came from. A retry is answered to that device only, so one approval — or one staging link — stands up one kiosk. |
| `createdAt`, `expiresAt`, `claimedAt` | — | Ten-minute lifetime (an hour for a staging link); expired documents are swept opportunistically by the next `startKioskPairing` call. |

**Who writes: nobody, from a client.** The rules deny every read and write; the three pairing
callables and the Admin SDK are the only parties. Claiming is idempotent while the pairing lives —
a kiosk whose claim response is lost to a wifi blip retries the same call, and only the device that
claimed first may; a retry never brings back a kiosk retired since its first claim — and the guardrails on
the unauthenticated ends are a cap on waiting pairings (twenty codes, and separately twenty links, so
strangers reloading `/kiosk` cannot stop a leader making one; a collected pairing no longer counts), the expiry, and the fact that no token exists
until an authenticated approval does.

The `kiosk: true` claim narrows the session rather than widening it: a kiosk may *create* an
attendance record, record a first pickup, and write the date patch a check-in makes (a pinned key
set on `students`); it may not undo or delete attendance, read `users`, or touch anything else a
full counselor session can. The kill switch is the device row below — retiring it cuts the kiosk
off on its next write, and the kiosk goes back to its pairing screen from there. It used to be the
approver's `users/{uid}` document, which is the one finding in the team-access work that lost
data: the tablet a suspended volunteer had paired in September ticked children green all morning
with every write refused, because nothing anywhere said a kiosk *was* that person.

### `kioskDevices/{deviceId}`

One document per paired lobby kiosk, keyed by the id the kiosk minted for itself and keeps in its
own storage (`src/kiosk/storage.ts`). **The row is the kiosk's standing**: `isLiveKiosk()` in the
rules admits a kiosk session while the claim carries a device id, the uid is `'kiosk_' + deviceId`,
the row exists and `retiredAt` is null — and reads no profile at all. Suspending or removing the
person who approved the pairing touches nothing.

| Field | Type | Notes |
| --- | --- | --- |
| `approvedBy`, `approvedByName` | — | Who vouched for the code, and their name as of that moment — denormalised the way `transitions.releasedByName` is, because the row outlives the profile. |
| `name` | string, or absent | What the church calls the tablet — *Lobby*, *Nursery door* — tidied and at most 40 characters (`kioskName`). Given by whoever pairs it, on the pairing form or the staging link (carried on the pairing to the claim), and changed afterwards by core and up. Absent, the device id stands in. The event page, the counselors' register line and the Kiosk page's list all say it. |
| `pairedAt` | timestamp | |
| `lastSeenAt` | timestamp or null | Written by the kiosk on every register poll while bound. Null until it first reports in. |
| `boundTo`, `boundChain` | string or null | The title and chain of the gathering the kiosk is bound to, written by the kiosk at bind time and null between gatherings. `boundChain` is **the whole of the kiosk's reach** in the rules: a kiosk session may read the register of that chain and no other — a fence on the chain included, since `eventAccess` is about people and a kiosk stands in whichever room a leader pointed it at. (What it records goes through `landKioskRecords`, which judges each record against its own gathering.) A kiosk that loses the internet keeps its gathering here, because the report that would clear it never lands — which is how the Team page can say *out of touch since 9:41 while at Sunday Kids* rather than *not recording*. |
| `waitingCount`, `waitingSinceAt`, `allInAt` | number / timestamp, or absent | What the kiosk said, on its last call to `landKioskRecords`, was still on the tablet: how many, and since when the oldest. `allInAt` is when a tablet that held records reported none; it held them if an earlier call said so, or this call brought records over ten minutes old (`HELD_LATE_MS`). Written only by the callable; absent on a kiosk that has never sent one. |
| `waitingReportedAt` | timestamp, or absent | When the report behind those counts was made. The callable writes them in a transaction and ignores a report older than the one it holds, so a call that times out and finishes after its retry cannot put an older count back. |
| `firstLandingAt` | timestamp, or absent | When this tablet first sent a record through `landKioskRecords`. **Once set, the rules refuse the tablet's own attendance and student writes** — the road the kiosk bundle before `landKioskRecords` used, which dropped a refused check-in behind a green tick. A tablet that has never spoken through the callable keeps that road, so one that was switched off all week and boots last month's bundle on Sunday still records; see [kiosk-offline-recovery.md, Phase 2](./kiosk-offline-recovery.md#phase-2--tally-says-what-it-knows). |
| `retiredAt`, `retiredBy` | — | Set by core and up, in their own name, once: a second retirement is refused rather than signed over the first. Never cleared from a client: pairing again is how a retired tablet comes back, and the claim resets the row's standing — who approved it, when, its binding, its retirement and its battery — while keeping its name (unless the pairing gave it a new one), its counts and `firstLandingAt`. |

**Who writes: the server, at claim time.** The kiosk may update only `lastSeenAt`,
`boundTo` and `boundChain` on its own row, and only while the row is not retired. Core and up may
set `retiredAt`/`retiredBy`, or `name`, and nothing else. Nobody creates or deletes one from a client, and
there is no sweep: the row is the provenance of every morning that kiosk recorded, and a device row
costs nothing to keep. Core and up read them; a kiosk cannot read even its own.

**The report is the oracle.** The kiosk writes its row the moment a gathering is bound and again
on every register poll (every five minutes while bound) — so a report the lobby wifi dropped at bind
time lands on the next one — and whenever `landKioskRecords` refuses a whole call. The rules let a
kiosk touch its own row only while it stands, so a refusal *there* is the one refusal that cannot be
about the records: row live, the call's trouble was something else and the records wait; row
refused, this device is nobody, the binding is put down, the session signed out, and the pairing
screen says from when the register may be short — and how many records wait on the tablet for the
pairing that sends them. The Team page counts a bound kiosk live for twelve minutes after its last
report (`KIOSK_LIVE_WITHIN_MS`): two missed polls and some slack.

**Migration.** A token minted before kiosks had identities is the approver's uid with no device
claim. Neither the rules nor the callables take it for that person: it reads as nobody until the
tablet is paired again. The kiosk compares its restored session's uid against `kiosk_<its own id>` at boot, signs a
mismatch out once, and pairs again with its own sentence ("Tally was updated…") — see
[deployment-setup.md](./deployment-setup.md#after-the-kiosk-identity-update-every-kiosk-pairs-once).

### `kioskParkedRecords/{recordId}`

A kiosk record that reached Tally but cannot go on the register without a person deciding — written
by `landKioskRecords` instead of the attendance document, so the tablet can let go of it (the tablet
is the one place that can be wiped). Keyed `{kind}:{eventId}:{studentId}`, or `unreadable:{id}` for a
record that did not parse.

| Field | Type | Notes |
| --- | --- | --- |
| `kind`, `eventId`, `studentId` | — | What the tap was, and for whom. |
| `reason` | `'frozen' \| 'gathering-deleted' \| 'child-removed' \| 'no-arrival' \| 'arrival-parked' \| 'unreadable'` | Why it is here: the child's upstream record is missing; the gathering was deleted after the tap; the child was deleted on Review as a fake entry after the tap; a pickup whose arrival never reached the register by a day after the gathering ended; a pickup whose arrival is itself parked; or a record the server could not read. |
| `tappedAt`, `recordId`, `arrivalId?` | — | The tap as the kiosk kept it. |
| `student?` | `{ firstName, lastName, grade, searchName }` | A check-in's names, as the kiosk had them — so a card can name a child whose record is gone. |
| `gathering` | string or null | The gathering's title, from the event if it still exists. |
| `deviceId`, `parkedAt` | — | Which kiosk, and when it arrived. |
| `settledAt` | timestamp or null | Null while the record waits for a decision — the Review page reads `settledAt == null`. |
| `settledBy`, `settledByName` | — | Who decided, in their own name as of that moment. |
| `decision` | `'recorded' \| 'let-go'` | Recorded onto the register, or kept as decided with nothing added. A decision is never an absence: a card let go stays, with the name on it. |
| `recordedAs` | string, or absent | The student it was recorded onto, when that is not the one tapped — the child was re-created or merged while the record waited. |

**Parked once, earliest tap kept.** Parking again — the same child tapped in twice while their
record was missing — keeps the card's earlier tap and never reopens a settled card.

**Who reads and writes:** core and up read, on the Review page, which settles them through
`settleParkedKioskRecord` (core and up): **record** re-runs the landing for the card — an arrival
and the pickup parked with it together, arrival first — onto the student who stands for the child
now (following `recreatedAsStudentId` and `mergedIntoStudentId`), with the tap's own time; **let go**
marks it decided. Nobody writes from a client, a kiosk session included. Names of minors, so it is
held to the same retention as the register it stands in for — see
[minors-data.md](./minors-data.md).

### `kioskPresence/{chainKey}`

What a counselor's register may know about the lobby kiosks: which kiosks are set to this gathering,
what they are called, and when each was last heard from. The device rows are core-only — they say
who paired a tablet and what it still holds — so this is one fact copied one way, for the people on
the gathering, and the register says *the lobby kiosk hasn't been heard from since 9:41* from it,
with no counts.

| Field | Type | Notes |
| --- | --- | --- |
| `chainKey` | string | The gathering's chain, as the document id. |
| `devices` | map | `deviceId -> { name, lastSeenAt }` for every unretired kiosk whose row is set to this chain. |

**Who writes:** only the `onKioskDeviceWritten` trigger (`functions/src/kiosk/presence.ts`), on every
change to a device row: a kiosk joins the chain its row is set to and leaves the one it was set to
before, and leaves every chain when retired. Derived and disposable — if the copy lags, counselors
simply see no line. **Who reads:** anybody active on the chain, one document at a time (`get`, never
`list`).

### `kioskIndex/phones`

The kiosk's search-by-phone: one document mapping **the last four digits of a phone number → the
student ids whose family holds a number ending in them**. A parent types four digits and the kiosk
answers from this map locally; "family" means the student's own numbers plus every number belonging
to anyone sharing their household (Planning Center) or family folk (Attendees) — parents and
siblings alike.

| Field | Type | Notes |
| --- | --- | --- |
| `version` | `1` | |
| `builtAt`, `builtBy` | — | `builtBy` is a uid, or `'schedule'` for the nightly rebuild. |
| `last4` | map | `'1234' -> [studentId, …]`, sorted, deduped. |

Derived data in the fullest sense: rebuilt from the backends at any time (nightly on a schedule,
on demand from Settings, by a kiosk that finds it stale at bind time, and by a family the kiosk
could not find taking up its offer to look again — rate-limited there, since it is the one path a
parent can trigger), holding nothing but
tail digits and ids the same readers already see on every roster row. The full numbers are read
upstream by the server-side collectors and reduced to last-4s page by page — the whole church's
phone book is never held anywhere, and only the four digits are ever written down. That is the
bargain that lets this document exist in a database whose posture is
[storing no phone numbers at all](#what-is-not-stored).

**Who writes:** only the functions. A client that could write it could make any four digits answer
any student. Readable by any active member — the kiosk session is one.

**Read backwards, it is also the kiosk's family.** Inverting the map gives each student the set of
digits their family answers to, which is what lets the confirm screen offer to check the other
children on that number in — or check them out — in the same tap
([`src/kiosk/family.ts`](../src/kiosk/family.ts)). Two students count as family only when one's set
of digits contains the other's, never on a bare overlap: because each collector aggregates over
household or family-folk co-membership, real siblings always land on the same set (or a superset,
where a child belongs to a second household), while two unrelated families that happen to end a
number the same way each keep a digit the other lacks. The search can afford that coincidence —
both families' children appear and a parent picks their own — but an offer cannot, so it is held to
the stricter test. What is offered stays as wide as that guess; which of it arrives *ticked* is a
different question, answered by the document below.

**Its third reader is the review screen**, and for the same reason a parent types digits: to tell
two children of the same name apart. A merge is the one decision on that screen with a right
answer, and a name and a grade are often not enough to make it — two children can share both, and a
grade rolls over between terms, so "Elena Salgado · 8th grade" against an incoming "Elena Salgado ·
7th grade" is either the same girl a year later or a different girl. `listPendingRegistrations`
reads this map once per call and marks each duplicate candidate the church already finds under the
registering family's own four digits (`sharesFamilyDigits`). It is evidence and never a verdict:
the negative is rendered as plainly as the positive, so "different on both" is a visible answer
rather than a blank, and the reviewer still chooses.

### `kioskIndex/participation`

Who belongs to each gathering, and who comes to it regularly. One document, keyed by chain.

| Field | Type | Notes |
| --- | --- | --- |
| `version` | `1` | |
| `builtAt`, `builtBy` | — | `builtBy` is a uid, or `'schedule'` for the nightly rebuild. |
| `maxAgeDays`, `ofLastN`, `minAttended` | numbers | The windows the lists below were drawn with, recorded so a reader need not know the code. |
| `chains` | map | `chainKey -> { participated: [studentId, …], recent: [studentId, …] }`, both sorted. `recent` is always a subset of `participated`. |

The two answers the kiosk has never had, and both are already the app's. **`participated`** is
attendance at any instance of the chain in the last
[`PARTICIPATION_MAX_AGE_DAYS`](../src/lib/participation.ts) — the same year the roster's
"has been here before" filter uses. **`recent`** is the check-in screen's prediction: at least
`predictiveMinAttended` of the last `predictiveOfLastN` instances that actually happened, read from
`config/settings`. Cancelled instances and instances with nobody checked in are dropped before the
window is taken, so a snowed-out Friday costs it nothing.

The kiosk uses them for two different things, and the difference matters:

- **`participated` scopes the search.** The lobby screen used to search every active student in
  Tally, which is not the population standing in front of it — a parent at Friday Fellowship typing
  four digits could be shown a family who has only ever come to Sunday nursery, or, since four
  digits are four digits, a stranger's children looking exactly like the answer.
- **`recent` decides which siblings arrive ticked.** The phone guess above is often right about the
  household and wrong about tonight, and ticking a child who is not in the building writes them onto
  a register nobody can reconcile. Everyone the guess found is still listed, at full weight, one tap
  from being included.

Every failure widens rather than narrows — a chain with no history, a missing document, a binding
written before this existed, a failed read. The kiosk then searches the whole roster and ticks
everything, which is what it did before this document existed. A scope that failed closed would be a
family who cannot find themselves.

A gathering reads the chain that *predicts* for it, not simply the chain it is in: a recurring
gathering reads its own, and a one-off reads whatever `predictFromChain` names and nothing when it
names nothing. That is [`predictionChain`](../src/lib/gatherings.ts), and the kiosk mirrors it so the
lobby screen and the check-in screen cannot answer "who belongs here" differently about the same
evening. The lookup key rides on the kiosk's binding; the identity `materializeOccurrence` takes is
a separate field and still `chainKey`.

Rebuilt nightly at 03:20 by `rebuildKioskParticipation`, and on demand by a kiosk that finds it
stale at bind time. Its own scheduled job rather than a passenger on the phone index's: this build
touches no backend and needs no secrets, while the phone index build deliberately fails when a
backend is down — sharing one would let a Planning Center outage take the kiosk's idea of a
gathering with it. It reads a year of attendance subcollections, which is the only thing in this
codebase that sweeps attendance on a schedule.

**Who writes:** only the functions, like every other `kioskIndex` document. It holds nothing but
student ids the same readers already see on every roster row.

### `kioskIndex/pendingLast4`

The digits a family typed in themselves, held until the backends say the same thing.

A family who registers at the kiosk has to be findable by their phone number *immediately* — the
whole handoff is "next time, just type your last four digits" — but that number reaches the backends
at best a moment later, and on a deployment whose write-back cannot create a household, never. A
rebuild from the backends alone would therefore lose them: the 3:30am job would silently
un-register a family who registered that morning, and to a parent that looks like the church losing
their child. So `registerFamily` writes its digits here as well as patching `kioskIndex/phones`
directly, and every rebuild folds this document in before inverting the map. **A rebuild can only
ever add to what a registration made findable.**

| Field | Type | Notes |
| --- | --- | --- |
| `version` | `1` | |
| `entries` | map | `registrationId -> { last4, studentIds, addedAt }`. Keyed by registration rather than by digits, which makes it idempotent under a retry and prunable per family: two families sharing a last four are two entries, and one being adopted upstream does not take the other's answer away. |

An entry leaves on either of two conditions, both checked at rebuild time: the backends now answer
for **every** one of its students under the same digits, or it has sat here fourteen days without
that ever happening. The TTL is what stops a mistyped number answering forever — long enough for a
family to come back several times on digits the church office has not yet entered anywhere, short
enough that nobody builds a habit on a wrong one.

Same bargain as the document above, and no wider: four digits and student ids, never a whole number.
The guardian's full phone number exists only inside one `registerFamily` invocation — used to build
the family upstream, reduced to its tail, and discarded with the request.

**Who writes:** only the functions, like every other `kioskIndex` document.

### `kioskIndex/pulse`

The change signal every kiosk polls, so the caches above stop waiting out their TTLs.

| Field | Type | Notes |
| --- | --- | --- |
| `version` | `1` | |
| `roster` | map | `{ rev, at }` — bumped by anything that changes who the roster read returns: a registration, a student created by quick-add or import, a discarded registration, a merge, the nightly phone-index rebuild. |
| `phones` | map | `{ rev, at }` — bumped when the four-digit index changed: a registration that carried digits, the nightly rebuild. |
| `participation` | map | `{ rev, at }` — bumped when the participation document above is rebuilt. |

A live document may also carry a `registration` map — the retired phone form's auto-advance channel.
Nothing bumps or reads it any more; bumps merge whole channel objects and never delete keys, so the
stale entry simply sits with its revision frozen, which is also what keeps pre-retirement kiosk
bundles parsing this document until their nightly reload.

The revisions are **opaque change counters, not versions**. A kiosk remembers the last value it saw
per channel and refetches that channel when the value merely *differs* (`!==`, never `>`), so
nothing anywhere needs the numbers to be dense or ordered. They are written read-modify-write as
`max(previous + 1, now-in-milliseconds)` — no `FieldValue.increment`, matching the codebase's
injected-clock convention — and the epoch anchor is what makes the one dangerous race disappear:
two concurrent writers can lose one increment harmlessly (any observed change refetches the whole
channel; the pulse is a signal, never a delta), but they will virtually never write the *same*
value, which is the only shape a client could actually miss.

The kiosk reads this document every thirty seconds (`PULSE_POLL_MS`) — one small read beside an
attendance poll that already re-reads a whole subcollection every five minutes — and refetches
**only the channel whose revision moved**: an unforced roster read, the phone index, the
participation document. Last-seen revisions live on disk with the kiosk's other caches, so a tablet
that slept through an evening catches up on its first poll after waking instead of trusting
whatever it went to sleep holding.

Every write is best-effort and every read fails open. A bump that cannot be written is a logged
warning and a kiosk that finds out by TTL, exactly as before this document existed; a pulse that
cannot be read is "no signal", and the TTLs still govern. An old kiosk bundle that has never heard
of this document keeps working untouched, and the document needs no backfill — it springs into
existence on the first bump. The one high-volume writer, `onStudentCreated`, debounces itself
(a bump is skipped while the channel's `at` is within ~30 s), so a 400-person import writes a
couple of bumps rather than four hundred.

It holds no names, no digits, no student ids — nothing but counters, timestamps and a gathering id.

**Who writes:** only the functions, like every other `kioskIndex` document — and here that is also
the security argument: the attack on a client-writable pulse is spoofing "your caches changed" at
every kiosk and driving the fleet into refetch loops, so `set` fails even for an admin. The rules
test pins it.

### `kioskBackdrops/{backdropId}`

The photographs lobby kiosks stand behind their idle screens — one image per document, finished
pixels, written by the event editor after it has downscaled and re-encoded whatever a leader handed
it (which also strips the file's metadata: a phone photo carries the GPS position of wherever it was
taken, and this one is bound for a public lobby by way of a database the whole team can read).

| field | type | notes |
| --- | --- | --- |
| `image` | bytes | The encoded image, ≤ 600 KB — the cap the rules enforce and `KIOSK_BACKDROP_MAX_BYTES` names; the editor aims at ~350 KB and 1920 px on the long edge. Bytes in Firestore rather than a storage bucket on purpose: it is the one image the kiosk reads, once per revision per device, and a whole second product (rules, emulator, SDK chunk) for a third of a megabyte would be the tail wagging the dog. |
| `contentType` | `'image/webp' \| 'image/jpeg'` | What the editor's canvas produced. |
| `width`, `height` | number | Of the encoded image, for the record — the kiosk cover-crops whatever it gets. |
| `updatedAt` | Timestamp | First upload — the "Photo · uploaded 12 Oct" line in the editor, which is what gives seasonal turnover a conscience. Never actually updated; see below. |
| `updatedBy` | string | The uploader's uid; the rules require it to be the caller's own. |

The id is content-addressed — `b` + a prefix of the SHA-256 of `image` — which is what makes the
rest of the design fall out. The id *is* the revision, so a kiosk that has cached one never asks
whether it changed; two gatherings uploading the same file share a document; and the collection is
**create-only** — under an id that names its bytes, an update is by definition a document whose name
has become a lie, possibly on another gathering's kiosk. Nothing deletes from a client either, for
the sharing half of the same reason: nothing records which gatherings still point at an image, so an
orphaned document is a few hundred kilobytes of storage where a wrong delete is somebody's kiosk
undressed. Replacing a photo writes a new document and repoints the event.

**Who reads:** any active member, kiosk sessions included — the kiosk fetches the one document its
binding names, after the reads that make it searchable have landed, and caches the pixels on-device
(Cache API, not localStorage — nothing about a photograph may ride the synchronous boot path). **Who
writes:** core and up, like the events that point here. Never listed by anybody.

### `kioskRegistrations/{registrationId}`

One document per run of the kiosk's "first time here" wizard — and, since Aug 2026, one per parent
contact a counselor was handed at a door beside a quick-added visitor. It does two jobs: it is the
claim that makes a retried submission answer instead of creating a second family, and it is the
**review record** a core-team member acts on afterwards.

The two kinds differ in exactly one way, and `source` is how a reader tells them apart. A `kiosk`
record's children are **held** (`pendingReview: true`) — a stranger typed them on a public screen, so
nothing about them reaches the church's database until somebody looks. A `counselor` record's child
is not: they were quick-added by a member of the team standing next to them, they are on the roster
and queued upstream in the ordinary way before this document exists, and the only thing waiting on
the reviewer is the adult. Approving one is therefore a `createFamily` and nothing else; discarding
one forgets a phone number and leaves the roster alone (`discardRegistration` deactivates or erases
held students only, which was already true and is now load-bearing).

A parent taps once. A wifi blip means the call runs twice, and the kiosk's retry queue is no help —
it replays direct Firestore writes, and a callable is not one. So the client mints a
`registrationId` once per wizard run and re-sends it, and the server claims this document with
`create()` (the same ALREADY_EXISTS handshake `startKioskPairing` uses). A second call with the same
id is recognised as a retry before anything else happens; the pre-allocated student ids below are
what make every write downstream safe to repeat.

| Field | Type | Notes |
| --- | --- | --- |
| `status` | `'pending' \| 'complete'` | A `pending` document is resumed rather than restarted: every write downstream is keyed by the ids below, so replaying is repeating, not duplicating. |
| `studentIds` | string[] | Pre-allocated before the batch, which is the whole mechanism. |
| `source` | `'kiosk' \| 'counselor' \| 'qr'` | `'counselor'` is a contact taken at a door beside a quick-added visitor — the child is already live, and the card is about the adult alone. `'qr'` is legacy — the retired phone form wrote it until Aug 2026; such records drain on the 30-day sweep. The read side (this table's parsers, the review card's "from their own phone" subtitle) stays tolerant until they are gone. |
| `eventId`, `checkedIn`, `childCount`, `last4` | — | Enough to answer a completed call again. |
| `guardian` | `{ firstName, lastName, phone }` \| null | **The exception below.** Null only on a sibling registration, where the family is already identified. On a `counselor` record it is the whole point of the document. |
| `children` | `{ firstName, lastName, grade }[]` | The form as typed, so a reviewer sees what the family wrote and not only what the roster now says. On a `counselor` record it is read back off the student document instead — there is no second typing to preserve, and the name a reviewer decides a household by should be the name on the roster. |
| `allergies` | `(string \| null)[]` | Index-aligned with `children`, from the wizard's allergies question — asked only where the backend takes full write-back, exactly the gate the retired phone form kept. Sent upstream on approval and held nowhere else. |
| `possibleDuplicateOf` | map | Child index → active student ids with the same name. Recorded, never acted on: it is what puts "this might be the Jacob Smith we have" in front of a human. Recomputed for every child whenever a reviewer corrects one — the entry is the answer to a question asked about the name *as typed*, and fixing a misspelling is what most often reveals the collision the door missed. Written densely, with an explicit `[]` for a child the rescan cleared, because a merged write cannot remove a key. |
| `anchorStudentIds` | string[] | Verified siblings, when a parent added a second child to a family the church already has. Decides which household is joined at approval. |
| `typedChildren` | `{ firstName, lastName, grade }[]` \| absent | The children exactly as the family typed them, written **once** on the first correction and never overwritten — the point is what the family wrote, not what the last reviewer saw. Absent until somebody corrects something, which is the ordinary case. See [review-corrections.md](review-corrections.md). |
| `typedGuardianName` | `{ firstName, lastName }` \| absent | The adult's name on the same terms. The **name only**: the number they typed is deliberately never kept, because a mistyped one is a stranger's and holding it for thirty days to caption a correction is exactly the retention the TTL below exists to prevent. |
| `phoneCorrected` | boolean | Whether a reviewer replaced the number the family typed. All a second reviewer needs from a number Tally does not keep. |
| `amendedAt`, `amendedBy` | — | The last correction, and who made it. |
| `lastError` | string \| null | Why the last approval attempt did not finish. |
| `lastErrorKind` | `'children' \| 'guardian' \| 'both'` \| null | *Which half* did not finish, because the two halves want opposite moves. Children a backend refused are worth retrying — the usual cause is an outage that has passed. An adult it refused usually cannot be retried into working, since the usual cause is a number it already holds for somebody outside this household, and retrying reattempts exactly that refusal. The review screen reads this to decide whether to offer a retry or to offer finishing without the adult (`approveRegistration({ withoutGuardian: true })`, which pushes the children, never attempts the parent, and releases the record — number included — rather than holding it thirty days to serve a retry the reviewer declined). Null on records written before this existed, which the screen reads as "offer the ordinary foot". |
| `createdAt`, `completedAt` | — | Swept after **30 days**, or deleted the moment a reviewer approves or discards. |

#### The one place Tally holds a parent's phone number

This is a deliberate, documented exception to [what is *not* stored](#what-is-not-stored), and it
exists because the alternative was worse. Registration used to write the guardian straight through to
Planning Center while the parent stood at the screen — so nothing had to be kept. Deferring that push
until somebody has reviewed the family (which is the whole point: nothing upstream is reversible, and
a lobby screen cannot decide identity) would otherwise mean *losing* the guardian entirely, because
`noMirroredPersonalData` in `firestore.rules` forbids a parent's name or number on a student document
and there is nowhere else for it to go.

A counselor's contact lands here for exactly the same reason, and the reasoning transfers
without weakening. The rule it runs into is the same rule — a student document may not carry a
parent — and the decision it defers is the same decision: `addParent`, the core team's own path,
exists because "is this the David Kim the church already has?" is a question a person answers with
the directory in front of them. A door with a queue behind it is the worst place in the building to
ask it. So the counselor records and the Review screen decides, and the number lives under the same
three guarantees below in the meantime.

So it waits here, and "waits" is enforced rather than asserted:

- **No client can read it.** The collection is deny-all in both directions. The only way to see it is
  the `listPendingRegistrations` callable, which is core team only — the same role that may already
  push a student into the church's database.
- **It may be corrected, never widened.** `amendRegistration` (core team, `functions/src/kiosk/amend.ts`) rewrites one child or the adult on a registration that is still held — the third answer between approving a misspelling into a database with no delete and discarding a real family. It corrects fields that are already here; it cannot add a person, and it refuses a child who has already been pushed or merged. The adult is editable for as long as the adult has not been written — this record's survival is the evidence, since it is deleted the moment the guardian lands — so a counselor's contact and a kiosk family whose guardian was refused are both still correctable, and only `lastErrorKind: 'children'` (guardian written, children still to retry) is refused. A corrected number moves the family between buckets in [`kioskIndex/phones`](#kioskindexphones) in both directions, so the digits they mistyped stop finding their children.
- **A fake entry takes its students with it.** Discarding with `fake` is for names somebody made up at
  the kiosk, and it is the one path that deletes a student document (`functions/src/kiosk/fakeEntry.ts`).
  It deletes the attendance, RSVPs, releases and parked kiosk records filed under each held child in
  the same transaction, so nothing is left pointing at a student who is gone, and takes them out of
  `kioskIndex/phones` and `kioskIndex/pendingLast4`. A child who was approved or merged is untouched,
  and a card with a child somebody else was merged *into* is refused whole. The record itself goes
  last, so a removal that failed part way can be finished by pressing again.
- **It is deleted on decision.** Approve or discard, the document goes. An approval whose family
  write *failed* keeps it, with the reason, so pressing the button again can still finish the job —
  that is the only case where it survives a review.
- **It is deleted anyway.** Thirty days, swept from the review call. Long enough to cover a holiday
  and a volunteer who was away; short enough that it is a deletion date and not an archive. The
  review screen ages rows toward it, so a family about to be swept is visible as one first.

**Who writes: nobody, from a client.** Readable, it would say which families registered today, how
many children each brought, and how to ring them; writable, somebody could pre-claim an id and make a
family's registration hand them a stranger's students.

### `config/settings`

A single document holding the four thresholds the core team can tune:

| Field | Default | Meaning |
| --- | --- | --- |
| `predictiveMinAttended` | 2 | A student is "Recent" when they attended at least this many… |
| `predictiveOfLastN` | 3 | …of the last this-many instances of the *same* series — meaning the same repeat chain: a shared `seriesId` when there is one, a shared `recurrenceRootId` otherwise. Friday history never predicts Sunday either way. |
| `miaConsecutiveMisses` | 3 | Consecutive missed nights *of one gathering* before a student lands on the MIA list. Counted per repeat chain, like the Recent filter, and only for students that gathering could expect: `wasRegular` asks the two fields above as of the student's last visit to it, so a Friday regular is not missing from Sunday School and somebody who dropped in once is missing from nothing. A student the window has seen nowhere is listed under no gathering, provided Tally has checked them in at some point and one gathering has met that many times since they joined — a directory entry who has never come to youth group is not missing. |
| `newVisitorWindowDays` | 7 | No longer read. Insights looks back eight weeks (`NEW_FACES_WEEKS`); the rules still want the field. |

**Who writes:** core and up, and the rules validate the relationship — `predictiveOfLastN` must be at
least `predictiveMinAttended`, or the Recent filter could never be satisfied and would silently render
empty, which reads as a bug rather than a setting. The converter clamps on read as a second belt.

### `config/planningCenter`

The non-secret half of the Planning Center configuration, owned by the core team from Settings:
`minGrade`, `maxGrade`, `writeBack`, `cacheTtlSeconds`, `baseUrl`, plus `updatedAt` / `updatedBy`.

Absent on a fresh install, which is a normal state rather than a missing record — the deploy-time
parameters are the defaults, and this document only overrides them where it has an opinion.

**Who writes:** core and up, with one carve-out: `baseUrl` is admin-only, because every Planning
Center request carries the church's credentials and that field decides where they are sent. **Who
reads:** core and up. The shape is closed (`hasOnly`), so a credential cannot be stashed here even by
an admin — and it must not be, since a document a browser can write is one a browser can read.

### `config/attendees32`

The same idea for the second backend: the non-secret half of the Attendees configuration —
`enabled`, `baseUrl`, `divisionId`, `minGrade`,
`maxGrade`, `writeBack`, `cacheTtlSeconds`, plus `updatedAt` / `updatedBy`. The DRF token lives in
Secret Manager (`A32_TOKEN`) and nowhere else.

Same access shape as `config/planningCenter`, for the same reasons: core-writable, closed key set,
and `baseUrl` admin-only — every Attendees request carries the token to whatever host that field
names. Absent means "not set up", which is the ordinary state of a deployment running on Planning
Center alone. See [attendees32.md](./attendees32.md).

### `config/backends`

Cross-backend choices — today, exactly one: `defaultPushBackend` (`'pco' | 'a32'`), where a student
Tally creates gets pushed. Absent means Planning Center, which is what keeps every deployment from
before this document existed behaving identically. Core-writable, closed shape, enum-checked. A
student already linked ignores it — writes dispatch to the backend that holds them.

### `invitations/{emailKey | link_hash}`

The allowlist, in two kinds — an address, and a link.

**An address invitation** is somebody saying "this Google address may sign in, as this", keyed by
`emailKey`: the *canonical* address with `.` replaced by `,` (`sam.smith@example.org` →
`sam,smith@example,org`), where canonical folds dots, `+tags` and `googlemail.com` for the two Gmail
domains and lowercases everything else — see `src/lib/emailKey.ts`. Firestore ids may not contain
`/`, and `.` is legal but awkward to read. A sign-in looks up the canonical key first and, on a
miss, the exact key invitations were written under before that rule, moving the document as it goes.

**A link invitation** is for the ordinary case the address one never covered: the inviter knows the
person but not which Google account they will use. Tally mints a 128-bit token, keeps only its
SHA-256 — *as the document id*, `link_<hash>`, so redeeming is one `get()` at a known path rather
than a scan an unauthenticated caller could provoke — and hands over `/join/<token>` as a link to
send or a QR to hold up. A link is **single-use**, lives fourteen days (ten minutes when re-minted
as a QR, whose whole safety property is that both people are in the room), and grants **counselor**
unless an admin picked another role when minting it: a core-team link that leaked in a screenshot
would open Insights, Students and Settings. Redeeming checks that whoever made the token is still on
the team, and refuses if not; and, for an elevated link, that they are still an admin, and grants
counselor if not. Minting is core and up. **Extend** and **QR** are the same act — a new token, the old one
dead, the row moved to the new id with `label`, `gatherings`, `invitedBy` and `invitedAt` carried
across. At most twenty links that still open exist at once; extending one that has expired or stopped takes a
place like minting does.

| Field | Meaning |
| --- | --- |
| `email` | The address as typed. Absent on a link until somebody redeems it. |
| `role` | What they are in each place the invitation puts them. |
| `invitedAt`, `invitedBy` | Who invited them, and when. `invitedBy` is write-once in the rules, and is who may withdraw the row. A core member can only write their own; an admin putting a withdrawn invitation back may name the original inviter. |
| `sentBy` | Who last invited an address, always the person writing. The invitation lets somebody in only while they are on the team, and as an admin only while they are one. Absent on rows older than the field, which stand on `invitedBy`. |
| `note` | Free text on an address invitation. |
| `kind` | `'link'`, or absent for the address kind. |
| `label` | Who a link is for, in the inviter's words — required, because a link row has no address to name it and eight anonymous rows on a Tuesday is how a season roll goes back into a spreadsheet. |
| `mintedBy` | Who made the token now in circulation: the inviter, or whoever last pressed Extend or QR. The link opens only while they are on the team. Absent on links older than the field, which stand on `invitedBy`. |
| `tokenExpiresAt` | When the token stops opening it. |
| `gatherings`, `groups` | Chain keys and group ids (or `church-wide`) to put them in at first sign-in, as `role`. At most twenty of each. |
| `claimedBy`, `claimedAt` | Whoever is joining on a link at this moment, for a minute at most, so that two phones pressing **Join** together admit one person. Written only by `redeemInvitation`. |
| `resolvedAt`, `redeemedBy`, `redeemedEmail`, `redeemedName` | Who arrived on it, under which address, and when. |
| `placed`, `skipped`, `placedGroups`, `skippedGroups` | Which of those the redemption managed, and which it could not. |

**What an invitation is for, and what it did.** `gatherings` is the inviter's decision on Tuesday;
carrying it out happens at the one moment Tally can confirm it, which is when the person signs in.
`provisionAccess` (address) and `redeemInvitation` (link) both re-check that the inviter is *still*
an admin, or *still* a counselor or above in each place — handing out access you no longer hold is
the one way this could become an escalation — and give the new person the role there, or the
inviter's own if that is lower by now. An unused address invitation stops
with whoever last sent it, as a link does, and works again if they are restored. Then the outcome is stamped back onto
the invitation, which stops being a credential and becomes the record: the pending card reads it as
**Arrived this week**, and a skip sits there as an outstanding item until somebody resolves it.

There is no `active` flag any more. There was one, drawn on the Team screen as a checkbox reading
"may sign in", and it could only ever refuse a *first* sign-in — `provisionAccess` returns on the
profile before it reads the invitation — so on the row for anybody who had already arrived it was a
control over access to a roster of minors that changed nothing. Documents written before the removal
may still carry the field: the rules still permit the key so a merge over one of those is not
rejected, nothing reads it, and `inviteToTally` deletes it from any document it rewrites.

Keyed by address rather than by uid because it is written *before* the person has ever signed in, and
a uid does not exist until they do. Once they have, `users/{uid}` is the live authorisation and this
is only the record of how they arrived — which is why withdrawing an invitation stops somebody
arriving but does not evict anybody who already has.

**Who writes:** a leader, for the places they lead and roles up to Leader; an admin, for anything. A
children's director asked for the first half in these words: the only way to let her recruit her own
nursery team was to make her an admin over everyone's access to a roster of minors, because she had
one nineteen-year-old to add. Withdrawing is an admin for anything, and a leader for the unredeemed
rows they created. A redeemed row is never withdrawn by a leader: it would evict nobody and would
delete the only account of who arrived.

**Who reads:** core and up. The line used to be admin-only on the argument that a counselor's phone
has no business holding staff addresses; `users` is already listable by every active member, so that
was only ever true of *pending* invitations, and core-yes-counselor-no is where it belongs.

The shape is closed (`hasOnly`), so nothing unvalidated can be smuggled into an access decision —
and it is closed twice. Every field a link or a redemption owns (`kind`, `label`, `mintedBy`, `tokenExpiresAt`,
`resolvedAt`, `placed`, `skipped`, `redeemed*`) is refused on a client create and unchangeable on a
client update: a browser that could write `resolvedAt` could quietly cancel an invitation, and one
that could write `tokenExpiresAt` could extend somebody else's link. A link's own document is refused
whole, create and update alike: it is found by its id, so an address invitation written there would
be a link that never expires.

This collection used to be a Planning Center List. A List is generated from filter rules, so "these
particular twelve adults" was only expressible by inventing a custom field on every person in the
church — and it put an access decision in a system whose editors are a different set of people from
the ones who should be making it.

---

## What is *not* stored

No birthdates (beyond one typed at quick-add, held only until the push sends it upstream), addresses, photographs, student phone numbers or emails, medical information beyond a
single allergy line, and nothing financial whatsoever — not a card number, not a fee, not a record of
who has paid. See [Handling minors' data](minors-data.md).

There are exactly two deliberate brushes with contact data, and both are bounded on purpose.

[`kioskIndex/phones`](#kioskindexphones) is the kiosk's phone search: the **last four digits** of
family numbers, mapped to student ids, and nothing more. Never a full number, never a name attached
to a number, and always rebuildable — deleting the document costs one rebuild, not any data.

[`kioskRegistrations`](#kioskregistrationsregistrationid) is the newer one and the wider one: a
guardian's name and full phone number, waiting for somebody to review the family who typed them — or
the family a counselor was told about at a door. It
is a **staging buffer, not a mirror**, and the difference is enforced — no client read path at all,
a core-team callable to see it, deletion the moment a reviewer decides, and a thirty-day sweep if
nobody does. It exists because holding a family out of the church's database until a person has
looked at them means holding *something* about them somewhere, and the honest place for that is one
TTL'd document nobody can read rather than a field on four hundred student records.

Everything the dashboard and the check-in screen display beyond the fields above is derived in the
browser: the Recent filter, MIA students, new visitors, roster warnings, head-count trends. Those live
in `src/features/roster/predictiveRoster.ts` and `src/features/dashboard/insights.ts` as pure
functions over data that is already loaded, so a threshold change in Settings takes effect everywhere
immediately with nothing to backfill.

The one exception is [`kioskIndex/participation`](#kioskindexparticipation), where the same two
derivations are precomputed nightly and written down — not because they are different, but because
the kiosk cannot run them: it holds no event history and could not download the code that reads it.
The rule is shared rather than reimplemented (`src/lib/participation.ts`, copied into
`functions/src/generated/` by `scripts/sync-functions-shared.mjs`), so the two answers cannot drift.
A threshold change in Settings reaches the kiosk at the next rebuild rather than immediately.

Both files group history by the same key — `chainKey` in `src/lib/materialize.ts`: the `seriesId` when
there is one, the recurrence root otherwise. That is what makes "the same gathering" mean one thing
across the app, so the check-in roster, the dashboard's tabs and a student's attendance card cannot
disagree about which nights predict, or accuse, each other. One-off events are outside it by
definition and get their own derivations, which never produce a streak.

A trip is the one thing that reaches across that line, and only in one direction: `predictFromChain`
lets it *read* a gathering's history for its own Recent filter. Nothing ever predicts from a one-off —
a retreat is not evidence about who turns up to a retreat — so the chains themselves stay untouched.
`predictionChain` in `src/lib/gatherings.ts` is where the two cases meet.

---

## Indexes

`firestore.indexes.json` declares what the queries above need:

- `events` by `seriesId` + `startAt desc` — no live query needs it today: the client loads a window of
  events once and picks a series' history out of it in memory, which is also how a chain with no
  series document gets predicted at all. Kept for a server-side reader that wants one series directly.
- `events` by `status` + `startAt asc` — upcoming events.
- `students` by `status` + `lastName` + `firstName` — the roster stream, alphabetical.
- `students` by `status` + `profileComplete` + `createdAt desc` — the Incomplete Profiles list, which
  is the whole reason `profileComplete` is denormalised.
- Collection-group indexes on `attendance` by `studentId`, `seriesId` and `isFirstEver`, each with
  `checkedInAt desc` — one student's history, one series' history, and first-ever check-ins. The
  first of these is what "Every night they came" on a student's page pages through
  (`fetchStudentHistory`), which is how that list reaches years further back than the calendar the
  app keeps loaded.

  These are read by the `getStudentAttendance` callable rather than from a browser, and that is the
  interesting part. A collection-group query is only authorised by a rule at a wildcard path — and a
  wildcard path has no single parent event, so no rule there can ask which gathering a record belongs
  to. With `seriesId` indexed, one line in a console returned an entire locked gathering's
  register. Worse, a wildcard path also matches an ordinary subcollection query at
  `events/{id}/attendance`, and rules are OR'd across matching paths — so the rule that made a
  profile's history possible was also granting the `list` that the per-gathering gate denies.

  Neither can be fixed by narrowing the rule, because rules cannot tell a collection-group query from
  a subcollection one. So `match /{path=**}/attendance/{studentId}` is `allow list: if false`, and
  the query moved to a callable that reads each record's parent event and drops what the caller may
  not see.
