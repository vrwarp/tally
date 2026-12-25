/**
 * Who is asking, as the screens that hold one gathering at a time read it.
 *
 * The listener is mocked at the service, so each case decides exactly when a
 * gathering's rows arrive: the faults this file is about live in the beat
 * between asking for them and having them.
 */
import { act, renderHook } from '@testing-library/react';
import type { ReactNode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AuthContext, type AuthContextValue } from '@/context/authContext';
import { useChainRequests } from '@/features/events/useAccessRequests';
import { makeUser } from '../../../tests/factories';
import type * as AccessRequests from '@/services/accessRequests';
import type { AccessRequest } from '@/types';

const listeners = vi.hoisted(() => new Map<string, (rows: unknown[]) => void>());
vi.mock('@/services/accessRequests', async (original) => ({
  ...(await original<typeof AccessRequests>()),
  subscribeChainRequests: (chain: string, onChange: (rows: unknown[]) => void) => {
    listeners.set(chain, onChange);
    return () => listeners.delete(chain);
  },
}));
vi.mock('@/lib/firebase', () => ({ db: {} }));

const auth = {
  profile: makeUser({ id: 'sam', displayName: 'Sam Whitfield' }),
} as unknown as AuthContextValue;

const wrapper = ({ children }: { children: ReactNode }) => (
  <AuthContext.Provider value={auth}>{children}</AuthContext.Provider>
);

function ask(chainKey: string, uid: string): AccessRequest {
  return {
    id: `${chainKey}__${uid}`,
    chainKey,
    uid,
    name: uid,
    askedAt: new Date(),
    clearedBy: null,
    clearedAt: null,
  };
}

const publish = (chain: string, rows: AccessRequest[]) =>
  act(() => listeners.get(chain)?.(rows));

beforeEach(() => listeners.clear());

describe('moving from one gathering to another', () => {
  it('does not answer for the second with the first one\'s rows', () => {
    const { result, rerender } = renderHook(({ chain }) => useChainRequests(chain, true), {
      wrapper,
      initialProps: { chain: 'friday' },
    });
    publish('friday', [ask('friday', 'sam'), ask('friday', 'jo')]);
    expect(result.current.mine?.chainKey).toBe('friday');

    rerender({ chain: 'sunday' });
    expect(result.current).toEqual({ outstanding: [], mine: null, settled: false });

    publish('sunday', []);
    expect(result.current).toEqual({ outstanding: [], mine: null, settled: true });
  });
});

describe('an ask by somebody who is on the gathering by now', () => {
  it('stops being outstanding however they were added', () => {
    // Added by name in the sheet or from their own page, which clears nothing.
    const { result, rerender } = renderHook(
      ({ members }) => useChainRequests('friday', true, members),
      { wrapper, initialProps: { members: new Set(['miriam']) } },
    );
    publish('friday', [ask('friday', 'jo'), ask('friday', 'lee')]);
    expect(result.current.outstanding.map((row) => row.uid)).toEqual(['jo', 'lee']);

    rerender({ members: new Set(['miriam', 'jo']) });
    expect(result.current.outstanding.map((row) => row.uid)).toEqual(['lee']);
  });
});
