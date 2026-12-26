// Starting or ending a map takes a few frames. While the page is scrolled that would be felt, so it waits until the scrolling rests.

/** px a ms: slower than this it counts as resting. */
const SLOW = 0.15;
const REST_MS = 120;
/** A page that is being written may never rest. */
const MOST_MS = 1500;

let fast = -Infinity;
const seen = new WeakMap<EventTarget, { at: number; y: number }>();
if (typeof document !== "undefined") {
  document.addEventListener("scroll", (e) => {
    const el = e.target === document ? document.scrollingElement : (e.target as Element);
    if (!el) return;
    const now = performance.now(), y = el.scrollTop, was = seen.get(el);
    if (!was || Math.abs(y - was.y) / Math.max(1, now - was.at) > SLOW) fast = now;
    seen.set(el, { at: now, y });
  }, { capture: true, passive: true });
}

/** Runs `f` once the page rests; what it gives back calls that off. */
export function whenCalm(f: () => void): () => void {
  const from = performance.now();
  let t = setTimeout(function look() {
    const now = performance.now();
    if (now - fast >= REST_MS || now - from > MOST_MS) f();
    else t = setTimeout(look, 50);
  }, REST_MS);
  return () => clearTimeout(t);
}
