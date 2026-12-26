// The three tools of scheduled jobs, and what a run is: its script, then a branch of the conversation or a new agent, which decides itself what of it goes back.

import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import type { Base, Working } from "../../hic/src/hub.ts";
import { fits, MOST, roomIn, stepsOf, tokensIn } from "../../hic/src/merge.ts";
import { oneLine } from "../../hic/src/protocol.ts";
import { textOf } from "../../hic/src/items.ts";
import { NEWS } from "../../hic/src/mailbox.ts";
import { blockView, type Theme } from "../../hic/src/view.ts";
import { CLOCK, Jobs, KEPT, MOST_JOBS, type Clock, type End, type Job, type Outcome } from "./jobs.ts";
import * as look from "./look.ts";
import * as tell from "./tell.ts";
import { whenOf } from "./times.ts";

type Json = Record<string, any>;
type Caller = ExtensionContext & { executeTool: (name: string, args: unknown, o: { signal?: AbortSignal }) => Promise<{ isError: boolean; result: Json }> };
interface Ask { action?: string; id?: string; name?: string; prompt?: string; at?: unknown; days?: unknown; every?: unknown; repeat?: unknown; where?: string; script?: string; note?: string }
interface Decision { end: Exclude<End, "failed">; report: string; note?: string; done?: true }
interface Run { job: Job; began: number; helper?: Working; decision?: Decision; reminded?: true; /** The conversation when it began. */ from: string | undefined; late?: true }

const TOOLS: [Json, Json, Json] = [tell.SCHEDULE, tell.CONTEXT, tell.DECIDE];
/** Seconds for a script, and so often a job may fail until somebody is told. */
const SCRIPT = 60, FAILS = 3;
/** Given to our own tool by ourselves: see `register`. */
const OWN = {};
const say = (text: string, more: object = {}) => ({ content: [{ type: "text", text }], details: undefined, ...more });
const filled = (v: unknown): string | undefined => (typeof v === "string" && v.trim() ? v.trim() : undefined);

export class Cron {
  readonly jobs: Jobs;
  on = false;
  /** The one at work. */
  run: Run | undefined;
  private readonly pi: ExtensionAPI;
  private readonly base: Base;
  private readonly clock: Clock;
  private readonly changed: () => void;
  private ctx: ExtensionContext | undefined;
  /** pi's tools, as one of its own tools gets them. */
  private caller: Caller | undefined;

  constructor(pi: ExtensionAPI, base: Base, changed: () => void, time: Clock = CLOCK) {
    [this.pi, this.base, this.clock, this.changed] = [pi, base, time, changed];
    this.jobs = new Jobs({
      clock: time, changed, keep: (k) => pi.appendEntry(KEPT, k), ended: (j, o) => this.ended(j, o),
      run: (j, stop) => this.work(j, stop).catch((e) => ({ end: "failed" as const, line: oneLine((e as Error)?.message ?? e, 300) || "no reason was given" })),
    });
    // Also for those from before a reload, which pi draws before our tools are there.
    (pi as { registerToolRenderer?: (f: (name: string, next: () => unknown) => unknown) => void }).registerToolRenderer?.((name, next) => (TOOLS.some((t) => t.name === name) ? {
      renderCall: (a: Json, theme: Theme) => blockView(look.call(name, a ?? {}), theme, 0, false),
      renderResult: (r: Json, o: { expanded: boolean }, theme: Theme, c: { isError?: boolean }) => { const text = textOf(r.content); return blockView([null, ...(c?.isError ? look.problem(oneLine(text, 300)) : look.result(text, o.expanded))], theme, 0); },
    } : next()));
  }

  begin(c: ExtensionContext, reason: string): void {
    if ((c.mode !== "tui" && c.mode !== "rpc") || !this.base.parts.agents?.on) return;
    if (this.pi.getAllTools().some((t) => t.name === tell.SCHEDULE.name && t.description !== tell.SCHEDULE.description)) return;
    this.on = true;
    this.ctx = c;
    this.register();
    this.jobs.open(c.sessionManager.getEntries() as never);
    const n = this.jobs.list.filter((j) => !j.over).length;
    if (n > 0 && reason !== "reload") c.ui.notify(look.goOn(n), "info");
  }
  async close(reason: string): Promise<void> {
    if (!this.on) return;
    this.on = false;
    await this.jobs.close(reason === "reload");
    try { this.ctx?.ui.setStatus("hic-cron", undefined); } catch { /* pi closes */ }
    this.ctx = this.caller = undefined;
  }

  // ---- the tools ----

  private register(): void {
    const [schedule, context, decide] = TOOLS, no = async () => { throw new Error(tell.NOT_HERE); };
    this.pi.registerTool({
      ...schedule, exposure: "model-only", prepareArguments: lenient,
      // pi only lets a tool call other tools. A run after /reload or --resume comes before the model has called any of ours, so we call this one ourselves, as soon as pi has it.
      prepareLoadout: (l: { registered: readonly Json[] }) => { void Promise.resolve(l.registered.find((t) => t.name === schedule.name)?.execute("hic-cron", OWN, undefined)).catch(() => {}); return undefined; },
      execute: async (_id: string, a: Ask, _s: unknown, _u: unknown, c: Caller) => { this.caller = c; return a === OWN ? say("") : say(await this.schedule(a)); },
    } as never);
    for (const t of [context, decide]) this.pi.registerTool({ ...t, exposure: "model-only", execute: no } as never);
  }

  private async schedule(a: Ask): Promise<string> {
    if (!this.on) throw new Error("Scheduled jobs are off.");
    const { jobs } = this, job = () => { const j = jobs.get(a.id); if (!j) throw new Error(tell.noJob(a.id, jobs.list)); return j; };
    switch (a.action) {
      case "list": return tell.listed(jobs.list, (j) => jobs.isRunning(j));
      case "remove": { const j = job(); await jobs.remove(j); return tell.removed(j); }
      case "create": {
        const name = filled(a.name), prompt = filled(a.prompt);
        if (!name) throw new Error(tell.needs("name", 'A few words that the user knows the job by: "CI of PR 42".'));
        if (!prompt) throw new Error(tell.needs("prompt", "Write what each run does: what to look at, what counts as news, what to do then, and when the job is over."));
        const when = whenOf(a), r = repeat(a.repeat);
        if (!r) throw new Error(tell.NEEDS_REPEAT);
        if (jobs.full) throw new Error(tell.tooMany(MOST_JOBS));
        return tell.saved(jobs.add({ ...texts(a), name, prompt, when, where: whereOf(a.where) ?? "branch", ...(r.most === undefined ? {} : { most: r.most }) }), false, this.clock.now());
      }
      case "change": {
        const j = job(), r = repeat(a.repeat), timed = a.at !== undefined || a.every !== undefined || a.days !== undefined, where = whereOf(a.where);
        // Other days for the same times are a change too.
        const when = timed ? whenOf(a.at === undefined && a.every === undefined && "at" in j.when ? { at: j.when.at, days: a.days } : a) : undefined;
        const to = { ...texts(a), ...(when ? { when } : {}), ...(where ? { where } : {}) };
        if (Object.keys(to).length === 0 && !r) throw new Error(tell.NOTHING_TO_CHANGE);
        if (j.over && !r) throw new Error(tell.isOver(j));
        jobs.change(j, to, r);
        return tell.saved(j, true, this.clock.now());
      }
      default: throw new Error('`action` is "create", "list", "change" or "remove".');
    }
  }
  /** By the user, in /ps or HIC. The model hears of it when it looks at the list. */
  async stopByUser(j: Job): Promise<boolean> {
    await this.jobs.remove(j);
    this.pi.sendMessage({ customType: NEWS, content: `[The user stopped the scheduled job ${j.id} "${j.name}". It won't run again.]`, display: true, details: { said: [`○ ${j.id}, ${oneLine(j.name, 60)}: stopped`], ids: [j.id] } }, { triggerTurn: false });
    return true;
  }

  // ---- a run ----

  private async work(j: Job, stop: AbortSignal): Promise<Outcome> {
    const { caller, ctx } = this, { agents } = this.base.parts, began = this.clock.now();
    if (!caller || !ctx || !agents?.on) throw new Error("pi isn't ready for it");
    const over = new AbortController(), end = () => over.abort(), run: Run = { job: j, began, from: undefined };
    this.run = run;
    stop.addEventListener("abort", end, { once: true });
    const late = this.clock.set(() => { run.late = true; end(); }, tell.RUN * 60_000);
    try {
      let out: string | undefined;
      if (j.script) {
        // As a helper's commands: through the main session, so whoever judges calls there judges this one too.
        const r = await caller.executeTool("bash", { command: j.script, timeout: SCRIPT }, { signal: over.signal }), said = textOf(r.result?.content).trim();
        if (stop.aborted) return LOST;
        // What grep, diff and test end with when there is nothing: code 1, and not a word.
        if (r.isError && /^(?:\(no output\)\s*)?Command exited with code 1$/.test(said)) return { end: "nothing", line: "The script found nothing" };
        if (r.isError) return { end: "failed", line: `script: ${oneLine(said.split("\n").findLast((l) => l.trim() && !/^Command exited with code \d+$/.test(l.trim())) ?? said, 200) || "no reason was given"}` };
        if (!said || said === "(no output)") return { end: "nothing", line: "The script found nothing" };
        out = tell.cutOutput(said);
      }
      await this.base.prompt();
      if (stop.aborted) return LOST;
      run.from = lastOf(ctx);
      const h = await agents.work({
        prompt: tell.task(j, began, out), label: `Job: ${j.name}`, ...(j.where === "branch" ? { branch: tell.BRANCH } : {}), own: this.own(run), signal: over.signal,
        more: () => (run.decision || run.reminded ? undefined : ((run.reminded = true), tell.REMIND)), given: () => run.decision && tell.ends(run.decision.end, run.decision.report),
      }, caller);
      run.helper = h;
      this.changed();
      await agents.wait(h);
      if (stop.aborted) return LOST;
      if (run.late) return { end: "failed", line: tell.LATE };
      if (h.state === "stopped") return { end: "failed", line: "stopped by the user", byUser: true };
      const d: Decision | undefined = run.decision ?? (h.state === "done" && h.answer ? { end: "report", report: h.answer.slice(0, tell.REPORT) } : undefined), post = d && this.post(run, d);
      if (!d) return { end: "failed", line: h.error ?? "it ended without a decision" };
      return { end: d.end, line: d.end === "nothing" ? "Nothing new" : oneLine(d.report, 200), ...(d.note === undefined ? {} : { note: d.note }), ...(d.done ? { done: true } : {}), ...(post ? { post } : {}) };
    } finally {
      this.clock.clear(late);
      stop.removeEventListener("abort", end);
      this.run = undefined;
    }
  }

  /** What a run's three tools do in it. */
  private own(run: Run): object[] {
    const [schedule, context, decide] = TOOLS, branch = run.job.where === "branch";
    const facts = () => {
      const { size, shortened } = this.sizeOf(run), room = this.ctx ? roomIn(this.ctx, this.reserve()) : 0;
      return { branch, size, shortened, room, most: MOST, moved: this.ctx !== undefined && lastOf(this.ctx) !== run.from, fits: branch && !shortened && fits(size, room) };
    };
    return [
      ...(branch ? [{ ...schedule, execute: async () => { throw new Error(tell.NOT_IN_RUN); } }] : []),
      { ...context, execute: async () => say(tell.context(facts())) },
      { ...decide, execute: async (id: string, a: Json) => {
        const looked = this.looked(run, id);
        if (looked !== "yes") throw new Error(looked === "no" ? tell.CONTEXT_FIRST : tell.CONTEXT_AGAIN);
        const end = String(a.end) as Decision["end"], report = filled(a.report), note = typeof a.note === "string" ? a.note.trim() : undefined;
        if (!["nothing", "report", "merge"].includes(end)) throw new Error(tell.NO_END);
        if (end === "merge" && !facts().fits) throw new Error(tell.NO_MERGE(branch ? "size" : "fresh"));
        if (end !== "nothing" && !report) throw new Error(tell.NO_REPORT(end));
        limit("report", report, tell.REPORT);
        limit("note", note, tell.NOTE);
        run.decision = { end, report: report ?? "", ...(note === undefined ? {} : { note }), ...(a.done === true ? { done: true } : {}) };
        // Its steps end here, without one more answer.
        return say(tell.DECIDED, { terminate: true });
      } },
    ];
  }
  /** Whether job_context was the step right before this one, each by itself: what else is done at the same time isn't in what it said. */
  private looked(run: Run, id: string): "yes" | "no" | "old" {
    const all = messagesOf(run.helper), calls = (m: Json | undefined): Json[] => (m?.role === "assistant" && Array.isArray(m.content) ? m.content.filter((x: Json) => x?.type === "toolCall") : []);
    const steps = all.filter((m) => calls(m).length > 0), at = steps.findLastIndex((m) => calls(m).some((x) => x.id === id)), here = calls(steps[at]), before = calls(steps[at - 1]);
    const once = steps.slice(0, at).some((m) => calls(m).some((x) => x.name === "job_context"));
    return here.length === 1 && before.length === 1 && before[0]!.name === "job_context" ? "yes" : once ? "old" : "no";
  }
  /** As the server counted, if it did. `shortened`: it made room, so its steps aren't whole. */
  private sizeOf(run: Run): { size: number; shortened: boolean } {
    const h = run.helper, own = ownOf(h), all = stepsOf(own), used = (m: Json) => (m.role === "assistant" && m.usage?.totalTokens > 0 ? (m.usage as Json) : undefined);
    const first = all.find(used), last = all.findLast(used), told = tokensIn(all.slice(0, Math.max(0, all.indexOf(first!))));
    const rest = last ? tokensIn(all.slice(all.indexOf(last) + 1)) : 0;
    return { size: first && last ? Math.max(0, last.usage.totalTokens - (first.usage.totalTokens - first.usage.output)) + told + rest : tokensIn(all), shortened: own.some((e) => e.type === "compaction") };
  }
  private reserve(): number | undefined { try { return (this.pi.getSettings() as { compaction?: { reserveTokens?: number } }).compaction?.reserveTokens; } catch { return undefined; } }

  /** What goes to the main agent, in words once the job knows whether it's over. */
  private post(run: Run, d: Decision): Outcome["post"] {
    if (d.end === "nothing") return undefined;
    const { job: j, began } = run, { size } = this.sizeOf(run), steps = d.end === "merge" ? stepsOf(ownOf(run.helper)) : undefined;
    return () => this.base.mail.post({ id: j.id, said: look.jobSaid(j, d.end, d.report), text: tell.reported(j, began, d.report), job: true, ...(steps ? { merged: { steps, size, after: tell.after(j, began, d.report) } } : {}) });
  }

  private ended(j: Job, o: Outcome): void {
    if (o.end === "nothing") try { const theme = this.ctx?.ui.theme as unknown as Theme; this.ctx?.ui.setStatus("hic-cron", look.quiet(j, this.clock.now()).map((p) => theme.fg(p.role, p.text)).join("")); } catch { /* only the terminal */ }
    if (o.post) o.post();
    else if (o.end === "failed" && !o.byUser && (j.failures === FAILS || j.over)) this.base.mail.post({ id: j.id, said: look.jobSaid(j, "failed", o.line), text: tell.failed(j, j.last!.at, o.line), job: true });
  }
}

const LOST: Outcome = { end: "failed", line: "", lost: true };
const ownOf = (h: Working | undefined): Json[] => (h?.memory?.getEntries() as Json[] | undefined ?? []).slice(Math.max(0, (h?.shared ?? 0) - (h?.shared === undefined ? 0 : 1)));
const messagesOf = (h: Working | undefined): Json[] => ownOf(h).flatMap((e) => (e.type === "message" ? [e.message] : []));
/** The last message of the conversation. */
const lastOf = (c: ExtensionContext): string | undefined => c.sessionManager.getBranch().findLast((e) => e.type === "message" || e.type === "custom_message")?.id;

/** Models write some things in a slightly different way. */
function lenient(a: unknown): Ask {
  if (a === null || typeof a !== "object") return a as Ask;
  const { ...o } = a as Json;
  for (const k of ["at", "days"]) if (typeof o[k] === "string") o[k] = o[k].split(/[\s,]+/).filter(Boolean);
  if (Array.isArray(o.days)) o.days = o.days.map((d: unknown) => (typeof d === "string" ? d.trim().slice(0, 3).toLowerCase() : d));
  if (typeof o.repeat === "string" && /^\d+$/.test(o.repeat.trim())) o.repeat = Number(o.repeat);
  if (typeof o.repeat === "string" && /^\s*(inf|infinite|infinity|forever)\s*$/i.test(o.repeat)) o.repeat = "forever";
  return o as Ask;
}
function repeat(v: unknown): { most: number | undefined } | undefined {
  if (v === undefined || v === null || v === "") return undefined;
  if (v === "forever") return { most: undefined };
  if (!Number.isInteger(v) || (v as number) < 1) throw new Error(tell.NO_REPEAT);
  return { most: v as number };
}
function whereOf(v: unknown): Job["where"] | undefined {
  if (v === undefined || v === null || v === "") return undefined;
  if (v !== "branch" && v !== "fresh") throw new Error('`where` is "branch" or "fresh".');
  return v;
}
function limit(field: string, s: string | undefined, most: number): void { if (s !== undefined && s.length > most) throw new Error(tell.long(field, s.length, most)); }
/** Those that were given, in their limits. An empty script or note takes the old one away. */
function texts(a: Ask): Partial<Pick<Job, "name" | "prompt" | "script" | "note">> {
  const out: Json = {};
  for (const [k, most] of [["name", tell.NAME], ["prompt", tell.PROMPT], ["script", tell.SCRIPT], ["note", tell.NOTE]] as const) {
    const v = a[k];
    if (typeof v !== "string") continue;
    limit(k, v.trim(), most);
    if (v.trim() || k === "script" || k === "note") out[k] = k === "name" ? oneLine(v, most) : v.trim();
  }
  return out;
}
