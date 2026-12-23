// A streamed answer at an even pace, unless the key's owner has turned it off (their account's setting): while it takes turns with others,
// its text goes out at the average over one round (web/shared/pace.ts) instead of in bursts. Whatever a program acts on, a
// tool call or the end, goes out at once, with all the text before it: so nothing gets slower.

import { Pace, type Round } from "../../../shared/pace.ts";
import type { Piece } from "./answer.ts";

const STEP_MS = 40;
/** So much may wait for a client that reads slowly; then nothing more is read. */
const MOST = 2000;

export async function* evenly(from: AsyncGenerator<Piece>, round: () => Round | null): AsyncGenerator<Piece> {
  const pace = new Pace();
  const ready: Piece[] = [];
  let over: { err?: unknown } | null = null;
  /** Nobody reads this any more. */
  let gone = false;
  let wake = () => {};
  let room = () => {};
  const changed = () => wake();

  const read = async () => {
    try {
      for await (const p of from) {
        const d = p === "alive" || p === "done" ? null : p.chunk.choices?.[0]?.delta;
        const size = (d?.content?.length ?? 0) + (d?.reasoning_content?.length ?? 0);
        // A sign of life isn't needed while there's text to come.
        if (p === "alive" && !pace.empty) continue;
        const now = performance.now();
        pace.set(round());
        pace.put(size, now, () => ready.push(p));
        if (size > 0 && !d.tool_calls && pace.on) pace.step(now);
        else pace.flush();
        changed();
        while (ready.length > MOST && !gone) await new Promise<void>((r) => (room = r));
        if (gone) break; // which leaves the source, too
      }
      over = {};
    } catch (err) {
      over = { err };
    }
    pace.flush();
    changed();
  };
  const timer = setInterval(() => {
    if (pace.empty) return;
    pace.set(round());
    if (pace.step(performance.now())) changed();
  }, STEP_MS);
  const reading = read();
  try {
    for (;;) {
      while (ready.length) {
        yield ready.shift()!;
        room();
      }
      if (over) {
        if ("err" in over) throw (over as { err: unknown }).err;
        return;
      }
      await new Promise<void>((r) => (wake = r));
    }
  } finally {
    clearInterval(timer);
    gone = true;
    ready.length = 0;
    room();
    void reading;
  }
}
