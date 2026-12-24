// Searching files without holding up everyone else: each search in a process of its own (find-process.ts), which is killed
// when it takes too long. A pattern can take for ever on the wrong line, and nothing else can stop it (web/pages.ts has more).

import { join } from "node:path";
import type { Found } from "../files/find.ts";
import type { Job } from "./find-process.ts";

const LIMIT_MS = 10_000;
const AT_ONCE = 2;
const WAITING = 8;
/** Next to this file, in the source as in the bundle (the Dockerfile builds it as an entry of its own). */
const SCRIPT = join(import.meta.dir, import.meta.path.endsWith(".ts") ? "find-process.ts" : "find-process.js");

export class Searches {
  private running = 0;
  private readonly queue: Array<() => void> = [];
  constructor(private readonly limitMs = LIMIT_MS) {}

  /** Throws with a text for the model. */
  async run(job: Job, signal?: AbortSignal): Promise<Found> {
    if (!job.files.length) return { hits: [], total: 0, files: 0 };
    if (this.running < AT_ONCE) this.running++;
    else {
      if (this.queue.length >= WAITING) throw new Error("Too many searches are running right now. Try again in a moment.");
      await new Promise<void>((go) => this.queue.push(go)); // whoever finishes hands over the place
    }
    try {
      return await this.process(job, signal);
    } finally {
      const go = this.queue.shift();
      if (go) go();
      else this.running--;
    }
  }

  private async process(job: Job, signal?: AbortSignal): Promise<Found> {
    if (signal?.aborted) throw new Error("Operation aborted");
    const p = Bun.spawn([process.execPath, "--smol", SCRIPT], { stdin: new Blob([JSON.stringify(job)]), stdout: "pipe", stderr: "ignore", env: {} });
    let late = false;
    const timer = setTimeout(() => {
      late = true;
      p.kill("SIGKILL");
    }, this.limitMs);
    const stop = () => p.kill("SIGKILL");
    signal?.addEventListener("abort", stop, { once: true });
    try {
      const said = await new Response(p.stdout).text();
      await p.exited;
      if (signal?.aborted) throw new Error("Operation aborted");
      if (late) throw new Error(`The search took more than ${this.limitMs / 1000} s and was stopped. Use a simpler pattern or plain words, or search fewer files.`);
      const { found, error } = JSON.parse(said || "{}") as { found?: Found; error?: string };
      if (!found) throw new Error(error ?? "The search took too much memory. Search fewer files.");
      return found;
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener("abort", stop);
    }
  }
}
