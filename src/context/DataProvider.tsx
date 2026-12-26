import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useTranslations } from 'use-intl';
import { subscribeEventSeries, subscribeEvents, subscribeSettings } from '@/services/events';
import { subscribeEventAccess } from '@/services/eventAccess';
import { subscribeGroups } from '@/services/groups';
import { subscribeStudents } from '@/services/students';
import { cachedRoster, fetchRoster, mergeRoster, rememberRosterPerson } from '@/services/roster';
import type { RosterBackendStatus } from '@/services/functions';
import { ROSTER_DEADLINES_MS, ROSTER_RETRY_GAPS_MS } from '@/lib/rosterLadder';
import { applyPendingEdits } from '@/features/roster/pendingEdits';
import { reuseRows } from '@/features/roster/reuseRows';
import { useDrainPokes } from '@/features/roster/useDrainPokes';
import { subscribeUpstreamEdits } from '@/services/upstreamEdits';
import { fromRosterPerson } from '@/services/converters';
import { useNow } from '@/hooks/useNow';
import { calendarSignature, projectEvents } from '@/lib/eventProjection';
import { highestRoleIn, meets, NOWHERE, placesOn, type PlaceRole } from '@/lib/eventAccess';
import { chainKey } from '@/lib/materialize';
import { accessChanged, endSessionMemory } from '@/lib/sessionMemory';
import { pcoErrorReport } from '@/lib/pcoErrors';
import { isServerText } from '@/lib/serverCodes';
import { useServerText } from '@/hooks/useServerText';
import { useAuth } from '@/context/authContext';
import {
  DEFAULT_SETTINGS,
  type AppSettings,
  type EventAccess,
  type Group,
  type EventSeries,
  type PcoErrorReport,
  type PcoRosterPerson,
  type Student,
  type TallyEvent,
  type UpstreamEdit,
} from '@/types';
import {
  DataContext,
  type DataContextValue,
  type DataStream,
  type StreamErrors,
} from '@/context/dataContext';

/**
 * How much event history to keep in memory for prediction and the dashboard.
 *
 * A year, because that is what the roster's own rule already says: nothing older
 * than `PARTICIPATION_MAX_AGE_DAYS` counts as participation, and holding less
 * than that made the loader — rather than the rule — the thing deciding who
 * belongs to a gathering. The gap showed on any chain that does not meet weekly.
 * "Has been here before" reads the last `PARTICIPATION_WINDOW` instances of the
 * chain out of this list, and twelve fortnightly gatherings are 168 days while
 * twelve monthly ones are the whole year; both were silently cut down to
 * whatever happened to fall inside four months.
 *
 * The cost is counted in gatherings, not in students: four chains a week is a
 * couple of hundred small documents, and the per-minute re-projection over them
 * is already collapsed by `calendarSignature` on every tick that moves nothing.
 *
 * Anything older is still reachable — the Events tab pages the whole past with a
 * cursor, and `useEvent` resolves a single night by id — so this bounds what is
 * held live, not what can be opened.
 */
export const EVENT_WINDOW_DAYS = 365;

/**
 * Every stream this provider opens, in the order a banner names them.
 *
 * Fixed rather than derived from whatever order the failures happened to
 * arrive in, so that two streams refused by one rules change produce one
 * sentence rather than two different sentences depending on which listener the
 * network answered first.
 */
const STREAMS: readonly DataStream[] = ['students', 'events', 'series', 'settings', 'access', 'groups'];

/**
 * No edits in flight, as one array rather than a new one each time.
 *
 * It is what a counselor always has and a leader nearly always does, and the
 * effect that says so runs after the first render. A fresh `[]` there is a
 * state change: the roster was merged again and the whole context republished,
 * at the slowest moment the app has, to say nothing.
 */
const NO_EDITS: UpstreamEdit[] = [];

/**
 * How often the roster is re-read while the app is open.
 *
 * This is not the cache — that lives on the server and is measured in seconds.
 * This is "a counselor has had Tally open on the check-in screen for an hour and
 * somebody was added to Planning Center in the meantime".
 */
const ROSTER_REFRESH_MS = 10 * 60 * 1000;

/**
 * How recently the roster must have been read for coming back to the tab to
 * leave it alone.
 *
 * The visibility resync below is for a phone that has been in a pocket, not for
 * a counselor who flicked to their texts and back. Without a floor, every such
 * flick spent a Planning Center round-trip — and, because a read in flight is
 * what the insights screen waits on, blanked every tile on that screen on the
 * way out and filled it back in on the way home.
 */
const ROSTER_RESYNC_AFTER_MS = 60 * 1000;

/**
 * A cheap identity for a roster, so an unchanged one can be dropped.
 *
 * The provider paints from this device's saved copy immediately and then reads
 * Planning Center, which almost always returns exactly the same people. Setting
 * state anyway re-renders every screen and re-sorts the list a second or two
 * after it appeared — visible as a flicker, and worse than that on a slow
 * device: a counselor's thumb is already moving toward a row when it is
 * replaced, and Playwright sees the same thing as "element was detached from
 * the DOM".
 *
 * Every field the roster renders has to be in here, and the bug this comment
 * now exists for is what happens to one that is not. `birthday` was missing:
 * saving a birthday from the badge wrote it to Planning Center, re-read the
 * roster, found a snapshot this function called identical, and kept the old
 * array — so the screen behind the panel still said "no birthday" until
 * somebody reloaded the page. A field worth drawing is a field worth comparing.
 */
/**
 * What separates one row from the next in a signature.
 *
 * Any character does, and that is why the mutants on it are disabled: two
 * rosters colliding on a different separator would need one student whose
 * eight fields spell out two students' sixteen, and a signature is a
 * fixed count of `|`-separated fields per row — so the count alone keeps them
 * apart whatever sits between them.
 */
// Stryker disable next-line StringLiteral: see above.
const ROW_SEPARATOR = '\n';

function rosterSignature(students: readonly Student[]): string {
  return (
    students
      .map(
        (s) =>
          `${s.id}|${s.firstName}|${s.lastName}|${s.grade}|${s.status}|${s.profileComplete}|${s.hasAllergies}|${s.birthday}|${s.gender}`,
      )
      .join(ROW_SEPARATOR)
  );
}

/** The people this device saved last time, or null when it holds nobody. */
function cachedStudents(): Student[] | null {
  return cachedRoster()?.students ?? null;
}

type ErrorTranslator = ReturnType<typeof useTranslations<'Errors'>>;
type ServerTranslator = ReturnType<typeof useServerText>;

/**
 * What to put in the banner, from whatever was thrown.
 *
 * The first branch is the one every other screen in the app already takes: a
 * callable that named its sentence with a `ServerCode` gets said in the
 * reader's language. This module used to skip it and pass the server's raw
 * English through, which made the roster banner the one place in Tally that
 * answers a Chinese reader in English — and it did it on exactly the failures
 * most worth reading, since `backend.unreachable.roster` is what a genuine
 * outage arrives as.
 *
 * Everything below that branch is for a failure that named nothing: a browser
 * that never reached a function, a `notConfigured` refusal that deliberately
 * carries deploy-time English, or a server older than the codes. Their
 * sentences stay this module's own, because the sentence a counselor needs
 * depends on which failure it was and the server cannot know it is answering a
 * roster read.
 */
function describeRosterError(
  t: ErrorTranslator,
  serverText: ServerTranslator,
  cause: unknown,
): string {
  if (isServerText((cause as { details?: unknown } | null)?.details)) {
    return serverText(cause, t('rosterUnreachable'));
  }
  // Stryker disable next-line StringLiteral: the fallback is only ever
  // compared against the codes below, and no string that is not one of them
  // reads differently from any other. Empty is what "no code at all" looks
  // like.
  const code = (cause as { code?: string })?.code ?? '';
  // The server's sentence already names which backend failed — "Planning
  // Center is rate-limiting us", "Could not reach Attendees to load the
  // roster" — which this side cannot know on its own.
  const said = (cause as { message?: string })?.message || null;
  if (code.includes('unauthenticated')) return t('sessionExpired');
  if (code.includes('permission-denied')) return t('accessNotActive');
  if (code.includes('resource-exhausted')) return said ?? t('rosterRateLimited');
  if (code.includes('failed-precondition')) return said ?? t('noPeopleBackend');
  if (code.includes('unavailable') && said) return said;
  return t('rosterUnreachable');
}

/**
 * The failure, in a form a screen can both state and forward.
 *
 * `message` is this module's sentence rather than the callable's, because the
 * sentence a counselor needs depends on which failure it was and the server
 * cannot know that it is answering a roster read. The developer-facing message
 * is not lost — `pcoErrorReport` keeps it, and the details panel shows it under
 * "Underlying error".
 */
function rosterErrorReport(
  t: ErrorTranslator,
  serverText: ServerTranslator,
  cause: unknown,
): PcoErrorReport {
  return {
    // Stryker disable next-line StringLiteral: `pcoErrorReport` uses this
    // fallback for `message` and nothing else, and `message` is overwritten on
    // the very next line. It is here so the call reads honestly on its own.
    ...pcoErrorReport(cause, t('rosterUnreachable')),
    message: describeRosterError(t, serverText, cause),
  };
}

/**
 * A cheap identity for the per-backend report, mirroring `rosterSignature`:
 * only what a screen would draw. `fetchedAt` is deliberately absent — every
 * fresh read restamps it, and restamping is not a change worth re-rendering
 * every consumer of the context for.
 */
function backendReportSignature(entries: readonly RosterBackendStatus[]): string {
  return (
    entries
      // Stryker disable next-line StringLiteral: the fallback stands in for "no
      // error", and every line uses the same one — so two reports differ here
      // exactly when their errors differ, whatever the stand-in says.
      .map((e) => `${e.backendId}|${e.ok}|${e.error ?? ''}|${e.people}|${e.unresolved}|${e.missing}`)
      .join(ROW_SEPARATOR)
  );
}

export function DataProvider({ children }: { children: ReactNode }) {
  const tErrors = useTranslations('Errors');
  /** For a failure the server named; see `describeRosterError`. */
  const tServer = useServerText();
  const { profile, can } = useAuth();
  /*
   * The rules refuse `upstreamEdits` to a counselor, so the listener is not
   * opened for one. Not a permission check standing in for the rules — those
   * are the fence — but the difference between a screen that never asks and one
   * that asks, is refused, and has to decide what to do about it.
   */
  const canReadEdits = can('core');
  // Stryker disable next-line ArrayDeclaration: these are merged over the
  // roster by `mergeRoster`, which reads an id off every entry — so anything
  // in here that is not a student document is dropped before a screen sees it,
  // and an empty list is the only thing that says "Firestore has not answered".
  const [documents, setDocuments] = useState<Student[]>([]);
  const [storedEvents, setStoredEvents] = useState<TallyEvent[]>([]);
  const [series, setSeries] = useState<EventSeries[]>([]);
  const [settings, setSettings] = useState<AppSettings>(DEFAULT_SETTINGS);

  // Seeded from this device so a cold start on bad signal draws names
  // immediately rather than an empty roster with a spinner over it. Read once:
  // it is a few hundred people parsed out of `localStorage` and converted, on
  // the main thread, before the first name is drawn.
  const [saved] = useState(cachedStudents);
  const [roster, setRoster] = useState<Student[]>(() => saved ?? []);
  const [rosterLoading, setRosterLoading] = useState(true);
  const [rosterSettled, setRosterSettled] = useState(false);
  /**
   * Whatever the last roster read threw, held raw rather than as a sentence.
   *
   * Wrapped in an object deliberately. A thrown value that happens to be a
   * function would otherwise be taken by `useState` for a state updater and
   * *run* — the one shape of failure this must not turn into a second failure.
   *
   * It is the cause rather than the finished sentence because the sentence
   * depends on the reader's language, and the reader can change language while
   * the banner is up. Translating at derivation is also what lets the read
   * itself capture no translator at all — see the ladder's empty dependency
   * lists below, and what having `tErrors` in them used to cost.
   */
  const [rosterCause, setRosterCause] = useState<{ cause: unknown } | null>(null);
  const [rosterOffline, setRosterOffline] = useState(saved !== null);
  const [rosterFetchedAt, setRosterFetchedAt] = useState<Date | null>(null);
  const [rosterBackends, setRosterBackends] = useState<RosterBackendStatus[]>([]);

  /**
   * The failure a screen shows, written out of the cause above.
   *
   * Derived rather than stored for the same reason `streamErrors` is: a
   * counselor who switches language while the roster banner is up has to see
   * the banner switch with it. Reading the translator out of a ref at failure
   * time would strand a live banner in the old language for as long as the
   * ladder's next attempt is away, and the last rung of the ladder is up to ten
   * minutes from the one before it.
   */
  const rosterError = useMemo(
    () => (rosterCause === null ? null : rosterErrorReport(tErrors, tServer, rosterCause.cause)),
    [rosterCause, tErrors, tServer],
  );

  const [access, setAccess] = useState<Map<string, EventAccess>>(() => new Map());
  const [groups, setGroups] = useState<Map<string, Group>>(() => new Map());

  const [ready, setReady] = useState<Record<DataStream, boolean>>({
    students: false,
    events: false,
    series: false,
    settings: false,
    access: false,
    groups: false,
  });
  /**
   * Which reads are broken, rather than only that something is — and *why*,
   * in the words Firestore used, rather than in a sentence already written.
   *
   * It was a single string, written in one place and cleared in none — so a
   * stream that failed once and recovered kept its red bar until the tab was
   * closed, which is how a banner stops being read. Keyed by stream, a failure
   * can be taken down by the thing that caused it, and a screen can ask about
   * its own read instead of inheriting a sentence about somebody else's.
   *
   * What is stored is `cause.message` and not the finished sentence, so that
   * the effect that opens the five listeners needs no translator and can
   * therefore depend on nothing. Holding the sentence meant holding `tErrors`,
   * and holding `tErrors` meant that one tap on the language switcher closed
   * all five Firestore listeners, opened five more and spent a second full
   * Planning Center read. A banner already up would have survived that — the
   * resubscribe raises the same refusal again, and the sentence came back in
   * the language just chosen — but a stream that was serving until a rules
   * change mid-session would flicker on the way through. The sentence is built
   * again below, from this, every time the language moves.
   */
  const [streamFailures, setStreamFailures] = useState<Partial<Record<DataStream, string>>>({});

  useEffect(() => {
    const markReady = (key: DataStream) =>
      setReady((current) => (current[key] ? current : { ...current, [key]: true }));

    /**
     * A snapshot arrived: the stream is ready, and whatever it last said is
     * over.
     *
     * Firestore's own error handler is terminal — the listener is gone — so in
     * practice this clears a failure the SDK recovered from on its own, or one
     * a re-subscription answered. The point is that it *can* be cleared: a
     * banner that outlives the fault teaches people to ignore the next one.
     */
    const land = (label: DataStream) => {
      markReady(label);
      setStreamFailures((current) => {
        if (current[label] === undefined) return current;
        const next = { ...current };
        delete next[label];
        return next;
      });
    };

    const fail = (label: DataStream) => (cause: Error) => {
      // The same guard the sentence used to carry, one step earlier: Firestore
      // re-reports an identical refusal, and republishing it re-renders every
      // screen reading `useData` for a banner that already says this.
      setStreamFailures((current) =>
        current[label] === cause.message ? current : { ...current, [label]: cause.message },
      );
      // Still mark ready — a permanently blocked stream must not wedge the app
      // behind a spinner forever. What that costs is every screen's empty state
      // painted over a hole, which is what `streamErrors` is for.
      markReady(label);
    };

    const unsubscribers = [
      subscribeStudents((next) => {
        setDocuments(next);
        land('students');
      }, fail('students')),

      subscribeEvents(
        (next) => {
          setStoredEvents(next);
          land('events');
        },
        { sinceDaysAgo: EVENT_WINDOW_DAYS },
        fail('events'),
      ),

      subscribeEventSeries((next) => {
        setSeries(next);
        land('series');
      }, fail('series')),

      subscribeSettings((next) => {
        setSettings(next);
        land('settings');
      }, fail('settings')),

      subscribeEventAccess((next) => {
        setAccess(next);
        land('access');
      }, fail('access')),

      subscribeGroups((next) => {
        setGroups(
          new Map([...next].sort(([, a], [, b]) => a.name.localeCompare(b.name))),
        );
        land('groups');
      }, fail('groups')),
    ];

    return () => unsubscribers.forEach((unsubscribe) => unsubscribe());
  },
  /*
   * Empty on purpose, and the emptiness is the fix rather than an accident of
   * it. This effect opens five Firestore listeners; anything in this list is a
   * thing that can close all five and open five more. `tErrors` was in it, so
   * one tap on the language switcher did exactly that — and re-read the whole
   * Planning Center roster on the way, because rebuilding `readRoster` rebuilds
   * `refreshRoster` and re-runs the mount effect below. Nothing in the body
   * reads a value that changes any more: the failures are stored raw and said
   * in the reader's language further down.
   */
  // Stryker disable next-line ArrayDeclaration: the only edit there is to make
  // to an empty list is to put a constant in it, and a constant list never
  // differs from itself between renders — so the mutant opens the listeners
  // exactly once, as this does, and no test can tell them apart.
  []);

  /**
   * Which streams are broken, said in the reader's language.
   *
   * Derived rather than stored, so that a counselor who switches language while
   * a banner is up sees the banner switch with it. The alternative — keeping
   * the translator in a ref and reading it at failure time — leaves a live
   * banner stranded in the old language until the stream fails again, and
   * Firestore's error handler is terminal, so "again" can be never.
   *
   * Built over `STREAMS` rather than over the keys that happen to be present,
   * for the reason `STREAMS` exists: two streams refused by one rules change
   * must read the same way round every time.
   */
  const streamErrors = useMemo<StreamErrors>(() => {
    const sentences: StreamErrors = {};
    for (const label of STREAMS) {
      const reason = streamFailures[label];
      if (reason === undefined) continue;
      const said = tErrors('couldNotLoadStream', { stream: label, reason });
      /*
       * One more sentence, once, for the one stream whose failure looks like
       * nothing: `canWork` fails open when this collection cannot be read, so
       * every gathering draws as the reader's and the first sign is a refused
       * check-in. The sentence promises only what happens next — a leader can
       * add them — and not an explanation nothing delivers. Not said to an
       * admin, who passes every gathering and can be refused none.
       */
      sentences[label] =
        label === 'access' && !can('admin') ? `${said} ${tErrors('accessStreamHint')}` : said;
    }
    return sentences;
  }, [streamFailures, tErrors, can]);

  /**
   * The aggregate sentence, for the banner that has always shown one.
   *
   * Identical to what the old single string produced in the only case anybody
   * has seen — one refused stream, one sentence. Several are joined rather than
   * the newest silently replacing the rest, because a rules change that shuts a
   * role out shuts it out of three collections at once and the other two
   * failures were being thrown away.
   */
  const error = useMemo(() => {
    const sentences = STREAMS.map((label) => streamErrors[label]).filter(
      (sentence): sentence is string => sentence !== undefined,
    );
    return sentences.length > 0 ? sentences.join(' · ') : null;
  }, [streamErrors]);

  /* ---- The roster -------------------------------------------------------- */

  const inFlight = useRef(false);
  /**
   * A refresh asked for while another was running.
   *
   * Collapsing concurrent reads is right — two screens mounting at once must
   * not become two Planning Center reads — but *dropping* the second one is
   * not, and the difference only became visible once the roster gained an
   * "add this student" button. The read already in flight was issued before
   * the student existed, so answering with it means the person who just
   * pressed Add watches nothing happen. One more read, after this one, is the
   * whole fix.
   */
  const pending = useRef<{ force: boolean } | null>(null);

  /**
   * When a *ladder* last finished, landed or exhausted, for the freshness floor
   * above.
   *
   * A failed read counts: Planning Center being unreachable is not a reason to
   * ask it again every time the tab regains focus. Only the visibility resync
   * consults this — the ten-minute interval and the "Try again" button both call
   * `refreshRoster` directly, because both are already deliberate about when.
   *
   * Stamped once per ladder rather than once per attempt, and that distinction
   * is the whole point of it: a ladder can be most of a minute long, so
   * stamping each rung means a counselor who picks the phone up mid-ladder
   * meets the sixty-second floor and gets no read at exactly the moment they
   * went looking for one.
   */
  const lastAttemptAt = useRef(0);

  /** The rung waiting to run, if a failed attempt scheduled one. */
  const retryTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  /**
   * Whether this provider is still on screen.
   *
   * `stopLadder` on unmount clears a rung that has already been scheduled. The
   * rung after a failed read is scheduled by that read's own `finally`, which
   * runs whenever Planning Center gets round to answering — provider or no
   * provider — and the same `finally` starts whatever was queued behind the
   * read. A sign-out mid-read was two more sweeps into a provider nobody
   * could see. So a read that lands has to ask whether anybody is still here.
   */
  const mounted = useRef(true);

  /**
   * Abandons a ladder that has not run out on its own.
   *
   * Called before every deliberate read and on unmount. A deliberate read is a
   * new ladder by definition — somebody pressed Try again, or the tab came
   * back, or the network did — and two ladders interleaving would be two reads
   * racing each other to set the same state.
   */
  const stopLadder = useCallback(() => {
    if (retryTimer.current === null) return;
    clearTimeout(retryTimer.current);
    retryTimer.current = null;
  }, []);

  /**
   * One attempt, and whatever follows from how it went.
   *
   * The ladder exists because there was nothing here at all: a failed roster
   * read used to set the banner and stop, and the next automatic attempt was
   * whenever the ten-minute interval next came round — up to ten minutes of red
   * banner over a check-in desk whose only real problem lasted three seconds.
   * Tally's outbound edit queue has had proper backoff all along
   * (`functions/src/upstreamEdits.ts`); the read every screen depends on had
   * none.
   *
   * Two rules about what a rung may do:
   *
   * **It never forces.** `force` skips the server's held answer *and* refuses
   * to join a read already in flight — "a forced read must not join a flight
   * that started before the caller asked" (`functions/src/pco/cache.ts`). That
   * is right for somebody pressing Try again and catastrophic for a ladder: the
   * attempt this one is following very likely left a read running server-side
   * after this browser stopped listening, and joining it is the entire reason
   * the next rung is nearly free. A forcing ladder would instead start three
   * fresh full reads against a backend already having a bad minute. So `force`
   * belongs to the attempt a human asked for and to nothing after it, however
   * that attempt went.
   *
   * **It does not wait for the banner.** The failure is published on the first
   * attempt, exactly as before, and the ladder runs underneath it — a volunteer
   * reading a short list has to know it is short before they conclude a student
   * is missing and quick-add a duplicate. What changed is that the banner now
   * leaves on its own when a rung lands.
   */
  const readRoster = useCallback(async (force: boolean, attempt: number): Promise<void> => {
    if (inFlight.current) {
      // `force` is sticky: a deliberate refresh must not be downgraded by an
      // incidental one that happened to arrive alongside it. Sticky *here* and
      // nowhere else — see the ladder's first rule.
      pending.current = { force: force || (pending.current?.force ?? false) };
      return;
    }
    inFlight.current = true;
    setRosterLoading(true);

    let failed = false;
    try {
      const snapshot = await fetchRoster(
        new Date(),
        force,
        // Stryker disable next-line ArrayDeclaration: an attempt past the end
        // of the ladder cannot happen — the rung that would schedule it is the
        // one that returns instead — and `fetchRoster` treats an undefined
        // deadline as the server's whole budget, which is the last rung anyway.
        ROSTER_DEADLINES_MS[attempt] ?? ROSTER_DEADLINES_MS[ROSTER_DEADLINES_MS.length - 1],
      );
      setRoster((current) =>
        rosterSignature(current) === rosterSignature(snapshot.students) ? current : snapshot.students,
      );
      /*
       * Compared by instant rather than by identity, for the same reason the
       * signature above compares people rather than arrays.
       *
       * `fetchRoster` builds a new `Date` on every call, so setting this
       * unconditionally published a new context value — and re-rendered every
       * screen reading `useData` — even when the server had answered out of its
       * own cache with the very same timestamp. It made the signature check
       * pointless: the roster was correctly recognised as unchanged and then
       * announced as changed anyway, one line later, for a relative time on the
       * settings screen.
       */
      setRosterFetchedAt((current) =>
        current?.getTime() === snapshot.fetchedAt?.getTime() ? current : snapshot.fetchedAt,
      );
      // Same churn guard again: most reads report the same backends saying the
      // same thing, and that is not worth a context publish.
      const reported = snapshot.perBackend ?? [];
      setRosterBackends((current) =>
        backendReportSignature(current) === backendReportSignature(reported) ? current : reported,
      );
      setRosterOffline(false);
      setRosterCause(null);
    } catch (cause) {
      // Deliberately not clearing `roster`: whatever is already on screen is
      // more useful than nothing, and `rosterOffline` says where it came from.
      failed = true;
      setRosterCause({ cause });
      setRosterOffline(true);
    } finally {
      inFlight.current = false;
      if (!mounted.current) {
        // Nothing may fire a read into an unmounted provider — not the rung
        // this failure would schedule, and not the refresh queued behind it.
        pending.current = null;
      } else {
        setRosterLoading(false);
        setRosterSettled(true);

        const queued = pending.current;
        pending.current = null;
        if (queued) {
          // A deliberate read arrived while this one was in the air. It is a
          // new ladder, not the next rung of this one — whoever asked for it
          // asked for a fresh start, and inheriting this attempt's rung would
          // hand them a shorter deadline than they would have got on their own.
          void readRoster(queued.force, 0);
        } else {
          const gap = failed ? ROSTER_RETRY_GAPS_MS[attempt] : undefined;
          if (gap === undefined) {
            // The ladder is over: it landed, or it ran out of rungs. Only now
            // is there an answer to "when did we last try".
            lastAttemptAt.current = Date.now();
          } else {
            retryTimer.current = setTimeout(() => {
              retryTimer.current = null;
              void readRoster(false, attempt + 1);
            }, gap);
          }
        }
      }
    }
  },
  /*
   * Empty on purpose. `tErrors` and `tServer` were in here to write the
   * failure's sentence, and that made this a new function on every language
   * change — which rebuilt `refreshRoster`, re-ran the mount effect below it,
   * and so spent a whole uncached Planning Center read on a tap that changed
   * nothing about who is on the roster. Nothing here says anything to anybody
   * now: the cause is held raw and said in `rosterError` above.
   */
  // Stryker disable next-line ArrayDeclaration: the only edit there is to make
  // to an empty list is to put a constant in it, and a constant list never
  // differs from itself between renders — so the mutant rebuilds this callback
  // exactly as often as this does, which is never, and no test can tell them
  // apart.
  []);

  /**
   * A read somebody or something deliberately asked for, and the start of a
   * ladder.
   *
   * Everything outside this module calls this one: the mount, the ten-minute
   * timer, the visibility resync, the network coming back, the "Try again"
   * button and a write that could not correct a row in place. Every one of them
   * means "start again from the top", so every one of them abandons whatever
   * rung was waiting.
   */
  const refreshRoster = useCallback(async (force = false) => {
    stopLadder();
    await readRoster(force, 0);
  },
  // Stryker disable next-line ArrayDeclaration: both are `useCallback`s over
  // values that do not change, so this list never differs from itself. Naming
  // them is what stops that being an accident the next edit silently relies on.
  [readRoster, stopLadder]);

  /**
   * The roster as last committed, for `applyRosterPerson` to look somebody up
   * in without the callback having to be rebuilt — and every consumer of the
   * context re-rendered — on every read that lands.
   */
  const held = useRef<Student[]>(roster);
  useEffect(() => {
    held.current = roster;
  }, [roster]);

  const applyRosterPerson = useCallback(
    (person?: PcoRosterPerson | null) => {
      if (!person || !held.current.some((student) => student.pcoPersonId === person.pcoPersonId)) {
        // Nothing here answers to them, so there is nothing to correct in
        // place. Not awaited: the caller has its confirmation already, and the
        // point of this whole path is that a write does not wait on a read.
        void refreshRoster(true);
        return;
      }

      const row = fromRosterPerson(person, new Date());
      setRoster((current) =>
        current.map((student) => (student.pcoPersonId === person.pcoPersonId ? row : student)),
      );
      // And on this device, so a reload does not paint the row as it was.
      rememberRosterPerson(person);
    },
    // Stryker disable next-line ArrayDeclaration: `refreshRoster` is a
    // `useCallback` over no state, so its identity never changes and an empty
    // list would behave the same. Naming it is what stops that being an
    // accident the next edit to it silently relies on.
    [refreshRoster],
  );

  useEffect(() => {
    // Here and not only in the ref's initialiser: StrictMode runs the cleanup
    // below once and then this effect again, on the same ref.
    mounted.current = true;
    void refreshRoster();

    const timer = setInterval(() => void refreshRoster(), ROSTER_REFRESH_MS);

    // Coming back to a phone that has been in a pocket is the moment the roster
    // is most likely to be stale and most likely to matter.
    const resync = () => {
      if (document.visibilityState !== 'visible') return;
      if (Date.now() - lastAttemptAt.current < ROSTER_RESYNC_AFTER_MS) return;
      void refreshRoster();
    };
    document.addEventListener('visibilitychange', resync);

    /*
     * The most common real shape of a failed roster read is not an outage but a
     * router, and the browser knows the moment that is over. The kiosk has
     * listened for this all along to replay its write queue; the app the
     * volunteers actually hold listened for nothing, so wifi dropping and
     * coming back changed nothing until the next ten-minute tick.
     *
     * No freshness floor on this one, unlike the resync above: `online` fires
     * on a transition rather than on a glance, and the transition is exactly
     * the news worth spending a read on.
     */
    const online = () => void refreshRoster();
    window.addEventListener('online', online);

    return () => {
      clearInterval(timer);
      document.removeEventListener('visibilitychange', resync);
      window.removeEventListener('online', online);
      // Nothing may fire a read into an unmounted provider: the rung already
      // waiting is cleared here, and the one a read still out would schedule
      // is refused by the flag.
      mounted.current = false;
      stopLadder();
    };
  },
  // Stryker disable next-line ArrayDeclaration: both are `useCallback`s whose
  // identity never changes, so an empty list would behave the same. Naming
  // them is what stops that being an accident the next edit silently relies
  // on.
  [refreshRoster, stopLadder]);

  /* ---- Profile edits on their way upstream ------------------------------- */

  /*
   * A live stream, unlike the roster beside it, because this is the one thing
   * on these screens that changes without anybody on this device doing
   * anything: a job queued on a phone in a corridor lands from a server, and
   * the laptop watching the same student has to stop saying "sending".
   *
   * Small by construction — everything in flight, plus failures nobody has
   * resolved, plus a couple of minutes of freshly-landed ones. A ministry that
   * has never had a failure holds a handful of documents. It is also core-team
   * only at the rules, so a counselor's listener is never opened at all.
   */
  const [upstreamEdits, setUpstreamEdits] = useState<UpstreamEdit[]>(NO_EDITS);

  useEffect(() => {
    if (!canReadEdits) {
      setUpstreamEdits(NO_EDITS);
      return;
    }
    return subscribeUpstreamEdits(
      (next) => setUpstreamEdits(next.length === 0 ? NO_EDITS : next),
      () => {
        // Deliberately quiet. The queue is an aid to somebody already editing;
        // a listener the rules refuse must not put an error banner in front of a
        // leader who was doing something else entirely.
        setUpstreamEdits(NO_EDITS);
      },
    );
  }, [canReadEdits]);

  /*
   * A tab that is showing a backed-off retry owns asking for it when it comes
   * due. See `useDrainPokes` — it is what lets the sweep run every five
   * minutes without a rate-limited edit sitting for five.
   */
  useDrainPokes(upstreamEdits);

  /**
   * The merged roster as last published, so an unchanged row can be handed back
   * as the object it already was. See `reuseRows`.
   *
   * A ref mutated inside a `useMemo`, exactly as `lastCalendar` is below — the
   * same shape for the same reason, which is that "what did this produce last
   * time" is not state anything renders and putting it in `useState` would set
   * state during a render.
   */
  const lastRoster = useRef<readonly Student[] | null>(null);

  /*
   * The overlay is applied *after* the merge, so identity is settled before
   * anything is painted over it: `mergeRoster` decides which document and which
   * backend row are the same person, and only then does a job get to say what
   * somebody is in the middle of changing about them.
   *
   * The reuse pass sits between the two, and it is there because a check-in
   * writes a student document: Firestore echoes the whole collection back, the
   * merge spreads `{ ...target, ... }` over every row that has a document of
   * its own — nearly all of them, in a ministry a year in — and `StudentRow`'s
   * `sameEntry` guard, whose first clause is `a.student === b.student`, then
   * fails for all five hundred rows. One tap cost 82.76 ms of re-rendering
   * instead of 8.69 ms, on the phones counselors actually hold at the door.
   *
   * Only the merge output is reconciled, and `documents` deliberately is not:
   * the merge builds a fresh object for every document it merges anyway, so
   * reusing the raw documents upstream of it would buy nothing the pass below
   * does not already buy. `applyPendingEdits` needs nothing either — it returns
   * its input array by reference when no edit is in flight, and when one is,
   * `if (!edit) return student` leaves every other row's identity alone.
   */
  const merged = useMemo(() => {
    const rows = reuseRows(lastRoster.current, mergeRoster(roster, documents));
    lastRoster.current = rows;
    return rows;
  }, [roster, documents]);

  /*
   * On its own, because one queued edit is several snapshots — queued, sending,
   * landed, swept — and none of them moves who is on the roster.
   * Merging and comparing five hundred rows again for each was the expensive
   * half of the work, done for the half that touches one row.
   */
  const students = useMemo(
    () => applyPendingEdits(merged, upstreamEdits),
    [merged, upstreamEdits],
  );

  /* ---- The calendar ------------------------------------------------------ */

  /*
   * Documents plus the gatherings the recurrence rules describe.
   *
   * Done once here rather than in each screen so that everything downstream —
   * Upcoming, the dashboard, temporal awareness, check-in — keeps reading one
   * list of events and never has to know which half a gathering came from.
   *
   * The clock is what makes a projection possible at all: a rule has no end, so
   * "what is on" is only a question relative to a moment. A minute is finer
   * than any boundary this decides.
   */
  const now = useNow(60_000);
  const lastCalendar = useRef<{ signature: string; events: TallyEvent[] } | null>(null);

  const events = useMemo(() => {
    const projected = projectEvents(storedEvents, now);

    // Almost every tick projects exactly the same gatherings, and handing back
    // a new array anyway re-renders every screen in the app once a minute.
    const signature = calendarSignature(projected);
    if (lastCalendar.current?.signature === signature) return lastCalendar.current.events;

    lastCalendar.current = { signature, events: projected };
    return projected;
  }, [storedEvents, now]);

  const loading = !Object.values(ready).every(Boolean);

  /**
   * Whether the signed-in person may work a gathering.
   *
   * Keyed on the chain rather than the night, because most nights on the
   * calendar are projected and have no document of their own — `chainKey` is
   * already what the app means by "the same gathering" everywhere else.
   *
   * **Fails open when the access stream is broken**, and that is a decision
   * rather than an oversight. If this collection cannot be read, the honest
   * options are to hide every gathering or to show every gathering; hiding
   * gives a counselor at a door an empty screen, which is the failure this
   * whole feature is shaped to avoid, and showing gives them a locked screen at
   * worst. The rules refuse the reads and writes either way, so nothing is
   * protected by guessing here — the client is a courtesy, not the fence.
   */
  const memberOf = profile?.memberOf ?? NOWHERE;
  // An empty map from a read that failed is no answer, and it is not "no groups".
  const accessUnread = !ready.access || (access.size === 0 && streamFailures.access !== undefined);
  const holdsOn = useCallback(
    (chain: string, role: PlaceRole) =>
      can('admin') ||
      (accessUnread
        ? can(role)
        : meets(highestRoleIn(memberOf, placesOn(chain, access.get(chain)?.groups)), role)),
    [access, accessUnread, memberOf, can],
  );
  const canOn = useCallback<DataContextValue['canOn']>(
    (event, role) => holdsOn(chainKey(event), role),
    [holdsOn],
  );
  const canWork = useCallback<DataContextValue['canWork']>(
    (event) => holdsOn(chainKey(event), 'viewer'),
    [holdsOn],
  );

  /**
   * The events this reader is off, as one string — or null until the lists
   * have been read, because "nothing has answered" is not "nothing is locked".
   */
  const lockedOut = useMemo(() => {
    if (!ready.access) return null;
    const chains = new Set([
      ...access.keys(),
      ...series.map((one) => one.id),
      ...storedEvents.map(chainKey),
    ]);
    return [...chains]
      .filter((chain) => !holdsOn(chain, 'viewer'))
      .sort()
      .join('\n');
  }, [ready.access, access, series, storedEvents, holdsOn]);

  /*
   * Past registers are read once and remembered for the session, refusals
   * included. So somebody added to a gathering while Insights was open went on
   * being told its nights were not theirs until they reloaded, and somebody
   * taken off one went on reading the registers already held. Forgotten only
   * when the set moves, and never for its first answer: a read already out at
   * startup is a read under the same rules.
   */
  const lastLockedOut = useRef<string | null>(null);
  useEffect(() => {
    const before = lastLockedOut.current;
    lastLockedOut.current = lockedOut;
    if (before !== null && before !== lockedOut) accessChanged();
  }, [lockedOut]);

  /*
   * And all of it is this reader's. The provider goes away when they sign out
   * or are switched off, here or in another tab, and none of what the hooks
   * remember may still be there for whoever signs in next without a reload.
   */
  const reader = profile?.id;
  useEffect(() => endSessionMemory, [reader]);

  const value = useMemo<DataContextValue>(
    () => ({
      students,
      events,
      series,
      settings,
      access,
      groups,
      canOn,
      canWork,
      loading,
      error,
      streamErrors,
      rosterLoading,
      rosterSettled,
      rosterError,
      rosterOffline,
      rosterFetchedAt,
      rosterBackends,
      refreshRoster,
      applyRosterPerson,
      upstreamEdits,
    }),
    [
      students,
      events,
      series,
      settings,
      access,
      groups,
      canOn,
      canWork,
      loading,
      error,
      streamErrors,
      rosterLoading,
      rosterSettled,
      rosterError,
      rosterOffline,
      rosterFetchedAt,
      rosterBackends,
      refreshRoster,
      applyRosterPerson,
      upstreamEdits,
    ],
  );

  return <DataContext.Provider value={value}>{children}</DataContext.Provider>;
}
