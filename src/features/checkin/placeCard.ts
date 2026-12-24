/** Where a card goes beside the name it is about. Pure, so it can be tested. */

export interface Box {
  top: number;
  left: number;
  width: number;
  height: number;
}

/** How soon a second tap still belongs to the first. */
export const DOUBLE_TAP_MS = 350;

/** Between the tile and its card. */
const GAP = 10;
/** Between the card and the edge of the window. */
export const EDGE = 12;
/** What a phone's card is never squeezed under: a name, and the three buttons. */
const LEAST = 168;

/**
 * Under the tile and lined up with it, wherever that fits. Over it near the
 * bottom of the window, lined up on the right in the last column, and to one
 * side in a window too short for either. Never on top of the tile: that is the
 * name the card is about, and the only thing on screen that says whose it is.
 */
export function placeCard(
  tile: Box,
  card: { width: number; height: number },
  view: { width: number; height: number },
): { top: number; left: number } {
  const right = tile.left + tile.width;
  const bottom = tile.top + tile.height;
  const within = (at: number, size: number, limit: number) =>
    Math.max(EDGE, Math.min(at, limit - EDGE - size));

  const left = within(
    tile.left + card.width <= view.width - EDGE ? tile.left : right - card.width,
    card.width,
    view.width,
  );
  if (bottom + GAP + card.height <= view.height - EDGE) return { top: bottom + GAP, left };
  if (tile.top - GAP - card.height >= EDGE) return { top: tile.top - GAP - card.height, left };

  return {
    top: within(tile.top, card.height, view.height),
    left:
      right + GAP + card.width <= view.width - EDGE
        ? right + GAP
        : Math.max(EDGE, tile.left - GAP - card.width),
  };
}

/**
 * On a phone, where a name is a line from one side of the screen to the other.
 *
 * Under it, or over it when there is no room under it. A long allergy note on a
 * short phone can be taller than either, and then the card takes the larger of
 * the two and what it says scrolls. Only a phone lying on its side has room for
 * neither, and there the card stands over the name it carries itself.
 */
export function placeCardOnPhone(
  row: { top: number; height: number },
  height: number,
  view: { top: number; bottom: number },
): { top: number; maxHeight: number } {
  const first = view.top + EDGE;
  const last = view.bottom - EDGE;
  const under = row.top + row.height + GAP;
  const below = last - under;
  const above = row.top - GAP - first;

  if (height <= below) return { top: under, maxHeight: below };
  if (height <= above) return { top: row.top - GAP - height, maxHeight: above };

  const maxHeight = Math.min(Math.max(below, above, LEAST), last - first);
  const drawn = Math.min(height, maxHeight);
  const top = below >= above ? under : row.top - GAP - drawn;
  return { top: Math.max(first, Math.min(top, last - drawn)), maxHeight };
}
