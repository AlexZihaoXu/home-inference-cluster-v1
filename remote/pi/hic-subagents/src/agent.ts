// The tool `agent`: helpers for pi, each a session of pi's own inside this process, with nothing in it but what it gets here. A helper
// has the main session's tools and calls each through it, as if a tool of the main session had: so whoever judges calls there, such as
// an extension with permission rules, judges these too, and a helper can do nothing that the main session can't.

import { randomUUID } from "node:crypto";
import { join } from "node:path";
import {
  createAgentSession, createBashToolDefinition, CONFIG_DIR_NAME, DefaultResourceLoader, ModelRuntime, SessionManager, SettingsManager,
  type ExtensionAPI, type ExtensionContext,
} from "@earendil-works/pi-coding-agent";
import { Kinds, type Kind } from "./agents.ts";
import { NEWS, type Post, type Said } from "../../hic-core/src/mailbox.ts";
import type { Computer } from "../../hic-core/src/computer.ts";
import { CLOCK, type Clock } from "../../hic-core/src/hub.ts";
import { Helpers, isOver, READY, type HandedHelpers, type Helper, type Mind, type Order, type Session, type Told } from "./helpers.ts";
import type { Entry } from "../../hic-core/src/items.ts";
import * as look from "./look.ts";
import { Letters } from "./message.ts";
import { oneLine } from "../../hic-core/src/protocol.ts";
import * as tell from "./tell.ts";
import { SEARCH } from "./search.ts";
import { shortFolder } from "../../hic-core/src/share.ts";
import { wholeEntries } from "../../hic-core/src/merge.ts";
import { blockView, drawnBefore, type Theme } from "../../hic-core/src/view.ts";

const NAME = "agent";
/** What a helper doesn't get: ours for the main session, those that begin other agents or run other tools, and those that ask the user. */
const NOT = new Set([NAME, "workflow", "task_stop", "monitor", "artifact", "notify", "notification_settings", "todo_write", "schedule", "run_context", "run_decide", "codemode", "tool_search", "task", "contact_supervisor"]), NEITHER = /subagent|^ask(?:_|$)|question/i;
/** It makes room in its context before that: more would take one of the engine's few large places. */
const CONTEXT = 190_000;
/** Seconds: nobody sees a command hang in a helper. */
const COMMAND = 600;
/** A message moves a helper that has worked for so long; and how often its line is drawn again. */
const SOON = 3000, EVERY = 1000;
/** So long a message may wait for a subagent to read it; then the main agent is told, once. */
const HEARD = 60_000;
/** A tool that doesn't listen when its step is ended is left behind after so long; and so long pi may take to give us its tools. */
const LEFT = 3000, TOOLS = 5000;
/** Given to our own tool by ourselves, for pi's tools: see `register`. */
const OWN = {};
/** What was at work when pi was closed. */
const CLOSED = "hic-helpers-closed";
/** What a branch is told between the conversation and its task. */
const BRANCH = "hic-branch";
/** So much a branch may add to the conversation it began with before it makes room. */
const ROOM = 100_000;
const OUR_SKILLS = new Set(["hic", "hic-knowledge", "subagents", "background-commands", "artifacts"]);

interface Box { session: string; at: number; handed: HandedHelpers; /** So many questions had a number. */ asked?: number }
const BOX = Symbol.for("hic.helpers.handover"), TOLD = Symbol.for("hic.helpers.told");
const global = globalThis as unknown as { [BOX]?: Box | undefined; [TOLD]?: boolean };

interface Asked { prompt: string; fork?: boolean; system?: string; agent?: string; model?: string; run_in_background?: boolean; id?: string; keep_ready?: boolean; interrupt?: boolean }
type Json = Record<string, any>;
type Result = { content: { type: "text"; text: string }[]; details?: unknown; isError?: boolean };
interface Outcome { isError: boolean; result: Json }
/** pi's ExtensionToolContext: what a tool can do besides. */
export type Caller = ExtensionContext & { tools: readonly Json[]; executeTool: (name: string, args: unknown, o: { signal?: AbortSignal | undefined; onUpdate?: unknown }) => Promise<Outcome> };
/** What the main session's prompt is made of. */
interface Prompt { customPrompt?: string; appendSystemPrompt?: string; toolSnippets?: Record<string, string>; toolGuidelines?: Record<string, string[]>; contextFiles?: { path: string; content: string }[]; skills?: { name: string }[] }
/** One that only the user asked for something: the model didn't, so it isn't woken for the answer. */
const forUser = (h: Helper): boolean => h.asker === "user" && !h.told?.some((t) => t.from === "model");
/** Not later than some seconds after its step was ended, whatever the tool does. */
const leaves = <T,>(p: Promise<T>, signal: AbortSignal | undefined): Promise<T> => new Promise((done, no) => {
  let late: ReturnType<typeof setTimeout> | undefined;
  const off = () => { late = setTimeout(() => no(new Error(tell.LEFT)), LEFT); late.unref?.(); };
  p.then(done, no).finally(() => { clearTimeout(late); signal?.removeEventListener("abort", off); });
  if (signal?.aborted) off(); else signal?.addEventListener("abort", off, { once: true });
});
const record = (v: unknown): Json => (v !== null && typeof v === "object" ? (v as Json) : {});

/** One that our own code asks for, such as a workflow. `label`: what the user reads instead of the task. `extra`: tools that only this one has; they run as they are, not through the main session. `more`, `given`: helpers.ts. */
export interface Wanted extends Pick<Order, "prompt" | "call" | "label" | "workflow" | "more" | "given" | "among" | "aside"> { agent?: string | undefined; model?: string | undefined; signal?: AbortSignal | undefined; extra?: readonly Json[];
  /** Who it is, in place of pi's own prompt. Or the conversation that it goes on from (`since`). */
  system?: string | undefined; fork?: readonly Json[] | undefined; /** What such a branch is told before its task, if it isn't one of the main agent's. */ branch?: string | undefined }

export interface AgentOptions {
  computer: Computer; agentDir: string;
  /** Tells pi that one is over (mailbox.ts). */
  post: (p: Post) => void;
  /** Our tools are there: so is task_stop. */
  there: () => void;
  changed: (h: Helper, state: boolean) => void;
  /** The provider that is HIC. */
  ours?: () => string | undefined;
  /** Asks pi what its prompt is made of, if no turn has said it yet. */
  ask?: () => Promise<void>;
  clock?: Clock;
}
type Model = NonNullable<ExtensionContext["model"]>;

export class AgentTool {
  readonly helpers = new Helpers();
  /** What it and the main agent write to each other (message.ts). */
  readonly letters: Letters;
  /** This pi has the tool, and it's ours. */
  on = false;
  private readonly pi: ExtensionAPI;
  private readonly o: AgentOptions;
  private readonly kinds: Kinds;
  private prompt: Prompt = {};
  private session = "";
  /** pi's tools, as one of its own gets them: for what the user asks of a subagent, where no call of ours is. */
  private caller: Caller | undefined;
  /** How to let go of those that somebody waits for. `late`: for the one that hasn't read a message; `asks`: for the one that asks pi something. */
  private readonly move = new Map<Helper, (late?: Helper, asks?: Helper) => void>();
  /** Those with a message that isn't read yet. */
  private readonly unheard = new Map<Helper, unknown>();
  private readonly clock: Clock;
  private readonly timers = new Set<ReturnType<typeof setTimeout>>();

  constructor(pi: ExtensionAPI, o: AgentOptions) {
    this.pi = pi;
    this.o = o;
    this.kinds = new Kinds({ agentDir: o.agentDir, agreed: (f, h) => o.computer.agreed(f, h), agree: (f, h) => o.computer.agree(f, h) });
    this.clock = this.helpers.clock = o.clock ?? CLOCK;
    this.letters = new Letters(pi, {
      helpers: this.helpers, post: o.post, changed: (h) => { try { o.changed(h, true); } catch { /* only those who watch */ } },
      // It couldn't read that while it waits for one of them, and that one may wait for the reply.
      asked: (h) => { for (const go of [...this.move.values()]) go(undefined, h); },
      again: (h, prompt, call, c) => this.run(call, { id: h.id, prompt, run_in_background: true }, undefined, undefined, c as Caller) as never,
    });
    this.helpers.on = this.events;
    this.helpers.most = () => o.computer.atOnce();
    // After /reload pi draws the conversation again before it says that the session has started. The tool itself has to wait for that: were it there
    // sooner than at the first start, the system prompt would name the tools in another order, and the server would read the whole conversation again.
    if (global[BOX]) { drawnBefore(pi, NAME, this.drawn); this.letters.drawnBefore(); }
  }
  private get events() {
    return {
      // Who stopped it knows. What /reload stopped is said by the package that comes after this one.
      ended: (h: Helper) => { if (h.by === undefined) { if (forUser(h)) this.note(h); else this.o.post(this.post(h)); } },
      told: (h: Helper) => this.watch(h),
      changed: (h: Helper, state: boolean) => { if (isOver(h)) { this.count(h); this.letters.over(h); } this.o.changed(h, state); },
      ends: (h: Helper, last: boolean) => this.letters.ends(h, last),
      waits: (h: Helper) => this.letters.waits(h),
    };
  }
  private post(h: Helper): Post { return { id: h.id, said: look.helperSaid(h), text: tell.helperNews(h) }; }
  /** What it did for the user stays between the two: the model reads that there was something the next time it works. */
  private note(h: Helper): void { this.quiet(h, tell.forUser(h), look.helperAsked(h)); }
  private quiet(h: Helper, content: string, said: string): void { if (this.on) this.pi.sendMessage({ customType: NEWS, content, display: true, details: { said: [said], ids: [h.id] } satisfies Said }, { triggerTurn: false }); }

  // ---- a message that isn't read ----

  private watch(h: Helper): void {
    const first = this.helpers.unread(h).find((t) => !t.late);
    if (first && !this.unheard.has(h)) this.unheard.set(h, this.clock.set(() => { this.unheard.delete(h); this.late(h); }, Math.max(0, first.at + HEARD - this.clock.now())));
  }
  /** The model decides what to do: a long build is a message that isn't read, too. */
  private late(h: Helper): void {
    const all = this.helpers.unread(h).filter((t) => !t.late);
    if (!this.on || all.length === 0) return;
    // The one that this was for was read, and these came later.
    if (all[0]!.at + HEARD > this.clock.now()) { this.watch(h); return; }
    for (const t of all) t.late = "due";
    this.o.post({
      id: h.id, said: "", text: "",
      // pi may take it only later. What was read by then needs no word, and what came since is in the same one.
      now: () => {
        const waits = this.helpers.unread(h);
        if (!waits.some((t) => t.late === "due")) return undefined;
        for (const t of waits) t.late = "said";
        return { said: look.helperLate(h), text: tell.notRead(h, waits, this.clock.now()) };
      },
    });
    // While pi waits for a subagent it couldn't read that.
    for (const go of [...this.move.values()]) go(h);
  }

  // ---- pi's events ----

  begin(c: ExtensionContext, reason: string): void {
    const box = global[BOX];
    global[BOX] = undefined;
    // Print and JSON mode end when they're done, and so do the helpers of other packages.
    if ((c.mode !== "tui" && c.mode !== "rpc") || !this.o.computer.helpers()) return;
    if (this.pi.getAllTools().some((t) => t.name === NAME && t.description !== tell.agent([]).description)) {
      if (!global[TOLD] && c.hasUI) c.ui.notify(look.plainText(look.otherAgent()), "info");
      global[TOLD] = true;
      return;
    }
    this.on = true;
    this.session = c.sessionManager.getSessionId();
    this.register(this.kinds.list(this.place(c)));
    this.letters.begin();
    if (box?.asked) this.letters.countFrom(box.asked);
    this.o.there();
    if (box?.handed.v === 1 && reason === "reload" && box.session === c.sessionManager.getSessionId()) {
      this.helpers.take(box.handed);
      for (const h of this.helpers.list()) if (h.by === "reload") { if (forUser(h)) this.note(h); else this.o.post(this.post(h)); h.by = "closed"; }
    } else this.again(c);
  }
  /** What was stopped when the session was closed is said once. */
  private again(c: ExtensionContext): void {
    let closed: tell.Closed[] = [], most = 0;
    const count = (id: unknown) => { const n = Number(/^a(\d+)$/.exec(String(id))?.[1]); if (n > most) most = n; };
    for (const e of c.sessionManager.getBranch() as unknown as Entry[]) {
      const d = record(e.message?.details ?? e.details);
      count(record(d.agent).id);
      this.letters.countIn(e);
      if (e.type === "custom" && e.customType === CLOSED) { closed = (record(e.data).helpers as typeof closed) ?? []; for (const h of closed) count(h.id); }
      if (e.type === "custom_message" && e.customType === NEWS && d.helpers) closed = [];
    }
    this.helpers.countFrom(most);
    if (closed.length > 0) this.pi.sendMessage({ customType: NEWS, content: tell.helpersClosed(closed), display: true, details: { said: look.helpersClosedLines(closed), helpers: true } satisfies Said & { helpers: true } }, { triggerTurn: false });
  }
  /** None works on without the session it belongs to. */
  async close(reason: string): Promise<void> {
    for (const t of this.timers) clearTimeout(t);
    this.timers.clear();
    this.move.clear();
    for (const t of this.unheard.values()) this.clock.clear(t);
    this.unheard.clear();
    this.caller = undefined;
    const all = this.helpers.list().filter((h) => h.ready || !isOver(h));
    if (reason !== "reload") try { if (all.length > 0) this.pi.appendEntry(CLOSED, { helpers: all.map((h) => ({ id: h.id, task: tell.taskOf(h), ...(h.ready ? { ready: true } : {}), ...(this.letters.owed(h).length > 0 ? { asked: this.letters.owed(h) } : {}) })) }); } catch { /* they're stopped all the same */ }
    await this.helpers.stopAll(reason === "reload" ? "reload" : "closed");
    if (reason === "reload" && this.on && this.session) global[BOX] = { session: this.session, at: Date.now(), handed: this.helpers.hand(), asked: this.letters.asked };
    this.letters.close();
    this.on = false;
    this.helpers.on = {};
  }
  /** What the main session is told, for its helpers. */
  prompted(options: unknown): void { this.prompt = record(options) as Prompt; }
  get knows(): boolean { return Object.keys(this.prompt).length > 0; }
  /** The user wrote something while pi works: it's read as soon as the tools are done. */
  wrote(): void { for (const h of this.move.keys()) this.later(SOON - (Date.now() - h.asked), () => this.move.get(h)?.()); }
  private later(ms: number, f: () => void): void {
    const t = setTimeout(() => { this.timers.delete(t); f(); }, Math.max(0, ms));
    t.unref?.();
    this.timers.add(t);
  }
  /** In pi's totals. */
  private count(h: Helper): void {
    const { usage, model } = h;
    delete h.usage;
    if (usage && usage.totalTokens > 0 && model) try { (this.pi as unknown as { appendUsage(r: object): void }).appendUsage({ kind: "helper", provider: model.provider, model: model.id, usage, note: h.name ?? h.id }); } catch { /* an older pi, or it's closed */ }
  }

  // ---- ending one ----

  /** By the model: undefined if this isn't a helper's id. */
  stopById(id: string): Promise<string> | undefined {
    if (!this.on || !/^\s*a-?\d+\s*$/i.test(id)) return undefined;
    const h = this.helpers.get(id);
    if (!h) throw new Error(tell.noHelper(id.trim(), this.helpers.running()));
    if (h.ready) return this.helpers.stop(h, "model").then(() => tell.notReady(h));
    if (isOver(h)) return Promise.resolve(tell.helperOver(h));
    return this.helpers.stop(h, "model").then(() => tell.helperStopped(h));
  }
  /** By the user, in /ps or HIC. The model is told, but not woken; one that it waits for tells it itself. */
  async stopByUser(h: Helper): Promise<boolean> {
    if (h.ready) { await this.helpers.stop(h, "user"); this.quiet(h, tell.notReadyByUser(h), look.helperEnded(h)); return true; }
    if (isOver(h)) return true;
    const said = h.background;
    const done = await this.helpers.stop(h, "user");
    if (done && said) this.quiet(h, tell.helperByUser(h), look.helperSaid(h));
    return done;
  }

  /** By the user, who writes to one at work: the model hears of it with the answer. One that is over goes on for them, and the answer stays there. `interrupt`: it reads it at once; without a text, what waits there. */
  tellByUser(h: Helper, text: string | undefined, from: "pi" | "hic", interrupt = false): "over" | "many" | "full" | undefined {
    const { helpers } = this;
    if (!this.on || !helpers.hears(h)) return "over";
    if (isOver(h)) {
      if (text === undefined) return "over";
      if (helpers.full) return "full";
      helpers.again(h, { prompt: text, call: h.call, from, background: true, mind: h.mind, make: async (h) => { const c = await this.ready(); if (!this.knows) await this.o.ask?.(); return (await this.recipe({ prompt: text }, h, c)).session(h); } });
      return undefined;
    }
    const no = text === undefined ? undefined : helpers.tell(h, text, from);
    if (no === undefined && interrupt) helpers.interrupt(h);
    return no;
  }
  private async ready(): Promise<Caller> {
    for (const end = Date.now() + TOOLS; !this.caller && this.on && Date.now() < end; ) await new Promise((r) => setTimeout(r, 50));
    if (!this.caller) throw new Error("pi isn't ready for it");
    return this.caller;
  }

  // ---- the tool ----

  private place(c: ExtensionContext) {
    const files = shortFolder(join(c.cwd, CONFIG_DIR_NAME, "agents"));
    return { folder: c.cwd, trusted: c.isProjectTrusted(), ...(c.hasUI ? { ask: (names: string[]) => { const q = look.askKinds(files, names); return c.ui.confirm(q.title, q.text); } } : {}) };
  }

  private readonly drawn = {
    renderCall: (a: Asked, theme: Theme, context: unknown) => blockView(look.agentCall(record(a), record(context).expanded === true), theme, 0, false),
    renderResult: (r: Result, options: { expanded: boolean }, theme: Theme) => {
      const text = r.content[0]?.text ?? "";
      let d = record(r.details).agent as look.Drawn | undefined;
      // It isn't for ever: not when the session is opened again, for example.
      if (d?.ready && !this.helpers.get(d.id)?.ready) { const { ready: _, ...was } = d; d = was; }
      return blockView([null, ...(d?.id ? look.agentResult(d, options.expanded, text) : look.problem(text))], theme, 0);
    },
  };

  private register(all: readonly Kind[]): void {
    const kinds = all.slice(0, 12).map((k) => `${k.name}: ${(k.about.length > 100 ? `${k.about.slice(0, 99)}…` : k.about).replace(/\.$/, "")}`);
    this.pi.registerTool({
      ...tell.agent(kinds),
      // Neither scripts nor helpers can call it.
      exposure: "model-only",
      ...this.drawn,
      // pi only gives its tools to a tool that is called. After /reload the user may write to one before the model has called any, so we do that ourselves, as soon as pi has it.
      prepareLoadout: (l: { registered: readonly Json[] }) => { if (!this.caller) void Promise.resolve(l.registered.find((t) => t.name === NAME)?.execute("hic-agent", OWN, undefined)).catch(() => {}); return undefined; },
      execute: async (call: string, a: Asked, signal: AbortSignal | undefined, update: ((r: Result) => void) | undefined, ctx: Caller) => {
        if (this.on) this.caller = ctx;
        return (a as unknown) === OWN ? { content: [] } : this.run(call, a, signal, update, ctx);
      },
    } as never);
  }

  private async run(call: string, a: Asked, signal: AbortSignal | undefined, update: ((r: Result) => void) | undefined, c: Caller): Promise<Result> {
    if (!this.on) throw new Error("Subagents are off.");
    if (typeof a.prompt !== "string" || !a.prompt.trim()) throw new Error("prompt is empty: write the subagent's whole task into it.");
    const { helpers } = this, before = a.id?.trim() ? helpers.get(a.id) : undefined;
    if (a.keep_ready === true && !before?.keep && helpers.kept().length >= READY) throw new Error(tell.tooManyReady(helpers.kept()));
    if (before && !isOver(before)) return this.correct(before, a);
    if (a.id?.trim() && !before?.memory) throw new Error(tell.noHelper(a.id.trim(), helpers.list().filter((h) => h.memory)));
    const make = await this.recipe(a, before, c, [], !before && a.fork === true ? this.since(call, c) : undefined);
    if (signal?.aborted) throw new Error("Aborted");
    // Another call may have asked the same one meanwhile.
    if (before && !isOver(before)) return this.correct(before, a);
    if (helpers.full) throw new Error(tell.tooManyHelpers(helpers.running().length));
    const order = { prompt: a.prompt, call, name: make.kind?.name, background: a.run_in_background === true, mind: make.mind, make: make.session, ...(typeof a.keep_ready === "boolean" ? { keep: a.keep_ready } : {}) };
    if (before) helpers.again(before, order);
    const h = before ?? helpers.start(order);
    if (order.background) return this.say(h, tell.working(h), look.helperLine(h));
    return this.wait(h, signal, update);
  }
  /** It's at work: it reads it on the way. */
  private correct(h: Helper, a: Asked): Result {
    const { helpers } = this, no = helpers.tell(h, a.prompt, "model" satisfies Told["from"]);
    if (no) throw new Error(no === "many" ? tell.unread(h) : tell.isStopping(h));
    if (typeof a.keep_ready === "boolean") helpers.keep(h, a.keep_ready);
    const cut = a.interrupt === true && helpers.interrupt(h);
    return this.say(h, tell.corrected(h, cut), look.helperTold(h, cut));
  }
  private say(h: Helper, text: string, line?: string): Result { return { content: [{ type: "text", text }], details: { agent: look.drawn(h, line) } }; }

  /** For our own code: it waits for its turn among all others. `helpers.wait` tells its end, and how it went is in `state`, `answer` and `error`; only
   * what is wrong with the order itself is thrown. `c` is what a tool gets as it's called. There is no limit here to how many may wait. */
  async start(w: Wanted, c: Caller): Promise<Helper> {
    if (!this.on) throw new Error("Subagents are off.");
    const make = await this.recipe({ prompt: w.prompt, ...(w.agent ? { agent: w.agent } : {}), ...(w.model ? { model: w.model } : {}), ...(w.system ? { system: w.system } : {}) }, undefined, c, w.extra, w.fork, w.branch);
    if (w.signal?.aborted || !this.on) throw new Error("Aborted");
    const h = this.helpers.start({ prompt: w.prompt, label: w.label, workflow: w.workflow, call: w.call, name: make.kind?.name, mind: make.mind, among: w.among, aside: w.aside, make: make.session, more: w.more, given: w.given }), stop = () => { void this.helpers.stop(h, "user"); };
    w.signal?.addEventListener("abort", stop, { once: true });
    void this.helpers.wait(h).then(() => w.signal?.removeEventListener("abort", stop));
    return h;
  }

  /** Until it's over, or the user writes something. */
  private async wait(h: Helper, signal: AbortSignal | undefined, update: ((r: Result) => void) | undefined): Promise<Result> {
    const { helpers } = this, over = helpers.wait(h).then(() => "over" as const);
    let late: Helper | undefined, asks: Helper | undefined;
    const away = new Promise<"away">((r) => { this.move.set(h, (by, who) => { if (isOver(h) || h.state === "stopping") return; late = by; asks = who; this.move.delete(h); h.background = true; r("away"); }); });
    const show = () => { try { update?.(this.say(h, "")); } catch { /* only the terminal */ } };
    const stop = () => { void helpers.stop(h, "user"); }, tick = setInterval(show, EVERY);
    tick.unref?.();
    signal?.addEventListener("abort", stop, { once: true });
    try {
      if (signal?.aborted) stop();
      show();
      // One has asked something at the same step, which would only be read after this one.
      const { unread } = this.letters;
      if (unread) this.move.get(h)?.(undefined, unread);
      if ((await Promise.race([over, away])) === "away") { this.o.changed(h, true); return this.say(h, tell.letGo(h, late, asks), look.helperMoved(h, late, asks)); }
      return { ...this.say(h, tell.result(h)), ...(h.state === "done" ? {} : { isError: true }) };
    } finally {
      clearInterval(tick);
      signal?.removeEventListener("abort", stop);
      this.move.delete(h);
    }
  }

  /** What a branch begins with: the conversation up to the answer that called. Exactly as it was sent, so the server still has it and needn't read it again. */
  since(call: string, c: ExtensionContext): readonly Json[] {
    const all = c.sessionManager.getBranch() as unknown as Json[];
    const calls = (e: Json): string[] => (e.type === "message" && e.message?.role === "assistant" && Array.isArray(e.message.content) ? e.message.content.filter((x: Json) => x?.type === "toolCall").map((x: Json) => String(x.id)) : []);
    let at = all.findLastIndex((e) => calls(e).includes(call));
    // Called by something else: before the first answer whose tools aren't all done.
    if (at < 0) { const done = new Set(all.map((e) => e.message?.role === "toolResult" && String(e.message.toolCallId))); at = all.findIndex((e, i) => i > all.length - 50 && calls(e).some((id) => !done.has(id))); }
    return wholeEntries(at < 0 ? all : all.slice(0, at));
  }

  // ---- a helper's session ----

  /** What it's made of. All that can be wrong with the call is found here, before it's in the list. */
  private async recipe(a: Asked, before: Helper | undefined, c: Caller, extra: readonly Json[] = [], fork?: readonly Json[], branch = tell.branchPrompt(this.letters.on)): Promise<{ kind?: Kind; mind: Mind; session: (h: Helper) => Promise<Session> }> {
    const system = typeof a.system === "string" && a.system.trim() ? a.system.trim() : undefined;
    if (fork && (system || a.agent?.trim())) throw new Error(tell.FORK_ALONE);
    const place = this.place(c), name = a.agent?.trim() || before?.name;
    const kind = name ? await this.kinds.find(name, place) : undefined;
    if (kind === "no") throw new Error(tell.notAgreed(name!));
    if (name && !kind) throw new Error(tell.noKind(name, this.kinds.list(place).map((k) => k.name)));
    const asked = a.model?.trim() ? this.model(a.model, c) : undefined;
    if (a.model?.trim() && !asked) throw new Error(tell.noModel(a.model, c.modelRegistry.getAvailable().map((m) => `${m.provider}/${m.id}`)));
    // A file may be from another computer, with other models.
    const had = before?.model && c.modelRegistry.find(before.model.provider, before.model.id);
    const model = asked ?? had ?? (kind?.model ? this.model(kind.model, c) : undefined) ?? c.model;
    if (!model) throw new Error("There is no model for a subagent.");
    return { ...(kind ? { kind } : {}), mind: this.mind(model, kind, c), session: (h) => this.build(h, { kind, system: system ?? h.system, fork, branch }, model, c, extra) };
  }
  private mind(m: Model, kind: Kind | undefined, c: Caller): Mind {
    const ours = m.provider === this.o.ours?.(), level = m.reasoning ? (kind?.thinking ?? c.thinkingLevel) : undefined;
    return { model: (ours && oneLine(m.name, 40)) || oneLine(m.id, 40), ...(level && level !== "off" ? { level } : {}), ...(ours ? { ours } : {}) };
  }
  /** What one will think with whose turn hasn't come; undefined: that isn't certain yet. */
  guess(w: Pick<Wanted, "agent" | "model">, c: Caller): Mind | undefined {
    try {
      const kind = w.agent?.trim() ? this.kinds.list(this.place(c)).find((k) => k.name.toLowerCase() === w.agent!.trim().toLowerCase()) : undefined;
      if (w.agent?.trim() && !kind) return undefined;
      const model = w.model?.trim() ? this.model(w.model, c) : ((kind?.model ? this.model(kind.model, c) : undefined) ?? c.model);
      return model && this.mind(model, kind, c);
    } catch { return undefined; }
  }
  private model(name: string, c: ExtensionContext) {
    const n = name.trim().toLowerCase(), all = c.modelRegistry.getAvailable();
    return all.find((m) => `${m.provider}/${m.id}`.toLowerCase() === n) ?? all.find((m) => m.id.toLowerCase() === n && m.provider === c.model?.provider) ?? all.find((m) => m.id.toLowerCase() === n) ?? all.find((m) => m.name?.toLowerCase() === n);
  }

  private async build(h: Helper, is: { kind: Kind | undefined; system: string | undefined; fork: readonly Json[] | undefined; branch: string }, model: Model, c: Caller, own: readonly Json[]): Promise<Session> {
    const messages = this.letters.toolOf(h), extra = [...messages, ...own];
    const { agentDir } = this.o, { cwd } = c, { kind, system } = is, branch = is.fork !== undefined || h.shared !== undefined;
    // A branch keeps the prompt that it began with: another one would make the server read everything again.
    const p = (h.base as Prompt | undefined) ?? this.prompt;
    if (branch) h.base = p; else if (system) h.system = system;
    // The user's settings, without what they'd load, and nothing of it is written.
    const settings = SettingsManager.inMemory({ ...record(this.pi.getSettings()), packages: [], extensions: [], skills: [], prompts: [], themes: [], cacheWarming: "off" } as never);
    const loader = new DefaultResourceLoader({
      cwd, agentDir, settingsManager: settings, noExtensions: true, noSkills: true, noPromptTemplates: true, noThemes: true, noContextFiles: true,
      // As the main session has them: what the user trusts was decided there.
      agentsFilesOverride: () => ({ agentsFiles: p.contextFiles ?? [] }),
      skillsOverride: () => ({ skills: (p.skills ?? []).filter((s) => branch || !OUR_SKILLS.has(s.name)) as never[], diagnostics: [] }),
      systemPromptOverride: () => system || p.customPrompt || undefined,
      appendSystemPromptOverride: () => [p.appendSystemPrompt, ...(branch ? [] : [h.aside ? tell.ASIDE : tell.helperPrompt(messages.length > 0), kind?.text])].filter((s): s is string => !!s),
    });
    await loader.reload();
    let memory = h.memory as SessionManager | undefined;
    if (!memory && is.fork) {
      memory = SessionManager.inMemory(cwd, undefined, [{ ...record(c.sessionManager.getHeader()), type: "session", id: randomUUID(), cwd }, ...is.fork] as never);
      memory.appendCustomMessageEntry(BRANCH, is.branch, false);
      h.shared = memory.getEntries().length;
    }
    memory ??= SessionManager.inMemory(cwd);
    const tools = [...(branch ? this.same(c, memory.getEntries() as unknown as Json[], extra) : this.tools(kind, c).filter((t) => !extra.some((x) => x.name === t.name))), ...extra.filter((x) => !branch || !this.pi.getActiveTools().includes(x.name))];
    h.memory = memory as never;
    h.model = { provider: model.provider, id: model.id };
    const { session } = await createAgentSession({
      cwd, agentDir, modelRuntime: await this.runtime(c), model: { ...model, contextWindow: Math.min(model.contextWindow, branch ? Math.max(CONTEXT, (c.getContextUsage()?.tokens ?? 0) + ROOM) : CONTEXT) }, thinkingLevel: (kind?.thinking ?? c.thinkingLevel) as never,
      tools: tools.map((t) => t.name as string), customTools: tools as never, resourceLoader: loader, sessionManager: memory, settingsManager: settings,
    });
    // pi takes the nearest level that the model has.
    if (h.mind) { const { level: _, ...mind } = h.mind, level = session.thinkingLevel as string; h.mind = { ...mind, ...(level && level !== "off" ? { level } : {}) }; }
    // Several that wait are read together.
    session.agent.steeringMode = "all";
    return { subscribe: (f) => session.subscribe(f as never), prompt: (text) => session.prompt(text, { expandPromptTemplates: false }), steer: (text, at) => session.agent.steer({ role: "user", content: [{ type: "text", text }], timestamp: at }), unsteer: () => session.agent.clearSteeringQueue(), abort: () => session.abort(), dispose: () => session.dispose() };
  }
  /** The main session's own: with its providers, ours among them, and its keys. */
  private async runtime(c: ExtensionContext): Promise<ModelRuntime> {
    const { runtime } = c.modelRegistry as unknown as { runtime?: ModelRuntime };
    if (typeof runtime?.streamSimple === "function") return runtime;
    const own = await ModelRuntime.create({ authPath: join(this.o.agentDir, "auth.json"), modelsPath: join(this.o.agentDir, "models.json") });
    for (const id of c.modelRegistry.getRegisteredProviderIds()) {
      const native = c.modelRegistry.getRegisteredNativeProvider(id), config = native ? undefined : c.modelRegistry.getRegisteredProviderConfig(id);
      if (native) own.registerNativeProvider(native); else if (config) own.registerProvider(id, config);
    }
    return own;
  }

  /** For a branch: all that the main session has, in the same words and order. Those that a helper may not use say so when it calls them, and `own` ones do what they do in it. */
  private same(c: Caller, entries: readonly Json[], own: readonly Json[] = []): Json[] {
    // As the conversation declares them: with the slightest difference pi would declare them again, and the server would read everything again.
    const said = new Map<string, Json>();
    for (const { message: m } of entries) if (m?.role === "system") for (const t of m.toolsAdded ?? []) said.set(t.name, t);
    const all = new Map((this.pi.getAllTools() as unknown as Json[]).map((t) => [t.name as string, t])), mine = new Map([...this.tools(undefined, c), ...own].map((t) => [t.name as string, t]));
    return this.pi.getActiveTools().flatMap((name) => {
      const t = all.get(name), can = mine.get(name);
      if (!t) return [];
      const { sourceInfo: _, reachesTools: __, ...is } = t, snippet = this.prompt.toolSnippets?.[name], rules = this.prompt.toolGuidelines?.[name] ?? is.promptGuidelines;
      return [{
        ...is, ...said.get(name), label: name, ...(snippet ? { promptSnippet: snippet } : {}), ...(rules ? { promptGuidelines: rules } : {}), ...(can?.prepareArguments ? { prepareArguments: can.prepareArguments } : {}), ...(can?.executionMode ? { executionMode: can.executionMode } : {}),
        execute: async (id: string, args: Json, signal: AbortSignal | undefined, onUpdate: unknown) => {
          if (!can || args?.run_in_background === true) throw new Error(tell.notInBranch(name, !can));
          return can.execute(id, args, signal, onUpdate);
        },
      }];
    });
  }

  /** Those that the main session has right now, and of these the ones in the kind's file. */
  private tools(kind: Kind | undefined, c: Caller): Json[] {
    const has = new Set(this.pi.getActiveTools()), wants = kind?.tools && new Set(kind.tools);
    const call = async (name: string, args: Json, signal: AbortSignal | undefined, onUpdate: unknown) => {
      const r = await leaves(c.executeTool(name, args, { signal, onUpdate }), signal);
      return { ...r.result, content: r.result.content ?? [], ...(r.isError ? { isError: true } : {}) };
    };
    const more = has.has("bash") && wants ? Object.values(SEARCH).filter((s) => wants.has(s.name) && !has.has(s.name)).map(({ command, ...s }) => ({
      ...s, promptSnippet: s.description.split(". ")[0], execute: (_id: string, args: Json, signal: AbortSignal | undefined, onUpdate: unknown) => call("bash", { command: command(args), timeout: COMMAND }, signal, onUpdate),
    })) : [];
    return [...more, ...c.tools.filter((t) => has.has(t.name) && !NOT.has(t.name) && !NEITHER.test(t.name) && (!wants || wants.has(t.name))).map((t) => {
      const name = t.name as string, shell = name === "bash" || name === "powershell", ours = name === "bash" && record(t.parameters?.properties).run_in_background !== undefined;
      const is = ours ? (createBashToolDefinition(c.cwd) as unknown as Json) : t, snippet = this.prompt.toolSnippets?.[name], rules = this.prompt.toolGuidelines?.[name];
      return {
        name, label: t.label ?? name, description: `${is.description}${shell ? ` It's ended after ${COMMAND / 60} minutes, unless timeout says otherwise. Never start a server or anything else that doesn't end.` : ""}`,
        parameters: is.parameters, ...(t.prepareArguments ? { prepareArguments: t.prepareArguments } : {}), ...(t.executionMode ? { executionMode: t.executionMode } : {}), ...(snippet ? { promptSnippet: snippet } : {}), ...(rules ? { promptGuidelines: rules } : {}),
        execute: (_id: string, args: Json, signal: AbortSignal | undefined, onUpdate: unknown) => call(name, shell && args.timeout === undefined ? { ...args, timeout: COMMAND } : args, signal, onUpdate),
      };
    })];
  }
}
