// The movement of a tree whose rows change, for the files of a chat and those of a pi session.

import { useLayoutEffect, useRef } from "react";

export const still = () => window.matchMedia("(prefers-reduced-motion: reduce)").matches;

/** Rows glide to their new places, and new ones ease in, when `order` changes, which has their keys, one in a line. Not when the list
 * opens. `height`: all are as high as this, or each begins there, and maybe not all are drawn. */
export function useGlide(order: string, height?: number | readonly number[]) {
  const ref = useRef<HTMLDivElement>(null);
  const was = useRef<Map<string, number> | null>(null);
  useLayoutEffect(() => {
    const area = ref.current;
    if (!area) return;
    const rows = [...area.querySelectorAll<HTMLElement>("[data-key]")];
    const from = area.getBoundingClientRect().top - area.scrollTop;
    const now = new Map(height ? order.split("\n").map((key, i) => [key, typeof height === "number" ? i * height : height[i]!]) : rows.map((el) => [el.dataset.key!, el.getBoundingClientRect().top - from]));
    const inSight = (y: number) => y + from > -50 && y + from < window.innerHeight;
    const before = was.current;
    was.current = now;
    if (!before || still()) return;
    const easing = "cubic-bezier(0.33, 1, 0.68, 1)";
    for (const el of rows) {
      const top = before.get(el.dataset.key!);
      const to = now.get(el.dataset.key!)!;
      // From far away it comes in at the edge.
      const by = top === undefined ? 0 : Math.max(-window.innerHeight, Math.min(window.innerHeight, top - to));
      if (!inSight(to) && (top === undefined || !inSight(top))) continue;
      if (top === undefined) el.animate([{ opacity: 0, transform: "translateY(5px)" }, { opacity: 1, transform: "none" }], { duration: 260, easing });
      else if (by) el.animate([{ transform: `translateY(${by}px)` }, { transform: "none" }], { duration: 240, easing });
    }
  }, [order, height]);
  return ref;
}
