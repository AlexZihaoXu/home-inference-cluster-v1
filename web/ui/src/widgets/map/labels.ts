// Which side of its marker each label goes to, so that they don't cover each other. One that finds no room is hidden; it shows when the
// marker is pointed at or tapped.

export interface Spot {
  x: number;
  y: number;
  /** How wide its label is; 0: none. */
  w: number;
}
export const SIDES = ["right", "left", "above", "below"] as const;
export type Side = (typeof SIDES)[number];
/** From the marker's middle to its label, and how high one is. */
export const GAP = 12;
export const HIGH = 16;

interface Box { x0: number; y0: number; x1: number; y1: number }
const meets = (a: Box, b: Box) => a.x0 < b.x1 && a.x1 > b.x0 && a.y0 < b.y1 && a.y1 > b.y0;

export function labelBox({ x, y, w }: Spot, side: Side): Box {
  const x0 = side === "right" ? x + GAP : side === "left" ? x - GAP - w : x - w / 2;
  const y0 = side === "above" ? y - GAP + 1 - HIGH : side === "below" ? y + GAP - 1 : y - HIGH / 2;
  return { x0, y0, x1: x0 + w, y1: y0 + HIGH };
}

/** `was`: where they are now; a side that still has room is kept. `taken`: what else is there, such as buttons. */
export function placeLabels(spots: Spot[], { w, h }: { w: number; h: number }, taken: Box[] = [], was: Array<Side | null> = []): Array<Side | null> {
  const dots = spots.map((s) => ({ x0: s.x - 8, y0: s.y - 8, x1: s.x + 8, y1: s.y + 8 }));
  const used = [...taken];
  return spots.map((s, i) => {
    if (!s.w || s.x < 0 || s.y < 0 || s.x > w || s.y > h) return s.w ? (was[i] ?? "right") : null;
    const order = was[i] ? [was[i]!, ...SIDES.filter((x) => x !== was[i])] : SIDES;
    for (const side of order) {
      const b = labelBox(s, side);
      if (b.x0 < 3 || b.y0 < 2 || b.x1 > w - 3 || b.y1 > h - 2) continue;
      if (used.some((u) => meets(u, b)) || dots.some((d, j) => j !== i && meets(d, b))) continue;
      used.push(b);
      return side;
    }
    return null;
  });
}
