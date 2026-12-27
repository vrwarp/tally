/**
 * Whether a merge deploys the backend. Wrongly saying no leaves the website in
 * front of a backend that does not match it, so most of this is about that.
 */
import { describe, expect, it } from 'vitest';
// @ts-expect-error — plain Node ESM, deliberately untyped: the deploy runs it
// before anything is installed.
import { backendFiles, decide } from '../scripts/backend-changed.mjs';
// @ts-expect-error — as above.
import { SHARED_FILES } from '../scripts/sync-functions-shared.mjs';

const deployed = { sha: '96f7d1285b9f', state: 'success' };

describe('whether a merge deploys the backend', () => {
  it('leaves it alone when only the website changed', () => {
    const changed = ['src/App.tsx', 'src/lib/cn.ts', 'docs/ci.md', 'package-lock.json'];
    expect(decide(deployed, () => changed).deploy).toBe(false);
  });

  it.each([
    'functions/src/access.ts',
    'functions/package-lock.json',
    'firestore.rules',
    'firestore.indexes.json',
    'firebase.json',
  ])('deploys it for %s', (file) => {
    expect(decide(deployed, () => ['src/App.tsx', file]).deploy).toBe(true);
  });

  it('deploys it for every file the website shares with it', () => {
    const shared = (SHARED_FILES as string[]).map((name) => `src/lib/${name}`);
    expect(backendFiles(shared)).toEqual(shared);
  });

  it('compares with what was deployed, not with the merge before', () => {
    const asked: string[] = [];
    decide(deployed, (sha: string) => {
      asked.push(sha);
      return [];
    });
    expect(asked).toEqual([deployed.sha]);
  });

  it.each(['failure', 'error', 'in_progress', undefined])(
    'deploys it when the last deploy ended as %s, whatever changed',
    (state) => {
      expect(decide({ ...deployed, state }, () => []).deploy).toBe(true);
    },
  );

  it('deploys it when nothing has been deployed before', () => {
    expect(decide(null, () => []).deploy).toBe(true);
  });
});
