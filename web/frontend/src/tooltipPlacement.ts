const GAP = 6;
const MARGIN = 8;

export type Side = "above" | "below";
export type Align = "center" | "start" | "end";

export interface Box {
  width: number;
  height: number;
}

export interface Placement {
  top: number;
  left: number;
  side: Side;
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(value, Math.max(min, max)));
}

/** Places a tooltip box next to an anchor rect inside the viewport: on the
 *  preferred side if it fits, else the other one, then shifted along the edge
 *  so it never leaves the viewport. */
export function placeTooltip(anchor: DOMRect, tip: Box, viewport: Box, prefer: Side, align: Align): Placement {
  const above = anchor.top - GAP - tip.height;
  const below = anchor.bottom + GAP;
  const fitsAbove = above >= MARGIN;
  const fitsBelow = below + tip.height <= viewport.height - MARGIN;
  let side: Side;
  if (prefer === "below") side = fitsBelow || !fitsAbove ? "below" : "above";
  else side = fitsAbove || !fitsBelow ? "above" : "below";

  const top = clamp(side === "above" ? above : below, MARGIN, viewport.height - MARGIN - tip.height);
  const rawLeft =
    align === "start"
      ? anchor.left
      : align === "end"
        ? anchor.right - tip.width
        : anchor.left + anchor.width / 2 - tip.width / 2;
  const left = clamp(rawLeft, MARGIN, viewport.width - MARGIN - tip.width);
  return { top, left, side };
}
