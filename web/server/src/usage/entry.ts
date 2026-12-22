// One request on its way, for the ledger: its row is there from the start, so that nothing is lost if the server is killed,
// and stays the same one, whichever nodes the request is tried on, until it has ended.

import type { Count, Course, Outcome, Use } from "./ledger.ts";

/** Ledger.open */
export type Open = (use: Use) => (c: Count, how: Course) => void;
/** How it ended; `error`: a short code. */
export interface End { outcome: Exclude<Outcome, "running">; error?: string }
/** What a node's queue knows of it. */
export type Going = Pick<Course, "counts" | "waited" | "paused" | "wrote">;

const NOTHING: Count = { input: 0, cached: 0, output: 0, thinking: null, estimated: false };

export class Entry {
  /** The node it is on, or was last. */
  node?: string;
  /** When it was last written (performance.now()). */
  savedAt = -Infinity;
  private readonly put?: ReturnType<Open>;
  private readonly began = performance.now();
  private readonly since: number;
  private first: number | null = null;
  private last: [Count, Going] = [NOTHING, { counts: false, waited: null, paused: null, wrote: null }];
  private over = false;

  /** Without `open` nothing is kept. */
  constructor(open?: Open, use?: Use) {
    this.since = use?.since ?? this.began;
    this.put = use && open?.({ ...use, since: this.since });
    this.write();
  }

  get kept(): boolean {
    return this.put !== undefined && !this.over;
  }

  /** The first token has come. True only once. */
  token(): boolean {
    if (this.first !== null) return false;
    this.first = performance.now() - this.since;
    return true;
  }

  /** How it stands, and with `end` how it ended: after that nothing changes any more. */
  save(c: Count, going: Going, end?: End) {
    this.last = [c, going];
    this.write(end);
  }

  /** It ended without a node having the last word on it. */
  end(end: End) {
    const [c, going] = this.last;
    // Stopped before its turn came: it has only waited.
    if (going.waited === null && end.outcome === "stopped") this.last = [c, { ...going, waited: performance.now() - this.began }];
    this.write(end);
  }

  private write(end?: End) {
    if (!this.kept) return;
    this.savedAt = performance.now();
    if (end) this.over = true;
    const [c, going] = this.last;
    try {
      this.put!(c, { ...going, node: this.node, first: this.first, outcome: "running", ...end, took: end ? this.savedAt - this.since : null });
    } catch (err) {
      console.error("usage: not saved:", err instanceof Error ? err.message : err);
    }
  }
}
