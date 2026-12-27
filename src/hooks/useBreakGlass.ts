import { useEffect, useState } from 'react';
import { subscribeBreakGlass, type BreakGlass } from '@/services/kioskBreakGlass';

/** Null for anybody but an admin, and until it is known. */
export function useBreakGlass(enabled: boolean): BreakGlass | null {
  const [state, setState] = useState<BreakGlass | null>(null);

  useEffect(() => {
    if (!enabled) {
      setState(null);
      return;
    }
    return subscribeBreakGlass(setState, () => setState(null));
  }, [enabled]);

  return state;
}
