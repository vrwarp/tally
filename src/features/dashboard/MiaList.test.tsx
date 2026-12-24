/**
 * What the MIA list hands to a leader who is about to start phoning.
 *
 * The bug pinned here left the app: the clipboard copy goes into the team
 * group chat, and with one student on the list it pasted "Follow-up — 1
 * students we have not seen" — while the toast fired by the same press said
 * "Copied 1 name". Two strings about the same press, disagreeing, one of them
 * in front of the whole team.
 */
import { render, screen } from '@/test/rtl';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { MiaList } from '@/features/dashboard/MiaList';
import { ParentContactHost } from '@/features/students/ParentContactHost';
import { invalidatePersonDetails } from '@/hooks/usePersonDetails';
import { makeStudent } from '../../../tests/factories';
import type { MiaStudent } from '@/types';

const getPersonDetails = vi.hoisted(() => vi.fn());
const setParentContact = vi.hoisted(() => vi.fn());
const addParent = vi.hoisted(() => vi.fn());

vi.mock('@/services/functions', () => ({ getPersonDetails, setParentContact, addParent }));
vi.mock('@/context/toastContext', () => ({ useToast: () => ({ show: vi.fn() }) }));
vi.mock('@/context/dataContext', () => ({ useData: () => ({ refreshRoster: vi.fn() }) }));

const writeText = vi.hoisted(() => vi.fn());

function mia(first: string, last: string, id: string): MiaStudent {
  return {
    student: makeStudent({ id, firstName: first, lastName: last, grade: 8 }),
    consecutiveMisses: 3,
    lastAttendedAt: new Date('2026-01-09T19:30:00'),
    lastAttendedEventTitle: 'Friday Fellowship',
    gatheringKey: 'friday',
    gatheringTitle: 'Friday Fellowship',
    alsoMissingCount: 0,
  };
}

function mount(items: MiaStudent[], onResolve?: (item: MiaStudent) => void) {
  return render(
    <MemoryRouter>
      <ParentContactHost>
        <MiaList
          items={items}
          threshold={3}
          gatheringTitle="Friday Fellowship"
          gatheringKey="friday"
          onResolve={onResolve}
        />
      </ParentContactHost>
    </MemoryRouter>,
  );
}

describe('a row released this session', () => {
  const zoe = mia('Zoe', 'Park', 'zoe');
  const releases = new Map([['friday:zoe', { item: zoe, reason: 'moved-on' as const }]]);
  const show = (gatheringKey: string) =>
    render(
      <MemoryRouter>
        <ParentContactHost>
          <MiaList
            items={[]}
            threshold={3}
            gatheringTitle="Sunday School"
            gatheringKey={gatheringKey}
            sessionReleases={releases}
          />
        </ParentContactHost>
      </MemoryRouter>,
    );

  it('does not follow the reader onto another gathering’s page', () => {
    // A Friday release read on the Sunday page is somebody else's resolution,
    // and its Undo would undo the Friday one.
    show('sunday');
    expect(screen.queryByText('Zoe Park')).not.toBeInTheDocument();
  });

  it('stays on the page it was made on', () => {
    show('friday');
    expect(screen.getByText('Zoe Park')).toBeInTheDocument();
  });
});

describe('MiaList', () => {
  beforeEach(() => {
    invalidatePersonDetails();
    getPersonDetails.mockResolvedValue({ data: null });
    writeText.mockReset();
    writeText.mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText },
      configurable: true,
      writable: true,
    });
  });

  it('counts one student as a student in the text it puts on the clipboard', async () => {
    mount([mia('Bree', 'Sandoval', 'pco:1')]);

    await userEvent.click(screen.getByRole('button', { name: 'Copy list' }));

    expect(writeText).toHaveBeenCalledTimes(1);
    const pasted = writeText.mock.calls[0]![0] as string;
    expect(pasted).toContain('Follow-up — 1 student we have not seen:');
    expect(pasted).not.toContain('1 students');
  });

  it('still says students when there is more than one', async () => {
    mount([mia('Bree', 'Sandoval', 'pco:1'), mia('Hana', 'Yamamoto', 'pco:2')]);

    await userEvent.click(screen.getByRole('button', { name: 'Copy list' }));

    expect(writeText.mock.calls[0]![0]).toContain('Follow-up — 2 students we have not seen:');
  });

  it('says in one line how long, and where else they have been', () => {
    const seen = { title: 'Sunday School', at: new Date('2026-01-25T10:00:00') };
    mount([
      mia('Ann', 'Ames', 'a'),
      { ...mia('Bea', 'Boyd', 'b'), seenElsewhere: seen },
      { ...mia('Cal', 'Cole', 'c'), notSeenAnywhereSince: new Date('2026-01-09T19:30:00') },
    ]);
    const rows = screen.getAllByRole('listitem');
    expect(rows[0]).toHaveTextContent('Missed 3, last here Jan 9');
    expect(rows[1]).toHaveTextContent('Missed 3, seen at Sunday School on Jan 25');
    expect(rows[2]).toHaveTextContent('Missed 3, not seen anywhere since Jan 9');
  });

  /*
   * One button a row. Ending the last question anybody was asking about a child
   * is a step further in than phoning their family.
   */
  it('offers to stop expecting somebody only once it is asked to', async () => {
    const onResolve = vi.fn();
    const bree = mia('Bree', 'Sandoval', 'pco:1');
    mount([bree], onResolve);
    expect(screen.queryByRole('button', { name: /No longer expected/ })).toBeNull();

    await userEvent.click(screen.getByRole('button', { name: 'Stop expecting someone' }));
    await userEvent.click(screen.getByRole('button', { name: 'No longer expected — Bree Sandoval' }));
    expect(onResolve).toHaveBeenCalledWith(bree);

    await userEvent.click(screen.getByRole('button', { name: 'Done' }));
    expect(screen.queryByRole('button', { name: /No longer expected/ })).toBeNull();
  });

  it('offers it to nobody who may not release', () => {
    mount([mia('Bree', 'Sandoval', 'pco:1')]);
    expect(screen.queryByRole('button', { name: 'Stop expecting someone' })).toBeNull();
  });
});
