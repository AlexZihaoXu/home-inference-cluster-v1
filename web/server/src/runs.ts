// Runs owned by the server. A run generates one assistant reply; it lives in memory, never in an
// HTTP request. Every event gets a sequence number and goes into the run's buffer, so a browser
// that reconnects (after a refresh or a dropped connection) gets what it missed and then the live
// tail. A disconnect only removes a listener; only Stop aborts a run.
//
// Persistence goes through a small interface: the partial reply and the new events are saved
// about once a second, and the final message when the run ends.

import type { Round } from "./node-queue.ts";
import { type Delta, deltaSoFar } from "./files/delta.ts";
import { deriveStats, type NodeFinal, type StoredStats } from "./stats.ts";
import { countLines } from "./files/lines.ts";
import { shortArgs } from "./files/tools.ts";
import type { Question } from "./chat-search/approvals.ts";
import { LiveTexts } from "./live-texts.ts";
import { isSkipped, uiRounds, uiSteps, type StepResult, type StoredSteps, type StoredTurn, type ToolStage, type UiRound, type UiStep } from "./steps.ts";

export type RunStatus = "running" | "done" | "stopped" | "error";
export type Phase = "waiting" | "thinking" | "answering" | "tool" | "ended";

export interface WireEvent {
  /** 0: progress that isn't kept or replayed (a file or code being written, what it prints, how far a tool is). */
  seq: number;
  type: "start" | "turn" | "thinking" | "thinking_end" | "text" | "tool_start" | "tool_end" | "stage" | "file" | "live" | "progress" | "wait" | "round" | "end" | "title" | "closed";
  data: Record<string, unknown>;
}

/** A file tool's call while the model is still writing its arguments. */
export interface FileDraft {
  /** The call's id. */
  id: string;
  name: "write" | "edit";
  /** "" until it's known. */
  path: string;
  /** Its name for people, once the model has written it. */
  title?: string;
  /** write: the text so far. */
  text: string;
  /** edit: the replacements so far, and whether that's all of them. */
  edits?: unknown;
  whole?: boolean;
}

const deltaOf = (d: FileDraft): Partial<Delta> => (d.name === "edit" ? deltaSoFar(d.edits, d.whole === true) : {});

export interface Snapshot {
  runId: string;
  chatId: string;
  messageId: string;
  seq: number;
  phase: Phase;
  /** The reply waits for its turn at the node (at first or in the middle). */
  waiting: boolean;
  round: Round | null;
  /** It waits in line to be let in, with so many people before it. */
  ahead: number | null;
  status: RunStatus;
  thinking: string;
  text: string;
  thinkingMs: number | null;
  startedAt: number;
  steps: UiStep[];
  /** The model turns so far, in order (where each one's thinking and text start). */
  rounds: UiRound[];
  drafts: Array<Pick<FileDraft, "id" | "name" | "path" | "title" | "text"> & { lines: number } & Partial<Delta>>;
  progress: Progress;
}

export interface GenerateSink {
  /** The reply waits for its turn at the node, or goes on. */
  waiting(on: boolean, ahead?: number | null): void;
  /** It takes turns with others: how long a round is, and its part of it. Null: it writes without a pause. */
  round?(round: Round | null): void;
  thinking(delta: string): void;
  text(delta: string): void;
  /** A model turn begins (the first, or the next one after tool results). */
  turnStart(): void;
  /** The model turn ended, asking for these tool calls (none on the last turn). */
  turnEnd(calls: Array<{ id: string; name: string; args: Record<string, unknown> }>): void;
  /** One more token arrived, whatever it's part of. */
  token(): void;
  /** The node has read the prompt, this many tokens. */
  prompt(size: number, added: number | null): void;
  /** More of a file call's arguments arrived (all of it so far). */
  fileDraft(d: FileDraft): void;
  toolStart(id: string): void;
  /** What a tool's call is doing, before it starts (writing) and while it runs. */
  toolStage?(id: string, stage: ToolStage, name: string, ask?: Question): void;
  /** The code of a call, as far as the model has written it. */
  toolCode?(id: string, code: string): void;
  /** All that a call has printed so far. Whoever calls this keeps to a few times a second. */
  toolOutput?(id: string, output: string): void;
  toolEnd(result: StepResult): void;
}

export interface GenerateResult {
  status: "done" | "stopped" | "error";
  error?: string;
  usage?: unknown;
  /** The node's final usage and timings for each model turn, when it sent them. */
  nodeTurns?: Array<NodeFinal | null>;
}

export type Generate = (signal: AbortSignal, sink: GenerateSink) => Promise<GenerateResult>;

export interface RunPersistence {
  /** Save the reply so far and the events since the last save (merged rows). */
  flush(run: Run, rows: Array<{ seq: number; seq_to: number; type: string; data: string }>): void;
  /** Save the final reply. */
  finish(run: Run): void;
}

/** How much has been written so far: tokens as they arrive (the node's own count comes at the end), and how fast. */
export interface Progress {
  tokens: number;
  /** What was new for the model: the person's message and the tools' results, not the chat before. Null: not known (yet). */
  input: number | null;
  /** All that the model has before it: the whole prompt of its last turn and what it wrote since. Null: not known yet. */
  context: number | null;
  /** Tokens a second while it writes: without waiting, reading and tools. Null: too early to say. */
  tps: number | null;
  /** Since the start. */
  ms: number;
}

/** How often the progress is sent. */
const PROGRESS_MS = 250;
/** Intervals between tokens before a speed is worth showing. */
const MIN_INTERVALS = 10;

/** How often a file being written is sent on. */
const DRAFT_MS = 120;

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
  nodeTurns: Array<NodeFinal | null> = [];
  /** Each model turn's text, tool calls and results. */
  readonly turns: StoredTurn[] = [];
  toolMs = 0;
  /** When the first and the last token (thinking or answer) arrived, and when the run ended. */
  firstTokenAt: number | null = null;
  lastTokenAt: number | null = null;
  endedAt: number | null = null;
  closed = false;
  readonly abort = new AbortController();
  /** What still runs after the reply ended. */
  readonly after = new AbortController();
  private thinkingStartedAt: number | null = null;
  /** Since when it waits for its turn. That time isn't thinking time. */
  private waitingSince: number | null = null;
  private round: Round | null = null;
  private ahead: number | null = null;
  private unsaved: WireEvent[] = [];
  /** A new model turn began: its first thinking or text starts a new paragraph. */
  private thinkingSep = false;
  private textSep = false;
  /** Files being written, by call. Kept here only: neither the events nor the database hold them. */
  private readonly drafts = new Map<string, FileDraft & { sent: string | null; sentPath: string; sentDelta?: string }>();
  private draftTimer: ReturnType<typeof setTimeout> | null = null;
  /** Code being written and what it prints, by call. Like the drafts, kept nowhere else. */
  private readonly live = new LiveTexts((e) => this.tell(e), DRAFT_MS);
  private tokens = 0;
  private input: number | null = null;
  /** The last turn's whole prompt, and how many tokens had been written before it. */
  private prompt: { size: number; before: number } | null = null;
  /** The time between tokens that came one after the other, and how many such intervals. */
  private writingMs = 0;
  private intervals = 0;
  /** When the last one came; null: the next one comes after a pause. */
  private lastAt: number | null = null;
  private progressTimer: ReturnType<typeof setTimeout> | null = null;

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
    this.tell(e);
    return e;
  }

  private tell(e: WireEvent) {
    for (const l of [...this.listeners]) {
      try {
        l(e, this);
      } catch {
        this.listeners.delete(l);
      }
    }
  }

  onThinking(d: string) {
    if (!d || this.status !== "running") return;
    this.tokenArrived();
    if (this.thinkingStartedAt === null) this.thinkingStartedAt = Date.now();
    this.phase = "thinking";
    if (this.thinkingSep && this.thinking.trim()) d = `${this.thinking.endsWith("\n\n") ? "" : this.thinking.endsWith("\n") ? "\n" : "\n\n"}${d}`;
    this.thinkingSep = false;
    this.thinking += d;
    this.emit("thinking", { d });
  }

  onText(d: string) {
    if (!d || this.status !== "running") return;
    this.tokenArrived();
    this.endThinking();
    this.phase = "answering";
    const turn = this.turns[this.turns.length - 1];
    if (turn) turn.text += d;
    if (this.textSep && this.text.trim()) d = `${this.text.endsWith("\n\n") ? "" : this.text.endsWith("\n") ? "\n" : "\n\n"}${d}`;
    this.textSep = false;
    this.text += d;
    this.emit("text", { d });
  }

  onWaiting(on: boolean, ahead: number | null = null) {
    if (this.status !== "running" || (on === (this.waitingSince !== null) && ahead === this.ahead)) return;
    this.countWait();
    this.lastAt = null;
    this.waitingSince = on ? Date.now() : null;
    this.ahead = ahead;
    this.emit("wait", { on, ahead });
  }

  /** Only when it's really different: it's measured anew each time. */
  onRound(round: Round | null) {
    if (this.status !== "running") return;
    const was = this.round;
    if (round === was || (round && was && round.share === was.share && Math.abs(round.ms - was.ms) < was.ms / 5)) return;
    this.round = round;
    this.emit("round", { round });
  }

  private countWait() {
    if (this.waitingSince !== null && this.thinkingStartedAt !== null) this.thinkingStartedAt += Date.now() - Math.max(this.waitingSince, this.thinkingStartedAt);
  }

  onTurnStart() {
    if (this.status !== "running") return;
    this.lastAt = null;
    this.endThinking();
    const turn: StoredTurn = { text: "", calls: [], results: [], thinkingAt: this.thinking.length, textAt: this.text.length, thinkingMs: null };
    this.turns.push(turn);
    this.thinkingSep = this.textSep = this.turns.length > 1;
    this.emit("turn", { i: this.turns.length - 1, thinkingAt: turn.thinkingAt, textAt: turn.textAt });
  }

  /** The model is writing a file. The browsers get what's new a few times a second. */
  onFileDraft(d: FileDraft) {
    if (this.status !== "running") return;
    this.tokenArrived();
    this.endThinking();
    this.phase = "tool";
    const old = this.drafts.get(d.id);
    // (A call that is broken off ends with empty arguments.)
    this.drafts.set(d.id, { ...d, path: d.path || (old?.path ?? ""), text: d.text || (old?.text ?? ""), sent: old?.sent ?? null, sentPath: old?.sentPath ?? "", sentDelta: old?.sentDelta, edits: d.edits ?? old?.edits });
    if (!old) this.sendDrafts();
    else this.draftTimer ??= setTimeout(() => this.sendDrafts(), DRAFT_MS);
  }

  private sendDrafts() {
    if (this.draftTimer) clearTimeout(this.draftTimer);
    this.draftTimer = null;
    for (const d of this.drafts.values()) {
      const e = this.draftEvent(d, d.sent ?? "");
      const counts = `${e.data.added} ${e.data.removed}`;
      if (d.sent === d.text && d.sentPath === d.path && d.sentDelta === counts) continue;
      d.sentDelta = counts;
      d.sent = d.text;
      d.sentPath = d.path;
      this.tell(e);
    }
  }

  private draftEvent(d: FileDraft, had: string): WireEvent {
    const from = d.text.startsWith(had) ? had.length : 0;
    return { seq: 0, type: "file", data: { id: d.id, name: d.name, path: d.path, title: d.title, lines: countLines(d.text), ...deltaOf(d), from, d: d.text.slice(from) } };
  }

  /** The one tool that is written or runs, when there is more to say than that. */
  private stage: { id: string; stage: ToolStage; name: string; at: number; turn: number; ask?: Question } | null = null;

  /** The model is writing the code of a call. */
  onToolCode(id: string, code: string) {
    if (this.status === "running") this.live.set(id, "code", code);
  }

  /** A call that runs has printed more. */
  onToolOutput(id: string, output: string) {
    if (this.status !== "running" || this.turns.at(-1)?.results.some((r) => r.id === id)) return;
    this.live.set(id, "output", output);
    this.live.send();
  }

  /** Code and output so far, for a browser that reconnects: after the steps they belong to. */
  liveEvents(): WireEvent[] {
    return this.live.events();
  }

  /** The files being written as events that start from nothing, for a browser that reconnects. */
  draftEvents(): WireEvent[] {
    return [...this.drafts.values()].map((d) => this.draftEvent(d, ""));
  }

  onTurnEnd(calls: Array<{ id: string; name: string; args: Record<string, unknown> }>) {
    if (this.status !== "running") return;
    if (!calls.some((c) => c.id === this.stage?.id)) this.stage = null;
    this.endThinking();
    const turn = this.turns[this.turns.length - 1];
    if (!turn) return;
    // A call that was broken off can arrive without its arguments: what is known is which file it was for.
    turn.calls = calls.map((c) => {
      const path = this.drafts.get(c.id)?.path;
      return { ...c, args: path && c.args.path === undefined ? { ...c.args, path } : c.args, at: this.text.length };
    });
    this.sendDrafts();
    this.live.send();
    this.live.keep((id) => calls.some((c) => c.id === id));
    for (const id of [...this.drafts.keys()]) if (!calls.some((c) => c.id === id)) this.drafts.delete(id);
  }

  onToolStage(id: string, stage: ToolStage, name: string, ask?: Question) {
    if (this.status !== "running") return;
    if (stage === "writing") {
      this.endThinking();
      this.phase = "tool";
    }
    this.stage = { id, stage, name, at: this.text.length, turn: this.turns.length - 1, ...(ask ? { ask } : {}) };
    for (const e of this.stageEvents()) this.tell(e);
  }

  /** What the tool is doing right now, for a browser that reconnects. */
  stageEvents(): WireEvent[] {
    return this.stage ? [{ seq: 0, type: "stage", data: { ...this.stage } }] : [];
  }

  onToolStart(id: string) {
    if (this.status !== "running") return;
    this.stage = null;
    const call = this.turns[this.turns.length - 1]?.calls.find((c) => c.id === id);
    if (!call) return;
    this.endThinking();
    this.phase = "tool";
    this.live.keep((x) => x !== id); // the step has the code now
    this.emit("tool_start", { id, name: call.name, args: shortArgs(call.name, call.args), at: call.at, turn: this.turns.length - 1 });
  }

  onToolEnd(r: StepResult) {
    if (this.status !== "running") return;
    const turn = this.turns.find((t) => t.calls.some((c) => c.id === r.id));
    if (!turn || turn.results.some((x) => x.id === r.id)) return;
    turn.results.push(r);
    this.stage = null;
    this.drafts.delete(r.id);
    this.live.keep((id) => id !== r.id);
    this.toolMs += r.ms ?? 0;
    this.emit("tool_end", { id: r.id, isError: r.isError, view: r.view, ...(isSkipped(r) ? { skipped: true } : {}) });
  }

  /** The steps to store, or null when no tool was called. */
  storedSteps(): StoredSteps | null {
    return this.turns.some((t) => t.calls.length > 0) ? { v: 1, turns: this.turns } : null;
  }

  onToken() {
    if (this.status !== "running") return;
    const now = performance.now();
    this.tokens++;
    if (this.lastAt !== null) {
      this.writingMs += now - this.lastAt;
      this.intervals++;
    }
    this.lastAt = now;
    this.sendProgress();
  }

  /** A model turn's prompt: all its tokens, and those that weren't in the chat before (null: the node doesn't say). */
  onPrompt(size: number, added: number | null) {
    if (this.status !== "running") return;
    if (added !== null) this.input = (this.input ?? 0) + added;
    this.prompt = { size, before: this.tokens };
    this.sendProgress();
  }

  /** Like a file's draft: only for who is watching now, neither kept nor replayed. */
  private sendProgress() {
    this.progressTimer ??= setTimeout(() => {
      this.progressTimer = null;
      if (this.status === "running") this.tell({ seq: 0, type: "progress", data: { ...this.progress() } });
    }, PROGRESS_MS);
  }

  progress(): Progress {
    return {
      tokens: this.tokens,
      input: this.input,
      context: this.prompt && this.prompt.size + this.tokens - this.prompt.before,
      tps: this.intervals >= MIN_INTERVALS && this.writingMs > 0 ? (this.intervals / this.writingMs) * 1000 : null,
      ms: (this.endedAt ?? Date.now()) - this.startedAt,
    };
  }

  private tokenArrived() {
    const now = Date.now();
    if (this.firstTokenAt === null) this.firstTokenAt = now;
    this.lastTokenAt = now;
  }

  /** A span of thinking ended; thinkingMs adds up all spans of the reply, a turn's its own. */
  private endThinking() {
    if (this.thinkingStartedAt !== null) {
      const span = Date.now() - this.thinkingStartedAt;
      this.thinkingMs = (this.thinkingMs ?? 0) + span;
      this.thinkingStartedAt = null;
      const turn = this.turns[this.turns.length - 1];
      if (turn) turn.thinkingMs = (turn.thinkingMs ?? 0) + span;
      this.emit("thinking_end", { ms: this.thinkingMs, turn: this.turns.length - 1, turnMs: turn?.thinkingMs ?? null });
    }
  }

  finish(r: GenerateResult) {
    if (this.status !== "running") return;
    this.onWaiting(false);
    this.endThinking();
    this.drafts.clear();
    this.live.clear();
    if (this.draftTimer) clearTimeout(this.draftTimer);
    this.draftTimer = null;
    if (this.progressTimer) clearTimeout(this.progressTimer);
    this.progressTimer = null;
    this.status = r.status;
    this.error = r.error ?? null;
    this.usage = r.usage ?? null;
    this.nodeTurns = r.nodeTurns ?? [];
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
    const node = this.nodeTurns[this.nodeTurns.length - 1] ?? null;
    const multi = this.nodeTurns.length > 1 ? { turns: this.nodeTurns, toolMs: this.toolMs } : {};
    return { v: 1, node, firstTokenMs: rel(this.firstTokenAt), lastTokenMs: rel(this.lastTokenAt), totalMs: rel(this.endedAt), ...multi };
  }

  snapshot(): Snapshot {
    return {
      runId: this.id, chatId: this.chatId, messageId: this.messageId, seq: this.seq, phase: this.phase, waiting: this.waitingSince !== null, ahead: this.ahead, round: this.round,
      status: this.status, thinking: this.thinking, text: this.text, thinkingMs: this.thinkingMs, startedAt: this.startedAt,
      steps: uiSteps({ v: 1, turns: this.turns }, this.status === "running"),
      rounds: uiRounds({ v: 1, turns: this.turns }) ?? [],
      drafts: [...this.drafts.values()].map((d) => ({ id: d.id, name: d.name, path: d.path, title: d.title, text: d.text, lines: countLines(d.text), ...deltaOf(d) })),
      progress: this.progress(),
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
  /** Runs after the reply ended, before the run closes (for example, writing the chat title). `endNow` aborts it. */
  afterEnd?: (run: Run, signal: AbortSignal) => Promise<void>;
  /** The answer grew by `delta`. */
  onText?: (run: Run, delta: string) => void;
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

  /** The chats a reply is being written in. */
  activeChats(): string[] {
    return [...this.runs.values()].filter((r) => r.status === "running").map((r) => r.chatId);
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
    const sink: GenerateSink = {
      waiting: (on, ahead) => run.onWaiting(on, ahead),
      round: (r) => run.onRound(r),
      thinking: (d) => run.onThinking(d),
      text: (d) => {
        run.onText(d);
        this.opt.onText?.(run, d);
      },
      turnStart: () => run.onTurnStart(),
      turnEnd: (calls) => run.onTurnEnd(calls),
      token: () => run.onToken(),
      prompt: (size, added) => run.onPrompt(size, added),
      fileDraft: (d) => run.onFileDraft(d),
      toolStart: (id) => run.onToolStart(id),
      toolStage: (id, stage, name, ask) => run.onToolStage(id, stage, name, ask),
      toolCode: (id, code) => run.onToolCode(id, code),
      toolOutput: (id, output) => run.onToolOutput(id, output),
      toolEnd: (r) => {
        run.onToolEnd(r);
        // A change to a file, a picture or what was found in other chats is stored at once; so is the step that made it, in case the server stops now.
        if (r.view?.kind === "file" || r.view?.kind === "python" || r.view?.kind === "chats") this.flush(run);
      },
    };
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
        if (!run.closed) await this.opt.afterEnd?.(run, run.after.signal);
      } catch (err) {
        console.error("run: after-end step failed:", errorText(err));
      }
      run.close();
      this.flush(run);
      if (this.runs.get(chatId) !== run) return;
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

  /** The user goes on: a run whose reply is over doesn't hold the chat for its title (which may wait for its turn). */
  endNow(chatId: string) {
    const r = this.runs.get(chatId);
    if (!r || r.closed || r.status === "running") return;
    r.after.abort();
    r.close();
    this.flush(r);
  }

  /** Forget a chat's run (the chat was deleted). Aborts it if it still runs. */
  forget(chatId: string) {
    const r = this.runs.get(chatId);
    if (r) {
      r.abort.abort();
      r.after.abort();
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
