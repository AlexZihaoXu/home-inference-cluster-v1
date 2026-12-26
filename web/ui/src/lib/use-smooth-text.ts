// Smooth streaming (INF-1): reveals a growing text letter by letter at an even pace, with a spring on
// the visible length (lib/smooth.ts) and a fade clock for the newest letters.
//
// - Only text that arrives while this component watches the live run is animated. Text that is
//   already there on the first live render (a page load or a reattach) shows at once, and history
//   never animates.
// - A page that was out of sight shows at once what came meanwhile (lib/behind.ts), and goes on from there.
// - After the run ends, the rest is revealed quickly (finishing spring), then the text is passed
//   through unchanged.
// - prefers-reduced-motion: no reveal, no fade; the text shows as it arrives.

import { useCallback, useLayoutEffect, useReducer, useRef, useSyncExternalStore } from "react";
import { behind } from "./behind";
import { continues } from "./continues";
import { SafeCut } from "./safe-cut";
import { FadeClock, stepReveal } from "./smooth";
import { SMOOTH, type SmoothConfig } from "./smooth-config";

interface Reveal {
  x: number;
  v: number;
  /** Visible length (characters). */
  cut: number;
  /** The visible prefix, to check that new text extends it. */
  shown: string;
  target: string;
  final: boolean;
  hold: boolean;
  limit: number;
  rate: number;
  rateLen: number;
  rateAt: number;
  last: number;
  raf: number;
  wasYoung: boolean;
  clock: FadeClock;
  safe: SafeCut;
}

export interface SmoothText {
  /** The text to render now. */
  text: string;
  /** The fade clock for the newest letters, or null when nothing animates. */
  clock: FadeClock | null;
  /** True while received text is still waiting to be revealed. */
  revealing: boolean;
}

const reducedQuery = "(prefers-reduced-motion: reduce)";
const subscribeReduced = (fn: () => void) => {
  if (typeof matchMedia === "undefined") return () => {};
  const mq = matchMedia(reducedQuery);
  mq.addEventListener("change", fn);
  return () => mq.removeEventListener("change", fn);
};
const getReduced = () => typeof matchMedia !== "undefined" && matchMedia(reducedQuery).matches;

export function usePrefersReducedMotion() {
  return useSyncExternalStore(subscribeReduced, getReduced, () => false);
}

/** All of it is there, without a reveal. */
function showAll(r: Reveal, target: string) {
  r.x = r.cut = r.rateLen = target.length;
  r.v = 0;
  r.shown = target;
  r.clock.clear();
}

/**
 * @param target the full text received so far
 * @param live   the text is streaming now (the reveal starts on the first live render)
 * @param hold   don't reveal yet (the answer waits until the thinking above it has been revealed)
 * @param limit  reveal at most this many characters for now (a later round waits for the one above it);
 *               ignored when nothing animates
 * @param pace   how it flows; for text that comes in larger clumps, a calmer one
 */
export function useSmoothText(target: string, live: boolean, hold = false, limit = Infinity, pace: SmoothConfig = SMOOTH): SmoothText {
  const reduced = usePrefersReducedMotion();
  const [, rerender] = useReducer((n: number) => n + 1, 0);
  const ref = useRef<Reveal | null>(null);

  if (reduced && ref.current) {
    cancelAnimationFrame(ref.current.raf);
    ref.current = null;
  }
  // Start on the first live render, with what's already there shown at once.
  if (!ref.current && live && !reduced) {
    ref.current = {
      x: target.length, v: 0, cut: target.length, shown: target, target, final: false, hold, limit, rate: 0,
      rateLen: target.length, rateAt: 0, last: 0, raf: 0, wasYoung: false, clock: new FadeClock(), safe: new SafeCut(),
    };
  }
  const r = ref.current;
  // Not a continuation of what's shown (another version, a reload with different text), or the page is behind: show it all.
  if (r && (target.length < r.cut || !continues(target, r.shown) || (target.length > r.cut && behind()))) showAll(r, target);

  const frame = useCallback((now: number) => {
    const s = ref.current;
    if (!s) return;
    s.raf = 0;
    if (s.cut < s.target.length && behind()) {
      showAll(s, s.target);
      rerender();
    }
    const dt = s.last ? (now - s.last) / 1000 : 1 / 60;
    const prev = s.last || now - 1000 / 60;
    s.last = now;

    // Incoming rate (characters per second), a moving average over real time (also across pauses).
    const rdt = s.rateAt ? Math.min((now - s.rateAt) / 1000, 2) : 1 / 60;
    s.rateAt = now;
    const grew = Math.max(0, s.target.length - s.rateLen);
    s.rateLen = s.target.length;
    if (rdt > 0) s.rate += (grew / rdt - s.rate) * (1 - Math.exp(-rdt / pace.rateTauS));

    // A limit is a round's boundary: what's before it is complete, so it shows whole at the end.
    const len = Math.max(s.cut, Math.min(s.target.length, s.limit));
    let cut = s.cut;
    if (!s.hold) {
      const next = stepReveal({ x: s.x, v: s.v }, { target: len, dt, rate: s.rate, finishing: s.final }, pace);
      cut = Math.max(s.cut, Math.min(len, s.safe.at(s.target, next.x, s.final || (len < s.target.length && next.x >= len))));
      s.x = Math.max(next.x, cut);
      s.v = next.v;
    }
    const changed = cut > s.cut;
    if (changed) {
      s.clock.add(s.cut, cut, prev, now);
      s.cut = cut;
      s.shown = s.target.slice(0, cut);
    }
    s.clock.tick(now);
    const young = s.clock.youngFrom !== Infinity;
    if (changed) rerender();
    // Blocks re-render when they start or stop holding fading letters (also on the frame the last one
    // is done, so its element goes and the text is plain again). The fade itself is CSS.
    if (young || s.wasYoung) s.clock.emit();
    s.wasYoung = young;

    const moving = !s.hold && (s.x < len || (s.final && s.cut < len));
    if (moving || young) s.raf = requestAnimationFrame(frame);
    else s.last = 0;
  }, [pace]);

  // New text, the run ended, or the hold lifted: (re)start the frame loop.
  useLayoutEffect(() => {
    const s = ref.current;
    if (!s) return;
    s.target = target;
    s.final = !live;
    s.hold = hold;
    s.limit = limit;
    if (!s.raf && !hold && (s.cut < Math.min(target.length, limit) || s.clock.youngFrom !== Infinity)) {
      s.raf = requestAnimationFrame(frame);
    }
  }, [target, live, hold, limit, frame]);

  useLayoutEffect(
    () => () => {
      if (ref.current) cancelAnimationFrame(ref.current.raf);
    },
    [],
  );

  if (!r) return { text: target, clock: null, revealing: false };
  return { text: r.shown, clock: r.clock, revealing: r.cut < target.length };
}
