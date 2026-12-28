// HIC can't be reached for a while, most often because it's being updated, or a model of it is offline: pi waits and goes on by itself. All
// requests to HIC's models go through here, those of subagents too, as they have the same provider: so there is one wait for all of them, and
// one that asks whether it's back. While HIC answers, nothing here asks or waits for anything. docs/remote-sessions.md, "When HIC is away".

import type { Fetch } from "./threads.ts";

/** `offline`: HIC is there, but nobody can write with the model. */
export type Why = "restarting" | "unreachable" | "offline";
/** One time that HIC, or a model, was away. `since` is also its name. `over`: too long, so pi stopped waiting. `left`: whoever waited was stopped. */
export interface Away { since: number; why: Why; state: "waiting" | "back" | "over" | "left"; /** How long it was away, once it's back. */ ms?: number }

/** Between two looks whether it's back, in ms. */
const PAUSES = [1000, 2000, 3000], EVERY = 5000;
/** After so long, without the time that the computer slept, it's looked for less often. pi goes on waiting, and with it its subagents and workflows:
 * what they know would be lost. Only a pi without anybody at it (`limited`) stops then, as a script may wait for it. */
const MOST = 600_000;
const SLOW = 30_000, FORGET = 12 * 3600_000;
/** Whoever asks right after pi stopped waiting would only wait once more for the same. */
const SAME = 60_000;
/** Away again so soon after it was back: it's still the same time, and one line. */
const AGAIN = 30_000;
/** So long after HIC said goodbye a request waits before it's sent. */
const GOODBYE = 60_000;
const LOOK = 5000;
/** A request that breaks off so often while HIC is there has another problem: pi's own way to try again takes over. */
const TWICE = 2;

/** pi asks again by itself after an error with these words in it (its utils/retry.js: "connection lost"). */
export const ASKS_AGAIN = "Connection lost while this was written: pi asks HIC for it again";
/** And not after these. */
export const gaveUp = (why: Why) => `${why === "offline" ? "The model was offline" : "HIC couldn't be reached"} for 10 minutes, so pi stopped waiting.`;

export interface OutageOptions {
  address: string;
  changed: (a: Away) => void;
  /** It's back after more than MOST. */
  late?: (a: Away) => void;
  /** Whether pi stops waiting after MOST. */
  limited?: () => boolean;
  fetch?: typeof fetch;
  /** For tests. */
  most?: number; pauses?: readonly number[]; every?: number; slow?: number; same?: number; again?: number;
}
/** A model, and the key to ask for it with. */
interface Model { id: string; key: string | undefined }

export class Outage {
  now: Away | undefined;
  private readonly o: OutageOptions;
  /** This one is about a model and not about HIC. */
  private readonly model: Model | undefined;
  private readonly models = new Map<string, Outage>();
  private last: { since: number; at: number } | undefined;
  private readonly waiters = new Set<(end: "back" | "over" | "stopped") => void>();
  private goodbyeAt = 0;
  private overAt = 0;
  private waited = 0;
  private tries = 0;
  private looking: Promise<boolean> | undefined;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private wake: (() => void) | undefined;
  constructor(o: OutageOptions, model?: Model) { this.o = o; this.model = model; }

  /** The same for one of HIC's models. */
  of(id: string, key?: string): Outage {
    let m = this.models.get(id);
    if (!m) this.models.set(id, (m = new Outage(this.o, { id, key })));
    if (key) m.model!.key = key;
    return m;
  }

  /** HIC said that it restarts, or that it's there again. */
  goodbye(): void { this.goodbyeAt = Date.now(); this.because("restarting"); }
  linked(): void { this.goodbyeAt = 0; if (this.now) this.hurry(); }
  /** A request would only fail. */
  get away(): boolean { return this.now?.state === "waiting" || Date.now() - this.goodbyeAt < GOODBYE; }

  /** Until it's back. "there": it's there, and only that one connection was lost. `sure`: HIC said itself that it's away. */
  async wait(why: Why, signal?: AbortSignal, sure = why === "restarting"): Promise<"there" | "back" | "over" | "stopped"> {
    if (signal?.aborted) return "stopped";
    if (this.now?.state === "over" && Date.now() - this.overAt < (this.o.same ?? SAME)) return "over";
    if (this.now?.state !== "waiting") {
      const there = !sure && (await this.look());
      if (signal?.aborted) return "stopped";
      if (there) { if (!this.now) return "there"; this.end("back"); return "back"; }
      this.begin(why);
    } else this.because(why);
    return new Promise((done) => {
      const end = (e: "back" | "over" | "stopped") => { this.waiters.delete(end); signal?.removeEventListener("abort", stop); done(e); };
      const stop = () => { end("stopped"); if (this.waiters.size === 0) this.end("left"); };
      this.waiters.add(end);
      signal?.addEventListener("abort", stop, { once: true });
    });
  }
  /** The session is over. */
  close(): void { for (const m of this.models.values()) m.close(); if (this.now?.state === "waiting") this.end("left"); this.now = undefined; this.hurry(); }

  private because(why: Why): void { if (why === "restarting" && this.now?.state === "waiting" && this.now.why !== why) this.tell({ ...this.now, why }); }
  private tell(a: Away): void { this.now = a; try { this.o.changed(a); } catch { /* only what is seen of it */ } }
  private begin(why: Why): void {
    // Several may have found out at the same time.
    if (this.now?.state === "waiting") { this.because(why); return; }
    // (Its pauses go on too, so that one that comes and goes isn't asked every second.)
    const was = this.now ?? (this.last && Date.now() - this.last.at < (this.o.again ?? AGAIN) ? this.last : undefined), watched = this.now !== undefined;
    if (!was || watched) this.waited = this.tries = 0;
    if (Date.now() - this.goodbyeAt < GOODBYE) why = "restarting";
    this.tell({ since: was?.since ?? Date.now(), why: this.now?.why ?? why, state: "waiting" });
    if (watched) this.hurry(); else void this.watch(this.now!.since);
  }
  private end(state: "back" | "left"): void {
    const a = this.now;
    if (!a) return;
    const late = state === "back" && (a.state === "over" || this.waited >= (this.o.most ?? MOST)), ended: Away = { ...a, state, ms: Date.now() - a.since };
    this.tell(ended);
    this.now = undefined;
    if (state === "back") { this.goodbyeAt = 0; this.last = { since: a.since, at: Date.now() }; }
    for (const w of [...this.waiters]) w(state === "back" ? "back" : "stopped");
    this.hurry();
    if (late) try { this.o.late?.(ended); } catch { /* the same */ }
  }

  private async watch(since: number): Promise<void> {
    const mine = () => this.now?.since === since, most = this.o.most ?? MOST;
    while (mine()) {
      const over = this.now!.state === "over", pause = over || this.waited >= most ? (this.o.slow ?? SLOW) : ((this.o.pauses ?? PAUSES)[this.tries++] ?? this.o.every ?? EVERY), from = Date.now();
      await new Promise<void>((done) => {
        this.wake = done;
        this.timer = setTimeout(done, pause);
        // A pi that is done needn't stay for this.
        if (over) this.timer.unref?.();
      });
      if (!mine()) return;
      const there = await this.look();
      if (!mine()) return;
      this.waited += Math.min(Date.now() - from, pause + LOOK);
      if (there) this.end("back");
      else if (this.now!.state === "waiting" && this.waited >= most && this.o.limited?.()) {
        this.overAt = Date.now();
        this.waited = 0;
        this.tell({ ...this.now!, state: "over" });
        for (const w of [...this.waiters]) w("over");
      } else if (this.now!.state === "over" && this.waited >= FORGET) this.now = undefined;
    }
  }
  private hurry(): void { clearTimeout(this.timer); this.wake?.(); }

  /** Whether it's there. All that want to know at the same time ask once. */
  private look(): Promise<boolean> {
    return (this.looking ??= (async () => {
      try {
        if (this.model) return await this.canWrite(this.model);
        const r = await (this.o.fetch ?? fetch)(`${this.o.address}/healthz`, { signal: AbortSignal.timeout(LOOK), redirect: "error" });
        // (A hotel's network answers for everybody.)
        const { status } = (await r.json()) as { status?: unknown };
        if (status === "restarting") { this.goodbyeAt ||= Date.now(); this.because("restarting"); }
        return r.ok && status === "up";
      } catch { return false; }
    })().finally(() => { this.looking = undefined; }));
  }
  private async canWrite({ id, key }: Model): Promise<boolean> {
    const r = await (this.o.fetch ?? fetch)(`${this.o.address}/v1/models/${encodeURIComponent(id)}`, { headers: key ? { authorization: key } : {}, signal: AbortSignal.timeout(LOOK), redirect: "error" });
    // The key doesn't work any more, or the model was removed: waiting doesn't help, and the request itself says it best.
    if (r.status === 401 || r.status === 403 || r.status === 404) return codeIn(await r.text()) !== undefined;
    return r.ok && ((await r.json()) as { available?: unknown }).available === true;
  }
}

// ---- requests ----

interface Seen { lost?: Why | undefined; /** HIC said so itself. */ sure?: boolean; /** What the request showed as its key. */ key?: string | undefined }
/** What a proxy says for a server that isn't there. HIC's own errors have a code. */
const NOBODY = (status: number) => (status >= 502 && status <= 504) || (status >= 520 && status <= 530);
const codeIn = (json: string): string | undefined => { try { const { code } = (JSON.parse(json) as { error: { code?: unknown } }).error; return typeof code === "string" ? code : undefined; } catch { return undefined; } };
/** HIC's own errors that pass by themselves. `cut_off`: the model's node went away in the middle of an answer, and may be there again. */
const PASSES: Record<string, Why | undefined> = { server_restarting: "restarting", model_unavailable: "offline", model_loading: "offline", cut_off: "offline" };

/** A `fetch` that notes in `seen` whether HIC was gone, and changes nothing. */
export function watched(fetch: Fetch, seen: Seen): Fetch {
  return async (url, init) => {
    if (!new URL(url instanceof Request ? url.url : url).pathname.endsWith("/chat/completions")) return fetch(url, init);
    const lost = (why: Why, code?: string) => { if (!init?.signal?.aborted) { seen.lost = why; seen.sure = code !== undefined && code !== "cut_off"; } };
    const said = (code: string | undefined) => { const why = code && Object.hasOwn(PASSES, code) ? PASSES[code] : undefined; if (why) lost(why, code); };
    seen.lost = undefined;
    seen.key = new Headers(init?.headers ?? (url instanceof Request ? url.headers : undefined)).get("authorization") ?? undefined;
    let res: Response;
    try { res = await fetch(url, init); } catch (e) { lost("unreachable"); throw e; }
    if (NOBODY(res.status)) {
      const code = codeIn(await res.clone().text().catch(() => ""));
      if (code === undefined) lost("unreachable"); else said(code);
    }
    if (!res.ok || !res.body || !res.headers.get("content-type")?.startsWith("text/event-stream")) return res;
    const reader = res.body.getReader();
    /** The end of what came: an answer that is whole has a last word. */
    let end = "";
    return new Response(new ReadableStream<Uint8Array>({
      async pull(c) {
        try {
          const { done, value } = await reader.read();
          if (done) { if (!/data: (?:\[DONE\]|\{"error")/.test(end)) lost("unreachable"); c.close(); return; }
          end = (end + Buffer.from(value.buffer, value.byteOffset, value.byteLength).toString("latin1")).slice(-2000);
          const error = /^data: (\{"error".*)$/m.exec(end);
          if (error) said(codeIn(error[1]!));
          c.enqueue(value);
        } catch (e) { lost("unreachable"); c.error(e); }
      },
      cancel: (why) => reader.cancel(why),
    }), { status: res.status, statusText: res.statusText, headers: res.headers });
  };
}

interface Message { timestamp: number; stopReason: string; errorMessage?: string }
type Event = { type: string; partial?: Message; error?: Message; reason?: string };
/** One of pi's: what an answer is written to. */
export interface Out { push(e: never): void; end(): void }
export type Run = (model: never, context: never, options?: { fetch?: Fetch; signal?: AbortSignal }) => unknown;

/**
 * `run`, but an answer that broke off because HIC or the model was away is asked for again once it's back, in the same message: pi takes what comes now
 * in place of what there was of it, and none of its own tries are used up. Only a step that had begun to be written has to end first, as pi shows it already.
 */
export function patient(run: Run, o: { outage: Outage; out: () => Out; over: (fetch: Fetch) => Fetch; back: () => void }): Run {
  return (model, context, options) => {
    const out = o.out(), signal = options?.signal, { id } = model as { id: string }, base = options?.fetch ?? ((url, init) => globalThis.fetch(url, init));
    void (async () => {
      let at: number | undefined, step = false, lost = 0;
      if (o.outage.away) await o.outage.wait(o.outage.now?.why ?? "restarting", signal);
      if (o.outage.of(id).away) await o.outage.of(id).wait("offline", signal);
      for (;;) {
        const seen: Seen = {};
        let failed: Event | undefined;
        for await (const e of run(model, context, { ...options, fetch: o.over(watched(base, seen)) }) as AsyncIterable<Event>) {
          if (e.type === "error") { failed = e; break; }
          if (e.type === "start") {
            if (at !== undefined) { e.partial!.timestamp = at; continue; }
            at = e.partial!.timestamp;
          }
          if (e.type === "toolcall_start") step = true;
          out.push(e as never);
        }
        if (failed && seen.lost && !signal?.aborted) {
          const m = failed.error!, why = seen.lost, how = await (why === "offline" ? o.outage.of(id, seen.key) : o.outage).wait(why, signal, seen.sure);
          if (how === "back") o.back();
          if (how === "stopped") { m.stopReason = failed.reason = "aborted"; m.errorMessage = "Request was aborted"; }
          else if (how === "over") m.errorMessage = gaveUp(why);
          else if (step) m.errorMessage = ASKS_AGAIN;
          else if (how === "back" || ++lost <= TWICE) continue;
        }
        if (failed) out.push(failed as never);
        out.end();
        return;
      }
    })().catch((e: unknown) => {
      // pi's own code says what is wrong in the stream, so this is one of ours. Whoever waits for the answer must hear of it.
      const usage = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } }, m = model as { api: string; provider: string; id: string };
      out.push({ type: "error", reason: "error", error: { role: "assistant", content: [], api: m.api, provider: m.provider, model: m.id, usage, stopReason: "error", errorMessage: e instanceof Error ? e.message : String(e), timestamp: Date.now() } } as never);
      out.end();
    });
    return out;
  };
}
