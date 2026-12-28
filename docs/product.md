# What Tally does, and why

Tally is a check-in and attendance app for a church's ministries. Two audiences, one app.
**Counselors** get exactly one screen — check-in. **Leaders and admins** also get the dashboard,
the roster, and event and RSVP management. **Viewers** — a pastor, an elder, a board member — read
what a leader reads and change nothing: see *The read-only role* below. Each of those is held
somewhere: everywhere (Church-wide), in a group, or on one event. See Journey 8.

This file is the product's reasoning: what each screen is for, and which alternative was tried and
rejected. For a screenshotted tour of the same ground, see
[the walkthrough](walkthrough/README.md); for the collections underneath it,
[the data model](data-model.md).

---

**Journey 1 — Friday night at the door.** Open the app and it asks one question: which of today's
gatherings are you at? Usually there is one, as a card the size of the answer, with the live one
ringed. Tap it and you are on the roster. Tally used to skip that tap and pick from the clock, which
was faster and could be confidently, silently wrong on a night with two things on — and forty
check-ins filed against the wrong gathering is the worst failure this app has. There is one roster
list, sorted A–Z, and it opens on **Regulars** — the
students who attended at least two of the last three Friday Fellowships, and anybody else who is here
— with "Show all" underneath. Two more tabs are the halves of it: **To come**, the ones the door is
still waiting for, and **Here**. Every number on a tab is the number of rows behind it, so the first is
always the other two added up; it used to be the prediction's own count, and one visitor was enough for
a tab to say 26 over a list of 27. Tapping a row flashes green and buzzes before the write reaches
the server, and the row stays exactly where it was: with two counselors working one queue, a list
that re-sorted on every check-in slid the next name out from under a thumb already moving toward it.
On a phone undo is the check mark, one tap and no dialog. A second tap on the row itself opens a small
card under it, or over it near the bottom of the screen, with the time, the whole allergy note, and the
corrections that are rarer than a mis-tap but have nowhere else to live: the student's profile, and
**Move check-in**, which hands the check-in to somebody else through the search box that is already there —
the two names that get confused are the ones that look alike — and carries the original minute
across, because only *who* was wrong. The row holds its place on Recent for the rest of the
visit even when nothing predicted the student: an undo is usually a mis-tap, and the row wanted next
is the one that just disappeared. Nothing is written to keep it there — reload and the list is the
prediction's again. A new gathering has no regulars yet, so its first night opens on the whole roster:
"been before" could only mean been to some *other* gathering, which would hide the very children a new
program is for. (A gathering that says which grades it is for opens on those instead; see Journey 2c.) The list will not narrow under a reader either — the prediction is a one-shot read, so the rows wait
behind a skeleton for it rather than showing all 43 names and then taking 18 away. Search reaches the
whole roster as you type, whichever tab it is started from: held to the list on screen, it answered "No
match" about a child who had just walked up and offered to add them a second time.

What is not the queue is out of its way. Changing the date, the other gatherings and **Who's on** are
behind the gathering's name at the top, and the grades are behind the filter mark at the end of the
tabs. It opens a handful of big buttons, the grades on this gathering's own list with a count on each,
rather than every grade the church has; once one is picked the mark becomes its name, with an × that
goes back to everybody. The rows are flat and tall, because each one is a target
hit at arm's length with a child in front of it; a list that fitted more names was tried first, and
turned down for looking cramped.

**A tap never moves another name**, whoever's tap it was. A list keeps the names it was drawn with, in
the places it drew them, until a counselor asks for a list again by pressing a tab (the one already
open counts), searching or picking a grade. So a child checked in from To come turns green where they
stand, one undone on Here goes gray there, and one collected from the nursery stays in their place
with the way back beside them. Somebody new, a visitor or a check-in from the other counselor's phone
or the lobby, goes under everything as **Just added** rather than between two names.

Nothing else moves one either. Opening a name opens a card over the list, and the row stays the height
it was. While a check-in is being moved, whose it is and the way out are in the app's top bar on a
phone, in sight however far the list is scrolled, and where the tabs stand on a wide screen. Warnings
that arrive in the middle of a night (check-ins being refused, a lobby kiosk gone quiet, Planning
Center or the live reads failing) go in the same bar, or beside the gathering's name on a wide screen:
two lines, with the whole of it and what to do about it one tap behind. Each takes room that was already
there. With no names on the screen there is nothing to move, and the explanation is the screen.

**On a computer or a tablet held sideways** the names are tiles, three or four across, A to Z down the
columns and all one size whatever is on them. A gray tile checks in. A green one opens a small card
beside it, with the time, the whole allergy note, Undo, Move check-in and Profile, and never undoes by
itself: there is usually a second person reaching across. The rest of the wall dims and stays where it
is, and a tap outside the card only closes it. The card stands beside the tile because one that grew
to hold the same things would push the names under it.

**Journey 2 — Sunday School.** Prediction is per-series: Friday history never leaks into Sunday's
regulars, because they are different crowds. A counselor who wants a slice of the roster narrows it
by grade, on the same one list.

**Journey 2b — splitting the room.** Under the head count sits who is here by gender — "4 boys · 5
girls" — and tapping either opens the same count by grade, against how many usually come. A grade's
row narrows the list to that grade, which is how "2nd usually has three and has one" becomes two
names. On a gathering that hands children back it counts the room, as the header does; on a laptop it
is a table above the roster that can be copied into the night's report. Gender is a count here and
nowhere else on the screen.

**Journey 2c — five gatherings, one roster.** Every gathering checks in from the same church roster, so
on the children's Friday night most of the names belong to the youth group and the nursery. In the
event editor a gathering can say **which grades it is for** — "K to 5th", "Pre-K, and no grade" — and
its check-in list, head count, breakdown and grade filter are then those students, plus anybody who
has been to it lately or is checked in tonight. It decides whose names come *first* and nothing else:
search reaches the whole church, **Show all** under the list does too, and nobody is refused at the
door over a grade. Children with **no grade on file** are listed only if the gathering asks for them,
because "no grade" is a nursery's two-year-olds and also every adult on the roster. A gathering with
no grades set, which is every one until somebody chooses, lists everybody as it always has. The lobby
kiosk does not read this.

**Journey 3 — a visitor nobody has met.** Quick-add takes a first name, a last name and a grade,
creates the student and checks them in as a single atomic write. They are flagged as an incomplete
profile so the core team can chase a contact later, and queued for a push into Planning
Center. **No grade** is one of the answers, not a blank to be filled in later — a child too young for
one has none, and on a gathering that tracks check-out the field opens there. The push carries them
upstream either way; the grade is simply omitted rather than sent as a zero.

**Journey 3b — and the parent is standing right there.** The commonest thing a counselor learns at a
door is a phone number, and until now Tally had nowhere to put it: the profile went into the
incomplete list and somebody rang round on Tuesday, if they got to it. Quick-add therefore carries a
fourth, optional thing — **＋ Add contact**, closed until it is asked for, three fields when
it opens (parent first name, surname carried across from the child, phone). Skipping it is the
default and costs nothing; opening it and typing nothing is also fine, because a parent who walks off
mid-sentence must not strand a counselor at a required field.

What it is not is a write into the church's database. Tally holds no contact details on a student —
`firestore.rules` refuses one, deliberately — and the question behind "add this parent" is *which*
David Kim this is, which the core team's own screen asks out loud with the directory in front of it.
So the number goes to the same review queue a lobby family goes to, as a card about an adult rather
than a card about a child: the visitor is on the roster and queued upstream before the card exists,
approving attaches the parent to their household, and discarding forgets the number and touches
nothing else. The immediate payoff lands anyway — those four digits work at the lobby kiosk the next
morning, because the phone index is patched on the way past.

**Journey 4 — the retreat bus.** A one-off event carries its own guest list, and restricts its roster
to the students who RSVP'd yes or maybe: the counselor at the bus door sees the trip list, not the
whole ministry. A student who declines keeps their row on the list — parents reverse a "no" often
enough that losing it would mean re-adding them from scratch — but drops off the roster. Who is on
the trip is a core-team decision made before the door, not at it.

Tally deliberately stops there. It does not track signed waivers, fees or payments: those are
someone's clipboard and someone's cash box, and a half-kept copy in an app is worse than none.

**Journey 4b — the nursery, where children are checked out.** A gathering can turn on **check-out**,
which makes the roster ternary: absent, in the room, checked out. The header leads with the live room
count rather than the head count (`12 in room · 18 checked in`), the tabs beside Regulars become "In
room" and "Checked out", and the one-tap button at the end of a present row changes verb from undo
to **Out** — undo moves one tap deeper onto the card, which is the right way round when
checking children out is the gesture repeated forty times a morning. Both numbers are read off the
register itself, so a record whose student has since left the roster still counts, and shows as a
"Former student" row that can be undone, checked out or handed to the right child — exactly as the
event page lists it. A parent can also check out their
own child at the lobby kiosk, with the same single tap the arrival costs. It held for two seconds
for a while — a stray check-in corrects itself when the child walks in anyway, while a stray pickup
claims somebody left the building — and the gesture came off because that argument never weighed
how often the button is pressed: it is the one control a parent meets every week, in a queue, at
the end of a morning. What guards it now is the confirm screen itself, which costs the ordinary
case nothing: every name is on the glass above the finger, only the ticked ones go, and the press
has to lift inside the button it landed on.

Under the In room list sits a second one, **Regulars not here yet** — the children the prediction
expects who have not arrived, A–Z. A room filled from a lobby kiosk is mostly watched rather than
tapped, and "who usually comes and is not here" is the question the door volunteer is actually
asking; before this list existed, a check-out gathering never showed its regulars on the app at all.
A regular checked in from it turns green where the row stands and stays there until the filter
changes or the page reloads, because a tap never moves a row; an arrival from the kiosk simply
joins In room. Once the gathering has ended the list reads **Regulars who didn't come**.

Two rules make it honest. **A missed check-out is not a miss** — attendance is untouched by any of
it, so a morning where half the parents walked off without telling anybody counts exactly like one
where they all signed out, and no screen marks the difference with a badge or a colour. And
**nothing ever invents a pickup time** for a child somebody forgot to check out: a fabricated
timestamp on a custody record is worse than an absent one.

**Journey 4c — a family nobody has met, at the lobby kiosk.** The kiosk answers one question — which
of these is your child — and for a family arriving for the first time the answer used to be "none of
them, please see a leader". That is still right when something is wrong with the search; it was never
right for being new. **First time here?** stands on the search screen from the first paint, because a
parent told "just put your name in" types a name, gets somebody else's Noah, and never fails a search
to be offered anything. It stands there while results are up too, reading **Not your family?** — four
digits are a small keyspace, and a newcomer who types theirs can be handed a real child, correctly
spelled, who is not theirs. A successful search is not proof, and the one state a coincidence
guarantees will never happen is the no-match state. It asks three questions per child — first name, last name, grade, with "Add
another child" between them and the surname carried forward — then one adult and one phone number,
and checks the whole family in as a single act with a sticker each. What the last screen says is the
part that matters next week: *next time, just type 7788* — the last four digits of the number they
just gave, which is the search the kiosk already had.

The phone number is the only reason that works, and Tally still does not store it. It exists inside
one call: long enough to build the family in the church's database — one adult, one household, every
child in it — and to be reduced to four digits for [the kiosk's index](data-model.md#kioskindexphones).
That index is rebuilt nightly from the backends, so a family whose household write could not happen —
a deployment with write-back turned down, an upstream that was offline — would quietly stop matching
by morning. They do not: the registration keeps its digits in an overlay the rebuild folds in rather
than overwrites, and a rebuild can only ever *add* to what a registration made findable.

**And where the church's database can carry it, one more question: allergies.** The wizard asks it
only when the people backend takes full write-back — the same gate the retired phone form kept, so a
family is never asked for a medical note the backend would silently drop. **"No allergies" is a tick
directly under the box**, where the typing would otherwise start — a medical field with a keyboard
under it and no visible way to say "nothing" collects "None", "N/A" and "no allergies" as free text,
three spellings of a blank bound for the church's database as though they were notes. Ticking it
empties the box and puts it out of use. The answer waits on the review record for the person who
decides the family, and approval pushes it upstream where such notes belong. Tally itself keeps only
a boolean.

There used to be a second door: a QR code that opened a registration form on the parent's own phone,
with minted codes, a twenty-minute TTL and a change signal to walk the kiosk back when the form
landed. It was retired — it optimised a thing each family does exactly once, at the cost of the only
unauthenticated write surface Tally had and the fiddliest synchronisation machinery in the kiosk.
What it genuinely offered — a native keyboard for names the glass cannot type, and parallelism when
a queue forms — now belongs to the greeters: any leader can quick-add a child from their own phone,
and a one-document change signal ([`kioskIndex/pulse`](data-model.md#kioskindexpulse)) puts that
child on every kiosk within about a minute with nobody pressing anything. Being on the device is not
yet being in the search, though: the front door is scoped to the children who have been to *this*
gathering, and a child created four minutes ago has been to nothing. They come into scope on their
own once the kiosk's register poll sees them checked in — and before that, **"Search everyone"** is
the one tap that finds them. That is the gesture greeters are trained on, and it is the same tap
whether the signal arrived or never fired: it widens past the gathering instantly, and re-reads the
whole church behind a spinner when the wider pool is empty too. For the family who arrives
mid-evening to a kiosk whose roster copy predates them, a finished search that finds nobody anywhere
runs that same re-read silently before the screen will say "Still no match".

**Nothing here is a lobby screen deciding who somebody is**, and that is the design rather than a
disclaimer. A registration reaches Tally's roster and stops: every child is written held
(`pendingReview`), which is what keeps them out of Planning Center or Attendees until a named person
has looked. The first version pushed while the parent stood there and *refused* a registration whose
child's name already matched somebody — which sounds careful and is not. Nothing upstream is
reversible (Attendees has no merges at all), the evidence was a stranger's typing, and "search for
their name instead" points a family at a different child of the same name. Two rows a reviewer merges
on Tuesday is the cheaper mistake, and the only one anybody notices.

So the door records the suspicion instead, and a core-team screen at `/review` shows the form as the
family typed it beside the roster rows that share a name: approve, merge, or discard. Approving
pushes every child and then builds **one** household for the family. The guardian's name and phone
wait on a functions-only document with a thirty-day TTL until then — the one place in Tally a parent's
number lives, and [documented as the exception it is](data-model.md#kioskregistrationsregistrationid).

That screen is built around one asymmetry: **merging can be undone; a duplicate in the church's
database cannot.** So every control carries a sentence above it naming the children by name and what
the press costs, approving arms before it commits — with the commit deliberately *not* where the arm
button was, so a repeat press on an apparently unresponsive control cancels — and a card whose child
collides with a roster row cannot be approved at all until somebody settles which they are. The
candidates are on the screen rather than behind a link, each carrying the two facts that separate two
children of one name: whether the church already finds that row under this family's own four digits,
and whether the grade matches. A merge names who the child was folded into and offers the undo
Tally has always had. And a family whose *parent* the backend refuses — usually for a reason no
retry can fix — can be finished without them rather than retried for ever or discarded with children
already upstream.

**Discarding asks which kind of no it is.** A family who really came and does not belong on the
roster is taken off it, and their check-ins stay, because a head count somebody has already reported
must not drop afterwards. A name a child made up at the kiosk is the opposite: the count is the
mistake. So **Discard** opens a dialog with two choices. **Take off the roster** keeps the check-ins,
and **Delete fake entry** deletes the student and every check-in they have, for good. Both forget the
phone number. Neither touches a child on the same card who was already approved or merged, and a card
where only an adult is waiting never asks, since there is no check-in of theirs to be wrong.

The same screen now settles the two questions about the *family* that the backend was answering on
its own in a Cloud Function. **Two cards that typed the same number** — a household who registered
twice, which is the ordinary shape of a second child or a second visit — say so on both cards and
can be approved together: every child in one push, one household, one adult. And **who the guardian
already is** is offered as a list of the adults the church has under that name, marking the one
whose number matches. Neither holds the button, and not answering leaves exactly the guess that has
always run — but the sentence above the button says which way it will fall, because a reviewer
should not have to press it to find out whether the church is about to get a second Rosa Salgado.
The one answer this reaches that no matching ever could is the mother who is on file under the
number she had last year. Five rounds of critique are summarised in
[`docs/refinements.md`](refinements.md#the-review-queue--5-rounds); the last two judged the shipping
screen rather than a prototype.

**And the answer the screen was missing, which is none of the three.** Every button above decides
*identity*; none of them says **the details are wrong**. A card reading `Micheal Okonkwo` left a
reviewer choosing between approving the misspelling into a database with no delete and discarding a
real family along with the only phone number Tally holds for them, so a reviewer took the first and
the ministry accumulated *Micheal*, *MOM SMITH*, and a seven-year-old filed as a kindergartener.
Each person on a card can now be corrected in place — a child's name, grade and allergy note, or the
adult's name and number — under the same grammar as everything else here: one person at a time, the
rest of the card held while it is open, a sentence above Save saying what it costs, and the door's
own field rules refusing a digit in a name under the box that holds it rather than a round trip
later. Two consequences are said out loud because a reviewer would not otherwise expect them.
**Correcting a name asks the roster again** — a fixed spelling is exactly what reveals the collision
the door missed, so the approve button a reviewer was reaching for can be held by the fix itself, and
the caption says so before the press. **Correcting a number moves the family's four digits at the
kiosk**, into the ones they will type next week and out of the ones they mistyped, which now belong
to a stranger who could otherwise be handed somebody else's children by name. Nothing corrected here
touches the church's database — that is what makes it safe, and why a child who has already been
pushed is sent to their own page instead. The card keeps the names the family typed, and pointedly
not the number they typed: a mistyped one is a stranger's. The five journeys and the ten rules the
screen follows are written up in [review-corrections.md](review-corrections.md).

**Journey 2½ — the second child.** A parent whose next child is finally old enough finds their family
by phone as usual, taps a name, and finds **"Anyone else?"** already asked on the confirm screen —
the children the kiosk guessed, ending in **"+ Another child"**. Which of them arrive *ticked* is a
separate question from which are offered, and the two used to be one. `familyOf` guesses a family
from four phone digits, and the guess is frequently right about the household and wrong about
tonight: the other children may have come once, or belong to a different programme. So the tick
follows the gathering's own prediction — the same "2 of the last 3" the check-in screen uses — while
the offer stays as wide as the guess, every unexpected name listed at full weight and one tap from
being included. Ticking a child who is not in the building writes them onto a register nobody can
reconcile; leaving one out costs a tap. That row asks the ambiguous
question first, because it has two honest answers: the child is often already on the roster and
simply did not come up under four digits, and searching is a cheaper, safer answer than registering
a second copy of somebody the church already has. So it opens a name search over the roster — rows
already on the confirm shown but inert — with **"Not on the list? Add a new child"** standing under
it. Only that second answer starts a registration, and it asks two questions rather than six: the
kiosk already knows which family this is, and the household upstream already holds their parent.

Nothing on that path names a relationship, deliberately. Kinship is what `familyOf` *guesses*, from
four phone digits, and this is the escape hatch for everyone the guess is wrong about — a cousin, a
neighbour's boy who came in the same car, a child whose number on file is a different one. A parent
checking in a nephew should not have to decide whether a box labelled "brother or sister" is asking
about somebody else. The anchors go with the registration, the server re-verifies them, and approval
joins **their** household rather than founding a second one.

And a kiosk cannot write any of it directly: the security rules pin what a lobby session may put on a
student document to the eight keys a check-in's date patch touches, which is why registration is a
callable that decides every field itself.

**Journey 5 — how it has been going, and who is new.** Insights opens on one card for each gathering:
how many came last time, a plain chart of the weeks before it, and the names of anybody new. That is
all of it. A card opens the gathering's own page, which has the counts and dates behind the chart and
what whoever runs it does about them: who is new, who has stopped coming, and, folded into one line
because one missed Friday is usually a cold, **which regulars missed the last one**. Each person there
is a name, one line and at most one button. It is split by gathering for the same reason prediction is
— a student who comes every Sunday and has never been to a Friday has missed nothing, and the pooled
version phoned their family about it. A ministry with one gathering gets that page straight away.

The counts are the counts. Nothing says which way they are going or what is usual, because a youth
group is twenty-five people and three of them away with a cold would read as a trend. The bars start
at nought, and on the gathering's page each opens its own event. **Export attendance** sits beside
them, already set to that gathering, because that is where somebody goes looking for the spreadsheet
of it. An event's own page has it too, as **Export past dates**, beside **Export this date** for the
one register. What a one-off event drew is on Events.

A **new face** is somebody whose first check-in ever, at anything, was in the last eight weeks. It is
filed under the gathering they walked into, so a Friday regular who turns up on a Sunday is not new.
It used to be seven days and a setting, which for a weekly gathering means its last meeting, and every
row said nobody was new. A gathering's own first night is left out while it is mostly people Tally has
never seen: everybody in a Sunday school that opened that morning is new, and thirty names is a
register.

Nobody can miss a gathering that is not being held. One that has not met for six weeks (or twice its
usual gap, if it meets seldom) leaves the cards for **Not meeting now** under Everything else, asks for
no calls, and keeps its page, its bars and its export. Its regulars are asked about only if another
gathering has met often enough since to have seen them and none has. A summer break is not that: for
up to sixteen weeks, while a next date is on the calendar, the people who were coming are left alone.

**Everything else** is one quiet link under the cards, to a page of its own: people new at a one-off,
gatherings that have stopped, people met once on a retreat, the count of profiles with no contact
(which opens that list on Students), and **Not coming to anything**, which is everybody no gathering has seen lately,
newest first. That one is a call list, so it holds the last six months and shows ten until asked for the rest. A church that brings years of
records along has met hundreds of people who left; those are one line under the list that opens to
their names and dates, with an export of their own.

A miss needs somebody to have been expecting them. The roster is every student in the ministry, not a
promise that each of them attends everything, so "missing" means *was a regular here and stopped*:
they cleared the check-in screen's own Recent bar as of their last visit — `predictiveMinAttended` of
the last `predictiveOfLastN` nights of this gathering — and have since missed `miaConsecutiveMisses`
in a row. The MIA list is exactly the people who fell off a gathering's Recent list. "Missed last
time" is the same rule one or two nights earlier, so nobody is on both lists, and it is quieter on
purpose: one missed Friday is usually a cold. A row on the call list also says when another gathering
has seen them since, because "stopped Fridays, still comes on Sundays" is a different phone call.

Somebody who used to come and has since been at nothing keeps their place under no gathering — the
window holds no sighting to name one from — but only if Tally has checked them in at some point. The
roster is the ministry's Planning Center directory, and a young person who has never come to youth
group is not missing from it: nobody has met them.

The people no gathering's page can speak for sit under the list of gatherings: the ones just
described, first-timers met at a one-off, and anybody met at one and not seen at a gathering since —
the friend brought along on the bus, invisible in every other view.

**The Students screen** is where somebody goes to find one child, usually for the parent's number, or
to work through a list. It opens on **Coming lately**: everybody seen at anything in the last eight
weeks, a grade at a time, in the tiles the check-in screen uses. A church that brings its records
along has several times as many names as it has children in the building, and all of them, A to Z, was
a list to scroll past. **Everyone** is the next tab. **Birthdays** has whoever has one today or within a week either way, by day rather
than by grade, because a ministry usually finds out three weeks late. **Missing info** is the last, for the children
with no adult to call or no birthday, and it is the only list that says so: on all of them, "No
birthday" was the most common word on the screen and the allergy was somewhere behind it. The search
box finds anybody from any tab, inactive or not. Visitors, inactive students and the export are
behind the three dots; edits still on their way to the church directory show in the header, and only
while there are some. A tab's number is always the number of names it will show.

**Journey 5b — the part that happens in a spreadsheet.** Journey 5 ends with twenty-two students who
have missed three in a row and four leaders to split them between, and Tally stores no assignment on
purpose — an ownership schema is one more thing that goes stale. What actually happens next is that
somebody builds a spreadsheet so they can write down who is calling and what happened. So the
follow-up lists export as CSV with `assigned_to`, `contacted_on` and `outcome` already there and
empty. The clipboard copy beside it stays exactly as it was: that one is plain text because it is
going into a group chat, and the two have different destinations rather than one being better.

The same seam serves three other jobs Tally deliberately has no screen for — the roster as a list to
mail-merge from, one gathering's register handed to somebody who was not there, and the
students × dates grid a Sunday School teacher has kept on paper since before the app existed. None of them becomes a
report inside Tally. The dashboard is a call list, and a file that opens in Numbers is how the app
stops rather than how it grows.

Every export is the rows that are on screen, under the filters that are applied, which is why the
control lives on the list rather than in a Reports tab. Two things it will not do quietly: a roster
read that landed with one backend down is confirmed before it is exported and then annotated — a
`-partial` filename and a `source_read_at` on every row, because a stale file looks exactly like a
complete one once it has been emailed — and a gathering whose register the reader may not see is left
out of the grid as an absent column with a count saying so, never a column of zeros claiming forty
children missed something nobody was allowed to look at. What the files hold, and the four things
they refuse to, is [the minors' data note](minors-data.md#what-the-csv-exports-contain).

**Journey 6 — the calendar.** The Events tab is read from where the leader is standing. Today is the
hero: whatever is on, with its icon and the sentence describing it. Under it the next seven days as
rows, then everything further ahead the recurrence rules describe. Under that, every gathering
already held — newest first, paging back into the ministry's whole history as somebody scrolls, each
row carrying how many students were checked in. That last part is what somebody came for: they are
looking for the Friday they missed, and "22 checked in" is how they recognise it. A short tail of the
same list hangs off the check-in chooser too, because taking the register after the fact is a
counselor's job and the Events tab is core-team only.

**Journey 7 — undoing a night, and ending a gathering.** Cancelling is what the event page leads
with, because it is reversible and it keeps the attendance every derived screen is built from. Two
things it cannot fix live at the foot of the page. A night recorded by mistake — the wrong Friday, a
duplicate, a test event with eleven students in it — can be deleted along with its check-ins, which
is the one operation in Tally that genuinely destroys history. And a gathering that has stopped
happening can be ended outright: every night in the repeat, past and future, in one act. There is no
other way to stop a recurrence rule, because the calendar ahead is computed from the chain's own
instances rather than written down, so removing the last of them is what turns the schedule off.
Both ask for a phrase to be typed rather than a second tap — one word for a single night, the
gathering's own name for the whole repeat, which cannot be typed without naming which of the
ministry's gatherings is about to stop existing. The dialog says what it is about to remove, counted
by the server through the same code that would do the removing.

**Journey 7½ — the Saturday that is still Friday Fellowship.** The Christmas party, a makeup
night after a snowed-out week, the nursery opening for the Christmas Eve service: nights a
gathering holds that its schedule did not produce. **＋ Add an extra date** on any of a gathering's
nights opens the editor pre-filled from it, with no Type and no Repeats, and the night it writes is
part of the gathering — its access list, its labels, its regulars, its history — while the
schedule ahead stays exactly where it was. Editing a night of the gathering carries forward, which
is why this could not be done by moving next Friday. Skipping an extra date is never a miss and
never costs a regular their place on Regulars; coming to one counts as being seen. It is tagged
*Extra date* wherever it is listed, drawn but not averaged on the trend, and a one-off whose title
names a gathering is offered the same thing. See
[the proposal](proposals/extra-nights.md) and [the walkthrough](walkthrough/extra-dates/README.md).

**Journey 8 — five gatherings a week, and only one of them yours.** A ministry running Friday
Fellowship, Sunday School, a Wednesday small group and a retreat gives its nursery volunteers a
chooser carrying four gatherings they will never stand at. So people are in **groups**, each with a
role there, and a group is on the gatherings it works: **Who has access**, on the gathering's own
page. Church-wide is a group that is on all of them. Every journey this makes, one by one, is in
[cujs.md](cujs.md), and [photographed](walkthrough/cujs/README.md).

The problem is clutter, not secrecy, and everything follows from taking that seriously. A gathering
you are not on is **demoted, never hidden** — it drops below a divider into a collapsed *Not yours*
section, with a lock and the name of somebody who can add you. A volunteer at a door at 6:59pm who
opens Tally and sees an empty screen does not conclude "I have not been added to this"; they conclude
the app is broken, and then they find something else to file forty check-ins against. When nothing
today is theirs the section opens by itself and the heading reads *Nothing you're on today* rather
than *Nothing on today* — the difference between an app that is empty and one that is refusing.

Adding somebody is open to any counselor or leader on the gathering, which is the case that matters
most: Priya is on Friday Fellowship, a new volunteer turns up at the door beside her, and she adds
them from the gathering's name at the top of the roster, without going to find an admin. Handing out
access you already hold is not an escalation. Changing what somebody is, removing them, and adding a
whole group are a leader's.

A gathering with nothing added is for Church-wide and admins. There is no "open to everybody" to turn
on or off, because it was a second answer to the same question: the group everybody is in says it.
Making a gathering asks which groups it is for, and a leader who is not Church-wide has to put one of
their own on it, or they would be locked out of what they had just made.

What closes is *working* the gathering: check-in, undo, RSVPs, the register, editing. What stays open
is that it exists, what it is called and when it is on. Insights is where this stops being cosmetic
for a leader — its numbers come from registers, so a gathering you are not on cannot appear in
them, and the screen names what it left out rather than quietly showing a shorter MIA list that reads
as good news.

**Asking to be added, which is deliberately not a request queue.** A counselor looking at a
gathering they are not on sees who can add them — full names, whoever opened Tally today first,
and an admin unconditionally, because the person the list names may have been on leave since June.
Under those names is one button. Pressing it puts their name on the Add list, and the sentence
afterwards says so and says what to do with their feet: the people named will see it under
**Who has access** when they open that roster, and if they are not here, go and find them. Nothing is
notified, nothing waits on it, and nobody is obliged to answer — the words never say "request" or
"pending", because a status is a promise this design does not make.

On the other side it is one dot. While somebody is asking, the gathering's name on the roster
carries an eight-pixel mark, and so does **Who has access** in the menu behind it; the sheet that opens
leads with the ask and its two verbs, Add and Clear. The dot has no target of its own and cannot push a roster row under a descending thumb,
which is what ruled out every louder version. Clearing *marks* rather than deletes, so the asker's
own screen can say "Miriam cleared this at 7:01 — ask her in person": without that they cannot tell
being answered from being unread, and press again next week instead of walking over. Asks live a
week.

If nobody looks, the counselor walks over exactly as they do today and the ask has cost nothing.
That is the point of it: on most Friday evenings the real path is still saying "can you add me" out
loud, and the ask only makes the last step one tap instead of a search.

A lock is a scope, not a substitute for membership. Removing somebody from Tally altogether is
still deactivating them on the Team screen.

---

## Where the people come from

Planning Center People is the system of record for *people*: names, grades, contact and
medical notes originate there, are read on demand, and are stored nowhere in Tally.

*Membership* is Tally's own — both of them. Who is a student is a document in `students/`,
put there from **Students → Add from Planning Center**; who may sign in is an invitation written on
the **Team** screen, plus the addresses in `TALLY_ADMIN_EMAILS`. Both used to be Planning
Center Lists, which cannot express either: a List is generated from filter rules, so "these
forty-three teenagers" is only sayable by inventing a custom field on every person in the church.

An invitation comes through one of two doors, because the thing being invited is a *person* and what
Tally can check is an *account*. **By address**, when the inviter knows which one they will use —
the church's Workspace address, usually. **By link**, when they do not, which is the ordinary case
for a volunteer whose Google account is a personal Gmail they have never spelled out loud: Tally
mints a single-use link, good for a fortnight, that the inviter sends — or holds up as a QR, good
for ten minutes, for the person standing beside them. The screen it opens names the account before it spends anything: a phone's
default Google account is not always the one its owner meant, and a link that granted silently would
turn a refusal fixed in ten seconds into a wrong identity only an admin can undo. A link opens only
while whoever made it is on the team, so suspending somebody stops the ones they sent; restoring them
brings those back, and an admin who extends one takes it over. An unused invitation by address is the
same, and belongs to whoever sent it last.

Either door can say what the invitation is *for* — the groups or gatherings to put somebody in when
they arrive, and as what — so the Tuesday decision finishes on Tuesday rather than at 9:05 on Sunday with a volunteer
standing at a door. It is carried out at the one moment Tally can confirm it, and re-checked then:
somebody who has since come off a gathering cannot still be seeding people onto it. Where that
happens the invitation says so, and the skip waits on the Team screen as an outstanding item rather
than being discovered at a door.

**Leaders invite.** The line used to be admin-only, which meant a children's director who needed to
add one nineteen-year-old to the nursery had to be made an admin over everyone's access to a roster
of minors. Now a leader invites into the groups they lead, as anything up to Leader. Only an admin
invites an admin.

**Team opens on the groups.** Each group is a box with everybody in it, by role, and the events it is on,
because the question the screen is opened with is who is where. Beside the boxes is whoever is waiting on
somebody: people in no group, who can be placed from there, and people who were invited and have not
signed in. That column is not drawn when nobody is waiting. A name opens a card over the page, with their
roles, whether they can sign in, and their history behind a second press. *Everyone* is the same people as
one list, with when each was last here and, at the foot, the people who have left. *Invited* is every
invitation and what can be done with it. On a phone the boxes are one column, and the card comes up from
the bottom of the screen.

Team is its own route rather than the last card on Settings, which is where it lived until it was
the one thing on that page anybody came back to and the only one below a colour picker. Four rounds
of critique on the split-out screen are summarised in
[`docs/refinements.md`](refinements.md#the-team-screen--4-rounds), and the before/after is
[`docs/uxr/team-changes.json`](uxr/team-changes.json), built with `npm run uxr:team-walkthrough`.

Tally writes back only what the church asked for: by default it creates a Person for a quick-added
visitor and changes nothing else.

The church's *history* also lives in Planning Center — the Check-Ins kiosk was counting these
gatherings for years before Tally. **Events → Import** brings one Check-Ins event across whole:
every night anybody attended becomes a Tally gathering in one recurrence chain, everyone who
attended joins the roster, and every check-in becomes an attendance record, so the dashboard's
trends and the predictive roster reach back into the kiosk era. The Check-Ins API is read-only, so
the import cannot change anything upstream, and re-running it tops a chain up without overwriting
anything a leader has edited in Tally.

Planning Center is one *people backend*, not a hardwired dependency. Tally can also read people
from [Attendees (attendees32)](attendees32.md) — the same roles, through the same seam — and
both can be connected at once, with the roster merged across them and each student belonging to
exactly one.

Setup, configuration parameters, role mapping and troubleshooting live in
[Planning Center People integration](planning-center.md); the abstraction itself is in
[People backends](backends.md).

---

## The read-only role

A **viewer** opens Insights, Events and each event's register, Students and each student's page,
and the Team list — the screens a leader reads — and is offered no control that writes. Not a
check-in, not an undo, not an RSVP, not an edit, not an invitation, not adding somebody to a
gathering, not pairing a kiosk. The check-in roster draws for them as a register to read. CSV
exports stay, because an export changes nothing.

Two screens stay closed to a viewer, because of what is on them rather than what they do:
**Review**, the only screen that shows a parent's phone number, and **Settings**, the church's
integration config. For the same reason a viewer's student page leaves out the Planning Center
contact card, and the Team screen leaves out the pending invitations and the kiosks a person paired.

A viewer is locked out of a gathering the way a counselor is: unless they are Church-wide, they read
the ones their groups are on, or they were added to by name. A viewer is never offered as "somebody who can add you", because they cannot.

The role is off the ladder rather than a rung on it. It sees more than a counselor and does less,
so the code asks two different questions: `roleAtLeast` for what a person may *do*, where a viewer
ranks below counselor, and `seesAsRole` for which screens open. The rules rank the role below every
write, so a control a screen forgot to withhold is refused rather than obeyed.

