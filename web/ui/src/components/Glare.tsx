import type { CSSProperties } from "react";

/** Its tail, as parts of the way around: strokes that end at the same point, each a little longer, add up to it. */
const TAIL = [2, 4, 6, 8, 11, 14, 18, 22];

/** A light that runs clockwise around the border of the card it's in while something is being made (index.css). The card
 * needs a position and a radius of 16px. */
export function Glare({ on }: { on: boolean }) {
  return (
    <span aria-hidden className="glare" data-on={on || undefined}>
      <svg>
        {TAIL.map((length) => (
          <rect key={length} pathLength={100} style={{ "--length": `${length}px` } as CSSProperties} strokeDasharray={`${length} ${100 - length}`} />
        ))}
        <rect className="glare-head" pathLength={100} style={{ "--length": "1.2px" } as CSSProperties} strokeDasharray="1.2 98.8" />
      </svg>
    </span>
  );
}
