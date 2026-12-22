// The line under a reply while it's written: tokens so far, speed and time, counting up smoothly. It has the place and
// height of the row with the buttons and the final stats, which follows it, so nothing moves at the end.

import { glide, liveLine, type Glide } from "@/lib/stats";
import type { LiveRun } from "@/lib/use-run";
import { useEffect, useRef } from "react";

/** A wait shorter than this isn't mentioned. */
const WAIT_MS = 500;

/** `waits`: it paused, and others are being answered. */
export function LiveStats({ run, waits }: { run: LiveRun | null; waits: boolean }) {
  const line = useRef<HTMLSpanElement>(null);
  const now = useRef({ run, waits });
  now.current = { run, waits };
  useEffect(() => {
    // Written straight into the page: a frame of this shouldn't draw the whole answer again.
    let shown: Glide | null = null;
    let last = performance.now();
    let waitingSince: number | null = null;
    let frame = requestAnimationFrame(function step(t) {
      frame = requestAnimationFrame(step);
      const { run, waits } = now.current;
      const el = line.current;
      const dt = Math.min(250, Math.max(0, t - last));
      last = t;
      if (!run || !el) return;
      const at = performance.now();
      const p = run.progress;
      waitingSince = waits ? (waitingSince ?? at) : null;
      // A page opened in the middle starts with the numbers as they are.
      shown = glide(shown ?? p, p, at - p.at, dt, run.status === "running" && !waits && run.phase !== "waiting");
      const text = liveLine({ ...shown, tokens: Math.floor(shown.tokens + 0.01), ms: at - p.startedAt, waiting: waitingSince !== null && at - waitingSince > WAIT_MS, final: run.stats ?? null });
      if (el.textContent !== text) el.textContent = text;
    });
    return () => cancelAnimationFrame(frame);
  }, []);
  return (
    <div className="live-stats flex min-h-7 min-w-0 items-center text-[12px] whitespace-nowrap text-muted-foreground tabular-nums" aria-hidden>
      <span ref={line} className="truncate" />
    </div>
  );
}
