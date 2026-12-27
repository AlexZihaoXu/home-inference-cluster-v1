// The small box around something that grows (a thought, a long run of steps): it stays at the newest line, gliding to each new one,
// unless the reader scrolled up in the tall box. Between the short and the tall box its height is animated.
// (The pattern of sticking to the end is from assistant-ui's MIT reasoning.tsx.)

import { useLayoutEffect, useRef, type RefObject, type UIEvent } from "react";

/** Pixels from the bottom that still count as "at the bottom". */
const STICK_SLACK = 24;
/** Time constant (ms) of the glide to the bottom when a new line appears. */
const SCROLL_TAU_MS = 70;

const still = () => matchMedia("(prefers-reduced-motion: reduce)").matches;

interface Options {
  box: RefObject<HTMLDivElement | null>;
  /** The box's height before the last switch between short and tall, where its transition starts. */
  heightBefore: RefObject<number | null>;
  /** Shown in the box at all. */
  boxed: boolean;
  grows: boolean;
  tall: boolean;
  /** Another value: something new is in it. */
  content: unknown;
}

export function useFollowEnd({ box, heightBefore, boxed, grows, tall, content }: Options): { onScroll: (e: UIEvent<HTMLDivElement>) => void; letGo: () => void } {
  const pinned = useRef(true);
  /** scrollTop we set last, to tell our own scroll events from the reader's. */
  const ours = useRef(-1);
  const glide = useRef(0);

  // A new line glides into view (exponential ease toward the bottom) instead of jumping by a line height.
  useLayoutEffect(() => {
    const el = box.current;
    if (!el || !grows || !boxed || !pinned.current || glide.current) return;
    const reduced = still();
    let last = performance.now();
    const step = (now: number) => {
      glide.current = 0;
      if (!pinned.current) return;
      const bottom = el.scrollHeight - el.clientHeight;
      const gap = bottom - el.scrollTop;
      if (gap <= 0.5 || reduced) {
        el.scrollTop = bottom;
        ours.current = el.scrollTop;
        return;
      }
      const k = 1 - Math.exp(-(now - last) / SCROLL_TAU_MS);
      last = now;
      el.scrollTop += Math.max(1, gap * k);
      ours.current = el.scrollTop;
      glide.current = requestAnimationFrame(step);
    };
    glide.current = requestAnimationFrame(step);
  }, [content, grows, boxed, box]);
  useLayoutEffect(() => () => cancelAnimationFrame(glide.current), []);

  // Short box <-> tall box: animate between the two real heights, keeping the newest line in view.
  useLayoutEffect(() => {
    const el = box.current;
    const from = heightBefore.current;
    heightBefore.current = null;
    if (!tall) pinned.current = true;
    if (!el || from === null) return;
    const to = el.offsetHeight;
    const follow = () => {
      if (!pinned.current) return;
      el.scrollTop = el.scrollHeight;
      ours.current = el.scrollTop;
    };
    if (from === to || still()) return follow();
    const anim = el.animate([{ height: `${from}px`, maxHeight: "none" }, { height: `${to}px`, maxHeight: "none" }], { duration: 200, easing: "cubic-bezier(0.33, 1, 0.68, 1)" });
    let frame = 0;
    const step = () => {
      follow();
      if (anim.playState === "running") frame = requestAnimationFrame(step);
    };
    step();
    return () => {
      cancelAnimationFrame(frame);
      anim.cancel();
    };
  }, [tall, box, heightBefore]);

  return {
    onScroll: (e) => {
      const el = e.currentTarget;
      if (Math.abs(el.scrollTop - ours.current) < 1) return; // our own glide
      if (!tall) {
        // Nobody scrolls the short box, but selecting text or a search in the page can move it: back to the newest line.
        if (boxed && !glide.current) ours.current = el.scrollTop = el.scrollHeight - el.clientHeight;
        return;
      }
      pinned.current = el.scrollHeight - el.scrollTop - el.clientHeight < STICK_SLACK;
    },
    letGo: () => (pinned.current = false),
  };
}

/** The classes of such a box. */
export const boxLooks = (grows: boolean, tall: boolean) =>
  // While it grows: a small box that follows the newest line and leaves the wheel to the page, or a tall one, by click, that
  // scrolls without a scrollbar; the padding keeps that line clear of the bottom fade.
  `pb-1.5 ${tall ? "max-h-[80dvh] overflow-y-auto" : "max-h-[150px] overflow-y-hidden"} ${grows || !tall ? "thinking-fade no-scrollbar" : "thin-scroll overscroll-contain"}`;
