// An SSE stream to one page that is only written as fast as the page reads. What it hasn't read waits here, and not in Bun's
// own buffers, where it couldn't be thrown away again.

import type { Waiting } from "./limits.ts";

const encoder = new TextEncoder();
/** An event for any number of pages. JSON has no line breaks, so nothing in the data can begin another event. */
export const sse = (event: string, data: unknown): Uint8Array => encoder.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
const HEAD = encoder.encode("retry: 1500\n\n");
const PING = encoder.encode(": ping\n\n");
const PING_MS = 15_000;
/** Small events go out together up to this. */
const PIECE = 64 * 1024;
/** What an event costs here: itself and about what keeping it takes, or millions of tiny ones would count as little. */
const cost = (e: Uint8Array) => (e === HEAD ? 0 : e.length + 100);

export class Outbox {
  private queue: Uint8Array[] = [HEAD];
  /** Kept back until `release`. */
  private held: Uint8Array[] = [];
  private bytes = 0;
  private wake: (() => void) | null = null;
  private open = true;
  private ending = false;
  private wrote: number;

  /** `drained`: everything was read. `closed`: the page has gone, or `end` was called; once. */
  constructor(private readonly d: { person: string; waiting: Waiting; clock: () => number; drained?: () => void; closed: () => void }) {
    this.wrote = d.clock();
  }

  readonly stream = new ReadableStream<Uint8Array>(
    {
      pull: async (c) => {
        while (!this.queue.length && this.open && !this.ending) {
          this.d.drained?.();
          if (!this.queue.length) await new Promise<void>((r) => (this.wake = r));
        }
        if (this.queue.length) return c.enqueue(this.piece());
        this.close();
        try {
          c.close();
        } catch {
          // it was cancelled
        }
      },
      cancel: () => this.close(),
    },
    { highWaterMark: 0 },
  );

  private piece(): Uint8Array {
    let [n, size] = [0, 0];
    while (n < this.queue.length && (n === 0 || size + this.queue[n]!.length <= PIECE)) size += this.queue[n++]!.length;
    const list = this.queue.splice(0, n);
    this.give(list.reduce((sum, e) => sum + cost(e), 0));
    return n === 1 ? list[0]! : Buffer.concat(list, size);
  }

  private give(bytes: number) {
    this.bytes -= bytes;
    this.d.waiting.remove(this.d.person, bytes);
  }

  /** False: too much is waiting, so everything that was is thrown away. */
  push(event: Uint8Array, hold = false): boolean {
    if (!this.open || this.ending) return true;
    if (!this.d.waiting.add(this.d.person, this.bytes, cost(event))) {
      this.clear();
      this.go(); // it may have read everything already
      return false;
    }
    this.bytes += cost(event);
    (hold ? this.held : this.queue).push(event);
    if (!hold) this.go();
    return true;
  }

  release() {
    for (const e of this.held) this.queue.push(e);
    this.held = [];
    this.go();
  }

  /** What was kept back is no longer wanted. */
  drop() {
    this.give(this.held.reduce((sum, e) => sum + cost(e), 0));
    this.held = [];
  }

  clear() {
    this.queue = this.queue[0] === HEAD ? [HEAD] : [];
    this.held = [];
    this.give(this.bytes);
  }

  /** So that nothing in between takes a quiet stream for a dead one. */
  tick() {
    if (this.open && !this.queue.length && this.d.clock() - this.wrote >= PING_MS) this.push(PING);
  }

  private go() {
    this.wrote = this.d.clock();
    this.wake?.();
    this.wake = null;
  }

  /** Ends the stream once what is waiting was read. */
  end() {
    this.ending = true;
    this.go();
  }

  /** Ends it now. */
  close() {
    if (!this.open) return;
    this.open = false;
    this.clear();
    this.queue = [];
    this.go();
    this.d.closed();
  }

  response(): Response {
    return new Response(this.stream, { headers: { "Content-Type": "text/event-stream; charset=utf-8", "Cache-Control": "no-store", "X-Accel-Buffering": "no" } });
  }
}
