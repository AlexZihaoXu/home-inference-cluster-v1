// Turning fetched pages into Markdown without holding up everyone else: each page in a process of its own (read-page.ts),
// which is killed when it takes too long.
//
// A process and not a Worker: Bun can't stop a Worker while it is inside a regex, and that is where pages made to be slow
// keep the libraries. And when a page takes too much memory, the kernel ends that process and not the app.

import { join } from "node:path";
import { type Extracted, MAX_MARKDOWN_CHARS } from "./extract.ts";
import { FetchFailed } from "./safe-fetch.ts";

/** For one page. An ordinary one takes a fraction of a second, 2 MiB of text about two. */
const LIMIT_MS = 5000;
const AT_ONCE = 2;
const WAITING = 8;
/** Next to this file, in the source as in the bundle (the Dockerfile builds it as a second entry). */
const SCRIPT = join(import.meta.dir, import.meta.path.endsWith(".ts") ? "read-page.ts" : "read-page.js");

export class Pages {
  private running = 0;
  private readonly queue: Array<() => void> = [];
  constructor(private readonly limitMs = LIMIT_MS) {}

  /** Throws FetchFailed, with a text for the model. */
  async extract(body: Uint8Array, contentType: string, signal?: AbortSignal, maxChars = MAX_MARKDOWN_CHARS): Promise<Extracted> {
    if (this.running < AT_ONCE) this.running++;
    else {
      if (this.queue.length >= WAITING) throw new FetchFailed("too many pages are being read right now; try again in a moment");
      await new Promise<void>((go) => this.queue.push(go)); // whoever finishes hands over the place
    }
    try {
      if (signal?.aborted) throw new FetchFailed("cancelled");
      return await this.run(body, contentType, maxChars, signal);
    } finally {
      const go = this.queue.shift();
      if (go) go();
      else this.running--;
    }
  }

  private async run(body: Uint8Array, contentType: string, maxChars: number, signal?: AbortSignal): Promise<Extracted> {
    const head = new TextEncoder().encode(`${JSON.stringify({ contentType, maxChars })}\n`);
    const p = Bun.spawn([process.execPath, "--smol", SCRIPT], { stdin: new Blob([head, body]), stdout: "pipe", stderr: "ignore", env: {} });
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
      if (signal?.aborted) throw new FetchFailed("cancelled");
      if (late) throw new FetchFailed(`the page is too complicated to read (it took more than ${this.limitMs / 1000} s); use another source`);
      if (p.signalCode) throw new FetchFailed("the page takes too much memory to read; use another source");
      const { page, error } = JSON.parse(said || `{"error":"the page could not be read"}`) as { page?: Extracted; error?: string };
      if (!page) throw new FetchFailed(error ?? "the page could not be read");
      return page;
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener("abort", stop);
    }
  }
}
