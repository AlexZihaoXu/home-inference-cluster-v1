// The drawer on a phone lies under the page, and the page goes with the finger: a swipe from the left edge moves it off the drawer, and one to the left back over it.
// React only knows open and closed; what is between is set here on the page and on the overlay that lies on it, and their own motion rests meanwhile (index.css, data-drawer).

import { useEffect, useLayoutEffect, useRef } from "react";

/** px from the left edge where a swipe can begin. */
const EDGE = 28;
/** px until it's clear where a finger goes. */
const SURE = 6;
/** px a ms: a flick decides, wherever the drawer is. */
const FLICK = 0.3;
/** As --drawer-ms in index.css. */
const SETTLE_MS = 280;

/** How far the page is off it, 0 to 1, with the finger `dx` px from where it began. */
export const pulled = (from: 0 | 1, dx: number, width: number): number => Math.min(1, Math.max(0, from + dx / width));
/** Where it goes when the finger lets go. `speed`: px a ms, to the right. */
export const stays = (part: number, speed: number): boolean => (Math.abs(speed) >= FLICK ? speed > 0 : part >= 0.5);

const sheet = () => document.querySelector<HTMLElement>('[data-slot="sheet-content"][data-side="left"]');
const moving = () => document.querySelectorAll<HTMLElement>('[data-app], [data-slot="sheet-overlay"]');
const root = document.documentElement;
function paint(part: number): void {
  for (const e of moving()) e.style.setProperty("--drawer", String(part));
}
/** Something under the finger that would scroll that way itself. */
function scrolls(from: Element | null): boolean {
  for (let e = from; e && e !== document.body; e = e.parentElement) if (e.scrollLeft > 0) return true;
  return false;
}

interface Drag { id: number; from: 0 | 1; x: number; y: number; /** Where it was clear that it's a swipe. */ began?: number; part: number; last: { x: number; at: number }; speed: number }

export function useDrawerSwipe(on: boolean, open: boolean, setOpen: (open: boolean) => void): void {
  const now = useRef({ open, setOpen });
  now.current = { open, setOpen };
  // Opened with the button: its own animation again.
  useLayoutEffect(() => { if (open && root.dataset.drawer === "still") delete root.dataset.drawer; }, [open]);
  useEffect(() => {
    if (!on) return;
    let drag: Drag | null = null, timer: ReturnType<typeof setTimeout> | undefined;
    const settle = (d: Drag, stay: boolean) => {
      root.dataset.drawer = "settles";
      paint(stay ? 1 : 0);
      timer = setTimeout(() => {
        timer = undefined;
        if (stay) root.dataset.drawer = "still";
        else {
          root.dataset.drawer = "gone";
          now.current.setOpen(false);
          timer = setTimeout(() => { timer = undefined; delete root.dataset.drawer; }, 60);
        }
      }, SETTLE_MS);
    };
    const start = (e: TouchEvent) => {
      if (drag) { if (drag.began !== undefined) settle(drag, stays(drag.part, 0)); drag = null; return; }
      if (e.touches.length !== 1 || timer !== undefined) return;
      const t = e.touches[0]!, el = e.target instanceof Element ? e.target : null, is = now.current.open;
      if (is ? !el?.closest('[data-slot="sheet-content"], [data-slot="sheet-overlay"]') : t.clientX > EDGE || !el?.closest("[data-app]:not([inert])") || scrolls(el)) return;
      drag = { id: t.identifier, from: is ? 1 : 0, x: t.clientX, y: t.clientY, part: is ? 1 : 0, last: { x: t.clientX, at: e.timeStamp }, speed: 0 };
    };
    const move = (e: TouchEvent) => {
      const d = drag, t = d && [...e.changedTouches].find((x) => x.identifier === d.id);
      if (!d || !t) return;
      const dx = t.clientX - d.x, dy = t.clientY - d.y;
      if (d.began === undefined) {
        if (Math.hypot(dx, dy) < SURE) return;
        // Up, down, or the way it can't go: it's the page's.
        if (Math.abs(dx) <= Math.abs(dy) || dx > 0 === (d.from === 1) || !e.cancelable) { drag = null; return; }
        d.began = t.clientX;
        root.dataset.drawer = "drags";
        if (d.from === 0) now.current.setOpen(true);
      }
      e.preventDefault();
      const ms = e.timeStamp - d.last.at;
      if (ms > 0) d.speed = 0.6 * ((t.clientX - d.last.x) / ms) + 0.4 * d.speed;
      d.last = { x: t.clientX, at: e.timeStamp };
      d.part = pulled(d.from, t.clientX - d.began, sheet()?.offsetWidth || Math.min(320, innerWidth * 0.85));
      paint(d.part);
    };
    const end = (e: TouchEvent) => {
      const d = drag;
      if (!d || ![...e.changedTouches].some((t) => t.identifier === d.id)) return;
      drag = null;
      // A finger that rested before it let go doesn't flick.
      if (d.began !== undefined) settle(d, e.type === "touchcancel" ? d.from === 1 : stays(d.part, e.timeStamp - d.last.at > 80 ? 0 : d.speed));
    };
    const loud = { passive: false } as const;
    document.addEventListener("touchstart", start, { passive: true });
    document.addEventListener("touchmove", move, loud);
    document.addEventListener("touchend", end);
    document.addEventListener("touchcancel", end);
    return () => {
      document.removeEventListener("touchstart", start);
      document.removeEventListener("touchmove", move);
      document.removeEventListener("touchend", end);
      document.removeEventListener("touchcancel", end);
      clearTimeout(timer);
      delete root.dataset.drawer;
    };
  }, [on]);
}
