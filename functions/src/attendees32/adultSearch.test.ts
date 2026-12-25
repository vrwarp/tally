import { describe, expect, it } from 'vitest';
import { createTtlCache } from '../pco/cache.js';
import { FakeFirestore } from '../testing/fakeFirestore.js';
import { a32Config } from '../testing/a32Config.js';
import type { A32Client } from './client.js';
import { API } from './types.js';
import { findAdultCandidates } from './writes.js';

describe('findAdultCandidates', () => {
  it('has the name search out before the relation list answers', async () => {
    const asked: string[] = [];
    let answerRelations = () => {};
    const relationsGate = new Promise<void>((resolve) => {
      answerRelations = resolve;
    });
    const client = {
      paginate(path: string) {
        return (async function* () {
          asked.push(path);
          if (path === API.relations) await relationsGate;
          yield { data: [], totalCount: 0, pageIndex: 0 };
        })();
      },
    } as unknown as A32Client;

    const found = findAdultCandidates({
      db: new FakeFirestore(),
      client,
      config: a32Config(),
      cache: createTtlCache({ ttlMs: 1000 }),
      firstName: 'Ann',
      lastName: 'Lee',
    });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect([...asked].sort()).toEqual([API.attendee, API.relations].sort());
    answerRelations();
    await expect(found).resolves.toEqual([]);
  });
});
