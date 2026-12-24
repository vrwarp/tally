import { describe, expect, it } from 'vitest';
import { placeCard, placeCardOnPhone } from '@/features/checkin/placeCard';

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

describe('placeCardOnPhone', () => {
  const row = (top: number, height = 76) => ({ top, height });
  const tall = { top: 0, bottom: 844 };
  const small = { top: 0, bottom: 568 };

  it('goes under the name while there is room', () => {
    expect(placeCardOnPhone(row(300), 180, tall)).toEqual({ top: 386, maxHeight: 446 });
  });

  it('goes over a name near the bottom', () => {
    expect(placeCardOnPhone(row(700), 180, tall)).toEqual({ top: 510, maxHeight: 678 });
  });

  it('takes the larger side when a long note fits neither, and lets it scroll', () => {
    expect(placeCardOnPhone(row(200), 400, small)).toEqual({ top: 286, maxHeight: 270 });
    expect(placeCardOnPhone(row(320), 400, small)).toEqual({ top: 12, maxHeight: 298 });
  });

  it('keeps clear of a notch and of the bar along the bottom', () => {
    const inset = { top: 47, bottom: 810 };
    expect(placeCardOnPhone(row(700), 700, inset)).toEqual({ top: 59, maxHeight: 631 });
    expect(placeCardOnPhone(row(590), 134, inset).top).toBe(446);
  });

  it('never covers the name, nor leaves an upright phone', () => {
    for (const view of [small, tall]) {
      for (let top = 120; top <= view.bottom - 76; top += 10) {
        for (const height of [140, 220, 400, 900]) {
          const at = placeCardOnPhone(row(top), height, view);
          const bottom = at.top + Math.min(height, at.maxHeight);
          expect(at.top).toBeGreaterThanOrEqual(12);
          expect(bottom).toBeLessThanOrEqual(view.bottom - 12);
          expect(bottom <= top || at.top >= top + 76).toBe(true);
        }
      }
    }
  });

  it('stands over the name on a phone lying on its side, and stays on the screen', () => {
    const side = { top: 0, bottom: 320 };
    const at = placeCardOnPhone(row(150), 260, side);
    expect(at.maxHeight).toBe(168);
    expect(at.top).toBeGreaterThanOrEqual(12);
    expect(at.top + at.maxHeight).toBeLessThanOrEqual(308);
  });
});
