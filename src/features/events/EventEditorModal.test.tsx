/**
 * The roster question the editor asks, and the chain facts it must not lose.
 *
 * A recurring gathering predicts from its own past nights and is never asked
 * anything about it. A one-off has no past at all, so the prediction is a thing
 * a leader hands it: the gathering whose regulars are the people on the coach.
 * There used to be a second question — a "Series" picker on the recurring half —
 * and the first block below is what remains of it.
 *
 * Firestore is mocked at the service boundary; what these assert is the shape of
 * the draft the form builds, which is the only thing the writes see.
 */
import type { ReactNode } from 'react';
import { render, screen, waitFor, within } from '@/test/rtl';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { AuthContext, type AuthContextValue } from '@/context/authContext';
import { DataContext, type DataContextValue } from '@/context/dataContext';
import { ToastContext, type ToastContextValue } from '@/context/toastContext';
import { EventEditorModal } from '@/features/events/EventEditorModal';
// Type-only, so it survives the module mock below untouched.
import type { EventDraft } from '@/services/events';
import type { EventSeries, Group, TallyEvent, UserProfile } from '@/types';
import { holding, makeEvent, makeSettings, makeUser } from '../../../tests/factories';

const createEvent = vi.fn<(...args: unknown[]) => Promise<string>>(async () => 'new-event');
const updateEvent = vi.fn<(...args: unknown[]) => Promise<void>>(async () => {});

vi.mock('@/services/events', () => ({
  createEvent: (...args: unknown[]) => createEvent(...args),
  updateEvent: (...args: unknown[]) => updateEvent(...args),
  ensureMaterialized: async (event: TallyEvent) => event.id,
}));

const addChainGroups = vi.fn<(...args: unknown[]) => Promise<void>>(async () => {});
vi.mock('@/services/eventAccess', () => ({
  addChainGroups: (...args: unknown[]) => addChainGroups(...args),
}));

/** Who was added by name to what an edit is leaving. */
let namedThere: { uid: string; role: string }[] = [];
vi.mock('@/services/users', () => ({ fetchPeopleNamedOn: vi.fn(async () => namedThere) }));

const setRoleIn = vi.fn<(...args: unknown[]) => Promise<void>>(async () => {});
vi.mock('@/services/groups', () => ({
  setRoleIn: (...args: unknown[]) => setRoleIn(...args),
}));

// The backdrop service reaches for the live Firestore on import; the field it
// serves is rendered by this modal but exercised in its own suite.
vi.mock('@/services/kioskBackdrops', () => ({
  putKioskBackdrop: vi.fn(async () => 'b0123456789abcdef'),
  fetchKioskBackdrop: vi.fn(async () => null),
}));

const FRIDAY = 'friday-fellowship';

const fridaySeries: EventSeries = {
  id: FRIDAY,
  title: 'Friday Fellowship',
  dayOfWeek: 5,
  startTime: '19:00',
  endTime: '21:00',
  checkInOpensMinutesBefore: 60,
  checkInClosesMinutesAfter: 60,
  active: true,
  order: 1,
};

/** A Friday under the series, and a small group held together by a root alone. */
const calendar: TallyEvent[] = [
  makeEvent({
    id: 'friday-1',
    seriesId: FRIDAY,
    title: 'Friday Fellowship',
    startAt: new Date(2026, 1, 13, 19, 0),
    endAt: new Date(2026, 1, 13, 21, 0),
  }),
  makeEvent({
    id: 'saturday-1',
    seriesId: null,
    recurrenceRootId: 'saturday-root',
    title: 'Saturday Small Group',
    startAt: new Date(2026, 1, 7, 10, 0),
    endAt: new Date(2026, 1, 7, 11, 30),
  }),
];

function show(
  event: TallyEvent | null = null,
  defaults?: Partial<EventDraft>,
  overrides: Partial<DataContextValue> = {},
  reader: UserProfile = makeUser({ id: 'core-1', role: 'core' }),
) {
  const data: DataContextValue = {
    students: [],
    events: calendar,
    series: [fridaySeries],
    settings: makeSettings(),
    loading: false,
    error: null,
    rosterLoading: false,
    rosterSettled: true,
    rosterError: null,
    rosterOffline: false,
    rosterFetchedAt: null,
    rosterBackends: [],
    access: new Map(),
    groups: new Map(),
    canWork: () => true,
    canOn: () => true,
    refreshRoster: async () => {},
    applyRosterPerson: () => {},
    upstreamEdits: [],
    ...overrides,
  };

  const auth = {
    status: 'ready',
    stage: null,
    user: { uid: 'core-1' },
    profile: reader,
    error: null,
    signInWithGoogle: async () => {},
    signOut: async () => {},
    refreshProfile: async () => {},
    clearError: () => {},
    can: () => true,
  } as unknown as AuthContextValue;

  const toast: ToastContextValue = { show: vi.fn(), dismiss: vi.fn(), toasts: [] };

  const wrap = (children: ReactNode) => (
    <AuthContext.Provider value={auth}>
      <DataContext.Provider value={data}>
        <ToastContext.Provider value={toast}>{children}</ToastContext.Provider>
      </DataContext.Provider>
    </AuthContext.Provider>
  );

  return render(
    wrap(<EventEditorModal open onClose={() => {}} event={event} defaults={defaults} />),
  );
}

const NURSERY = { id: 'nursery', name: 'Nursery team' };
const YOUTH = { id: 'youth', name: 'Youth team' };
const grouped = (...groups: Group[]) => new Map(groups.map((group) => [group.id, group]));

const typeSelect = (label: string) => screen.getByLabelText(label) as HTMLSelectElement;

/*
 * The picker that used to be here, and why its absence is worth a test.
 *
 * It listed `eventSeries` documents, and nothing in the app creates one — the
 * seed script is the only writer — so outside a seeded database it offered a
 * single choice, "Not part of one", and no way to reach any other. Asserting it
 * is gone is really asserting that a leader is not handed an empty control on
 * the form they fill in most often.
 *
 * `series` stays in the context above deliberately: a seeded deployment still
 * has the documents, and dropping the picker must not drop them from the
 * borrowing list on a one-off, which is titled from them.
 */
describe('EventEditorModal: the series picker that is gone', () => {
  it('does not offer a series to a recurring gathering', () => {
    show();

    expect(screen.queryByLabelText('Series')).not.toBeInTheDocument();
    expect(screen.queryByRole('option', { name: /not part of one/i })).not.toBeInTheDocument();
  });

  /*
   * The one that would be missed. Prediction groups history by the repeat chain
   * and `chainKey` reads `seriesId` first, so a Friday that already carries one
   * is held in its chain by that field alone — and `buildEventPayload` writes
   * every field on every save. A form that forgot to carry it would cut the
   * night out of its own history, and out of the `eventAccess` document naming
   * it, without anything on screen having changed.
   */
  it('still carries a series an event already has through an edit', async () => {
    const user = userEvent.setup();
    show(calendar[0]!);

    await user.clear(screen.getByLabelText(/^Title/));
    await user.type(screen.getByLabelText(/^Title/), 'Friday Fellowship — Winter');
    await user.click(screen.getByRole('button', { name: 'Save changes' }));

    await waitFor(() => expect(updateEvent).toHaveBeenCalled());
    expect(updateEvent.mock.calls.at(-1)![1]).toMatchObject({
      mode: 'recurring',
      seriesId: FRIDAY,
    });
  });

  /*
   * The other way one still arrives: `EventsPage`'s quick actions open this form
   * with a series in `defaults`, which is the path a seeded deployment schedules
   * its Fridays by. Removing the control must not remove that.
   */
  it('saves a series handed to it in defaults', async () => {
    const user = userEvent.setup();
    show(null, { mode: 'recurring', seriesId: FRIDAY, title: 'Friday Fellowship' });

    await user.click(screen.getByRole('button', { name: 'Schedule event' }));

    await waitFor(() => expect(createEvent).toHaveBeenCalled());
    expect(createEvent.mock.calls.at(-1)![0]).toMatchObject({
      mode: 'recurring',
      seriesId: FRIDAY,
    });
  });
});

describe('EventEditorModal: the grades a gathering is for', () => {
  const saved = () => createEvent.mock.calls.at(-1)![0] as EventDraft;

  it('is for every grade until somebody says otherwise', async () => {
    const user = userEvent.setup();
    show(null, { mode: 'recurring', title: 'Friday Fellowship' });

    expect(typeSelect('Grades').value).toBe('');
    expect(screen.queryByLabelText('Oldest grade')).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Schedule event' }));

    await waitFor(() => expect(createEvent).toHaveBeenCalled());
    expect(saved().gradeRange).toBeNull();
  });

  it('saves the grades and the choice about no grade', async () => {
    const user = userEvent.setup();
    show(null, { mode: 'recurring', title: 'Children’s Friday' });

    await user.selectOptions(typeSelect('Grades'), 'Kindergarten');
    await user.selectOptions(typeSelect('Oldest grade'), '5th grade');
    await user.click(screen.getByLabelText(/Include students with no grade/));
    await user.click(screen.getByRole('button', { name: 'Schedule event' }));

    await waitFor(() => expect(createEvent).toHaveBeenCalled());
    expect(saved().gradeRange).toEqual({ from: 0, to: 5, includeNoGrade: true });
  });

  it('never saves a range that runs backwards', async () => {
    const user = userEvent.setup();
    show(null, { mode: 'recurring', gradeRange: { from: 0, to: 5, includeNoGrade: false } });

    await user.selectOptions(typeSelect('Youngest grade'), '6th grade');

    expect(typeSelect('Oldest grade').value).toBe('6');
    const offered = [...typeSelect('Oldest grade').options].map((option) => option.value);
    expect(offered[0]).toBe('6');
  });

  it('goes back to every grade', async () => {
    const user = userEvent.setup();
    show({ ...calendar[0]!, gradeRange: { from: 6, to: 12, includeNoGrade: false } });

    await user.selectOptions(typeSelect('Youngest grade'), 'Every grade');
    await user.click(screen.getByRole('button', { name: 'Save changes' }));

    await waitFor(() => expect(updateEvent).toHaveBeenCalled());
    expect((updateEvent.mock.calls.at(-1)![1] as EventDraft).gradeRange).toBeNull();
  });

  it('is not asked about a trip closed to its RSVPs', async () => {
    const user = userEvent.setup();
    show();

    await user.selectOptions(typeSelect('Type'), 'oneoff');
    if (!(screen.getByLabelText(/Limit the roster/) as HTMLInputElement).checked) {
      await user.click(screen.getByLabelText(/Limit the roster/));
    }
    expect(screen.queryByLabelText('Grades')).not.toBeInTheDocument();

    await user.click(screen.getByLabelText(/Limit the roster/));
    expect(screen.getByLabelText('Grades')).toBeInTheDocument();
  });
});

describe('EventEditorModal: a one-off borrowing a gathering', () => {
  it('offers every chain on the calendar, series document or not', async () => {
    const user = userEvent.setup();
    show();

    await user.selectOptions(typeSelect('Type'), 'oneoff');

    const picker = typeSelect('Predicted roster');
    const offered = [...picker.options].map((option) => option.textContent);
    expect(offered).toEqual([
      'No prediction (whole roster)',
      'Friday Fellowship',
      'Saturday Small Group',
    ]);
  });

  it('saves the chain the leader chose', async () => {
    const user = userEvent.setup();
    show();

    await user.type(screen.getByLabelText(/^Title/), 'Winter Retreat');
    await user.selectOptions(typeSelect('Type'), 'oneoff');
    await user.selectOptions(typeSelect('Predicted roster'), FRIDAY);
    await user.click(screen.getByRole('button', { name: 'Schedule event' }));

    await waitFor(() => expect(createEvent).toHaveBeenCalled());
    expect(createEvent.mock.calls[0]![0]).toMatchObject({
      mode: 'oneoff',
      predictFromChain: FRIDAY,
      seriesId: null,
    });
  });

  /*
   * A gathering that repeats reads its own past, so a borrowed chain would be a
   * second answer to a settled question — and one nothing on screen is showing
   * any more.
   */
  it('drops the borrowed chain when the event goes back to recurring', async () => {
    const user = userEvent.setup();
    show();

    await user.type(screen.getByLabelText(/^Title/), 'Winter Retreat');
    await user.selectOptions(typeSelect('Type'), 'oneoff');
    await user.selectOptions(typeSelect('Predicted roster'), FRIDAY);
    await user.selectOptions(typeSelect('Type'), 'recurring');
    await user.click(screen.getByRole('button', { name: 'Schedule event' }));

    await waitFor(() => expect(createEvent).toHaveBeenCalled());
    expect(createEvent.mock.calls.at(-1)![0]).toMatchObject({
      mode: 'recurring',
      predictFromChain: null,
    });
  });

  it('saves the colours a leader picked for the lobby screen', async () => {
    const user = userEvent.setup();
    show();

    await user.type(screen.getByLabelText(/^Title/), 'Sunday Nursery');
    await user.click(screen.getByRole('button', { name: /^Kiosk colors/ }));
    await user.click(
      within(screen.getByRole('group', { name: 'What you touch' })).getByRole('button', {
        name: 'Ember',
      }),
    );
    await user.click(screen.getByRole('button', { name: 'Schedule event' }));

    await waitFor(() => expect(createEvent).toHaveBeenCalled());
    expect(createEvent.mock.calls.at(-1)![0]).toMatchObject({
      kioskTheme: { ground: 'dark', accent: 'ember', confirm: 'forest', backdrop: 'indigo' },
    });
  });

  it('sends null for a gathering nobody themed, rather than a default object', async () => {
    // Null is what "the kiosk that shipped" is written as, everywhere down the
    // path — the resolver, the chooser row and the binding all lean on it.
    const user = userEvent.setup();
    show();

    await user.type(screen.getByLabelText(/^Title/), 'Friday Fellowship');
    await user.click(screen.getByRole('button', { name: 'Schedule event' }));

    await waitFor(() => expect(createEvent).toHaveBeenCalled());
    expect(createEvent.mock.calls.at(-1)![0]).toMatchObject({ kioskTheme: null });
  });

  it('keeps a chosen gathering that has scrolled out of the loaded window', () => {
    show(makeEvent({ id: 'retreat', mode: 'oneoff', predictFromChain: 'long-gone' }));

    const picker = typeSelect('Predicted roster');
    expect(picker.value).toBe('long-gone');
    expect(screen.getByRole('option', { name: /already chosen/i })).toBeInTheDocument();
  });
});

/*
 * The submit that is refused, which used to be a dead end.
 *
 * The dialog body scrolls under a pinned footer, so the primary button is under
 * the thumb the whole time while ~1500px of form moves behind it. Writing the
 * message into the field and stopping there meant a leader who left the title
 * blank pressed a button that appeared to do nothing, with the explanation a
 * screen and a half above them.
 */
describe('EventEditorModal: a submit the form refuses', () => {
  it('moves the caret to the field that is wrong and says so beside the button', async () => {
    const user = userEvent.setup();
    show();

    await user.click(screen.getByRole('button', { name: 'Schedule event' }));

    expect(screen.getByLabelText(/^Title/)).toHaveFocus();
    expect(screen.getByRole('status')).toHaveTextContent('Title: Give this event a name.');
    expect(createEvent).not.toHaveBeenCalled();
  });

  it('names the first problem in reading order and counts the rest', async () => {
    const user = userEvent.setup();
    show();

    // Two problems: the blank title, and an end date that no longer parses.
    await user.clear(screen.getByLabelText(/^Next end/));
    await user.click(screen.getByRole('button', { name: 'Schedule event' }));

    expect(screen.getByRole('status')).toHaveTextContent(
      'Title: Give this event a name. (+1 more)',
    );
    expect(screen.getByLabelText(/^Title/)).toHaveFocus();
  });

  /*
   * The second press on an unchanged form. The errors are identical, so nothing
   * about the render differs — which is why the focus move is keyed on a count
   * of refusals rather than on the errors themselves.
   */
  it('moves the caret again when the same press is repeated', async () => {
    const user = userEvent.setup();
    show();

    await user.click(screen.getByRole('button', { name: 'Schedule event' }));
    await user.click(screen.getByLabelText(/^Location/));
    expect(screen.getByLabelText(/^Title/)).not.toHaveFocus();

    await user.click(screen.getByRole('button', { name: 'Schedule event' }));
    expect(screen.getByLabelText(/^Title/)).toHaveFocus();
  });

  it('says what is wrong with the check-in window in words', async () => {
    const user = userEvent.setup();
    show();

    await user.click(screen.getByRole('button', { name: /check-in window/i }));
    await user.clear(screen.getByLabelText('Opens'));
    await user.clear(screen.getByLabelText('Closes'));
    await user.click(screen.getByRole('button', { name: 'Schedule event' }));

    expect(screen.getAllByText('Pick a time.')).toHaveLength(2);
  });

  it('says nothing at all while there is nothing wrong', async () => {
    const user = userEvent.setup();
    show();

    expect(screen.getByRole('status')).toHaveTextContent('');

    await user.type(screen.getByLabelText(/^Title/), 'Winter Retreat');
    await user.click(screen.getByRole('button', { name: 'Schedule event' }));

    await waitFor(() => expect(createEvent).toHaveBeenCalled());
    expect(screen.getByRole('status')).toHaveTextContent('');
  });
});

/*
 * What an edit must not quietly change about *which gathering this is*.
 *
 * `chainKey` reads `seriesId ?? recurrenceRootId ?? id`, and almost everything
 * that treats a run of Fridays as one gathering is keyed on it: the projection
 * of the dates ahead, the predictive roster's history, `skippedNights`, and
 * `eventAccess`. `buildEventPayload` writes every field on every save, so a
 * field the form forgets to carry is a field the save nulls — and nulling this
 * one cut the instance out of its own chain.
 */
describe('EventEditorModal: the chain an edit belongs to', () => {
  const saturday = calendar[1]!;

  it('carries the recurrence root through an ordinary edit', async () => {
    const user = userEvent.setup();
    show(saturday);

    await user.clear(screen.getByLabelText(/^Next start/));
    await user.type(screen.getByLabelText(/^Next start/), '2026-02-07T10:30');
    await user.click(screen.getByRole('button', { name: 'Save changes' }));

    await waitFor(() => expect(updateEvent).toHaveBeenCalled());
    expect(updateEvent.mock.calls.at(-1)![1]).toMatchObject({
      mode: 'recurring',
      recurrenceRootId: 'saturday-root',
    });
  });

  it('still drops it when the gathering becomes a one-off, which is a real move', async () => {
    // The mirror image, and the one case where losing the chain is the point: a
    // trip happens once, so it is keyed on itself. The security rules check the
    // chain either side of the write, so this is not a way out of a restricted
    // gathering — see `allow update` in firestore.rules.
    const user = userEvent.setup();
    show(saturday);

    await user.selectOptions(typeSelect('Type'), 'oneoff');
    await user.click(screen.getByRole('button', { name: 'Save changes' }));

    await waitFor(() => expect(updateEvent).toHaveBeenCalled());
    expect(updateEvent.mock.calls.at(-1)![1]).toMatchObject({
      mode: 'oneoff',
      recurrenceRootId: null,
    });
    // Nobody was on it beyond Church-wide, so nobody is carried across.
    expect(setRoleIn).not.toHaveBeenCalled();
  });

  it('takes its groups and its people with it, the reader first', async () => {
    const user = userEvent.setup();
    namedThere = [
      { uid: 'jo', role: 'counselor' },
      { uid: 'core-1', role: 'core' },
    ];
    const held = { id: 'saturday-root', chainKey: 'saturday-root', groups: ['youth'], updatedAt: null, updatedBy: '' };
    show(saturday, undefined, {
      access: new Map([['saturday-root', held]]),
      groups: grouped(NURSERY, YOUTH),
    });

    await user.selectOptions(typeSelect('Type'), 'oneoff');
    updateEvent.mockClear();
    await user.click(screen.getByRole('button', { name: 'Save changes' }));

    await waitFor(() => expect(updateEvent).toHaveBeenCalled());
    expect(addChainGroups).toHaveBeenCalledWith(saturday.id, ['youth'], 'core-1');
    // The reader's own role on it is what lets them give Jo one.
    expect(setRoleIn.mock.calls).toEqual([
      ['core-1', `event:${saturday.id}`, 'core'],
      ['jo', `event:${saturday.id}`, 'counselor'],
    ]);
    // First, so nobody loses the register in between.
    expect(setRoleIn.mock.invocationCallOrder[1]!).toBeLessThan(
      updateEvent.mock.invocationCallOrder[0]!,
    );
  });
});

/*
 * Who has access to a new event, asked once while it is being made.
 */
describe('EventEditorModal: which groups a new event is for', () => {
  const leads = (...groups: string[]) =>
    makeUser({ id: 'core-1', role: 'core', memberOf: holding('core', ...groups) });

  async function schedule(user: ReturnType<typeof userEvent.setup>) {
    await user.type(screen.getByLabelText(/^Title/), 'Picnic');
    await user.click(screen.getByRole('button', { name: 'Schedule event' }));
  }

  it('starts on the groups the reader leads, and sends what is ticked', async () => {
    const user = userEvent.setup();
    show(null, undefined, { groups: grouped(NURSERY, YOUTH) }, leads('youth'));

    expect(screen.getByRole('checkbox', { name: 'Youth team' })).toBeChecked();
    expect(screen.getByRole('checkbox', { name: 'Nursery team' })).not.toBeChecked();

    await user.click(screen.getByRole('checkbox', { name: 'Nursery team' }));
    await schedule(user);

    await waitFor(() => expect(createEvent).toHaveBeenCalled());
    expect(createEvent.mock.calls.at(-1)![2]).toEqual(['youth', 'nursery']);
  });

  it('will not let somebody make an event they could not open themselves', async () => {
    const user = userEvent.setup();
    show(null, undefined, { groups: grouped(NURSERY, YOUTH) }, leads('youth'));

    await user.click(screen.getByRole('checkbox', { name: 'Youth team' }));
    await schedule(user);

    expect(await screen.findByText(/Pick at least one group you lead/)).toBeInTheDocument();
    expect(createEvent).not.toHaveBeenCalled();
  });

  it('lets a Church-wide leader pick none, since Church-wide is on every event', async () => {
    const user = userEvent.setup();
    show(null, undefined, { groups: grouped(NURSERY, YOUTH) });

    expect(screen.getByRole('checkbox', { name: 'Youth team' })).not.toBeChecked();
    await schedule(user);

    await waitFor(() => expect(createEvent).toHaveBeenCalled());
    expect(createEvent.mock.calls.at(-1)![2]).toEqual([]);
  });

  it('is not asked of an event that exists, whose list is on its own page', () => {
    show(calendar[1]!, undefined, { groups: grouped(NURSERY, YOUTH) });

    expect(screen.queryByRole('group', { name: 'Who has access' })).not.toBeInTheDocument();
  });
});

/*
 * Extra dates. The one assertion that matters most is the one about the rule:
 * an extra date that saved a rule would be the chain's newest live night, and
 * so the template every later Friday is projected from.
 */
describe('EventEditorModal: an extra date', () => {
  const extraDefaults: Partial<EventDraft> = {
    extra: true,
    mode: 'recurring',
    recurrence: null,
    seriesId: FRIDAY,
    recurrenceRootId: null,
    title: 'Friday Fellowship',
    startAt: new Date(2026, 1, 14, 14, 0),
    endAt: new Date(2026, 1, 14, 17, 0),
    checkInOpensAt: new Date(2026, 1, 14, 13, 0),
    checkInClosesAt: new Date(2026, 1, 14, 18, 0),
  };

  it('asks no question about repeating', () => {
    show(null, extraDefaults);

    expect(screen.getByRole('dialog', { name: 'Add an extra date' })).toBeInTheDocument();
    expect(screen.queryByLabelText('Type')).not.toBeInTheDocument();
    expect(screen.queryByText('Repeats')).not.toBeInTheDocument();
    expect(screen.getByLabelText(/^Starts/)).toBeInTheDocument();
  });

  it('saves into the chain it was opened from, with no rule', async () => {
    const user = userEvent.setup();
    show(null, extraDefaults);

    await user.click(screen.getByRole('button', { name: 'Add extra date' }));

    await waitFor(() => expect(createEvent).toHaveBeenCalled());
    expect(createEvent.mock.calls.at(-1)![0]).toMatchObject({
      extra: true,
      mode: 'recurring',
      recurrence: null,
      seriesId: FRIDAY,
    });
  });

  it('never fills in a rule when an existing extra date is edited', async () => {
    // The trap the critique found: the editor fills a missing rule with
    // "weekly on its own day", and a save used to write it.
    const user = userEvent.setup();
    const party = makeEvent({
      id: 'party',
      seriesId: FRIDAY,
      extra: true,
      recurrence: null,
      startAt: new Date(2026, 1, 14, 14, 0),
      endAt: new Date(2026, 1, 14, 17, 0),
    });
    show(party);

    expect(screen.getByRole('dialog', { name: 'Edit extra date' })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Save changes' }));

    await waitFor(() => expect(updateEvent).toHaveBeenCalled());
    expect(updateEvent.mock.calls.at(-1)![1]).toMatchObject({ extra: true, recurrence: null });
  });

  it('points a one-off that names a gathering at an extra date instead', async () => {
    const user = userEvent.setup();
    show();

    await user.selectOptions(typeSelect('Type'), 'oneoff');
    await user.type(screen.getByLabelText(/^Title/), 'Friday Fellowship Christmas Party');
    await user.click(screen.getByRole('button', { name: 'Make it an extra date' }));

    expect(screen.queryByLabelText('Type')).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Add extra date' }));

    await waitFor(() => expect(createEvent).toHaveBeenCalled());
    expect(createEvent.mock.calls.at(-1)![0]).toMatchObject({
      title: 'Friday Fellowship Christmas Party',
      extra: true,
      mode: 'recurring',
      recurrence: null,
      seriesId: FRIDAY,
      requiresRsvp: false,
    });
  });

  it('does not point at a gathering the reader is not on, where the save would be refused', async () => {
    const user = userEvent.setup();
    show(null, undefined, { canOn: (candidate) => candidate.id !== FRIDAY });

    await user.selectOptions(typeSelect('Type'), 'oneoff');
    await user.type(screen.getByLabelText(/^Title/), 'Friday Fellowship Christmas Party');

    expect(screen.queryByRole('button', { name: 'Make it an extra date' })).not.toBeInTheDocument();
  });
});

describe('EventEditorModal: a save that fails', () => {
  it('names access as the likely reason when the rules refused it', async () => {
    const user = userEvent.setup();
    updateEvent.mockRejectedValueOnce(
      Object.assign(new Error('refused'), { code: 'permission-denied' }),
    );
    show(calendar[1]!);

    await user.click(screen.getByRole('button', { name: 'Save changes' }));

    expect(await screen.findByText(/You may no longer be on this gathering/)).toBeInTheDocument();
    expect(screen.queryByText(/Try again/)).not.toBeInTheDocument();
  });

  it('says so inside the dialog, which covers any toast', async () => {
    const user = userEvent.setup();
    updateEvent.mockRejectedValueOnce(new Error('offline'));
    show(calendar[1]!);

    await user.click(screen.getByRole('button', { name: 'Save changes' }));

    const dialog = screen.getByRole('dialog');
    expect(
      await within(dialog).findByText('Couldn’t save this event. Try again.'),
    ).toBeInTheDocument();
  });
});
