# Who may do what: the critical user journeys

The model, and every journey that follows from it. Each has a test with the same number in
[`e2e/cujs.spec.ts`](../e2e/cujs.spec.ts), and the same tests take the pictures in the
[walkthrough](walkthrough/cujs/README.md) (`npm run walkthrough:cujs`).

## The model

- There are three **roles**. A **Viewer** looks. A **Counselor** also takes attendance and can add
  people. A **Leader** also edits, and decides what other people are.
- A role is always held **somewhere**: in **Church-wide**, in a **group**, or on **one event by
  name**.
- **Church-wide** is on every event, always. A group is on the events a Leader adds it to.
- Somebody with more than one role at an event has the **highest**.
- **Admin** is separate. It is everything, everywhere, and is not a role in any group.
- An event with nothing added is for Church-wide and Admins. Everybody else sees its name and time,
  locked, and can ask to be added.
- Nobody gives out more than they hold in that place, and nobody changes their own role.

## The people in the tests

Two events are on today. **Nursery** has the Nursery team on it; **Friday Fellowship** has
Volunteers.

| | Viewer | Counselor | Leader |
| --- | --- | --- | --- |
| Church-wide | Ken | Ruth | Miriam |
| Nursery team (a group) | Vera | Noah | Nadia |
| Nursery, by name | Bea | Omar | Lena |

Dana is the Admin. Sam is a Counselor in Volunteers. Tess is on the team and in nothing.

## One role, in each place

| | Who | Nursery | Friday Fellowship | Makes events | Settings and Review |
| --- | --- | --- | --- | --- | --- |
| CUJ 1 | Church-wide Viewer | looks | looks | | |
| CUJ 2 | Church-wide Counselor | takes attendance | takes attendance | | |
| CUJ 3 | Church-wide Leader | leads | leads | yes | yes |
| CUJ 4 | Group Viewer | looks | locked | | |
| CUJ 5 | Group Counselor | takes attendance | locked | | |
| CUJ 6 | Group Leader | leads | locked | for a group they lead | |
| CUJ 7 | Viewer by name | looks | locked | | |
| CUJ 8 | Counselor by name | takes attendance | locked | | |
| CUJ 9 | Leader by name | leads | locked | | |
| CUJ 10 | Admin | leads | leads | yes | yes |
| CUJ 11 | In nothing | locked | locked | | |

Somebody who only leads one event by name does not make new ones: a new event needs a group on it
that they lead, or they would be locked out of what they had just made.

## Several roles at once

- **CUJ 12. The highest role wins.** All sixty-four combinations of none, Viewer, Counselor and
  Leader across Church-wide, a group and by name, each checked on an open roster that is never
  reloaded. A person's page on Team lists every role they hold and where.
- **CUJ 13. Two groups on one event.** All nine combinations.

## Groups

- **CUJ 14.** A Church-wide Leader makes a group, puts somebody in it, renames it and deletes it.
  Deleting takes it off its events and leaves everybody on the team.
- **CUJ 15.** A group's Leader looks after who is in it and what they are, can read the other
  groups, and can change none of them. Admin is not among the roles offered.
- **CUJ 16.** A role changed in a group changes on every event the group is on, at once, and being
  taken out closes an open roster.
- **CUJ 17.** Only an Admin makes an Admin, and never changes that about themselves.

## Who has access to an event

- **CUJ 18.** A Leader adds a group, and everybody in it is on. Taking it off takes them off.
  Church-wide cannot be taken off.
- **CUJ 19.** A Leader adds one person by name and picks their role, including somebody a group
  already put there who should be more than the group makes them.
- **CUJ 20.** A Counselor can add people, up to Counselor, and cannot change a role. All
  twenty-seven combinations of place, role held and role given are tried against the server.
- **CUJ 21.** Somebody locked out asks; somebody on the event adds them; it opens on their phone.
- **CUJ 22.** An event with nothing added opens for Church-wide and Admins, and nobody else.

## Making an event

- **CUJ 23.** A group's Leader makes one for a group they lead, which is ticked already, and may add
  others. They cannot leave all of theirs off.
- **CUJ 24.** A Church-wide Leader can make one with no groups. Everybody else sees it locked.

## Inviting

- **CUJ 25, 26, 27.** A link puts somebody new straight into a group, as Viewer, Counselor or
  Leader, with nobody having to add them afterwards.
- **CUJ 28.** An invitation cannot give a role, or a place, its sender does not have.

## Everything else

- **CUJ 29.** Ending somebody's access stops everything at once, whatever they are in. Restoring it
  gives back exactly what they had.
- **CUJ 30.** Settings and Review are for Church-wide Leaders and Admins. Insights counts the events
  each person is on, and says which it has left out.

## The kiosk

`e2e/kiosk-permissions.spec.ts` checks these. A kiosk belongs to the church, not to whoever paired
it, so nothing about a person or a group should ever stop one.

- **CUJ 31.** Permissions go wrong and every kiosk is refused. For the day break glass is on it takes
  check-ins and pickups anyway, and every Admin is told on every page until they say they have seen it.
- It takes arrivals and pickups whoever paired it: an Admin, a Church-wide Leader, or a Counselor in a
  group or by name.
- It works at an event its pairer is locked out of, and at one with nothing added.
- It carries on when its pairer is demoted, taken out of every group or has their access ended, and
  when the groups on its event change.
- It keeps what it took offline and sends it when the internet is back.
- With break glass off, a refusal loses nothing: it stays paired, keeps its records, and an Admin is
  offered a button to turn break glass on.
- A kiosk an Admin has retired stays out, break glass or not.
