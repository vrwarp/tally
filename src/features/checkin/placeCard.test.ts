import { describe, expect, it } from 'vitest';
import { placeCard } from '@/features/checkin/placeCard';

const view = { width: 1280, height: 800 };
const card = { width: 300, height: 280 };
const tile = (left: number, top: number) => ({ left, top, width: 236, height: 76 });

const overlaps = (at: { top: number; left: number }, on: ReturnType<typeof tile>) =>
  at.left < on.left + on.width &&
  at.left + card.width > on.left &&
  at.top < on.top + on.height &&
  at.top + card.height > on.top;

describe('placeCard', () => {
  it('goes under the tile, lined up with its left edge', () => {
    expect(placeCard(tile(260, 200), card, view)).toEqual({ top: 286, left: 260 });
  });

  it('lines up with the right edge in the last column', () => {
    expect(placeCard(tile(1012, 200), card, view)).toEqual({ top: 286, left: 948 });
  });

  it('goes over a tile near the bottom of the window', () => {
    expect(placeCard(tile(260, 700), card, view)).toEqual({ top: 410, left: 260 });
  });

  it('goes to one side in a window too short for either', () => {
    const short = { width: 1280, height: 420 };
    expect(placeCard(tile(260, 180), card, short).left).toBe(506);
    expect(placeCard(tile(1012, 180), card, short).left).toBe(702);
  });

  it('never covers its own tile, and never leaves the window', () => {
    for (const height of [420, 600, 800]) {
      for (let top = 60; top <= height - 88; top += 20) {
        for (const left of [260, 510, 762, 1012]) {
          const on = tile(left, top);
          const at = placeCard(on, card, { width: 1280, height });
          expect(overlaps(at, on)).toBe(false);
          expect(at.top).toBeGreaterThanOrEqual(12);
          expect(at.top + card.height).toBeLessThanOrEqual(height - 12);
          expect(at.left + card.width).toBeLessThanOrEqual(1280 - 12);
        }
      }
    }
  });
});
