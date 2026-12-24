/** Where a card goes beside the tile it is about. Pure, so it can be tested. */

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
const EDGE = 12;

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
