// The line under a reply while it's written: tokens so far, speed and time, counting up smoothly. It has the place and
// height of the row with the buttons and the final stats, which follows it, so nothing moves at the end.

import { glide, liveLine, type Glide, type LiveLine } from "@/lib/stats";
import type { LiveRun } from "@/lib/use-run";
import { useEffect, useRef } from "react";
import { HourglassIcon } from "./icons/HourglassIcon";
import { Flow } from "./InOut";

/** A wait shorter than this isn't mentioned. */
const WAIT_MS = 500;
/** Without a token for this long it isn't writing. */
const WRITING_MS = 700;
/** The arrow for tokens in stays lit until its number has stood still for this long. */
const SETTLED_MS = 2000;
const PARTS = ["note", "input", "output", "context", "speed", "time"] as const satisfies ReadonlyArray<keyof LiveLine>;

/** `waits`: it paused, and others are being answered. */
export function LiveStats({ run, waits }: { run: LiveRun | null; waits: boolean }) {
  const line = useRef<HTMLDivElement>(null);
  const now = useRef({ run, waits });
  now.current = { run, waits };
  useEffect(() => {
    // Written straight into the page: a frame of this shouldn't draw the whole answer again.
    let shown: Glide | null = null;
    let last = performance.now();
    let waitingSince: number | null = null;
    let tokens = -1;
    let tokenAt = -Infinity;
    let input = "";
    let inputAt = -Infinity;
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
      const parts = liveLine({ ...shown, tokens: Math.floor(shown.tokens + 0.01), ms: at - p.startedAt, waiting: waitingSince !== null && at - waitingSince > WAIT_MS, final: run.stats ?? null });
      if (p.tokens !== tokens) {
        if (p.tokens > 0) tokenAt = p.at;
        tokens = p.tokens;
      }
      if (parts.input !== input) {
        input = parts.input;
        inputAt = at;
      }
      const running = run.status === "running" && !waits;
      const writing = running && at - tokenAt < WRITING_MS;
      const reading = running && !run.waiting && !writing && !run.steps.some((s) => s.status === "running");
      PARTS.forEach((name, i) => {
        const box = el.children[i] as HTMLElement;
        const text = box.lastElementChild ?? box; // beside its icon, if it has one
        if (text.textContent !== parts[name]) text.textContent = parts[name];
        box.hidden = !parts[name];
        box.toggleAttribute("data-on", (name === "input" && running && (reading || at - inputAt < SETTLED_MS)) || (name === "output" && writing));
      });
    });
    return () => cancelAnimationFrame(frame);
  }, []);
  // The parts in the order of PARTS.
  return (
    <div className="live-stats flex min-h-7 min-w-0 items-center text-[12px] text-muted-foreground" aria-hidden>
      <div ref={line} className="reply-stats">
        <span hidden className="inline-flex items-center gap-1.5">
          <HourglassIcon className="size-3.5 shrink-0" />
          <span />
        </span>
        <Flow way="in" />
        <Flow way="out" />
        <Flow way="context" className="max-sm:hidden" />
        <span hidden />
        <span hidden />
      </div>
    </div>
  );
}
