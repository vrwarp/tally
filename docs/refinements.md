# Design refinements — what was argued, and what it settled

Nine screens in Tally were not designed once and shipped. They went through a
critique loop — two agents judging rendered frames, one answering them, repeat
until a round produces no finding above `minor` — and the loop changed the
product, not just the pixels. The harness that runs it is [`uxr/`](../uxr/README.md).

This page is the record. Each section is a campaign that has **converged and
shipped**: the complaint that started it, what the rounds settled, and where the
result lives now. The round-by-round critiques were working notes and are not
kept — what survived them is in `src/`, and the reasoning that is still true
about the shipping product is in the linked documents.

The kiosk has since become portrait-only (see
`src/kiosk/components/PortraitOnly.tsx`). Where a campaign below argues about a
landscape tablet or the `kiosk:` variant, that is the record of what was
settled at the time; the landscape layouts it describes are gone, and `kiosk:`
folded into `tall:`.

One caveat worth stating once, because the loop learned it twice: **a critique is
only worth what the frame is worth.** Rounds judged against hand-edited HTML
produced two phantom findings that were artifacts of the mock rather than defects
in the product. Frames frozen out of the running app do not have that failure
mode, and every campaign below ends with one.

---

## The six core screens — 3 rounds

`choose-event`, `roster`, `roster-search`, `dashboard`, `events`, `students`, at
390×844 and 1440×900.

The starting position was a phone layout centred in a 1440px window: a leader on
a laptop read a narrow column with two-thirds of the screen empty and scrolled
for things that would all have fit at once. The two goals pull against each other
— the phone wants bigger targets, the desktop wants more answered questions per
screen — and the constraint is that both share components, so nearly every answer
had to be a responsive difference rather than a compromise that is mediocre at
both.

What it settled: `lg:` and up is pointer territory; a 48×48 floor on anything a
counselor taps repeatedly, and the bottom third of the phone screen is where those
controls live; density on desktop expressed as rows above the fold rather than as
smaller type.

---

## The review queue — 5 rounds

`src/features/review/ReviewPage.tsx`. Rounds 1–3 argued with hand-edited HTML;
everything they asked for shipped, so rounds 4 and 5 were frozen out of the
running React app — real DOM, real classes, real callables, real seeded queue.
From there a finding is a finding about the product.

**Round 4** found three things, and both critics found each of them independently:

- **The push-failed card's foot argued with its own badge.** The card said "Push
  failed" and explained that the parent had been refused for a reason no retry
  can change — then offered, in brand blue and first in reading order, a retry
  captioned exactly like every clean card's. The one instrument that routes
  around the refusal was grey, third, and wore the discard's chrome, so the two
  furthest-apart outcomes in the queue were told apart by a word.
- **The merge picker was drawn in the material of things that cannot be pressed.**
  The candidate chips took the card's own background with an `ink-700` ring — the
  same shell the read-only strip wears at the top of the card. Meanwhile the
  brightest object in the body was the approve button, deliberately *held* until
  the picker is answered. The eye landed on the blocked control and slid past the
  three that would release it.
- **A merge was sold as reversible and rendered as final.** "Merging can be
  undone. A duplicate in the church's database cannot" was printed as the argument
  for preferring it — and the result was a grey word naming nobody, while
  `unmergeStudents` had already shipped. A reviewer inheriting the queue could not
  see who a child had been folded into, could not correct it, and then approved,
  which bakes the association into a push with no delete.

**Round 5** converged — the design critic returned six minors and nothing above,
which is the condition the loop exits on — and the visual critic found the worst
bug in the campaign on the way out. Two files read the same `null` in opposite
directions: `src/services/functions.ts` documented an absent `lastErrorKind` as
"offer both", `ReviewPage.tsx` read it as "offer the ordinary foot". On any
push-failed record predating the field, the card rendered the routine blue
**Approve and add** on a family whose *parent* the backend had refused. Pressing
it pushes a child upstream irreversibly and reattempts a guardian creation that
was already refused; discarding abandons a family whose first child is already in
a database with no delete. Both offered moves made things worse and neither ended
the card.

The asymmetry decided it. Offering the escape hatch when the *children* were the
problem costs a reviewer one sentence to read; withholding it when the *adult*
was the problem costs a family every move they have. **An unknown kind now means
"not known to be children".**

Shipped behaviour, and the rules the screen follows:
[docs/review-corrections.md](review-corrections.md). Frame by frame:
[docs/walkthrough/corrections](walkthrough/corrections/README.md).

---

## The locked Events tab — 5 rounds

A core member reported the Events page as **noisy**: nine of ten past gatherings
read `🔒 not yours`.

The scene had to be derived rather than captured, because `scripts/seed.ts` never
writes an `eventAccess` document — a capture of the live app shows a calendar
where every gathering belongs to the reader, the opposite of the screen the
complaint was about. Round 1's critique caught the first attempt at the scene
lying about who was holding it: the freeze is signed in as an admin, for whom
`canWorkChain` returns true unconditionally.

Reading the journeys off `firestore.rules` rather than off the screen turned the
complaint into a much bigger finding. The same `onChain` gate that hides a head
count also refuses an **edit**, a **cancellation** and the **create** behind
*Schedule next Friday*. The padlocks were the visible edge of a state covering two
thirds of the screen, and the page went on offering every one of those writes.

| round | blocker | major | minor | what it was about |
| --- | --- | --- | --- | --- |
| 1 | 2 | 8 | 10 | the fact is carried backwards only; the loudest object leads to a wall |
| 2 | 0 | 5 | 10 | the collapse was left out of the idiom; a dead row on a touch screen |
| 3 | 0 | 5 | 10 | the collapse over-collapsed; every fact in the wrong place |
| 4 | 0 | 2 | 9 | two row kinds, one drawn object; a phone ladder on a laptop |
| 5 | **0** | **0** | 15 | converged |

What the rounds settled:

- **One answer in three places.** A locked gathering is the same demoted row
  wherever it appears; the caption paid for fourteen times becomes one notice
  carrying the only move the reader has. The side effect is the design: with the
  locked rows demoted, the gatherings that *are* theirs are the only objects with
  a surface.
- **Finish the idiom.** Three critics independently found that the pattern is
  *divider, collapsed group, lock, name* and round 1 had reused three of the four.
  Phone 3,170px → 1,869px; desktop 1,912px → 1,098px. Round 1's inert row was a
  cost, not a win: on a touch screen a tap with no response is indistinguishable
  from a tap that missed.
- **Every fact to the object it is a property of.** The approver is true of the
  page, the time is true of the chain, the date is true of the night.
- **A fill already means *this one is yours*,** so it was unavailable to bracket a
  group head. The caret moved next to the date instead of the far margin.

Three defects the loop found that were nothing to do with this design: a band
called *next seven days* excluded day seven, so on a Friday the following Friday
was missing from the week that named it; a locked **past** row pointed at the
check-in route, whose refusal page offers a way back to the counselor screen; and
the disclosure caret jumped 6px on opening, here and on check-in, because
rotating a character about its em box throws ink that hangs low to the top.

The port was verified by mounting the real `EventsPage` in the locked scenario
and photographing its DOM through the frozen stylesheet — which caught a
formatting bug introduced during the port, a date and a time concatenated without
a separator on the one row type the prototype never exercised.

Shipped behaviour: [docs/product.md](product.md), and the walkthrough's
[Journey 8](walkthrough/README.md#journey-8--a-gathering-that-is-not-everybodys).

---

## Kiosk reprint — 5 rounds

Before this work the only reprint in the product was **Reprint the last label**,
and getting to it cost the queue at the door: hold Clear, answer *Change event?*,
leave the gathering — which unbinds the kiosk, so a family walking up finds an
event list and can do nothing with it — open **Label printer**, press the button,
then re-point the kiosk at the gathering it was already on. It reprinted whatever
came out most recently, whoever that was for, and was wrong the moment somebody
else checked in behind you.

The four things that bring a volunteer to this screen: the sticker came out blank
or jammed; it fell off; the printer was down at check-in and is up now; or a
second copy on purpose, one for the back and one for a bag. None of them is a
check-in, and nothing done here may touch the register.

The hard constraint, and the one round 2 blocked the first attempt at: **a
parent-facing reprint button is a roll of labels on the floor.** A cap of one per
*child* is not a cap on a *person*, so anybody in the lobby could have walked the
register and produced forty-five badges carrying a minor's name, grade, gathering
and start time. The exception that was taken instead is the size of the failure it
serves — *I checked in just now and no sticker came out*: the offer appears on the
already-checked-in screen only for a child checked in **at this kiosk within the
last ten minutes**, and only where a label would actually come out, once per
child, spent by any label that leaves the printer for them. A roster-walk
therefore reaches only children checked in at this kiosk in the last ten minutes,
which is a queue somebody is standing in.

Shipped behaviour and the two refusals:
[docs/kiosk-reprint.md](kiosk-reprint.md). Frame by frame:
[docs/walkthrough/reprint](walkthrough/reprint/README.md).

---

## Name tags a printer owes — 3 loops

A printer that is down while families check in leaves children in rooms with
nothing on them, and the kiosk is the only thing in the building that knows
which children — it queued those labels and watched them fail. Before this work
that knowledge reached a person only as a row in **Name tags tonight**, four
presses behind a two-second hold, which is not where anybody is looking in the
one minute they would act on it: standing at the printer, having just fixed it.

The journey loop found five ways it happens, and the differences between them
are the policy. A roll that runs out mid-queue has somebody standing there. A
tablet carried to a bus door and docked ten minutes later has tags that are
already twenty minutes old — so the notice's clock runs from the recovery, not
from the tags. A printer that powers *itself* back on after an hour has nobody
near it at all, which is the case that settles the central question: **the
kiosk offers, and never prints by itself.** A stack of stickers arriving on a
tape nobody is watching is the litter problem the queue already refuses to be a
spool for.

The visual loop's hardest argument was the hand-off — whether a recovery may
put the offer itself in front of whoever is standing there. The friendliest
version was also the one that opens a print screen under a parent's thumb, so
what shipped is the narrowest arrival that proves a volunteer is looking: the
printer became ready *because of a press on the printer screen*, and the
printer screen is what is on the glass. Three further decisions came out of the
review: the amber mark stays lit until the list is settled but **skipping
settles it**, rows are in **arrival order** because that is the order the stack
comes off the printer, and on a gathering with no check-out the rows behind the
ten-minute window are offered **unticked** rather than hidden.

Shipped behaviour and the refusals:
[docs/kiosk-owed.md](kiosk-owed.md). For an operator:
[docs/label-printing.md](label-printing.md#the-tags-that-missed-an-outage).

---

## The gathering's icon on the kiosk — 7 rounds

An event in Tally can wear an icon a leader picked from a curated slice of
Material Symbols. Every screen in the app draws it. The lobby kiosk — the one
screen a parent walks up to, and the one a volunteer points at a gathering —
never had.

The plumbing decided itself, because the kiosk's first-paint budget is the
tightest number in the repo: the catalogue is sixty-odd kilobytes of path data
for a hundred-odd glyphs, a bound kiosk needs exactly one of them, so the lookup
happens in `functions/src/kiosk/events.ts` while the chooser row is built and the
row carries finished path data — the same split, for the same reason, as the
gathering's colours. `scripts/check-kiosk-budget.mjs` now fails the build if
`lib/eventIcons` ever turns up in the kiosk's own graph, the way it already does
for the colour maths.

The design took seven rounds to stop being an object and start being a character.

**Rounds 1–2: a tile is a promise of a target.** It shipped as a 48px filled,
ringed square beside the title, and both critics took it apart from four
directions at once: its fill was `ink-800` and its ring `ink-700`, pixel-identical
to every result card, keyboard key and chooser row — a plate that does nothing, on
a screen whose whole instruction is *tap the thing*. It was the largest and
emptiest object in the header while the mark inside it was small and dim. It cost
the header twenty pixels, which the landscape kiosk pays for out of a results
track already under three hundred — enough to push the third name in a list from
readable into the fade. And when the title wrapped, the flex row pushed it against
the left padding while the name receded to the middle of the screen, so the one
thing an icon exists to say — *this mark belongs to this gathering* — was what the
layout stopped saying exactly when the name got long. In the chooser the same tile
billed 61 CSS px of a 390px phone to the **meta** line, which is the only line
that tells two sittings of one gathering apart.

All of it was the same mistake: an icon laid out *beside* the text rather than set
*in* it. The answer was one component-wide change — inline, sized in `em`,
cap-height, no fill, no ring — and it closed every one of those findings at once.

**Rounds 3–4: the hang, tried and reverted.** An inline mark's advance sits
entirely on one side of the words, so a centred line puts the *name* about
seven tenths of an em right of the axis the hours line under it keeps. Hanging the
mark in the margin fixes that exactly, and it was in for two rounds. What killed it
is that a hung mark needs room to hang into, a centred block can only reserve that
room by giving up twice as much measure, and the measure comes off *every* line of
the title: the longest name a church types went from two lines to three on a phone
and broke across "Middle School". Unreserved, the same name balanced onto one
full-measure line and the mark went off the glass, sliced by the bezel, at the top
of the screen a family sees first. Both are worse than being off centre. The mark
sits in the line: a marked header is the unmarked header with a glyph in front of
the name — same height, same measure, same wrap.

**Rounds 5–7: what the icon cannot do, and the states nobody had photographed.**
The mark belongs to the *gathering*, so two sittings of one gathering wear the
same glyph — it is silent at exactly the point where this screen's one expensive
mistake lives. That put three findings on the chooser that have nothing to do with
icons and everything to do with the row the icon landed on: the time range, the
only real discriminator, was set in the base weight of the dimmest line, so it
came up a step; the hold button at the foot of the tablet named nothing at all,
five hundred pixels below the row a volunteer had picked, so it now carries the
mark, the name and the start time, above the label rather than under the thumb
that covers it; and a wrap on the phone merged the room and the check-in status
into one phrase.

Three of the round's findings were about frames that did not exist. Asking for the
*selected* row and for two identically-titled sittings produced them. Asking for a
gathering that had already **ended** — still offered, because a kiosk rebooting
mid-pickup has to find it again — produced a row that said "Check-in open" in
green and "Ended — pickup only" in amber at the same time, wore the list's only
green ring while being the one row that must not be bound for an ordinary evening,
and clipped its dated time range clean out of the card on a phone. None of that
was new; it had simply never been drawn.

The last defect was the mark's own, and it took two attempts. An SVG is an atomic
inline, and a line may break between an atomic inline and the text after it — so
inside a sentence ("This kiosk is checking in to …") the glyph wrapped to the end
of one line and left the name opening the next, unmarked: the tile's failure
arrived at from the other direction. A word joiner is the tidy answer and does not
work — Chrome breaks after the atomic inline regardless, which the next round
caught by looking at the frame rather than at the markup, and a standalone
measurement then confirmed. What does work is `white-space: nowrap` over the mark
and the name's *first word*, and only the first word, because a long name inside a
sentence still has to wrap somewhere. That is what turned a glyph component into
`EventName`: the mark and the name are one object, so the component that draws
one draws both.

Shipped: `src/kiosk/components/EventName.tsx`, on the lobby header, the chooser
row, the hold button, the staff menu and the change-event question — five
surfaces, one rule: *wherever the kiosk names a gathering, the name wears its
mark.*

---

## The kiosk keyboard's bottom row — 3 rounds

A parent's friend, using the lobby tablet, said the keyboard was weird: the
space bar was off to the right instead of in the middle. It was. The bottom row
was `Clear · ’ · - · space`, four keys sharing seven flex units under rows of
ten, so the bar began at the midline and ran to the bezel, its centre a quarter
of the board's width right of the board's. Measured, the row's exact midpoint —
where a hand goes for a space on every other keyboard — was the hyphen key, on
every screen shape. Search folded the stray mark; registration kept it and
capitalised the next letter, so "Mary Jane" could leave the wizard as
"Mary-Jane" on a sticker and in the church's database.

The campaign ran on a harness that mounts the real `SearchScreen` and
`RegistrationFlow` around a table of candidate rows (`uxr/kiosk-keyboard/`),
measures every key's box, and lays the candidates side by side per state and
glass. Ten reviewers a round: three visual critics and three design critics
(phone, portrait tablet, landscape tablet), and the parent, newcomer,
church-staff and journey consultants. The product owner chose from the
survivors.

**Round 1: seven rows, four dropped on their own terms.** Moving ⌫ off the
letter row to fill the bottom-right corner left dead glass where every phone
puts delete — a tap with no buzz reads as a frozen tablet, and every consultant
refused it. An empty corner read as a key that failed to render, and over a
gathering's photograph as the brightest rectangle on the board. Dropping the
punctuation from the search screen alone left the complaint standing on the one
screen the complaint was about, and gave the same corner two meanings a minute
apart. And Clear at the width of the ⇧/⌫ flanks could not hold its own word on a
phone: the ink ran past the rounded corners. Two units is Clear's floor.

What survived was arithmetic. The board had no single unit — each row divided
the same width minus its own gap count, so a "1.5-unit" key was three widths on
one glass and no bottom row could land on the columns above by construction.
Every row now sits on one track of twenty half-column cells: a letter is two,
the stagger one, the flanks three, Clear four, the bar twelve. The digit and
letter rows did not move; the bottom row's edges fall on theirs to the pixel
and the bar's centre is the board's midline on every glass.

**Round 2: the geometry finished, and the panel split.** The visual critics
asked for two protections composed onto the finished row — a deeper gutter
under the letter rows, because ⌫ now sat over the hyphen and, on the wizard, ⇧
over Clear, and more air at the seam between the bar and Clear. The design
critics asked for both undone: a bottom row 8px shorter than the others read as
a squashed row and detached over the photograph, and a bar inset on one side
left the axis it had just been put on. A row with a second delete under the
first — the journey consultation's candidate — made the correction miss free
and then read as a render fault, two identical marks on plates of unequal
width. A word on the bar, which round 1 had set small and grey and measured at
2.99:1 over a white photo region, came back in Clear's exact voice and measured
as legibly as Clear on both grounds.

Round 2 also found the bug the ’ key had shipped with: the key showed a
typographer's ’ and typed it, and the wizard's name filter accepts only the
straight mark, so the press buzzed, nothing appeared, and O'Brien had been
registering as Obrien since the key existed. The key types the straight
apostrophe now, on every screen.

**Round 3: the protections rebuilt in the form both camps accepted.** The
gutter comes from trimming every key 2px rather than one row 8px, so no row is
a different height and the ten freed pixels all sit under the Z row (16px, was
6). The seam comes off Clear rather than the bar (14px, was 6), so the bar keeps
its axis and both its columns. The apostrophe went back up to where it sits in a
word, because levelled with the hyphen it read as a comma. The board's height
is unchanged on every viewport.

**After: the gutter, everywhere.** The owner, typing on the lobby tablet, said
the keys were easy to miss between. They were: 6px of air between two 73px
plates is a seam a thumb cannot feel for, and a mistype on this board is silent
— every key buzzes the same whether or not it was the one aimed at. Round 3's
move ran again over the whole board rather than one row: every key gives up
6px of height and ~3.6 of width, the gutter goes to 10px, the Z row's to 24,
and the twenty-cell track absorbs the width change on its own. It took two
passes — 8px read as still too tight on the glass, which is the argument for
measuring a seam with a thumb rather than in a diff. Measured on all three
glass shapes, the board occupies the same box it did — 390×320, 800×360,
1024×320 — the pitch is unchanged, and the bar's centre is still the board's.
A letter is 69×58 on the lobby tablet, where it was 73×62.

Shipped: `centered-safe` — `Clear · space · ’ · -` on the twenty-cell track,
Clear giving 8px to its bar side, every key 2px shorter, the punctuation legends
one size larger. With it, the search buffer refuses a mark on digits the way it
refuses a fifth digit, because a correction that lands low used to turn "7788"
into a name query that matched nobody and put the register door in front of the
family. What the loop did not take: a labelled bar ("Space", in Clear's voice —
fit to choose, but the parent would not spend a change on it), and the
twin-delete row (fit only if the digit guard did not ship). Two follow-ups the
panel asked for stay open: a stray hint on Clear's two-second hold, which
cancels silently on a drift, and trimming a trailing mark from a wizard answer
the way whitespace is trimmed.

---

## Pairing a kiosk — 4 rounds

**Friday, 6:40pm.** The first person in the building carries the lobby iPad out of
the cupboard, wedges it into the stand, and opens Tally on it. The iPad shows six
characters and one sentence: *a leader enters this code in Tally under Settings →
Pair a kiosk.* Doors open at seven.

What the app did with that was seven steps of furniture in front of one step of
work: the account chip in the top-right corner of a 390px phone, Settings behind
two live Firestore reads, past the predictive-roster steppers and the colour
picker, four lines of prose, and then **Pair a kiosk** as an underlined phrase
mid-paragraph with a ~20px hit box.

And the person holding the iPad is usually a counselor — the role that exists
precisely because somebody has to be at the door early. `RequireRole role="core"`
guards `/settings`, and the account menu only renders Settings when `can('core')`.
`/pair-kiosk` itself is open to any active member, deliberately, and the callable
behind it agrees — but **nothing in the app linked to it for a counselor**. The one
screen telling them to go there named a screen they could not open. Their only
route was to type a URL nobody had told them, or to phone an admin.

The job, as the campaign stated it: *get from anywhere in Tally to a field that
accepts six characters, on a phone, in one hand, in under fifteen seconds —
whoever you are.* The route was the finding, which is why the harness for it
mounts the real `AppShell` and opens the account menu before freezing.

Two rules the work had to keep: any active member may pair a kiosk, so the screen
may show a counselor *less* but must not refuse them the code field; and the
diagnostics stay core-team, because `getKioskStatus` reports on project
configuration and a counselor must not be shown a call that will be refused.

Shipped behaviour: [docs/architecture.md](architecture.md) and
[docs/label-printing.md](label-printing.md).

---

## The profile edit queue — 4 rounds

The scene was not a screen. It was a *wait*: a leader corrects a surname, presses
**Save changes**, and watches a spinner sit on the button — sometimes two seconds,
sometimes forty, sometimes still spinning when they give up and reload, with no
idea whether the church's database now holds the new spelling or the old one.

That wait is not a bug anybody can fix; it is the shape of the thing. The edit
goes straight to Planning Center because Tally keeps no copy of a linked student's
managed fields. One save is three to six round trips to somebody else's API.
Planning Center rate-limits, and the client honours `Retry-After` by sleeping
inside the request, so a church whose kiosk is busy can push one surname
correction past thirty seconds with nothing wrong. The callable's ceiling is 120
seconds, and past that the browser is told nothing useful while the write may well
have landed.

So the work was not "make it faster" — it was **make the wait somebody else's
problem.** An edit became a durable job rather than a request: pressing Save
writes the job and returns, a server drains it against the people backend, and
every screen that shows the student shows the job.

What the rounds held fixed: check-in is untouched — no counselor screen gains a
badge, a banner or a blocked tap because somebody in the core team is editing a
profile. Notes and roster status stay instant, because they are Tally's own
fields. And nothing is written to Firestore as a copy of a managed field: the
queue holds an *instruction* with a lifetime, not a mirror, because a copy that
outlived its job would be re-pushed over somebody's later correction.

Shipped behaviour: [docs/profile-edits.md](profile-edits.md) and
[docs/queue-ownership.md](queue-ownership.md). Every state, photographed:
[docs/walkthrough/edit-queue.md](walkthrough/edit-queue.md).

---

## The team screen — 4 rounds

Granting, changing and revoking access to a roster of minors: invite the volunteer
who starts Friday, promote somebody to core, switch off the counselor who left in
June — for a ministry of eleven with four invitations outstanding. Plus the same
screen with no controls on it, which is what a core member sees.

`TeamPage` is two Firestore subscriptions and a profile, so the campaign aliased
those modules to a fixture and mounted the real component rather than walking to
it behind an emulator suite. Re-running that freeze after the port re-derives what
actually shipped, which is the only honest input to a before/after comparison.

Shipped behaviour: [docs/product.md](product.md).

---

## CSV export — 2 rounds

The smallest campaign, and the one that found a flaw in a shared primitive rather
than in any screen.

**A card header cannot hold a title and two buttons at 390px.** Both critics
measured the same object independently: the action cluster claimed about two
thirds of the card's interior width, leaving ~120px for the heading. *Missing in
action* came apart into a three-line ragged stack with its count badge orphaned
beside the word "in", the description broke into seven fragments of three words,
and the header grew to 231px — enough that **zero** complete call rows survived
above the fold, on the one screen whose entire job is the call rows. The fix went
into `CardHeader`, not into any one card, because the primitive laid title and
action on one row unconditionally, which held only while every card had at most
one small button.

Two more that were real:

- **Scope was invisible.** The header `Export` pills were drawn identically to the
  `Call` and `Text` pills in the rows beneath them — same fill, ring, radius,
  height and label weight — so an act on a whole list wore the same uniform as an
  act on one student. Eighteen identical pills in one desktop view.
- **Three equal buttons are a pile, not a set.** On Students, `New visitor`, `Add
  from Planning Center` and `Export CSV` all sat at identical weight, and
  left-to-right last position is the emphatic slot — so the rarest act had
  inherited the loudest position by being added most recently.

Round 2 then caught the overcorrection: **a ghost is not a control on a phone.**
`hover:bg-ink-800` never fires on a thumb, nothing else on the dashboard is a
bare-text action, and the page teaches the opposite lesson four times over, since
`8 days · peak 26 · average 22` is bare text and is *not* tappable. Worst where it
stood alone — a solitary `Export CSV` under a title and a one-line description was
simply the third line of a caption, on Incomplete profiles, arguably the
highest-value file in the app. The answer was `ring-1 ring-ink-800`, the token the
stat tiles already wear: the boundary back without the fill, so the scope
distinction round 1 bought survives.

One change closed four separate geometry findings, and the reason is worth
keeping: `bg-transparent` removed the shape and left `px-4` behind, and sixteen
invisible pixels of padding cannot be read as padding — they read as a
misalignment. Every one of those findings was a statement about a box that was not
being drawn.

Both rounds ran against hand-edited prototypes, because the emulator would not
start in that environment, and each produced one phantom finding as a result — a
duplicated button in round 1, a stale desktop layout in round 2 caused by `sm:`
utilities that did not exist in the frozen stylesheet. Both critics refused to
give a desktop verdict on the stale frame, which was the right call.

---

## Kiosk home screen in four languages — 10 rounds

The finding arrived from the lobby rather than from a critic: members of the
Chinese congregation who read no English could not start at the kiosk. The screen
had a language control — three one-glyph chips beside the keys — and the people
it was for walked past it, because 繁 is not something you look for unless you
already know it is there.

The panel was the widest this log has used. Four parents (English, Traditional
Chinese, Simplified Chinese, and from round 7 a Spanish-speaking mother), a
first-time family, the church staff who set the tablet up and steady the lobby,
and — added at round 8 after the owner's own reaction to the candidates — a
**clutter critic** whose findings are only ever subtractions. Every round shot
the portrait tablet in all four languages from `uxr/kiosk-language/`, a harness
that renders the real `SearchScreen` and a file of variants beside it.

What was rejected, and why it is worth keeping:

- **Digits first.** The one route that needs no reading — four digits — cannot
  lead: the phone-number association is not good enough at this church.
- **Welcomes.** Four greetings stacked at rest said the screen was multilingual
  and nothing else; the Chinese grandmother still could not find where to begin.
- **Voices everywhere.** The instruction repeated in every language answered the
  finding and produced the screen the clutter critic counted at fourteen
  objects; repetition was moved to the one place it earns its keep.
- **The 48px grid.** Every reader refused it: on a photo Sunday three Han names
  at that size broke mid-word, and two headlines read as two screens.

What shipped is the owner's idea from round 10 — the languages in their own
names, in a grid at the instruction's size, first — at the smaller of the two
sizes tried. Staff put it first on both days it was tested; both Spanish
readers on the day ("an invitation the moment one of the names is yours"); the
English parent and the father would have taken the bar but pressed the grid
without complaint; the grandmother preferred a plate but pressed the grid. The
clutter critic preferred the bar to the end and called the second row a blocker,
which is why the cap on pins exists and why the row count, not the cell height,
is what the layout is sized around.

The conditions the rounds attached to shipping it, carried into the code: a
staff-gate row that puts the kiosk back to English only; pins per kiosk, at
pairing, at most three, ordered, none by default, with a preview; a name that
never wraps; the failure panel's route line saying what to try next by what
missed, with four faint keys after it, the wider search first and brighter, the
register door quieter and carrying its own question; chips at the band's left
end at 44px, only for the languages the lobby offers, hidden at rest while the
switch stands. And copy: *Type your child's name* with no "English" for Latin
readers and 英文 for Chinese ones, *su hijo o hija*, *No aparece*,
*voluntario* for the person at the table.

One condition did not survive contact with the owner. The rounds had the
failure panel speak every pinned language until a family chose one — three
headings, three route lines, doors carrying three voices — for the reader who
had typed without finding the switch. Shown live, it was turned down on sight
as too much on the glass, and the panel speaks the kiosk's current language
only, which is what the switch above it is for. The clock that gives the screen
back stayed on the language, as it was, rather than on a "chosen" fact built
for that panel.

The photograph earned its own round. The grid's cells broke Chinese names on a
photo Sunday until they were forbidden to wrap, four empty boxes standing for
"digits" read as missing glyphs until digits were put in them, and the panel on
a portrait tablet with three voices overran the region's top until it took a
smaller step for its size and the sign's measure for its lines.

## Changing a kiosk's languages after it is mounted — 1 design round, 2 frame rounds

The [four-language home screen](#kiosk-home-screen-in-four-languages--10-rounds)
above shipped with its setting in one place: the pairing screen, chosen by
whoever mounted the tablet. Three consultants and a journey critic were asked
where that setting should live once the tablet is on the wall, given five
directions — a staff row opening a screen, that row *plus* the old one, an
inline expander, a long press on the family-facing switch, and moving the whole
thing to the web app.

They converged on the first, and the argument that settled it was not taste.
**A tablet staged with a pairing link in its start URL never draws the pairing
screen at all** — `takePairLink` claims it at boot and goes straight to the
chooser — so on the zero-touch fleet in
[tablet-management.md §6.4](tablet-management.md) the picker was not rare, it
was unreachable. Those kiosks could never have a language switch, and nobody
would ever report it, because the screen looks exactly like the one that
shipped.

What each rejected direction died of:

- **Both rows.** The staff menu is a centred column that did not scroll, and a
  sixth row put **Keep checking in** off the glass. Measured rather than
  argued: 832px against 800 on a 1280×800 shelf with a printer fault, a photo
  and pins. That turned out to be a bug in the shipped screen too, and is fixed
  here.
- **An expander on the row.** It breaks the screen's own *a row is a row* rule
  in the way that matters at speed — a press that changes a row's height and
  shoves the rows under it is the "I pressed it and nothing happened" reading
  the header comment already fought once.
- **A long press on the language switch.** Two independent killers. The switch
  is drawn only where there are pins, so the one state the door exists to fix
  is the one state it is missing from; and it puts a staff gesture on the
  largest, most-pressed buttons on parent-facing glass. The parent consultant
  refused it outright — a toddler holding a bright word *is* a long press — and
  this codebase already replaced one unfindable gesture with a labelled key.
- **A setting in the web app.** A kiosk has no name. The device row is
  `kiosk-` and 24 hex characters, nested under whoever approved the pairing, so
  the Tuesday journey is choosing between two hex strings. Languages are a
  property of a room and the director in the office is the person least able to
  know which tablet is in which hallway this month. It also cannot answer the
  9:05 errand with the hallway switch unplugged.

What the rounds attached to shipping it:

- The row is drawn **whether or not anything is pinned** — the empty kiosk is
  the one that most needs it — and carries what is offered as its trailing
  status, the names or the words *English only*.
- **The pins are a set.** They kept tap order for one round, and the round
  found what that cost: the chips are drawn in catalogue order, so the control
  disagreed with the switch it was setting, and reordering meant unpinning
  everything and starting again with nothing on the glass saying so. The
  owner's call, and the right one — `sanitizePins` decides the order once, and
  the question *does it matter which I press first* stops existing.
- **The words survive.** *English only* stays on the device as the quiet
  control at the foot of the new screen, so the phone script a volunteer was
  trained on still terminates: hold Clear, press Languages, press English only.
  It is undoable for the first time.
- **No Save button.** The staff session hands the kiosk back on a clock, and a
  decision made out loud takes longer than a clock does; a screen that
  collected an edit would lose it. Writes land on every tap and the preview is
  the confirmation. The screen does get ninety seconds rather than
  forty-five — its next step is usually a question put to the family.
- **A pin fetches its words**, because the catalogue is a lazy import that
  falls back to English in silence, and the family who meets that failure is
  the one the pin was added for.
- **The cap says so.** At three pins the remaining chips are drawn inert and
  the note changes. A silent refusal was survivable at pairing, where nobody
  starts at three; behind the gate the three-pinned swap is the usual errand.
- **The pairing screen keeps its copy.** It is the only chance to make a new
  kiosk's first family right, and the two moments are different: pairing is the
  first paint, the gate is every correction after it.

One thing changed that the round did not ask for. **Change gathering** moved to
sit directly above **Keep checking in**: they are the same question answered
two ways — stay on this gathering, or leave it — and were composed as unrelated
while three rows apart.

### The frames round

Three critics on the rendered screens, and they converged on the same objects
rather than dividing along their usual lines.

- **The preview was a second control that disagreed with the first.** Two
  groups of language-named plates sixty pixels apart, out of the same fill and
  ring tokens, where a lit plate meant *pinned* above and *the current
  language* below — so at three pins the chips were all bright and the preview
  showed three of the four names grey. The lower group was the larger and the
  nearer to the hand, and its cells are `disabled`: the tap it invited returned
  nothing. Cut from the staff gate, where the real screen is one press of
  **Done** away; kept on pairing, where it is an approval and several screens
  away.
- **The cap described a state this build cannot reach.** Three languages
  besides English and a cap of three, so the "full" branch is only ever true
  with every chip already lit — a sentence pointing at a dimmed fourth chip
  that cannot exist. Sentence, styling and string all out; the numeric guard
  stays, because the cap is a number and the catalogue is a list and nothing
  makes them move together.
- **A tap moved the next target.** Under a centred column the first pin
  inserted the delete and lifted everything above it, so the second tap of the
  ordinary two-language errand landed on inert prose. The delete holds its box
  whether or not it is drawn.
- **The delete was below the exit**, twelve pixels away, in a slab of the same
  width and radius, and it closed the overlay too — so a tap twelve pixels low
  produced exactly the confirmation **Done** would have, and the mistake was
  invisible until the next family. Above the exit now, narrower, and it stays
  on the screen.
- **The row's boxes were sized by the wrong axis.** `kiosk:` matches width or
  height, so a landscape shelf ran portrait-tablet row heights in 800px of
  glass and put **Keep checking in** below an unsignposted fold. Labels keep
  `kiosk:` — the reader is at seventy centimetres either way — and boxes move
  to `tall:`.

Not taken: cutting the language names from the staff row (two consultants
asked for them by name), restyling rather than cutting the preview, and the
pairing screen's own three-rows-of-chips composition, which predates this
change and deserves its own round.

## Who is here, by grade and gender — 4 rounds

The check-in header said one thing, `9/34 present`, and the grade filter beside
it had no counts. Six journeys needed more than that: a leader splitting small
groups by grade (and guys/girls in youth), a coordinator deciding whether the
girls' room needs another female leader, a grade's small-group leader asking who
of their usual three is missing, a teacher in a check-out room counting who is
*in the room*, the core team recording the night, and — the one that vetoes the
rest — the counselor at the door, whose first name must stay above the fold.

Round 1 put four directions in front of the critics: the count opens a sheet; an
always-on strip of grade tiles; the grade filter's dropdown carries the counts;
a "Tonight's mix" card of dots. **The count opening a sheet** was the only one
that answered the small-group split without costing the door, so it became the
spine, and each of the others gave one thing:

- **The split lives under the count, always.** "4 boys · 5 girls" answers the
  ratio question with no tap, on the one line the header already had room for.
- **A grade row narrows the roster.** From the filter direction, and it is how
  "who's missing" reaches names: two taps. Grade is the only filter. **Gender is
  never one** — a girls-only list is a list of named minors labelled by it — and
  it is never drawn on a row.
- **On a laptop, a full-width table.** The strip's desktop form, transposed, in
  place of a popover or a side panel: both of those narrowed the roster columns,
  and a narrower row is a truncated allergy line ("Peanuts and tree nuts —
  EpiPen in …"). Closed by default, because a lobby laptop is a door too.

Three more that were real: **amber is the allergy colour**, so "below usual"
lost it and became ink distance; a count that a quick-added visitor cannot fill
is a third bucket, **Not set**, shown only when non-zero; and the table follows
**the header's unit** — in room on a gathering that hands children back — so
the two can never disagree, verified against the pickup fixture with five
children already gone. Round 4 adopted `Student.gender` when it landed, and the
display words became boys and girls on this screen only; the editor and the
exports keep the record's own.

It lives in `src/features/checkin/Breakdown.tsx`, counted in `buildRoster`'s one
pass (`GradeBreakdown`) before the grade filter, so the sheet keeps every grade
while the list is narrowed to one.
