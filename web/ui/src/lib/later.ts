// Work that may wait: drawing the parts of a long text that nobody sees yet, and colouring long code. It runs in small
// steps between frames, so typing and scrolling stay quick meanwhile.

/** A step stops taking on more after this long (ms). */
const STEP_MS = 8;
/** On a page that is busy all the time, a step at least this often (ms). */
const BUSY_MS = 250;

/** Does a bit. True: there's more; false: that was all; null: more, but not before the next frame. */
export type Run = () => boolean | null;

interface Job {
  run: Run;
}

/** The newest job first: a chat's last message is mounted last, and it's what the reader sees. */
const jobs: Job[] = [];
let waiting = false;

function next() {
  if (waiting || jobs.length === 0) return;
  waiting = true;
  // When there's nothing else to do; now and then also when there always is (a reply being written on a slow device).
  if (typeof requestIdleCallback === "function") requestIdleCallback(step, { timeout: BUSY_MS });
  else setTimeout(step, 30);
}

/** The reader is typing or scrolling: that goes first. */
const HANDS_MS = 200;
let hands = -HANDS_MS;
if (typeof document !== "undefined") {
  for (const e of ["keydown", "wheel", "touchmove"]) document.addEventListener(e, () => (hands = performance.now()), { passive: true, capture: true });
}

function step() {
  waiting = false;
  const rest = hands + HANDS_MS - performance.now();
  if (rest > 0) {
    waiting = true;
    setTimeout(() => {
      waiting = false;
      next();
    }, rest);
    return;
  }
  const until = performance.now() + STEP_MS;
  while (jobs.length && performance.now() < until) {
    const job = jobs[jobs.length - 1]!;
    const more = job.run();
    if (more) continue;
    if (more === null) break;
    const at = jobs.indexOf(job);
    if (at >= 0) jobs.splice(at, 1);
  }
  next();
}

/** Runs `run` again and again, a bit at a time, until it returns false. Returns how to stop it. */
export function later(run: Run): () => void {
  const job = { run };
  jobs.push(job);
  next();
  return () => {
    const at = jobs.indexOf(job);
    if (at >= 0) jobs.splice(at, 1);
  };
}
