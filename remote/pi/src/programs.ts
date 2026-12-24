// What bash has started: running it, its output, whether it still goes, and ending it with all that it started. Nothing of pi's is
// in here. background.ts decides what is said about it.

import { execFileSync, spawn, spawnSync, type ChildProcess } from "node:child_process";
import { accessSync, closeSync, constants, lstatSync, mkdtempSync, openSync, readdirSync, readFileSync, readSync, renameSync, rmdirSync, rmSync, statSync, writeSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { StringDecoder } from "node:string_decoder";
import { known } from "./pattern.ts";
import { plain } from "./protocol.ts";

const WINDOWS = process.platform === "win32";

/** How pi starts its shell (getShellConfig). */
export interface Shell { shell: string; args: string[]; commandTransport?: string }

/** How it came to the background: it was asked for, it took too long, the user wrote something, or a command left it behind. */
export type How = "asked" | "late" | "message" | "left";
/** Why it's over: by itself, stopped by somebody, its time was up, pi closed, or it never began. */
export type Why = "exit" | "stopped" | "time" | "closed" | "failed";

export interface Program {
  /** "bg-3", from when it's in the background. */
  id: string;
  /** As it was asked for. */
  command: string; cwd: string;
  /** Date.now() */
  started: number; ended?: number;
  how?: How;
  why?: Why; code?: number | null; error?: string;
  log: string;
  /** When it last wrote something. */
  wrote?: number;
  /** The text that is waited for, until it was there. */
  watch?: string; seen?: string;
  /** It isn't looked for any more, as that takes too long. */
  slow?: true;
  /** Somebody is ending it. */
  stopping?: Why;
  /** When it came to the background, and whether it was said that it's silent. */
  moved?: number; told?: boolean;
  /** pi is told what it writes (monitor.ts). */
  watched?: true;
  /** It was started only for that. */
  monitor?: true;
  /** Monitors of it that ended with it, and what they had: for the model. */
  ends?: string[];
  /** On Windows, what a command left behind can't be reached. */
  lost?: boolean;
  child: ChildProcess;
}

export interface Order {
  command: string;
  /** What the shell gets, with pi's prefix. */
  run: string;
  cwd: string; env: NodeJS.ProcessEnv; shell: Shell;
  watch?: string;
  /** Seconds, then it's ended. */
  limit?: number;
  /** What it writes, while somebody waits for it. */
  data?: (b: Buffer) => void;
}

export interface Events {
  /** One in the background is over. */
  ended?: (p: Program) => void;
  /** Its text was there. */
  seen?: (p: Program) => void;
  /** Looking for it takes too long. */
  slow?: (p: Program) => void;
  /** What one in the background writes. */
  wrote?: (p: Program, b: Buffer, which: 0 | 1) => void;
  /** Something is different: how many run, or which. */
  changed?: () => void;
}

/** Of one that somebody waits for: at most this is kept until it goes to the background. */
const KEPT = 1024 * 1024;
/** Of each the end, for the last lines. */
const TAIL = 16 * 1024;
/** A log file, and as much again of what came before. */
const LOG = 20 * 1024 * 1024;
/** A line in which a text is looked for, and what is looked through at once: so much, or what came in so many ms. */
const LINE = 8 * 1024, BATCH = 64 * 1024, GATHER = 50;
/** Those that are over stay in the list, so many. */
const OVER = 20;
/** After the shell has ended: pi waits so long for the rest of the output, and what still runs then was left behind. */
const REST = 100, LEFT = 300, REST_MOST = 2000;

export const sleep = (ms: number) => new Promise<void>((r) => { setTimeout(r, ms); });

// ---- what runs on the computer ----

interface Proc { pid: number; ppid: number; group: number; dead: boolean }
function table(): Proc[] | undefined {
  try {
    if (process.platform === "linux") {
      return readdirSync("/proc").filter((n) => /^\d+$/.test(n)).flatMap((n) => {
        try {
          // "12 (a name) S 1 12 …": the name can have anything in it.
          const s = readFileSync(`/proc/${n}/stat`, "latin1"), f = s.slice(s.lastIndexOf(")") + 2).split(" ");
          return [{ pid: Number(n), ppid: Number(f[1]), group: Number(f[2]), dead: f[0] === "Z" || f[0] === "X" }];
        } catch { return []; }
      });
    }
    return execFileSync("/bin/ps", ["-A", "-o", "pid=,ppid=,pgid=,stat="], { encoding: "utf8", timeout: 2000, stdio: ["ignore", "pipe", "ignore"], maxBuffer: 16 * 1024 * 1024 })
      .split("\n").map((l) => l.trim().split(/\s+/)).filter((f) => f.length >= 4).map((f) => ({ pid: Number(f[0]), ppid: Number(f[1]), group: Number(f[2]), dead: f[3]!.startsWith("Z") }));
  } catch { return undefined; }
}
/** Whether something of a group still runs. */
export function groupAlive(group: number): boolean {
  try { process.kill(-group, 0); } catch (e) { return (e as NodeJS.ErrnoException).code === "EPERM"; }
  // One that ended and that nobody has asked about counts as there, too.
  const all = table();
  return !all || all.some((p) => p.group === group && !p.dead);
}
/** The group, and those that what's in it has made for itself ("timeout 60 …" does). */
function groups(group: number): number[] {
  const all = table() ?? [], ours = new Set(all.filter((p) => p.group === group).map((p) => p.pid));
  for (let more = true; more; ) {
    more = false;
    for (const p of all) if (ours.has(p.ppid) && !ours.has(p.pid)) { ours.add(p.pid); more = true; }
  }
  return [...new Set([...all.filter((p) => ours.has(p.pid) && p.group > 1).map((p) => p.group), group])];
}
const signal = (all: readonly number[], s: NodeJS.Signals) => { for (const g of all) try { process.kill(-g, s); } catch { /* gone */ } };
/** By its whole path: a file of this name in a project's folder isn't it. */
const taskkill = () => join(process.env.SystemRoot || "C:\\Windows", "System32", "taskkill.exe");

// ---- if pi ends without a word, what it started ends too ----

const LIVE = Symbol.for("hic.programs.live");
function live(): Set<number> {
  const box = globalThis as unknown as Record<symbol, Set<number> | undefined>;
  if (!box[LIVE]) {
    const all = (box[LIVE] = new Set<number>());
    process.on("exit", () => {
      if (all.size === 0) return;
      try {
        if (WINDOWS) spawnSync(taskkill(), ["/F", "/T", ...[...all].flatMap((p) => ["/PID", String(p)])], { stdio: "ignore", timeout: 2000, windowsHide: true });
        else for (const g of all) signal(groups(g), "SIGKILL");
      } catch { /* nothing more can be done */ }
    });
  }
  return box[LIVE]!;
}

// ---- log files: in a folder that only the user can read ----

const FOLDER = /^hic-bg-[A-Za-z0-9]{6}$/;
/** Takes away the folders of a pi that hasn't written for so long. */
export function clearLogs(olderMs: number, root = tmpdir()): void {
  try {
    for (const n of readdirSync(root)) {
      if (!FOLDER.test(n)) continue;
      const dir = join(root, n);
      try {
        const s = lstatSync(dir);
        if (!s.isDirectory() || (process.getuid && s.uid !== process.getuid())) continue;
        const files = readdirSync(dir).filter((f) => /^bg-\d+(?:\.matches)?(?:\.before)?\.log$/.test(f)).map((f) => join(dir, f));
        if (Date.now() - Math.max(s.mtimeMs, ...files.map((f) => lstatSync(f).mtimeMs)) < olderMs) continue;
        for (const f of files) rmSync(f, { force: true });
        rmdirSync(dir);
      } catch { /* somebody else's, or in use */ }
    }
  } catch { /* no such folder */ }
}

/** The last lines as they'd be read: no colors, and of a line that was written over only what it is now. */
export function lines(text: string, most: number, width = 200): string[] {
  const all = plain(text.replace(/\r+\n/g, "\n").replace(/[^\n]*\r(?=[^\n])/g, "")).replace(/\t/g, "    ").split("\n").map((l) => l.trimEnd());
  while (all.length > 0 && all.at(-1) === "") all.pop();
  return all.slice(-most).map((l) => (l.length > width ? `${l.slice(0, width - 1)}…` : l));
}

/** Adds to a file that is only the user's. A full one becomes the one before. */
export function append(f: { file?: number | undefined; written: number }, path: string, b: Buffer): void {
  try {
    f.file ??= openSync(path, "a", 0o600);
    if (f.written + b.length > LOG && f.written > 0) {
      closeSync(f.file);
      delete f.file;
      renameSync(path, path.replace(/\.log$/, ".before.log"));
      f.file = openSync(path, "a", 0o600);
      f.written = writeSync(f.file, "[What came before is in the file .before.log beside this one]\n");
    }
    f.written += writeSync(f.file, b);
  } catch { /* the disk is full: it runs all the same */ }
}
export function shut(f: { file?: number | undefined }): void { if (f.file !== undefined) try { closeSync(f.file); } catch { /* it was all written */ } delete f.file; }

interface Own {
  /** What was written before it came to the background. */
  kept: Buffer[]; size: number; cut: boolean;
  tail: Buffer; file?: number; written: number;
  /** For each of the two outputs: the line that isn't over yet. */
  open: [string, string]; decode: [StringDecoder, StringDecoder];
  /** They're looked through in a moment. */
  looks?: boolean;
  exited?: { code: number | null; at: number };
  data?: ((b: Buffer) => void) | undefined; wait?: Waiter | undefined; limit?: number;
  timers: Set<ReturnType<typeof setTimeout>>; off: (() => void)[];
}
interface Waiter { done: (left: boolean) => void; fail: (e: Error) => void }

/** What goes from one loaded package to the next over /reload. */
export interface Handed { v: 1; programs: { p: Program; own: Own }[]; count: number; dir: string | undefined }

export class Programs {
  on: Events = {};
  /** What one in the background writes, for those who look at it (watch.ts). */
  heard: ((p: Program, b: Buffer) => void) | undefined;
  private readonly all = new Map<Program, Own>();
  private count = 0;
  private dir: string | undefined;

  /** Those in the background, the newest last. */
  list(): Program[] { return [...this.all.keys()].filter((p) => p.how); }
  running(): Program[] { return this.list().filter((p) => p.ended === undefined); }
  /** Those that somebody waits for. */
  waited(): Program[] { return [...this.all.keys()].filter((p) => !p.how && p.ended === undefined); }
  get(id: string): Program | undefined { const n = /(\d+)\s*$/.exec(id)?.[1]; return this.list().find((p) => p.id === `bg-${n}`); }
  /** So that a session that is opened again has no number twice. */
  countFrom(n: number): void { this.count = Math.max(this.count, n); }

  /** The next id. */
  number(): string { return `bg-${++this.count}`; }

  private folder(): string { return (this.dir ??= mkdtempSync(join(tmpdir(), "hic-bg-"))); }

  /** Starts it, for somebody who waits (`wait`), or in the background. */
  start(o: Order): Program {
    accessSync(o.cwd, constants.F_OK);
    const way = o.shell.commandTransport ?? "argv";
    const child = spawn(o.shell.shell, way === "argv" ? [...o.shell.args, o.run] : o.shell.args, {
      cwd: o.cwd, detached: !WINDOWS, windowsHide: true,
      env: way === "env" ? { ...o.env, PI_BASH_COMMAND: o.run } : o.env,
      stdio: [way === "stdin" ? "pipe" : "ignore", "pipe", "pipe"],
    });
    child.on("error", () => {}); // it's heard below; one that comes later mustn't end pi
    if (way === "stdin") { child.stdin?.on("error", () => {}); child.stdin?.end(o.run); }
    const p: Program = { id: "", command: o.command, cwd: o.cwd, started: Date.now(), log: "", ...(o.watch?.trim() ? { watch: o.watch.trim() } : {}), child };
    const own: Own = { kept: [], size: 0, cut: false, tail: Buffer.alloc(0), written: 0, open: ["", ""], decode: [new StringDecoder("utf8"), new StringDecoder("utf8")], timers: new Set(), off: [], ...(o.data ? { data: o.data } : {}), ...(o.limit === undefined ? {} : { limit: p.started + o.limit * 1000 }) };
    this.all.set(p, own);
    if (child.pid) live().add(child.pid);
    this.attach(p, own);
    return p;
  }

  /** Until it's over, or in the background; then this never comes. `left`: something it started still runs. */
  wait(p: Program): Promise<{ left: boolean }> {
    const own = this.all.get(p)!;
    return new Promise((done, fail) => { own.wait = { done: (left) => done({ left }), fail }; });
  }

  private timer(own: Own, ms: number, f: () => void): void {
    const t = setTimeout(() => { own.timers.delete(t); f(); }, Math.min(Math.max(0, ms), 2 ** 31 - 1));
    own.timers.add(t);
  }

  private attach(p: Program, own: Own): void {
    const { child } = p;
    let next: ReturnType<typeof setTimeout> | undefined;
    const hear = (from: NodeJS.EventEmitter | null, name: string, f: (...a: never[]) => void) => { from?.on(name, f as never); own.off.push(() => from?.off(name, f as never)); };
    let last = 0;
    const data = (which: 0 | 1) => (b: Buffer) => { last = Date.now(); this.write(p, own, b, which); };
    hear(child.stdout, "data", data(0));
    hear(child.stderr, "data", data(1));
    child.stdout?.resume(); child.stderr?.resume();
    hear(child, "error", (e: Error) => this.over(p, own, "failed", null, e.message));
    const exited = (code: number | null, sig: NodeJS.Signals | null) => {
      if (own.exited) return;
      // As a shell says it: 143 for SIGTERM.
      own.exited = { code: code ?? (sig ? 128 + ({ SIGHUP: 1, SIGINT: 2, SIGQUIT: 3, SIGABRT: 6, SIGKILL: 9, SIGSEGV: 11, SIGPIPE: 13, SIGTERM: 15 } as Record<string, number>)[sig]! || 1 : 1), at: Date.now() };
      settle();
    };
    /** The shell has ended. What it wrote may still be on its way, and something may be left. */
    const settle = () => {
      if (p.ended !== undefined || !own.exited) return;
      const now = Date.now(), since = now - own.exited.at, open = [child.stdout, child.stderr].some((s) => s && !s.readableEnded && !s.destroyed);
      const more = !WINDOWS && !!child.pid && groupAlive(child.pid);
      if ((!more && (!open || (now - last >= REST && since >= REST))) || (WINDOWS && since >= REST_MOST)) { this.finish(p, own, open); return; }
      if (more && since >= LEFT && (!open || now - last >= REST || since >= REST_MOST)) { this.stay(p, own); return; }
      clearTimeout(next);
      this.timer(own, 50, settle);
      next = [...own.timers].at(-1);
    };
    hear(child, "exit", exited as never);
    hear(child, "close", settle as never); // all of the output is here
    if (own.limit !== undefined) this.timer(own, own.limit - Date.now(), () => { void this.stop(p, "time", true); });
    if (own.exited) settle();
    else if (child.exitCode !== null || child.signalCode !== null) exited(child.exitCode, child.signalCode);
  }

  /** Nobody runs in it any more. On Windows the output that is still open belongs to something that can't be seen. */
  private finish(p: Program, own: Own, open: boolean): void {
    if (WINDOWS && open && !p.how) { p.lost = true; p.child.stdout?.on("data", () => {}); p.child.stderr?.on("data", () => {}); }
    else { p.child.stdout?.destroy(); p.child.stderr?.destroy(); }
    this.over(p, own, p.stopping ?? "exit", own.exited!.code);
  }

  /** The shell is gone, but not all that it started. */
  private stay(p: Program, own: Own): void {
    if (own.wait) {
      const { wait } = own;
      this.background(p, "left");
      p.code = own.exited!.code; // the command's own; what is left has none
      wait.done(true);
    }
    const look = () => {
      if (p.ended !== undefined) return;
      if (groupAlive(p.child.pid!)) this.timer(own, 1000, look); else this.finish(p, own, false);
    };
    look();
  }

  private over(p: Program, own: Own, why: Why, code: number | null, error?: string): void {
    if (p.ended !== undefined) return;
    Object.assign(p, { ended: Date.now(), why, code, ...(error ? { error } : {}) });
    delete p.stopping;
    this.drop(own);
    if (why === "exit" || why === "time") this.look(p, own);
    shut(own);
    if (p.child.pid) live().delete(p.child.pid);
    const { wait } = own;
    delete own.wait; delete own.data;
    if (!p.how) this.all.delete(p);
    if (wait) { if (error) wait.fail(new Error(error)); else wait.done(false); }
    const done = this.list().filter((x) => x.ended !== undefined);
    for (const x of done.slice(0, -OVER)) this.all.delete(x);
    if (p.how) { this.on.ended?.(p); this.on.changed?.(); }
  }
  private drop(own: Own): void {
    for (const t of own.timers) clearTimeout(t);
    own.timers.clear();
    for (const f of own.off.splice(0)) f();
    delete own.looks;
  }

  // ---- output ----

  private write(p: Program, own: Own, b: Buffer, which: 0 | 1): void {
    p.wrote = Date.now();
    own.tail = b.length >= TAIL ? Buffer.from(b.subarray(-TAIL)) : Buffer.concat([own.tail, b]).subarray(-TAIL);
    if (p.how) { append(own, p.log, b); this.heard?.(p, b); this.on.wrote?.(p, b, which); }
    else {
      own.kept.push(b); own.size += b.length;
      while (own.size > KEPT && own.kept.length > 1) { own.size -= own.kept.shift()!.length; own.cut = true; }
    }
    own.data?.(b);
    if (!p.watch || p.seen || p.slow) return;
    own.open[which] += own.decode[which].write(b);
    if (own.open[which].length > BATCH) this.look(p, own);
    else if (!own.looks) { own.looks = true; this.timer(own, GATHER, () => this.look(p, own)); }
  }
  /** In whole lines, and in the one that isn't over yet: a question has no end. */
  private look(p: Program, own: Own): void {
    delete own.looks;
    if (!p.watch || p.seen || p.slow) return;
    for (const which of [0, 1] as const) {
      if (own.open[which] === "") continue;
      const all = plain(own.open[which]).split("\n").map((l) => l.slice(-LINE));
      own.open[which] = own.open[which].slice(own.open[which].lastIndexOf("\n") + 1).slice(-LINE);
      try {
        const [hit] = known(p.watch).find(all);
        if (hit === undefined) continue;
        p.seen = all[hit]!.trim().slice(0, 300);
      } catch { p.slow = true; }
      if (p.how) (p.seen ? this.on.seen : this.on.slow)?.(p);
      return;
    }
  }

  /** Its last lines. */
  last(p: Program, most: number, width?: number): string[] {
    const own = this.all.get(p);
    return own ? lines(own.tail.toString("utf8").replace(/^\ufffd+/, ""), most, width) : [];
  }
  /** The end of its log, for somebody who looks at it, and how much there is in all. */
  tail(p: Program, bytes: number): { end: Buffer; all: number } {
    try {
      const f = openSync(p.log, "r");
      try { const { size } = statSync(p.log), b = Buffer.alloc(Math.min(size, bytes)); return { end: b.subarray(0, readSync(f, b, 0, b.length, size - b.length)), all: size }; } finally { closeSync(f); }
    } catch { return { end: Buffer.alloc(0), all: 0 }; }
  }
  read(p: Program, bytes = 256 * 1024): string { return this.tail(p, bytes).end.toString("utf8"); }

  // ---- to the background, and to its end ----

  /** From now on nobody waits for it. */
  background(p: Program, how: How): void {
    const own = this.all.get(p);
    if (!own || p.how || p.ended !== undefined) return;
    p.id = this.number();
    p.log = join(this.folder(), `${p.id}.log`).replaceAll("\\", "/");
    p.how = how;
    p.moved = Date.now();
    delete own.data; delete own.wait;
    append(own, p.log, own.cut ? Buffer.from("[The beginning is left out]\n") : Buffer.alloc(0));
    for (const b of own.kept.splice(0)) append(own, p.log, b);
    this.on.changed?.();
  }

  /** Ends it, with all that it started. False: something of it still runs. `hard`: at once, as pi does it. */
  async stop(p: Program, why: Why, hard = false, patience = 3000): Promise<boolean> {
    if (p.ended !== undefined) return true;
    const pid = p.child.pid, own = this.all.get(p);
    if (!pid) return true;
    p.stopping ??= why;
    this.on.changed?.();
    const over = async (ms: number, still: () => boolean) => { for (const end = Date.now() + ms; Date.now() < end; await sleep(40)) if (!still()) return true; return !still(); };
    if (WINDOWS) {
      // There is no asking there. Without the shell nothing of it can be found any more.
      if (!own?.exited) {
        const k = spawn(taskkill(), ["/F", "/T", "/PID", String(pid)], { stdio: "ignore", windowsHide: true, detached: true });
        k.once("error", () => {});
      }
      const gone = await over(5000, () => p.ended === undefined);
      if (!gone) delete p.stopping;
      return gone;
    }
    const all = groups(pid), still = () => all.some(groupAlive);
    if (process.platform === "darwin" && hard) signal(all, "SIGSTOP"); // or a shell begins its next command meanwhile
    signal(all, hard ? "SIGKILL" : "SIGTERM");
    if (!(await over(patience, still))) { signal([...new Set([...all, ...groups(pid)])], "SIGKILL"); if (!(await over(2000, still))) { delete p.stopping; return false; } }
    // What still holds its output open has gone somewhere else, where it isn't found.
    if (!(await over(1500, () => p.ended === undefined)) && own?.exited) this.finish(p, own, true);
    return true;
  }
  /** Of all: false if something is left. */
  async stopAll(why: Why, patience = 1000): Promise<boolean> {
    const all = [...this.all.keys()].filter((p) => p.ended === undefined);
    return (await Promise.all(all.map((p) => this.stop(p, why, !p.how, patience)))).every(Boolean);
  }

  /** For the package that is loaded next. What is written meanwhile waits in the pipes. */
  hand(): Handed {
    const programs = [...this.all].map(([p, own]) => { this.drop(own); p.child.stdout?.pause(); p.child.stderr?.pause(); return { p, own }; });
    this.all.clear();
    this.on = {};
    return { v: 1, programs, count: this.count, dir: this.dir };
  }
  take(h: Handed): void {
    this.count = h.count;
    this.dir = h.dir;
    for (const { p, own } of h.programs) { this.all.set(p, own); if (p.ended === undefined) this.attach(p, own); }
    this.on.changed?.();
  }
}
