/**
 * Who is coming on the retreat.
 *
 * With `requiresRsvp` set this list *is* the check-in roster, so the screen is
 * built for the two things that actually change it: adding a batch of students
 * off a sign-up sheet, and moving one student between going, maybe and no as
 * they make up their mind. Success is visible in the live data, so only failures
 * raise a toast.
 *
 * A declined student keeps their row rather than being removed. `no` is often
 * reversed by a parent a day later, and a row that vanished would have to be
 * found and re-added from scratch.
 *
 * ## The two controls on a row, and why they are sized the way they are
 *
 * Going / Maybe / No used to be three segments packed into one strip with no
 * gap between them: 44px tall, and "No" about 38px wide, so the smallest target
 * on the row was the one that does the most damage. With `requiresRsvp` set, a
 * student on `no` fails the eligibility gate — they are not on the predictive
 * roster and search does not find them either, so a mis-tap on a Tuesday is a
 * teenager standing at the coach on Friday who does not exist in the app. The
 * three are equal-width, spaced and 48px now.
 *
 * Removing is the other write that cannot be seen afterwards: the row that
 * would have reported it is the row that just disappeared. So it is the one
 * place in this file that raises a toast on success, and the toast carries the
 * Undo — one tap, restoring the status the student had rather than a bare `yes`.
 */
import { memo, useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  Button,
  Card,
  CardHeader,
  EmptyState,
  ErrorBanner,
  Modal,
  SkeletonRows,
  StatTile,
} from '@/components/ui';
import { useAuth } from '@/context/authContext';
import { useData } from '@/context/dataContext';
import { useToast } from '@/context/toastContext';
import { useRsvps } from '@/hooks/useAttendance';
import { createSearchMatcher, sortByName } from '@/lib/utils';
import { cn } from '@/lib/cn';
import { isPermissionDenied } from '@/lib/permissionDenied';
import { gradeLabel } from '@/lib/grades';
import { addRsvps, removeRsvp, setRsvpStatus } from '@/services/rsvps';
import { studentFullName, type Rsvp, type RsvpStatus, type Student, type TallyEvent } from '@/types';
import { useTranslations } from 'use-intl';
import { useGrades } from '@/hooks/usePureStrings';

const STATUS_OPTIONS: { value: RsvpStatus; label: 'statusYes' | 'statusMaybe' | 'statusNo'; active: string }[] = [
  { value: 'yes', label: 'statusYes', active: 'bg-present-500/20 text-present-400 ring-present-500/40' },
  { value: 'maybe', label: 'statusMaybe', active: 'bg-warn-500/20 text-warn-400 ring-warn-500/40' },
  { value: 'no', label: 'statusNo', active: 'bg-ink-700 text-ink-100 ring-ink-600' },
];

/**
 * How long the undo stays up.
 *
 * Longer than an ordinary toast, because this one is not a receipt — it is the
 * only way back from a write that took the row reporting it off the screen.
 */
const UNDO_MS = 8000;

/**
 * What the add-students dialog works from while it is shut.
 *
 * One shared array rather than a fresh `[]` on every closed render. Nothing
 * downstream compares these by identity, so this buys an allocation rather
 * than a correctness property — but a dialog that is shut almost all the time
 * may as well hand back the same empty list it handed back last time.
 */
const EMPTY_STUDENTS: readonly Student[] = [];

interface RsvpRow {
  rsvp: Rsvp;
  /** Null when the student record is gone but the RSVP document survived. */
  student: Student | null;
  name: string;
}

/**
 * One name on the sheet, redrawn only when its own tick changes.
 *
 * Ticking a student, and every letter typed in the search box, redrew all ~500
 * candidates.
 */
const CandidateRow = memo(function CandidateRow({
  student,
  checked,
  onToggle,
}: {
  student: Student;
  checked: boolean;
  onToggle: (studentId: string) => void;
}) {
  const grades = useGrades();

  return (
    <li>
      <button
        type="button"
        role="checkbox"
        aria-checked={checked}
        onClick={() => onToggle(student.id)}
        className={cn(
          'flex min-h-14 w-full items-center gap-3 rounded-xl px-3 py-2 text-left ring-1 transition-colors',
          checked
            ? 'bg-brand-500/15 ring-brand-500/40'
            : 'bg-ink-950 ring-ink-800 active:bg-ink-800',
        )}
      >
        <span
          aria-hidden="true"
          className={cn(
            'flex size-6 shrink-0 items-center justify-center rounded-md text-xs font-bold ring-1',
            checked
              ? 'bg-brand-500 text-white ring-brand-400'
              : 'bg-ink-900 text-transparent ring-ink-700',
          )}
        >
          ✓
        </span>
        <span className="min-w-0 flex-1 truncate text-sm font-semibold text-ink-100">
          {studentFullName(student)}
        </span>
        <span className="shrink-0 text-xs text-ink-500">
          {gradeLabel(grades, student) ?? grades('none')}
        </span>
      </button>
    </li>
  );
});

function AddStudentsModal({
  open,
  onClose,
  candidates,
  onAdd,
}: {
  open: boolean;
  onClose: () => void;
  candidates: readonly Student[];
  onAdd: (studentIds: string[]) => Promise<void>;
}) {
  const t = useTranslations('Rsvp');
  const tCommon = useTranslations('Common');
  const tErrors = useTranslations('Errors');
  const [query, setQuery] = useState('');
  const [selected, setSelected] = useState<ReadonlySet<string>>(() => new Set());
  const [saving, setSaving] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);

  /*
   * Nothing is filtered, and nothing below is rendered, until somebody opens this.
   *
   * The `<dialog>` stays mounted so `Modal` keeps its layout effect, its
   * dirty-tracking listener and its trailing-click guard — but a mounted shut
   * dialog was still building a matcher and walking all ~500 candidates on every
   * render of the RSVP card, including every status tap on a row, for a list
   * nobody was looking at. On the old Androids this runs on that is real time
   * spent on the one screen that has to stay quick.
   */
  const visible = useMemo(() => {
    if (!open) return EMPTY_STUDENTS;
    const matcher = createSearchMatcher(query);
    return candidates.filter((student) => matcher.matches(student.searchName));
  }, [open, candidates, query]);

  const toggle = useCallback((studentId: string) => {
    setSelected((current) => {
      const next = new Set(current);
      if (next.has(studentId)) next.delete(studentId);
      else next.add(studentId);
      return next;
    });
  }, []);

  const close = () => {
    setQuery('');
    setSelected(new Set());
    setFailure(null);
    onClose();
  };

  const submit = async () => {
    setSaving(true);
    setFailure(null);
    try {
      await onAdd([...selected]);
      close();
    } catch (cause) {
      // The sheet stays up with the ticks on it: thirty names are not a thing to
      // ask for twice. Said in here because the dialog covers any toast.
      setFailure(isPermissionDenied(cause) ? tErrors('changeRefused') : t('addFailed'));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal
      open={open}
      onClose={close}
      title={t('addTitle')}
      description={t('addDescription')}
      footer={
        <>
          <Button variant="secondary" size="lg" onClick={close}>
            {tCommon('cancel')}
          </Button>
          <Button
            size="lg"
            loading={saving}
            disabled={selected.size === 0}
            onClick={() => void submit()}
          >
            {t('addCount', { count: selected.size })}
          </Button>
        </>
      }
    >
      {/*
        The whole sheet, only once it is up.

        `Modal` itself stays mounted — it owns the `showModal()`/`close()`
        pairing, the dirty-tracking listener and the trailing-click guard, and
        taking it out from under itself would change all three. Its contents are
        another matter: ~500 candidate rows were being built into a shut dialog on
        every render of the RSVP card. The caret still lands in the search box on
        open, because `Modal` hunts for the first field in a layout effect keyed on
        `open`, which runs after the render that put the input there.
      */}
      {open ? (
        <div className="flex flex-col gap-3">
          {failure ? <ErrorBanner message={failure} /> : null}
          <input
            type="search"
            inputMode="search"
            autoCapitalize="off"
            autoCorrect="off"
            autoComplete="off"
            spellCheck={false}
            aria-label={t('searchAria')}
            placeholder={t('searchPlaceholder')}
            value={query}
            onChange={(changed) => setQuery(changed.target.value)}
            className="min-h-12 w-full rounded-xl bg-ink-950 px-3 text-ink-100 ring-1 ring-ink-700 placeholder:text-ink-500 focus:outline-none focus:ring-2 focus:ring-brand-400"
          />

          {visible.length === 0 ? (
            <EmptyState
              title={candidates.length === 0 ? t('allAddedTitle') : t('noMatchTitle')}
              description={
                candidates.length === 0
                  ? undefined
                  : t('allAddedBody')
              }
            />
          ) : (
            <ul className="flex flex-col gap-2">
              {visible.map((student) => (
                <CandidateRow
                  key={student.id}
                  student={student}
                  checked={selected.has(student.id)}
                  onToggle={toggle}
                />
              ))}
            </ul>
          )}
        </div>
      ) : null}
    </Modal>
  );
}

interface AnswerRowProps {
  /** The RSVP's own id, which is how the handlers find their row again. */
  id: string;
  /** Null when the student record is gone but the RSVP document survived. */
  student: Student | null;
  name: string;
  rsvpStatus: RsvpStatus;
  /** On `no`, on an event whose roster is this list. */
  offRoster: boolean;
  readOnly: boolean;
  removing: boolean;
  saving: boolean;
  onStatus: (id: string, status: RsvpStatus) => void;
  onRemove: (id: string) => void;
}

/**
 * One student's answer, redrawn only when that answer changes.
 *
 * A status tap used to redraw every row on the list — five translated labels
 * and four buttons each — three times over: once as it went pending, once when
 * the snapshot landed and once as it cleared. The fields rather than the RSVP
 * itself, because every snapshot decodes the whole list into new objects.
 */
const AnswerRow = memo(function AnswerRow({
  id,
  student,
  name,
  rsvpStatus,
  offRoster,
  readOnly,
  removing,
  saving,
  onStatus,
  onRemove,
}: AnswerRowProps) {
  const grades = useGrades();
  const t = useTranslations('Rsvp');

  return (
    /*
     * One line where there is a pointer, two where there is a thumb.
     *
     * `order` rather than a second copy of the remove button: the
     * segmented control takes the whole width below `lg`, which
     * wraps it under the name, and moves between the name and the ×
     * above it. One button, one accessible name, both layouts.
     */
    <li className="flex flex-wrap items-center gap-2 rounded-xl bg-ink-950 p-3 ring-1 ring-ink-800">
      <div className="order-1 min-w-0 flex-1">
        <p className="flex items-baseline gap-2">
          <span className="truncate font-semibold text-ink-50">{name}</span>
          {student ? (
            <span className="shrink-0 text-xs text-ink-500">
              {gradeLabel(grades, student) ?? grades('none')}
            </span>
          ) : null}
        </p>
        {/* Said on the row it is true of, because with `requiresRsvp`
            a declined student is not merely marked — they are off
            the check-in roster and search will not find them. */}
        {offRoster ? (
          <p className="mt-0.5 text-xs text-ink-500">{t('notOnRoster')}</p>
        ) : null}
      </div>

      {readOnly ? (
        /* The answer as a word, where the three buttons would be. */
        <span className="order-2 shrink-0 text-sm font-semibold text-ink-300">
          {t(STATUS_OPTIONS.find((option) => option.value === rsvpStatus)?.label ?? 'statusMaybe')}
        </span>
      ) : (
        <>
          <button
            type="button"
            onClick={() => onRemove(id)}
            disabled={removing}
            aria-label={t('removeAria', { name })}
            className="order-2 -mr-1 flex size-11 shrink-0 items-center justify-center rounded-xl text-xl leading-none text-ink-500 hover:bg-ink-800 active:bg-ink-800 disabled:opacity-50 lg:order-3"
          >
            <span aria-hidden="true">×</span>
          </button>

          {/*
            Three equal columns with air between them, 48px tall.
            "No" is the destructive third — it takes a student off the
            roster entirely on an RSVP-only event — and it used to be
            the smallest target on the row.
          */}
          <div
            role="group"
            aria-label={t('rsvpForAria', { name })}
            className="order-3 grid w-full max-w-xs grid-cols-3 gap-2 lg:order-2 lg:w-64 lg:shrink-0"
          >
            {STATUS_OPTIONS.map((option) => {
              const active = rsvpStatus === option.value;
              return (
                <button
                  key={option.value}
                  type="button"
                  aria-pressed={active}
                  aria-label={t('statusOptionAria', { option: t(option.label), name })}
                  disabled={saving}
                  onClick={() => onStatus(id, option.value)}
                  className={cn(
                    'min-h-12 w-full rounded-xl px-2 text-sm font-semibold ring-1',
                    'transition-colors disabled:opacity-50 pointer-fine:min-h-10',
                    active
                      ? option.active
                      : 'bg-ink-900 text-ink-400 ring-ink-800 hover:bg-ink-800 hover:text-ink-200 active:bg-ink-800',
                  )}
                >
                  {t(option.label)}
                </button>
              );
            })}
          </div>
        </>
      )}
    </li>
  );
});

export interface RsvpManagerProps {
  event: TallyEvent;
}

export function RsvpManager({ event }: RsvpManagerProps) {
  const t = useTranslations('Rsvp');
  const tErrors = useTranslations('Errors');
  const { students, canOn } = useData();
  const { user } = useAuth();
  // Anybody on it reads who is coming; a leader answers for them.
  const readOnly = !canOn(event, 'core');
  const { show } = useToast();
  const { rsvps, loading, error } = useRsvps(event.id);

  const [addOpen, setAddOpen] = useState(false);
  const [pending, setPending] = useState<ReadonlySet<string>>(() => new Set());
  const [announcement, setAnnouncement] = useState('');
  // Guarding on a ref rejects a double-tap before React has re-rendered.
  const inFlight = useRef(new Set<string>());

  const studentsById = useMemo(
    () => new Map(students.map((student) => [student.id, student])),
    [students],
  );

  const rows = useMemo<RsvpRow[]>(() => {
    return rsvps
      .map((rsvp) => {
        const student = studentsById.get(rsvp.studentId) ?? null;
        return {
          rsvp,
          student,
          name: student ? studentFullName(student) : t('formerStudent'),
        };
      })
      .sort((a, b) =>
        a.student && b.student ? sortByName(a.student, b.student) : a.name.localeCompare(b.name),
      );
  }, [rsvps, studentsById, t]);

  const summary = useMemo(
    () => ({
      going: rows.filter((row) => row.rsvp.status === 'yes').length,
      maybe: rows.filter((row) => row.rsvp.status === 'maybe').length,
      declined: rows.filter((row) => row.rsvp.status === 'no').length,
    }),
    [rows],
  );

  /*
   * Who is left to add — worked out only once the dialog that asks is up.
   *
   * Sorting ~500 names by surname is the expensive half, and until the dialog
   * opens nobody can see the result: the sheet is not rendered while shut. So
   * the work moves to the tap that opens it, which is one frame the leader is
   * already waiting on, and off every roster update and status tap, which are
   * frames they are not.
   *
   * The gate cannot change what that leader reads on the way in. `addOpen` is a
   * dependency, so the first render with the sheet up is also the first render
   * with the real list in hand — the "everybody is already on the list" title,
   * which branches on `candidates.length === 0`, is decided from the full list
   * and not from the placeholder.
   */
  const candidates = useMemo(() => {
    if (!addOpen) return EMPTY_STUDENTS;
    const onList = new Set(rsvps.map((rsvp) => rsvp.studentId));
    return students
      .filter((student) => student.status === 'active' && !onList.has(student.id))
      .sort(sortByName);
  }, [addOpen, students, rsvps]);

  const run = async (key: string, action: () => Promise<void>, failure: string) => {
    if (!user || inFlight.current.has(key)) return;
    inFlight.current.add(key);
    setPending((current) => new Set(current).add(key));
    try {
      await action();
    } catch (cause) {
      show(isPermissionDenied(cause) ? tErrors('changeRefused') : failure, { tone: 'error' });
    } finally {
      inFlight.current.delete(key);
      setPending((current) => {
        const next = new Set(current);
        next.delete(key);
        return next;
      });
    }
  };

  const handleStatus = (row: RsvpRow, status: RsvpStatus) => {
    if (!user || row.rsvp.status === status) return;
    void run(
      `${row.rsvp.studentId}:status`,
      () => setRsvpStatus(event.id, row.rsvp.studentId, status, user.uid),
      t('updateFailed', { name: row.name }),
    );
  };

  /** Puts back exactly what was removed, `maybe` and `no` included. */
  const restore = async (row: RsvpRow, status: RsvpStatus, uid: string) => {
    try {
      await addRsvps(event.id, [row.rsvp.studentId], uid, status);
      setAnnouncement(t('putBack', { name: row.name }));
    } catch {
      show(t('putBackFailed', { name: row.name }), { tone: 'error' });
    }
  };

  const handleRemove = (row: RsvpRow) => {
    const actor = user;
    if (!actor) return;
    // Read now: by the time the toast is pressed this row is gone from `rows`.
    const previous = row.rsvp.status;

    void run(
      `${row.rsvp.studentId}:remove`,
      async () => {
        await removeRsvp(event.id, row.rsvp.studentId);
        setAnnouncement(t('removedAnnounce', { name: row.name }));
        show(t('removedToast', { name: row.name }), {
          tone: 'info',
          durationMs: UNDO_MS,
          action: { label: t('undo'), onPress: () => void restore(row, previous, actor.uid) },
        });
      },
      t('removeFailed', { name: row.name }),
    );
  };

  const handleAdd = async (studentIds: string[]) => {
    if (!user || studentIds.length === 0) return;
    await addRsvps(event.id, studentIds, user.uid);
    setAnnouncement(
      t('added', { count: studentIds.length }),
    );
  };

  /*
   * The two handlers as the rows see them: one pair for as long as the card is
   * up, reading whatever the latest render closed over. A fresh pair per render
   * would redraw every row and undo `AnswerRow`.
   */
  const latest = useRef({ handleStatus, handleRemove, rows });
  useLayoutEffect(() => {
    latest.current = { handleStatus, handleRemove, rows };
  });
  const onStatus = useCallback((id: string, status: RsvpStatus) => {
    const row = latest.current.rows.find((each) => each.rsvp.id === id);
    if (row) latest.current.handleStatus(row, status);
  }, []);
  const onRemove = useCallback((id: string) => {
    const row = latest.current.rows.find((each) => each.rsvp.id === id);
    if (row) latest.current.handleRemove(row);
  }, []);

  // No answers yet is a fact about the trip. No answers *read* is not, and the
  // tiles below used to say nought for both.
  const waiting = loading && rows.length === 0;
  const unread = rows.length === 0 && (loading || error !== null);

  return (
    <Card>
      <CardHeader
        title={t('title')}
        count={unread ? undefined : rows.length}
        description={
          event.requiresRsvp
            ? t('descriptionLimited')
            : t('descriptionOpen')
        }
        action={
          readOnly ? undefined : <Button onClick={() => setAddOpen(true)}>{t('addStudents')}</Button>
        }
      />

      <div className="flex flex-col gap-3 p-3">
        {error ? <ErrorBanner message={error} /> : null}

        <div className="grid grid-cols-3 gap-2">
          <StatTile
            label={t('tileGoing')}
            pending={waiting}
            value={unread ? '—' : summary.going}
            tone={unread ? 'neutral' : 'success'}
          />
          <StatTile
            label={t('tileMaybe')}
            pending={waiting}
            value={unread ? '—' : summary.maybe}
          />
          <StatTile
            label={t('tileDeclined')}
            pending={waiting}
            value={unread ? '—' : summary.declined}
          />
        </div>

        {waiting ? (
          <SkeletonRows count={3} />
        ) : unread ? null : rows.length === 0 ? (
          <EmptyState
            icon="🚌"
            title={t('emptyTitle')}
            description={
              event.requiresRsvp
                ? t('emptyBodyLimited')
                : t('emptyBodyOpen')
            }
            action={
              readOnly ? undefined : (
                <Button onClick={() => setAddOpen(true)}>{t('addStudents')}</Button>
              )
            }
          />
        ) : (
          <ul className="flex flex-col gap-2">
            {rows.map((row) => (
              <AnswerRow
                key={row.rsvp.id}
                id={row.rsvp.id}
                rsvpStatus={row.rsvp.status}
                student={row.student}
                name={row.name}
                offRoster={event.requiresRsvp && row.rsvp.status === 'no'}
                readOnly={readOnly}
                removing={pending.has(`${row.rsvp.studentId}:remove`)}
                saving={pending.has(`${row.rsvp.studentId}:status`)}
                onStatus={onStatus}
                onRemove={onRemove}
              />
            ))}
          </ul>
        )}
      </div>

      <AddStudentsModal
        open={addOpen}
        onClose={() => setAddOpen(false)}
        candidates={candidates}
        onAdd={handleAdd}
      />

      <span aria-live="polite" role="status" className="sr-only">
        {announcement}
      </span>
    </Card>
  );
}
