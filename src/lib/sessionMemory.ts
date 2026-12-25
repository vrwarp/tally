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

const onEnd = new Set<() => void>();

/**
 * Registers a module's way of dropping everything it holds.
 *
 * Signing out does not reload the page, so on a shared church laptop these
 * answers outlived the person they were given to: the next one read past
 * registers of a gathering they are not on, or was refused a night that is
 * theirs because the last person had been.
 */
export function onSessionEnd(forget: () => void): void {
  onEnd.add(forget);
}

/** The person signed in has gone, or is somebody else now. */
export function endSessionMemory(): void {
  for (const forget of onEnd) forget();
}
