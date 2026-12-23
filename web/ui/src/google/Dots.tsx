// What is behind the sign-in: a field of small dots, through which a wave in the accent colour drifts slowly. Near the
// pointer they light up a little. Around the middle, where the text is, and towards the edges they are fainter.

import { useAppearance } from "@/lib/appearance";
import { useEffect, useRef } from "react";
import { smooth, waveAt } from "./wave";

const GAP = 26;
/** Drawn at most this often: it's slow, more wouldn't be seen. */
const FRAME_MS = 32;
const REACH = 170;

export function Dots() {
  const ref = useRef<HTMLCanvasElement>(null);
  const appearance = useAppearance();
  useEffect(() => {
    const canvas = ref.current;
    const c = canvas?.getContext("2d");
    if (!canvas || !c) return;
    const css = getComputedStyle(document.documentElement);
    const [plain, accent] = [css.getPropertyValue("--foreground").trim(), css.getPropertyValue("--primary").trim()];
    const still = window.matchMedia("(prefers-reduced-motion: reduce)");
    let [w, h, frame, last] = [0, 0, 0, -Infinity];
    /** The pointer, and how much it counts: that grows and fades, so nothing jumps. */
    const at = { x: 0, y: 0, tx: 0, ty: 0, on: 0, want: 0 };

    const draw = (ms: number) => {
      const t = 40 + ms / 1000;
      c.clearRect(0, 0, w, h);
      const [left, top] = [(w % GAP) / 2, (h % GAP) / 2];
      const far = Math.hypot(w, h) / 2;
      for (let y = top; y <= h; y += GAP) {
        for (let x = left; x <= w; x += GAP) {
          const [dx, dy] = [x - w / 2, y - h / 2];
          const calm = smooth((Math.hypot(dx / 1.25, dy) - 130) / 190);
          const edge = 1 - 0.55 * smooth((Math.hypot(dx, dy) / far - 0.45) / 0.55);
          const near = at.on > 0.01 ? at.on * smooth(1 - Math.hypot(x - at.x, y - at.y) / REACH) : 0;
          const lit = Math.max(waveAt(x, y, t), near * 0.85) * edge * (0.12 + 0.88 * calm);
          const r = 1 + lit * 1.5;
          c.globalAlpha = 0.13 * edge * (0.3 + 0.7 * calm) * (1 - lit);
          c.fillStyle = plain;
          c.beginPath();
          c.arc(x, y, r, 0, 7);
          c.fill();
          if (lit < 0.02) continue;
          c.globalAlpha = Math.min(0.9, lit * 1.15);
          c.fillStyle = accent;
          c.fill();
        }
      }
    };
    const tick = (ms: number) => {
      frame = requestAnimationFrame(tick);
      if (ms - last < FRAME_MS) return;
      last = ms;
      at.on += (at.want - at.on) * 0.08;
      at.x += (at.tx - at.x) * 0.16;
      at.y += (at.ty - at.y) * 0.16;
      draw(ms);
    };
    const start = () => {
      cancelAnimationFrame(frame);
      if (still.matches) draw(0);
      else frame = requestAnimationFrame(tick);
    };
    const size = () => {
      const scale = Math.min(2, window.devicePixelRatio || 1);
      [w, h] = [canvas.clientWidth, canvas.clientHeight];
      [canvas.width, canvas.height] = [Math.round(w * scale), Math.round(h * scale)];
      c.setTransform(scale, 0, 0, scale, 0, 0);
      draw(still.matches ? 0 : performance.now()); // a new size empties it: not a moment without
    };
    const move = (e: PointerEvent) => {
      if (e.pointerType === "touch") return;
      if (at.on < 0.02) [at.x, at.y] = [e.clientX, e.clientY];
      [at.tx, at.ty, at.want] = [e.clientX, e.clientY, 1];
    };
    const gone = () => (at.want = 0);
    const seen = new ResizeObserver(size);
    seen.observe(canvas);
    size();
    start();
    still.addEventListener("change", start);
    window.addEventListener("pointermove", move);
    document.documentElement.addEventListener("pointerleave", gone);
    return () => {
      cancelAnimationFrame(frame);
      seen.disconnect();
      still.removeEventListener("change", start);
      window.removeEventListener("pointermove", move);
      document.documentElement.removeEventListener("pointerleave", gone);
    };
  }, [appearance]);
  return <canvas ref={ref} aria-hidden className="pointer-events-none fixed inset-0 size-full animate-in duration-1000 fade-in-0 motion-reduce:animate-none" />;
}
