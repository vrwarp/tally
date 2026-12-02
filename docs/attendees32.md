# Attendees (attendees32) integration

[Attendees](https://github.com/vrwarp/attendees32) is a Django event-management system with its own
people, families and attendance. To Tally it is a **people backend** — the same role Planning Center
plays, through the same interface ([backends.md](./backends.md)): person data for the roster, read
live and stored nowhere; write-back for new students, profile edits and contacts; and a
one-time import of a meet's attendance history. Firestore stays the system of record for events,
attendance and RSVPs.

Both backends can be connected at once. Each student belongs to exactly one — the roster merges
across them — and a deployment-wide choice (`config/backends`, Settings → New students) decides
which backend receives the students Tally itself creates.

---

## 1. Setting it up

Attendees needs a one-time provisioning pass, and it ships as a management command on the Attendees
side:

```bash
python manage.py setup_tally_integration --organization-slug <slug>
```

The command is idempotent. It creates (or adopts) an integration user with a DRF token and the auth
group that user is in, put on the organization's `groups_see_all_meets_attendees` and `counselor`
lists. People Tally creates are filed under a division of Tally's own, `<org>_tally`, made if absent,
so nothing has to be chosen and what came in from Tally is easy to tell apart and triage;
`--readable-meet <slug>` lets the token read a meet's history for the import. It then prints every value Tally needs. Its own
documentation lives in the Attendees repo at `docs/tally_integration.md`.

### Credentials and configuration

The DRF token is the one secret, and it is **opt-in**: the `A32_TOKEN` secret param is only
declared when the deploy environment says so, because a declared secret is one every deploy must
have — a deployment that never connects Attendees should not need to mint one just to deploy.
Connecting is two steps:

1. Set `A32_BIND_TOKEN=true` in the deploy environment — the `FUNCTIONS_ENV` repository secret
   that CI writes to `functions/.env.<projectId>`, or that file directly for hand deploys.
2. ```bash
   firebase functions:secrets:set A32_TOKEN
   ```

Everything else is non-secret and follows the same two layers as Planning Center: deploy-environment
variables as defaults, overridden by the browser-writable document `config/attendees32`
(Settings → Attendees → Change). Unlike the `PCO_*` values these are plain env vars, not declared
params — a non-interactive deploy demands a dotenv value for every declared param, defaults
notwithstanding, so a deployment that skips them entirely (most do; Settings is enough) still
deploys cleanly.

| Setting | Deploy env var | What it is |
| --- | --- | --- |
| `baseUrl` | `A32_API_BASE_URL` | Where the Attendees server lives. **Admin-only** in the app — every request carries the token to this address. |
| `divisionId` | `A32_DIVISION_ID` | Where the people Tally creates are filed (numeric id, printed by the setup: Tally's own division). Reads cover the whole organization. |
| `writeBack` | `A32_WRITE_BACK` | `off` / `create` / `full` — the same ladder as Planning Center. |
| `minGrade`, `maxGrade` | `A32_MIN_GRADE` / `A32_MAX_GRADE` | The grade band a deployment reads. It decides membership and warns on a profile edit; it no longer rewrites anybody's grade — a student Attendees holds no grade for arrives with none, and screens say "No grade". Defaults stay 6–12 even though `Grade` now admits Pre-K–12 (`-1` is Pre-K, `0` is kindergarten). |
| `cacheTtlSeconds` | `A32_CACHE_TTL_SECONDS` | Read-reuse window, 0–300 seconds. |
| `enabled` | — | The document's off switch. Absent counts as on; being *configured* is the real gate. |

Attendees stays invisible until it is configured, and the Settings card names exactly what is
missing.

## 2. How Tally's fields map

Attendees keeps most person data in the `Attendee.infos` JSONB blob; Tally reads and writes these
paths:

| Tally | Attendees | Notes |
| --- | --- | --- |
| person id | `Attendee.id` (UUID) | Student doc id `a32_{uuid}`; linkage via `upstreamBackend`/`upstreamPersonId` only — never `pcoPersonId`. |
| first name | `first_name` (+ `last_name2``first_name2`) | The CJK second name composes into Tally's `First “last2first2”` convention, round-tripping with `splitFirstName`. |
| last name | `last_name` | |
| grade | `infos.fixed.grade`, through the organization's `grade_converter` | Attendees stores a grade as an index into the organization's list of rungs (for CFCCH, `G1` is 7 and `G9` is 15), which is what its own form offers. `grades.ts` reads the list once from `user_organizations` and translates by the labels — `G<n>` ↔ n, `Kindergarten …` ↔ 0, `Preschool …` ↔ −1; any other rung (Under three, Postsecondary) reads as "no grade" and is never written, and a grade the list has no rung for is refused on edit. Not clamped into the configured band — the band decides who is on the roster, not what grade a child is in. An organization without a list stores school grades directly. |
| birthday | `actual_birthday`, else `estimated_birthday` | Attendees documents year **1800** as "day known, year unknown"; Tally reads either into its year-free `MM-DD` and writes a full date to `actual_birthday` or a day-only as `estimated_birthday: 1800-MM-DD`. (Planning Center's equivalent sentinel is 1885 — each backend keeps its own.) |
| gender | `gender` | `MALE` / `FEMALE` ↔ `male` / `female`; `UNSPECIFIED` or anything else reads as null. Written by a profile edit under full write-back, and on create from what a leader set on a Tally-only student (`UNSPECIFIED` when nothing was). Never cleared from Tally. |
| allergies | `infos.fixed.food_pref` | The field Attendees' own attendee form labels "Food pref" and its help text fills with "peanut allergy", so a note typed on either side shows on the other. Rides the same PATCH as profile edits. |
| contact | family `Folk` co-members' `infos.contacts.phone1/email1` | A parent is an adult co-member of a category-0 (family) folk whose `Relation` is an emergency contact and not `child`. Fill-only-when-empty, like Planning Center. |
| roster membership | none | Tally files nobody into a meet. Creates ride `X-Add-Folk: new` and `X-Folk-Role: child`, so a pushed student has a family in Attendees' own UI; which meets they attend is the church's call. |

Reads run off one TTL-cached, paginated org sweep of `datagrid_data_attendee` (the plural endpoints
hide family-less attendees; the sweep does not), with single fetches for stragglers. Reachability —
"is there an adult with a phone or email" — is computed from the same sweep, so the insights screen
costs no extra requests.

Two things about those reads that are easy to get wrong. The relation vocabulary (`all_relations`)
is read once through `relations.ts` with `category_id=0`: without it the server answers a caller who
is not a counselor with `driver` alone, and `child` / `parent` are what Tally needs. And a single
attendee is read through `getA32Attendee`, because a soft-deleted attendee answers **200** with
`is_removed: true` (Attendees' own UI shows deleted records); the helper turns that into the same
"gone" a 404 is. A create sends only the `infos` sections Tally knows (`fixed`, `contacts`); the
server fills the rest.

## 3. What is different from Planning Center

- **Merges, since attendees32 grew them.** A merged-away attendee answers `410` with
  `merged_into` naming the primary, which is the same question Planning Center's mirror answers —
  so `mergeAware: true`, `checkPerson` relinks, and an edit whose person has moved lands on the
  primary and is reported as `merged` rather than as a person who is gone. attendees32 collapses
  a chain as it forms (merging B into C re-points A at C too), so a `410` names the current
  primary and Tally's own walk of `merged_into` is only a guard. A `410` *without* a forwarding
  address is a third answer again: merged, and the primary deleted afterwards — gone, with
  nowhere to point. A plain soft-delete is a `200` with `is_removed: true`, which `getA32Attendee`
  reports as gone; it still freezes check-ins until a leader removes or re-creates the student.
  And Tally can make a merge: a Review-screen fold of two rows that are both Attendees people asks
  attendees32 to merge the duplicate into the keeper first (`mergeSupported`, through
  `POST …/<duplicate>/merge/`), and un-merging the fold asks it to unmerge, so the two never
  disagree about whether they are one person. A merge undone in Attendees first is undone in
  Tally without complaint. The simulator answers both calls the way the server does.
- **The bracketed name cannot be written from Tally.** The nickname half of the composite is
  Attendees' CJK name, held in `first_name2`/`last_name2`, and Tally cannot tell which half of a
  CJK string is the family name — so a nickname edit is *refused* (`invalid`), with a sentence
  saying where to make it. It used to fall through and report success, which meant a leader was
  told their correction had reached the church's database when it had gone nowhere.
- **Re-create means a new UUID.** Planning Center lets Tally re-create a person and keep the old
  membership document; an Attendees re-create mints a new id, so the roster membership migrates to
  a new `a32_{uuid}` document and attendance moves with it (`backends/studentMigration.ts`).
- **No lists.** `listsSupported: false`; the roster-from-a-list import is Planning Center only.
- **"Is this person a child" is a relation, not a flag** — and this is where the two backends now
  say the same thing by different means. Planning Center answers with `child` on the person;
  Attendees has no such field, so the nearest true fact is the relation somebody holds in their
  family folk (`child` in a category-0 folk). Those edges ride on every `datagrid_data_attendee`
  row, so asking costs nothing beyond the search that already happened.

  Two checks lean on it, both of them ports of Planning Center behaviour rather than inventions.
  A **grade-less student** is matched on name against candidates who are children *and* hold no
  grade — the same pair of conditions `where[child]=true` plus a blank grade expresses upstream.
  This used to skip the duplicate check outright, on the reasoning that Attendees could not tell a
  nursery child from an equally grade-less adult volunteer and that filing a three-year-old as
  their namesake was worse than a duplicate. The caution was right and the premise was wrong: the
  fact was there as a relation. And the **parent search** in `createFamily` excludes children the
  same way, which is what `where[child]=false` does on the other side — without it, the only
  exclusion was the children of the registration being approved, so a father and son who share a
  name could see the son corroborated as the father the moment his own mobile was on file.
- **Slots are read by content, so they are written that way too.** `contactsOf` decides what a
  slot holds by looking at the value — anything with an `@` is an email, wherever it sits — because
  a church's own data entry does not respect the names, and an address typed into the phone box is
  still the family's address. The writer has to be careful in the same direction: `phone1` is not
  free merely because nothing phone-shaped was found on the record. It used to put every number
  there regardless, so an address parked in `phone1` read as the only email on file and was then
  written straight over — the record's one contact detail destroyed by the path whose whole promise
  is fill-only-when-empty. `freeContactSlot` now picks the lowest-numbered slot nothing is sitting
  on.
- **Corroboration reads every number.** `contactsOf` answers with the first phone-like slot, which
  is right for "how do we reach this family" and wrong for "is this the same human": a parent whose
  `phone1` is a work line and whose mobile sits in `phone2` is the same parent. The match uses
  `allPhonesOf`, so both backends compare against every number on file, on the last ten digits.
- **History import is per meet.** `Import` on the Events screen lists every meet the token can see; one
  meet becomes one recurrence-less chain of Tally events (`a32-meet-{slug}`, one child per
  gathering day), every attendee who attended joins the roster, and rows with any other category
  (*scheduled*, *cancelled*, also *Remote* and *leave*) are counted and skipped — an RSVP is not
  attendance, and neither is attending remotely. Idempotent, and it never
  overwrites anything a leader has since edited in Tally; imported rows carry
  `checkedInBy: 'attendees32'`.
- **Auth is a DRF token**, sent as `Authorization: Token …` — no OAuth, no Basic pair. The
  token-auth support itself (DRF-level permission guards replacing the Django login redirects) is in
  Attendees since its #61.
- **The same people can live in both systems.** If the Planning Center org keeps an
  `attendees_uuid` custom field naming each person's Attendees UUID, Tally treats a linked pair as
  one student: one search row, one membership, and an Attendees history import that files under
  the Planning Center membership. The whole mechanism is described in
  [backends.md](./backends.md#when-both-backends-hold-the-same-person); nothing on the Attendees
  side needs configuring for it.

## 4. Local development and testing

`tools/a32-simulator/` mirrors the Planning Center simulator: an in-memory Attendees with the same
organization the runbook command provisions, a seeded cast, eight weeks of gatherings, DRF paths
with trailing-slash discipline, the `X-*` write headers, and a control plane (`/_sim/reset`,
`/_sim/down`). `npm run a32-sim` serves it on **:4011**; the functions test suite runs it in-process
via `createSimulatorFetch`.

The end-to-end suite starts it automatically. The Attendees specs (`e2e/attendees32.spec.ts`,
`e2e/multi-backend.spec.ts`) enable the backend by writing `config/attendees32` — the same document
a leader's Save writes — and remove it afterwards, so every other spec runs against a single-backend
world. The emulated project's `functions/.env.demo-tally` carries only the simulator's fixed token.


## Testing against the real server

The simulator in `tools/a32-simulator` is what the unit, functions and
end-to-end suites run against. `docker-compose.integration.yml` runs the
end-to-end suite against attendees32 itself, built from upstream main (or the ref in `ATTENDEES32_REF`) and loaded
with its golden congregation; `e2e/attendees32-live.spec.ts` covers the roster
sweep and a meet's history import, and every write Tally makes: a profile edit,
a fold that asks the server to merge and to undo, a visitor pushed as a new
person, a parent added to a family, and a family registered at the door and
approved. The kiosk is driven too: it checks a golden youth in, and registers
a family with an allergy note that a leader then approves. See `e2e/README.md`.
