// Runs owned by the server. A run generates one assistant reply; it lives in memory, never in an
// HTTP request. Every event gets a sequence number and goes into the run's buffer, so a browser
// that reconnects (after a refresh or a dropped connection) gets what it missed and then the live
// tail. A disconnect only removes a listener; only Stop aborts a run.
//
// Persistence goes through a small interface: the partial reply and the new events are saved
// about once a second, and the final message when the run ends.

import { deriveStats, type NodeFinal, type StoredStats } from "./stats.ts";

export type RunStatus = "running" | "done" | "stopped" | "error";
export type Phase = "waiting" | "thinking" | "answering" | "ended";

export interface WireEvent {
  seq: number;
  type: "start" | "thinking" | "thinking_end" | "text" | "end" | "title" | "closed";
  data: Record<string, unknown>;
}

export interface Snapshot {
  runId: string;
  chatId: string;
  messageId: string;
  seq: number;
  phase: Phase;
  status: RunStatus;
  thinking: string;
  text: string;
  thinkingMs: number | null;
  startedAt: number;
}

export interface GenerateSink {
  thinking(delta: string): void;
  text(delta: string): void;
}

export interface GenerateResult {
  status: "done" | "stopped" | "error";
  error?: string;
  usage?: unknown;
  /** The node's final usage and timings, when it sent them (only on a normal finish). */
  node?: NodeFinal | null;
}

export type Generate = (signal: AbortSignal, sink: GenerateSink) => Promise<GenerateResult>;

export interface RunPersistence {
  /** Save the reply so far and the events since the last save (merged rows). */
  flush(run: Run, rows: Array<{ seq: number; seq_to: number; type: string; data: string }>): void;
  /** Save the final reply. */
  finish(run: Run): void;
}

export type Listener = (e: WireEvent, run: Run) => void;

export class Run {
  readonly startedAt = Date.now();
  seq = 0;
  readonly events: WireEvent[] = [];
  readonly listeners = new Set<Listener>();
  status: RunStatus = "running";
  phase: Phase = "waiting";
  thinking = "";
  text = "";
  thinkingMs: number | null = null;
  error: string | null = null;
  usage: unknown = null;
  node: NodeFinal | null = null;
  /** When the first and the last token (thinking or answer) arrived, and when the run ended. */
  firstTokenAt: number | null = null;
  lastTokenAt: number | null = null;
  endedAt: number | null = null;
  closed = false;
  readonly abort = new AbortController();
  private thinkingStartedAt: number | null = null;
  private unsaved: WireEvent[] = [];

  constructor(
    readonly id: string,
    readonly chatId: string,
    readonly messageId: string,
    readonly effort: string | null,
  ) {}

  emit(type: WireEvent["type"], data: Record<string, unknown> = {}): WireEvent {
    const e: WireEvent = { seq: ++this.seq, type, data };
    this.events.push(e);
    this.unsaved.push(e);
    for (const l of [...this.listeners]) {
      try {
        l(e, this);
      } catch {
        this.listeners.delete(l);
      }
    }
    return e;
  }

  onThinking(d: string) {
    if (!d || this.status !== "running") return;
    this.tokenArrived();
    if (this.thinkingStartedAt === null) this.thinkingStartedAt = Date.now();
    this.phase = "thinking";
    this.thinking += d;
    this.emit("thinking", { d });
  }

  onText(d: string) {
    if (!d || this.status !== "running") return;
    this.tokenArrived();
    this.endThinking();
    this.phase = "answering";
    this.text += d;
    this.emit("text", { d });
  }

  private tokenArrived() {
    const now = Date.now();
    if (this.firstTokenAt === null) this.firstTokenAt = now;
    this.lastTokenAt = now;
  }

  private endThinking() {
    if (this.thinkingStartedAt !== null && this.thinkingMs === null) {
      this.thinkingMs = Date.now() - this.thinkingStartedAt;
      this.emit("thinking_end", { ms: this.thinkingMs });
    }
  }

  finish(r: GenerateResult) {
    if (this.status !== "running") return;
    this.endThinking();
    this.status = r.status;
    this.error = r.error ?? null;
    this.usage = r.usage ?? null;
    this.node = r.node ?? null;
    this.endedAt = Date.now();
    this.phase = "ended";
    this.emit("end", { status: r.status, error: this.error, usage: this.usage, thinkingMs: this.thinkingMs, stats: deriveStats(this.stats()) });
  }

  close() {
    if (this.closed) return;
    this.closed = true;
    this.emit("closed");
    this.listeners.clear();
  }

  /** The stats to store with the reply: the node's report plus our own timings (ms since the start). */
  stats(): StoredStats {
    const rel = (t: number | null) => (t === null ? null : t - this.startedAt);
    return { v: 1, node: this.node, firstTokenMs: rel(this.firstTokenAt), lastTokenMs: rel(this.lastTokenAt), totalMs: rel(this.endedAt) };
  }

  snapshot(): Snapshot {
    return {
      runId: this.id, chatId: this.chatId, messageId: this.messageId, seq: this.seq, phase: this.phase,
      status: this.status, thinking: this.thinking, text: this.text, thinkingMs: this.thinkingMs, startedAt: this.startedAt,
    };
  }

  /**
   * Attach a listener. With `after` (the last seq the client saw for this run), the missed events
   * are returned for replay. Without it, or when it doesn't fit this run, the caller sends a
   * snapshot first (replay = null).
   */
  attach(after: number | null, l: Listener): { replay: WireEvent[] | null; detach: () => void } {
    let replay: WireEvent[] | null = null;
    if (after !== null && after >= 0 && after <= this.seq) replay = this.events.slice(after); // events[i].seq === i + 1
    if (!this.closed) this.listeners.add(l);
    return { replay, detach: () => this.listeners.delete(l) };
  }

  /** Events since the last save, with consecutive deltas of one kind merged into one row. */
  takeUnsaved(): Array<{ seq: number; seq_to: number; type: string; data: string }> {
    const out: Array<{ seq: number; seq_to: number; type: string; data: Record<string, unknown> }> = [];
    for (const e of this.unsaved) {
      const prev = out[out.length - 1];
      if (prev && prev.type === e.type && (e.type === "thinking" || e.type === "text")) {
        prev.seq_to = e.seq;
        prev.data = { d: String(prev.data.d) + String(e.data.d) };
      } else {
        out.push({ seq: e.seq, seq_to: e.seq, type: e.type, data: e.data });
      }
    }
    this.unsaved = [];
    return out.map((r) => ({ ...r, data: JSON.stringify(r.data) }));
  }

  hasUnsaved(): boolean {
    return this.unsaved.length > 0;
  }
}

export interface RunManagerOptions {
  persistence: RunPersistence;
  /** How often the partial reply is saved. */
  flushMs?: number;
  /** How long a finished run stays in memory for late reconnects. */
  keepMs?: number;
  /** Runs after the reply ended, before the run closes (for example, writing the chat title). */
  afterEnd?: (run: Run) => Promise<void>;
  newId: () => string;
}

export class RunManager {
  private readonly runs = new Map<string, Run>();
  private readonly timers = new Map<string, ReturnType<typeof setTimeout>>();
  private readonly ticker: ReturnType<typeof setInterval>;

  constructor(private readonly opt: RunManagerOptions) {
    this.ticker = setInterval(() => this.flushAll(), opt.flushMs ?? 1000);
  }

  get(chatId: string): Run | undefined {
    return this.runs.get(chatId);
  }

  active(chatId: string): Run | undefined {
    const r = this.runs.get(chatId);
    return r && r.status === "running" ? r : undefined;
  }

  isBusy(chatId: string): boolean {
    const r = this.runs.get(chatId);
    return !!r && !r.closed;
  }

  start(chatId: string, messageId: string, effort: string | null, generate: Generate): Run {
    if (this.isBusy(chatId)) throw new Error("a reply is already being written in this chat");
    this.dropTimer(chatId);
    const run = new Run(this.opt.newId(), chatId, messageId, effort);
    this.runs.set(chatId, run);
    run.emit("start", { runId: run.id, messageId, effort });
    const sink: GenerateSink = { thinking: (d) => run.onThinking(d), text: (d) => run.onText(d) };
    void (async () => {
      let result: GenerateResult;
      try {
        result = await generate(run.abort.signal, sink);
      } catch (err) {
        result = run.abort.signal.aborted ? { status: "stopped" } : { status: "error", error: errorText(err) };
      }
      if (run.abort.signal.aborted && result.status !== "error") result = { ...result, status: "stopped" };
      run.finish(result);
      this.flush(run);
      try {
        this.opt.persistence.finish(run);
      } catch (err) {
        console.error("run: saving the final reply failed:", errorText(err));
      }
      try {
        await this.opt.afterEnd?.(run);
      } catch (err) {
        console.error("run: after-end step failed:", errorText(err));
      }
      run.close();
      this.flush(run);
      this.timers.set(chatId, setTimeout(() => {
        if (this.runs.get(chatId) === run) this.runs.delete(chatId);
        this.timers.delete(chatId);
      }, this.opt.keepMs ?? 60_000));
    })();
    return run;
  }

  stop(chatId: string): boolean {
    const r = this.active(chatId);
    if (!r) return false;
    r.abort.abort();
    return true;
  }

  /** Forget a chat's run (the chat was deleted). Aborts it if it still runs. */
  forget(chatId: string) {
    const r = this.runs.get(chatId);
    if (r) {
      r.abort.abort();
      r.close();
    }
    this.runs.delete(chatId);
    this.dropTimer(chatId);
  }

  flushAll() {
    for (const r of this.runs.values()) if (r.hasUnsaved()) this.flush(r);
  }

  private flush(run: Run) {
    if (!run.hasUnsaved()) return;
    try {
      this.opt.persistence.flush(run, run.takeUnsaved());
    } catch (err) {
      console.error("run: saving progress failed:", errorText(err));
    }
  }

  private dropTimer(chatId: string) {
    const t = this.timers.get(chatId);
    if (t) clearTimeout(t);
    this.timers.delete(chatId);
  }

  shutdown() {
    clearInterval(this.ticker);
    for (const t of this.timers.values()) clearTimeout(t);
    this.flushAll();
  }
}

export function errorText(err: unknown): string {
  if (err instanceof Error) return err.message;
  return String(err);
}

/** Parse an SSE Last-Event-ID of the form "<runId>:<seq>". */
export function parseEventId(raw: string | null | undefined): { runId: string; seq: number } | null {
  if (!raw) return null;
  const m = /^([A-Za-z0-9]{1,64}):(\d{1,9})$/.exec(raw.trim());
  return m ? { runId: m[1]!, seq: Number(m[2]) } : null;
}
