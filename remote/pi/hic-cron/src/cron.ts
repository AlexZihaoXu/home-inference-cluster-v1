// The tool of scheduled jobs, and what a run is: its script, then a branch of the conversation or a new agent, which decides itself what of it goes back (hic-subagents/src/beside.ts).

import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import type { Base, Ran } from "../../hic-core/src/hub.ts";
import { oneLine } from "../../hic-core/src/protocol.ts";
import { textOf } from "../../hic-core/src/items.ts";
import { NEWS } from "../../hic-core/src/mailbox.ts";
import { drawSteps, type Theme } from "../../hic-core/src/view.ts";
import { CLOCK, Jobs, KEPT, MOST_JOBS, type Clock, type Job, type Outcome } from "./jobs.ts";
import * as look from "./look.ts";
import * as tell from "./tell.ts";
import { whenOf } from "./times.ts";

type Json = Record<string, any>;
interface Ask { action?: string; id?: string; name?: string; prompt?: string; at?: unknown; days?: unknown; every?: unknown; repeat?: unknown; where?: string; script?: string; note?: string }

/** Seconds for a script, and so often a job may fail until somebody is told. */
const SCRIPT = 60, FAILS = 3;
const say = (text: string) => ({ content: [{ type: "text", text }], details: undefined });
const filled = (v: unknown): string | undefined => (typeof v === "string" && v.trim() ? v.trim() : undefined);

export class Cron {
  readonly jobs: Jobs;
  on = false;
  /** The one at work. */
  run: { job: Job; helper?: string } | undefined;
  private readonly pi: ExtensionAPI;
  private readonly base: Base;
  private readonly clock: Clock;
  private readonly changed: () => void;
  private ctx: ExtensionContext | undefined;

  constructor(pi: ExtensionAPI, base: Base, changed: () => void, time: Clock = CLOCK) {
    [this.pi, this.base, this.clock, this.changed] = [pi, base, time, changed];
    this.jobs = new Jobs({
      clock: time, changed, keep: (k) => pi.appendEntry(KEPT, k), ended: (j, o) => this.ended(j, o),
      run: (j, stop) => this.work(j, stop).catch((e) => ({ end: "failed" as const, line: oneLine((e as Error)?.message ?? e, 300) || "no reason was given" })),
    });
    // Also for those from before a reload, which pi draws before our tool is there.
    drawSteps(pi, [tell.SCHEDULE.name], (_name, a) => `${oneLine(a.action, 20)} ${oneLine(a.name, 60) || oneLine(a.id, 20)}`.trim());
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
    this.ctx = undefined;
  }

  // ---- the tool ----

  private register(): void {
    this.base.parts.agents?.beside.offer();
    this.pi.registerTool({ ...tell.SCHEDULE, exposure: "model-only", prepareArguments: lenient, execute: async (_id: string, a: Ask) => say(await this.schedule(a)) } as never);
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
    const { agents } = this.base.parts;
    if (!agents?.on) throw new Error("pi isn't ready for it");
    let began = this.clock.now(), out: string | undefined;
    const run: NonNullable<Cron["run"]> = this.run = { job: j }, { beside } = agents, branch = j.where === "branch";
    try {
      if (j.script) {
        // As a helper's commands: through the main session, so whoever judges calls there judges this one too.
        const r = await beside.call("bash", { command: j.script, timeout: SCRIPT }, stop), said = textOf(r.result?.content).trim();
        if (stop.aborted) return LOST;
        // What grep, diff and test end with when there is nothing: code 1, and not a word.
        if (r.isError && /^(?:\(no output\)\s*)?Command exited with code 1$/.test(said)) return { end: "nothing", line: "The script found nothing" };
        if (r.isError) return { end: "failed", line: `script: ${oneLine(said.split("\n").findLast((l) => l.trim() && !/^Command exited with code \d+$/.test(l.trim())) ?? said, 200) || "no reason was given"}` };
        if (!said || said === "(no output)") return { end: "nothing", line: "The script found nothing" };
        out = tell.cutOutput(said);
      }
      const r = await beside.run({
        kind: "job", label: `Job: ${j.name}`, branch, signal: stop, clock: this.clock, prompt: () => tell.task(j, (began = this.clock.now()), out), begun: (id) => { run.helper = id; this.changed(); },
        // A new agent doesn't have it at all.
        ...(branch ? { own: [{ ...tell.SCHEDULE, execute: async () => { throw new Error(tell.NOT_IN_RUN); } }] } : {}),
      });
      if (r.end === "lost") return LOST;
      if (r.end === "failed") return { end: "failed", line: r.report, ...(r.byUser ? { byUser: true } : {}) };
      const post = this.post(j, began, r);
      return { end: r.end, line: r.end === "nothing" ? "Nothing new" : oneLine(r.report, 200), ...(r.note === undefined ? {} : { note: r.note }), ...(r.done ? { done: true } : {}), ...(post ? { post } : {}) };
    } finally { this.run = undefined; }
  }

  /** What goes to the main agent, in words once the job knows whether it's over. */
  private post(j: Job, began: number, { end, report, merged }: Ran): Outcome["post"] {
    if (end !== "report" && end !== "merge") return undefined;
    return () => this.base.mail.post({ id: j.id, said: look.jobSaid(j, end, report), text: tell.reported(j, began, report), job: true, ...(merged ? { merged: { ...merged, after: tell.after(j, began, report) } } : {}) });
  }

  private ended(j: Job, o: Outcome): void {
    if (o.end === "nothing") try { const theme = this.ctx?.ui.theme as unknown as Theme; this.ctx?.ui.setStatus("hic-cron", look.quiet(j, this.clock.now()).map((p) => theme.fg(p.role, p.text)).join("")); } catch { /* only the terminal */ }
    if (o.post) o.post();
    else if (o.end === "failed" && !o.byUser && (j.failures === FAILS || j.over)) this.base.mail.post({ id: j.id, said: look.jobSaid(j, "failed", o.line), text: tell.failed(j, j.last!.at, o.line), job: true });
  }
}

const LOST: Outcome = { end: "failed", line: "", lost: true };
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
