/**
 * A roster that holds still.
 *
 * The rule of the check-in screen is that a tap never moves another name. The
 * list keeps half of it by itself: a student's place depends on their name, so
 * going green changes nothing's position. The other half is who is *on* the
 * list. Three phones and a lobby kiosk can all be checking people in at once,
 * and every one of these puts a name in or takes one out:
 *
 *  - a visitor added at the door, or a child who is not a regular checked in on
 *    somebody else's phone, belongs on Regulars from then on;
 *  - a check-in undone while looking at Here is not here any more;
 *  - a toddler collected while looking at In room is not in the room.
 *
 * Each of those used to shuffle the rest of the list up or down by one, under
 * whichever thumb was already on its way to it. So once a list has been drawn,
 * it keeps the names it was drawn with, in the places it drew them, and each row
 * says what has become of its person. Somebody new goes on a short list of their
 * own under everything else.
 *
 * It is drawn afresh whenever a counselor asks for a list: a tab, the one
 * already open included, a search, a grade. That is the moment they are looking
 * for new names rather than aiming at one, and there is no other moment the app
 * can know that about, so there is deliberately no timer doing it for them.
 */
import { useMemo, useRef } from 'react';
import type { RosterView } from '@/features/roster/predictiveRoster';
import type { RosterEntry } from '@/types';

type Build = (memory: {
  kept: ReadonlySet<string>;
  held: ReadonlySet<string>;
}) => RosterView;

/** Which names a list was drawn with, and in what order. Ids only. */
export interface Drawn {
  key: string;
  entries: readonly string[];
  expected: readonly string[];
  late: readonly string[];
}

export interface SteadyList {
  roster: RosterView;
  /** The list, in the places it was first drawn. */
  entries: readonly RosterEntry[];
  /** The regulars a check-out gathering is still waiting for, likewise. */
  expected: readonly RosterEntry[];
  /** Whoever has joined either since, in the order they did. */
  late: readonly RosterEntry[];
}

const NOBODY: ReadonlySet<string> = new Set();
const NO_ENTRIES: readonly RosterEntry[] = [];

const idsOf = (entries: readonly RosterEntry[]) => entries.map((entry) => entry.student.id);

/** One draw, given what the last one left on screen. Pure, for the tests. */
export function drawList(build: Build, last: Drawn | null, key: string): [SteadyList, Drawn] {
  if (last === null || last.key !== key) {
    const roster = build({ kept: NOBODY, held: NOBODY });
    return [
      { roster, entries: roster.entries, expected: roster.expected, late: NO_ENTRIES },
      { key, entries: idsOf(roster.entries), expected: idsOf(roster.expected), late: [] },
    ];
  }

  const roster = build({
    kept: new Set([...last.entries, ...last.late]),
    held: new Set(last.expected),
  });
  const byId = new Map(
    [...roster.entries, ...roster.expected].map((entry) => [entry.student.id, entry]),
  );
  // Taking a name out is the one thing that would still close the gap, and the
  // only people it happens to have left the church's roster altogether.
  const drawn = (ids: readonly string[]) =>
    ids.flatMap((id) => {
      const entry = byId.get(id);
      return entry ? [entry] : [];
    });

  const seen = new Set([...last.entries, ...last.expected, ...last.late]);
  const late = [...last.late, ...[...byId.keys()].filter((id) => !seen.has(id))];

  return [
    {
      roster,
      entries: drawn(last.entries),
      expected: drawn(last.expected),
      late: drawn(late),
    },
    { ...last, late },
  ];
}

/**
 * `key` is the question the list answers: gathering, tab, search, grades, and
 * how many times it has been asked. `null` while the answer is still arriving,
 * when the list is redrawn as it comes and nothing is remembered, because a
 * list fixed before its register had landed would file everybody already here
 * as a late arrival.
 *
 * The memory is a ref read through the memo, for the reasons `CheckInPage`
 * gives for its pinned ids: holding it in state would build the roster twice
 * for every check-in.
 */
export function useSteadyList(build: Build | null, key: string | null): SteadyList | null {
  const memory = useRef<Drawn | null>(null);
  return useMemo(() => {
    if (!build) return null;
    const [list, drawn] = drawList(build, memory.current, key ?? '');
    memory.current = key === null ? null : drawn;
    return list;
  }, [build, key]);
}
