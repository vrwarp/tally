/**
 * Telling the modules that remember reads when those reads stop being good.
 *
 * Several hooks hold their answers in a module so that coming back to a screen
 * is free. `DataProvider` is what learns that an answer has gone stale for this
 * reader, and it goes through here rather than importing the hooks, so that
 * forgetting does not pull every read they make into the chunk a counselor
 * downloads.
 */
const onAccess = new Set<() => void>();

/** Registers what must be read again when the reader's gatherings change. */
export function onAccessChange(forget: () => void): void {
  onAccess.add(forget);
}

/** The reader was put on a gathering, or taken off one. */
export function accessChanged(): void {
  for (const forget of onAccess) forget();
}
