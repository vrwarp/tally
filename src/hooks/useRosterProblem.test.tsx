import { describe, expect, it } from 'vitest';
import type { ReactNode } from 'react';
import { DataContext, type DataContextValue } from '@/context/dataContext';
import { useRosterProblem } from '@/hooks/useRosterProblem';
import { renderHook } from '@/test/rtl';

function problem(data: Partial<DataContextValue>) {
  const wrapper = ({ children }: { children: ReactNode }) => (
    <DataContext.Provider value={data as DataContextValue}>{children}</DataContext.Provider>
  );
  return renderHook(() => useRosterProblem(), { wrapper }).result.current;
}

const backend = (displayName: string, ok: boolean) =>
  ({ id: displayName, displayName, ok }) as unknown as DataContextValue['rosterBackends'][number];

describe('useRosterProblem', () => {
  it('has nothing to say while every backend answers, or before any has', () => {
    expect(problem({ rosterError: null, rosterBackends: [] })).toBeNull();
    expect(problem({ rosterError: null, rosterBackends: [backend('Planning Center', true)] })).toBeNull();
    expect(problem({ rosterError: null })).toBeNull();
  });

  it('says why the whole read failed, before anything about one backend', () => {
    const rosterError = { message: 'Could not reach Planning Center.' } as DataContextValue['rosterError'];
    expect(problem({ rosterError, rosterBackends: [backend('Attendees32', false)] })).toEqual({
      text: 'Could not reach Planning Center.',
      failed: true,
    });
  });

  it('names the backends that did not answer, and only those, as a sentence would', () => {
    const rosterBackends = [
      backend('Planning Center', false),
      backend('Working', true),
      backend('Attendees32', false),
    ];
    const found = problem({ rosterError: null, rosterBackends });
    expect(found?.failed).toBe(false);
    expect(found?.text).toMatch(/^Planning Center and Attendees32 could not be reached\. Students from there/);
  });
});
