/**
 * The one export that asks a question first.
 *
 * Three of the four exports are a button and a toast, because the rows are
 * already on screen and there is nothing to decide. This one is not: a grid has
 * to be *of* something, and neither the gathering nor how far back to go has a
 * safe default. So it follows `ImportCheckInsModal`'s shape — a modal, a couple
 * of choices, and a count of what the press will read before it is pressed.
 *
 * One gathering at a time, deliberately. Friday and Sunday are different crowds
 * — the whole app is built on that — and a matrix spanning both would have a
 * column per occurrence of each, most of them blank for most rows. It is also
 * what makes the date headers unique: an occurrence id is a chain plus a
 * calendar day, so within one chain no two of them share a date.
 *
 * The window caps at twelve months because that is what the calendar holds:
 * `DataProvider` streams a year of event documents, so anything longer would
 * need paging the past and a wait nobody asked for. Past roughly two hundred
 * occurrences this should become a callable — see the plan — but nothing here is
 * anywhere near that.
 */
import { useMemo, useState } from 'react';
import { ExportCsvButton } from '@/components/ExportCsvButton';
import { Modal, SelectField, Spinner } from '@/components/ui';
import {
  buildAttendanceGrid,
  buildAttendanceGridCsv,
} from '@/features/dashboard/attendanceGridCsv';
import { seenAt } from '@/features/dashboard/insights';
import { useData } from '@/context/dataContext';
import { useEventSnapshots } from '@/hooks/useEventSnapshots';
import { exportFilename } from '@/lib/csv';
import { gatheringOptions, type GatheringOption } from '@/lib/gatherings';
import { chainKey } from '@/lib/materialize';
import type { TallyEvent } from '@/types';
import { useGrades } from '@/hooks/usePureStrings';
import { useTranslations } from 'use-intl';

/** Presets rather than a date picker: these are the three questions asked. */
const WINDOWS = [
  { value: '8', label: 'rangeLast8', count: 8 },
  { value: '90', label: 'rangeLast3Months', days: 90 },
  { value: '365', label: 'rangeLast12Months', days: 365 },
] as const;

export interface AttendanceGridModalProps {
  open: boolean;
  onClose: () => void;
  /** The gathering to open on, by `chainKey`. The newest one when left out. */
  initialChain?: string;
}

export function AttendanceGridModal({ open, onClose, initialChain = '' }: AttendanceGridModalProps) {
  const tCommon = useTranslations('Common');
  const t = useTranslations('Grid');
  const grades = useGrades();
  const { events, series, students, canWork, rosterBackends } = useData();

  const gatherings = useMemo(
    // Nothing until somebody opens it. The calendar keeps this mounted, and a
    // shut dialog was walking the whole year of events — here, and twice more
    // below — on every change to the calendar or the roster.
    //
    // A gathering this reader is not on cannot be exported and must not be
    // offered: every one of its registers would come back refused.
    () => (open ? gatheringOptions(events, series) : NO_GATHERINGS).filter((option) => canWork({
      id: option.key,
      seriesId: null,
      recurrenceRootId: option.key,
    })),
    [open, events, series, canWork],
  );

  const [chain, setChain] = useState<string>(initialChain);
  const [window, setWindow] = useState<string>('90');

  const selected =
    gatherings.find((option) => option.key === chain)?.key ?? gatherings[0]?.key ?? '';
  const gathering = gatherings.find((option) => option.key === selected) ?? null;
  const preset = WINDOWS.find((entry) => entry.value === window) ?? WINDOWS[1];

  // The chosen chain's own past occurrences — what the columns are built from.
  // Named apart from `gatherings` above, which is the list of chains to choose
  // between; these are instances of one of them.
  const occurrences = useMemo(() => {
    if (!selected) return [];
    const now = new Date();
    const chainEvents = events
      .filter(
        (event) =>
          event.mode === 'recurring' &&
          chainKey(event) === selected &&
          // A projected occurrence names a document that does not exist: its
          // register reads back empty, which would be a phantom "nobody came".
          event.materialized &&
          event.startAt <= now,
      )
      .sort((a, b) => b.startAt.getTime() - a.startAt.getTime());

    if ('count' in preset) return chainEvents.slice(0, preset.count);
    const cutoff = new Date(now.getTime() - preset.days * 86_400_000);
    return chainEvents.filter((event) => event.startAt >= cutoff);
  }, [events, selected, preset]);

  // Only read while the modal is up: an unopened dialog must not spend a
  // session's worth of register reads on a question nobody asked.
  const { snapshots, denied, loading } = useEventSnapshots(open ? occurrences : EMPTY);

  const grid = useMemo(() => {
    if (!gathering) return null;
    // The students this chain has actually seen, not every active student — a
    // twelve-child Sunday School would otherwise get eighty-five rows of zeros
    // across fifty-two columns.
    const roster = seenAt(
      {
        key: gathering.key,
        title: gathering.title,
        snapshots,
        lastHeldAt: gathering.lastStartAt,
      },
      students,
    );
    return buildAttendanceGrid({ snapshots, students: roster, denied });
  }, [gathering, snapshots, students, denied]);

  const rowCount = grid?.rows.length ?? 0;

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={t('title')}
      description={t('description')}
      footer={
        <ExportCsvButton
          // The exception to the ghost default: in a modal footer this is the
          // act the dialog exists for, not a utility beside a heading.
          variant="primary"
          size="md"
          build={() => ({
            filename: exportFilename({
              kind: 'attendance',
              scope: gathering?.title ?? null,
              at: new Date(),
            }),
            contents: buildAttendanceGridCsv(grades, grid!, { backends: rosterBackends }),
          })}
          count={grid && grid.gatherings.length > 0 ? rowCount : 0}
          noun="students"
          label={t('downloadCsv')}
          blockedReason={loading ? t('stillReading') : null}
        />
      }
    >
      {/* No sentence in a shut dialog: "no gatherings" would only mean unasked. */}
      <div className="flex flex-col gap-3">
        {!open ? null : gatherings.length === 0 ? (
          <p className="text-sm text-ink-400">
            {t('noRecurring')}
          </p>
        ) : (
          <>
            <SelectField
              label={tCommon('gathering')}
              value={selected}
              onChange={(changed) => setChain(changed.target.value)}
            >
              {gatherings.map((option) => (
                <option key={option.key} value={option.key}>
                  {option.title}
                </option>
              ))}
            </SelectField>

            <SelectField
              label={t('howFarBack')}
              value={window}
              onChange={(changed) => setWindow(changed.target.value)}
            >
              {WINDOWS.map((entry) => (
                <option key={entry.value} value={entry.value}>
                  {t(entry.label)}
                </option>
              ))}
            </SelectField>

            {loading ? (
              <p className="flex items-center gap-2 text-sm text-ink-500">
                <Spinner /> {t('reading', { count: occurrences.length })}
              </p>
            ) : (
              <div className="flex flex-col gap-1 text-sm text-ink-400">
                <p>
                  {t.rich('shape', {
                    gatherings: grid?.gatherings.length ?? 0,
                    students: rowCount,
                    n: (chunks) => <span className="tabular-nums text-ink-100">{chunks}</span>,
                  })}
                </p>
                {/*
                  Said out loud rather than left to a shorter file. A grid that
                  is quietly missing three columns reads as a quieter term than
                  it was.
                */}
                {grid && grid.presumedCancelled > 0 ? (
                  <p className="text-ink-500">
                    {t('presumedCancelled', { count: grid.presumedCancelled })}
                  </p>
                ) : null}
                {grid && grid.denied > 0 ? (
                  <p className="text-warn-400">
                    {t('denied', { count: grid.denied })}
                  </p>
                ) : null}
              </div>
            )}
          </>
        )}
      </div>
    </Modal>
  );
}

/** Stable, so a closed modal does not hand the hook a fresh array each render. */
const EMPTY: TallyEvent[] = [];

/** The same, for the list of gatherings to choose between. */
const NO_GATHERINGS: GatheringOption[] = [];
