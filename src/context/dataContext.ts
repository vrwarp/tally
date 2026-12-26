import { createContext, useContext } from 'react';
import type { PlaceRole } from '@/lib/eventAccess';
import type { RosterBackendStatus } from '@/services/functions';
import type {
  AppSettings,
  EventAccess,
  Group,
  EventSeries,
  PcoErrorReport,
  PcoRosterPerson,
  Student,
  TallyEvent,
  UpstreamEdit,
} from '@/types';

/**
 * The Firestore streams the provider opens at the root, by name.
 *
 * The names are the ones the provider already used in its failure sentence
 * ("Could not load events: …"), lifted into a type so that a screen can ask
 * about its own read rather than parse that sentence back apart.
 */
export type DataStream = 'students' | 'events' | 'series' | 'settings' | 'access' | 'groups';

/** Whichever of those streams are currently broken, and what each one said. */
export type StreamErrors = Partial<Record<DataStream, string>>;

/**
 * App-wide live data.
 *
 * The Firestore collections here are small, needed on nearly every screen, and
 * change rarely — so Tally opens exactly one `onSnapshot` listener for each at
 * the root instead of re-subscribing per screen. Per-event attendance and RSVPs
 * are deliberately *not* here: those are hot, scoped to one event, and torn
 * down when the counselor leaves it.
 *
 * `students` is the odd one out and worth reading carefully. It is not a
 * Firestore collection: it is the Planning Center roster, read on demand, with
 * Tally's own student documents merged on top. It therefore does not stream —
 * it is fetched, and `refreshRoster` is how a screen asks for it again.
 */
export interface DataContextValue {
  /** The Planning Center roster merged with Tally's own documents. */
  students: Student[];
  events: TallyEvent[];
  series: EventSeries[];
  settings: AppSettings;
  /** True until every stream has delivered its first snapshot. */
  loading: boolean;
  /**
   * Set when a listener was rejected, usually by security rules.
   *
   * Every broken stream's sentence, joined — one of them for the case that has
   * always existed, which is one stream refused. `streamErrors` is the same
   * failures kept apart.
   */
  error: string | null;
  /**
   * Which streams are broken, keyed by the read that failed.
   *
   * `error` says something could not be loaded; this says *what*, and the
   * difference is the whole problem it exists for. A refused listener is
   * deliberately still marked ready — a permanently blocked stream must not
   * wedge the app behind a spinner — so every screen goes on to render its
   * cheerful empty state over the hole: "Nothing scheduled yet · Use New event
   * above" for a calendar nobody could read, an empty directory for a ministry
   * of forty-five. A screen that can ask which read died can say that instead.
   *
   * A stream drops out of here the moment it delivers again, so a blip's
   * banner does not outlive the blip.
   *
   * Empty in a healthy session, which is nearly all of them — and optional
   * rather than required only so that adding it stayed additive: the provider
   * always supplies it, but several tests hand-build this whole interface as a
   * literal, and a new required field would have been a compile error in every
   * one of them for a value none of them are about.
   */
  streamErrors?: StreamErrors;

  /* ---- Roster ------------------------------------------------------------ */
  /** True while the roster is being read from Planning Center. */
  rosterLoading: boolean;
  /**
   * True once a read has finished — landed or failed — at least once.
   *
   * The distinction `rosterLoading` cannot draw on its own: it is equally true
   * of the first read, when there is nothing trustworthy on screen, and of the
   * revalidation fired on coming back to the tab, when there is. A screen that
   * holds its content behind a skeleton wants the first and not the second, or
   * it takes back a number the reader has already believed.
   */
  rosterSettled: boolean;
  /**
   * Set when Planning Center could not be reached. The roster may still hold
   * a copy from a previous session, so this is a warning rather than an empty
   * screen — `rosterOffline` says which.
   *
   * The whole report rather than a sentence, because the roster is the one read
   * whose failure looks *exactly* like success: no names came back, so the
   * screens draw an empty roster. Somebody has to be able to forward the status
   * code and the URL — see `@/components/RosterErrorBanner`.
   */
  rosterError: PcoErrorReport | null;
  /** True when what is on screen came from this device, not from the network. */
  rosterOffline: boolean;
  /** When the backends were last successfully read. */
  rosterFetchedAt: Date | null;
  /**
   * Each connected backend's own outcome of the last successful read. A read
   * can land with one backend down — its people carried from this device's
   * saved copy — and that is a different, smaller warning than `rosterError`,
   * which means the read as a whole failed. Empty until a read reports it,
   * and always empty against a server from before backends could fail apart.
   */
  rosterBackends: RosterBackendStatus[];
  /**
   * Asks for the roster again. `force` skips whatever the server is holding —
   * needed because that cache lives in one function instance, so clearing it
   * from here would only ever clear one of them.
   */
  refreshRoster: (force?: boolean) => Promise<void>;
  /**
   * Puts one Planning Center row into the roster, in place of re-reading it.
   *
   * For a screen that has just written to Planning Center and been handed the
   * finished row back — `updateStudentProfile` returns one. The alternative,
   * and what every such screen used to do, was `refreshRoster(true)`: a forced
   * sweep of every child in the church, paged and uncached, waited on with a
   * spinner over a modal, to learn one field the write had already confirmed.
   *
   * Not an optimistic update. Nothing is applied until the server has said the
   * write landed, and what is applied is the server's row rather than the
   * browser's guess at it — so this can only ever agree with the next read.
   *
   * Given nothing, or somebody the roster does not hold, it falls back to a
   * re-read in the background. That covers a person whose upstream record was
   * merged mid-edit, where the row comes back under the surviving id and there
   * is nothing here to match it to.
   */
  applyRosterPerson: (person?: PcoRosterPerson | null) => void;

  /* ---- Profile edits on their way upstream ------------------------------- */
  /**
   * Every edit anybody has in flight, plus the ones nobody has resolved.
   *
   * Live, unlike the roster it annotates, because it is the one thing on these
   * screens that changes without anybody on this device acting: a job queued on
   * a phone in a corridor is drained by a server, and a laptop watching the same
   * student has to stop saying "sending".
   *
   * Not scoped to the reader. Two leaders working one roster have to see each
   * other's queued work — that is the whole of the collision journey, and the
   * answer to it is saying who and when rather than locking anybody out.
   *
   * Empty for a counselor: the rules refuse the collection, and the listener is
   * never opened.
   */
  upstreamEdits: UpstreamEdit[];

  /* ---- Access ------------------------------------------------------------ */
  /** Every event's list of groups, keyed by `chainKey`. Most events have none. */
  access: Map<string, EventAccess>;
  /** Every group, by id, in the order of their names. Church-wide is not one of these. */
  groups: Map<string, Group>;
  /**
   * May the signed-in person do on this event what `role` does?
   *
   * The highest role they hold in any of its places decides — see
   * `@/lib/eventAccess`. Checking in, undoing and RSVPs are a counselor's;
   * editing the event and saying who is on it are a leader's.
   *
   * A convenience, not a fence. `firestore.rules` refuses the writes and the
   * reads regardless; what this buys is a screen that says so before somebody
   * taps, instead of a red toast after.
   */
  canOn: (
    event: Pick<TallyEvent, 'id' | 'seriesId' | 'recurrenceRootId'>,
    role: PlaceRole,
  ) => boolean;
  /** Whether they are on this event at all, even just to look at it. */
  canWork: (event: Pick<TallyEvent, 'id' | 'seriesId' | 'recurrenceRootId'>) => boolean;
}

export const DataContext = createContext<DataContextValue | null>(null);

export function useData(): DataContextValue {
  const value = useContext(DataContext);
  if (!value) throw new Error('useData must be used inside <DataProvider>.');
  return value;
}
