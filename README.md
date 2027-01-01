# Tally

Tally is a check-in and attendance app for a church's ministries: a counselor
standing at the door taps a name and the student is marked present in under three seconds, live on
every other counselor's phone. The core team uses the same data to see who has gone missing, who
turned up for the first time, and whose profile still has no way to reach a parent.

Two audiences, one app. **Counselors** get exactly one screen — check-in. **Core team and admins**
also get the dashboard, the roster, event and RSVP management, and settings. A read-only
**viewer** role sees the core team's screens and changes nothing.

A gathering can also be narrowed to the people who actually work it, which is about clutter rather
than secrecy: the Sunday-morning nursery team's screen should not carry Friday's youth night, the
retreat and the Wednesday small group. A gathering you are not on stays visible, below a divider,
with a lock and the name of somebody who can add you — never invisible, because a volunteer at a
door who sees an empty screen concludes the app is broken.

---

## What it does

- **Check-in at the door.** Pick tonight's gathering, then one A–Z list that opens filtered to the
  students who actually come to *this* gathering. A tap flashes green before the write lands, and
  the row does not move. Undo is one tap, no dialog.
- **Quick-add a visitor** — first name, last name, grade — as a single atomic write that also checks
  them in, flags the profile incomplete, and queues a push upstream. A parent's name and number can
  be taken alongside it when the adult is standing there, optionally and behind a disclosure; it
  waits on the same review queue a lobby registration does, because which household a parent joins
  is a decision for somebody with the church's directory open.
- **One-off trips** carry their own RSVP list, so the counselor at the bus door sees the trip list
  rather than the whole ministry.
- **Check-out**, per gathering, for rooms where children are handed back: absent, in the room,
  checked out. Attendance is never touched by it.
- **A lobby kiosk** where a parent finds their family by the last four digits of a phone number,
  checks their children in, and prints a label. A family nobody has met registers right there — a
  short wizard, one question at a time — and lands on a review queue rather than in the church's
  database.
- **A dashboard that is a call list**, not a report: for each gathering, how the last one went against
  how they usually go, who missed it, who has stopped coming, and who is new.
- **A calendar** that pages back through every gathering already held, and can cancel a night, delete
  one recorded by mistake, or end a whole recurring gathering.
- **Per-gathering access**, so a ministry running five things a week gives each team the one screen
  they need. Anybody already on a gathering can add somebody else to it in three taps — the person at
  the door with a new volunteer beside them should not have to find an admin.

Tally deliberately stops there. It does not track signed waivers, fees or payments: those are
someone's clipboard and someone's cash box, and a half-kept copy in an app is worse than none.

The long version — every journey, and which alternative was tried and rejected — is
**[docs/product.md](docs/product.md)**. The same ground, screenshotted from the running app, is
**[the walkthrough](docs/walkthrough/README.md)**.

---

## Quick start

You need Node 20+ and a JDK (the Firebase emulators are Java). Three terminals:

```bash
npm install && npm run functions:install   # app deps, then the Cloud Functions package
npm run dev:emulated                       # builds functions, starts emulators + Vite

npm run pco-sim                            # 2nd terminal: the Planning Center simulator
npm run seed                               # 3rd terminal: fill both with a demo ministry
```

The app is on <http://localhost:5173>, the Emulator UI on <http://127.0.0.1:4000>. The lobby kiosk
is its own page at `/kiosk.html`.

`npm run pco-sim` is not optional and nothing starts it for you: Tally holds no copy of the church's
people, so every name, grade and contact detail reads through it locally. Who may sign in is Tally's
own, and the seed writes that.

Sign in with **Continue with Google** → **Add new account** → one of the seeded addresses the seed
printed (`dana.ruiz@example.org` is the admin). Full walkthrough, the script reference and the
gotchas around the `functions/` package: **[docs/development.md](docs/development.md)**.

### The commands you will actually type

| Script | What it does |
| --- | --- |
| `npm run dev:emulated` | Emulator Suite + Vite. The normal way to work. |
| `npm run pco-sim` | The Planning Center simulator on port 4010. |
| `npm run seed` / `verify:seed` | Fill the emulators with a demo ministry; re-derive the product's claims from it. |
| `npm test` | Unit tests (Vitest, jsdom). |
| `npm run test:all` | Unit, security rules and Cloud Functions suites. |
| `npm run test:mutation` | Mutation testing: does the suite notice when the code is wrong? |
| `npm run e2e` | Playwright, four browsers. |
| `npm run lint` / `typecheck` | ESLint / types only. |
| `npm run deploy` | Build and `firebase deploy`, with the preflight checks. |

Every script is in [the reference table](docs/development.md#scripts).

---

## Layout

```
src/types/        the domain model — the contract every layer shares
src/services/     all Firestore reads and writes; nothing else talks to Firebase
src/features/     one folder per screen: auth, checkin, dashboard, events, exports, kiosk, review, roster, settings, students, team
src/kiosk/        the lobby kiosk — its own entry, its own installable app, its own byte budget
src/lib/          paths, time helpers, the pure derivations the whole app agrees on
functions/        Cloud Functions — a separate npm package, with the people-backend integrations
tools/            in-memory simulators for the Planning Center and Attendees APIs
tests/ firestore-tests/ e2e/    unit, security-rules and Playwright suites
```

The full table, and the decisions behind it, are in
**[docs/architecture.md](docs/architecture.md)**.

---

## Configuration

Two independent surfaces, because Tally is two deployables: the browser bundle is configured by Vite
from `.env*` at the root, and the Cloud Functions by the Firebase CLI from `.env*` inside
`functions/`. They share no variables. Which file is read when, and why `functions/.env.demo-tally`
is committed on purpose, is **[docs/configuration.md](docs/configuration.md)**.

---

## Deployment

Merging to `main` deploys everything — Hosting, Cloud Functions, Firestore rules and indexes — to the
`tally-76406` project in `.firebaserc`. `npm run deploy` does the same by hand, which is still the way
to deploy from a branch or when CI is unavailable.

- The command, the `--only` flag and what is and is not a secret: [docs/deployment-setup.md#deploying](docs/deployment-setup.md#deploying)
- One-time setup — APIs, service accounts, repository secrets: [docs/deployment-setup.md](docs/deployment-setup.md)
- Which workflow deploys what, and why the backend half is gated more tightly: [docs/ci.md](docs/ci.md#what-ci-deploys)

---

## Handling minors' data

The ministry stores data about children, so the roster is deliberately thin: names, grade, one parent
contact, an optional allergy line, and who was marked present when. No birthdates, no addresses, no
photographs, no student phone numbers, nothing financial. Most of that is not even Tally's to hold —
it lives in Planning Center and is read when needed.

Signing in grants nothing on its own: every read requires an active `users/{uid}` document, and
`firestore.rules` is the fence rather than the UI. The full posture — what the kiosk may see, what
happens when a family asks to be removed — is **[docs/minors-data.md](docs/minors-data.md)**.

---

## Documentation

**Start here.** What the app does and why it is shaped that way:

| Document | What it covers |
| --- | --- |
| [docs/product.md](docs/product.md) | Every journey the app supports, and why each screen works the way it does |
| [docs/cujs.md](docs/cujs.md) | Roles and groups: who may do what, every journey, and [the pictures](docs/walkthrough/cujs/README.md) |
| [docs/walkthrough](docs/walkthrough/README.md) | A guided tour of every feature, screenshotted from the running app |
| [docs/architecture.md](docs/architecture.md) | Repository layout, what is live versus fetched once, what needs a server, the kiosk |
| [docs/data-model.md](docs/data-model.md) | Every collection, who may write it, and why it is shaped that way |
| [docs/minors-data.md](docs/minors-data.md) | What Tally stores about children, and what it refuses to |

**Working on it.** Running, testing and shipping:

| Document | What it covers |
| --- | --- |
| [docs/development.md](docs/development.md) | Running Tally locally: setup, signing in, every script, the `functions/` package |
| [docs/configuration.md](docs/configuration.md) | The two config surfaces and which file applies when |
| [docs/ci.md](docs/ci.md) | What runs on a pull request and how to reproduce it |
| [docs/deployment-setup.md](docs/deployment-setup.md) | Deploying, and everything that has to exist first |
| [docs/error-handling.md](docs/error-handling.md) | The guards, why each exists, and the gaps that are still open |
| [docs/roster-resilience.md](docs/roster-resilience.md) | What a failed roster read does now, and why each number is that number |
| [docs/fuzzing.md](docs/fuzzing.md) | The property suite, its invariants, and how to replay a failure |
| [docs/mutation-testing.md](docs/mutation-testing.md) | Whether the tests would notice a wrong answer — the score, the loop, and what it found |
| [docs/kiosk-performance.md](docs/kiosk-performance.md) | The kiosk benchmark: what it measures, what it found, and the budgets it holds |
| [docs/tablet-management.md](docs/tablet-management.md) | Enrolling the shelf tablet: the kiosk policy, applying it with Test DPC and what that costs, and the `/setup` page that generates it |
| [e2e/README.md](e2e/README.md) | Running and writing end-to-end tests |
| [docker/README.md](docker/README.md) | The containerised end-to-end runner |
| [tools/pco-simulator/README.md](tools/pco-simulator/README.md) | The Planning Center API simulator |

**The people backends.** Tally holds no copy of the church's people:

| Document | What it covers |
| --- | --- |
| [docs/planning-center.md](docs/planning-center.md) | Tokens, configuration, roster modes, write-back, troubleshooting |
| [docs/backends.md](docs/backends.md) | The people-backend abstraction: ids, capabilities, partial failure, adding one |
| [docs/attendees32.md](docs/attendees32.md) | The Attendees backend: setup command, field mapping, caveats |
| [docs/profile-edits.md](docs/profile-edits.md) | Why a profile edit is a queued job, what every state means, and what is deliberately not blocked |
| [docs/queue-ownership.md](docs/queue-ownership.md) | Who decides when a queued edit runs — the browser, a trigger or a schedule — and what each choice costs |

**The screens with a long argument behind them.** Each pairs a reasoned document
with the same ground photographed from the running app:

| Document | Walkthrough |
| --- | --- |
| [docs/review-corrections.md](docs/review-corrections.md) — correcting a self-registered family before approving them | [frame by frame](docs/walkthrough/corrections/README.md) |
| [docs/kiosk-reprint.md](docs/kiosk-reprint.md) — reprinting a name tag, and the two wider designs that were refused | [frame by frame](docs/walkthrough/reprint/README.md) |
| [docs/kiosk-owed.md](docs/kiosk-owed.md) — the name tags a printer owes when it comes back, and why the kiosk offers them rather than printing them | — |
| [docs/kiosk-offline-recovery.md](docs/kiosk-offline-recovery.md) — kiosk check-ins and pickups that outlast an internet outage: the nine ways the old retry queue lost them, the journal and the one callable that replaced it, and why the write cap went rather than grew (Phase 1 built; Phase 2 proposed) | — |
| [docs/team-access.md](docs/team-access.md) — who may sign in and who may work each gathering: every journey and edge case, and the changes that survived five rounds of critique and the owner's review | [frame by frame](docs/uxr/access-walkthrough/README.md) |
| [docs/parent-contact.md](docs/parent-contact.md) — taking a parent's number at the door without slowing the queue | — |
| [docs/label-printing.md](docs/label-printing.md) — setting up a Brother QL: models, media, per-platform quirks, what a label may say, and printing over Wi-Fi through the print server | — |
| [docs/wifi-printing.md](docs/wifi-printing.md) — how the print server reaches the kiosk: where the address and token live, the lease, the USB fallback, and the deployment it was designed for | — |
| [docs/profile-edits.md](docs/profile-edits.md) — the edit queue | [every state](docs/walkthrough/edit-queue.md) |
| — | [the lobby registration wizard](docs/walkthrough/registration/README.md) |
| — | [a parent at the kiosk](docs/walkthrough/parents/README.md) |
| — | [light and dark](docs/walkthrough/themes/README.md) |
| [docs/tablet-management.md](docs/tablet-management.md) — enrolling the shelf tablet, and the `/setup` page that generates its policy | [frame by frame](docs/walkthrough/tablet/README.md) |
| — | [the long tour](docs/walkthrough/tour/README.md) |

**How it got there.** Enough history to explain the odd-looking decisions,
and no more:

| Document | What it covers |
| --- | --- |
| [docs/refinements.md](docs/refinements.md) | The eight design campaigns that changed the product: what was argued, and what each settled |
| [uxr/README.md](uxr/README.md) | The harness that runs those campaigns, for the next one |

---

## License

Copyright (C) 2026 Benson Tsai

Tally is free software: you can redistribute it and/or modify it under the terms of the GNU General
Public License as published by the Free Software Foundation, either version 3 of the License, or (at
your option) any later version. It comes with no warranty. The full text is in [LICENSE](LICENSE).

The kiosk prints through
[`@vrwarp/brother-ql-webusb`](https://github.com/vrwarp/brother_ql), which is GPL-3.0-or-later too,
so a build that includes it has to be offered on compatible terms.
