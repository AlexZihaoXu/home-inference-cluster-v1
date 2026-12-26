// The jobs of a session: which there are, when each is due, one run at a time, and what is kept of them. What a run does is cron.ts' business.

import { after, type When } from "./times.ts";

export type End = "nothing" | "report" | "merge" | "failed";
export interface Job {
  id: string; name: string; prompt: string; when: When; where: "branch" | "fresh"; script?: string; note?: string;
  /** How many runs are over, of `most`; without it there's no end. */
  runs: number; most?: number;
  created: number; next?: number; over?: true;
  /** Runs that failed one after another. */
  failures: number;
  last?: { at: number; end: End; line: string };
}
/** How a run went. `lost`: it doesn't count, as pi loaded its packages again. */
export interface Outcome { end: End; line: string; note?: string; done?: true; lost?: true; byUser?: true; /** Tells the main agent. */ post?: () => void }
/** The time, which a test moves itself. */
export interface Clock { now(): number; set(f: () => void, ms: number): unknown; clear(t: unknown): void }
export const CLOCK: Clock = { now: () => Date.now(), set: (f, ms) => { const t = setTimeout(f, ms); t.unref?.(); return t; }, clear: (t) => clearTimeout(t as never) };

/** What a session has of its jobs: each whole when it's new or changed, and after a run what is different. */
export const KEPT = "hic-jobs";
type Kept = { job: Job } | { id: string; set: Partial<Job> } | { id: string; gone: true };

/** At work or waiting for their time; and over, which can still be seen. */
export const MOST_JOBS = 20, OVER = 10;
/** A timer stands still while the computer sleeps, and somebody may set its clock: so the time is looked at this often. */
const LOOK = 30_000;
/** Later than this a run is one that was missed. */
const LATE = 5 * 60_000;

export interface JobsOptions { clock: Clock; keep: (k: Kept) => void; /** Never rejects. */ run: (j: Job, stop: AbortSignal) => Promise<Outcome>; ended: (j: Job, o: Outcome) => void; changed: () => void }

export class Jobs {
  private readonly o: JobsOptions;
  private all: Job[] = [];
  private count = 0;
  private timer: unknown;
  /** Those whose time has come, while another one is at work. */
  private queue: Job[] = [];
  private now: { job: Job; stop: AbortController; over: Promise<void> } | undefined;
  private closed = true;
  /** What of them isn't in the session yet. */
  private readonly dirty = new Set<Job>();
  constructor(o: JobsOptions) { this.o = o; }

  get list(): readonly Job[] { return this.all; }
  get(id: unknown): Job | undefined { const n = /^\s*j-?(\d+)\s*$/i.exec(String(id))?.[1]; return n ? this.all.find((j) => j.id === `j${Number(n)}`) : undefined; }
  isRunning(j: Job): boolean { return this.now?.job === j; }
  get full(): boolean { return this.all.filter((j) => !j.over).length >= MOST_JOBS; }

  /** From what the session has kept. */
  open(entries: readonly { type?: string; customType?: string; data?: unknown }[]): void {
    this.closed = false;
    const all = new Map<string, Job>(), now = this.o.clock.now();
    for (const e of entries) {
      const k = e.type === "custom" && e.customType === KEPT ? (e.data as (Kept & { job?: Job; id?: string }) | undefined) : undefined, id = k?.job?.id ?? k?.id;
      if (!k || !id) continue;
      this.count = Math.max(this.count, Number(id.slice(1)) || 0);
      if ("gone" in k) all.delete(id); else if ("set" in k) { const j = all.get(id); if (j) Object.assign(j, k.set); } else if (k.job) all.set(id, { ...k.job });
    }
    this.all = [...all.values()];
    // One that reload has just stopped is due at once. All else that was missed isn't made up for.
    for (const j of this.all) if (j.over) delete j.next; else if (j.next === undefined || j.next < now - LATE || j.next > after(j.when, now)) j.next = after(j.when, now);
    this.tick();
  }
  /** `again`: the run that this stops is due again as soon as the session is open. */
  async close(again: boolean): Promise<void> {
    this.closed = true;
    this.o.clock.clear(this.timer);
    this.queue = [];
    const { now } = this;
    if (now) { now.job.next = again ? this.o.clock.now() : after(now.job.when, this.o.clock.now()); this.dirty.add(now.job); now.stop.abort(); }
    for (const j of this.dirty) this.save(j);
    await now?.over;
  }

  add(j: Omit<Job, "id" | "runs" | "created" | "failures">): Job {
    const now = this.o.clock.now(), job: Job = { id: `j${++this.count}`, ...j, runs: 0, failures: 0, created: now, next: after(j.when, now) };
    this.all.push(job);
    this.o.keep({ job: { ...job } });
    this.tick();
    return job;
  }
  change(j: Job, to: Partial<Pick<Job, "name" | "prompt" | "when" | "where" | "script" | "note">>, repeat?: { most: number | undefined }): void {
    const now = this.o.clock.now(), begins = j.over === true;
    Object.assign(j, to);
    if (repeat) { j.runs = 0; if (repeat.most === undefined) delete j.most; else j.most = repeat.most; delete j.over; }
    if (j.script === "") delete j.script;
    if (to.when || (begins && !j.over)) j.next = after(j.when, now);
    if (!this.isRunning(j)) j.failures = 0;
    this.o.keep({ job: { ...j } });
    this.tick();
  }
  async remove(j: Job): Promise<void> {
    this.all = this.all.filter((x) => x !== j);
    this.queue = this.queue.filter((x) => x !== j);
    this.dirty.delete(j);
    this.o.keep({ id: j.id, gone: true });
    this.tick();
    if (this.now?.job === j) { this.now.stop.abort(); await this.now.over; }
  }

  /** Looks at the time, begins what is due, and sets itself up again. */
  private tick(): void {
    this.o.clock.clear(this.timer);
    if (this.closed) return;
    const now = this.o.clock.now();
    for (const j of this.all) {
      if (j.over || j.next === undefined) continue;
      // The clock was set back.
      const next = after(j.when, now);
      if (j.next > next) j.next = next;
      if (j.next > now) continue;
      const missed = "at" in j.when && j.next < now - LATE, busy = this.isRunning(j) || this.queue.includes(j);
      // From when it was due, so that it doesn't drift.
      j.next = "every" in j.when && j.next + j.when.every > now ? j.next + j.when.every : next;
      if (!missed && !busy) this.queue.push(j);
    }
    this.begin();
    this.o.changed();
    const soon = Math.min(...this.all.flatMap((j) => (j.over || j.next === undefined ? [] : [j.next - now])));
    if (soon !== Infinity) this.timer = this.o.clock.set(() => this.tick(), Math.min(LOOK, Math.max(0, soon)));
  }

  private begin(): void {
    const job = this.now || this.closed ? undefined : this.queue.shift();
    if (!job) return;
    const stop = new AbortController();
    this.now = { job, stop, over: this.o.run(job, stop.signal).then((o) => this.end(job, o)) };
  }
  private end(j: Job, o: Outcome): void {
    this.now = undefined;
    if (!this.closed && this.all.includes(j) && !o.lost) {
      j.runs++;
      j.last = { at: this.o.clock.now(), end: o.end, line: o.line };
      j.failures = o.byUser ? j.failures : o.end === "failed" ? j.failures + 1 : 0;
      const news = o.note !== undefined && o.note !== (j.note ?? "");
      if (o.note === "") delete j.note; else if (news) j.note = o.note!;
      if (o.done || (j.most !== undefined && j.runs >= j.most)) { j.over = true; delete j.next; for (const old of this.all.filter((x) => x.over).slice(0, -OVER)) { this.all = this.all.filter((x) => x !== old); this.dirty.delete(old); this.o.keep({ id: old.id, gone: true }); } }
      // One without an end that finds nothing would fill the session with that.
      if (news || j.over || j.most !== undefined) this.save(j); else this.dirty.add(j);
      try { this.o.ended(j, o); } catch { /* the next run is still due */ }
    }
    this.tick();
  }
  private save(j: Job): void {
    this.dirty.delete(j);
    const { runs, failures, next, note, last, over } = j;
    try { this.o.keep({ id: j.id, set: { runs, failures, ...(next === undefined ? {} : { next }), note: note ?? "", ...(last ? { last } : {}), ...(over ? { over } : {}) } }); } catch { /* pi closes */ }
  }
}
