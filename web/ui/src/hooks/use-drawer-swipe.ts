// The drawer on a phone lies under the page, and the page goes with the finger: a swipe to the right, from anywhere on it, moves it off the drawer, and one to the left
// back over it. The other way round for what the buttons at the right open (files/asides.ts): a swipe to the left moves the page off it, and one to the right back.
// It can be taken at any time, also on its way.
// React only knows open and closed; what is between is set here on the page and on the overlay that lies on it, and their own motion rests meanwhile (index.css, data-drawer).

import { coverClose, nextAside } from "@/files/asides";
import { useEffect, useLayoutEffect, useRef } from "react";

/** px from the left edge where a swipe is always meant for the drawer. */
const EDGE = 28;
/** px until it's clear where a finger goes. */
const SURE = 6;
/** Further in, the finger must go this much more sideways than up or down: a thumb that scrolls goes in a curve. */
const SIDEWAYS = 1.2;
/** ms a finger may rest there before it goes: longer is a long press, which selects text. */
const REST_MS = 400;
/** How much of the way is enough, for a finger that lets go without a flick. */
const ENOUGH = 0.25;
/** px a ms: a flick decides, wherever the page is. */
const FLICK = 0.2;
/** As --drawer-ms in index.css. */
const SETTLE_MS = 280;

/** Where the page is: 1 to the right, off the drawer, and -1 to the left, off what is at the right. */
export type Place = -1 | 0 | 1;
/** Where it is with the finger `dx` px from where it began. `side`: the end it goes to or comes from. */
export const pulled = (from: number, side: -1 | 1, dx: number, width: number): number => {
  const at = from + dx / width;
  return side > 0 ? Math.min(1, Math.max(0, at)) : Math.max(-1, Math.min(0, at));
};
/** Whether it's off when the finger lets go. `speed`: px a ms, to the right. */
export const stays = (from: Place, side: -1 | 1, part: number, speed: number): boolean => {
  const off = part * side;
  return Math.abs(speed) >= FLICK ? speed * side > 0 : from === 0 ? off >= ENOUGH : off > 1 - ENOUGH;
};

const sheet = () => document.querySelector<HTMLElement>('[data-slot="sheet-content"][data-side="left"]');
const moving = () => document.querySelectorAll<HTMLElement>('[data-app], [data-slot="sheet-overlay"]');
const root = document.documentElement;
function paint(part: number): void {
  for (const e of moving()) e.style.setProperty("--drawer", String(part));
}
/** px beyond the screen's edge where it stops at the left (index.css). */
const BEYOND = 32;
const wide = (side: -1 | 1) => (side < 0 ? innerWidth + BEYOND : sheet()?.offsetWidth || Math.min(320, innerWidth * 0.85));
/** Where the page is now, also on its way: a finger can take it there. */
function placed(): number {
  const x = document.querySelector("[data-app]")?.getBoundingClientRect().left ?? 0;
  return Math.abs(x) < 1 ? 0 : Math.max(-1, Math.min(1, x / wide(x < 0 ? -1 : 1)));
}
/** Something under the finger would scroll that way itself. `way`: where the finger goes. */
function scrolls(from: Element | null, way: number): boolean {
  for (let e = from; e && e !== document.body; e = e.parentElement) {
    if (way > 0 ? e.scrollLeft > 0 : e.scrollWidth - e.clientWidth - e.scrollLeft > 1 && /auto|scroll/.test(getComputedStyle(e).overflowX)) return true;
  }
  return false;
}
/** Something under the finger that is dragged sideways itself: a slider, a chart that is read with the finger. They say so with their touch-action. */
function dragged(from: Element | null): boolean {
  for (let e = from; e && e !== document.body; e = e.parentElement) {
    if (e.matches('input[type="range"], [role="slider"]') || !/auto|manipulation|pan-x/.test(getComputedStyle(e).touchAction)) return true;
  }
  return false;
}
/** Text is selected: the finger may be at one of its ends. */
function selects(): boolean {
  const e = document.activeElement;
  if (e instanceof HTMLTextAreaElement) return e.selectionStart !== e.selectionEnd;
  return getSelection()?.isCollapsed === false;
}

interface Drag {
  id: number; el: Element | null; x: number; y: number;
  /** When it touched, ms; 0 where a rest doesn't matter: at the edge, and on the drawer. */ at: number;
  /** Where it was clear that it's a swipe, and where the page was then. */ began?: number; base: number;
  /** The place it had, or was on its way to. */ from: Place;
  side: -1 | 1; part: number; last: { x: number; at: number }; speed: number;
}

/** What is over the page, on its way out or not. While one is there the browser gives a touch on the page to the page's root. */
const OVER = '[data-slot="sheet-content"], [data-slot="sheet-overlay"], .file-cover';

export function useDrawerSwipe(on: boolean, open: boolean, setOpen: (open: boolean) => void): void {
  const now = useRef({ open, setOpen });
  now.current = { open, setOpen };
  // Opened with the button: its own animation again.
  useLayoutEffect(() => { if (open && root.dataset.drawer === "still") delete root.dataset.drawer; }, [open]);
  useEffect(() => {
    if (!on) return;
    let drag: Drag | null = null, timer: ReturnType<typeof setTimeout> | undefined;
    /** Where the page is going by itself. */
    let going: Place | null = null;
    const settle = (d: Drag, off: boolean) => {
      // Nothing came at the right after all.
      const stay = off && (d.side > 0 || coverClose() !== null);
      going = stay ? d.side : 0;
      root.dataset.drawer = "settles";
      paint(going);
      clearTimeout(timer);
      timer = setTimeout(() => {
        going = null;
        if (stay) return void (root.dataset.drawer = "still");
        root.dataset.drawer = "gone";
        if (d.side > 0) now.current.setOpen(false); else coverClose()?.();
        timer = setTimeout(() => delete root.dataset.drawer, 60);
      }, SETTLE_MS);
    };
    const place = (): Place => going ?? (now.current.open ? 1 : coverClose() ? -1 : 0);
    const start = (e: TouchEvent) => {
      // A second finger, or one whose end never came.
      if (drag) {
        const d = drag;
        drag = null;
        if (d.began !== undefined) settle(d, stays(d.from, d.side, d.part, 0));
      }
      if (e.touches.length !== 1) return;
      const t = e.touches[0]!, el = e.target instanceof Element ? e.target : null, from = place();
      if (!el || !(el === root || el === document.body || el.closest(OVER) || (from === 0 && el.closest("[data-app]:not([inert])")))) return;
      const inner = from < 0 || (from === 0 && t.clientX > EDGE);
      if (inner && (dragged(el) || selects())) return;
      drag = { id: t.identifier, el, x: t.clientX, y: t.clientY, at: inner ? e.timeStamp : 0, base: from, from, side: from || 1, part: from, last: { x: t.clientX, at: e.timeStamp }, speed: 0 };
      // What was touched may go while the finger is still down, and then only it is told of the rest.
      el.addEventListener("touchmove", alone, { passive: false });
      el.addEventListener("touchend", alone);
      el.addEventListener("touchcancel", alone);
    };
    const alone = (e: Event) => {
      const el = e.currentTarget as Element;
      if (!el.isConnected) (e.type === "touchmove" ? move : end)(e as TouchEvent);
      if (e.type !== "touchmove") for (const type of ["touchmove", "touchend", "touchcancel"]) el.removeEventListener(type, alone);
    };
    const move = (e: TouchEvent) => {
      const d = drag, t = d && [...e.changedTouches].find((x) => x.identifier === d.id);
      if (!d || !t) return;
      const dx = t.clientX - d.x, dy = t.clientY - d.y;
      if (d.began === undefined) {
        if (Math.hypot(dx, dy) < SURE) return;
        const way = dx > 0 ? 1 : -1, base = placed(), side = base > 0 ? 1 : base < 0 ? -1 : d.from || way;
        const comes = side < 0 && !coverClose() ? nextAside() : null;
        // Up, down, or a way it can't go: it's the page's.
        if (Math.abs(dx) <= Math.abs(dy) * (d.at ? SIDEWAYS : 1) || (d.at && e.timeStamp - d.at > REST_MS) || way === base || (side < 0 && !comes && !coverClose()) || !e.cancelable || (d.from < 1 && scrolls(d.el, way))) {
          drag = null;
          return;
        }
        clearTimeout(timer);
        d.from = place();
        going = null;
        d.began = t.clientX;
        d.base = d.part = base;
        d.side = side;
        paint(base);
        root.dataset.drawer = "drags";
        if (comes) comes.toggle(); else if (side > 0 && !now.current.open) now.current.setOpen(true);
      }
      e.preventDefault();
      const ms = e.timeStamp - d.last.at;
      if (ms > 0) d.speed = 0.6 * ((t.clientX - d.last.x) / ms) + 0.4 * d.speed;
      d.last = { x: t.clientX, at: e.timeStamp };
      d.part = pulled(d.base, d.side, t.clientX - d.began, wide(d.side));
      paint(d.part);
    };
    const end = (e: TouchEvent) => {
      const d = drag;
      if (!d || ![...e.changedTouches].some((t) => t.identifier === d.id)) return;
      drag = null;
      // A finger that rested before it let go doesn't flick.
      if (d.began !== undefined) settle(d, e.type === "touchcancel" ? d.from !== 0 : stays(d.from, d.side, d.part, e.timeStamp - d.last.at > 80 ? 0 : d.speed));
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
