// The movement of a tree whose rows change, for the files of a chat and those of a pi session.

import { useLayoutEffect, useRef } from "react";

export const still = () => window.matchMedia("(prefers-reduced-motion: reduce)").matches;

/** Rows glide to their new places, and new ones ease in, when `order` changes. Not when the list opens. */
export function useGlide(order: string) {
  const ref = useRef<HTMLDivElement>(null);
  const was = useRef<Map<string, number> | null>(null);
  useLayoutEffect(() => {
    const area = ref.current;
    if (!area) return;
    const rows = [...area.querySelectorAll<HTMLElement>("[data-key]")];
    const from = area.getBoundingClientRect().top - area.scrollTop;
    const now = new Map(rows.map((el) => [el.dataset.key!, el.getBoundingClientRect().top - from]));
    const inSight = (y: number) => y + from > -50 && y + from < window.innerHeight;
    const before = was.current;
    was.current = now;
    if (!before || still()) return;
    const easing = "cubic-bezier(0.33, 1, 0.68, 1)";
    for (const el of rows) {
      const top = before.get(el.dataset.key!);
      const to = now.get(el.dataset.key!)!;
      const by = top === undefined ? 0 : top - to;
      if (!inSight(to) && (top === undefined || !inSight(top))) continue;
      if (top === undefined) el.animate([{ opacity: 0, transform: "translateY(5px)" }, { opacity: 1, transform: "none" }], { duration: 260, easing });
      else if (by) el.animate([{ transform: `translateY(${by}px)` }, { transform: "none" }], { duration: 240, easing });
    }
  }, [order]);
  return ref;
}
