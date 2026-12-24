/**
 * The part of the phone's top bar a screen may borrow.
 *
 * The bar is the one thing always in sight on a phone, and most of it is empty.
 * What a screen puts in it is seen wherever the page is scrolled to and takes no
 * height from the page, so nothing below it moves when it comes or goes. While
 * it holds something the wordmark and the account's name step aside; the account
 * button itself stays.
 */
import { createContext, useContext, useLayoutEffect } from 'react';

export interface AppBar {
  /** Where to render to. Null until the bar is on the page. */
  slot: HTMLElement | null;
  /** For a screen that says for itself that a live read has died. */
  holdError: (held: boolean) => void;
}

export const AppBarContext = createContext<AppBar>({ slot: null, holdError: () => undefined });

export const useAppBar = (): AppBar => useContext(AppBarContext);

/**
 * Takes the shell's own error banner over, for as long as `held`. The banner is
 * drawn above the page and pushes all of it down.
 */
export function useHoldsAppError(held: boolean): void {
  const { holdError } = useAppBar();
  useLayoutEffect(() => {
    if (!held) return;
    holdError(true);
    return () => holdError(false);
  }, [held, holdError]);
}
