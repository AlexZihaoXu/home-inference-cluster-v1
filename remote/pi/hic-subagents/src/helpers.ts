// Helpers: other agents, each with a context of its own, at work on one task inside this pi. Which there are, whose turn it is, how far
// each is, and ending one. What a session is made of is agent.ts' business, what is said about them tell.ts'.

import { AT_ONCE } from "../../hic-core/src/computer.ts";
import { CLOCK, type Clock } from "../../hic-core/src/hub.ts";
import { Mapping, stepOf, textOf, type Entry, type Message } from "../../hic-core/src/items.ts";
import { oneLine, type Item, type ItemOf, type ToolKind } from "../../hic-core/src/protocol.ts";
import { goOn, signed, unsigned } from "./from.ts";

/** Those that work or wait, at most; and those that are over and can still be asked. Of runs of jobs and monitors fewer: nobody asks those again. */
const MOST = 20, OVER = 20, ASIDE = 5;
/** So many can stay ready for messages after their answer. */
export const READY = 8;
/** The last steps, for the terminal. */
const TRAIL = 8;
/** Whoever doesn't hear that it's over is left behind after so long. */
const PATIENCE = 3000;
/** So many messages may wait until a helper reads them. */
const UNREAD = 10;

export type HelperState = "waiting" | "running" | "stopping" | "done" | "failed" | "stopped";
/** Who ended it: the user, the model, or pi, as it closed or loaded its packages again. */
export type By = "user" | "model" | "closed" | "reload";
export interface Usage { input: number; output: number; cacheRead: number; cacheWrite: number; totalTokens: number; cost: { input: number; output: number; cacheRead: number; cacheWrite: number; total: number } }

/** What this needs of pi's SessionManager. It's kept in memory only. */
export interface Memory { getEntries(): unknown[] }
/** A message to one. `from`: the user, in /ps ("pi") or in HIC, the model that gave it its task, another helper (`by`), or ourselves ("notice"). `asks`: the question that this is, which needs a reply; `re`: the
 * one of its own that this answers (message.ts). `late`: it waited too long, and the main agent is about to be told, or was. */
export interface Told { text: string; from: "pi" | "hic" | "model" | "helper" | "notice"; by?: string; asks?: string; re?: { id: string; text: string }; at: number; late?: "due" | "said" }
export const byUser = (t: Pick<Told, "from">): boolean => t.from === "pi" || t.from === "hic";
/** What thinks in one: its model by the name that people know it by, and how much it thinks. `ours`: it's one of HIC's. */
export interface Mind { model: string; level?: string; ours?: true }
/** And of pi's AgentSession. */
export interface Session {
  subscribe(f: (e: never) => void): () => void;
  prompt(text: string): Promise<void>;
  /** It's read after the step that it's at. `at`: its time, which no other message has, as items are told apart by it. */
  steer(text: string, at: number): void;
  /** Forgets those that weren't read. */
  unsteer(): void;
  abort(): Promise<void>;
  dispose(): void;
}

export interface Helper {
  /** "a1" */
  id: string;
  /** Which kind, from an agent file. */
  name?: string;
  /** What it was asked last, and in short, if whoever asked said so. */
  prompt: string; label?: string;
  /** Since then; and what of it it never read, once it's over. */
  told?: Told[]; unread?: Told[];
  state: HelperState;
  /** When it was asked, when its turn came, when it was over; and how long it worked before that. */
  asked: number; started?: number; ended?: number; before: number;
  steps: number;
  /** Those that weren't messages to other agents. */
  works?: number;
  /** It has done what it can and waits for a reply, from these ("main" or an id): it uses no place meanwhile. `woken`: it got one, or something else to read, and waits for its turn. */
  awaits?: string[]; woken?: true;
  /** All it has read and written: before its context was summarized, and since. */
  read: { before: number; now: number };
  now?: Step;
  trail: { name: string; what: string; failed?: true }[];
  /** Nobody waits for it: pi is told when it's over. */
  background?: true;
  /** It's to stay ready for messages after its answer; and it is, now. Its state is `done` then: it uses no place, and isn't pushed out by those that end later. */
  keep?: true; ready?: true;
  /** What it does was asked by the user, and not by the model: so is its answer for them. */
  asker?: "user";
  /** Messages of the user from HIC, by their time: its memory only has that they're the user's. */
  hic?: number[];
  /** Since when it has been at what it does now; and it summarizes what it knows to make room. */
  since?: number; room?: true;
  /** The last line that its step has printed, and when. */
  printed?: { line: string; at: number };
  /** pi's id of the call that asked it, and the workflow that did (workflow.ts). */
  call: string; workflow?: string;
  /** A run of a job or a monitor (beside.ts). */
  aside?: true;
  by?: By;
  /** Its last message, or what it wrote last if it didn't get that far. */
  answer?: string; error?: string;
  /** What its model has used since it was asked last. */
  usage?: Usage; model?: { provider: string; id: string };
  /** Known from the beginning, also while it waits; and how fast it writes, in tokens a second, on average since it was asked last: only of our own models. */
  mind?: Mind; speed?: number | undefined;
  /** What its model writes right now: it thinks, or it's text, or a call that isn't whole yet. */
  writes?: Writes;
  /** So many may work at once for it to begin, if its workflow has a number of its own. */
  among?: number;
  memory?: Memory;
  /** What it began with, for when it's asked again: the system prompt that it was given, and of a branch what the main session's was made of. */
  system?: string; base?: unknown;
  /** A branch: so many entries of its memory are the conversation that it began with, and not its own. */
  shared?: number;
}

export interface Order {
  prompt: string; call: string; name?: string | undefined; label?: string | undefined; workflow?: string | undefined; aside?: true | undefined; background?: boolean; mind?: Mind | undefined; among?: number | undefined; make: (h: Helper) => Promise<Session>;
  /** Who asks one again, if that isn't the model; and whether it stays ready. */
  from?: Told["from"] | undefined; keep?: boolean | undefined;
  /** Each time it has said all that it wanted to: what it's told then, without a new turn in the queue. Undefined: it's over. */
  more?: (() => string | undefined) | undefined;
  /** What it gave in another way than with its last words: that is its answer then. */
  given?: (() => string | undefined) | undefined;
}
export interface HelperEvents {
  /** One that nobody waits for is over. */
  ended?: (h: Helper) => void;
  /** It got a message that it hasn't read. */
  told?: (h: Helper) => void;
  /** `state`: one began, or is over; without it only its steps are different. */
  changed?: (h: Helper, state: boolean) => void;
  /** It has said all that it wanted to. `last`: nothing else would keep it. It may be told something then, and reads that. True: it waits until it's told something. */
  ends?: (h: Helper, last: boolean) => boolean;
  /** Its calls that wait for a reply, by pi's id. */
  waits?: (h: Helper) => string[];
}
/** What goes over /reload: those that are over, as data. */
export interface HandedHelpers { v: 1; helpers: Helper[]; count: number }

interface Run {
  make: Order["make"]; more?: Order["more"]; given?: Order["given"]; session?: Session | undefined; done: () => void; over: Promise<void>;
  /** The answer that is being written, and the calls that run. */
  current?: Message | undefined; calls: Map<string, Helper["now"] & object>;
  /** Of its memory, the entries from before. */
  from: number;
  /** What it was asked, until it reads it. `again`: that's a message to one that was over. */
  task?: Told | undefined; again: boolean;
  /** What else it hasn't read yet. */
  unread: Told[];
  /** pi is at work in it: before that, nothing can be ended, and what is told now is read with what it begins with. */
  on: boolean;
  /** Its step is being ended, for those that wait. */
  cut: boolean;
  pace: Pace;
  /** It waits for a reply: this lets it go on. */
  back?: (() => void) | undefined;
  /** Its answer, if it was reminded of something after it: it needn't write that again. */
  kept?: string | undefined;
}

export interface Step { name: string; tool: ToolKind; what: string }
export type Writes = Step | "text" | "thoughts";
const record = (v: unknown): Record<string, unknown> => (v !== null && typeof v === "object" ? (v as Record<string, unknown>) : {});
export const isOver = (h: Pick<Helper, "state">): boolean => h.state === "done" || h.state === "failed" || h.state === "stopped";
export const workedFor = (h: Helper, now = Date.now()): number => h.before + (h.started === undefined ? 0 : (h.ended ?? now) - h.started);
/** The end of what the model has written so far says what it's at. Of a command only that it is one: half of it says nothing. */
export function writesNow(m: Message): Writes {
  const b = record(Array.isArray(m.content) ? m.content.at(-1) : undefined);
  if (b.type === "text") return typeof b.text === "string" && b.text.trim() ? "text" : "thoughts";
  if (b.type !== "toolCall" || typeof b.name !== "string" || !b.name) return "thoughts";
  const { tool, what } = stepOf(b.name, b.arguments);
  return { name: oneLine(b.name, 60), tool, what: tool === "run" ? "" : what };
}
/** The same for those who only want to know what it does: nothing while it thinks, true for text. */
export const drafts = (h: Helper): Exclude<Writes, string> | true | undefined => (h.state !== "running" || h.now || !h.writes || h.writes === "thoughts" ? undefined : h.writes === "text" ? true : h.writes);
/** Tokens a second, on average: while it writes, and once it's over. Beside a command that runs, or while it waits, it would say what isn't so. */
export const paceOf = (h: Helper): number | undefined => (isOver(h) || (h.state === "running" && h.writes && Date.now() - (wrote.get(h) ?? Infinity) < QUIET) ? h.speed : undefined);
/** When the last piece of an answer came. None for so long: HIC is away, and nothing is written (outage.ts). */
const wrote = new WeakMap<Helper, number>(), QUIET = 5000;
export const tokensOf = (h: Helper): number => h.read.before + h.read.now;
const why = (e: unknown): string => oneLine(e instanceof Error ? e.message : String(e), 600) || "no reason was given";

/** How fast a model writes: only the time from the first piece of an answer to its last counts, not the wait before it. */
export class Pace {
  private tokens = 0;
  private ms = 0;
  private chars = 0;
  private since: number | undefined;
  private looked = 0;
  /** A piece of an answer came. How much was written is an estimate until its end, from what the characters of the ones before came to. */
  piece(m: Message, now = Date.now()): number | undefined {
    if (this.since === undefined) { this.since = this.looked = now; return undefined; }
    if (now - this.looked < 500) return undefined;
    this.looked = now;
    return this.of(this.tokens + lengthOf(m) / (this.tokens > 0 ? this.chars / this.tokens : 4), this.ms + now - this.since);
  }
  /** What was written is written anew: the time that HIC was away doesn't count. */
  anew(): void { this.since = undefined; }
  end(m: Message, tokens: number, now = Date.now()): number | undefined {
    const ms = this.since === undefined ? 0 : now - this.since;
    this.since = undefined;
    // One that came all at once says nothing.
    if (ms >= 200 && tokens > 0) { this.tokens += tokens; this.ms += ms; this.chars += lengthOf(m); }
    return this.of(this.tokens, this.ms);
  }
  private of(tokens: number, ms: number): number | undefined { const n = ms < 1000 ? 0 : Math.round((tokens / ms) * 1000); return n > 0 ? n : undefined; }
}
const lengthOf = (m: Message): number => (Array.isArray(m.content) ? (m.content as { type?: string; text?: string; thinking?: string; arguments?: unknown }[]).reduce((n, c) => n + (c.type === "toolCall" ? JSON.stringify(c.arguments ?? "").length : (c.text ?? c.thinking ?? "").length), 0) : 0);

function add(a: Usage | undefined, b: Usage): Usage {
  const n = (x: number | undefined) => x ?? 0, c = b.cost;
  return {
    input: n(a?.input) + n(b.input), output: n(a?.output) + n(b.output), cacheRead: n(a?.cacheRead) + n(b.cacheRead), cacheWrite: n(a?.cacheWrite) + n(b.cacheWrite), totalTokens: n(a?.totalTokens) + n(b.totalTokens),
    cost: { input: n(a?.cost.input) + n(c?.input), output: n(a?.cost.output) + n(c?.output), cacheRead: n(a?.cost.cacheRead) + n(c?.cacheRead), cacheWrite: n(a?.cost.cacheWrite) + n(c?.cacheWrite), total: n(a?.cost.total) + n(c?.total) },
  };
}

export class Helpers {
  on: HelperEvents = {};
  /** For the times of messages. */
  clock: Clock = CLOCK;
  /** How many work at once, asked each time. */
  most: () => number = () => AT_ONCE;
  private readonly all = new Map<Helper, Run | undefined>();
  private count = 0;

  /** The newest last. */
  list(): Helper[] { return [...this.all.keys()]; }
  /** Those that work or wait for their turn. */
  running(): Helper[] { return this.list().filter((h) => !isOver(h)); }
  get(id: unknown): Helper | undefined { const n = /^\s*a-?(\d+)\s*$/i.exec(String(id))?.[1]; return n ? this.list().find((h) => h.id === `a${Number(n)}`) : undefined; }
  /** So that a session that is opened again has no number twice. */
  countFrom(n: number): void { this.count = Math.max(this.count, n); }
  /** Those that stay ready, or will. */
  kept(): Helper[] { return this.list().filter((h) => h.ready || (h.keep && !isOver(h))); }
  /** It can be told something, now or later: not one that nobody asks again, or that is about to end. */
  hears(h: Helper): boolean { return !h.aside && h.state !== "stopping" && (!isOver(h) || (!h.workflow && h.memory !== undefined && this.all.has(h))); }
  /** What it was told and hasn't read, the oldest first. */
  unread(h: Helper): Told[] { const run = this.all.get(h); return run && h.state !== "stopping" ? this.left(h, run) : []; }
  /** (Its task itself is no message.) */
  private left(h: Helper, run: Run): Told[] { return [...(run.task && (run.again || h.told?.includes(run.task)) ? [run.task] : []), ...run.unread]; }
  get full(): boolean { return this.running().length >= MOST; }

  start(o: Order): Helper {
    const h: Helper = { id: `a${++this.count}`, ...(o.name ? { name: o.name } : {}), ...(o.label ? { label: o.label } : {}), ...(o.workflow ? { workflow: o.workflow } : {}), ...(o.aside ? { aside: o.aside } : {}), prompt: o.prompt, state: "waiting", asked: Date.now(), before: 0, steps: 0, read: { before: 0, now: 0 }, trail: [], call: o.call, ...(o.background ? { background: true as const } : {}), ...(o.mind ? { mind: o.mind } : {}), ...(o.among ? { among: o.among } : {}), ...(o.keep ? { keep: true as const } : {}) };
    this.order(h, o, false);
    return h;
  }
  /** It still knows what it did, and goes on from there. */
  again(h: Helper, o: Order): void {
    h.before = workedFor(h);
    for (const k of ["started", "ended", "by", "answer", "error", "usage", "now", "background", "told", "unread", "speed", "ready", "asker", "writes", "since", "room", "printed", "awaits", "woken"] as const) delete h[k];
    // What the user asks of it doesn't change what it's known by.
    if (o.from && o.from !== "model") { h.label ??= oneLine(h.prompt, 200); h.asker = "user"; }
    if (o.keep !== undefined) this.keep(h, o.keep);
    Object.assign(h, { prompt: o.prompt, call: o.call, state: "waiting", asked: Date.now(), ...(o.background ? { background: true } : {}), ...(o.mind ? { mind: o.mind } : {}) });
    this.all.delete(h); // the newest is the last
    this.order(h, o, true);
  }
  keep(h: Helper, on: boolean): void { if (on && !h.aside && !h.workflow) h.keep = true; else delete h.keep; }
  private order(h: Helper, o: Order, again: boolean): void {
    let done!: () => void;
    const over = new Promise<void>((r) => { done = r; });
    this.all.set(h, { make: o.make, more: o.more, given: o.given, done, over, calls: new Map(), task: { text: o.prompt, from: o.from ?? "model", at: this.clock.now() }, again, unread: [], on: false, cut: false, pace: new Pace(), from: h.memory?.getEntries().length ?? 0 });
    this.next();
    if (h.state === "waiting") this.changed(h, true);
    if (again) this.heard(h);
  }
  private heard(h: Helper): void { try { this.on.told?.(h); } catch { /* it reads it all the same */ } }
  /** When it's over. */
  wait(h: Helper): Promise<void> { return this.all.get(h)?.over ?? Promise.resolve(); }

  private changed(h: Helper, state: boolean): void { try { this.on.changed?.(h, state); } catch { /* only those who watch */ } }
  /** Those whose turn has come begin. Also for when more may work than before. */
  next(): void {
    const most = this.most();
    let busy = this.list().filter((h) => h.state === "running" || (h.state === "stopping" && h.started !== undefined)).length;
    for (const [h, run] of this.all) if (h.state === "waiting" && !h.awaits && run && busy < Math.max(most, h.among ?? 0)) {
      const { back } = run;
      busy++;
      h.state = "running";
      h.started = Date.now();
      delete h.woken;
      run.back = undefined;
      this.changed(h, true);
      if (back) back(); else void this.work(h, run);
    }
  }

  /** Never rejects: an error in a helper is its result. */
  private async work(h: Helper, run: Run): Promise<void> {
    let error: string | undefined, off: (() => void) | undefined;
    try {
      run.session = await run.make(h);
      run.from = Math.max(run.from, h.shared ?? 0);
      if (h.state === "running") {
        off = run.session.subscribe(((e: Event) => { try { this.hear(h, run, e); } catch { /* it works on; only what is seen of it is less */ } }) as never);
        // With its task, those from before its turn came.
        for (let next: Told[] = [run.task!, ...run.unread], cut = false; ; ) {
          await this.say(h, run, next, cut);
          run.on = false;
          if (h.state !== "running") break;
          const ended = run.cut, last = this.last(h)?.stopReason;
          run.cut = false;
          if (!ended && !this.well(h)) break;
          // Whether something was cut off: it may just have finished.
          cut = ended && last !== "stop" && last !== "length";
          next = [...run.unread];
          if (next.length > 0 || cut) continue;
          // What it still asks others comes first. (Not if it gave its answer: then it needs nothing any more.)
          if (run.given?.() === undefined) {
            const waits = this.ends(h, false);
            if (waits && run.unread.length === 0) { await this.park(h, run); if (!this.works(h)) break; }
            next = [...run.unread];
            if (next.length > 0 || waits) continue;
          }
          const more = run.more?.();
          if (more !== undefined) { next = [{ text: more, from: "model", at: 0 }]; continue; }
          this.ends(h, true);
          next = [...run.unread];
          if (next.length === 0) break;
          run.kept ??= textOf(this.last(h)?.content).trim() || undefined;
        }
      }
    } catch (e) { error = why(e); }
    try { off?.(); } catch { /* it's over anyway */ }
    this.over(h, run, error);
  }

  /** What it has to be told before it ends, and whether it waits for a reply. A mistake in there must not cost it its work. */
  private ends(h: Helper, last: boolean): boolean { try { return this.on.ends?.(h, last) === true; } catch { return false; } }
  private works(h: Helper): boolean { return h.state === "running"; }
  /** Until it's told something, or ended. Others work in its place, and when it has something to read it waits for its turn like them. */
  private async park(h: Helper, run: Run): Promise<void> {
    const back = new Promise<void>((r) => { run.back = r; });
    h.before = workedFor(h);
    delete h.started;
    delete h.since;
    h.state = "waiting";
    h.awaits ??= [];
    this.changed(h, true);
    this.next();
    await back;
  }

  /** Each is a message of its own, with who wrote it. All of them are read at once: those behind the first wait in pi, which takes them as it begins. None: only that it goes on. */
  private async say(h: Helper, run: Run, all: readonly Told[], cut: boolean): Promise<void> {
    const [first, ...rest] = all, session = run.session!;
    // What comes from somebody may change what it answered.
    if (all.some((t) => t.from !== "notice")) run.kept = undefined;
    session.unsteer();
    for (const t of rest) this.steer(h, run, t);
    run.task = first;
    run.unread = run.unread.filter((t) => t !== first);
    h.since = this.clock.now();
    await session.prompt(!first ? goOn() : h.aside ? first.text : signed(first, cut));
    run.task = undefined;
  }
  private steer(h: Helper, run: Run, t: Told): void { run.session?.steer(h.aside ? t.text : signed(t), t.at); }

  private last(h: Helper): Message | undefined { return (h.memory?.getEntries().slice(h.shared ?? 0) as Entry[] | undefined)?.findLast((e) => e.type === "message" && e.message?.role === "assistant")?.message; }
  /** Its model has just answered, and not with an error. */
  private well(h: Helper): boolean {
    const last = this.last(h);
    return last !== undefined && last.stopReason !== "error" && last.stopReason !== "aborted";
  }

  private over(h: Helper, run: Run, error?: string): void {
    if (isOver(h) || this.all.get(h) !== run) return;
    try { run.session?.dispose(); } catch { /* nothing runs in it any more */ }
    const sum = this.sum(h, run), { last } = sum, given = run.given?.(), kept = given === undefined ? run.kept : undefined, now = last && textOf(last.content).trim(), text = given ?? (kept || now), words = given ?? (kept ? [kept, now !== kept && now].filter(Boolean).join("\n\n") : sum.words);
    if (last?.stopReason === "error") error ??= oneLine(last.errorMessage, 600) || "the model's answer failed";
    h.ended = Date.now();
    const unread = this.left(h, run);
    if (unread.length > 0) h.unread = unread;
    for (const k of ["now", "since", "room", "printed", "awaits", "woken"] as const) delete h[k];
    if (words) h.answer = `${words}${last?.stopReason === "length" ? "\n[Its answer ends here, as it was longer than its model can write]" : ""}`;
    if (h.state === "stopping") h.state = "stopped";
    else if (error === undefined && text && last?.stopReason !== "aborted") h.state = "done";
    else { h.state = "failed"; h.error = error ?? (last?.stopReason === "aborted" ? "it was interrupted" : "it ended without an answer"); }
    if (h.state === "done" && h.keep && this.list().filter((x) => x.ready).length < READY) h.ready = true;
    // (After /reload it can go on, and then it stays ready again.)
    if (h.state === "stopped" && h.by !== "reload") delete h.keep;
    this.all.set(h, undefined);
    // Those of a workflow, or of a job or a monitor, are many, and nobody is told their ids: they mustn't take the place of the others.
    const old = this.list().filter((x) => isOver(x) && !x.ready && !x.workflow === !h.workflow && !x.aside === !h.aside);
    for (const x of old.slice(0, h.aside ? -ASIDE : -OVER)) this.all.delete(x);
    run.back?.();
    run.done();
    this.changed(h, true);
    try { if (h.background) this.on.ended?.(h); } catch { /* pi closes */ }
    this.next();
  }
  /** What was used, its last message, and the last words it wrote. */
  private sum(h: Helper, run: Run): { last?: Message | undefined; words: string } {
    let last: Message | undefined, words = "";
    for (const e of (h.memory?.getEntries() ?? []).slice(run.from) as (Entry & { usage?: Usage })[]) {
      const m = e.type === "message" ? (e.message as (Message & { usage?: Usage }) | undefined) : undefined, used = m?.role === "assistant" ? m.usage : e.type === "compaction" ? e.usage : undefined;
      if (used) h.usage = add(h.usage, used);
      if (m?.role === "assistant") { last = m; words = textOf(m.content).trim() || words; }
    }
    return { last, words };
  }

  /** Tells one that works, or waits for its turn, something more; it goes on with its task. Otherwise why not. `more`: of a message from another agent. `late`: nobody has to be told if it doesn't read it. */
  tell(h: Helper, text: string, from: Told["from"], more: Pick<Told, "by" | "asks" | "re" | "late"> = {}): "over" | "many" | undefined {
    const run = this.all.get(h);
    if (!run || isOver(h) || h.state === "stopping") return "over";
    // Replies and notices are few, and somebody waits for them.
    if (run.unread.length >= UNREAD && !more.re && from !== "notice") return "many";
    const told: Told = { text, from, ...more, at: Math.max(this.clock.now(), (h.told?.at(-1)?.at ?? 0) + 1) };
    if (from === "hic") h.hic = [...(h.hic ?? []), told.at];
    run.unread.push(told);
    h.told = [...(h.told ?? []), told];
    // Until its session is there, and while its step is being ended, it's only kept here.
    if (!run.cut) this.steer(h, run, told);
    if (h.awaits) { delete h.awaits; h.woken = true; this.changed(h, true); this.next(); } else this.changed(h, false);
    this.heard(h);
    return undefined;
  }
  /** Ends the step that one is at, so that it reads at once what waits: a command is killed, half an answer is dropped. It keeps all that it knows. False: there was nothing to end, and it
   * reads it at the next moment anyway, as it hasn't begun, makes room (which would only begin again) or is being interrupted already. */
  interrupt(h: Helper): boolean {
    const run = this.all.get(h);
    if (!run?.session || h.state !== "running" || !run.on || run.cut || h.room || run.unread.length === 0) return false;
    run.cut = true;
    // pi would still give it what waits, as the last thing before it stops.
    try { run.session.unsteer(); void run.session.abort().catch(() => {}); } catch { /* it reads it after its step */ }
    return true;
  }

  // ---- what it does ----

  private hear(h: Helper, run: Run, e: Event): void {
    switch (e.type) {
      case "agent_start": run.on = true; break;
      case "compaction_start": h.room = true; h.since = this.clock.now(); this.changed(h, false); break;
      case "compaction_end": delete h.room; h.since = this.clock.now(); this.changed(h, false); break;
      case "message_start": if (e.message?.role === "user") { this.reads(h, run, e.message); break; }
      // falls through
      case "message_update": if (e.message?.role === "assistant") { run.current = e.message; if (e.type === "message_update") { h.writes = writesNow(e.message); wrote.set(h, Date.now()); if (e.assistantMessageEvent?.contentIndex === 0 && e.assistantMessageEvent.type.endsWith("_start")) run.pace.anew(); if (h.mind?.ours) h.speed = run.pace.piece(e.message) ?? h.speed; } this.changed(h, false); } break;
      case "message_end": {
        if (e.message?.role === "assistant") {
          run.current = undefined;
          delete h.writes;
          const { usage } = e.message as Message & { usage?: Usage }, all = usage?.totalTokens ?? 0;
          if (h.mind?.ours) h.speed = run.pace.end(e.message, usage?.output ?? 0) ?? h.speed;
          if (all > 0) { if (all < h.read.now) h.read.before += h.read.now; h.read.now = all; }
        }
        this.changed(h, false);
        break;
      }
      case "tool_execution_start": {
        const step = { name: oneLine(e.toolName, 60), ...stepOf(String(e.toolName), e.args) };
        run.calls.set(String(e.toolCallId), step);
        h.since = this.clock.now();
        delete h.printed;
        h.steps++;
        if (e.toolName !== "message") h.works = (h.works ?? 0) + 1;
        h.now = step;
        h.trail = [...h.trail, { name: step.name, what: step.what }].slice(-TRAIL);
        this.changed(h, false);
        break;
      }
      case "tool_execution_update": {
        const line = oneLine(textOf(e.partialResult?.content).trimEnd().split(/[\n\r]/).at(-1), 200);
        if (line && line !== h.printed?.line) h.printed = { line, at: this.clock.now() };
        break;
      }
      case "tool_execution_end": {
        const step = run.calls.get(String(e.toolCallId)), seen = e.isError ? h.trail.findLast((t) => t.name === step?.name && t.what === step?.what) : undefined;
        if (seen) seen.failed = true;
        run.calls.delete(String(e.toolCallId));
        const other = [...run.calls.values()].at(-1);
        if (other) h.now = other; else { delete h.now; h.since = this.clock.now(); }
        delete h.printed;
        this.changed(h, false);
      }
    }
  }

  /** Those that waited have times of their own. The other one is what it began with, whose time pi sets. */
  private reads(h: Helper, run: Run, m: Message): void {
    const i = run.unread.findIndex((t) => t.at === m.timestamp);
    if (i >= 0) run.unread.splice(i, 1);
    else if (run.task) { if (run.task.from === "hic") h.hic = [...(h.hic ?? []), m.timestamp ?? 0]; run.task = undefined; }
    this.changed(h, false);
  }

  /** All of it as a page or /ps shows it, the oldest first. */
  items(h: Helper): Item[] {
    const run = this.all.get(h), map = new Mapping(), place = new Map<string, number>(), out: Item[] = [];
    const put = (items: Item[]) => { for (const i of items) { const at = place.get(i.id); if (at === undefined) { place.set(i.id, out.length); out.push(i); } else out[at] = i; } };
    for (const e of (h.memory?.getEntries().slice(h.shared ?? 0) ?? []) as Entry[]) put(map.entry(e));
    if (run?.current) put(map.message(run.current));
    // Who wrote each stands in it, and is shown beside it.
    const said = (t: Told): ItemOf<"user"> => ({ kind: "user", id: `w${t.at}`, at: t.at, text: t.text, images: 0, from: t.from === "hic" ? "hic" : "pi", ...(byUser(t) ? {} : { by: "agent" }), ...(t.by ? { who: t.by } : {}), ...(t.asks ? { asks: true } : {}) });
    const asks = new Set((this.on.waits?.(h) ?? []).map((c) => map.idOf(c)));
    const items = out.flatMap((i): Item[] => {
      if (i.kind === "tool" && asks.has(i.id)) return [{ ...i, waits: true }];
      if (i.kind !== "user") return [i];
      const { text, by, notice, ...is } = h.aside ? { text: i.text, by: "agent" as const, notice: undefined } : unsigned(i.text);
      if (notice) return [{ kind: "note", id: i.id, at: i.at, sort: "other", text: oneLine(text.split("\n")[0], 300) }];
      return by ? [{ ...i, text, from: h.hic?.includes(i.at) ? "hic" : "pi", ...(by === "agent" ? { by } : {}), ...is }] : [];
    });
    // It waits, or has only begun.
    if (run?.task) items.push({ ...said(run.task), id: `u${h.asked}.new`, ...(run.again && h.state === "waiting" ? { waits: true } : {}) });
    items.push(...(run?.unread ?? h.unread ?? []).filter((t) => t.from !== "notice").map((t): Item => ({ ...said(t), waits: true })));
    return run ? items : items.map((i) => (i.kind === "tool" && i.state === "running" ? { ...i, state: "error" as const } : i));
  }

  // ---- its end ----

  async stop(h: Helper, by: By): Promise<boolean> {
    const run = this.all.get(h);
    // It did its work, and goes to the others that did.
    if (h.ready) { delete h.ready; delete h.keep; this.changed(h, true); }
    if (isOver(h) || !run) return true;
    h.by ??= by;
    const waits = h.state === "waiting";
    h.state = "stopping";
    if (waits) { this.over(h, run); return true; }
    this.changed(h, true);
    // pi would still give it what waits, and nothing would come of that.
    try { run.session?.unsteer(); void run.session?.abort().catch(() => {}); } catch { /* it's left behind below */ }
    let late: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([run.over, new Promise((r) => { late = setTimeout(r, PATIENCE); })]);
    clearTimeout(late);
    // A tool that doesn't listen: nothing of what it brings goes anywhere any more.
    this.over(h, run);
    return true;
  }
  async stopAll(by: By): Promise<void> {
    // Those that wait go first, or each would get its turn.
    await Promise.all(this.running().reverse().sort((a, b) => Number(a.state !== "waiting") - Number(b.state !== "waiting")).map((h) => this.stop(h, by)));
  }

  /** For the package that is loaded next. */
  hand(): HandedHelpers { const helpers = this.list().filter(isOver); this.on = {}; return { v: 1, helpers, count: this.count }; }
  take(h: HandedHelpers): void { this.count = h.count; for (const x of h.helpers) this.all.set(x, undefined); }
}

interface Event { type: string; message?: Message; toolCallId?: unknown; toolName?: unknown; args?: unknown; isError?: boolean; assistantMessageEvent?: { type: string; contentIndex?: number }; partialResult?: { content?: { text?: string }[] } }
