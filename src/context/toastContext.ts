import { createContext, useContext } from 'react';

export type ToastTone = 'success' | 'error' | 'info';

export interface Toast {
  id: string;
  message: string;
  tone: ToastTone;
  /** Optional single action, e.g. "Undo" on a check-in. */
  action?: { label: string; onPress: () => void };
}

/**
 * How a screen raises a toast, and not which toasts are up.
 *
 * The provider draws the stack itself and nothing else reads it, so the list
 * stays out of here: publishing it re-rendered every screen that can raise a
 * toast — the whole check-in roster among them — twice per toast, once as it
 * appeared and again as it went.
 */
export interface ToastContextValue {
  /** Never supplied by the provider. Optional so a test's stand-in may name it. */
  toasts?: Toast[];
  show: (message: string, options?: { tone?: ToastTone; action?: Toast['action']; durationMs?: number }) => string;
  dismiss: (id: string) => void;
}

export const ToastContext = createContext<ToastContextValue | null>(null);

export function useToast(): ToastContextValue {
  const value = useContext(ToastContext);
  if (!value) throw new Error('useToast must be used inside <ToastProvider>.');
  return value;
}
