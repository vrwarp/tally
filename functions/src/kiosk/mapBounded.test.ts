import { describe, expect, it } from 'vitest';
import { mapBounded } from './mapBounded.js';

const later = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

describe('mapBounded', () => {
  it('answers in the order it was asked, whichever finishes first', async () => {
    const answers = await mapBounded([3, 1, 2], 3, async (n) => {
      await later(n);
      return n * 10;
    });
    expect(answers).toEqual([30, 10, 20]);
  });

  it('never runs more than the limit at once', async () => {
    let running = 0;
    let most = 0;
    await mapBounded([1, 2, 3, 4, 5, 6, 7], 3, async () => {
      running += 1;
      most = Math.max(most, running);
      await later(1);
      running -= 1;
    });
    expect(most).toBe(3);
  });

  it('rejects with the failure, and starts nothing after it', async () => {
    const started: number[] = [];
    await expect(
      mapBounded([1, 2, 3, 4], 1, async (n) => {
        started.push(n);
        if (n === 2) throw new Error('two');
      }),
    ).rejects.toThrow('two');
    expect(started).toEqual([1, 2]);
  });

  it('rejects only once what was already in flight has finished', async () => {
    let finished = false;
    await expect(
      mapBounded([1, 2], 2, async (n) => {
        if (n === 1) throw new Error('one');
        await later(5);
        finished = true;
      }),
    ).rejects.toThrow('one');
    expect(finished).toBe(true);
  });

  it('answers an empty list with an empty list', async () => {
    expect(await mapBounded([], 5, async () => 1)).toEqual([]);
  });
});
