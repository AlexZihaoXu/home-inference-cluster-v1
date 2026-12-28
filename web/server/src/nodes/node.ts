// One compute node: its queue, the replies on it, and what is known about its state. Asked every CHECK_MS (less often
// while it's down), so nothing here is older than that.

import type { NodeModelInfo } from "../llm.ts";
import { NodeQueue } from "../node-queue.ts";
import type { ProxyNode } from "../web/node-proxy.ts";
import { LiveStream, type LiveTimes } from "./live.ts";
import { NodeError, NodeLink, oneLine, type FetchFn } from "./link.ts";
import type { StoredNode } from "./store.ts";

/** The engine's state, as the node calls it (docs/node-api.md §8); "none": a node without an engine. */
export type EngineState = "stopped" | "starting" | "ready" | "draining" | "stopping" | "failed" | "tripped" | "none";
const STATES: readonly string[] = ["stopped", "starting", "ready", "draining", "stopping", "failed", "tripped", "none"];
/** It's on its way to another state: asked more often. */
const PASSING: readonly EngineState[] = ["starting", "draining", "stopping"];

type Json = Record<string, any>;
const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);
const str = (v: unknown, max = 300): string | null => (typeof v === "string" && oneLine(v, max)) || null;

/** Figures of the machine, for the admin's pages. */
export interface Machine {
  memory: { used: number; total: number } | null;
  /** What programs can still have, and below what the watchdog stops the engine. */
  memoryFree: number | null;
  memoryLimit: number | null;
  gpuMemory: { used: number; total: number } | null;
  cpuPct: number | null;
  gpuPct: number | null;
  powerW: number | null;
  /** The hottest part. */
  hottest: { c: number; part: string } | null;
  /** The least free space of its disks. */
  diskFree: number | null;
}

/** What the cards of a machine draw now, all together, whether its engine works on something (null: it doesn't say), and how hot the hottest part of them is. */
export interface Power { card: number; busy: boolean | null; temp?: number | null }

/** What a machine draws besides the admin's estimate, from the graphics cards' power and that of a chip in the processor. The latter
 * is the whole processor's on AMD's, so the estimate is without it (electricity/plan.ts). */
const drawn = (cards: number | null, processor: number | null): number | null => (cards === null && processor === null ? null : (cards ?? 0) + (processor ?? 0));
const watts = (v: unknown): number | null => { const w = num(v); return w !== null && w >= 0 ? w : null; };
const highest = (temps: unknown[]): number | null => temps.map(num).reduce((a, b) => (a === null || (b !== null && b > a) ? b : a), null);

/** One of the engine's slots: its size, how much of it is filled, whether a reply has it. All in tokens. */
export interface Slot { size: number; filled: number; busy: boolean }

export interface NodeTimes extends LiveTimes {
  checkMs?: number;
  /** After 1, 2, … failures in a row; the last one counts for all further ones. */
  downMs?: number[];
  passingMs?: number;
  timeoutMs?: number;
}
const CHECK_MS = 12_000;
const DOWN_MS = [3000, 10_000, 20_000, 30_000];
const PASSING_MS = 2000;
/** The admin's pages show figures no older than this. */
const LIVE_MS = 2000;

/** What waits until the last reply here is written. */
export interface After {
  what: "stop" | "restart" | "remove";
  /** The admin who asked. */
  by: string | null;
}

/** A reply (or title) that runs here, also between its requests, while a tool runs. */
export interface Guest {
  /** Ends what it's writing at once. */
  end(): void;
}

export class ComputeNode {
  row: StoredNode;
  link: NodeLink;
  /** For the web tools; a new object when the address or key changes, so that old failures are forgotten. */
  proxy: ProxyNode | null = null;
  readonly queue: NodeQueue;
  readonly guests = new Set<Guest>();
  after: After | null = null;
  /** Chosen for this many replies that aren't in its queue yet. */
  coming = 0;
  /** An admin stopped its engine from here, and nobody has started it since. */
  stopped = false;
  /** The watchdog's last stop: whether memory was low, and whether the node starts the engine again by itself. */
  trip: { lowMemory: boolean; restarts: boolean } | null = null;
  /** Why the last thing an admin asked for didn't happen. */
  trouble: string | null = null;

  problem: NodeError | null = null;
  /** Never asked yet. */
  unknown = true;
  engine: EngineState = "stopped";
  models: NodeModelInfo[] = [];
  slots: number | null = null;
  /** Each slot, when the node says it. */
  slotList: Slot[] | null = null;
  /** Requests there that aren't ours. */
  private others = 0;
  private load: Json = {};
  info: Json = {};
  machine: Machine | null = null;
  /** The engine's last words, when it failed. */
  lastError: string | null = null;

  private askedAt = -Infinity;
  private statsAt = -Infinity;
  /** Checks in a row that failed. */
  failures = 0;
  private pending: Promise<void> | null = null;
  private pendingStats: Promise<Json | null> | null = null;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private closed = false;
  private readonly moments: LiveStream;
  /** Told each reading of its stream (electricity/meter.ts). */
  onPower: ((p: Power) => void) | null = null;

  constructor(
    row: StoredNode,
    private readonly opt: {
      slice: number | (() => number);
      people?: () => number;
      fetch?: FetchFn;
      times?: NodeTimes;
      /** Something about it changed. */
      changed: (n: ComputeNode) => void;
    },
  ) {
    this.row = row;
    this.link = new NodeLink(row.address, opt.fetch);
    this.queue = new NodeQueue(opt.slice, { fetch: opt.fetch, people: opt.people, can: () => ({ threads: this.canRemember, gzip: Array.isArray(this.info.request_encodings) && this.info.request_encodings.includes("gzip") }) });
    this.moments = new LiveStream({
      open: (signal) => this.link.open("/v1/node/live", { key: this.key, signal }),
      heard: (r) => {
        const card = drawn(watts(r.gpu_w), watts(r.soc_w)), busy = num(r.slots_busy);
        if (card === null) return false;
        this.onPower?.({ card, busy: busy === null ? null : busy > 0, temp: highest([r.temp_mem_c, r.temp_hotspot_c, r.temp_edge_c]) });
        return true;
      },
      times: opt.times,
    });
    this.update(row);
  }

  get id() {
    return this.row.id;
  }
  /** What people call it: the admin's name for it, its own, or where it is. */
  get name(): string {
    return this.row.name || this.ownName;
  }
  get ownName(): string {
    return str(this.info.name, 60) ?? new URL(this.row.address).hostname;
  }
  /** Any key can ask how it is. */
  get key(): string | undefined {
    const k = this.row.keys;
    return k.inference ?? k.web ?? k.admin;
  }

  /** The stored entry has changed. */
  update(row: StoredNode) {
    const moved = row.address !== this.row.address || JSON.stringify(row.keys) !== JSON.stringify(this.row.keys);
    this.row = row;
    if (moved) {
      this.moments.stop();
      this.link = new NodeLink(row.address, this.opt.fetch);
      this.info = {};
      this.queue.known.clear();
      this.problem = null;
      this.machine = null;
      this.models = [];
      this.unknown = true;
      this.askedAt = -Infinity;
      this.pending = this.pendingStats = null; // what is still asked is about the old one
    }
    const webKey = row.keys.web ?? row.keys.inference;
    if (!row.web || !webKey) this.proxy = null;
    else if (!this.proxy || this.proxy.url !== row.address || this.proxy.key !== webKey) this.proxy = { name: new URL(row.address).host, url: row.address, key: webKey };
  }

  /** It takes no new replies: an admin wants that. */
  get closing(): boolean {
    return this.row.paused || this.row.removing || this.after !== null;
  }

  /** New replies can go there now. */
  get usable(): boolean {
    return !this.closing && !this.problem && !this.unknown && this.engine === "ready" && !!this.row.keys.inference;
  }

  /** New replies with this model can go there now. */
  canWrite(id: string): boolean {
    const m = this.usable ? this.model(id) : null;
    return m !== null && (m.status === undefined || m.status === "ready");
  }

  /** What it says about a model; null: it doesn't have it, or isn't there for replies. */
  model(id: string): NodeModelInfo | null {
    return (this.row.keys.inference && this.models.find((m) => m.id === id)) || null;
  }

  /** It keeps conversations for a while, so that only what's new has to be sent. */
  get canRemember(): boolean {
    return this.info.capabilities?.threads === true;
  }

  /** It would forget a conversation now, when it's told to. A node says so only once its engine has been ready, and can't do it
   * while that is off. */
  get canForget(): boolean {
    return !this.unknown && !this.problem && !!this.row.keys.inference && this.engine === "ready" && this.info.capabilities?.forget === true;
  }

  /** Everything of one conversation goes, there too. Throws a NodeError when that isn't done: only 204 says that it is. */
  async forget(keep: string): Promise<void> {
    const res = await this.link.open(`/v1/conversations/${keep}`, { method: "DELETE", key: this.row.keys.inference, timeoutMs: 30_000 });
    await res.body?.cancel();
    if (res.status !== 204) throw new NodeError("stranger", "It doesn't say that it's done.", { status: res.status });
  }

  // ---- how busy it is ----

  /** Running and waiting requests, ours and others'. */
  get busy(): { running: number; waiting: number } {
    const c = this.queue.turns.count;
    const slots = this.slots ?? Infinity;
    const running = Math.min(slots, c.writing + this.others);
    return { running, waiting: c.waiting + this.queue.turns.aside + (c.writing + this.others - running) };
  }

  /** Seconds until a new reply gets its turn, about: how many slices come first, and how long one takes. */
  get waitS(): number {
    const slots = this.slots ?? Infinity;
    const c = this.queue.turns.count;
    const before = c.writing + c.waiting + this.others + this.coming + 1 - slots;
    return before <= 0 ? 0 : (before / slots) * this.sliceS;
  }

  /** The share of its slots in use. */
  get fullness(): number {
    const c = this.queue.turns.count;
    return this.slots ? (c.writing + c.waiting + this.queue.turns.aside + this.others + this.coming) / this.slots : 0;
  }

  private get sliceS(): number {
    const slice = typeof this.opt.slice === "number" ? this.opt.slice : this.opt.slice();
    return slice / (this.tokensPerS ?? 40);
  }

  /** How fast it writes one reply. */
  get tokensPerS(): number | null {
    return this.queue.tokensPerS ?? num(this.load.recent?.write_tok_s);
  }

  /** How fast it reads a prompt. */
  get readsPerS(): number {
    return num(this.load.recent?.prompt_tok_s) || 1000;
  }

  // ---- asking it ----

  /** Milliseconds since it was last asked. */
  get age(): number {
    return performance.now() - this.askedAt;
  }

  /** Asks how it is, unless that's known from less than `maxAge` ms ago. Never throws: see `problem`. */
  look(maxAge = 0): Promise<void> {
    if (this.pending) return this.pending;
    if (this.age < maxAge) return Promise.resolve();
    const link = this.link;
    const p = this.ask(link).finally(() => {
      if (this.pending !== p) return;
      this.pending = null;
      this.plan();
    });
    return (this.pending = p);
  }

  private async ask(link: NodeLink) {
    const key = this.key;
    const timeoutMs = this.opt.times?.timeoutMs;
    const ours = () => this.queue.turns.count.writing + this.queue.turns.aside;
    const before = ours();
    let got: [Json, Json, Json] | null = null;
    let problem: NodeError | null = null;
    try {
      if (!key) throw new NodeError("key", this.row.lost.length ? "Its keys can't be read any more. Enter them again." : "It has no key.");
      // Only the models are needed; the others are extras that a very old node may not have.
      const extra = (path: string) => link.json(path, { key, timeoutMs }).catch((err: NodeError) => (err.problem === "unreachable" ? Promise.reject(err) : {}));
      got = await Promise.all([link.json("/v1/models", { key, timeoutMs }), extra("/v1/node/load"), extra("/v1/node/info")]);
      if (!Array.isArray(got[0].data)) throw new NodeError("stranger", "Something answers at this address, but it isn't a node.");
    } catch (err) {
      problem = err instanceof NodeError ? err : new NodeError("unreachable", "Nothing answers at this address.");
    }
    if (this.closed || this.link !== link) return; // it's about an address it no longer has
    this.askedAt = performance.now();
    this.unknown = false;
    this.problem = problem;
    if (problem) {
      this.failures++;
      // What was sent there a moment ago won't be answered either.
      if (problem.problem === "unreachable") this.queue.giveUp();
    }
    else {
      this.failures = 0;
      this.learn(...got!, Math.max(before, ours()));
      if (this.info.capabilities?.live === true) this.moments.start();
      else this.moments.stop();
    }
    this.opt.changed(this);
  }

  private learn(models: Json, load: Json, info: Json, ours: number) {
    this.models = (models.data as Json[]).filter((m) => m && typeof m.id === "string" && m.id.length <= 200 && typeof m.max_context === "number").slice(0, 100) as unknown as NodeModelInfo[];
    this.load = load;
    if (info.object === "node.info") {
      if (info.started_at !== this.info.started_at) this.queue.known.clear(); // it has forgotten everything
      this.queue.known.ttlMs = (num(info.threads?.ttl_s) ?? 0) * 1000;
      this.info = info;
    }
    const ready = this.models.some((m) => m.status === undefined || m.status === "ready");
    // The three answers aren't from the same moment: an engine that just got ready may have a model that says it isn't yet.
    const almost = load.state === "ready" && this.models.length > 0 && !ready;
    this.setEngine(almost ? "starting" : load.state, ready ? "ready" : "stopped");
    if (this.engine === "ready" || this.engine === "starting") this.stopped = false;
    this.trip = load.last_trip ? { lowMemory: load.last_trip.low_ram === true, restarts: load.last_trip.restarts === true } : null;
    const slots = num(load.slots) ?? this.models.find((m) => m.slots)?.slots ?? null;
    this.slots = slots && slots > 0 ? slots : null;
    this.queue.turns.setRoom(num(load.context_room) || Infinity);
    this.queue.turns.setSlots(this.slots ?? Infinity);
    const list = Array.isArray(load.slot_list) ? (load.slot_list as Json[]).slice(0, 64) : [];
    this.slotList = list.length && list.every((s) => num(s?.ctx) && num(s?.tokens) !== null) ? list.map((s) => ({ size: s.ctx, filled: Math.min(s.ctx, s.tokens), busy: s.busy === true })) : null;
    this.others = Math.max(0, (num(load.slots_busy) ?? 0) + (num(load.queued) ?? 0) - ours);
  }

  private setEngine(state: unknown, otherwise: EngineState = this.engine) {
    this.engine = typeof state === "string" && STATES.includes(state) ? (state as EngineState) : otherwise;
  }

  /** The machine's figures too, for someone who is looking. */
  async live(): Promise<void> {
    // One that is down isn't asked anew by everyone who looks.
    await this.look(this.problem?.problem === "unreachable" ? 5000 : LIVE_MS);
    if (this.problem || performance.now() - this.statsAt < LIVE_MS) return;
    const link = this.link;
    const s = await this.stats();
    if (!s || this.link !== link) return;
    this.statsAt = performance.now();
    this.machine = machineOf(s);
    if (this.models.length) this.setEngine(s.engine?.state);
    this.lastError = str(s.engine?.last_error, 500);
  }

  /** The machine's figures as the node says them, or null. Whoever asks meanwhile gets the same answer. */
  private stats(): Promise<Json | null> {
    if (this.pendingStats) return this.pendingStats;
    const p: Promise<Json | null> = this.link.json("/v1/node/stats", { key: this.key, timeoutMs: this.opt.times?.timeoutMs }).catch(() => null).finally(() => {
      if (this.pendingStats === p) this.pendingStats = null;
    });
    return (this.pendingStats = p);
  }

  /** As far as anyone knows, it answers. */
  get reachable(): boolean {
    return !this.closed && !this.unknown && !this.problem;
  }

  /** It says by itself what it draws, moment by moment. */
  get tellsPower(): boolean {
    return this.moments.on;
  }

  /** What it draws now; null: it doesn't say. For the electricity meter alone: nothing else here changes with it. */
  async power(): Promise<Power | null> {
    const s = await this.stats();
    const gpus = (Array.isArray(s?.gpus) ? s.gpus : []) as Json[];
    const sum = (some: Json[]) => some.map((g) => watts(g?.power_w)).reduce((a, b) => (b === null ? a : (a ?? 0) + b), null);
    const card = drawn(sum(gpus.filter((g) => g?.integrated !== true)), sum(gpus.filter((g) => g?.integrated === true)));
    const busy = num(s?.engine?.slots_busy);
    return card === null ? null : { card, busy: busy === null ? null : busy > 0, temp: highest(gpus.flatMap((g) => [g?.temp_mem_c, g?.temp_hotspot_c, g?.temp_edge_c])) };
  }

  /** The next time it's asked by itself. */
  private plan() {
    clearTimeout(this.timer);
    if (this.closed) return;
    const t = this.opt.times ?? {};
    const down = t.downMs ?? DOWN_MS;
    const ms = this.failures > 0 ? down[Math.min(this.failures, down.length) - 1]! : PASSING.includes(this.engine) ? (t.passingMs ?? PASSING_MS) : (t.checkMs ?? CHECK_MS);
    this.timer = setTimeout(() => void this.look(), ms);
    this.timer.unref?.();
  }

  /** What its last answer may no longer say: asked again soon. */
  doubt() {
    this.askedAt = -Infinity;
    void this.look();
  }

  async close() {
    this.closed = true;
    this.moments.stop();
    clearTimeout(this.timer);
    await this.queue.shutdown();
  }
}

export function machineOf(s: Json): Machine {
  const gpus = (Array.isArray(s.gpus) ? s.gpus : []) as Json[];
  // The card the engine is on is the one with the most memory (the watchdog picks it the same way).
  const gpu = gpus.reduce<Json | null>((a, b) => ((num(b?.vram_total_bytes) ?? 0) > (num(a?.vram_total_bytes) ?? 0) ? b : a), null);
  const pair = (used: unknown, total: unknown) => (num(used) !== null && num(total) ? { used: num(used)!, total: num(total)! } : null);
  const temps: Array<[string, unknown]> = [["CPU", s.cpu?.temp_c], ...gpus.flatMap((g): Array<[string, unknown]> => [["GPU", g?.temp_edge_c], ["GPU hotspot", g?.temp_hotspot_c], ["GPU memory", g?.temp_mem_c]])];
  const hottest = temps.reduce<Machine["hottest"]>((a, [part, t]) => (num(t) !== null && num(t)! > (a?.c ?? -Infinity) ? { c: num(t)!, part } : a), null);
  const free = ((Array.isArray(s.disks) ? s.disks : []) as Json[]).map((d) => num(d?.free_bytes)).filter((n) => n !== null);
  return {
    memory: pair(s.memory?.used_bytes, s.memory?.total_bytes), memoryFree: num(s.memory?.available_bytes),
    memoryLimit: s.watchdog?.active === true && s.watchdog.limits?.enabled !== false && num(s.watchdog.limits?.min_ram_gib) ? s.watchdog.limits.min_ram_gib * 2 ** 30 : null, gpuMemory: pair(gpu?.vram_used_bytes, gpu?.vram_total_bytes),
    cpuPct: num(s.cpu?.usage_pct), gpuPct: num(gpu?.busy_pct), powerW: num(gpu?.power_w), hottest, diskFree: free.length ? Math.min(...free) : null,
  };
}
