// The mock node's engine: its state, settings with rollback, log, figures of the machine, and the web proxy's answers
// (docs/node-api.md, sections 7 to 9 and 12). The settings are those of the real strata adapter.
//
// MOCK_LOAD_S (default 6): how long loading takes. A start with `ctx` over MOCK_MAX_CTX (default 400000) fails, as when the
// card has too little memory. MOCK_ENGINE_STATE: the state to begin with ("ready", "starting", "stopped", "tripped").
// MOCK_SLOT_CTX="196608,196608,393216": slots of different sizes. MOCK_SIZED=0: an older node that knows neither these nor
// how full its slots are. MOCK_LIVE=0: an older node, which doesn't say by itself what it draws. MOCK_POWER="12,280": what the
// card draws at rest and while it writes, exactly and at once; without it, it goes up and down like a real one's.

type Json = Record<string, any>;
type State = "stopped" | "starting" | "ready" | "draining" | "stopping" | "failed" | "tripped" | "none";

const int = (minimum: number, maximum: number, def: number, description: string) => ({ type: "integer", minimum, maximum, default: def, description });
const one = (values: Array<string | number>, def: string | number, description: string) => ({ type: typeof def === "number" ? "integer" : "string", enum: values, default: def, description });
const bool = (def: boolean, description: string) => ({ type: "boolean", default: def, description });
const PROPERTIES: Record<string, Json> = {
  ctx: int(4096, 1048576, 307200, "Context length per slot, tokens (--ctx)"),
  slots: int(1, 8, 2, "Requests served at once (--slots)"),
  slot_ctx: { type: "string", pattern: "^$|^[0-9]{4,7}(,[0-9]{4,7}){0,7}$", maxLength: 64, default: "", description: "Slots of different sizes: the tokens of each, e.g. 196608,196608,393216, used instead of ctx and slots (--slot-ctx); empty = off" },
  kv: one(["bf16", "q8_0", "q4_0"], "q8_0", "KV cache format (--kv)"),
  chunk: int(0, 65536, 12288, "Prefill chunk, tokens; 0 = auto (--chunk)"),
  cpu_threads: int(0, 256, 8, "CPU threads for cold experts; 0 = auto (--cpu-threads)"),
  lookup: int(0, 16, 6, "N-gram lookup minimum match; 0 = off (--lookup)"),
  vram_reserve_gb: { type: "number", minimum: 0, maximum: 16, default: 1, description: "VRAM headroom, GiB (--vram-reserve-gb)" },
  promote: int(0, 64, 0, "Expert promotion threshold; 0 = off (--promote)"),
  expert_profile: one(["auto", "off"], "off", "Hot-expert preload profile (--expert-profile)"),
  ckpt: bool(true, "Save conversation checkpoints to disk (--ckpt-dir, folder set in the config file)"),
  ckpt_pool_gb: int(1, 4096, 64, "Disk used by checkpoints, GiB (--ckpt-pool-gb)"),
  ckpt_min_free_gb: int(0, 4096, 20, "Free disk the checkpoints never go below, GiB (--ckpt-min-free-gb)"),
  ckpt_chunk: int(256, 65536, 2048, "Checkpoint every N tokens of long prompts and answers (--ckpt-chunk)"),
  layer_bits: one([6, 8], 6, "Bits of the always-used Q8_0 layers (STRATA_LAYER_BITS=all:N)"),
  pcie_cold_prefill: one(["auto", "off", "on"], "on", "Stream cold experts over PCIe during prefill (STRATA_PCIE_COLD_PREFILL)"),
  mxfp4_only: bool(true, "MXFP4-only expert path (STRATA_MXFP4_ONLY)"),
  adapt: bool(true, "Adaptive expert placement (STRATA_ADAPT)"),
  pass_convs: int(2, 4, 4, "Conversations that write in one pass over the model at most (STRATA_PASS_CONVS)"),
  slot_plan: { type: "string", pattern: "^$|^[0-9]{1,2}:[0-9]{1,3}(,[0-9]{1,2}:[0-9]{1,3}){0,63}$", maxLength: 512, default: "4:45,5:60,7:95,8:60,9:70,10:30", description: "Extra GPU experts per block, block:count,... (STRATA_SLOT_PLAN); empty = off" },
};
const MIN_DISK_GIB = 15;
const sized = process.env.MOCK_SIZED !== "0";
const steady = process.env.MOCK_POWER?.split(",").map(Number);
if (!sized) delete PROPERTIES.slot_ctx;

/** The size of each slot. */
export const slotSizes = (s: Json): number[] => (s.slot_ctx ? String(s.slot_ctx).split(",").map(Number) : Array.from({ length: s.slots }, () => s.ctx));

/** The same messages as the node's (engine/schema.go, strata.go). */
function validate(s: Json): Array<{ field: string; message: string }> {
  const errs: Array<{ field: string; message: string }> = [];
  for (const [name, p] of Object.entries(PROPERTIES)) {
    const v = s[name];
    const wrong = (message: string) => errs.push({ field: name, message });
    if (v === undefined) wrong("missing");
    else if (p.type === "integer" && !Number.isInteger(v)) wrong("must be an integer");
    else if (p.type === "number" && typeof v !== "number") wrong("must be a number");
    else if (p.type === "boolean" && typeof v !== "boolean") wrong("must be true or false");
    else if (p.type === "string" && typeof v !== "string") wrong("must be a string");
    else if (p.enum && !p.enum.includes(v)) wrong(`must be one of [${p.enum.join(" ")}]`);
    else if (p.minimum !== undefined && (v < p.minimum || v > p.maximum)) wrong(`must be in ${p.minimum}..${p.maximum}`);
    else if (p.pattern && !new RegExp(p.pattern).test(v)) wrong(`does not match ${p.pattern}`);
  }
  for (const k of Object.keys(s)) if (!Object.hasOwn(PROPERTIES, k)) errs.push({ field: k, message: "unknown setting" });
  if (!errs.length && s.slot_ctx && slotSizes(s).some((n) => n < 4096 || n > 1048576)) errs.push({ field: "slot_ctx", message: "each size must be in 4096..1048576" });
  if (!errs.length && s.ckpt && s.ckpt_min_free_gb <= MIN_DISK_GIB) errs.push({ field: "ckpt_min_free_gb", message: `must be above the watchdog disk limit (${MIN_DISK_GIB} GiB), or the watchdog stops the engine first` });
  return errs;
}

const GIB = 2 ** 30;
const MAX_LINES = 2000;

export class MockEngine {
  state: State;
  since = new Date().toISOString();
  started = new Date().toISOString();
  /** Its engine has been ready since the node started. */
  wasReady = false;
  lastError = "";
  lastExit: Json | null = null;
  operation = "";
  version = 1;
  active: Json;
  pending: Json | null = null;
  lastGood: Json;
  lastFailed: Json | null = null;
  updated = new Date().toISOString();
  private readonly lines: Json[] = [];
  private readonly readers = new Set<(l: Json) => void>();
  private seq = 0;
  /** Aborts when the engine stops: running replies end. */
  run = new AbortController();

  constructor(
    private readonly o: { slots: number; ctx: number; loadMs: number; maxCtx: number; proxyOnly: boolean; busy: () => number; first?: string; stopped: () => void },
  ) {
    this.active = Object.fromEntries(Object.entries(PROPERTIES).map(([k, p]) => [k, p.default]));
    Object.assign(this.active, { slots: o.slots, ctx: o.ctx }, sized && process.env.MOCK_SLOT_CTX ? { slot_ctx: process.env.MOCK_SLOT_CTX } : {});
    this.lastGood = this.active;
    this.state = o.proxyOnly ? "none" : ((o.first as State | undefined) ?? "ready");
    this.wasReady = this.state === "ready";
    this.log("node", JSON.stringify({ level: "INFO", msg: "node started" }));
    if (this.state === "tripped") this.lastError = "stopped by the watchdog: GPU hotspot 109 °C is over 108 °C (2 readings)";
    if (this.state === "starting") void this.load(this.active);
    if (this.state === "ready") this.loadingLines(this.active).forEach((l) => this.log("engine", l));
  }

  private to(s: State) {
    this.wasReady ||= s === "ready";
    [this.state, this.since] = [s, new Date().toISOString()];
  }

  // ---- log ----

  log(source: "engine" | "node", text: string) {
    const l = { seq: ++this.seq, time: new Date().toISOString(), source, text };
    this.lines.push(l);
    if (this.lines.length > MAX_LINES) this.lines.shift();
    this.readers.forEach((r) => r(l));
  }
  private loadingLines = (s: Json) => [
    `[nc] slots of ${slotSizes(s).join(", ")} tokens, kv ${s.kv}`, "[nc] loading 2 shards", "[nc] experts: 1184 on the GPU, 2656 in memory", `[nc] kv cache: ${((slotSizes(s).reduce((a, b) => a + b, 0) * 6400) / GIB).toFixed(1)} GiB`, "[nc-http] listening on 127.0.0.1",
  ];

  // ---- engine ----

  /** One start; false: it didn't come up. */
  private async load(s: Json): Promise<boolean> {
    this.to("starting");
    const lines = this.loadingLines(s);
    for (const l of lines.slice(0, -1)) {
      await Bun.sleep(this.o.loadMs / lines.length);
      this.log("engine", l);
    }
    await Bun.sleep(this.o.loadMs / lines.length);
    if (Math.max(...slotSizes(s)) > this.o.maxCtx) {
      this.log("engine", "[nc] error: not enough GPU memory for the KV cache");
      return false;
    }
    this.log("engine", lines.at(-1)!);
    this.run = new AbortController();
    this.lastError = "";
    this.to("ready");
    return true;
  }
  private async start() {
    const s = this.pending ?? this.active;
    if (await this.load(s)) {
      [this.active, this.lastGood, this.pending] = [s, s, null];
      return;
    }
    const error = "engine exited while starting: exit status 1";
    this.lastFailed = { settings: s, error, time: new Date().toISOString() };
    if (JSON.stringify(s) === JSON.stringify(this.lastGood)) {
      this.lastError = error;
      return this.to("failed");
    }
    [this.pending, this.active] = [null, this.lastGood];
    this.version++;
    this.log("node", JSON.stringify({ level: "WARN", msg: "rolling back to the last working settings" }));
    await this.load(this.lastGood);
    this.lastError = `new settings failed and were rolled back: ${error}`;
  }
  private async stop(drainS: number, reason: string) {
    this.to("draining");
    for (const end = Date.now() + drainS * 1000; this.o.busy() > 0 && Date.now() < end; ) await Bun.sleep(20);
    this.to("stopping");
    this.run.abort();
    this.o.stopped();
    await Bun.sleep(Math.min(300, this.o.loadMs / 4));
    this.lastExit = { time: new Date().toISOString(), code: -1, signal: "terminated", reason };
    this.to("stopped");
  }
  /** The whole node starts again. */
  restart() {
    this.run.abort();
    this.o.stopped();
    this.started = new Date().toISOString();
    this.wasReady = false;
    void this.load(this.active);
  }
  trip() {
    this.lastError = "stopped by the watchdog: GPU hotspot 109 °C is over 108 °C (2 readings)";
    this.run.abort();
    this.o.stopped();
    this.to("tripped");
  }

  // ---- answers ----

  status() {
    return {
      state: this.state, since: this.since, adapter: this.o.proxyOnly ? "none" : "strata", engine: { name: "strata-nemochonk", version: "0.0.0-mock" }, slots: this.sizes.length, max_context: Math.max(...this.sizes),
      slots_busy: this.o.busy(), queued: 0, operation: this.operation, last_error: this.lastError, last_exit: this.lastExit, restart_required: this.pending !== null,
    };
  }
  get sizes(): number[] {
    return slotSizes(this.active);
  }
  settings() {
    return {
      ...(sized && this.state === "ready" ? { memory: { token_bytes: 6400, slot_bytes: 198_912_000 } } : {}),
      adapter: "strata", version: this.version, active: this.active, pending: this.pending, last_good: this.lastGood, last_failed: this.lastFailed, restart_required: this.pending !== null, updated_at: this.updated,
      schema: { $schema: "https://json-schema.org/draft/2020-12/schema", type: "object", properties: PROPERTIES, required: Object.keys(PROPERTIES), additionalProperties: false },
    };
  }
  load_(speed: { read: number; write: number }) {
    const ready = this.state === "ready";
    return {
      object: "node.load", state: this.state, accepting: ready, slots: this.sizes.length, ...(sized && ready ? { slot_list: this.slotList() } : {}), slots_busy: this.o.busy(), queued: 0, max_queue: 16,
      recent: { requests: 20, prompt_tok_s: speed.read, write_tok_s: speed.write, requests_total: 812, failed_total: 3 },
    };
  }
  /** As many of them in use as replies are being written, with made-up but steady numbers of tokens. */
  private slotList() {
    const busy = this.o.busy();
    return this.sizes.map((ctx, i) => ({ ctx, tokens: Math.round(ctx * ([0.62, 0.24, 0, 0.41][i % 4]!)), busy: i < busy }));
  }
  private power = { w: 14, at: performance.now() };
  /** What the card draws: it takes a second or two to get where it's going. The first reply needs the most, each more adds a little. */
  private watts(): number {
    const busy = this.o.busy();
    if (steady) return steady[busy > 0 ? 1 : 0]!;
    const goal = busy > 0 ? 250 + 15 * Math.min(4, busy) : 14;
    const now = performance.now();
    this.power = { w: goal + (this.power.w - goal) * Math.exp((this.power.at - now) / 700), at: now };
    return this.power.w;
  }
  /** GET /v1/node/live: 10 a second while the power moves and for 2 s after, else one a second. While a reply begins, the power jumps
   * as a real card's does while it reads. */
  live(): Response {
    let gone = false;
    let [busy, before, until, last] = [-1, -1, 0, -Infinity];
    const run = async (c: ReadableStreamDefaultController<Uint8Array>) => {
      for (; !gone; await Bun.sleep(100)) {
        const [now, w, n] = [performance.now(), this.watts(), this.o.busy()];
        if (n !== busy || Math.abs(w - before) > 3) until = now + 2000;
        [busy, before] = [n, w];
        if (now >= until && now - last < 990) continue;
        last = now;
        const g = this.stats().gpus[0];
        const jump = steady ? 0 : (Math.random() - 0.5) * (n === 0 ? 1 : now < until ? 120 : 30);
        const reading = { gpu_w: g ? Math.max(5, Math.round(w + jump)) : null, soc_w: null, temp_edge_c: g?.temp_edge_c ?? null, temp_hotspot_c: g?.temp_hotspot_c ?? null, temp_mem_c: g?.temp_mem_c ?? null, slots_busy: n };
        c.enqueue(new TextEncoder().encode(`event: live\ndata: ${JSON.stringify(reading)}\n\n`));
      }
    };
    const stream = new ReadableStream<Uint8Array>({ start: (c) => void run(c).catch(() => {}), cancel: () => void (gone = true) });
    return new Response(stream, { headers: { "Content-Type": "text/event-stream", "Cache-Control": "no-cache" } });
  }

  /** Figures that move a little, as a machine's do. */
  stats() {
    const wave = (mid: number, by: number, s: number) => Math.round((mid + by * Math.sin(Date.now() / 1000 / s)) * 10) / 10;
    const works = this.o.busy() > 0;
    const loaded = this.state === "ready" || this.state === "draining";
    return {
      object: "node.stats", time: new Date().toISOString(),
      cpu: { usage_pct: wave(works ? 62 : 6, 4, 3), cores: 12, temp_c: wave(works ? 71 : 48, 2, 7), load: [1, 1, 1] },
      memory: { total_bytes: 64 * GIB, used_bytes: Math.round((loaded ? 51.3 : 6.2) * GIB + wave(0, 0.2, 5) * GIB), available_bytes: Math.round(5.8 * GIB), swap_total_bytes: 8 * GIB, swap_used_bytes: 0 },
      gpus: this.o.proxyOnly ? [] : [{ pci: "0000:03:00.0", vram_used_bytes: Math.round((loaded ? 22.6 : 0.4) * GIB), vram_total_bytes: 24 * GIB, busy_pct: works ? 97 : 0, temp_edge_c: wave(works ? 64 : 41, 1, 5), temp_hotspot_c: wave(works ? 83 : 46, 2, 5), temp_mem_c: wave(works ? 78 : 52, 1, 6), power_w: steady ? this.watts() : wave(this.watts(), works ? 6 : 1, 2), power_limit_w: 339, fan_rpm: null, fan_pct: null }],
      disks: [{ role: "root", free_bytes: 212 * GIB, total_bytes: 930 * GIB }, { role: "checkpoints", free_bytes: 212 * GIB, total_bytes: 930 * GIB }],
      engine: { state: this.state, since: this.since, slots_busy: this.o.busy(), queued: 0, last_error: this.lastError, last_exit: this.lastExit },
      watchdog: { active: !this.o.proxyOnly, limits: { enabled: true, min_ram_gib: 2.5 }, events: [] }, web: { enabled: this.o.proxyOnly },
    };
  }

  /** /v1/admin/…, for an admin key. Null: no such path. */
  async admin(req: Request, url: URL, error: (status: number, code: string, message: string, more?: object) => Response): Promise<Response | null> {
    const path = url.pathname.slice("/v1/admin/".length);
    if (path === "engine" && req.method === "GET") return Response.json(this.status());
    if (path.startsWith("engine/") && req.method === "POST") {
      const action = path.slice("engine/".length);
      if (this.o.proxyOnly) return error(409, "no_engine", "this node has no engine");
      if (this.operation) return error(409, "operation_in_progress", "another engine operation is in progress");
      const up = this.state === "ready";
      if (action === "start" && up) return error(409, "conflict", "engine is already ready");
      if (action === "stop" && !up) return error(409, "conflict", `engine is not running (${this.state})`);
      const drain = Number(url.searchParams.get("drain_timeout_s") ?? 120);
      this.operation = action;
      this.log("node", JSON.stringify({ level: "INFO", msg: `engine ${action} asked for` }));
      void (async () => {
        if (action !== "start" && up) await this.stop(drain, action === "stop" ? "stopped by admin" : "restarted by admin");
        if (action !== "stop") await this.start();
        this.operation = "";
      })();
      return Response.json(this.status(), { status: 202 });
    }
    if (path === "settings" && req.method === "GET") return Response.json(this.settings());
    if (path === "settings" && req.method === "PUT") {
      const s = ((await req.json()) as Json).settings as Json;
      const details = validate(s);
      if (details.length) return error(400, "invalid_settings", "settings are not valid", { details });
      const match = req.headers.get("if-match");
      if (match && match !== `"${this.version}"`) return error(412, "precondition_failed", "settings changed since you read them; GET them again");
      this.pending = Object.keys(s).every((k) => s[k] === this.active[k]) ? null : s;
      this.version++;
      this.updated = new Date().toISOString();
      return Response.json(this.settings());
    }
    if (path === "logs" && req.method === "GET") {
      const source = url.searchParams.get("source");
      const tail = this.lines.filter((l) => !source || l.source === source).slice(-Number(url.searchParams.get("tail") ?? 200));
      if (url.searchParams.get("follow") !== "true") return Response.json({ object: "list", data: tail });
      const enc = new TextEncoder();
      let stop = () => {};
      return new Response(new ReadableStream({
        start: (c) => {
          const send = (l: Json) => (!source || l.source === source) && c.enqueue(enc.encode(`event: log\ndata: ${JSON.stringify(l)}\n\n`));
          tail.forEach(send);
          this.readers.add(send);
          const ping = setInterval(() => c.enqueue(enc.encode(": keep-alive\n\n")), 5000);
          stop = () => (this.readers.delete(send), clearInterval(ping));
        },
        cancel: () => stop(),
      }), { headers: { "Content-Type": "text/event-stream" } });
    }
    return null;
  }
}
