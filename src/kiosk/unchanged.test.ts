/**
 * What counts as news. A wrong "the same" here is an update the lobby never
 * sees, so each field that can change on its own is pinned.
 */
import { describe, expect, it } from 'vitest';

import type { KioskStudent } from '@/kiosk/search';
import { sameIndex, sameMap, sameRoster, sameScope, sameSet } from '@/kiosk/unchanged';

const ADA: KioskStudent = {
  id: 'ada',
  firstName: 'Ada',
  lastName: 'Lovelace',
  grade: 8,
  searchName: 'ada lovelace',
  hasAllergies: false,
};
const BYRON: KioskStudent = { ...ADA, id: 'byron', firstName: 'Byron', searchName: 'byron lovelace' };

describe('sameRoster', () => {
  it('recognises the same rows read a second time', () => {
    expect(sameRoster([ADA, BYRON], [{ ...ADA }, { ...BYRON }])).toBe(true);
    expect(sameRoster([], [])).toBe(true);
  });

  it.each<[string, Partial<KioskStudent>]>([
    ['id', { id: 'other' }],
    ['firstName', { firstName: 'Augusta' }],
    ['lastName', { lastName: 'King' }],
    ['grade', { grade: 9 }],
    ['grade cleared', { grade: null }],
    ['searchName', { searchName: 'ada king' }],
    ['hasAllergies', { hasAllergies: true }],
  ])('sees a change of %s', (_field, change) => {
    expect(sameRoster([ADA, BYRON], [ADA, { ...BYRON, ...change }])).toBe(false);
  });

  it('sees somebody added, removed or moved', () => {
    expect(sameRoster([ADA], [ADA, BYRON])).toBe(false);
    expect(sameRoster([ADA, BYRON], [ADA])).toBe(false);
    expect(sameRoster([ADA, BYRON], [BYRON, ADA])).toBe(false);
  });
});

describe('sameIndex', () => {
  it('ignores the order of the digits and nothing else', () => {
    expect(sameIndex({ '1': ['a'], '2': ['b'] }, { '2': ['b'], '1': ['a'] })).toBe(true);
    expect(sameIndex({ '1': ['a'] }, { '1': ['a'], '2': ['b'] })).toBe(false);
    expect(sameIndex({ '1': ['a'] }, { '2': ['a'] })).toBe(false);
    expect(sameIndex({ '1': ['a'] }, { '1': ['a', 'b'] })).toBe(false);
    expect(sameIndex({ '1': ['a'] }, { '1': ['b'] })).toBe(false);
  });
});

describe('sets, maps and the scope', () => {
  it('compares members, not identity', () => {
    expect(sameSet(new Set(['a', 'b']), new Set(['b', 'a']))).toBe(true);
    expect(sameSet(new Set(['a']), new Set(['b']))).toBe(false);
    expect(sameSet(new Set(['a']), new Set(['a', 'b']))).toBe(false);
    expect(sameMap(new Map([['a', '1']]), new Map([['a', '1']]))).toBe(true);
    expect(sameMap(new Map([['a', '1']]), new Map([['a', '2']]))).toBe(false);
    expect(sameMap(new Map([['a', '1']]), new Map())).toBe(false);
  });

  it('sees either half of a scope move', () => {
    const scope = (participated: string[], recent: string[]) => ({
      participated: new Set(participated),
      recent: new Set(recent),
    });
    expect(sameScope(scope(['a'], ['a']), scope(['a'], ['a']))).toBe(true);
    expect(sameScope(scope(['a'], ['a']), scope(['a', 'b'], ['a']))).toBe(false);
    expect(sameScope(scope(['a'], ['a']), scope(['a'], []))).toBe(false);
  });
});
