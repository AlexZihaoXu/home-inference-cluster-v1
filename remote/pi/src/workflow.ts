// The tool `workflow`: a script that the model writes hands work to several helpers in steps and makes one result of their answers. The
// script runs in sandbox.ts, its helpers are those of agent.ts, in the same queue. This knows how far each workflow is, ends it, and
// tells pi what came of it.

import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as installed from "@earendil-works/pi-coding-agent";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import type { AgentTool, Caller } from "./agent.ts";
import { NEWS, type Post, type Said } from "./background.ts";
import type { Computer } from "./computer.ts";
import { countOf, flowOver, type Flow, type Part } from "./flows.ts";
import { AT_ONCE, isOver, tokensOf, type Helper } from "./helpers.ts";
import { titleOf, type Entry } from "./items.ts";
import * as look from "./look.ts";
import { oneLine } from "./protocol.ts";
import { ARGS, capture, check, run, SCRIPT, type Asked, type Codemode, type Note, type Outcome } from "./sandbox.ts";
import * as tell from "./tell.ts";
import { blockView, type Theme } from "./view.ts";

const NAME = "workflow";
/** What the script gets of one answer, in characters: long texts are what a sandbox can compute on without end. */
const ANSWER = 64_000;
/** Of its result, what the model reads; the rest is in a file. */
const RESULT = 16_000;
/** So often a helper is asked for its answer in the form that was wanted. */
const ROUNDS = 3;
/** So long the call waits for the first helper: a script with a mistake is mostly over by then. */
const GRACE = 1500;
const KEPT = 10;
const CLOSED = "hic-workflow-closed";

type Json = Record<string, any>;
type Result = { content: { type: "text"; text: string }[]; details?: unknown; isError?: boolean };
const record = (v: unknown): Json => (v !== null && typeof v === "object" ? (v as Json) : {});

/** What goes over /reload. */
interface Box { session: string; count: number; flows: Flow[] }
const BOX = Symbol.for("hic.workflow.handover"), TOLD = Symbol.for("hic.workflow.told");
const global = globalThis as unknown as { [BOX]?: Box | undefined; [TOLD]?: boolean };

export interface WorkflowOptions {
  computer: Computer; agents: AgentTool;
  post: (p: Post) => void;
  /** `state`: one began or is over, or a helper of it; without it only how far it is. */
  changed: (f: Flow, state: boolean) => void;
  /** For tests. */
  tool?: () => Codemode; idle?: number;
}
interface Work { f: Flow; stop: AbortController; over: Promise<void>; begun: Promise<void> }

export class WorkflowTool {
  /** This pi has the tool, and it's ours. */
  on = false;
  private readonly pi: ExtensionAPI;
  private readonly o: WorkflowOptions;
  private flows: Flow[] = [];
  private count = 0;
  private work: Work | undefined;
  private session = "";
  private tool: Codemode | undefined;
  /** The one whose thread can't be ended. */
  private stuck: Flow | undefined;

  constructor(pi: ExtensionAPI, o: WorkflowOptions) {
    this.pi = pi;
    this.o = o;
    // As with `agent`: what is drawn again needs it before the session has started.
    if (global[BOX]) this.register();
  }

  /** The newest last. */
  list(): Flow[] { return [...this.flows]; }
  get running(): Flow | undefined { return this.work && !flowOver(this.work.f) ? this.work.f : undefined; }

  // ---- pi's events ----

  begin(c: ExtensionContext, reason: string): void {
    const box = global[BOX];
    global[BOX] = undefined;
    if (!this.o.agents.on || !this.o.computer.workflows()) return;
    const quiet = (b: look.Block) => { if (!global[TOLD] && c.hasUI) c.ui.notify(look.plainText(b), "info"); global[TOLD] = true; };
    if (this.pi.getAllTools().some((t) => t.name === NAME && t.description !== tell.WORKFLOW.description)) { quiet(look.otherWorkflow()); return; }
    this.session = c.sessionManager.getSessionId();
    if (box && reason === "reload" && box.session === this.session) { this.flows = box.flows; this.count = box.count; }
    const offer = () => { this.on = true; this.register(); }, none = () => quiet(look.noWorkflow());
    try { this.tool = (this.o.tool ?? capture)(); } catch { none(); return; }
    // Tried once with each version of pi, which takes a moment. After that it's enough that the tool is there.
    const { versions } = process, now = `${String((installed as Json).VERSION)} ${versions.bun ? `bun ${versions.bun}` : `node ${versions.node}`}`, { session } = this;
    if (box || this.o.computer.tried(now)) offer();
    else void check(this.tool).then(() => { try { this.o.computer.keepTried(now); } catch { /* it's tried again */ } if (this.session === session) offer(); }, () => { if (this.session === session) none(); }).catch(() => {});
    if (!box) this.again(c);
  }
  /** What was stopped when the session was closed is said once. */
  private again(c: ExtensionContext): void {
    let closed: tell.ClosedFlow[] = [];
    const count = (id: unknown) => { const n = Number(/^w(\d+)$/.exec(String(id))?.[1]); if (n > this.count) this.count = n; };
    for (const e of c.sessionManager.getBranch() as unknown as Entry[]) {
      const d = record(e.message?.details ?? e.details);
      count(record(d.workflow).id);
      if (e.type === "custom" && e.customType === CLOSED) { closed = (record(e.data).workflows as tell.ClosedFlow[]) ?? []; for (const f of closed) count(f.id); }
      if (e.type === "custom_message" && e.customType === NEWS && d.workflows) closed = [];
    }
    if (closed.length > 0) this.pi.sendMessage({ customType: NEWS, content: tell.flowsClosed(closed), display: true, details: { said: closed.map(look.flowClosed), workflows: true } satisfies Said & { workflows: true } }, { triggerTurn: false });
  }
  /** It ends with the session, and also with /reload: its thread belongs to this copy of the package. Before the helpers and the background close. */
  async close(reason: string): Promise<void> {
    const f = this.running;
    if (f && reason !== "reload") try { this.pi.appendEntry(CLOSED, { workflows: [{ id: f.id, title: f.title, ...countOf(f) }] }); } catch { /* it's stopped all the same */ }
    if (f) { await this.end(f, reason === "reload" ? "reload" : "closed"); if (reason === "reload") this.o.post(this.news(f)); }
    if (reason === "reload" && this.on) global[BOX] = { session: this.session, count: this.count, flows: this.flows.map((x) => { for (const p of x.parts) delete p.helper; return x; }) };
    this.on = false;
    this.session = "";
  }
  private news(f: Flow): Post { return { id: f.id, said: look.flowSaid(f), text: tell.flowNews(f, this.shown(f)) }; }

  // ---- ending one ----

  /** Its script and all its helpers. */
  private async end(f: Flow, by: NonNullable<Flow["by"]>): Promise<void> {
    const { work } = this;
    if (work?.f !== f || flowOver(f)) return;
    f.by ??= by;
    f.state = "stopping";
    this.changed(f, true);
    work.stop.abort();
    await work.over;
  }
  /** By the model: undefined if this isn't a workflow's id. */
  stopById(id: string): Promise<string> | undefined {
    const n = /^\s*w-?(\d+)\s*$/i.exec(id)?.[1];
    if (!this.on || !n) return undefined;
    const f = this.flows.find((x) => x.id === `w${Number(n)}`);
    if (!f) throw new Error(tell.noFlow(id.trim(), this.running));
    if (flowOver(f)) return Promise.resolve(tell.flowIsOver(f));
    return this.end(f, "model").then(() => tell.flowStopped(f));
  }
  /** By the user, in /ps or HIC. The model is told, but not woken. */
  async stopByUser(f: Flow): Promise<boolean> {
    if (flowOver(f)) return true;
    await this.end(f, "user");
    if (this.on) this.pi.sendMessage({ customType: NEWS, content: tell.flowByUser(f), display: true, details: { said: [look.flowSaid(f)], ids: [f.id] } satisfies Said }, { triggerTurn: false });
    return true;
  }
  async stopAll(): Promise<void> { if (this.running) await this.end(this.running, "closed"); }

  // ---- the tool ----

  private register(): void {
    this.pi.registerTool({
      ...tell.WORKFLOW,
      exposure: "model-only",
      renderCall: (a: Json, theme: Theme, context: unknown) => blockView(look.flowCall(titleOf(record(a).script), String(record(a).script ?? ""), record(context).expanded === true), theme, 0, false),
      renderResult: (r: Result, options: { expanded: boolean }, theme: Theme) => {
        const { line } = record(record(r.details).workflow), text = r.content[0]?.text ?? "";
        return blockView([null, ...(typeof line === "string" ? look.newsBlock([line]) : look.problem(text)), ...(options.expanded && line ? [null, ...text.split("\n").map((l) => (l ? { parts: [{ text: l, role: "dim" as const }] } : null))] : [])], theme, 0);
      },
      execute: (call: string, a: Json, signal: AbortSignal | undefined, _update: unknown, c: Caller) => this.run(call, a, signal, c),
    } as never);
  }

  private async run(call: string, a: Json, signal: AbortSignal | undefined, c: Caller): Promise<Result> {
    if (!this.on || !this.tool) throw new Error("Workflows are off.");
    const script = typeof a.script === "string" ? a.script : "", now = this.running;
    if (!script.trim()) throw new Error("script is empty: write the JavaScript into it.");
    if (script.length > SCRIPT || (JSON.stringify(a.args ?? null) ?? "").length > ARGS) throw new Error("script or args is too long. Helpers can read files: give them paths instead of contents.");
    if (now) throw new Error(tell.oneFlow(now));
    if (this.stuck) throw new Error(tell.stuckFlow(this.stuck));
    const work = this.start(call, script, a.args, c), { f } = work, stop = () => { void this.end(f, "user"); };
    signal?.addEventListener("abort", stop, { once: true });
    if (signal?.aborted) stop();
    let late: ReturnType<typeof setTimeout> | undefined;
    // One that asks for no helper within this time goes on in the background too.
    await Promise.race([work.over, work.begun, new Promise((r) => { late = setTimeout(r, GRACE); })]);
    clearTimeout(late);
    signal?.removeEventListener("abort", stop);
    if (f.state === "stopping") await work.over;
    const details = (line: string) => ({ workflow: { id: f.id, title: f.title, line } });
    if (flowOver(f)) return { content: [{ type: "text", text: tell.flowNews(f, this.shown(f)) }], details: details(look.flowSaid(f)), ...(f.state === "done" ? {} : { isError: true }) };
    // From here on somebody has to be told of its end.
    void work.over.then(() => { if (f.by === undefined && this.on) this.o.post(this.news(f)); });
    return { content: [{ type: "text", text: tell.flowWorks(f) }], details: details(look.flowLine(f)) };
  }

  private start(call: string, script: string, args: unknown, c: Caller): Work {
    const f: Flow = { id: `w${++this.count}`, title: titleOf(script), call, started: Date.now(), state: "running", parts: [], events: [], failures: [] }, stop = new AbortController();
    this.flows = [...this.flows, f].slice(-KEPT);
    let begun!: () => void;
    const first = new Promise<void>((r) => { begun = r; }), helping = new Set<Promise<unknown>>(), queue: (() => void)[] = [];
    let handed = 0;
    // Not more than can work are handed over, so that a helper outside of the workflow isn't behind all of these.
    const turn = async (signal: AbortSignal) => {
      if (handed < AT_ONCE) { handed++; return; }
      await new Promise<void>((go, no) => {
        const mine = () => { signal.removeEventListener("abort", off); go(); }, off = () => { queue.splice(queue.indexOf(mine), 1); no(new Error("stopped")); };
        queue.push(mine);
        signal.addEventListener("abort", off, { once: true });
      });
    };
    const ask = async (a: Asked, signal: AbortSignal): Promise<unknown> => {
      const part: Part = { label: oneLine(a.label, 80) || oneLine(a.prompt, 80), state: "waiting", steps: 0, ms: 0, tokens: 0 };
      f.parts.push(part);
      f.events.push({ at: Date.now(), part });
      begun();
      this.changed(f, true);
      try {
        const form = formOf(a.schema); // what's wrong with it is said at once
        await turn(signal);
        try {
          if (signal.aborted) throw new Error("stopped");
          return await this.helper(f, part, a, form, signal, c);
        } finally { const next = queue.shift(); if (next) next(); else handed--; }
      } catch (e) {
        part.error ??= oneLine(e instanceof Error ? e.message : String(e), 600);
        if (part.state !== "stopped" && part.state !== "failed") part.state = signal.aborted ? "stopped" : "failed";
        throw new Error(part.error);
      } finally { this.changed(f, true); }
    };
    const over = run(script, {
      tool: this.tool!, args, signal: stop.signal, ...(this.o.idle === undefined ? {} : { idle: this.o.idle }),
      ask: (a, signal) => { const p = ask(a, signal); helping.add(p); void p.catch(() => {}).then(() => helping.delete(p)); return p; },
      note: (n) => this.note(f, n),
      stuck: (gone) => { this.stuck = f; void gone.then(() => { if (this.stuck === f) this.stuck = undefined; }); try { this.pi.sendMessage({ customType: NEWS, content: tell.flowStuck(f), display: true, details: { said: [look.flowStuck(f)], ids: [f.id] } satisfies Said }, { triggerTurn: false }); } catch { /* pi closes */ } },
    }).catch((e): Outcome => ({ ok: false, error: oneLine(e instanceof Error ? e.message : String(e), 700), lost: 0, refused: 0 })).then(async (r) => {
      // Those that nobody waited for end too, before it's said that it's over.
      while (helping.size > 0) await Promise.allSettled(helping);
      this.over(f, r);
    });
    this.work = { f, stop, over, begun: first };
    this.changed(f, true);
    return this.work;
  }
  private over(f: Flow, r: Outcome): void {
    f.ended = Date.now();
    if (f.by !== undefined) f.state = "stopped";
    else if (r.ok) { f.state = "done"; f.result = typeof r.value === "string" ? r.value : (JSON.stringify(r.value) ?? "null"); }
    else { f.state = "failed"; f.error = r.stopped ? tell.STOPPED[r.stopped] : `${r.error}${r.line ? ` (line ${r.line} of the script)` : ""}`; }
    if (r.lost > 0 && f.state === "done") f.failures.push(tell.notAwaited(r.lost));
    if (r.refused > 0) f.failures.push(tell.refused(r.refused));
    this.changed(f, true);
  }
  private note(f: Flow, n: Note): void {
    const at = Date.now();
    if (typeof n.phase === "string" && oneLine(n.phase, 80)) { f.phase = oneLine(n.phase, 80); f.events.push({ at, phase: f.phase }); }
    if (typeof n.log === "string" && oneLine(n.log, 2000)) f.events.push({ at, log: oneLine(n.log, 2000) });
    if (typeof n.failed === "string" && f.failures.length < 200) f.failures.push(`${oneLine(n.failed, 80)}: ${oneLine(n.error, 300)}`);
    this.changed(f, false);
  }
  private changed(f: Flow, state: boolean): void { try { this.o.changed(f, state); } catch { /* only those who watch */ } }

  /** One of its helpers, from its turn to its answer. */
  private async helper(f: Flow, part: Part, a: Asked, form: Form | undefined, signal: AbortSignal, c: Caller): Promise<unknown> {
    let got: { value: Json } | undefined, rounds = 1;
    const answer = form && {
      name: "answer", label: "answer", description: tell.ANSWER_TOOL, parameters: form.schema,
      execute: async (_id: string, value: Json) => {
        const n = JSON.stringify(value).length;
        if (n > ANSWER) throw new Error(`That is too long: ${n} characters, and the most is ${ANSWER}. Call answer again with less.`);
        got = { value };
        return { content: [{ type: "text", text: "Received." }], terminate: true };
      },
    };
    const text = (v: unknown) => (typeof v === "string" && v.trim() ? v : undefined);
    const h = await this.o.agents.start({
      prompt: answer ? `${a.prompt}\n\n${tell.USE_ANSWER}` : a.prompt, call: f.call, label: part.label, workflow: f.id, agent: text(a.agent), model: text(a.model), signal,
      ...(answer ? { extra: [answer], more: () => (got || rounds++ >= ROUNDS ? undefined : tell.NO_ANSWER), given: () => got && JSON.stringify(form.whole ? got.value : got.value.answer) } : {}),
    }, c);
    part.helper = h;
    part.id = h.id;
    this.changed(f, true);
    await this.o.agents.helpers.wait(h);
    Object.assign(part, { state: h.state, steps: h.steps, ms: Math.max(0, (h.ended ?? Date.now()) - (h.started ?? h.ended ?? Date.now())), tokens: tokensOf(h) });
    // Its memory is helpers.ts' to keep or to forget.
    part.helper = undefined;
    if (h.state === "stopped") throw new Error(signal.aborted ? "stopped" : "the user stopped this helper");
    if (h.state === "failed") throw new Error(h.error ?? "it failed");
    if (form) { if (!got) { part.state = "failed"; throw new Error("it gave no answer in the form of the schema"); } return form.whole ? got.value : got.value.answer; }
    const said = h.answer ?? "";
    return said.length > ANSWER ? `${said.slice(0, ANSWER)}\n[Cut here: ${said.length - ANSWER} more characters]` : said;
  }
  /** A step of a helper: how far one of ours is. */
  helperChanged(h: Helper, state: boolean): void { const f = this.flows.find((x) => x.id === h.workflow); if (f && !isOver(h)) this.changed(f, state); }

  /** Its result as the model reads it: what is too long is in a file, for `read`. */
  private shown(f: Flow): string {
    const all = f.result ?? "";
    if (all.length <= RESULT) return all;
    let file: string | undefined;
    // (The folder's name is that of files.ts, which clears old ones.)
    try { file = join(mkdtempSync(join(tmpdir(), "hic-files-")), `${f.id}.txt`); writeFileSync(file, all, { mode: 0o600 }); } catch { file = undefined; }
    return `${all.slice(0, RESULT)}\n${tell.cutHere(all.length - RESULT, file)}`;
  }
}

/** `whole`: the schema is one of an object, as a tool needs it. Else the answer is in its field `answer`. */
interface Form { schema: Json; whole: boolean }
function formOf(schema: unknown): Form | undefined {
  if (schema === undefined || schema === null) return undefined;
  const s = record(schema), object = s.type === "object" || (s.type === undefined && s.properties !== undefined);
  if (Array.isArray(schema) || (!object && s.type === undefined && !s.enum && !s.anyOf && !s.oneOf) || JSON.stringify(s).length > 20_000) throw new Error('schema must be a JSON Schema such as { type: "object", properties: { found: { type: "boolean" } }, required: ["found"] }');
  return object ? { schema: { ...s, type: "object" }, whole: true } : { schema: { type: "object", properties: { answer: s }, required: ["answer"] }, whole: false };
}
