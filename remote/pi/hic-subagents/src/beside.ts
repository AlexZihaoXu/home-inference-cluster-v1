// Runs beside the conversation, for scheduled jobs and monitors: a helper, a branch of the conversation or a new agent, that decides itself at its end what of
// it goes back. The two tools it ends with, the rule between them, and that only one works at a time. What a run is about is up to whoever asks for it.

import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { CLOCK, type Aside, type Beside as Offered, type Ran } from "../../hic-core/src/hub.ts";
import { fits, MOST, roomIn, stepsOf, tokensIn } from "../../hic-core/src/merge.ts";
import { oneLine } from "../../hic-core/src/protocol.ts";
import { drawSteps } from "../../hic-core/src/view.ts";
import type { AgentTool, Caller } from "./agent.ts";
import type { Helper } from "./helpers.ts";
import * as tell from "./tell.ts";

type Json = Record<string, any>;
interface Decision { end: "nothing" | "report" | "merge"; report: string; note?: string; done?: true }
interface Run { o: Aside; over: AbortController; helper?: Helper; decision?: Decision; reminded?: true; late?: true; /** The conversation's last message when it began. */ from: string | undefined }

const CONTEXT = tell.RUN_CONTEXT.name, DECIDE = tell.RUN_DECIDE.name;
/** Given to our own tool by ourselves: see `offer`. */
const OWN = {};
/** ms until pi has given our tools to the model, which it does right after a start. */
const READY = 5000;
const LOST: Ran = { end: "lost", report: "" };
const say = (text: string, more: object = {}) => ({ content: [{ type: "text", text }], details: undefined, ...more });
const filled = (v: unknown): string | undefined => (typeof v === "string" && v.trim() ? v.trim() : undefined);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export interface BesideOptions { agents: AgentTool; /** Asks pi what its prompt is made of, which a branch needs. */ prompt: () => Promise<void> }

export class Beside implements Offered {
  private readonly pi: ExtensionAPI;
  private readonly o: BesideOptions;
  private ctx: ExtensionContext | undefined;
  /** pi's tools, as one of its own tools gets them. */
  private caller: Caller | undefined;
  private offered = false;
  /** The one at work. */
  private now: Run | undefined;
  /** Whoever comes next waits for these. */
  private last: Promise<unknown> = Promise.resolve();

  constructor(pi: ExtensionAPI, o: BesideOptions) {
    this.pi = pi;
    this.o = o;
    // Also for those from before a reload, which pi draws before our tools are there, and with the names that they had in 1.23.
    drawSteps(pi, [CONTEXT, DECIDE, "job_context", "job_decide"], (_name, a) => oneLine(a.end, 20));
  }
  begin(c: ExtensionContext): void { this.ctx = c; }
  /** Before the helpers are stopped: a run that ends with them is lost and hasn't failed. */
  async close(): Promise<void> {
    const { now } = this;
    this.ctx = this.caller = undefined;
    now?.over.abort();
    // Nobody is to hear that this helper was stopped: whoever asked for it asks again.
    if (now?.helper) await this.o.agents.helpers.wait(now.helper);
  }

  offer(): void {
    if (this.offered) return;
    this.offered = true;
    const no = async () => { throw new Error(tell.NOT_HERE); };
    this.pi.registerTool({
      ...tell.RUN_CONTEXT, exposure: "model-only",
      // pi only lets a tool call other tools. A run after /reload or --resume comes before the model has called any of ours, so we call this one ourselves, as soon as pi has it.
      prepareLoadout: (l: { registered: readonly Json[] }) => { void Promise.resolve(l.registered.find((t) => t.name === CONTEXT)?.execute("hic-beside", OWN, undefined)).catch(() => {}); return undefined; },
      execute: async (_id: string, a: object, _s: unknown, _u: unknown, c: Caller) => { if (a !== OWN) return no(); if (this.ctx) this.caller = c; return say(""); },
    } as never);
    this.pi.registerTool({ ...tell.RUN_DECIDE, exposure: "model-only", execute: no } as never);
  }

  private async ready(): Promise<Caller> {
    for (const end = Date.now() + READY; !this.caller && this.ctx && Date.now() < end; ) await sleep(50);
    if (!this.caller) throw new Error("pi isn't ready for it");
    return this.caller;
  }
  async call(name: string, args: object, signal: AbortSignal): Promise<{ isError: boolean; result: Json }> { return (await this.ready()).executeTool(name, args, { signal }); }

  async run(o: Aside): Promise<Ran> {
    const before = this.last, off = new Promise<void>((r) => { if (o.signal.aborted) r(); else o.signal.addEventListener("abort", () => r(), { once: true }); });
    const mine = Promise.race([before, off]).then(() => (o.signal.aborted ? LOST : this.work(o))).catch((e): Ran => (!this.ctx || o.signal.aborted ? LOST : { end: "failed", report: oneLine((e as Error)?.message ?? e, 300) || "no reason was given" }));
    // One that was called off while it waited lets nobody pass.
    this.last = Promise.all([before, mine]);
    return mine;
  }

  private async work(o: Aside): Promise<Ran> {
    if (!this.ctx) return LOST;
    const caller = await this.ready(), { agents } = this.o, clock = o.clock ?? CLOCK;
    await this.o.prompt();
    if (o.signal.aborted || !this.ctx) return LOST;
    const task = o.prompt(), over = new AbortController(), end = () => over.abort(), run: Run = { o, over, from: lastOf(this.ctx) };
    if (task === undefined) return LOST;
    this.now = run;
    o.signal.addEventListener("abort", end, { once: true });
    const late = clock.set(() => { run.late = true; end(); }, tell.RUN * 60_000);
    try {
      const h = run.helper = await agents.start({
        prompt: `${task}\n\n${tell.ending(o.kind, o.branch)}`, label: o.label, call: "", aside: true, extra: this.own(run) as Json[], signal: over.signal,
        ...(o.branch ? { fork: agents.since("", caller), branch: tell.asideBranch(o.kind) } : {}),
        more: () => (run.decision || run.reminded ? undefined : ((run.reminded = true), tell.REMIND)), given: () => run.decision && (run.decision.end === "nothing" ? "Nothing to report." : run.decision.report),
      }, caller);
      try { o.begun?.(h.id); } catch { /* only those who watch */ }
      await agents.helpers.wait(h);
      if (o.signal.aborted || !this.ctx) return LOST;
      if (run.late) return { end: "failed", report: tell.LATE };
      if (h.state === "stopped") return { end: "failed", report: "stopped by the user", byUser: true };
      const d: Decision | undefined = run.decision ?? (h.state === "done" && h.answer ? { end: "report", report: h.answer.slice(0, tell.REPORT) } : undefined);
      if (!d) return { end: "failed", report: h.error ?? "it ended without a decision" };
      return { ...d, ...(d.end === "merge" ? { merged: { steps: stepsOf(ownOf(h)), size: this.sizeOf(run).size } } : {}) };
    } finally {
      this.now = undefined;
      clock.clear(late);
      o.signal.removeEventListener("abort", end);
    }
  }

  // ---- the two tools, in a run ----

  private own(run: Run): object[] {
    const { branch, own = [] } = run.o;
    const facts = () => {
      const { size, shortened } = this.sizeOf(run), room = this.ctx ? roomIn(this.ctx, this.reserve()) : 0;
      return { branch, size, shortened, room, most: MOST, moved: this.ctx !== undefined && lastOf(this.ctx) !== run.from, fits: branch && !shortened && fits(size, room) };
    };
    return [
      ...own,
      { ...tell.RUN_CONTEXT, execute: async () => say(tell.context(facts())) },
      { ...tell.RUN_DECIDE, execute: async (id: string, a: Json) => {
        const looked = this.looked(run, id);
        if (looked !== "yes") throw new Error(looked === "no" ? tell.CONTEXT_FIRST : tell.CONTEXT_AGAIN);
        const end = String(a.end) as Decision["end"], report = filled(a.report), note = typeof a.note === "string" ? a.note.trim() : undefined;
        if (!["nothing", "report", "merge"].includes(end)) throw new Error(tell.NO_END);
        if (end === "merge" && !facts().fits) throw new Error(tell.NO_MERGE(branch ? "size" : "fresh"));
        if (end !== "nothing" && !report) throw new Error(tell.NO_REPORT(end));
        for (const [field, s, most] of [["report", report, tell.REPORT], ["note", note, tell.NOTE]] as const) if (s !== undefined && s.length > most) throw new Error(tell.long(field, s.length, most));
        run.decision = { end, report: report ?? "", ...(note === undefined ? {} : { note }), ...(a.done === true ? { done: true } : {}) };
        // Its steps end here, without one more answer.
        return say(tell.DECIDED, { terminate: true });
      } },
    ];
  }
  /** Whether run_context was the step right before this one, each by itself: what else is done at the same time isn't in what it said. */
  private looked(run: Run, id: string): "yes" | "no" | "old" {
    const all = ownOf(run.helper).flatMap((e): Json[] => (e.type === "message" ? [e.message] : [])), calls = (m: Json | undefined): Json[] => (m?.role === "assistant" && Array.isArray(m.content) ? m.content.filter((x: Json) => x?.type === "toolCall") : []);
    const steps = all.filter((m) => calls(m).length > 0), at = steps.findLastIndex((m) => calls(m).some((x) => x.id === id)), here = calls(steps[at]), before = calls(steps[at - 1]);
    const once = steps.slice(0, at).some((m) => calls(m).some((x) => x.name === CONTEXT));
    return here.length === 1 && before.length === 1 && before[0]!.name === CONTEXT ? "yes" : once ? "old" : "no";
  }
  /** As the server counted, if it did. `shortened`: it made room, so its steps aren't whole. */
  private sizeOf(run: Run): { size: number; shortened: boolean } {
    const own = ownOf(run.helper), all = stepsOf(own), used = (m: Json) => (m.role === "assistant" && m.usage?.totalTokens > 0 ? (m.usage as Json) : undefined);
    const first = all.find(used), last = all.findLast(used), told = tokensIn(all.slice(0, Math.max(0, all.indexOf(first!))));
    const rest = last ? tokensIn(all.slice(all.indexOf(last) + 1)) : 0;
    return { size: first && last ? Math.max(0, last.usage.totalTokens - (first.usage.totalTokens - first.usage.output)) + told + rest : tokensIn(all), shortened: own.some((e) => e.type === "compaction") };
  }
  private reserve(): number | undefined { try { return (this.pi.getSettings() as { compaction?: { reserveTokens?: number } }).compaction?.reserveTokens; } catch { return undefined; } }
}

/** What a run's memory has of its own, with what a branch was told first. */
const ownOf = (h: Helper | undefined): Json[] => ((h?.memory?.getEntries() as Json[] | undefined) ?? []).slice(Math.max(0, (h?.shared ?? 0) - (h?.shared === undefined ? 0 : 1)));
/** The last message of the conversation. */
const lastOf = (c: ExtensionContext): string | undefined => c.sessionManager.getBranch().findLast((e) => e.type === "message" || e.type === "custom_message")?.id;
