import { describe, expect, it } from 'vitest';
import { renderHook } from '@/test/rtl';
import { sameValue, useSame } from '@/features/checkin/useSame';
import { makeEvent } from '../../../tests/factories';

describe('sameValue', () => {
  it('reads through objects, lists and dates', () => {
    const event = makeEvent({ gradeRange: { from: 0, to: 5, includeNoGrade: false } });
    expect(sameValue(event, structuredClone(event))).toBe(true);
    expect(sameValue([{ a: 1 }, null], [{ a: 1 }, null])).toBe(true);
  });

  it('sees a change however deep it is', () => {
    const event = makeEvent({ gradeRange: { from: 0, to: 5, includeNoGrade: false } });
    expect(sameValue(event, { ...event, title: 'Other' })).toBe(false);
    expect(sameValue(event, { ...event, endAt: new Date(event.endAt.getTime() + 1) })).toBe(false);
    expect(
      sameValue(event, { ...event, gradeRange: { from: 0, to: 6, includeNoGrade: false } }),
    ).toBe(false);
  });

  it('does not confuse a missing key, a null, an empty list or a date', () => {
    expect(sameValue({ a: undefined }, { b: undefined })).toBe(false);
    expect(sameValue({ a: 1 }, { a: 1, b: undefined })).toBe(false);
    expect(sameValue(null, {})).toBe(false);
    expect(sameValue([], {})).toBe(false);
    expect(sameValue(new Date(0), {})).toBe(false);
  });

  it('only calls a set equal to itself, having no way to look inside', () => {
    const set = new Set([1]);
    expect(sameValue(set, set)).toBe(true);
    expect(sameValue(set, new Set([2]))).toBe(false);
  });
});

describe('useSame', () => {
  it('keeps the object until it says something new', () => {
    const first = { male: 1, female: 0 };
    const { result, rerender } = renderHook(({ value }) => useSame(value), {
      initialProps: { value: first },
    });
    rerender({ value: { male: 1, female: 0 } });
    expect(result.current).toBe(first);

    const next = { male: 2, female: 0 };
    rerender({ value: next });
    expect(result.current).toBe(next);
  });
});
