/** The card that is open, and the id of what it was opened from. */
export type OpenCard =
  | { kind: 'person'; id: string; anchor: string }
  | { kind: 'add' | 'manage'; id: string; anchor: string }
  | { kind: 'new'; anchor: string };

/** What the + on a group is called in the page, for the card it opens to stand beside. */
export const addAnchor = (group: string) => `add-to-${group}`;
