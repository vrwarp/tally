/**
 * What a roster row is allowed to say, in what colour, and what happens when
 * somebody presses it.
 *
 * Three things this pins down, all of which had gone wrong by drift rather than
 * by decision:
 *
 * 1. Amber. `warnings.ts` rules that amber and a ⚠ mean a physical consequence
 *    at the door, and that an allergy is the only flag that earns one — a
 *    missing parent phone number is clerical and gets a neutral chip, so that a
 *    counselor never learns amber is usually paperwork. The check-in row obeyed
 *    that table; this page wrote its own badge and kept the old amber. The same
 *    student's missing contact was therefore a warning on one screen and a chip
 *    on the other, one navigation apart.
 * 2. The allergy itself, which this page did not show at all, though every row
 *    already carries `hasAllergies`.
 * 3. That a badge is a way in and not a label. Every flag on the row names
 *    something somebody would then have to go elsewhere to do.
 *
 * The tone assertions are deliberately about *tone*, not about text, because
 * the text is not the part that was wrong.
 */
import { render, screen, waitFor, within } from '@/test/rtl';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes, useLocation, useNavigate } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ToastProvider } from '@/context/ToastProvider';
import { StudentsPage } from '@/features/students/StudentsPage';
import { makeSettings, makeStudent } from '../../../tests/factories';
import { PRE_K, type Student, type UpstreamEdit } from '@/types';

const useData = vi.hoisted(() => vi.fn());
const useAuth = vi.hoisted(() => vi.fn());
const useAdultContact = vi.hoisted(() => vi.fn());
const getPersonDetails = vi.hoisted(() => vi.fn());
const updateStudent = vi.hoisted(() => vi.fn(async () => {}));
const downloadCsv = vi.hoisted(() => vi.fn<(filename: string, contents: string) => void>());

// Mocked at the module boundary: a real anchor click on a `blob:` href makes
// jsdom log "Not implemented: navigation" and tells us nothing extra.
vi.mock('@/lib/download', () => ({
  downloadCsv,
  downloadOpensInViewer: () => false,
}));

vi.mock('@/context/dataContext', () => ({ useData }));
vi.mock('@/context/authContext', () => ({
  useAuth,
  useCanSee: () => {
    const auth = useAuth() as { can?: (r: string) => boolean; profile?: { role?: string } | null };
    return (required: 'viewer' | 'counselor' | 'core' | 'admin') =>
      auth.can?.(required) === true || (auth.profile?.role === 'viewer' && required !== 'admin');
  },
  useReadOnly: () =>
    (useAuth() as { profile?: { role?: string; active?: boolean } | null }).profile?.role === 'viewer',
}));
vi.mock('@/hooks/useAdultContact', () => ({
  useAdultContact,
  invalidateAdultContact: vi.fn(),
}));

/*
 * Two modals sit on this page permanently, both closed, and importing them
 * reaches the service layer — which calls `initializeApp` at module scope and
 * throws without a Firebase config. Stubbing the modules they bottom out in is
 * enough; nothing here presses anything that would talk to Firestore.
 */
vi.mock('@/lib/firebase', () => ({
  USE_EMULATORS: false,
  firebaseApp: {},
  db: {},
  auth: {},
  popupRedirectResolver: vi.fn(),
}));
vi.mock('@/services/functions', () => ({
  addRosterMember: vi.fn(),
  importPlanningCenterList: vi.fn(),
  searchPlanningCenterPeople: vi.fn(),
  pushStudentToPlanningCenter: vi.fn(),
  removeRosterMember: vi.fn(),
  setParentContact: vi.fn(),
  getPersonDetails,
}));
vi.mock('@/services/students', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  updateStudent,
  setStudentStatus: vi.fn(async () => {}),
}));

/** Tally's amber, from `Badge.tsx` — the one class that carries the meaning. */
const AMBER = 'text-warn-400';

/** Sat 14 March 2026, so the birthday windows are a fixed fortnight. */
const TODAY = new Date(2026, 2, 14, 10, 0);

/** Whether the directory is still being asked who can be reached. */
let contactLoading = false;
afterEach(() => {
  contactLoading = false;
});

function renderRoster(
  students: Student[],
  reachable: Record<string, boolean> = {},
  dataOverrides: Record<string, unknown> = {},
  locale?: 'zh-Hant',
  state?: unknown,
  role = 'core',
) {
  vi.setSystemTime(TODAY);

  useData.mockReturnValue({
    students,
    events: [],
    series: [],
    settings: makeSettings(),
    loading: false,
    error: null,
    rosterLoading: false,
    rosterSettled: true,
    rosterError: null,
    rosterOffline: false,
    rosterFetchedAt: TODAY,
    rosterBackends: [],
    refreshRoster: vi.fn(async () => {}),
    upstreamEdits: [],
    ...dataOverrides,
  });
  // `useAuth().user` is the Firebase Auth user, not the profile document —
  // `uid` is what every write in this feature stamps itself with.
  useAuth.mockReturnValue({ user: { uid: 'counselor-1' }, profile: { role } });
  useAdultContact.mockReturnValue({
    reachable: new Map(Object.entries(reachable)),
    loading: contactLoading,
    loaded: !contactLoading,
    error: null,
    refresh: vi.fn(),
  });

  return render(
    <ToastProvider>
      <MemoryRouter initialEntries={[{ pathname: '/students', state }]}>
        <Routes>
          <Route path="/students" element={<StudentsPage />} />
          <Route path="/students/:id" element={<Profile />} />
        </Routes>
      </MemoryRouter>
    </ToastProvider>,
    locale ? { locale } : undefined,
  );
}

/** Where a tile leads, and both of the ways back from there. */
function Profile() {
  const navigate = useNavigate();
  const { state } = useLocation() as { state: { from: string; restore?: unknown } };
  return (
    <>
      <button onClick={() => navigate(-1)}>Browser back</button>
      <button onClick={() => navigate(state.from, { state: state.restore })}>Back link</button>
    </>
  );
}

/** Six days before `TODAY`, and most of a year. */
const LATELY = new Date(2026, 2, 8, 19, 0);
const LONG_AGO = new Date(2025, 5, 6, 19, 0);

const tab = (name: RegExp) => screen.getByRole('button', { name });
const names = () => screen.queryAllByRole('link').map((link) => link.getAttribute('aria-label'));

/** The row itself, found through the link a leader would press. */
function row(name: RegExp) {
  return screen.getByRole('link', { name }).closest('li') as HTMLElement;
}

function job(over: Partial<UpstreamEdit> = {}): UpstreamEdit {
  return {
    id: 'edit-1',
    studentId: 's1',
    patch: { lastName: 'Shin-Park', grade: 8 },
    baseline: { lastName: 'Shin', grade: 7 },
    state: 'queued',
    attempts: 0,
    nextAttemptAt: null,
    leaseUntil: null,
    failure: null,
    message: null,
    field: null,
    observed: null,
    primaryPersonId: null,
    primaryName: null,
    createdAt: TODAY,
    createdBy: 'counselor-1',
    createdByName: 'Dana Ruiz',
    updatedAt: TODAY,
    startedAt: null,
    settledAt: null,
    pendingOnDevice: false,
    ...over,
  };
}

/**
 * The band beside the name, which is the wide layout's whole answer to "so
 * what is being changed, and by whom".
 *
 * Worth pinning because it was missing for a while and nothing failed: the
 * phone chip was built, the desktop half was described in a comment and never
 * written, and a laptop showed a filtered in-flight list of rows saying
 * nothing at all. A test that only asserts the mark exists passes in that
 * state, so these assert the two facts the mark cannot carry.
 */
/**
 * A number on a tab is a promise about what pressing it produces.
 *
 * It was broken once, by counts taken from somewhere other than the list: "Needs
 * you 6" above a list of five, because a child merged upstream had gone inactive
 * and was being hidden from the list but not from the count.
 */
describe('the lists', () => {
  const church = () => [
    makeStudent({ id: 'pco_1', firstName: 'Aiden', lastName: 'Shin', grade: 6, lastAttendedAt: LATELY }),
    makeStudent({ id: 'pco_2', firstName: 'Bea', lastName: 'Cruz', grade: 7, lastAttendedAt: LONG_AGO }),
    makeStudent({ id: 'pco_3', firstName: 'Cai', lastName: 'Lund', grade: 6, birthday: null }),
    makeStudent({ id: 'pco_4', firstName: 'Dov', lastName: 'North', grade: 7, profileComplete: false, isVisitor: true, lastAttendedAt: LATELY }),
    makeStudent({ id: 'pco_5', firstName: 'Eve', lastName: 'Old', grade: 7, status: 'inactive', lastAttendedAt: LATELY }),
  ];

  it('opens on whoever has been coming, and says how many are on each', () => {
    renderRoster(church());

    expect(tab(/^Coming lately/)).toHaveAttribute('aria-pressed', 'true');
    expect(names()).toEqual(['Aiden Shin, 6th grade', 'Dov North, 7th grade']);
    expect(tab(/^Coming lately/)).toHaveTextContent('2');
    expect(tab(/^Everyone/)).toHaveTextContent('4');
    expect(tab(/^Missing info/)).toHaveTextContent('2');
  });

  it('opens on everybody where nobody has been lately, once that is known', () => {
    const roster = church().map((student) => ({ ...student, lastAttendedAt: null }));
    const { unmount } = renderRoster(roster, {}, { loading: true });
    expect(tab(/^Coming lately/)).toHaveAttribute('aria-pressed', 'true');
    expect(names()).toEqual([]);
    unmount();

    renderRoster(roster);
    expect(tab(/^Everyone/)).toHaveAttribute('aria-pressed', 'true');
    expect(names()).toHaveLength(4);
  });

  it('puts each grade under its own heading, youngest first', async () => {
    const user = userEvent.setup();
    renderRoster([...church(), makeStudent({ id: 'pco_6', firstName: 'Flo', grade: null }), makeStudent({ id: 'pco_7', firstName: 'Gus', grade: PRE_K })]);
    await user.click(tab(/^Everyone/));

    expect(screen.getAllByRole('heading', { level: 2 }).map((heading) => heading.textContent)).toEqual([
      'Pre-K 1',
      '6th grade 2',
      '7th grade 2',
      'No grade 1',
    ]);
    expect(within(screen.getByRole('region', { name: '6th grade' })).getAllByRole('listitem')).toHaveLength(2);
  });

  it('says what is missing, and hands over the one asked for', async () => {
    const user = userEvent.setup();
    getPersonDetails.mockResolvedValue({ data: { contactWritable: false } });
    renderRoster([
      ...church(),
      makeStudent({ id: 'pco_8', firstName: 'Hal', lastName: 'Both', grade: 8, profileComplete: false, birthday: null }),
    ]);
    await user.click(tab(/^Missing info/));

    expect(within(row(/Cai/)).getByText('No birthday')).toBeInTheDocument();
    expect(within(row(/Dov/)).getByText('No contact')).toBeInTheDocument();
    expect(within(row(/Hal/)).getByText('No contact or birthday')).toBeInTheDocument();

    // The number first: it is the one somebody needs in a hurry.
    expect(within(row(/Hal/)).getByRole('button', { name: 'Add a contact for Hal Both' })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'No birthday 2' }));
    expect(names()).toEqual(['Cai Lund, 6th grade', 'Hal Both, 8th grade']);
    await user.click(within(row(/Hal/)).getByRole('button', { name: 'Add a birthday for Hal Both' }));
    expect(await screen.findByRole('dialog')).toHaveAccessibleName('Birthday');
  });

  it('counts nobody as missing something until the directory has answered', () => {
    contactLoading = true;
    renderRoster(church());
    expect(tab(/^Missing info/)).toHaveTextContent(/^Missing info ?$/);
  });

  it('gathers the birthdays around today by when they are, nearest first', async () => {
    const user = userEvent.setup();
    const born = (id: string, firstName: string, birthday: string | null, over: Partial<Student> = {}) =>
      makeStudent({ id: `pco_${id}`, firstName, lastName: 'Fell', birthday, grade: 6, ...over });
    renderRoster([
      born('1', 'Ada', '03-21'),
      born('2', 'Bea', '03-15', { grade: 7 }),
      born('3', 'Cai', '03-14'),
      born('4', 'Dov', '03-07'),
      born('5', 'Eve', '03-13'),
      born('6', 'Far', '03-22'),
      born('7', 'Gil', null),
      born('8', 'Hal', '03-14', { status: 'inactive' }),
    ]);
    await user.click(screen.getByRole('button', { name: 'Birthdays 5' }));

    expect(screen.getAllByRole('heading', { level: 2 }).map((heading) => heading.textContent)).toEqual([
      'Today 1',
      'Next 7 days 2',
      'Last 7 days 2',
    ]);
    expect(names()).toEqual([
      'Cai Fell, 6th grade',
      'Bea Fell, 7th grade',
      'Ada Fell, 6th grade',
      'Eve Fell, 6th grade',
      'Dov Fell, 6th grade',
    ]);
    // No heading says the grade here either.
    expect(within(row(/Bea/)).getByText('7th')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: '7th grade' }));
    expect(names()).toEqual(['Bea Fell, 7th grade']);
  });

  it('brings the lit tab into sight, which on a phone may be off the side', async () => {
    const user = userEvent.setup();
    const seen: string[] = [];
    const into = vi
      .spyOn(HTMLElement.prototype, 'scrollIntoView')
      .mockImplementation(function (this: HTMLElement) {
        seen.push(this.textContent ?? '');
      });
    renderRoster(church(), {}, {}, undefined, { quick: 'incomplete' });
    await user.click(tab(/^Birthdays/));
    expect(seen).toEqual(['Missing info 2', expect.stringMatching(/^Birthdays/)]);
    into.mockRestore();
  });

  it('says so when nobody has a birthday near', async () => {
    const user = userEvent.setup();
    renderRoster([makeStudent({ id: 'pco_1', birthday: '09-02' })]);
    await user.click(screen.getByRole('button', { name: 'Birthdays 0' }));
    expect(screen.getByText('No birthdays within a week')).toBeInTheDocument();
  });

  it('opens on the students Insights has just counted', () => {
    renderRoster(church(), {}, {}, undefined, { quick: 'incomplete' });

    expect(tab(/^Missing info/)).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByRole('button', { name: 'No contact 1' })).toHaveAttribute('aria-pressed', 'true');
    expect(names()).toEqual(['Dov North, 7th grade']);
  });

  it('keeps the visitors and the inactive in the menu, and names the way out', async () => {
    const user = userEvent.setup();
    renderRoster(church());

    await user.click(screen.getByRole('button', { name: 'More' }));
    await user.click(screen.getByRole('button', { name: 'Show inactive (1)' }));
    expect(names()).toEqual(['Eve Old, 7th grade']);
    expect(within(row(/Eve/)).getByRole('button', { name: /inactive/ })).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: /^Inactive\. Go back/ }));
    expect(tab(/^Coming lately/)).toHaveAttribute('aria-pressed', 'true');

    await user.click(screen.getByRole('button', { name: 'More' }));
    await user.click(screen.getByRole('button', { name: 'Show visitors (1)' }));
    expect(names()).toEqual(['Dov North, 7th grade']);
  });

  it.each(['Browser back', 'Back link'])('is the list that was left, coming back by %s', async (way) => {
    const user = userEvent.setup();
    renderRoster(church());
    await user.click(tab(/^Everyone/));
    await user.click(screen.getByRole('button', { name: '7th grade' }));
    expect(names()).toEqual(['Bea Cruz, 7th grade', 'Dov North, 7th grade']);

    await user.click(screen.getByRole('link', { name: /Bea/ }));
    await user.click(screen.getByRole('button', { name: way }));

    expect(tab(/^Everyone/)).toHaveAttribute('aria-pressed', 'true');
    expect(names()).toEqual(['Bea Cruz, 7th grade', 'Dov North, 7th grade']);
  });
});

describe('what is on its way to the directory', () => {
  const two = () => [
    makeStudent({ id: 's1', firstName: 'Aiden', lastName: 'Shin' }),
    makeStudent({ id: 's2', firstName: 'Bea', lastName: 'Cruz', status: 'inactive' }),
  ];

  it('is not mentioned while nothing is', () => {
    renderRoster(two());
    expect(screen.queryByRole('button', { name: /Stuck|Still sending/ })).not.toBeInTheDocument();
  });

  it('counts whoever it is about, and lists the same ones', async () => {
    const user = userEvent.setup();
    renderRoster(two(), {}, {
      upstreamEdits: [job({ state: 'failed' }), job({ id: 'edit-2', studentId: 's2', state: 'failed' })],
    });

    // One of them has gone inactive, which is what a merge upstream does.
    const pill = screen.getByRole('button', { name: 'Stuck 2' });
    await user.click(pill);
    expect(screen.getAllByRole('listitem')).toHaveLength(2);
    expect(pill).toHaveAttribute('aria-pressed', 'true');

    await user.click(pill);
    expect(pill).toHaveAttribute('aria-pressed', 'false');
    expect(names()).toEqual(['Aiden Shin, 8th grade']);
  });

  it('leaves the grades behind, so nobody stuck is hidden by one', async () => {
    const user = userEvent.setup();
    renderRoster([...two(), makeStudent({ id: 's3', firstName: 'Cai', grade: 6 })], {}, { upstreamEdits: [job()] });
    await user.click(screen.getByRole('button', { name: '6th grade' }));
    await user.click(screen.getByRole('button', { name: 'Still sending 1' }));
    expect(names()).toEqual(['Aiden Shin, 8th grade']);
  });
});

describe('the band a row wears while an edit of it is on its way', () => {
  it('names the fields changing and who asked for it', () => {
    renderRoster([makeStudent({ id: 's1', firstName: 'Aiden', lastName: 'Shin' })], {}, { upstreamEdits: [job()] });

    expect(within(row(/Aiden/)).getByText(/Last name and grade · you/)).toBeInTheDocument();
  });

  it('uses the author\u2019s first name when it is somebody else\u2019s edit', () => {
    renderRoster([makeStudent({ id: 's1', firstName: 'Aiden', lastName: 'Shin' })], {}, { upstreamEdits: [job({ createdBy: 'pastor-2' })] });

    expect(within(row(/Aiden/)).getByText(/Last name and grade · Dana/)).toBeInTheDocument();
  });

  it('keeps the band through the moment it says "Saved"', () => {
    renderRoster([makeStudent({ id: 's1', firstName: 'Aiden', lastName: 'Shin' })], {}, {
      upstreamEdits: [job({ state: 'landed' })],
    });

    // The green mark and the caption that says what it was arrive and leave
    // together. Splitting them would leave "Saved" on a tile for a minute or
    // two without saying saved *what*.
    expect(within(row(/Aiden/)).getByText(/Last name and grade · you/)).toBeInTheDocument();
  });

  it('gives the place back to the date once the job is gone', () => {
    const aiden = makeStudent({ id: 's1', firstName: 'Aiden', lastName: 'Shin', lastAttendedAt: new Date(2026, 1, 21, 19, 0) });
    const { unmount } = renderRoster([aiden], {}, { upstreamEdits: [job()] });
    expect(within(row(/Aiden/)).getAllByText('3 wks ago')).toHaveLength(1);
    unmount();

    renderRoster([aiden]);
    expect(within(row(/Aiden/)).getAllByText('3 wks ago')).toHaveLength(2);
    expect(within(row(/Aiden/)).queryByText(/· you/)).not.toBeInTheDocument();
  });
});

describe('StudentsPage roster rows', () => {
  it('gives the allergy an amber badge, on a page that used to omit it entirely', () => {
    renderRoster([
      makeStudent({ id: 's1', firstName: 'Aiden', lastName: 'Shin', hasAllergies: true }),
    ]);

    const badge = within(row(/Aiden/)).getByRole('button', { name: /allergic to/i });
    expect(badge).toHaveClass(AMBER);
    expect(badge).toHaveTextContent('Allergy');
  });

  it('keeps what is missing off every list but the one about it', async () => {
    const user = userEvent.setup();
    renderRoster([
      makeStudent({ id: 's1', firstName: 'Almus', lastName: 'Au', profileComplete: false, hasAllergies: true }),
    ]);
    expect(within(row(/Almus/)).queryByText('No contact')).not.toBeInTheDocument();

    await user.click(tab(/^Missing info/));

    // Said there, and never in the amber that belongs to the allergy.
    expect(within(row(/Almus/)).getByText('No contact')).not.toHaveClass(AMBER);
    const amber = within(row(/Almus/))
      .getAllByRole('button')
      .filter((badge) => badge.classList.contains(AMBER));
    expect(amber).toHaveLength(1);
    expect(amber[0]).toHaveAccessibleName(/allergic to/i);
  });

  it('takes Planning Center’s word on who cannot be reached', async () => {
    const user = userEvent.setup();
    // Tally holds no flag for this student — `profileComplete` is null, "nobody
    // looked" — and Planning Center's answer is the only one there is.
    renderRoster(
      [makeStudent({ id: 'pco_9', firstName: 'Alena', lastName: 'Ruiz', profileComplete: null })],
      { pco_9: false },
    );
    await user.click(tab(/^Missing info 1/));
    expect(within(row(/Alena/)).getByText('No contact')).toBeInTheDocument();
  });
});

describe('StudentsPage grade', () => {
  /**
   * An adult on a hand-picked roster.
   *
   * Planning Center holds neither a grade nor a graduation year for them, so
   * the sync's clamp parks them on `minGrade` and flags it. Every screen used
   * to read that clamp as a fact and print "6th grade" beside a grown man's
   * name and initials.
   */
  const volunteer = () =>
    makeStudent({
      id: 'pco_41',
      firstName: 'Alan',
      lastName: 'Wan',
      grade: null,
    });

  it('will not call somebody a 6th grader when nobody holds a grade', () => {
    renderRoster([volunteer()]);

    expect(screen.queryByRole('heading', { name: /6th/ })).not.toBeInTheDocument();
    expect(screen.getByRole('heading', { name: /^No grade/ })).toBeInTheDocument();
  });

  it('says so in the accessible name of the row too', () => {
    renderRoster([volunteer()]);

    expect(screen.getByRole('link', { name: 'Alan Wan, no grade on file' })).toBeInTheDocument();
  });

  it('still prints a grade Planning Center genuinely holds', () => {
    renderRoster([
      makeStudent({ id: 'pco_9', firstName: 'Alena', lastName: 'Ruiz', grade: 6 }),
    ]);

    expect(screen.getByRole('heading', { name: /^6th grade/ })).toBeInTheDocument();
  });

  it('keeps them out of a grade the filter asked for', async () => {
    const user = userEvent.setup();
    renderRoster([
      volunteer(),
      makeStudent({ id: 'pco_9', firstName: 'Alena', lastName: 'Ruiz', grade: 6 }),
    ]);

    await user.click(screen.getByRole('button', { name: '6th grade' }));

    expect(screen.getByRole('link', { name: /Alena/ })).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: /Alan Wan/ })).not.toBeInTheDocument();
  });

  /*
   * The other half of that. Keeping the volunteers out of 6th grade is only
   * honest if there is still a way to ask for them: they are who somebody is
   * looking for when a grade needs filling in, and before this they were
   * reachable through nothing but a name they might not know how to spell.
   */
  it('hands back exactly the students nobody holds a grade for', async () => {
    const user = userEvent.setup();
    renderRoster([
      volunteer(),
      makeStudent({ id: 'pco_9', firstName: 'Alena', lastName: 'Ruiz', grade: 6 }),
    ]);

    await user.click(screen.getByRole('button', { name: 'No grade' }));

    expect(screen.getByRole('link', { name: /Alan Wan/ })).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: /Alena/ })).not.toBeInTheDocument();
  });

  /*
   * Pre-K is grade -1, so "no grade" and "the lowest grade there is" are the
   * two answers easiest to conflate.
   */
  it('does not confuse having no grade with being in Pre-K', async () => {
    const user = userEvent.setup();
    renderRoster([
      volunteer(),
      makeStudent({ id: 'pco_7', firstName: 'Amani', lastName: 'Diallo', grade: PRE_K }),
    ]);

    await user.click(screen.getByRole('button', { name: 'No grade' }));

    expect(screen.getByRole('link', { name: /Alan Wan/ })).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: /Amani/ })).not.toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'No grade' }));
    await user.click(screen.getByRole('button', { name: 'Pre-K' }));

    expect(screen.getByRole('link', { name: /Amani/ })).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: /Alan Wan/ })).not.toBeInTheDocument();
  });

  it('counts the tabs through the grade, and shows everybody again in one press', async () => {
    const user = userEvent.setup();
    renderRoster([
      volunteer(),
      makeStudent({ id: 'pco_9', firstName: 'Alena', lastName: 'Ruiz', grade: 6 }),
    ]);

    await user.click(screen.getByRole('button', { name: 'No grade' }));
    expect(tab(/^Everyone/)).toHaveTextContent('1');

    await user.click(screen.getByRole('button', { name: 'All grades' }));

    expect(tab(/^Everyone/)).toHaveTextContent('2');
    expect(screen.getByRole('link', { name: /Alena/ })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /Alan Wan/ })).toBeInTheDocument();
  });

  it('says so when a list has nobody in the grade, with a way out', async () => {
    const user = userEvent.setup();
    renderRoster([
      makeStudent({ id: 'pco_1', firstName: 'Aiden', grade: 6, lastAttendedAt: LATELY }),
      makeStudent({ id: 'pco_2', firstName: 'Bea', grade: 7 }),
    ]);
    await user.click(screen.getByRole('button', { name: '7th grade' }));
    expect(screen.getByText('Nobody in these grades')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Show everyone' }));
    expect(names()).toHaveLength(2);
  });
});

describe('StudentsPage last-seen column', () => {
  it('says when a student was last around, compactly enough to be a column', () => {
    renderRoster([
      makeStudent({
        id: 's1',
        firstName: 'Allen',
        lastName: 'Yu',
        lastAttendedAt: new Date(2026, 1, 21, 19, 0),
      }),
    ]);

    // Twice: under the name on a wide screen, at the end of the line on a phone.
    expect(within(row(/Allen/)).getAllByText('3 wks ago')).toHaveLength(2);
  });

  it('renders nothing rather than "Never" for a student nobody has seen', () => {
    renderRoster([
      makeStudent({ id: 's1', firstName: 'Alma', lastName: 'Alba', lastAttendedAt: null }),
    ]);

    // `lastAttendedAt` only reaches back to the day this ministry adopted
    // Tally, so a blank is the honest claim — and a lane of grey "Never" is a
    // lane the eye stops reading.
    expect(within(row(/Alma/)).queryByText(/never/i)).not.toBeInTheDocument();
  });
});

describe('StudentsPage birthday badges', () => {
  const withBirthday = (birthday: string | null, firstName = 'Bea') =>
    makeStudent({ id: 'pco_7', firstName, lastName: 'Okafor', pcoPersonId: '7', birthday });

  it('marks the day itself', () => {
    renderRoster([withBirthday('03-14')]);
    expect(within(row(/Bea/)).getByRole('button', { name: /birthday is today/i })).toHaveTextContent(
      'Today',
    );
  });

  it('marks the week ahead with the date, not the word "soon"', () => {
    renderRoster([withBirthday('03-18')]);
    expect(
      within(row(/Bea/)).getByRole('button', { name: /birthday is on March 18/i }),
    ).toHaveTextContent('Mar 18');
  });

  it('marks the week behind too, because that is the one a ministry misses', () => {
    renderRoster([withBirthday('03-10')]);
    expect(
      within(row(/Bea/)).getByRole('button', { name: /birthday was on March 10/i }),
    ).toHaveTextContent('Mar 10');
  });

  it('does not miss the birthday of a student Planning Center has never heard of', () => {
    // A quick-added visitor has no birthday for the same reason they have no
    // anything: it has not been sent yet. "Not sent yet" already says that, and it
    // is the chip with the action on it.
    renderRoster([
      makeStudent({
        id: 'tally-1',
        firstName: 'Kylie',
        lastName: 'Novak',
        pcoPersonId: null,
        birthday: null,
      }),
    ]);

    expect(tab(/^Missing info/)).toHaveTextContent('0');
    expect(within(row(/Kylie/)).getAllByText('Not sent yet').length).toBeGreaterThan(0);
  });

  it('says nothing at all the rest of the year', () => {
    renderRoster([withBirthday('09-02')]);
    expect(within(row(/Bea/)).queryByText(/birthday/i)).not.toBeInTheDocument();
    expect(within(row(/Bea/)).queryByText(/🎂/)).not.toBeInTheDocument();
  });
});

describe('StudentsPage badge actions', () => {
  it('opens the allergy note without leaving the roster', async () => {
    const user = userEvent.setup();
    getPersonDetails.mockResolvedValue({
      data: { allergies: 'Peanuts — carries an EpiPen', contactWritable: false },
    });

    renderRoster([
      makeStudent({
        id: 'pco_4',
        firstName: 'Aiden',
        lastName: 'Shin',
        pcoPersonId: '4',
        hasAllergies: true,
      }),
    ]);

    await user.click(within(row(/Aiden/)).getByRole('button', { name: /allergic to/i }));

    const panel = await screen.findByRole('dialog');
    await waitFor(() =>
      expect(within(panel).getByText(/carries an EpiPen/)).toBeInTheDocument(),
    );
    // Still on the roster — the row is behind the panel, not replaced by it.
    expect(screen.getAllByRole('link', { name: /Aiden/ }).length).toBeGreaterThan(0);
  });

  it('lets somebody take the visitor badge off a student who is not one any more', async () => {
    const user = userEvent.setup();
    renderRoster([
      makeStudent({ id: 's1', firstName: 'Kylie', lastName: 'Novak', isVisitor: true }),
    ]);

    await user.click(within(row(/Kylie/)).getByRole('button', { name: /marked as a visitor/i }));
    await user.click(await screen.findByRole('button', { name: /not a visitor anymore/i }));

    await waitFor(() =>
      expect(updateStudent).toHaveBeenCalledWith(
        's1',
        { isVisitor: false },
        'counselor-1',
        expect.objectContaining({ id: 's1' }),
      ),
    );
  });

  it('does not follow the row link when a badge is pressed', async () => {
    const user = userEvent.setup();
    renderRoster([
      makeStudent({ id: 's1', firstName: 'Kylie', lastName: 'Novak', isVisitor: true }),
    ]);

    await user.click(within(row(/Kylie/)).getByRole('button', { name: /marked as a visitor/i }));

    // The badges sit on top of a row-wide link. If the press fell through, the
    // router would have navigated and this panel would never have opened.
    expect(await screen.findByRole('dialog')).toBeInTheDocument();
    expect(screen.getAllByRole('link', { name: /Kylie/ }).length).toBeGreaterThan(0);
  });
});

/**
 * The export, and the two ways it could quietly hand somebody the wrong file.
 *
 * Both failures are invisible in the artefact: a CSV of the whole roster looks
 * exactly like a CSV of the filtered rows, and a CSV taken while a backend was
 * down looks exactly like a complete one.
 */
describe('StudentsPage export', () => {
  const THREE = [
    makeStudent({ id: 'pco_1', firstName: 'Amara', lastName: 'Okafor', grade: 9 }),
    makeStudent({ id: 'pco_2', firstName: 'Ben', lastName: 'Cole', grade: 8 }),
    makeStudent({ id: 'a32_3', firstName: 'Chidi', lastName: 'Eze', grade: 9 }),
  ];

  async function exportButton(user = userEvent.setup()) {
    await user.click(screen.getByRole('button', { name: 'More' }));
    return screen.getByRole('button', { name: /Export CSV/ });
  }

  it('exports the rows on screen, not the whole roster', async () => {
    const user = userEvent.setup();
    renderRoster(THREE);

    await user.type(screen.getByRole('searchbox', { name: /Search/i }), 'Amara');
    await user.click(await exportButton(user));

    await waitFor(() => expect(downloadCsv).toHaveBeenCalled());
    const [filename, contents] = downloadCsv.mock.calls.at(-1)!;
    // One header row and one student, and the filename says it was narrowed.
    expect(contents.trimEnd().split('\r\n')).toHaveLength(2);
    expect(contents).toContain('Amara');
    expect(contents).not.toContain('Chidi');
    expect(filename).toMatch(/^tally-roster-\d{4}-\d{2}-\d{2}-filtered\.csv$/);
  });

  it('exports everything, unflagged, when nothing is filtered', async () => {
    const user = userEvent.setup();
    renderRoster(THREE);

    await user.click(await exportButton(user));

    await waitFor(() => expect(downloadCsv).toHaveBeenCalled());
    const [filename, contents] = downloadCsv.mock.calls.at(-1)!;
    expect(contents.trimEnd().split('\r\n')).toHaveLength(4);
    expect(filename).toMatch(/^tally-roster-\d{4}-\d{2}-\d{2}\.csv$/);
  });

  it('refuses outright when the roster read failed', async () => {
    renderRoster(THREE, {}, { rosterError: { message: 'Planning Center is unreachable' } });

    // `students` here is a local copy of unknown age. A screen can carry a
    // banner saying so; a file cannot, because it gets forwarded.
    expect(await exportButton()).toBeDisabled();
  });

  it('is disabled until the first read has settled', async () => {
    renderRoster([], {}, { rosterLoading: true, rosterSettled: false });
    expect(await exportButton()).toBeDisabled();
  });

  it('confirms before exporting a roster one backend could not answer for', async () => {
    const user = userEvent.setup();
    renderRoster(THREE, {}, {
      rosterBackends: [
        {
          backendId: 'pco',
          displayName: 'Planning Center',
          ok: true,
          error: null,
          people: 2,
          unresolved: 0,
          missing: 0,
          cached: false,
          fetchedAt: TODAY.toISOString(),
        },
        {
          backendId: 'a32',
          displayName: 'Attendees',
          ok: false,
          error: 'timed out',
          people: 1,
          unresolved: 2,
          missing: 0,
          cached: true,
          fetchedAt: new Date(2026, 2, 11).toISOString(),
        },
      ],
    });

    await user.click(await exportButton(user));

    // Nothing has been written yet — the confirmation has to come before the
    // file exists, not as a toast after it.
    expect(downloadCsv).not.toHaveBeenCalled();
    const dialog = await screen.findByRole('dialog');
    expect(dialog).toHaveTextContent('Attendees');
    expect(dialog).toHaveTextContent('timed out');
    // The students who are not rows at all get a sentence, since they cannot
    // get a column.
    expect(dialog).toHaveTextContent(/2 roster entries couldn’t be loaded/);

    await user.click(within(dialog).getByRole('button', { name: /Export anyway/ }));

    await waitFor(() => expect(downloadCsv).toHaveBeenCalled());
    const [filename, contents] = downloadCsv.mock.calls.at(-1)!;
    expect(filename).toMatch(/-partial\.csv$/);
    // And the fact travels per row, not just in the name.
    expect(contents).toContain('source_read_at');
  });

  it('writes nothing when the confirmation is declined', async () => {
    const user = userEvent.setup();
    renderRoster(THREE, {}, {
      rosterBackends: [
        {
          backendId: 'a32',
          displayName: 'Attendees',
          ok: false,
          error: 'timed out',
          people: 1,
          unresolved: 0,
          missing: 0,
          cached: true,
          fetchedAt: TODAY.toISOString(),
        },
      ],
    });

    await user.click(await exportButton(user));
    const dialog = await screen.findByRole('dialog');
    await user.click(within(dialog).getByRole('button', { name: /Try again/ }));

    expect(downloadCsv).not.toHaveBeenCalled();
  });
});

/**
 * Two buttons over the list, for what a leader does a handful of times a year.
 */
describe('StudentsPage header', () => {
  const ONE = [makeStudent({ id: 'pco_1', firstName: 'Amara', lastName: 'Okafor' })];

  it('offers both ways to add somebody behind one button', async () => {
    const user = userEvent.setup();
    renderRoster(ONE);
    expect(screen.queryByRole('button', { name: 'Add by hand' })).not.toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Add' }));
    const menu = screen.getByRole('group', { name: 'Add' });
    expect(within(menu).getByRole('button', { name: 'Add from Planning Center' })).toBeInTheDocument();

    await user.click(within(menu).getByRole('button', { name: 'Add by hand' }));

    // The editor, and only it: the menu stood down.
    await waitFor(() => expect(screen.getByRole('dialog')).toHaveAccessibleName('Add a student'));
    expect(screen.queryByRole('group', { name: 'Add' })).not.toBeInTheDocument();
  });

  it('has nothing for a viewer to add with', async () => {
    const user = userEvent.setup();
    renderRoster([makeStudent({ id: 'pco_1', firstName: 'Amara', profileComplete: false })], {}, {}, undefined, undefined, 'viewer');

    expect(screen.queryByRole('button', { name: 'Add' })).not.toBeInTheDocument();
    await user.click(tab(/^Missing info/));
    expect(within(row(/Amara/)).getByText('No contact')).toBeInTheDocument();
    expect(within(row(/Amara/)).queryByRole('button')).not.toBeInTheDocument();
  });
});

/**
 * The clear button on the search field, which was Chromium's rather than
 * Tally's: `::-webkit-search-cancel-button` is a ~10px glyph in a 48px field,
 * on the control this screen is mostly used through. `Field` carries a 44px one
 * and reserves the room for it; all it ever needed was `onClear`.
 */
describe('StudentsPage search', () => {
  it('gives the search field the app’s own clear button', async () => {
    const user = userEvent.setup();
    renderRoster([
      makeStudent({ id: 'pco_1', firstName: 'Amara', lastName: 'Okafor' }),
      makeStudent({ id: 'pco_2', firstName: 'Ben', lastName: 'Cole' }),
    ]);

    const search = screen.getByRole('searchbox', { name: 'Search' });
    await user.type(search, 'Amara');
    expect(screen.queryByRole('link', { name: /Ben/ })).not.toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Clear search' }));

    expect(search).toHaveValue('');
    expect(screen.getByRole('link', { name: /Ben/ })).toBeInTheDocument();
  });
});

describe('looking somebody up', () => {
  const church = () => [
    makeStudent({ id: 'pco_1', firstName: 'Nora', lastName: 'Madden', grade: 6, lastAttendedAt: LATELY }),
    makeStudent({ id: 'pco_2', firstName: 'Mavis', lastName: 'Cole', grade: 7, lastAttendedAt: LONG_AGO }),
    makeStudent({ id: 'pco_3', firstName: 'Mabel', lastName: 'Old', grade: 8, status: 'inactive' }),
  ];

  it('finds anybody, whichever tab and grade are open, best match first', async () => {
    const user = userEvent.setup();
    renderRoster(church());
    await user.click(screen.getByRole('button', { name: '6th grade' }));

    await user.type(screen.getByRole('searchbox', { name: 'Search' }), 'ma');

    expect(names()).toEqual(['Mavis Cole, 7th grade', 'Mabel Old, 8th grade', 'Nora Madden, 6th grade']);
    expect(screen.getByRole('heading', { name: '3 matches' })).toBeInTheDocument();
    // No heading says the grade here, so the tile does.
    expect(within(row(/Mavis/)).getByText('7th')).toBeInTheDocument();
    // None of the lists is what is on screen.
    for (const lit of [/^Coming lately/, /^Everyone/, /^6th grade/]) {
      expect(tab(lit)).toHaveAttribute('aria-pressed', 'false');
    }
  });

  it('ends when a list is asked for', async () => {
    const user = userEvent.setup();
    renderRoster(church());
    const box = screen.getByRole('searchbox', { name: 'Search' });
    await user.type(box, 'ma');
    await user.click(tab(/^Everyone/));
    expect(box).toHaveValue('');
    expect(names()).toEqual(['Nora Madden, 6th grade', 'Mavis Cole, 7th grade']);
  });

  it('offers to add a name nobody has', async () => {
    const user = userEvent.setup();
    renderRoster(church());
    await user.type(screen.getByRole('searchbox', { name: 'Search' }), 'zzz');
    expect(screen.getByText('Nobody by that name')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Add by hand' }));
    expect(await screen.findByRole('dialog')).toHaveAccessibleName('Add a student');
  });
});

describe('StudentsPage, in another language', () => {
  it('names the page and marks a birthday in the reader’s language', () => {
    // The heading was a literal beside a `Students.title` nobody read, and
    // the cake badge said Today in every language.
    renderRoster(
      [makeStudent({ id: 'pco_7', firstName: 'Bea', lastName: 'Okafor', pcoPersonId: '7', birthday: '03-14' })],
      {},
      {},
      'zh-Hant',
    );

    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('學生');
    expect(screen.queryByText('Today')).not.toBeInTheDocument();
    expect(within(row(/Bea/)).getAllByText('今天').length).toBeGreaterThan(0);
  });
});
