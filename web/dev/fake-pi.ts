// A pretend pi for the Code page: signs in with an API key and plays sessions through the real protocol (docs/remote-sessions.md),
// so the page and the server can be tried without pi or a model.
//
//   HIC_KEY_FILE=path bun web/dev/fake-pi.ts http://127.0.0.1:8480 [--only working,search] [--no-replies] [--no-tree] [--device "Main PC"]
//
// The key is one from Settings > API keys (HIC_KEY_FILE, or HIC_KEY; never as an argument, which others could see). Ctrl+C ends all.
// The sessions (--only NAME,NAME for some of them):
//   working   goes on writing: thinking, text and steps with edits, then a pause, then again
//   question  a question with options waits; answering lets it go on, then it asks one with a text field
//   idle      finished, your turn; has headings, lists, code, a failed step, notes
//   search    web searches with sources, opened pages, an answer that cites them
//   long      a history of more than 3 MB (`more`), and long output of commands
//   drops     its connection breaks off every 20 s and is back after 5
//   gone      leaves after 3 s: a gray row
//   todos     a to-do list that is worked off, with a command in the background, again and again; the next begins when the last one is done
//   programs  commands in the background: a server that writes now and then, one that writes without end, one that asks, some that ended
//   helpers   other agents that pi gave a task: some that ended, then four at once, of which one waits for its turn, and one in the background
//   ready     subagents that wait for messages, and one at a long step that hasn't read what it was told
//   workflow  a script that has helpers work in steps: phases, a pipeline whose items ask several at once, one that fails, one that is stopped; again and again
//   many      the same with 200 helpers, of which most are done
//   jobs      scheduled jobs in all states: one that runs now and again, others that wait, one that failed, one that is over
//   alone     a single job, and nothing at work
// --no-replies: like the package before 1.1.0, which took none without a code. --no-tree: like the one before 1.14.0, which could only
// look at one folder at a time. --no-helpers: like the one before helpers. --no-steer: like the one before they could be written to. --no-ready: like
// the one before they stayed ready for messages and could be interrupted. --no-jobs: like the one before jobs.
// What you send decides what comes: "slow" (one word a second), "long" (much output), "files" (it writes
// files), "pause" (nothing comes for a while), "search", "ask" (a question), "fail" (an
// error), "away" (HIC restarts meanwhile), "bye" (leaves), "renew" (/new, as if typed in pi), "skill" (reads one), "start" (one more in the background), "helper" (one), "help" (two), "workflow" (a short one), "jobs" (jobs in all states), anything else a normal answer. Stop works while it writes.
// A helper can be written to, too: at work it reads it after its step, or at once if it's interrupted; one that is over goes on with it.

import { deflateSync } from "node:zlib";
import { isMedia, shownType } from "../server/src/files/kind.ts";

type Json = Record<string, any>;
/** A made-up picture: soft stripes of a color, 0 to 360. */
export function picture(w: number, h: number, hue: number): Uint8Array<ArrayBuffer> {
  const rgb = (l: number) => [0, 8, 4].map((n) => { const k = (n + hue / 30) % 12; return Math.round(255 * (l - 0.45 * Math.min(l, 1 - l) * Math.max(-1, Math.min(k - 3, 9 - k, 1)))); });
  const raw = Buffer.alloc((w * 3 + 1) * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) raw.set(rgb(0.45 + 0.3 * (y / h) + ((x + y) % 80 < 40 ? 0.08 : 0)), y * (w * 3 + 1) + 1 + x * 3);
  const chunk = (type: string, data: Buffer) => {
    const all = Buffer.concat([Buffer.alloc(4), Buffer.from(type), data, Buffer.alloc(4)]);
    all.writeUInt32BE(data.length, 0);
    all.writeUInt32BE(Bun.hash.crc32(all.subarray(4, -4)), all.length - 4);
    return all;
  };
  const head = Buffer.alloc(13);
  head.writeUInt32BE(w, 0);
  head.writeUInt32BE(h, 4);
  head.set([8, 2, 0, 0, 0], 8);
  return new Uint8Array(Buffer.concat([Buffer.from("\x89PNG\r\n\x1a\n", "latin1"), chunk("IHDR", head), chunk("IDAT", deflateSync(raw)), chunk("IEND", Buffer.alloc(0))]));
}
export interface FakeOptions {
  url: string; key: string; device?: { id: string; name: string; os: string }; session: { id: string; name: string; folder: string; after?: string };
  allowed?: boolean; can?: string[]; log?: (line: string) => void;
  /** How fast it writes: 1 is like a model, 0 without any waiting. */
  pace?: number;
  /** After a break: seconds before it's tried again. Undefined: never. */
  again?: number;
}

export interface Program { id: string; command: string; state: "running" | "stopping" | "done" | "failed" | "stopped" | "time"; started: number; ended?: number; code?: number; left?: boolean; watched?: boolean; monitor?: boolean; out: string; cut?: boolean; /** Can't be stopped. */ stays?: boolean }

/** Another agent with a task of its own, and what it did. */
export interface Helper { id: string; name?: string; task: string; state: "waiting" | "running" | "stopping" | "done" | "failed" | "stopped"; started?: number; ended?: number; steps: number; tokens: number; model?: string; level?: string; speed?: number; now?: { tool: string; what: string }; /** It waits for a reply, from these. */ awaits?: string[]; background?: true; call?: string; workflow?: string; error?: string; items: Json[]; cut?: boolean; /** It stays ready for messages when it's done; and it is. */ keep?: boolean; ready?: boolean }
/** A scheduled job. `at`: its next run. */
export interface Job { id: string; name: string; when: string; where: "branch" | "fresh"; state: "waiting" | "running" | "over"; at?: number; runs: number; most?: number; helper?: string; last?: { at: number; end: "nothing" | "report" | "merge" | "failed"; line: string } }
/** A script that has helpers work in steps. `nodes`: its tree, without how far each is. */
export interface Flow { id: string; title: string; state: Helper["state"]; started: number; ended?: number; call: string; phase?: string; nodes: Branch[]; items: Json[] }
export interface Branch { id: string; parent?: string; kind: "phase" | "parallel" | "pipeline" | "item" | "helper"; title: string; step?: number; steps?: number; /** How many parts it was given. */ n?: number; /** Why a part went wrong. */ error?: string; h?: Helper; /** It was begun, and it's over. */ begun?: boolean; over?: boolean }
const works = (h: Helper) => h.state === "waiting" || h.state === "running" || h.state === "stopping";
/** So many work at once. */
const AT_ONCE = 3;

/** What this package can do. */
const CAN = ["name", "programs", "commands", "files", "browse", "parts", "tree", "interrupt", "agents", "steer", "ready", "jobs"];
const SNAP_BYTES = 200 * 1024;
const SNAPSHOT_BYTES = 3 * 1024 * 1024;

/** The protocol: one session, what it holds, and the owner's commands. What it plays is below. */
export class FakePi {
  readonly items: Json[] = [];
  readonly viewers = new Set<string>();
  /** Everything the server said. */
  readonly got: Json[] = [];
  /** The files that came with messages, with their `data`. */
  readonly files: Json[] = [];
  /** Doesn't come for files. */
  deaf = false;
  welcome: Json | null = null;
  refused: Json | null = null;
  allowed: boolean;
  watching = 0;
  state: Json = { state: "idle", since: Date.now(), ended: "done" };
  facts: Json = { model: "nemochonk-nano-95b", level: "medium", context: { used: 41_200, size: 300_000 } };
  /** The owner's message, once pi would take it. */
  onSend: (text: string) => void = () => {};
  /** Messages with "later" in them wait until its work is over or interrupted. */
  private waits: string[] = [];
  private reads(text: string) {
    this.item({ kind: "user", text, images: 0, from: "hic" });
    this.onSend(text);
  }
  private ws: WebSocket | null = null;
  private n = 0;
  private leaving = false;
  private quiet?: ReturnType<typeof setInterval>;
  private stopped: AbortController | null = null;
  /** The commands in the background, and who looks at their output. */
  readonly programs: Program[] = [];
  readonly looks = new Map<string, string>();
  readonly helpers: Helper[] = [];
  readonly flows: Flow[] = [];
  readonly jobs: Job[] = [];
  /** The session's folder: texts and pictures by their path. And who looks at what in it. */
  readonly folder = new Map<string, string | Uint8Array<ArrayBuffer>>();
  readonly watched = new Map<string, string>();
  /** The trees that pages have open: what each has of a folder, by its path. */
  readonly trees = new Map<string, Map<string, Map<string, Json> | null>>();
  /** The pictures of the conversation: "ITEM N". */
  readonly pictures = new Map<string, Uint8Array<ArrayBuffer>>();
  private questions = new Map<string, (a: string) => void>();

  constructor(readonly o: FakeOptions) {
    this.allowed = o.allowed ?? false;
  }

  connect(): Promise<void> {
    this.leaving = false;
    return new Promise((done) => {
      const ws = (this.ws = new WebSocket(`${this.o.url.replace(/^http/, "ws").replace(/\/$/, "")}/v1/remote`));
      ws.onopen = () => {
        const { device = { id: "fake-pi-device", name: "Fake PC", os: "linux" }, session, key } = this.o;
        this.say({ t: "hello", v: 1, key, device, session: { ...session, name: this.o.session.name }, ...this.state, ...this.count(), facts: this.facts, replies: this.allowed, can: this.o.can ?? CAN });
        this.quiet = setInterval(() => this.say({ t: "ping" }), 25_000);
      };
      ws.onmessage = (e) => {
        const m = JSON.parse(String(e.data)) as Json;
        this.got.push(m);
        this.hear(m);
        if (m.t === "welcome" || m.t === "no") done();
      };
      ws.onclose = () => {
        clearInterval(this.quiet);
        if (this.ws === ws) this.ws = null;
        this.viewers.clear();
        this.looks.clear();
        this.watched.clear();
        this.trees.clear();
        done();
        const wait = this.refused ? this.refused.retry : this.o.again;
        if (!this.leaving && wait !== undefined && this.o.again !== undefined) setTimeout(() => !this.leaving && void this.connect(), wait * 1000);
      };
    });
  }

  say(m: Json) {
    if (this.ws?.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify(m));
  }
  /** As it is, right or wrong. */
  raw = (text: string | Uint8Array<ArrayBuffer>) => this.ws?.send(text);
  get live(): boolean {
    return this.ws?.readyState === WebSocket.OPEN && !!this.welcome;
  }
  /** The connection breaks off, without a word. */
  drop = () => this.ws?.close();
  leave(why: "off" | "closed" | "new" = "closed") {
    this.leaving = true;
    this.stopped?.abort();
    this.say({ t: "bye", why });
    this.ws?.close();
  }

  private hear(m: Json) {
    const ack = (ok: boolean, why?: string) => this.say({ t: "ack", id: m.id, ok, why });
    switch (m.t) {
      case "welcome":
        this.welcome = m;
        this.refused = null;
        return this.o.log?.(`${this.o.session.name}: ${m.address}`);
      case "no":
        this.refused = m;
        this.welcome = null;
        return this.o.log?.(`${this.o.session.name}: refused (${m.code}): ${m.text}`);
      case "open":
        this.viewers.add(m.viewer);
        this.snapshot(m.viewer);
        this.list();
        this.tellHelpers();
        this.tellJobs();
        this.tellWaits();
        this.tellTodos();
        return this.offer();
      case "look": {
        if (m.path !== undefined) return void (this.watched.set(m.id, m.path), this.show(m.id, m.path));
        const h = this.helpers.find((h) => h.id === m.program), f = this.flows.find((f) => f.id === m.program);
        if (h) return void (this.looks.set(m.id, h.id), this.steps(h));
        if (f) return void (this.looks.set(m.id, f.id), this.grown(f));
        const p = this.programs.find((p) => p.id === m.program);
        if (!p) return this.say({ t: "out", to: m.id, gone: true });
        this.looks.set(m.id, p.id);
        return this.say({ t: "out", to: m.id, text: p.out, fresh: true, cut: p.cut });
      }
      case "tree": {
        const had = this.trees.get(m.id);
        this.trees.set(m.id, new Map(["", ...m.open].flatMap((p) => (had?.has(p) ? [[p, had.get(p)!] as const] : []))));
        return this.grow(m.id, ["", ...m.open]);
      }
      case "find": {
        const words = String(m.words).toLowerCase().split(/\s+/).filter(Boolean);
        const hits = [...this.folder.keys()].filter((p) => words.every((w) => p.toLowerCase().includes(w)));
        const near = (p: string) => (words.every((w) => p.slice(p.lastIndexOf("/") + 1).toLowerCase().includes(w)) ? 0 : 1000) + p.length;
        return void setTimeout(() => this.say({ t: "ack", id: m.id, ok: true, hits: hits.sort((a, b) => near(a) - near(b)).slice(0, 100), more: hits.length > 100 }), 150 * (this.o.pace ?? 1));
      }
      case "unlook":
        this.trees.delete(m.id);
        this.watched.delete(m.id);
        return void this.looks.delete(m.id);
      case "close":
        return void this.viewers.delete(m.viewer);
      case "watching":
        this.watching = m.n;
        return;
      case "give": {
        const to = (body: Uint8Array<ArrayBuffer>) => fetch(`${this.o.url.replace(/\/$/, "")}/v1/remote/files/${m.to}`, { method: "POST", headers: { authorization: `Bearer ${this.o.key}` }, body });
        if (m.from !== undefined) {
          const f = this.folder.get(m.path);
          if (f === undefined) return ack(false, m.path.includes("..") ? "outside" : "missing");
          const all = typeof f === "string" ? new TextEncoder().encode(f) : f, part = all.slice(m.from, m.from + m.most), type = typeof f === "string" ? null : shownType(f);
          const about = { n: part.length, v: `${Bun.hash.crc32(all)}`, last: m.from + part.length >= all.length, ...(typeof f === "string" ? {} : { size: all.length }), type: type && isMedia(type) ? type : "application/octet-stream" };
          return void (part.length ? to(part).then((r) => r.ok) : Promise.resolve(true)).then((ok) => (ok ? this.say({ t: "ack", id: m.id, ok, part: about }) : ack(false, "failed")));
        }
        const b = m.item !== undefined ? this.pictures.get(`${m.item} ${m.n}`) : this.folder.get(m.path);
        if (!b || typeof b === "string") return ack(false, b === undefined ? "missing" : "other");
        return void to(b).then((r) => ack(r.ok, "failed"));
      }
      case "off":
        ack(true);
        return this.leave("off");
    }
    if (m.t !== "send" && m.t !== "answer" && m.t !== "stop" && m.t !== "interrupt" && m.t !== "name" && m.t !== "end" && m.t !== "tell") return;
    if (!this.allowed) return ack(false, "permission");
    if (m.t === "name") {
      this.know({ name: m.text });
      return ack(true);
    }
    if (m.t === "end") {
      const j = this.jobs.findIndex((j) => j.id === m.program);
      if (j >= 0) return void (this.jobs.splice(j, 1), this.tellJobs(), ack(true));
      const f = this.flows.find((f) => f.id === m.program);
      if (f) {
        if (f.state !== "running") return ack(true);
        f.state = "stopping";
        for (const h of this.helpers) if (h.workflow === f.id && works(h)) this.helper(h, { state: h.state === "waiting" ? "stopped" : "stopping" });
        return void setTimeout(() => {
          for (const h of this.helpers) if (h.workflow === f.id && works(h)) this.helper(h, { state: "stopped" });
          this.flowed(f, { state: "stopped" });
          ack(true);
        }, 900 * (this.o.pace ?? 1));
      }
      const h = this.helpers.find((h) => h.id === m.program);
      if (h) {
        if (h.ready) this.helper(h, { ready: false, keep: false });
        if (!works(h) || h.state === "stopping") return ack(true);
        if (h.state === "waiting") return void (this.helper(h, { state: "stopped" }), ack(true));
        this.helper(h, { state: "stopping" });
        return void setTimeout(() => (this.helper(h, { state: "stopped" }), ack(true)), 700 * (this.o.pace ?? 1));
      }
      const p = this.programs.find((p) => p.id === m.program);
      if (!p) return ack(false, "unknown");
      if (p.state !== "running") return ack(true);
      if (p.stays) return ack(false, "stays");
      this.program(p, { state: "stopping" });
      return void setTimeout(() => (this.program(p, { state: "stopped" }), ack(true)), 700 * (this.o.pace ?? 1));
    }
    if (m.t === "tell") {
      const h = this.helpers.find((h) => h.id === m.program), unread = this.told.get(m.program) ?? [];
      if (!h) return ack(false, "unknown");
      if (!this.hears(h)) return ack(false, "over");
      if (m.text === undefined) return void (unread.length && h.state === "running" && this.cut.add(h.id), ack(true));
      if (!works(h)) {
        ack(true);
        h.items.push({ kind: "user", id: `${h.id}-told-${++this.n}`, at: Date.now(), text: m.text, images: 0, from: "hic" });
        return void this.works(h, [["thinking", "They ask about what I did. I still know it.", 1500], ["read", "src/cart/basket.ts", 1500, { lines: 140 }], "Yes: the basket adds up the prices after each of them was rounded. The server doesn't, so its sum is the right one."], () => false, undefined, true);
      }
      if (unread.length >= 10) return ack(false, "many");
      ack(true);
      this.told.set(h.id, [...unread, { kind: "user", id: `${h.id}-told-${++this.n}`, at: Date.now(), text: m.text, images: 0, from: "hic", waits: true }]);
      return this.steps(h);
    }
    if (m.t === "interrupt") {
      ack(true);
      if (this.waits.length) this.stopped?.abort();
      return;
    }
    if (m.t === "stop") {
      ack(true);
      this.waits = [];
      this.tellWaits();
      return this.stopped?.abort();
    }
    if (m.t === "send" && m.files) {
      if (this.deaf) return;
      return void Promise.all(m.files.map(async (f: Json) => ({ ...f, data: new Uint8Array(await (await fetch(`${this.o.url.replace(/\/$/, "")}/v1/remote/files/${f.id}`, { headers: { authorization: `Bearer ${this.o.key}` } })).arrayBuffer()) }))).then((files: Json[]) => {
        this.files.push(...files);
        if (files.some((f) => f.data.length !== f.size)) return ack(false, "files");
        ack(true);
        const image = (f: Json) => /^image\/(png|jpeg)$/.test(f.type);
        this.item({ kind: "user", text: m.text, images: files.filter(image).length, from: "hic", files: files.filter((f) => !image(f)).map((f) => f.name) });
        return this.onSend(m.text);
      });
    }
    if (m.t === "send") {
      const [, name, rest = ""] = /^\/(\S+)\s*(.*)$/.exec(m.text) ?? [];
      const ran = (why?: string) => this.say({ t: "ack", id: m.id, ok: !why, why, ran: true });
      const c = this.commands().find((c) => c.name === name);
      if (name === "settings") return ran("inpi");
      if (c?.kind === "pi" || c?.kind === "extension") {
        if (name === "name") {
          this.know({ name: rest });
          this.item({ kind: "note", sort: "command", text: `Session renamed to ${rest}` });
        }
        if (c.kind === "extension") this.item({ kind: "note", sort: "command", text: `Ran ${m.text}` });
        if (name === "thinking" || name === "model") {
          const o = c.options.find((o: Json) => o.value === rest);
          if (!o) return ran(name === "model" ? "nomodel" : "level");
          this.know(name === "model" ? { model: o.label, own: rest.startsWith("hic/") } : { level: rest });
          this.item({ kind: "note", sort: name, text: name === "model" ? `Model set to ${o.label}` : `Thinking set to ${rest}` });
          this.offer();
        }
        if (name === "compact") void this.compact();
        ran();
        if (name === "new") void this.renew();
        return;
      }
      ack(true);
      if (this.stopped && /\blater\b/i.test(m.text)) { this.waits.push(m.text); return this.tellWaits(); }
      return this.reads(m.text);
    }
    const q = this.items.find((i) => i.id === m.item && i.kind === "question");
    const answer = m.choice !== undefined ? q?.options[m.choice] : q?.input ? m.text : undefined;
    const waits = this.questions.get(m.item);
    if (!q || !waits || answer === undefined) return ack(false, "answered");
    ack(true);
    this.item({ ...q, answer, by: "hic" });
    this.questions.delete(m.item);
    waits(answer);
  }

  // ---- its folder ----
  /** Written, changed, or gone. */
  file(path: string, what: string | Uint8Array<ArrayBuffer> | null) {
    if (what === null) this.folder.delete(path); else this.folder.set(path, what);
    for (const [to, p] of this.watched) if (p === path || path.startsWith(p && `${p}/`)) this.show(to, p);
    for (const [to, t] of this.trees) this.grow(to, [...t.keys()]);
  }
  /** Tells a tree what is different in these folders. */
  private grow(to: string, paths: string[]) {
    const tree = this.trees.get(to)!;
    const folders = paths.flatMap((path): Json[] => {
      const now = this.listOf(path), was = tree.get(path);
      if (!now) return was === null ? [] : (tree.set(path, null), [{ path, none: path.includes("..") ? "outside" : this.folder.has(path) ? "other" : "missing" }]);
      const list = now.filter((e) => JSON.stringify(was?.get(e.name)) !== JSON.stringify(e)), gone = [...(was?.keys() ?? [])].filter((n) => !now.some((e) => e.name === n));
      tree.set(path, new Map(now.map((e) => [e.name, e])));
      return !was ? [{ path, fresh: true, list }] : list.length || gone.length ? [{ path, list, gone }] : [];
    });
    if (folders.length) this.say({ t: "tree", to, folders });
  }
  /** What is in a folder; null: it's none. */
  private listOf(path: string): Json[] | null {
    const inside = [...this.folder.keys()].filter((p) => !path || p.startsWith(`${path}/`)).map((p) => p.slice(path ? path.length + 1 : 0));
    if (!inside.length && path) return null;
    const dirs = [...new Set(inside.filter((p) => p.includes("/")).map((p) => p.split("/")[0]!))].sort();
    return [...dirs.map((name) => ({ name, dir: true })), ...inside.filter((p) => !p.includes("/")).sort().map((name) => ({ name, size: this.folder.get(path ? `${path}/${name}` : name)!.length }))];
  }
  private show(to: string, path: string) {
    const f = this.folder.get(path), list = f === undefined && this.listOf(path);
    if (/(^|\/)\.env$/.test(path)) return this.say({ t: "file", to, none: { why: "secret", size: 20 } });
    if (f === undefined) return this.say({ t: "file", to, ...(list ? { folder: { list } } : { none: { why: path.includes("..") ? "outside" : "missing" } }) });
    const type = typeof f === "string" ? null : shownType(f);
    if (typeof f !== "string" && !type?.startsWith("image/")) return this.say({ t: "file", to, ...(type ? { media: { size: f.length, v: `${Bun.hash.crc32(f)}`, type } } : { none: { why: "other", size: f.length } }) });
    if (typeof f !== "string") return this.say({ t: "file", to, picture: { size: f.length, v: `${f.length}` } });
    // In pieces, as from a disk far away.
    const size = 24_000, parts = Math.max(1, Math.ceil(f.length / size));
    for (let i = 0; i < parts; i++) setTimeout(() => {
      if (this.watched.get(to) === path && this.folder.get(path) === f) this.say({ t: "file", to, text: { from: i * size, del: 0, add: f.slice(i * size, (i + 1) * size), size: f.length, ...(i === 0 ? { fresh: true } : {}), ...(i === parts - 1 ? { whole: true } : {}) } });
    }, i * 120 * (this.o.pace ?? 1));
  }

  /** Another branch: every page gets everything again. */
  again(items: Json[]) {
    this.items.splice(0, this.items.length, ...items);
    for (const v of this.viewers) this.snapshot(v);
  }

  private snapshot(to: string) {
    let size = 0;
    let from = this.items.length;
    while (from > 0 && (size += JSON.stringify(this.items[from - 1]).length) < SNAPSHOT_BYTES - SNAP_BYTES) from--;
    const parts: Json[][] = [[]];
    let part = 0;
    for (const i of this.items.slice(from)) {
      const s = Buffer.byteLength(JSON.stringify(i));
      if (part + s > SNAP_BYTES && parts.at(-1)!.length) [part] = [0, parts.push([])];
      parts.at(-1)!.push(i);
      part += s;
    }
    parts.forEach((items, n) => this.say({ t: "snap", to, n, items, more: from > 0, last: n === parts.length - 1 }));
  }

  // ---- what a session does ----

  /** A new item, or a new state of one that has an id already. */
  item(i: Json): Json {
    const full = { id: `i${++this.n}`, at: Date.now(), ...i } as Json;
    const at = this.items.findIndex((x) => x.id === full.id);
    if (at < 0) this.items.push(full);
    else this.items[at] = full;
    if (this.viewers.size) this.say({ t: "item", item: full });
    return full;
  }
  add(i: Json, text: string) {
    i.text += text;
    if (this.viewers.size) this.say({ t: "add", id: i.id, text });
  }
  is(state: "working" | "question" | "idle", ended?: "done" | "stopped" | "error") {
    this.state = { state, since: Date.now(), ended };
    this.say({ t: "state", ...this.state, ...this.count() });
  }
  // ---- slash commands ----
  private commands(): Json[] {
    const models = [["hic/nemochonk-nano-95b", "nemochonk-nano-95b"], ["example/large-2", "Large 2"], ["example/small-2", "Small 2"]];
    return [
      { name: "compact", kind: "pi", about: "Summarize the conversation to make room", takes: "what to keep" },
      { name: "thinking", kind: "pi", about: "How much the model thinks", takes: "level", needs: true, now: this.facts.level, options: ["off", "minimal", "low", "medium", "high"].map((value) => ({ value })) },
      { name: "model", kind: "pi", about: "Choose another model", takes: "model", needs: true, now: models.find((m) => m[1] === this.facts.model)?.[0], options: models.map(([value, label]) => ({ value, label })) },
      { name: "name", kind: "pi", about: "Give this session a name", takes: "name", needs: true },
      { name: "new", kind: "pi", about: "Start a new session, shared here too" },
      { name: "deploy", kind: "extension", about: "Put the current branch on the test server" },
      { name: "review", kind: "prompt", about: "Look through the last changes for mistakes" },
      { name: "skill:pdf", kind: "skill", about: "Read, fill in and make PDF files, also scanned ones, with tables and forms that go over several pages" },
    ];
  }
  /** What pi hasn't read yet. */
  /** The to-do list. */
  private todos: Json[] = [];
  private tellTodos() { this.say({ t: "todos", list: this.todos }); }
  todo(list: Json[]) {
    this.todos = list;
    if (this.viewers.size) this.tellTodos();
  }
  private tellWaits() { this.say({ t: "waits", list: this.waits.map((text) => ({ text })) }); }
  private offer() {
    if (this.viewers.size && (this.o.can ?? ["commands"]).includes("commands")) this.say({ t: "commands", list: this.commands() });
  }
  /** The one that /new made. */
  next?: FakePi;
  async renew() {
    this.leave("new");
    await Bun.sleep(1500 * (this.o.pace ?? 1));
    const { id, folder } = this.o.session;
    this.next = new FakePi({ ...this.o, session: { id: `${id}-${Date.now()}`, name: "", folder, after: id } });
    answers(this.next);
    this.next.state = { state: "idle", since: Date.now() };
    await this.next.connect();
  }
  private async compact() {
    this.stopped?.abort();
    this.state = { state: "working", since: Date.now(), room: true };
    this.say({ t: "state", ...this.state, ...this.count() });
    await Bun.sleep(4000 * (this.o.pace ?? 1));
    this.item({ kind: "note", sort: "compacted", text: "Earlier messages were summarized to make room" });
    this.know({ context: { used: 9_800, size: 300_000 } });
    this.is("idle", "done");
  }
  // ---- commands in the background ----
  private count = () => ((this.o.can ?? ["programs"]).includes("programs") ? { running: this.programs.filter((p) => p.state === "running" || p.state === "stopping").length + this.helpers.filter((h) => works(h) && !h.workflow).length + this.flows.filter((f) => !f.ended).length } : {});
  private list() {
    if (this.viewers.size && "running" in this.count()) this.say({ t: "programs", list: this.programs.map(({ out: _, started, ended, cut: __, stays: ___, ...p }) => ({ ...p, ms: (ended ?? Date.now()) - started })) });
  }
  /** A new one, or something else about one. */
  program(p: Program | Omit<Program, "id">, change: Partial<Program> = {}): Program {
    const now = Object.assign("id" in p ? p : { id: `bg-${this.programs.length + 1}`, ...p }, change);
    if (!this.programs.includes(now)) this.programs.push(now);
    if (now.state !== "running" && now.state !== "stopping") now.ended ??= Date.now();
    this.say({ t: "state", ...this.state, ...this.count() });
    this.list();
    return now;
  }
  writes(p: Program, text: string) {
    p.out = (p.out + text).slice(-64 * 1024);
    for (const [to, id] of this.looks) if (id === p.id) this.say({ t: "out", to, text });
  }
  // ---- helpers ----
  private get readies() { return (this.o.can ?? CAN).includes("ready"); }
  private hears(h: Helper) { return h.state !== "stopping" && (works(h) || (this.readies && !h.workflow)); }
  /** Those whose step ends for a message. */
  private readonly cut = new Set<string>();
  private get helps() { return (this.o.can ?? CAN).includes("agents"); }
  /** The steps of the conversation that wait for a reply of a helper. */
  asks: string[] = [];
  private tellHelpers() {
    if (!this.viewers.size || !this.helps) return;
    const flows = this.flows.slice(-5).map((f) => {
      const all = this.helpers.filter((h) => h.workflow === f.id), n = (...s: string[]) => all.filter((h) => s.includes(h.state)).length;
      return { id: f.id, task: f.title, state: f.state, ms: (f.ended ?? Date.now()) - f.started, steps: n("done", "failed", "stopped"), tokens: all.reduce((sum, h) => sum + h.tokens, 0), background: true, call: f.call, flow: { phase: f.phase, total: all.length, done: n("done"), failed: n("failed", "stopped"), running: n("running", "stopping"), waiting: n("waiting") } };
    });
    this.say({ t: "agents", list: [...flows, ...this.helpers.slice(flows.length - 50).map((x) => { const { items: _, started, ended, cut: __, error: ___, keep: ____, ready, ...h } = x; return { ...h, ms: started ? (ended ?? Date.now()) - started : 0, ...(this.readies ? { ready: ready || undefined, tells: this.hears(x) || undefined } : {}) }; })], ...(this.asks.length > 0 ? { asks: this.asks } : {}) });
  }
  /** A new one, or something else about one. */
  helper(h: Helper | (Omit<Helper, "id" | "steps" | "tokens" | "items"> & Partial<Helper>), change: Partial<Helper> = {}): Helper {
    const now = Object.assign("id" in h && this.helpers.includes(h as Helper) ? h : { id: `a${this.helpers.length + 1}`, steps: 0, tokens: 0, items: [], model: "Example Nano", level: h.name === "scout" ? "low" : "high", ...h }, change) as Helper;
    if (!this.helpers.includes(now)) this.helpers.push(now);
    if (now.state === "running") now.started ??= Date.now();
    if (now.steps > 0) now.speed = 48 + ((now.steps * 7 + Number(now.id.slice(1))) % 23);
    if (!works(now)) { now.ended ??= Date.now(); now.started ??= now.ended; delete now.now; }
    const f = this.flows.find((f) => f.id === now.workflow);
    if (f) return this.later(f), now;
    if (change.state || !("id" in h)) this.say({ t: "state", ...this.state, ...this.count() });
    this.tellHelpers();
    return now;
  }
  // ---- scheduled jobs ----
  tellJobs() {
    const now = Date.now();
    if (this.viewers.size && (this.o.can ?? CAN).includes("jobs")) this.say({ t: "jobs", list: this.jobs.map(({ at, last, ...j }) => ({ ...j, next: at && Math.max(0, at - now), last: last && { ago: now - last.at, end: last.end, line: last.line } })) });
  }
  /** A new one, or something else about one. */
  private jobsYet = 0;
  job(j: Job | Omit<Job, "id">, change: Partial<Job> = {}): Job {
    const now = Object.assign("id" in j ? j : { id: `j${++this.jobsYet}`, ...j }, change);
    if (!("id" in j)) this.jobs.push(now);
    this.tellJobs();
    return now;
  }
  /** Messages that helpers haven't read yet, by helper. */
  private readonly told = new Map<string, Json[]>();
  /** It reads them, which it does between two steps. False: there were none. */
  readsTold(h: Helper): boolean {
    const unread = this.told.get(h.id) ?? [];
    this.told.delete(h.id);
    for (const { id: _, waits: __, ...i } of unread) this.does(h, i);
    return unread.length > 0;
  }
  /** A message of the main agent to one. */
  tells(h: Helper, text: string) { this.told.set(h.id, [...(this.told.get(h.id) ?? []), { kind: "user", id: `${h.id}-told-${++this.n}`, at: Date.now(), text, images: 0, from: "pi", by: "agent", waits: true }]); this.steps(h); }
  /** To those who look at it. */
  private steps(h: Helper) {
    for (const [to, id] of this.looks) if (id === h.id) this.say({ t: "agent", to, id, items: [...h.items, ...(this.told.get(id) ?? [])].slice(-100).map((i) => (this.readies ? i : { ...i, by: undefined })), cut: h.cut || h.items.length > 100 || undefined });
  }
  /** Something it said or did, or a new state of that. */
  does(h: Helper, i: Json): Json {
    const full = { id: `${h.id}-${h.items.length + 1}`, at: Date.now(), ...i } as Json;
    const at = h.items.findIndex((x) => x.id === full.id);
    if (at < 0) h.items.push(full); else h.items[at] = full;
    this.steps(h);
    return full;
  }
  // ---- workflows ----
  private soon = new Map<Flow, ReturnType<typeof setTimeout>>();
  /** With so many helpers something always changes: it's told a few times a second. */
  private later(f: Flow) {
    if (!this.soon.has(f)) this.soon.set(f, setTimeout(() => { this.soon.delete(f); this.tellHelpers(); this.grown(f); }, 400 * (this.o.pace ?? 1)));
  }
  flowed(f: Flow, change: Partial<Flow> = {}) {
    Object.assign(f, change);
    if (f.state !== "running" && f.state !== "stopping") f.ended ??= Date.now();
    this.say({ t: "state", ...this.state, ...this.count() });
    this.tellHelpers();
    this.grown(f);
  }
  /** Its tree, to those who look at it: in the order of the script, each with how far it is. */
  private grown(f: Flow) {
    for (const [to, id] of this.looks) if (id === f.id) this.say({ t: "agent", to, id, items: f.items.slice(-100), tree: this.treeOf(f) });
  }
  treeOf(f: Flow): Json[] {
    const below = (parent?: string): Json[] => f.nodes.filter((n) => n.parent === parent).flatMap(({ h, begun, over, ...n }) => {
      if (h?.state === "waiting") return [{ ...n, state: h.state, model: h.model, level: h.level }];
      if (h) return [{ ...n, state: h.state, helper: h.id, ms: h.started ? (h.ended ?? Date.now()) - h.started : 0, steps: h.steps, tokens: h.tokens, model: h.model, level: h.level, speed: h.speed, now: h.now, error: h.error }];
      const kids = below(n.id), leaves = kids.filter((k) => k.kind === "helper" || !kids.some((x) => x.parent === k.id)), is = (s: string) => leaves.some((k) => k.state === s);
      const state = is("stopping") ? "stopping" : is("running") || (begun && !over && !kids.length) ? "running" : is("waiting") || (!over && !f.ended && !leaves.length) ? "waiting" : leaves.length && leaves.every((k) => k.state === "failed") ? "failed" : is("stopped") && f.state === "stopped" ? "stopped" : !over && !f.ended ? "running" : "done";
      const at = (...s: string[]) => kids.filter((k) => k.kind === "helper" && (!s.length || s.includes(k.state as string))).length;
      return [{ ...n, state: n.error && state === "done" ? "failed" : state, count: { total: at(), done: at("done"), failed: at("failed", "stopped"), running: at("running", "stopping"), waiting: at("waiting") } }, ...kids];
    });
    return below();
  }
  /** Runs one in the background. */
  flow(title: string, script: (w: Script) => Promise<string>): Flow {
    const call = this.item({ kind: "tool", tool: "other", name: "workflow", what: title, state: "ok", ms: 4, out: "" });
    const f: Flow = { id: `w${this.flows.length + 1}`, title, state: "running", started: Date.now(), call: call.id, nodes: [], items: [{ kind: "user", id: "task", at: Date.now(), text: title, images: 0, from: "pi" }] };
    this.flows.push(f);
    this.flowed(f);
    void script(new Script(this, f)).then((text) => {
      if (f.state !== "running") return;
      f.items.push({ kind: "text", id: "result", at: Date.now(), text, open: false });
      this.flowed(f, { state: "done" });
    }, (err: Error) => {
      if (f.state !== "running") return;
      f.items.push({ kind: "note", id: "error", at: Date.now(), sort: "error", text: err.message });
      this.flowed(f, { state: "failed" });
    });
    return f;
  }
  /** Gives a task to one and waits for it, or, in the background, until it has begun. `play`: tool, what, ms and how it ended; or a text. */
  async help(task: string, play: Play, o: { name?: string; background?: true; fails?: string } = {}): Promise<void> {
    const call = this.item({ kind: "tool", tool: "other", name: "agent", what: task, state: "running" });
    if (!this.helps) return void this.item({ ...call, state: "ok", ms: 0, out: "It's done." });
    const h = this.helper({ task, name: o.name, background: o.background, call: call.id, state: "waiting" });
    const stop = this.stopped?.signal;
    const work = () => this.works(h, play, () => !o.background && !!stop?.aborted, o.fails);
    if (o.background) {
      this.item({ ...call, state: "ok", ms: 3, out: `It works in the background as ${h.id}.` });
      return void work();
    }
    await work();
    while (h.state === "stopping") await Bun.sleep(20);
    if (stop?.aborted && works(h)) this.helper(h, { state: "stopped" });
    const last = h.items.findLast((i) => i.kind === "text");
    this.item({ ...call, state: h.state === "done" ? "ok" : "error", ms: h.ended! - h.started!, out: h.state === "done" ? last?.text : (o.fails ?? "It was stopped.") });
    if (stop?.aborted) throw new Error("stopped");
  }
  /** Once it's its turn, it does all of `play`. */
  async works(h: Helper, play: Play, ends: () => boolean, fails?: string, again = false): Promise<void> {
    const { task } = h;
    if (again) { h.started = Date.now() - (h.ended! - h.started!); delete h.ended; this.helper(h, { state: "waiting", ready: false }); }
    const over = () => !works(h) || h.state === "stopping" || ends();
    const sleep = async (ms: number) => { for (const end = Date.now() + ms * (this.o.pace ?? 1); Date.now() < end && !over() && !this.cut.has(h.id); ) await Bun.sleep(20); };
    while (!over() && this.helpers.filter((x) => x.state === "running" || x.state === "stopping").length >= AT_ONCE) await Bun.sleep(20);
    if (over()) return;
    this.helper(h, { state: "running" });
    if (!again) this.does(h, { kind: "user", text: task, images: 0, from: "pi", by: "agent" });
    for (const p of [...play, null]) {
      if (over()) return;
      this.cut.delete(h.id);
      if (this.readsTold(h)) this.does(h, { kind: "text", text: "All right, I'll see to that too.", open: false });
      if (p === null) break;
      if (typeof p === "string") {
        const words = p.split(/(?<=\s)/), i = this.does(h, { kind: "text", text: "", open: true });
        for (let n = 0; n < words.length && !over(); n += 12) { await sleep(400); this.does(h, { ...i, text: words.slice(0, n + 12).join("") }); }
        this.does(h, { ...i, text: p, open: false });
        continue;
      }
      const [tool, what, ms, end = {}] = p;
      if (tool === "thinking") {
        const i = this.does(h, { kind: "thinking", text: what, open: true });
        this.helper(h, { now: undefined });
        await sleep(ms);
        this.does(h, { ...i, open: false, ms });
        continue;
      }
      const i = this.does(h, { kind: "tool", tool, name: end.name ?? NAMES[tool] ?? tool, what, state: "running" });
      this.helper(h, { now: { tool, what }, steps: h.steps + 1, tokens: h.tokens + 1900 + what.length * 40 });
      await sleep(ms);
      this.does(h, { ...i, ms: this.cut.has(h.id) ? Date.now() - i.at : ms, state: over() || this.cut.has(h.id) ? "error" : "ok", ...(over() || this.cut.has(h.id) ? {} : end) });
    }
    if (!over() && fails) { this.does(h, { kind: "note", sort: "error", text: fails }); this.helper(h, { state: "failed", error: fails }); }
    else if (!over()) this.helper(h, { state: "done", ready: h.keep });
  }
  know(f: Json) {
    this.facts = { ...this.facts, ...f };
    this.say({ t: "facts", ...f });
  }
  /** Throws "stopped" when the owner stops it meanwhile. */
  async wait(ms: number) {
    const stop = this.stopped?.signal;
    await Promise.race([Bun.sleep(ms * (this.o.pace ?? 1)), new Promise((done) => stop?.addEventListener("abort", done, { once: true }))]);
    if (stop?.aborted) throw new Error("stopped");
  }
  /** Text as a model writes it, joined for 100 ms. */
  async write(kind: "text" | "thinking", text: string, wordsAtOnce = 6) {
    const since = Date.now();
    const i = this.item({ kind, text: "", open: true });
    const words = text.split(/(?<=\s)/);
    try {
      for (let n = 0; n < words.length; n += Math.ceil(wordsAtOnce)) {
        await this.wait(wordsAtOnce < 1 ? 1000 : 100);
        this.add(i, words.slice(n, n + Math.ceil(wordsAtOnce)).join(""));
      }
    } finally {
      this.item({ ...i, open: false, ...(kind === "thinking" ? { ms: Date.now() - since } : {}) });
    }
  }
  /** A call as the model writes it: its text comes line by line, the end of it every 400 ms. Then it's an item for `tool`. */
  async draft(tool: "run" | "write" | "edit", what: string, text: string, linesAtOnce = 6): Promise<Json> {
    const lines = text.split("\n"), i: Json = this.item({ kind: "tool", tool, name: NAMES[tool] ?? tool, what: "", state: "running", writing: true });
    for (let n = linesAtOnce; n < lines.length + linesAtOnce; n += linesAtOnce) {
      await this.wait(400);
      const some = lines.slice(0, n), signs = (s: string) => some.filter((l) => l.startsWith(s)).length;
      this.item({ ...i, what, out: some.slice(-60).join("\n"), cut: some.length > 60 || undefined, ...(tool === "write" ? { add: some.length } : tool === "edit" ? { add: signs("+"), del: signs("-") } : {}) });
    }
    return { id: i.id, at: i.at };
  }
  async tool(tool: string, what: string, ms: number, end: Json = {}, drafted: Json = {}) {
    const i = this.item({ kind: "tool", tool, name: NAMES[tool] ?? tool, what, state: "running", ...drafted });
    let state = "error";
    try {
      await this.wait(ms);
      state = end.state ?? "ok";
    } finally {
      this.item({ ...i, ms, ...(state === "ok" || end.state ? end : {}), state });
      // What it wrote is there, unless the folder has something at that path.
      if (state === "ok" && (tool === "write" || tool === "edit") && !this.folder.has(what)) this.file(what, code(what.slice(what.lastIndexOf("/") + 1), end.lines ?? end.add ?? 1));
    }
  }
  /** Waits for an answer; from the page only, as nobody sits here. */
  async ask(title: string, options: string[], input = false, text = ""): Promise<string> {
    const i = this.item({ kind: "question", title, text, options, input });
    this.is("question");
    const answer = await new Promise<string>((done, stop) => {
      this.questions.set(i.id, done);
      this.stopped?.signal.addEventListener("abort", () => (this.questions.delete(i.id), stop(new Error("stopped"))));
    });
    this.is("working");
    return answer;
  }
  /** One turn: works, then it's your turn again. */
  async turn(play: () => Promise<void>) {
    this.stopped?.abort();
    const mine = (this.stopped = new AbortController());
    this.is("working");
    let ended: "done" | "stopped" | "error" = "done";
    try {
      await play();
    } catch (err) {
      ended = mine.signal.aborted ? "stopped" : "error";
    }
    if (this.stopped !== mine) return;
    this.stopped = null;
    const next = this.waits.shift();
    if (next !== undefined) { this.reads(next); return this.tellWaits(); }
    this.is("idle", ended);
  }
}

/** What a script can do, as in the package. Each call knows where in the tree it is. */
export class Script {
  private phaseId?: string;
  constructor(private readonly p: FakePi, private readonly f: Flow, private readonly at?: Branch, private readonly step?: number) {}
  private add(b: Omit<Branch, "id" | "parent" | "step">): Branch {
    const n: Branch = { id: `n${this.f.nodes.length + 1}`, parent: this.at?.id ?? this.phaseId, step: this.step, ...b };
    this.f.nodes.push(n);
    return n;
  }
  phase(title: string) {
    this.end();
    this.f.phase = title;
    this.phaseId = undefined;
    this.phaseId = this.add({ kind: "phase", title, begun: true }).id;
    this.log(title);
  }
  end() { const was = this.f.nodes.find((n) => n.id === this.phaseId); if (was) was.over = true; }
  log(text: string) { this.f.items.push({ kind: "note", id: `log${this.f.items.length}`, at: Date.now(), sort: "other", text }); this.p.flowed(this.f); }
  /** Throws when it doesn't end well. `was`: it's over already, after so many seconds. */
  async agent(task: string, play: Play = [], o: { name?: string; fails?: string; was?: number } = {}): Promise<void> {
    const { p, f } = this;
    if (f.state !== "running") throw new Error("stopped");
    const over = o.was === undefined ? {} : { state: o.fails ? "failed" as const : "done" as const, started: f.started - o.was * 1000, ended: f.started, steps: 2 + (o.was % 7), tokens: o.was * 390, error: o.fails };
    const h = p.helper({ task, name: o.name, workflow: f.id, state: "waiting", ...over });
    this.add({ kind: "helper", title: task, h });
    if (o.was !== undefined) p.does(h, { kind: "text", text: "It's all in order there.", open: false });
    else await p.works(h, play, () => false, o.fails);
    while (h.state === "stopping") await Bun.sleep(20);
    if (h.state !== "done") throw new Error(o.fails ?? "stopped");
  }
  /** All at once. One that fails is null for the script, which goes on. */
  async parallel(items: ReadonlyArray<[title: string, run: (w: Script) => Promise<void>]>) {
    const group = this.add({ kind: "parallel", title: "", begun: true, n: items.length });
    await Promise.all(items.map(async ([title, run]) => {
      const n = new Script(this.p, this.f, group).add({ kind: "item", title });
      await run(new Script(this.p, this.f, n)).catch((err: Error) => void (n.error = err.message));
      n.over = true;
    }));
    group.over = true;
  }
  /** Each item goes through the steps on its own. */
  async pipeline(items: readonly string[], ...steps: Array<(w: Script, item: string, i: number) => Promise<void>>) {
    const group = this.add({ kind: "pipeline", title: "", begun: true, steps: steps.length, n: items.length });
    const all = items.map((title) => new Script(this.p, this.f, group).add({ kind: "item", title }));
    await Promise.all(all.map(async (n, i) => {
      for (const [k, step] of steps.entries()) {
        n.step = k + 1;
        n.begun = true;
        if (!(await step(new Script(this.p, this.f, n, k + 1), items[i]!, i).then(() => true, (err: Error) => void (n.error = err.message)))) break;
      }
      n.over = true;
    }));
    group.over = true;
  }
}

const NAMES: Record<string, string> = { run: "bash", list: "ls", search: "web_search", page: "fetch_content" };

// ---- what they play ----

const DIFF = `--- src/auth/login.ts
-  if (user.password == given) return user;
+  if (await verify(given, user.hash)) return user;`;
const ANSWER = `I found it. The form sends the password **before** the page has a token, so the first try always fails.

1. The token is asked for when the page opens.
2. The button waits for it.

\`\`\`ts
const token = await ready;
await signIn(email, password, token);
\`\`\`

Run \`bun test\` to see it pass. <b>This isn't bold</b>, it's what was in the file.
`;
const RESULTS = [
  { title: "Bun 1.4: what's new", url: "https://bun.sh/blog", text: "SQLite got faster, and WebSockets have fewer copies.", date: "2026-10-02" },
  { title: "WebSocket: MDN", url: "https://developer.mozilla.org/en-US/docs/Web/API/WebSocket", text: "The WebSocket object provides the API for creating and managing a connection to a server.", date: "2026-08-14" },
  { title: "RFC 6455: The WebSocket Protocol", url: "https://www.rfc-editor.org/rfc/rfc6455", text: "The protocol enables two-way communication between a client and a remote host.", date: "2011-12-01" },
];

export const normal = async (p: FakePi) => {
  await p.write("thinking", "The login fails only the first time, so something isn't there yet when the form is sent. I'll look at the form and at what the server expects.");
  await p.tool("find", "src/**/login*", 300, { lines: 3, out: "src/auth/login.ts\nsrc/auth/login.test.ts\nsrc/ui/LoginForm.tsx" });
  await p.tool("read", "src/auth/login.ts", 200, { lines: 84 });
  await p.tool("edit", "src/auth/login.ts", 400, { add: 1, del: 1, out: DIFF });
  await p.tool("write", "src/auth/ready.ts", 300, { add: 22, out: `${Array.from({ length: 21 }, (_, i) => (i % 7 === 6 ? "" : `export const ready${i} = await token(${i});`)).join("\n")}\n// done\n` });
  await p.tool("run", "bun test src/auth", 2500, { out: "bun test v1.4.5\n\n 12 pass\n 0 fail\nRan 12 tests across 2 files. [310.00ms]" });
  await p.write("text", ANSWER);
  p.know({ context: { used: p.facts.context.used + 3100, size: 300_000 } });
};
export const search = async (p: FakePi) => {
  await p.tool("search", "bun websocket backpressure", 1200, { results: RESULTS });
  await p.tool("search", "websocket ping interval behind a proxy", 900, { results: RESULTS.slice(1) });
  await p.tool("page", "https://www.rfc-editor.org/rfc/rfc6455", 1500, { page: { url: RESULTS[2]!.url, title: RESULTS[2]!.title }, lines: 3977 });
  await p.tool("search", "a search that finds nothing", 500, { results: [] });
  await p.write("text", `A server can send a ping at any time, and the other side has to answer it ([RFC 6455](${RESULTS[2]!.url})). In browsers there is no way to send one yourself ([MDN](${RESULTS[1]!.url})), so programs send a small message of their own.\n`);
};
/** What a model does most of the time: a text, and then it writes files. */
const writes = async (p: FakePi) => {
  const code = Array.from({ length: 140 }, (_, i) => `export const step${i} = (value: number): number => value * ${i} + ${i % 7}; // step ${i}`).join("\n");
  await p.write("text", "The table needs its own file, so I'll write that first.");
  await p.tool("write", "src/table/steps.ts", 60, { add: 140, out: code.slice(0, 8000), cut: true }, await p.draft("write", "src/table/steps.ts", code, 8));
  await p.tool("edit", "src/table/index.ts", 60, { add: 12, del: 12, out: DIFF }, await p.draft("edit", "src/table/index.ts", Array.from({ length: 12 }, (_, i) => `-const old${i} = ${i};`).concat(Array.from({ length: 12 }, (_, i) => `+const next${i} = step${i}(${i});`)).join("\n"), 4));
  const script = `python3 - <<'E'\n${Array.from({ length: 40 }, (_, i) => `print("check ${i}", ${i} * 2)`).join("\n")}\nE`;
  await p.tool("run", script, 1500, { out: Array.from({ length: 40 }, (_, i) => `check ${i} ${i * 2}`).join("\n") }, await p.draft("run", "python3 - <<'E'", script));
  await p.write("text", "All of it is there, and the checks pass.");
};
const long = async (p: FakePi) => {
  const lines = Array.from({ length: 400 }, (_, i) => `[${String(i + 1).padStart(3)}/400] compiling module ${i + 1} with a rather long name, so that the line has to break or scroll on a phone`).join("\n");
  await p.tool("run", "make -j8 all && ./scripts/check-everything.sh --with-a-very-long-option=yes --and-another-one=/a/path/that/goes/on/and/on", 3000, { out: lines.slice(-8000), cut: true, lines: 400 });
  await p.tool("run", "ls /nowhere", 100, { state: "error", out: "ls: cannot access '/nowhere': No such file or directory" });
  await p.write("text", Array.from({ length: 60 }, (_, i) => `**Step ${i + 1}.** Everything was built, and the checks of module ${i + 1} passed without a warning.`).join("\n\n"), 20);
};
const questions = async (p: FakePi) => {
  await p.write("text", "Before I change the schema I need to know where it runs.\n");
  const db = await p.ask("Which database?", ["SQLite", "PostgreSQL", "Neither, keep the files"], false, "The tables are made differently in each.");
  await p.write("text", `${db} it is.\n`);
  const name = await p.ask("What should the table be called?", [], true);
  await p.write("text", `Done: the table is called \`${name}\`.\n`);
};

type Play = Array<string | [string, string, number, Json?]>;
const LOOKS_AT_PRICES: Play = [
  ["thinking", "Prices are in cents in the database, so rounding should only happen where they're shown. I'll look for it.", 1500],
  ["search", "round half even money javascript", 1800, { results: RESULTS.slice(0, 2) }],
  ["find", "src/**/*.ts Math.round", 1500, { lines: 4, out: "src/lib/money.ts\nsrc/lib/format.ts\nsrc/pages/Basket.tsx\nserver/routes.ts" }],
  ["read", "src/lib/money.ts", 2200, { lines: 64 }], ["read", "src/pages/Basket.tsx", 2500, { lines: 212 }],
  ["run", "bun test src/lib/money.test.ts", 4000, { out: "bun test v1.4.5\n\n 8 pass\n 1 fail\nRan 9 tests across 1 file. [120.00ms]" }],
  "A price is rounded in `src/lib/money.ts` and again in `src/pages/Basket.tsx`, line 88.\n\n- With one item both give the same\n- From three items on the sum can be **one cent** off\n\nTaking away the second one is enough.",
];
const LOOKS_AT_TESTS: Play = [["list", "tests", 900, { lines: 3 }], ["read", "tests/basket.spec.ts", 2600, { lines: 140 }], ["read", "tests/checkout.spec.ts", 2600, { lines: 231 }], "The basket has 14 tests. None of them has more than one item, so the wrong sum was never seen."];
/** Two phases: a pipeline whose items have what they find checked by several at once, and one that puts it together. */
const checksTheShop = async (w: Script): Promise<string> => {
  w.phase("Look at how it's built");
  await w.agent("Say which parts the shop has and how they belong together", [["list", "src", 900, { lines: 24 }], ["read", "docs/how-the-checkout-works.md", 1600, { lines: 120 }], "Four parts: the basket, the checkout, the vouchers and the sign-in."]);
  w.phase("Find and check");
  w.log("4 parts to look at, each bug gets 2 opinions");
  const slow = LOOKS_AT_PRICES;
  await w.pipeline(["src/basket", "src/checkout", "src/vouchers", "src/sign-in"],
    (w, part, i) => w.agent(`Look for bugs in ${part}`, i === 3 ? [["read", "src/sign-in/form.ts", 1500, { lines: 84 }]] : i ? LOOKS_AT_TESTS : slow, i === 3 ? { fails: "The provider didn't answer: 503 model_unavailable" } : { name: "reviewer" }),
    (w, part) => w.parallel([
      ["", (w) => w.agent(`Is it real? Try the bug in ${part}`, [["run", "bun test tests/basket.spec.ts", 5200, { out: "1 fail" }], "It's real."])],
      ["", (w) => w.agent(`Is it real? Read what ${part} should do`, [["read", "docs/how-the-checkout-works.md", 4100, { lines: 120 }], ["search", "rounding prices per item or per sum", 2400, { results: RESULTS }], "It's real: the docs say once."])],
    ]),
    async (w, part, i) => {
      await w.agent(`Write down the bug in ${part}`, [["write", "notes/bugs.md", 2600, { add: 9 }]]);
      if (i === 1) throw new Error("TypeError: bug.line is undefined"); // the script's own mistake: the helper was done
    },
  );
  w.phase("Put it together");
  await w.agent("Order the bugs by how many people they concern", [["read", "notes/bugs.md", 1800, { lines: 27 }], "First the basket, then the vouchers."]);
  w.end();
  return "**2 of 3 bugs are real.**\n\n1. `src/basket`: the price is rounded once for each item and once more for the sum.\n2. `src/vouchers`: a voucher counts again after going back.\n\nThe sign-in couldn't be looked at: the provider didn't answer.";
};
/** Jobs in all states. The first one runs now and again; each time it ends in another way. */
async function schedules(p: FakePi) {
  const now = Date.now(), min = 60_000, hour = 60 * min;
  p.job({ name: "Wait for the release", when: "every hour", where: "branch", state: "over", runs: 6, most: 6, last: { at: now - 3 * hour, end: "merge", line: "Version 2.2.0 is out, and its notes name the bug" } });
  p.job({ name: "Ask the payment service for its sums", when: "every 2 hours", where: "fresh", state: "waiting", at: now + 95 * min, runs: 4, last: { at: now - 25 * min, end: "failed", line: "The provider didn't answer: 503 model_unavailable" } });
  p.job({ name: "Plan of the week", when: "every Monday and Thursday at 09:00", where: "branch", state: "waiting", at: now + 50 * hour, runs: 0, most: 8 });
  p.job({ name: "Look through the reports of the night", when: "every day at 08:30", where: "fresh", state: "waiting", at: now + 14 * hour + 20 * min, runs: 12, last: { at: now - 9 * hour, end: "report", line: "Two new reports: a sum that is a cent off, and a voucher that counted twice after somebody went back a page" } });
  p.job({ name: "Queue of the image service", when: "every 10 minutes", where: "fresh", state: "waiting", at: now + 4 * min + 5000, runs: 3, most: 10, last: { at: now - 6 * min, end: "nothing", line: "18 pictures wait, 21 last time" } });
  const build = p.job({ name: "Watch the build", when: "every 45 seconds", where: "branch", state: "waiting", at: now + 14_000, runs: 0, most: 40 });
  const ends = [["nothing", "Build 412 still runs, 6 of 9 steps are done"], ["report", "Build 412 passed after 7 min"], ["merge", "Build 413 fails in the sign-in"]] as const;
  for (let n = 0; p.jobs.includes(build); n++) {
    while (Date.now() < build.at!) await Bun.sleep(100);
    if (!p.jobs.includes(build)) return;
    const [end, line] = ends[n % 3]!, at = Date.now(), bad = n % 3 === 2;
    const h = p.helper({ task: "Look at the newest build of the shop and say whether it passed", state: "waiting" });
    p.job(build, { state: "running", helper: h.id, at: undefined });
    await p.works(h, [["run", "gh run list --limit 1", 3500, { out: bad ? "failed  Build 413  main" : "running  Build 412  main" }], ["thinking", "I compare it with the note of the last run.", 2500], ["other", "", 900, { name: "run_context", out: "Your own steps: 1,900 tokens. A merge fits." }], ["other", end, 700, { name: "run_decide", out: "It's over." }]], () => false);
    p.job(build, { state: "waiting", helper: undefined, at: at + 45_000, runs: build.runs + 1, last: { at: Date.now(), end: h.state === "stopped" ? "failed" : end, line: h.state === "stopped" ? "It was stopped" : line } });
    if (h.state !== "stopped" && end !== "nothing") p.item({ kind: "note", sort: "other", text: `Scheduled job "${build.name}": ${line}` });
  }
}
const again = (n: number, play: Play): Play => Array.from({ length: n }, () => play).flat();

export function answers(p: FakePi) {
  p.onSend = (text) => void p.turn(async () => {
    const t = text.toLowerCase();
    if (/\bslow\b/.test(t)) await p.write("text", "This comes one word at a time, so that there is time to look at it, to scroll, to close the page and to open it again.", 0.5);
    else if (/\blong\b/.test(t)) await long(p);
    else if (/\bfiles\b/.test(t)) await writes(p);
    else if (/\bpause\b/.test(t)) { // as with a package that doesn't tell of calls while they're written
      const i = p.item({ kind: "text", text: "", open: true });
      p.add(i, "Now I'll write the file. ");
      await p.wait(6000);
      p.item({ ...i, open: false });
      await p.tool("write", "src/table/steps.ts", 60, { add: 140 });
    }
    else if (/\bsearch\b/.test(t)) await search(p);
    else if (/\bask\b/.test(t)) await questions(p);
    else if (/\bhelper\b/.test(t)) {
      await p.help("Look for places where a price is rounded twice", LOOKS_AT_PRICES);
      await p.write("text", "Prices are rounded twice in one place.");
    } else if (/\bworkflow\b/.test(t)) {
      p.flow("Find bugs in the shop and check each one", checksTheShop);
      await p.write("text", "It works in the background. I'll tell you what it finds.\n");
    } else if (/\bjobs\b/.test(t)) {
      await p.tool("other", "create Watch the build", 400, { out: "j6: every 45 seconds, at most 40 runs." }, { name: "schedule" });
      void schedules(p);
      await p.write("text", "I look at the build every 45 seconds, at most 40 times. You can stop it in the panel, or tell me to.\n");
    } else if (/\bhelp\b/.test(t)) {
      await Promise.all([p.help("Look for places where a price is rounded twice", LOOKS_AT_PRICES), p.help("Read the tests of the basket", LOOKS_AT_TESTS, { name: "reviewer" })]);
      await p.write("text", "Both are back: prices are rounded twice in one place.");
    }
    else if (/\bstart\b/.test(t)) {
      const one = p.program({ command: "bun test --watch src/auth", state: "running", started: Date.now(), out: "bun test v1.4.5\n" });
      setTimeout(() => { p.writes(one, "\n 11 pass\n 1 fail\n"); p.program(one, { state: "failed", code: 1 }); }, 12_000);
      await p.write("text", "The tests run in the background now.\n");
    } else if (/\bfail\b/.test(t)) {
      p.item({ kind: "note", text: "The provider didn't answer: 503 model_unavailable", sort: "error" });
      throw new Error("failed");
    } else if (/\baway\b/.test(t)) {
      await p.write("text", "I'll look at the sums first.");
      const line = p.item({ kind: "note", sort: "other", text: "HIC is restarting, waiting…" });
      await p.wait(6000);
      p.item({ ...line, text: "HIC was back after 6 s" });
      await p.write("text", "They were right all along.");
    } else if (/\bbye\b/.test(t)) p.leave("closed");
    else if (/\brenew\b/.test(t)) void p.renew();
    else if (/\bskill\b/.test(t)) {
      const read = (what: string, lines: number) => p.item({ kind: "tool", tool: "read", name: "read", what, state: "ok", ms: 30, lines });
      read("C:\\Users\\Ada\\.pi\\agent\\skills\\pdf\\SKILL.md", 48);
      read("C:\\Users\\Ada\\.pi\\agent\\skills\\pdf\\pages\\forms.md", 120);
      read("src/skills/list.ts", 12);
      await p.write("text", "I know how to do it now.\n");
    }
    else await normal(p);
  });
}

/** A project as one has it when coding: many files, folders in folders, long names. */
const code = (name: string, lines: number) => Array.from({ length: lines }, (_, i) => (i % 9 === 0 ? `/** Part ${i / 9 + 1} of ${name}. */` : i % 9 === 8 ? "" : `export const ${name.replace(/\W+/g, "_")}_${i} = (n: number) => n * ${i} + ${lines};`)).join("\n") + "\n";
const PROJECT: Record<string, string> = Object.fromEntries([
  ["src", "main.tsx app.tsx router.ts index.css env.d.ts"], ["src/components", "Button.tsx Dialog.tsx Menu.tsx Table.tsx TableHeaderWithSortAndFilter.tsx Tooltip.tsx index.ts"],
  ["src/components/chart", "Axis.tsx Bars.tsx Legend.tsx Line.tsx scale.ts scale.test.ts"], ["src/hooks", "use-media.ts use-now.ts use-storage.ts"],
  ["src/pages", "Basket.tsx Checkout.tsx Home.tsx Product.tsx SignIn.tsx"], ["src/pages/admin", "Orders.tsx Stock.tsx Users.tsx"], ["src/pages/admin/reports/monthly", "Report.tsx export-to-csv.ts report.test.ts"],
  ["src/lib", "api.ts format.ts format.test.ts money.ts session.ts"], ["server", "index.ts db.ts mail.ts routes.ts"], ["server/migrations", "001-users.sql 002-orders.sql 003-stock.sql 010-reports.sql"],
  ["tests", "basket.spec.ts checkout.spec.ts sign-in.spec.ts"], ["docs", "api.md deploy.md how-the-checkout-works.md"], [".github/workflows", "check.yml deploy.yml"], ["scripts", "build.sh seed.ts"],
].flatMap(([dir, names]) => names!.split(" ").map((n, i) => [`${dir}/${n}`, n.endsWith(".md") ? `# ${n}\n\nWhat is good to know about **${n}**.\n\n- One\n- Two\n` : code(n, 20 + ((n.length * 37 + i * 53) % 400))])));
const FOLDER: Record<string, string> = {
  ...PROJECT, "tsconfig.json": "{}\n", "vite.config.ts": code("vite.config", 24), "bun.lock": code("lock", 3000), ".gitignore": "node_modules\ndist\n",
  "README.md": "# The site\n\nBuilt with **Vite**. To begin:\n\n```sh\nbun install\nbun run dev\n```\n\n| Folder | What |\n|---|---|\n| `src` | the pages |\n| `public` | pictures |\n",
  "src/main.ts": Array.from({ length: 90 }, (_, i) => `export const part${i} = (n: number) => n + ${i}; // part ${i}`).join("\n") + "\n",
  "src/pages/index.html": "<!doctype html>\n<title>The site</title>\n<h1>Hello</h1>\n",
  "src/pages/deep/er/still.css": "h1 { color: teal; }\n",
  "src/log.txt": Array.from({ length: 9000 }, (_, i) => `${i} a line of a long log that has no end`).join("\n"),
  "public/mark.svg": "<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 40 40'><circle cx='20' cy='20' r='16' fill='teal'/></svg>",
  "package.json": '{\n  "name": "site",\n  "private": true\n}\n', ".env": "KEY=made-up", "empty.txt": "",
};
const history = (p: FakePi, text: string) => p.item({ kind: "user", text, images: 0, from: "pi" });

const SESSIONS: Record<string, { name: string; folder: string; play: (p: FakePi) => Promise<void> }> = {
  working: { name: "Fix the login form", folder: "~/projects/shop", play: async (p) => {
    for (;;) {
      history(p, "The login fails the first time, every time. Why?");
      await p.turn(() => normal(p));
      await Bun.sleep(8000);
      if (p.items.length > 300) p.items.splice(0, 100);
    }
  } },
  question: { name: "Move the notes into a database", folder: "~/projects/notes", play: async (p) => { history(p, "Put my notes into a database"); await p.turn(() => questions(p)); } },
  idle: { name: "Tidy up the build", folder: "~/projects/site", play: async (p) => {
    for (const [path, what] of Object.entries(FOLDER)) p.file(path, what);
    p.file("public/logo.png", picture(640, 400, 20));
    p.file("public/favicon.png", picture(16, 16, 20));
    const asked = p.item({ kind: "user", text: "What's wrong in this picture?", images: 2, from: "pi" });
    for (const n of [0, 1]) p.pictures.set(`${asked.id} ${n}`, n ? picture(16, 16, 260) : picture(500, 300, 200));
    p.item({ kind: "thinking", text: "Two pictures: the first is the page, the second the log.", open: false, ms: 4200 });
    p.item({ kind: "text", text: `## What I see\n\n- The page is **empty**\n- The log has one error\n\n${ANSWER}`, open: false });
    p.item({ kind: "note", text: "The conversation was made shorter to fit", sort: "compacted" });
    p.item({ kind: "note", text: "nemochonk-nano-95b, thinking high", sort: "model" });
    p.item({ kind: "tool", tool: "run", name: "bash", what: "npm run build", state: "error", ms: 5100, out: "Error: Cannot find module './missing'" });
    for (const [n, w, h] of [[1, 900, 560], [1, 24, 24], [3, 420, 900]] as const) {
      const files = Array.from({ length: n }, (_, i) => {
        if (i === 1) p.item({ kind: "thinking", text: "The next one is lower.", open: false, ms: 1400 });
        return p.item({ kind: "tool", tool: "read", name: "read", what: `/tmp/shot-${i + 1}.png`, state: "ok", images: 1 });
      });
      files.forEach((f, i) => p.pictures.set(`${f.id} 0`, picture(w, h - i * 200, 100 * i + n * 40)));
      p.item({ kind: "text", text: n === 1 ? "The page is there, but its header is too high." : "On a phone all three look right.", open: false });
    }
    for (const [tool, what, add, del] of [["edit", "src/pages/Checkout.tsx", 12, 4], ["write", "src/components/chart/Legend.tsx", 48, 0], ["edit", "src/lib/money.ts", 3, 3], ["edit", "server/routes.ts", 9, 1]] as const) p.item({ kind: "tool", tool, name: tool, what, state: "ok", ms: 40, add, del, out: "" });
    p.item({ kind: "question", title: "Delete the old build folder?", text: "", options: ["Yes", "No"], input: false, answer: "Yes", by: "pi" });
    for (const what of ["list build", "get https://hic.example/artifacts/artAbCdEf0123456789", "get notes/build-plan.md", "publish docs/build.md"]) p.item({ kind: "tool", tool: "other", name: "artifact", what, state: "ok", ms: 90 });
    p.item({ kind: "tool", tool: "other", name: "artifact", what: "publish .env", state: "error", ms: 4, out: ".env is a file for passwords or keys, so it can't be published" });
    p.item({ kind: "tool", tool: "other", name: "notification_settings", what: "", state: "ok", ms: 60, out: "Right now (the user can change it at any time, in HIC, under Settings, Notifications):\n- Devices that get notifications: 2\nA message with notify would be sent." });
    p.item({ kind: "tool", tool: "other", name: "notify", what: "The build fails: 2 tests in login", state: "ok", ms: 240, out: "Sent to 2 devices." });
    p.item({ kind: "tool", tool: "other", name: "notify", what: "The build is done", state: "ok", ms: 90, out: "Not sent: the user is at this session in HIC right now, so they see what you write." });
    p.item({ kind: "text", text: "The old folder is gone. Shall I write the new config?", open: false });
    p.is("idle", "done");
  } },
  search: { name: "How to keep a WebSocket open", folder: "~/projects/notes", play: async (p) => { history(p, "How do I keep a WebSocket open behind a proxy?"); await p.turn(() => search(p)); } },
  long: { name: "A very long session with a name that doesn't fit into one line of a phone, or of the list either", folder: "~/work/clients/a-company-with-a-long-name/monorepo/packages/frontend", play: async (p) => {
    for (let i = 0; i < 900; i++) {
      history(p, `Question ${i + 1}`);
      p.item({ kind: "tool", tool: "run", name: "bash", what: `make part-${i + 1}`, state: "ok", ms: 900, out: `line of output ${i}\n`.repeat(100) });
      p.item({ kind: "text", text: `Answer ${i + 1}. ${"It goes on for a while. ".repeat(80)}`, open: false });
    }
    await p.turn(() => long(p));
  } },
  drops: { name: "On the train", folder: "~/projects/maps", play: async (p) => {
    history(p, "Draw the route");
    void p.turn(async () => { for (let i = 1; i < 500; i++) await p.write("text", `Station ${i} is on the map now.\n`, 1); });
    for (;;) {
      await Bun.sleep(20_000);
      p.drop();
    }
  } },
  programs: { name: "Speed up the shop", folder: "~/projects/shop", play: async (p) => {
    const ago = (s: number) => Date.now() - s * 1000;
    history(p, "Start the server and the tests, and then look at the slow page");
    p.program({ command: "npm run build", state: "done", started: ago(1900), ended: ago(1816), out: "vite v7.3.1 building for production...\n✓ 412 modules transformed.\n✓ built in 1m 24s\n" });
    p.program({ command: "npx playwright test --project=chromium tests/checkout.spec.ts tests/basket.spec.ts tests/sign-in.spec.ts", state: "failed", code: 1, started: ago(1500), ended: ago(1481), out: "Running 14 tests using 4 workers\n\n  1) checkout.spec.ts:31:5 › pays with a card\n\n    Error: expected 200, got 500\n\n  1 failed\n  13 passed (18.7s)\n" });
    const dev = p.program({ command: "npm run dev", state: "running", started: ago(1470), watched: true, out: "> shop@2.1.0 dev\n> vite\n\n  VITE v7.3.1  ready in 412 ms\n\n  ➜  Local:   http://localhost:5173/\n  ➜  Network: use --host to expose\n" });
    p.program({ command: "psql -f migrate.sql", state: "running", started: ago(200), left: true, stays: true, out: "Password for user shop: " });
    const noisy = p.program({ command: "tail -f logs/access.log | grep -v health", state: "running", started: ago(65), out: "", cut: true });
    p.program({ command: 'monitor "error|failed": npm run dev', monitor: true, state: "running", started: ago(60), out: "Watches bg-3: npm run dev\nFor: error|failed\n\nA branch of the conversation looks at new lines first\n2 looks so far\n\nLast look 14:05: nothing new\n\nNote for the next look: ECONNREFUSED 6379 is known, redis isn't running here" });
    p.item({ kind: "tool", tool: "other", name: "monitor", what: "error|failed (bg-3)", state: "ok", ms: 3, out: "" });
    p.item({ kind: "text", text: "The server runs at `localhost:5173`. While the log is watched, I look at the slow page.\n", open: false });
    p.is("idle", "done");
    for (let n = 1; ; n++) {
      await Bun.sleep(250);
      if (noisy.state === "running") p.writes(noisy, Array.from({ length: 12 }, (_, i) => `10.0.0.${(n + i) % 250} GET /products/${n * 12 + i} 200 ${20 + ((n * 7 + i) % 90)} ms\n`).join(""));
      if (dev.state === "running" && n % 12 === 0) p.writes(dev, `${new Date().toLocaleTimeString("en-US")} [vite] hmr update /src/pages/Product.tsx\n`);
    }
  } },
  todos: { name: "Fix the first sign-in", folder: "~/projects/shop", play: async (p) => {
    const all = [
      ["Find why the first sign-in fails", "Finding why the first sign-in fails"], ["Ask for the token when the page opens", "Asking for the token when the page opens"],
      ["Make the button wait for the token", "Making the button wait for the token"], ["Add a test for a slow connection", "Adding a test for a slow connection"], ["Run all the tests", "Running all the tests"],
    ];
    const at = (n: number, why?: string) => p.todo(all.map(([text, now], i) => ({ text, now, state: i < n ? "done" : i === n ? (why ? "blocked" : "now") : "open", ...(why && i === n ? { why } : {}) })));
    history(p, "The sign-in fails the first time, every time. Fix it, and add a test.");
    const dev = p.program({ command: "npm run dev", state: "running", started: Date.now() - 130_000, out: "  VITE v7.3.1  ready in 412 ms\n" });
    for (let n = 0; ; n++) {
      p.is("working");
      for (let i = 0; i <= all.length; i++) {
        at(i);
        if (i === 3 && n % 2 === 0) {
          const why = "Waiting for your choice: a real slow connection, or a pretend one";
          at(i, why);
          await p.tool("other", "", 300, { what: `Blocked: ${why}`, out: "" }, { name: "todo_write" });
          p.is("idle", "done");
          await Bun.sleep(8000);
          p.is("working");
          at(i);
        }
        // The other times it stops halfway, with an item in progress.
        if (i === 2 && n % 2 === 1) { p.is("idle", "stopped"); await Bun.sleep(8000); p.is("working"); }
        await p.tool("other", "", 300, { what: i ? `Done: ${all[i - 1]![0]}` : "Wrote a to-do list", out: "" }, { name: "todo_write" });
        if (i < all.length) await p.tool("read", "src/auth/login.ts", 1500, { lines: 84 });
      }
      p.item({ kind: "text", text: "The first sign-in works now. The form waits for its token, and a new test covers slow connections.\n", open: false });
      p.is("idle", "done");
      if (n === 1) p.program(dev, { state: "stopped", ended: Date.now() });
      await Bun.sleep(6000);
      p.todo([]);
    }
  } },
  gradle: { name: "Fix the crash on start", folder: "~/projects/notes-app", play: async (p) => {
    history(p, "The app crashes when it starts. Can you fix it and build it again?");
    p.item({ kind: "tool", tool: "edit", name: "edit", what: "app/src/main/java/notes/MainActivity.kt", state: "ok", ms: 40, add: 6, del: 2, out: "" });
    const tasks = ["preBuild", "compileDebugKotlin", "mergeDebugResources", "processDebugManifest", "compileDebugJavaWithJavac", "dexBuilderDebug", "mergeDebugNativeLibs", "packageDebug"];
    const build = p.program({ command: "./gradlew assembleDebug", state: "running", started: Date.now() - 134_000, out: "Starting a Gradle Daemon\n\n> Configure project :app\n" });
    p.item({ kind: "text", text: "The database was opened before the app had its settings, so the first start failed. I moved it after them, and the build is running now. I'll check it once it's done.\n", open: false });
    p.is("idle", "done");
    for (let n = 0; build.state === "running"; n++) {
      await Bun.sleep(n < tasks.length ? 60 : 3000);
      if (build.state === "running") p.writes(build, `> Task :${n < tasks.length ? "app" : "data"}:${tasks[n % tasks.length]}\n`);
    }
  } },
  helpers: { name: "Find the wrong sums", folder: "~/projects/shop", play: async (p) => {
    const ended = (task: string, state: "done" | "failed" | "stopped", s: number, more: Partial<Helper> = {}) => {
      const call = p.item({ kind: "tool", tool: "other", name: "agent", what: task, state: state === "done" ? "ok" : "error", ms: s * 1000, out: "" });
      const h = p.helper({ task, state, started: Date.now() - s * 1000 - 600_000, ended: Date.now() - 600_000, call: call.id, steps: 1 + (s % 9), tokens: s * 420, ...more });
      p.does(h, { kind: "user", text: task, images: 0, from: "pi" });
      p.does(h, { kind: "tool", tool: "read", name: "read", what: "docs/how-the-checkout-works.md", state: "ok", ms: 40, lines: 120 });
      if (state === "failed") p.does(h, { kind: "note", sort: "error", text: "The provider didn't answer: 503 model_unavailable" });
      if (state === "done") p.does(h, { kind: "text", text: "The sum is made in the browser and once more on the server. Only the one on the server is charged.", open: false });
    };
    history(p, "Some sums in the basket are a cent off. Find out why.");
    ended("Find out how the checkout adds up a basket", "done", 84);
    p.item({ kind: "text", text: "The server adds up again, so nobody paid too much. I'll have the rest looked at.\n", open: false });
    ended("Look through the reports of the last month for sums that differ", "done", 131);
    ended("Ask the payment service for its own sums", "failed", 12);
    ended("Compare every order since January, one by one", "stopped", 47);
    p.item({ kind: "text", text: "The reports agree. Now the code itself.\n", open: false });
    p.program({ command: "npm run dev", state: "running", started: Date.now() - 1_470_000, out: "  VITE v7.3.1  ready in 412 ms\n" });
    for (;;) {
      await p.turn(async () => {
        await p.write("thinking", "Four things can be looked at apart from each other.");
        await p.help("Watch the log for new wrong sums", again(9, [["run", "tail -n 200 logs/orders.log | grep -c mismatch", 6000, { out: "0" }], ["thinking", "Nothing yet. I'll wait and look again.", 3000]]), { background: true });
        await Promise.all([
          p.help("Look for places where a price is rounded twice", again(3, LOOKS_AT_PRICES)),
          p.help("Read the tests of the basket and say what they don't cover, with the file and the line of each, so that new ones can be written for it", LOOKS_AT_TESTS, { name: "reviewer" }),
          p.help("Check the currencies without cents", LOOKS_AT_TESTS.slice(1)),
        ]);
        await p.write("text", "It's found: the price is rounded once in `money.ts` and once more in the basket.\n");
      });
      await Bun.sleep(20_000);
      history(p, "Look once more, please.");
    }
  } },
  ready: { name: "Ask those who know", folder: "~/projects/shop", play: async (p) => {
    history(p, "Have somebody learn how the basket works. I'll have questions about it. And start the big build.");
    const is = (task: string, more: Partial<Helper>) => {
      const h = p.helper({ task, state: "done", started: Date.now() - 700_000, ended: Date.now() - 600_000, steps: 6, tokens: 41_000, ...more });
      p.does(h, { kind: "user", text: task, images: 0, from: "pi", by: "agent" });
      p.does(h, { kind: "tool", tool: "read", name: "read", what: "src/cart/basket.ts", state: "ok", ms: 40, lines: 140 });
      return h;
    };
    const old = is("Look through the reports of the last month", {});
    p.does(old, { kind: "text", text: "They agree.", open: false });
    const knows = is("Learn how the basket adds up its prices, and stay for questions", { ready: true, keep: true });
    p.does(knows, { kind: "text", text: "I know it now. The prices are added up in `basket.ts`, and once more on the server.", open: false });
    const build = p.helper({ task: "Build all of it and say what breaks", state: "waiting", background: true });
    void p.works(build, [["run", "npm run build:all", 1e9]], () => false);
    p.item({ kind: "text", text: "One knows the basket and stays ready for you. The build runs.\n", open: false });
    p.is("idle", "done");
    await Bun.sleep(1000);
    p.tells(build, "Leave out the tests, they take too long.");
  } },
  messages: { name: "Agents that ask each other", folder: "~/projects/shop", play: async (p) => {
    history(p, "Have the basket and the checkout looked at, by two at a time. They can ask each other.");
    const message = (what: string, more: Json = {}): Json => ({ kind: "tool", tool: "other", name: "message", what, state: "ok", ms: 3, ...more });
    const is = (task: string, more: Partial<Helper>) => { const h = p.helper({ task, state: "running", started: Date.now() - 95_000, steps: 7, tokens: 38_000, background: true, ...more }); p.does(h, { kind: "user", text: task, images: 0, from: "pi", by: "agent" }); return h; };
    const cart = is("Find out where the basket rounds its prices", { state: "waiting", awaits: ["a2"] }), pay = is("Find out what the checkout charges", { now: { tool: "run", what: "bun test src/checkout" } });
    const lost = is("Read the reports of the last month", { state: "waiting", awaits: ["main"] });
    p.does(cart, { kind: "tool", tool: "read", name: "read", what: "src/cart/basket.ts", state: "ok", ms: 40, lines: 140 });
    for (const i of [message("list"), message("to a2: The basket rounds in src/cart/money.ts, line 40"), message("ask a2: Does the checkout round once more?", { waits: true })]) p.does(cart, i);
    p.does(cart, { kind: "text", text: "I need to know that before I go on.", open: false });
    for (const [text, more] of [["The basket rounds in src/cart/money.ts, line 40", { who: "a1" }], ["Look at vouchers too, please.", {}], ["Does the checkout round once more?", { who: "a1", asks: true }]] as const) p.does(pay, { kind: "user", text, images: 0, from: "pi", by: "agent", ...more });
    for (const i of [message("reply main: Yes, vouchers are in it"), message("close q4: already answered"), message("interrupt main: Stop", { state: "error", out: "The main agent can't be interrupted. Nothing was sent. Send it again without interrupt: it reads it after the step it's at." })]) p.does(pay, i);
    p.does(lost, message("ask main: Which month do you mean?", { waits: true }));
    p.item(message("to a2: Look at vouchers too, please."));
    p.item(message("reply a1: The prices are in cents"));
    const asks = p.item(message("ask a2: How far are you?"));
    p.item({ kind: "note", sort: "other", text: '○ a3, Read the reports of the last month: asks pi: "Which month do you mean?"' });
    p.asks = [asks.id as string];
    p.helper(pay, {});
    p.is("idle", "done");
  } },
  workflow: { name: "Check the whole shop", folder: "~/projects/shop", play: async (p) => {
    for (;;) {
      history(p, "Look through the shop for bugs, and have each one checked before you tell me.");
      p.item({ kind: "text", text: "I'll have it done in steps: first look at how it's built, then each part on its own, and every bug is checked by others.\n", open: false });
      const f = p.flow("Find bugs in the shop and check each one", checksTheShop);
      p.item({ kind: "text", text: "It works in the background. I'll tell you what it finds.\n", open: false });
      p.is("idle", "done");
      while (!f.ended) await Bun.sleep(200);
      await Bun.sleep(1500);
      p.item({ kind: "text", text: f.state === "done" ? "Two bugs are real: the price is rounded twice in the basket, and a voucher counts again after going back.\n" : "It was stopped, so I only have a part of it.\n", open: false });
      p.is("idle", "done");
      await Bun.sleep(45_000);
    }
  } },
  many: { name: "Translate all pages", folder: "~/projects/shop", play: async (p) => {
    history(p, "Translate the help pages, all 200 of them.");
    p.flow("Translate the help pages", async (w) => {
      w.phase("Look at the words that are used");
      await w.agent("List the words of the shop that always have to be the same", [], { was: 74 });
      w.phase("Translate");
      await w.parallel(Array.from({ length: 199 }, (_, i): [string, (w: Script) => Promise<void>] => [`help/page-${i + 1}.md`, (w) => w.agent(`help/page-${i + 1}.md`, [["read", `help/page-${i + 1}.md`, 2600, { lines: 80 }], ["write", `help/fr/page-${i + 1}.md`, 3400, { add: 80 }]], i < 120 ? { was: 9 + (i % 40), fails: i % 41 === 17 ? "The provider didn't answer: 503 model_unavailable" : undefined } : {})]));
      return "196 pages are translated. Three couldn't be.";
    });
    p.is("idle", "done");
  } },
  jobs: { name: "Keep an eye on the build", folder: "~/projects/shop", play: async (p) => {
    history(p, "Tell me when the build is through, and look at the reports every morning.");
    const did = (what: string, name = "schedule", more: Json = {}) => p.item({ kind: "tool", tool: "other", name, what, state: "ok", ms: 5, out: "Done.", ...more });
    did("list");
    did("create Watch the build");
    did("create Look through the reports of the night");
    did("change j5");
    did("remove Old reports");
    did("create Watch the log", "schedule", { state: "error", out: "The shortest time between two runs is 45 seconds." });
    p.item({ kind: "text", text: "I look at the build every 45 seconds, at most 40 times, and at the reports every day at 08:30. You can remove both in the panel, or tell me to.\n", open: false });
    for (const end of ["nothing", "report", "merge"]) { did("", "run_context"); did(end, "run_decide"); }
    did("merge", "run_decide", { state: "error", out: "Call run_context first: it says how much a merge would add and whether it fits. Then call run_decide again." });
    p.item({ kind: "text", text: "Those were the steps of a check.\n", open: false });
    p.program({ command: "npm run dev", state: "running", started: Date.now() - 1_470_000, out: "  VITE v7.3.1  ready in 412 ms\n" });
    p.is("idle", "done");
    await schedules(p);
  } },
  alone: { name: "Only a job", folder: "~/projects/notes", play: async (p) => {
    history(p, "Look at the queue now and then.");
    p.is("idle", "done");
    p.job({ name: "Queue of the image service", when: "every 10 minutes", where: "fresh", state: "waiting", at: Date.now() + 70_000, runs: 3, most: 10, last: { at: Date.now() - 520_000, end: "nothing", line: "18 pictures wait, 21 last time" } });
  } },
  gone: { name: "Yesterday's session", folder: "~/projects/old", play: async (p) => { await Bun.sleep(3000); p.leave("closed"); } },
};

if (import.meta.main) {
  const [url, ...rest] = process.argv.slice(2);
  const flag = (name: string) => (rest.includes(`--${name}`) ? (rest[rest.indexOf(`--${name}`) + 1] ?? "") : undefined);
  const key = (process.env.HIC_KEY_FILE ? await Bun.file(process.env.HIC_KEY_FILE).text() : (process.env.HIC_KEY ?? "")).trim();
  const names = flag("only")?.split(",") ?? Object.keys(SESSIONS);
  if (!url || !/^https?:\/\//.test(url) || !key || names.some((n) => !SESSIONS[n])) {
    console.error(`usage: HIC_KEY_FILE=path bun fake-pi.ts <web base URL> [--only ${Object.keys(SESSIONS).join(",")}] [--no-replies] [--no-tree] [--no-helpers] [--no-steer] [--no-ready] [--no-jobs] [--device NAME]`);
    process.exit(2);
  }
  const device = flag("device") ?? "Fake PC";
  const all = names.map((n) => {
    const s = SESSIONS[n]!;
    const p = new FakePi({
      url, key, allowed: !rest.includes("--no-replies"), can: CAN.filter((c) => !(c === "tree" && rest.includes("--no-tree")) && !(c === "agents" && rest.includes("--no-helpers")) && !(c === "steer" && rest.includes("--no-steer")) && !(c === "ready" && rest.includes("--no-ready")) && !(c === "jobs" && rest.includes("--no-jobs"))), again: n === "drops" ? 5 : 2, log: console.log,
      device: { id: `fake-${device}`, name: device, os: "linux" }, session: { id: `fake-${n}`, name: s.name, folder: s.folder },
    });
    p.facts.own = true;
    answers(p);
    void p.connect().then(() => s.play(p));
    return p;
  });
  process.on("SIGINT", () => {
    for (let p of all) { while (p.next) p = p.next; p.leave("closed"); }
    setTimeout(() => process.exit(0), 300);
  });
}
