/**
 * What the words on a row cost.
 *
 * Every formatted sentence is a trip through use-intl's formatter lookup, and
 * rows mount by the hundred: the whole church behind a cleared search, or a
 * wider list opened. The names on it are the ones that were there before.
 */
import type * as UseIntl from 'use-intl';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { renderHook } from '@/test/rtl';
import { useRowState } from '@/features/checkin/rowState';
import { makeStudent } from '../../../tests/factories';
import type { RosterEntry, Student } from '@/types';

/** The key of every sentence asked for with something to fill in. */
const said = vi.hoisted(() => [] as string[]);
vi.mock('use-intl', async (importOriginal) => {
  const actual = await importOriginal<typeof UseIntl>();
  return {
    ...actual,
    useTranslations: (namespace: never) => {
      const t = actual.useTranslations(namespace) as (key: string, values?: object) => string;
      return (key: string, values?: object) => {
        if (values) said.push(key);
        return t(key, values);
      };
    },
  };
});

function row(student: Student, former = false, locale?: 'en' | 'zh-Hans') {
  const entry: RosterEntry = {
    student,
    former,
    attendance: null,
    rsvp: null,
    isRecent: false,
    hasParticipated: false,
    warnings: [],
    recentHits: 0,
    recentWindow: 0,
  };
  const { result, unmount } = renderHook(
    () =>
      useRowState(entry, {
        mode: 'checkin',
        isSwapSource: false,
        tracksCheckOut: false,
        readOnly: false,
      }),
    { locale },
  );
  const { label, grade } = result.current;
  unmount();
  return { label, grade };
}

const ADA = makeStudent({ id: 'ada', firstName: 'Ada', lastName: 'Byron', grade: 9 });
const BEA = makeStudent({ id: 'bea', firstName: 'Bea', lastName: 'Okonjo', grade: 9 });

beforeEach(() => {
  said.length = 0;
});

describe('the words on a row', () => {
  it('are worked out once per student, and the grade once per grade', () => {
    const first = row(ADA);
    expect(first).toEqual({ label: 'Check in Ada Byron, 9th grade', grade: '9th' });
    expect(said).toEqual(['ordinal', 'ordinalWithNoun', 'whoWithGrade', 'ariaCheckIn']);

    said.length = 0;
    expect(row(BEA)).toEqual({ label: 'Check in Bea Okonjo, 9th grade', grade: '9th' });
    expect(said).toEqual(['whoWithGrade', 'ariaCheckIn']);

    // Off the list and back on it.
    said.length = 0;
    expect(row(ADA)).toEqual(first);
    expect(said).toEqual([]);
  });

  it('follow an edited record, and the language', () => {
    row(ADA);
    expect(row({ ...ADA, grade: 10 }).label).toBe('Check in Ada Byron, 10th grade');
    expect(row(ADA, false, 'zh-Hans').label).not.toBe(row(ADA).label);
  });

  it('never call a former student by the name on file', () => {
    row(ADA);
    expect(row({ ...ADA, grade: null }, true).label).toBe('Check in Former student');
    expect(row(ADA, true).label).toContain('Former student');
    expect(row(ADA).label).toBe('Check in Ada Byron, 9th grade');
  });
});
