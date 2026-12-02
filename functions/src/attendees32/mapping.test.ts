import { describe, expect, it } from 'vitest';
import { genderOf } from './mapping.js';

describe('genderOf', () => {
  it('names the two values Attendees can express', () => {
    expect(genderOf({ gender: 'MALE' })).toBe('male');
    expect(genderOf({ gender: 'FEMALE' })).toBe('female');
  });

  it('is null for UNSPECIFIED, for nothing at all, and for anything unexpected', () => {
    expect(genderOf({ gender: 'UNSPECIFIED' })).toBeNull();
    expect(genderOf({})).toBeNull();
    expect(genderOf({ gender: '' })).toBeNull();
    expect(genderOf({ gender: 'OTHER' })).toBeNull();
  });
});
