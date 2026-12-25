/**
 * The page walk: what it asks for, in what order it answers, and how many
 * round trips it queues end to end.
 */
import { describe, expect, it } from 'vitest';
import {
  A32_FULL_WALK,
  A32_READ_CONCURRENCY,
  createA32Client,
  mapA32Reads,
  type A32PaginateOptions,
} from './client.js';

/** A list endpoint of `total` numbered rows, slower for earlier pages than later ones. */
function server(total: number, failAtSkip?: number) {
  const skips: number[] = [];
  let inFlight = 0;
  let peak = 0;
  const client = createA32Client({
    token: 't',
    baseUrl: 'https://attendees.example.org',
    sleep: async () => {},
    fetchImpl: async (input) => {
      const url = new URL(String(input));
      const take = Number(url.searchParams.get('take'));
      const skip = Number(url.searchParams.get('skip'));
      skips.push(skip);
      inFlight += 1;
      peak = Math.max(peak, inFlight);
      await new Promise((resolve) => setTimeout(resolve, skip === 10 ? 8 : 1));
      inFlight -= 1;
      if (skip === failAtSkip) return new Response('{"detail":"no"}', { status: 403 });
      const rows = Array.from({ length: total }, (_, index) => index);
      return Response.json({ totalCount: total, data: rows.slice(skip, skip + take) });
    },
  });
  const walk = async (options?: A32PaginateOptions): Promise<number[]> => {
    const seen: number[] = [];
    for await (const page of client.paginate<number>('/list/', undefined, { pageSize: 10, ...options })) {
      seen.push(...page.data);
    }
    return seen;
  };
  return { walk, skips, peak: () => peak };
}

const upTo = (total: number) => Array.from({ length: total }, (_, index) => index);

describe('paginate', () => {
  it('asks for one page at a time unless told to read ahead', async () => {
    const { walk, skips, peak } = server(35);
    expect(await walk()).toEqual(upTo(35));
    expect(skips).toEqual([0, 10, 20, 30]);
    expect(peak()).toBe(1);
  });

  it('reads ahead a few pages, in order, and asks for none twice or past the end', async () => {
    const { walk, skips, peak } = server(95);
    expect(await walk(A32_FULL_WALK)).toEqual(upTo(95));
    expect([...skips].sort((a, b) => a - b)).toEqual([0, 10, 20, 30, 40, 50, 60, 70, 80, 90]);
    expect(peak()).toBe(A32_READ_CONCURRENCY);
  });

  it('still refuses to walk past the page cap, and still throws what a page threw', async () => {
    const capped = server(95);
    await expect(capped.walk({ ...A32_FULL_WALK, maxPages: 3 })).rejects.toThrow('exceeded 3 pages');
    expect(capped.skips).toHaveLength(3);

    await expect(server(95, 40).walk(A32_FULL_WALK)).rejects.toMatchObject({ status: 403 });
  });
});

describe('mapA32Reads', () => {
  it('answers in item order whatever order the reads land in, a few at a time', async () => {
    let inFlight = 0;
    let peak = 0;
    const answers = await mapA32Reads(upTo(9), async (item) => {
      inFlight += 1;
      peak = Math.max(peak, inFlight);
      await new Promise((resolve) => setTimeout(resolve, item % 3));
      inFlight -= 1;
      return item * 2;
    });
    expect(answers).toEqual(upTo(9).map((item) => item * 2));
    expect(peak).toBe(A32_READ_CONCURRENCY);
  });

  it('throws the earliest failure, not the fastest, and stops asking', async () => {
    const asked: number[] = [];
    const reads = mapA32Reads(upTo(20), async (item) => {
      asked.push(item);
      await new Promise((resolve) => setTimeout(resolve, item === 0 ? 10 : 1));
      if (item === 0 || item === 2) throw new Error(`item ${item}`);
      return item;
    });
    await expect(reads).rejects.toThrow('item 0');
    expect(asked.length).toBeLessThan(20);
  });
});
