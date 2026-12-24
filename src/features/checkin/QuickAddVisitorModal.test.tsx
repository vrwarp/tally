/**
 * The door form, and the one thing that was allowed to grow on it.
 *
 * Journey 3 is a promise about a queue: three fields, one button, and nothing
 * between a thumb and Save. The parent contact is the exception, and the whole
 * of what these assert is that it stays an exception — closed until asked for,
 * skippable once open, and never able to turn a check-in into a failure.
 */
import { render, screen, waitFor } from '@/test/rtl';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ToastProvider } from '@/context/ToastProvider';
import { QuickAddVisitorModal } from '@/features/checkin/QuickAddVisitorModal';
import { makeEvent } from '../../../tests/factories';

const quickAddAndCheckIn = vi.fn();
const recordVisitorParent = vi.fn();

vi.mock('@/services/attendance', () => ({
  quickAddAndCheckIn: (...args: unknown[]) => quickAddAndCheckIn(...args),
}));

vi.mock('@/services/functions', () => ({
  recordVisitorParent: (...args: unknown[]) => recordVisitorParent(...args),
}));

const EVENT = makeEvent({ id: 'friday-today' });

function open(props: { suggestedGrade?: 3 | null } = {}) {
  render(
    <ToastProvider>
      <QuickAddVisitorModal open onClose={() => {}} event={EVENT} uid="counselor-uid" {...props} />
    </ToastProvider>,
  );
}

async function typeVisitor(user: ReturnType<typeof userEvent.setup>) {
  await user.type(screen.getByLabelText(/^first name/i), 'Robin');
  await user.type(screen.getByLabelText(/^last name/i), 'Fields');
}

beforeEach(() => {
  quickAddAndCheckIn.mockResolvedValue('student-1');
  recordVisitorParent.mockResolvedValue({ data: { status: 'recorded', last4: '3344' } });
});

describe('the door form', () => {
  it('opens on three fields and nothing about an adult', () => {
    open();
    expect(screen.getByLabelText(/^first name/i)).toBeInTheDocument();
    expect(screen.getByLabelText(/^last name/i)).toBeInTheDocument();
    expect(screen.getByLabelText(/grade/i)).toBeInTheDocument();
    // The section exists as an offer, not as fields: a counselor with six people
    // waiting reads three boxes.
    expect(screen.queryByLabelText(/adult/i)).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: /add a contact/i })).toBeInTheDocument();
  });

  it('saves and checks in with no parent, exactly as it always did', async () => {
    const user = userEvent.setup();
    open();
    await typeVisitor(user);
    await user.click(screen.getByRole('button', { name: /save & check in/i }));

    await waitFor(() => expect(quickAddAndCheckIn).toHaveBeenCalledTimes(1));
    expect(quickAddAndCheckIn.mock.calls[0]![0]).toMatchObject({
      draft: { firstName: 'Robin', lastName: 'Fields' },
    });
    expect(recordVisitorParent).not.toHaveBeenCalled();
  });
});

describe('the grade it opens on', () => {
  it('is no grade when the gathering has nobody to judge by', () => {
    open();
    expect(screen.getByLabelText(/grade/i)).toHaveValue('');
  });

  it('is the one the gathering suggests', async () => {
    const user = userEvent.setup();
    open({ suggestedGrade: 3 });
    expect(screen.getByLabelText(/grade/i)).toHaveValue('3');
    await typeVisitor(user);
    await user.click(screen.getByRole('button', { name: /save & check in/i }));
    await waitFor(() => expect(quickAddAndCheckIn).toHaveBeenCalledTimes(1));
    expect(quickAddAndCheckIn.mock.calls[0]![0].draft.grade).toBe(3);
  });
});

describe('gender and birthday', () => {
  const save = (user: ReturnType<typeof userEvent.setup>) =>
    user.click(screen.getByRole('button', { name: /save & check in/i }));

  it('opens on both blank, and sends neither when left alone', async () => {
    const user = userEvent.setup();
    open();
    expect(screen.getByLabelText(/gender/i)).toHaveValue('');
    expect(screen.getByLabelText(/birthday/i)).toHaveValue('');

    await typeVisitor(user);
    await save(user);

    await waitFor(() => expect(quickAddAndCheckIn).toHaveBeenCalledTimes(1));
    expect(quickAddAndCheckIn.mock.calls[0]![0]).toMatchObject({
      draft: { gender: null, birthday: null },
    });
  });

  it('sends a gender and a whole birthday when given', async () => {
    const user = userEvent.setup();
    open();
    await typeVisitor(user);
    await user.selectOptions(screen.getByLabelText(/gender/i), 'female');
    await user.type(screen.getByLabelText(/birthday/i), '03142015');
    await save(user);

    await waitFor(() => expect(quickAddAndCheckIn).toHaveBeenCalledTimes(1));
    expect(quickAddAndCheckIn.mock.calls[0]![0]).toMatchObject({
      draft: { gender: 'female', birthday: '2015-03-14' },
    });
  });

  it('takes a birthday without a year', async () => {
    const user = userEvent.setup();
    open();
    await typeVisitor(user);
    await user.type(screen.getByLabelText(/birthday/i), '0314');
    await save(user);

    await waitFor(() => expect(quickAddAndCheckIn).toHaveBeenCalledTimes(1));
    expect(quickAddAndCheckIn.mock.calls[0]![0]).toMatchObject({ draft: { birthday: '03-14' } });
  });

  it('refuses half a date rather than guessing, and keeps the sheet open', async () => {
    const user = userEvent.setup();
    open();
    await typeVisitor(user);
    await user.type(screen.getByLabelText(/birthday/i), '03');
    await save(user);

    expect(await screen.findByText(/half a date/i)).toBeInTheDocument();
    expect(quickAddAndCheckIn).not.toHaveBeenCalled();
  });
});

describe('the contact', () => {
  it('opens with the surname already carried across', async () => {
    const user = userEvent.setup();
    open();
    await typeVisitor(user);
    await user.click(screen.getByRole('button', { name: /add a contact/i }));

    expect(screen.getByLabelText(/adult’s last name/i)).toHaveValue('Fields');
    expect(screen.getByLabelText(/adult’s first name/i)).toHaveValue('');
  });

  it('lets a counselor open it, type nothing, and still save', async () => {
    // The parent walked off. Opening a section is not answering it, and a
    // required field nobody asked for would strand somebody at a door.
    const user = userEvent.setup();
    open();
    await typeVisitor(user);
    await user.click(screen.getByRole('button', { name: /add a contact/i }));
    await user.clear(screen.getByLabelText(/adult’s last name/i));
    await user.click(screen.getByRole('button', { name: /save & check in/i }));

    await waitFor(() => expect(quickAddAndCheckIn).toHaveBeenCalledTimes(1));
    expect(recordVisitorParent).not.toHaveBeenCalled();
  });

  it('refuses a name with no number behind it', async () => {
    const user = userEvent.setup();
    open();
    await typeVisitor(user);
    await user.click(screen.getByRole('button', { name: /add a contact/i }));
    await user.type(screen.getByLabelText(/adult’s first name/i), 'Dana');
    await user.click(screen.getByRole('button', { name: /save & check in/i }));

    expect(await screen.findByText(/10-digit number/i)).toBeInTheDocument();
    // Nothing was written: a half-answered parent must not cost the child their
    // check-in, and it must not be silently dropped either.
    expect(quickAddAndCheckIn).not.toHaveBeenCalled();
  });

  it('sends the adult after the child, and only after', async () => {
    const user = userEvent.setup();
    open();
    await typeVisitor(user);
    await user.click(screen.getByRole('button', { name: /add a contact/i }));
    await user.type(screen.getByLabelText(/adult’s first name/i), 'Dana');
    await user.type(screen.getByLabelText(/adult’s phone/i), '5550103344');
    await user.click(screen.getByRole('button', { name: /save & check in/i }));

    await waitFor(() => expect(recordVisitorParent).toHaveBeenCalledTimes(1));
    expect(recordVisitorParent.mock.calls[0]![0]).toMatchObject({
      // The id the quick-add came back with — the record has to name a student
      // that exists, which is why this cannot be fired alongside the write.
      studentId: 'student-1',
      eventId: 'friday-today',
      guardian: { firstName: 'Dana', lastName: 'Fields', phone: '5550103344' },
    });
    expect(recordVisitorParent.mock.calls[0]![0].registrationId).toMatch(/^[A-Za-z0-9-]{20,64}$/);
  });

  it('says the contact failed without saying the check-in did', async () => {
    recordVisitorParent.mockRejectedValue(new Error('offline'));
    const user = userEvent.setup();
    open();
    await typeVisitor(user);
    await user.click(screen.getByRole('button', { name: /add a contact/i }));
    await user.type(screen.getByLabelText(/adult’s first name/i), 'Dana');
    await user.type(screen.getByLabelText(/adult’s phone/i), '5550103344');
    await user.click(screen.getByRole('button', { name: /save & check in/i }));

    // The child is on the roster whatever happens next, so the sentence names
    // what actually did not land. "Could not save Robin" would send a counselor
    // back to add a student who is already there.
    expect(await screen.findByText(/details did not save/i)).toBeInTheDocument();
    expect(screen.queryByText(/could not save Robin/i)).not.toBeInTheDocument();
  });

  it('drops what was typed when the section is removed', async () => {
    const user = userEvent.setup();
    open();
    await typeVisitor(user);
    await user.click(screen.getByRole('button', { name: /add a contact/i }));
    await user.type(screen.getByLabelText(/adult’s first name/i), 'Dana');
    await user.type(screen.getByLabelText(/adult’s phone/i), '5550103344');
    await user.click(screen.getByRole('button', { name: /remove/i }));
    await user.click(screen.getByRole('button', { name: /save & check in/i }));

    await waitFor(() => expect(quickAddAndCheckIn).toHaveBeenCalledTimes(1));
    // What is on screen is what will be sent. A number behind a closed panel
    // reaching the server would be the worst kind of surprise on this screen.
    expect(recordVisitorParent).not.toHaveBeenCalled();
  });
});

describe('a question before saving', () => {
  it('is asked before the sheet closes, toasts or writes, and the save waits on it', async () => {
    // What the page hands in for a past gathering. Nothing may happen until it
    // has been answered — a "no" has to leave the counselor at the form, not
    // at a toast saying the visitor was added.
    const user = userEvent.setup();
    const onClose = vi.fn();
    const onAdded = vi.fn();
    let held: (() => Promise<void>) | null = null;
    const confirm = vi.fn(async (_change: unknown, run: () => Promise<void>) => {
      held = run;
    });
    render(
      <ToastProvider>
        <QuickAddVisitorModal
          open
          onClose={onClose}
          event={EVENT}
          uid="counselor-uid"
          onAdded={onAdded}
          confirm={confirm}
        />
      </ToastProvider>,
    );
    await typeVisitor(user);
    await user.click(screen.getByRole('button', { name: /save & check in/i }));

    expect(confirm).toHaveBeenCalledWith({ kind: 'checkIn', name: 'Robin Fields' }, expect.any(Function));
    expect(onClose).not.toHaveBeenCalled();
    expect(onAdded).not.toHaveBeenCalled();
    expect(quickAddAndCheckIn).not.toHaveBeenCalled();
    expect(screen.queryByText(/added and checked in/i)).not.toBeInTheDocument();

    await held!();

    expect(onClose).toHaveBeenCalledTimes(1);
    expect(onAdded).toHaveBeenCalledWith('Robin Fields');
    expect(quickAddAndCheckIn).toHaveBeenCalledTimes(1);
  });
});

describe('what was typed', () => {
  it('survives the page handing down a fresh event object and a cleared search', async () => {
    // Neither is rare on a live page: the events listener maps every snapshot
    // to new objects for the same night, and a searched check-in landing on a
    // laptop empties the search box behind the sheet. Neither is a reason to
    // empty a half-typed visitor.
    const user = userEvent.setup();
    const { rerender } = render(
      <ToastProvider>
        <QuickAddVisitorModal
          open
          onClose={() => {}}
          event={EVENT}
          uid="counselor-uid"
          initialName="ro"
        />
      </ToastProvider>,
    );
    // The letters from the search box arrive as the first name.
    expect(screen.getByLabelText(/^first name/i)).toHaveValue('ro');

    await user.clear(screen.getByLabelText(/^first name/i));
    await user.type(screen.getByLabelText(/^first name/i), 'Robin');
    await user.type(screen.getByLabelText(/^last name/i), 'Fields');
    await user.selectOptions(screen.getByLabelText(/grade/i), '11');
    await user.click(screen.getByRole('button', { name: /add a contact/i }));
    await user.type(screen.getByLabelText(/adult’s first name/i), 'Dana');

    rerender(
      <ToastProvider>
        <QuickAddVisitorModal
          open
          onClose={() => {}}
          event={{ ...EVENT }}
          uid="counselor-uid"
          initialName=""
        />
      </ToastProvider>,
    );

    expect(screen.getByLabelText(/^first name/i)).toHaveValue('Robin');
    expect(screen.getByLabelText(/^last name/i)).toHaveValue('Fields');
    expect(screen.getByLabelText(/grade/i)).toHaveValue('11');
    expect(screen.getByLabelText(/adult’s first name/i)).toHaveValue('Dana');
  });
});
