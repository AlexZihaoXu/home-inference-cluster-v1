// Commands in the background: pi's bash with two more options, monitor, task_stop, and the messages that wake pi. programs.ts runs
// them, monitor.ts takes out the lines that are watched for, tell.ts has what the model reads, ps.ts what the user sees.

import { homedir } from "node:os";
import { accessSync } from "node:fs";
import { createBashToolDefinition, getShellConfig, type ExtensionAPI, type ExtensionContext } from "@earendil-works/pi-coding-agent";
import type { Entry } from "./items.ts";
import * as look from "./look.ts";
import { Monitors, type Monitor } from "./monitor.ts";
import { clearFiles } from "./files.ts";
import { finder, TooSlow } from "./pattern.ts";
import { clearLogs, Programs, sleep, type Handed, type How, type Program, type Shell } from "./programs.ts";
import * as tell from "./tell.ts";
import { blockView, type Theme } from "./view.ts";
import { awake, mayWake } from "./wake.ts";

/** Our messages in the conversation. */
export const NEWS = "hic-background";
/** What ran when pi was closed. */
const CLOSED = "hic-background-closed";
export interface Said { said: string[]; ids?: string[]; closed?: true }

/** So long a start waits, to say at once that it failed or is ready. */
const GRACE = 1500;
/** A message moves a command that has run for so long: most end before. */
const SOON = 3000;
/** One that went to the background by itself and says nothing for so long. */
const SILENT = 10 * 60_000;
const MOST = 8;
/** News that come together are one message. */
const TOGETHER = 300;
/** The lines of a monitor: an error is often many. */
const LINES = 1000;
/** Minutes that one runs, and at most; and the shortest time between two messages that pi can ask for, in seconds. */
const WATCH = 30, WATCH_MOST = 24 * 60, EVERY = 60;
const OLD_LOGS = 3 * 24 * 3600_000;

/** What /reload would lose: the package is loaded again, the process stays. */
type New = [tell.News, Program] | [tell.MonitorNews, Program, Monitor];
/** News of a helper (agent.ts): what the model reads of it, and what people do. */
export interface Post { id: string; said: string; text: string }
interface Box { session: string; at: number; handed: Handed; news: New[]; /** Since 1.7.0. */ monitors?: Monitor[]; /** Since 1.15.0. */ posts?: Post[] }
const BOX = Symbol.for("hic.background.handover"), TOLD = Symbol.for("hic.background.told");
const global = globalThis as unknown as { [BOX]?: Box | undefined; [TOLD]?: boolean };

type Result = { content: { type: string; text?: string }[]; details?: unknown; isError?: boolean };
const say = (text: string, p?: { id: string; command: string }, isError = false, line?: string): Result => ({ content: [{ type: "text", text }], details: p ? { background: { id: p.id, command: p.command, ...(line ? { line } : {}) } } : undefined, ...(isError ? { isError } : {}) });
const record = (v: unknown): Record<string, unknown> => (v !== null && typeof v === "object" ? (v as Record<string, unknown>) : {});

/** pi's renderer goes on with the component it made before, which mustn't be ours. */
const forOurs = (context: unknown) => { const c = record(context), last = c.lastComponent as { addChild?: unknown } | undefined; return last && !last.addChild ? Object.assign(Object.create(Object.getPrototypeOf(c)), c, { lastComponent: undefined }) : c; };

export interface BackgroundOptions {
  /** After how many ms a command goes to the background; undefined: pi's bash stays as it is. */
  after: () => number | undefined;
  /** The skill's file. */
  guide: string;
  /** For tests: after how many ms without a word one is asked about. */
  silent?: number;
  /** Whether pi can take a message now. */
  ready: () => boolean;
  /** One began, ends or is over. */
  changed?: () => void;
  /** The helpers and workflows: how many there are at work, and ending one by its id. Undefined: it's none of them. */
  helpers?: { count: () => number; stop: (id: string) => Promise<string> | undefined };
}

export class Background {
  readonly programs = new Programs();
  private readonly monitors = new Monitors({
    line: (m) => { if (!this.news.some(([what, , x]) => what === "lines" && x === m)) this.tell("lines", m.p, m); },
    slow: (m) => { this.tell("slow", m.p, m); if (m.own) void this.programs.stop(m.p, "stopped", true); else this.status(); },
    expired: (m) => { this.tell("expired", m.p, m); this.status(); },
  });
  private readonly pi: ExtensionAPI;
  private readonly o: BackgroundOptions;
  private ctx: ExtensionContext | undefined;
  /** Our bash is there; and this session is one in which somebody can be told something. */
  private on = false;
  private live = false;
  private stops = false;
  private after = 150_000;
  private readonly silent: number;
  private busy = false;
  private news: New[] = [];
  private posts: Post[] = [];
  private timer: ReturnType<typeof setTimeout> | undefined;
  private readonly watches = new Set<ReturnType<typeof setTimeout>>();
  /** Started a moment ago: what happens to them now is in the tool's result. */
  private readonly fresh = new Set<Program>();
  /** How to move those that somebody waits for. */
  private readonly move = new Map<Program, (how: How) => void>();
  /** Calls that another tool made, like a codemode script: they need the exit code. */
  private readonly nested = new Set<string>();
  private shell: { path: string | undefined; found: Shell } | undefined;
  /** /ps is open. */
  redraw: (() => void) | undefined;

  constructor(pi: ExtensionAPI, o: BackgroundOptions) {
    this.pi = pi;
    this.o = o;
    this.silent = o.silent ?? SILENT;
    this.programs.on = {
      ended: (p) => {
        const others = this.monitors.ended(p).filter((m) => !m.slow), more = others.some((m) => !m.own);
        if (others.length > 0) p.ends = others.map(tell.had);
        // Who stopped it knows, and its last words are no news.
        if (p.why === "stopped" || p.why === "closed") { this.news = this.news.filter((n) => n[1] !== p || !n[2] || n[0] === "slow"); return; }
        if (p.how !== "left" || more) this.tell("ended", p);
      },
      wrote: (p, b, which) => this.monitors.wrote(p, b, which),
      seen: (p) => this.tell("seen", p),
      slow: (p) => this.tell("slow", p),
      changed: () => this.status(),
    };
  }

  // ---- pi's events ----

  begin(c: ExtensionContext, reason: string): void {
    this.ctx = c;
    const box = global[BOX];
    global[BOX] = undefined;
    const mine = box && box.handed.v === 1 && reason === "reload" && box.session === c.sessionManager.getSessionId();
    if (box) {
      const { on } = this.programs;
      if (!mine) this.programs.on = {}; else { this.news = box.news; this.posts = box.posts ?? []; this.monitors.again(box.monitors ?? []); }
      this.programs.take(box.handed);
      if (mine) { for (const p of this.programs.running()) this.silence(p); }
      else void this.programs.stopAll("closed").finally(() => { this.programs.on = on; });
    }
    this.live = c.mode === "tui" || c.mode === "rpc";
    const after = this.o.after();
    // Helpers and scripts (print and JSON mode) end when they're done, and what they'd leave running with them.
    if (after === undefined || !this.live || !this.pi.getActiveTools().includes("bash")) return;
    if (this.pi.getAllTools().find((t) => t.name === "bash")?.sourceInfo.source !== "builtin") {
      if (!global[TOLD] && c.hasUI) c.ui.notify(look.plainText(look.otherBash()), "info");
      global[TOLD] = true;
      return;
    }
    this.on = true;
    this.after = after;
    this.register();
    setTimeout(() => { clearLogs(OLD_LOGS); clearFiles(OLD_LOGS); }, 5000).unref?.();
    if (!mine) this.again(c);
    this.status();
    this.soon();
  }

  /** The session was open before: its numbers go on, and what was stopped with it is said once. */
  private again(c: ExtensionContext): void {
    let closed: { id: string; command: string }[] = [], most = 0;
    const count = (id: unknown) => { const n = Number(/^bg-(\d+)$/.exec(String(id))?.[1]); if (n > most) most = n; };
    for (const e of c.sessionManager.getBranch() as unknown as Entry[]) {
      const d = record(e.message?.details ?? e.details);
      count(record(d.background).id);
      if (e.type === "custom" && e.customType === CLOSED) { closed = (record(e.data).programs as typeof closed) ?? []; for (const p of closed) count(p.id); }
      if (e.type === "custom_message" && e.customType === NEWS && d.closed) closed = [];
    }
    this.programs.countFrom(most);
    if (closed.length > 0) this.pi.sendMessage({ customType: NEWS, content: tell.closed(closed), display: true, details: { said: look.closedLines(closed), closed: true } satisfies Said }, { triggerTurn: false });
  }

  /** `reload`: all goes on. Else it ends with the session, and the session keeps what it was. */
  async close(reason: string): Promise<void> {
    clearTimeout(this.timer);
    this.timer = undefined;
    for (const t of this.watches) clearTimeout(t);
    this.on = this.live = false;
    const c = this.ctx;
    this.ctx = undefined;
    if (reason === "reload" && c) {
      global[BOX] = { session: c.sessionManager.getSessionId(), at: Date.now(), handed: this.programs.hand(), news: this.news, monitors: this.monitors.hand(), posts: this.posts };
      return;
    }
    const all = this.programs.running(), watched = this.monitors.hand().filter((m) => !m.own);
    this.programs.on = {};
    try { if (all.length > 0) this.pi.appendEntry(CLOSED, { programs: [...all.map((p) => ({ id: p.id, command: tell.short(p.command) })), ...watched.map((m) => ({ id: m.id, command: tell.monitorOf(m) }))] }); } catch { /* it's stopped all the same */ }
    await this.programs.stopAll("closed");
  }

  called(id: string, by: string | undefined): void { if (by) { this.nested.add(id); if (this.nested.size > 500) this.nested.delete(this.nested.values().next().value!); } }
  /** The user wrote something while pi works. It's read as soon as the tools are done, so none may keep it waiting. */
  wrote(): void {
    for (const p of this.programs.waited()) this.watch(SOON - (Date.now() - p.started), () => this.move.get(p)?.("message"));
  }
  working(on: boolean, aborted = false): void {
    this.busy = on;
    if (on) awake(this.ctx);
    // Who has just stopped pi doesn't want it to begin again at once.
    if (!on && aborted) this.send(false); else if (!on) this.soon();
  }
  /** Between two answers of the model: a message from now is what it reads next. */
  turn(aborted: boolean): void { if (!aborted) this.send(); }

  private watch(ms: number, f: () => void): void {
    const t = setTimeout(() => { this.watches.delete(t); f(); }, Math.max(0, ms));
    t.unref?.();
    this.watches.add(t);
  }

  // ---- news ----

  private tell(...n: New): void {
    if (this.fresh.has(n[1])) return;
    this.news.push(n);
    this.soon(n[0] === "lines" ? LINES : TOGETHER);
  }
  /** A helper is over. */
  post(p: Post): void { this.posts.push(p); this.soon(); }
  /** Not later for what comes meanwhile: one that writes all the time would never be heard. */
  private soon(ms = TOGETHER): void {
    if (this.news.length + this.posts.length === 0 || this.busy || !this.live) return;
    this.timer ??= setTimeout(() => { this.timer = undefined; if (this.busy) return; if (this.o.ready()) this.send(); else this.soon(); }, ms);
  }
  private send(wake = true): void {
    if (this.news.length + this.posts.length === 0 || !this.live) return;
    const said: string[] = [], ids: string[] = [], parts: string[] = [];
    for (const n of this.news.splice(0)) {
      if (n.length === 3) {
        const [what, , m] = n, told = this.monitors.told(m, what === "lines");
        if (what === "lines" && told.n === 0) continue;
        said.push(...look.monitorLines(what, m, told));
        ids.push(m.id);
        parts.push(tell.monitorNews(what, m, told));
      } else {
        const [what, p] = n;
        said.push(look.newsLine(what, p));
        ids.push(p.id);
        parts.push(tell.news(what, p, this.programs.last(p, what === "ended" && p.code !== 0 ? 20 : 8), this.silent));
      }
    }
    const commands = parts.length > 0, posts = this.posts.splice(0);
    for (const p of posts) { said.push(p.said); ids.push(p.id); parts.push(p.text); }
    if (parts.length === 0) return;
    this.pi.sendMessage({
      customType: NEWS, display: true, details: { said, ids } satisfies Said, content: tell.allNews(parts, commands, posts.length > 0),
    }, wake && mayWake(this.ctx) ? { triggerTurn: true, deliverAs: "steer" } : { triggerTurn: false });
  }
  /** One that wasn't meant for the background and has nothing to say: once it's asked whether it hangs. */
  private silence(p: Program): void {
    if ((p.how !== "late" && p.how !== "message") || p.told || p.ended !== undefined) return;
    this.watch(Math.max(p.wrote ?? 0, p.moved ?? 0) + this.silent - Date.now(), () => {
      if (p.ended !== undefined || p.told) return;
      if (Date.now() - Math.max(p.wrote ?? 0, p.moved ?? 0) < this.silent - 20) { this.silence(p); return; }
      p.told = true;
      this.tell("silent", p);
    });
  }

  // ---- the tools ----

  private config(): Shell {
    const s = this.pi.getSettings() as { shellPath?: string }, path = s.shellPath?.replace(/^~(?=$|[\\/])/, homedir());
    // On Windows looking for it takes a moment, so it's kept while it's there.
    if (this.shell && this.shell.path === path) try { accessSync(this.shell.found.shell); return this.shell.found; } catch { /* gone */ }
    this.shell = { path, found: getShellConfig(path) as Shell };
    return this.shell.found;
  }

  private register(): void {
    const { pi } = this;
    type Way = (command: string, cwd: string, o: { onData: (b: Buffer) => void; signal?: AbortSignal; timeout?: number; env?: NodeJS.ProcessEnv }) => Promise<{ exitCode: number | null }>;
    /** pi's own tool; `exec` is how it runs the command. */
    const own = (cwd: string, exec?: Way) => {
      const s = pi.getSettings() as { shellPath?: string; shellCommandPrefix?: string };
      return createBashToolDefinition(cwd, { ...(exec ? { operations: { exec } } : {}), ...(s.shellCommandPrefix ? { commandPrefix: s.shellCommandPrefix } : {}), ...(s.shellPath ? { shellPath: this.config().shell } : {}) } as never);
    };
    const base = own(this.ctx!.cwd), schema = base.parameters as unknown as { properties: Record<string, unknown> };
    type Asked = { command: string; timeout?: number; run_in_background?: boolean; notify_on?: string };
    pi.registerTool({
      ...base,
      description: base.description + tell.bashText(this.after),
      parameters: { ...schema, properties: { ...schema.properties, ...tell.MORE } },
      renderResult: (r: Result, options: { expanded: boolean }, theme: Theme, context: unknown) => {
        const { line } = record(record(r.details).background);
        if (typeof line !== "string" || options.expanded) return base.renderResult!(r as never, options as never, theme as never, forOurs(context) as never);
        return blockView([null, ...look.newsBlock([line])], theme, 0);
      },
      execute: async (id: string, a: Asked, signal: AbortSignal | undefined, update: ((r: Result) => void) | undefined, c: ExtensionContext | undefined) => {
        const note = a.notify_on?.trim() && finder(a.notify_on.trim()).note;
        const asked = { command: a.command, ...(a.timeout === undefined ? {} : { timeout: a.timeout }) }, cwd = c?.cwd ?? this.ctx?.cwd ?? process.cwd();
        // The id of a call that another tool made ends with "/1", "/2", …
        if (!this.on || this.nested.delete(id) || /\/\d+$/.test(id)) return own(cwd).execute(id, asked, signal, update as never, c as never);
        return (a.run_in_background ?? !!a.notify_on) ? this.apart(id, { ...a, note }, asked, cwd, own, signal, c) : this.here(id, a, asked, cwd, own, signal, update, c);
      },
    } as never);
    this.registerStop();
    this.registerMonitor(own as never);
  }

  /** Also without our bash, if there are helpers. */
  registerStop(): void {
    if (this.stops) return;
    this.stops = true;
    this.pi.registerTool({
      ...(this.o.helpers ? tell.STOP_ANY : tell.STOP),
      prepareArguments: (a: unknown) => { const r = record(a); return r.id === undefined && r.task_id !== undefined ? { id: String(r.task_id) } : a; },
      execute: async (_id: string, a: { id: string }) => {
        const helper = this.o.helpers?.stop(a.id);
        if (helper) return say(await helper);
        const number = /(\d+)\s*$/.exec(a.id)?.[1], m = this.monitors.list().find((x) => !x.own && x.id === `bg-${number}`);
        if (m) {
          this.monitors.drop(m);
          this.news = this.news.filter((n) => n[2] !== m);
          this.status();
          return say(tell.monitorStopped(m), { id: m.id, command: tell.monitorOf(m) });
        }
        const p = this.programs.get(a.id);
        if (!p) throw new Error(tell.unknown(a.id, this.programs.running()));
        if (p.ended !== undefined) return say(tell.over(p));
        if (!(await this.programs.stop(p, "stopped"))) throw new Error(tell.notStopped(p));
        return say(tell.stopped(p), p);
      },
    } as never);
  }

  /** Another package may have a tool of this name. */
  private registerMonitor(own: (cwd: string, exec?: never) => ReturnType<typeof createBashToolDefinition>): void {
    if (this.pi.getAllTools().some((t) => t.name === tell.MONITOR.name)) return;
    type Asked = { task?: string; pattern?: string; command?: string; minutes?: number; every?: number };
    this.pi.registerTool({
      ...tell.MONITOR,
      prepareArguments: (a: unknown) => { const r = record(a), id = r.task_id ?? r.id; return r.task === undefined && id !== undefined ? { ...r, task: String(id) } : a; },
      renderResult: (r: Result, options: { expanded: boolean }, theme: Theme) => {
        const { line } = record(record(r.details).background), text = r.content[0]?.text ?? "";
        return blockView([null, ...(typeof line === "string" && !options.expanded ? look.newsBlock([line]) : text.split("\n").map((l) => (l ? { parts: [{ text: l, role: "muted" as const }] } : null)))], theme, 0) as never;
      },
      execute: async (id: string, a: Asked, signal: AbortSignal | undefined, _update: unknown, c: ExtensionContext | undefined) => {
        const task = a.task?.trim(), command = a.command?.trim(), pattern = a.pattern?.trim() || undefined, minutes = Math.min(a.minutes ?? WATCH, WATCH_MOST);
        if (!task === !command || (task && !pattern) || (pattern && !/[^|\s]/.test(pattern))) throw new Error(tell.HOW);
        if (!(minutes > 0)) throw new Error("minutes must be more than 0");
        const find = pattern ? finder(pattern) : undefined, every = a.every && a.every > 0 ? Math.max(a.every, EVERY) * 1000 : undefined;
        if (command) return this.apart(id, { command }, { command, timeout: minutes * 60 }, c?.cwd ?? this.ctx?.cwd ?? process.cwd(), own, signal, c, { pattern, minutes, every, note: find?.note });
        const p = this.programs.get(task!), all = this.monitors.list().filter((m) => !m.own);
        if (!p) throw new Error(tell.unknown(task!, this.programs.running()));
        if (p.ended !== undefined) throw new Error(tell.notWatched(p));
        if (all.length >= MOST) throw new Error(tell.tooManyMonitors(all));
        const last = this.programs.last(p, 1000, 500);
        let before: string[];
        try { before = find!.find(last).map((i) => last[i]!.trim()); } catch (e) { throw e instanceof TooSlow ? new Error(tell.slowPattern(pattern!)) : e; }
        const m = this.monitors.add({ id: this.programs.number(), p, own: false, pattern, minutes, every });
        this.status();
        return say(tell.monitoring(m, { n: before.length, lines: before.slice(-3), rest: 0, ms: 0 }, find!.note), { id: m.id, command: tell.monitorOf(m) }, false, look.watchingLine(m));
      },
    } as never);
  }

  /** A normal command: pi's own way, until it takes too long or the user writes something. */
  private async here(id: string, a: { command: string }, asked: object, cwd: string, own: (cwd: string, exec: never) => ReturnType<typeof createBashToolDefinition>, signal: AbortSignal | undefined, update: ((r: Result) => void) | undefined, c: ExtensionContext | undefined): Promise<Result> {
    let moved!: (r: Result) => void, failed!: (e: Error) => void, waited = true, left: Program | undefined, lost = false;
    const gone = new Promise<Result>((r, f) => { moved = r; failed = f; });
    gone.catch(() => {});
    const exec = async (run: string, at: string, o: { onData: (b: Buffer) => void; signal?: AbortSignal; timeout?: number; env?: NodeJS.ProcessEnv }): Promise<{ exitCode: number | null }> => {
      if (o.signal?.aborted) throw new Error("aborted");
      const p = this.launch({ command: a.command, run, at, env: o.env, data: o.onData, limit: o.timeout });
      let stuck!: () => void;
      const cant = new Promise<"stuck">((r) => { stuck = () => r("stuck"); });
      const stop = () => { void this.programs.stop(p, "stopped", true).then((ok) => { if (!ok) stuck(); }); };
      o.signal?.addEventListener("abort", stop, { once: true });
      try {
        const over = this.programs.wait(p);
        const away = new Promise<"away">((r) => {
          this.move.set(p, (how) => {
            if (p.ended !== undefined || p.how || p.stopping) return;
            const others = this.programs.running().filter((x) => x.how !== "left"), full = others.length >= MOST;
            if (full && how === "message") return; // it has until its time is up
            this.move.delete(p);
            waited = false;
            o.signal?.removeEventListener("abort", stop);
            if (full) {
              void this.programs.stop(p, "stopped", true);
              failed(new Error(tell.endedForRoom(this.after, others)));
            } else {
              this.programs.background(p, how);
              this.silence(p);
              const last = this.programs.last(p, 10);
              moved(say(how === "late" ? tell.late(p, last, this.after, this.o.guide) : tell.forMessage(p, last), p, false, look.movedLine(p)));
            }
            r("away");
          });
          this.watch(this.after, () => this.move.get(p)?.("late"));
        });
        const r = await Promise.race([over, away, cant]);
        if (r === "away") return { exitCode: 0 };
        if (r === "stuck") throw new Error("aborted");
        if (p.why === "stopped" || p.why === "closed") throw new Error("aborted");
        if (p.why === "time") throw new Error(`timeout:${o.timeout}`);
        if (r.left) left = p;
        lost = p.lost === true;
        return { exitCode: p.code ?? null };
      } finally {
        this.move.delete(p);
        o.signal?.removeEventListener("abort", stop);
      }
    };
    const usual = own(cwd, exec as never).execute(id, asked as never, signal, ((r: Result) => { if (waited) update?.(r); }) as never, c as never) as Promise<Result>;
    usual.catch(() => {});
    const r = await Promise.race([gone, usual]);
    // The race may be won by the end of pi's own part, just after it was moved.
    if (!waited) return gone;
    if (!left && !lost) return r;
    const text = r.content[0];
    return { ...r, content: [{ ...text!, text: `${(text?.text ?? "").trimEnd()}${left ? tell.leftBehind(left, this.o.guide) : tell.lost(this.o.guide)}` }, ...r.content.slice(1)], ...(left ? { details: { ...record(r.details), background: { id: left.id, command: left.command } } } : {}) };
  }

  /** In the background from the start. */
  private async apart(id: string, a: { command: string; notify_on?: string; note?: string | undefined }, asked: object, cwd: string, own: (cwd: string, exec: never) => ReturnType<typeof createBashToolDefinition>, signal: AbortSignal | undefined, c: ExtensionContext | undefined, watch?: { pattern: string | undefined; minutes: number; every: number | undefined; note: string | undefined }): Promise<Result> {
    const others = this.programs.running().filter((x) => x.how !== "left");
    if (others.length >= MOST) throw new Error(tell.tooMany(others));
    let p: Program | undefined, m: Monitor | undefined;
    // Through pi's tool too, for the environment and the prefix.
    const exec = async (run: string, at: string, o: { timeout?: number; env?: NodeJS.ProcessEnv }) => {
      p = this.launch({ command: a.command, run, at, env: o.env, limit: o.timeout, watch: a.notify_on });
      if (watch) p.monitor = true;
      this.fresh.add(p);
      this.programs.background(p, "asked");
      if (watch) m = this.monitors.add({ id: p.id, p, own: true, ...watch });
      return { exitCode: 0 };
    };
    await own(cwd, exec as never).execute(id, asked as never, signal, undefined, c as never);
    const is = p!;
    for (const end = Date.now() + GRACE; Date.now() < end && is.ended === undefined && !is.seen && !is.slow && !m?.slow && !signal?.aborted; ) await sleep(25);
    if (signal?.aborted && is.ended === undefined) { await this.programs.stop(is, "stopped", true); this.fresh.delete(is); throw new Error("Command aborted"); }
    if (m?.slow) { await this.programs.stop(is, "stopped", true); this.fresh.delete(is); throw new Error(tell.monitorNews("slow", m, this.monitors.told(m, false))); }
    this.fresh.delete(is);
    if (m && is.ended === undefined) { this.status(); return say(tell.monitoring(m, this.monitors.told(m, false), watch!.note), is, false, look.watchingLine(m)); }
    if (is.ended === undefined) return say(tell.started(is, this.programs.last(is, 10), a.note), is, false, look.movedLine(is));
    if (is.why === "failed") throw new Error(is.error);
    if (m) return say(tell.monitorOver(is, this.programs.last(is, 50, 500)), is, is.code !== 0);
    return say(tell.endedAtOnce(is, this.programs.last(is, 50, 500)), is, is.code !== 0);
  }

  private launch(o: { command: string; run: string; at: string; env?: NodeJS.ProcessEnv | undefined; data?: (b: Buffer) => void; limit?: number | undefined; watch?: string | undefined }): Program {
    if (o.limit !== undefined && !(Number.isFinite(o.limit) && o.limit > 0)) throw new Error("Invalid timeout: must be a finite number of seconds");
    try { accessSync(o.at); } catch { throw new Error(`Working directory does not exist: ${o.at}\nCannot execute bash commands.`); }
    return this.programs.start({ command: o.command, run: o.run, cwd: o.at, env: o.env ?? process.env, shell: this.config(), ...(o.data ? { data: o.data } : {}), ...(o.limit === undefined ? {} : { limit: o.limit }), ...(o.watch ? { watch: o.watch } : {}) });
  }

  // ---- what the user sees and does ----

  private status(): void {
    try { this.o.changed?.(); } catch { /* only those who watch from HIC */ }
    this.count();
  }
  /** How many are at work, in the status line. */
  count(): void {
    try {
      const n = this.programs.running().length + (this.o.helpers?.count() ?? 0), theme = this.ctx?.ui.theme as unknown as { fg(c: string, t: string): string } | undefined;
      this.ctx?.ui.setStatus("hic-background", n > 0 && theme ? look.running(n).map((p) => theme.fg(p.role, p.text)).join("") : undefined);
      this.redraw?.();
    } catch { /* only the status line */ }
  }

  /** The user ends one. The model is told, but not woken. */
  async stopByUser(p: Program): Promise<boolean> {
    if (p.ended !== undefined) return true;
    const done = await this.programs.stop(p, "stopped");
    if (done && this.on) this.pi.sendMessage({ customType: NEWS, content: tell.byUser(p), display: true, details: { said: [look.newsLine("ended", p)], ids: [p.id] } satisfies Said }, { triggerTurn: false });
    return done;
  }
}
