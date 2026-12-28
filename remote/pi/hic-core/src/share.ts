// One session that is shared: what the server says is done here, and pi's side of it is told. index.ts connects it with pi.

import { hostname, homedir } from "node:os";
import { Feed } from "./feed.ts";
import { dropFiles, fetchFiles, giveFile, offers, type Saved } from "./files.ts";
import { Link, type Heard, type Socket } from "./link.ts";
import * as look from "./look.ts";
import { isPicture, PICTURE, type Browse, type Part, type Why } from "./browse.ts";
import type { Finder } from "./find.ts";
import type { Trees } from "./tree.ts";
import type { Computer } from "./computer.ts";
import { fit, loadOf, oneLine, OUT_BYTES, plain, webAddress, type Command, type Ended, type Facts, type Load, type State, type Todo } from "./protocol.ts";
import type { Setup } from "./remove.ts";
import type { Runs } from "./runs.ts";
import { hideSecrets } from "./secrets.ts";

/** A folder as people write it. */
export const shortFolder = (f: string): string => { const h = homedir(); return f === h || (f.startsWith(h) && /^[\\/]/.test(f.slice(h.length))) ? `~${f.slice(h.length)}` : f; };

export interface Now { state: State; since: number; ended?: Ended; /** pi summarizes the conversation. */ room?: boolean }
/** What sharing needs from pi. */
export interface Host {
  session: { id: string; name: () => string; folder: string };
  now: () => Now;
  facts: () => Facts;
  /** What the owner does from HIC. The result is why not. */
  send: (text: string, files?: Saved[]) => string | undefined;
  /** A slash command. Undefined: it's none, but a message. */
  run: (text: string) => Promise<{ why?: string }> | undefined;
  commands: () => Command[];
  /** The messages from HIC that pi hasn't begun with, the oldest first; `files`: their names. */
  waits: () => { text: string; files: string[] }[];
  /** The model's to-do list. */
  todos: () => readonly Todo[];
  answer: (item: string, a: { choice?: number; text?: string }) => string | undefined;
  stop: () => void;
  /** Stops it and gives it at once what waits. Not where pi can't. */
  interrupt: (() => void) | undefined;
  rename: (name: string) => void;
  /** There is a status line that can show how the server is doing. */
  line: boolean;
  show: (b: look.Block | undefined) => void;
  /** The status line may be different. */
  changed: () => void;
  /** HIC said that it restarts (`true`), or it's connected again. */
  leaves?: (on: boolean) => void;
  /** It's over, from the other side. */
  ended: (b: look.Block) => void;
}
export interface ShareOptions {
  setup: Setup; key: string; computer: Computer; feed: Feed; host: Host;
  /** The commands in the background, the helpers and the workflows. */
  runs: Runs;
  /** The files of its folder. */
  browse: Browse; tree: Trees; finder: Finder;
  /** After /reload: nobody has to be told that it goes on. */
  quiet?: boolean;
  /** It was shared when it was open the last time: only goes on for the same person. */
  again?: boolean;
  /** The session that this one was begun from in HIC. */
  after?: string;
  make?: (url: string) => Socket;
  /** For tests. */
  loadMs?: number;
}

const OS: Record<string, string> = { darwin: "macos", win32: "windows" };
/** A message from a page. */
const MESSAGE = 64_000;
/** So many of those that wait are told. */
const WAITS = 20;
/** The server repeats how it's doing every 20 s: without a word for longer, nobody knows. */
const LOAD_MS = 45_000;

export class Share {
  up = false;
  /** How long the server takes to answer, in ms; `slow`: it doesn't right now. */
  ms: number | undefined;
  slow = false;
  /** Without a connection for so long that it's no longer only a moment. */
  gone = false;
  pages = 0;
  /** How the server is doing, as long as that's known. */
  load: Load | undefined;
  private old: ReturnType<typeof setTimeout> | undefined;
  address = "";
  person = { id: "", name: "" };
  private readonly o: ShareOptions;
  private readonly link: Link;
  private told: boolean;
  private known = "";
  /** The state that was told last. */
  private stated = "";
  /** The commands that were told last. */
  private offered = "";
  /** The messages that wait, as they were told last. */
  private waited = "[]";
  /** The to-do list, as it was told last. */
  private listed = "[]";
  private readonly seen: string[] = [];
  private away: ReturnType<typeof setTimeout> | undefined;
  private readonly first: ReturnType<typeof setTimeout>;

  constructor(o: ShareOptions) {
    this.o = o;
    this.told = o.quiet ?? false;
    const device = o.computer.device();
    if (!o.again) this.keep("");
    this.link = new Link({
      url: `${o.setup.address.replace(/^http/, "ws")}/v1/remote`,
      ...(o.make ? { make: o.make } : {}),
      hello: () => {
        const state = this.state(), facts = this.facts();
        this.known = JSON.stringify(facts);
        this.stated = JSON.stringify(state);
        return {
          t: "hello", v: 1, key: o.key, device: { id: device, name: oneLine(hostname(), 100), os: OS[process.platform] ?? process.platform },
          session: { id: o.host.session.id, name: this.hide(o.host.session.name()), folder: this.hide(this.folder()), ...(o.after ? { after: o.after } : {}) },
          ...state, facts, replies: true, can: ["name", ...o.runs.can, "commands", "files", "browse", "parts", "tree", ...(o.host.interrupt ? ["interrupt"] : []), ...(o.host.line ? ["server"] : [])],
        };
      },
      hear: (m) => this.hear(m),
      up: (on) => this.connected(on),
      lost: () => { o.feed.again(); o.runs.again(); o.browse.again(); o.tree.again(); },
      beat: (ms) => { this.slow = ms === null; if (ms !== null) this.ms = ms; o.host.changed(); },
    });
    this.first = setTimeout(() => { if (!this.up && !this.told) o.host.show(look.notReached()); }, 4000);
    this.first.unref?.();
    this.leave();
    this.link.start();
  }

  private hide(s: string): string { return oneLine(hideSecrets(s.slice(0, 1000), [this.o.key]), 300); }
  private folder(): string { return shortFolder(this.o.host.session.folder); }
  private facts(): Facts { const f = this.o.host.facts(); return { ...f, model: oneLine(f.model), level: oneLine(f.level, 40), name: this.hide(f.name) }; }

  get server(): string { return this.o.setup.address; }
  /** What the session is called in pi's status line: its name, or its folder's. */
  get title(): string { return oneLine(this.o.host.session.name(), 40) || oneLine(this.o.host.session.folder.replace(/[\\/]+$/, "").replace(/^.*[\\/]/, ""), 40) || "this session"; }

  /** The connection isn't there: for a while that's nothing. */
  private leave(): void {
    clearTimeout(this.away);
    this.away = setTimeout(() => { this.gone = true; this.o.host.changed(); }, 30_000);
    this.away.unref?.();
  }
  private connected(on: boolean): void {
    this.up = on;
    this.slow = false;
    if (on) {
      clearTimeout(this.away);
      this.gone = false;
      this.o.host.leaves?.(false);
      // It may have changed since the first message, before the server took anything.
      if (JSON.stringify(this.state()) !== this.stated) this.sayState();
    } else { this.ms = undefined; this.pages = 0; this.loaded(undefined); this.o.feed.close(); this.o.runs.close(); this.unseen(); this.leave(); }
    this.o.host.changed();
  }

  private loaded(l: Load | undefined): void {
    clearTimeout(this.old);
    this.load = l;
    if (!l) return;
    this.old = setTimeout(() => { this.load = undefined; this.o.host.changed(); }, this.o.loadMs ?? LOAD_MS);
    this.old.unref?.();
  }

  /** Nobody looks at the files any more. */
  private unseen(): void { this.o.browse.close(); this.o.tree.close(); this.o.finder.close(); }

  /** Without it the session is shared all the same. */
  private keep(person: string): void { try { this.o.computer.keep({ id: this.o.host.session.id, server: this.o.setup.address, person }); } catch { /* it isn't when it's opened again */ } }
  /** Somebody stopped it: it isn't shared again by itself. */
  forget(): void { try { this.o.computer.forget(this.o.host.session.id); } catch { /* the file can't be written */ } }

  /** HIC is there. */
  hurry(): void { this.link.hurry(); }

  say(m: { t: string } & Record<string, unknown>): void { this.link.send(m); }
  private state() { const n = this.o.host.now(); return { state: n.state, since: n.since, ...(n.ended ? { ended: n.ended } : {}), ...(n.room ? { room: true } : {}), running: this.o.runs.running }; }
  sayState(): void { const s = this.state(); this.stated = JSON.stringify(s); this.say({ t: "state", ...s }); }
  /** A command in the background or a helper began, ends or is over: how many there are is in the state. */
  sayRuns(): void { if (JSON.stringify(this.state()) !== this.stated) this.sayState(); }
  /** Only when one is different. */
  sayFacts(): void {
    const facts = this.facts(), now = JSON.stringify(facts);
    if (now === this.known) return;
    this.known = now;
    this.say({ t: "facts", ...facts });
  }
  /** To every page; only when they are different, or for a new one (`all`). */
  sayCommands(all = false): void {
    if (!this.o.feed.open) return;
    const list = this.o.host.commands(), now = JSON.stringify(list);
    if (now === this.offered && !all) return;
    this.offered = now;
    this.say({ t: "commands", list });
  }

  /** The messages from HIC that pi hasn't begun with, for a page that doesn't know of them: it was opened anew, or is another one. */
  sayWaits(all = false): void {
    if (!this.o.feed.open) return;
    const hide = (s: string) => fit(hideSecrets(s, [this.o.key]), OUT_BYTES);
    const list = this.o.host.waits().slice(-WAITS).map((m) => { const t = hide(m.text); return { text: t.text, ...(t.cut ? { cut: true } : {}), ...(m.files.length > 0 ? { files: m.files.map((f) => hide(f).text) } : {}) }; });
    const now = JSON.stringify(list);
    if (now === this.waited && !(all && list.length > 0)) return;
    this.waited = now;
    this.say({ t: "waits", list });
  }

  /** The to-do list; to a new page (`all`) also that there is none, as it may know an older one. */
  sayTodos(all = false): void {
    if (!this.o.feed.open) return;
    const hide = (s: string) => oneLine(hideSecrets(s, [this.o.key]), 300);
    const list = this.o.host.todos().map((t) => ({ text: hide(t.text), ...(t.now ? { now: hide(t.now) } : {}), state: t.state, ...(t.why ? { why: hide(t.why) } : {}) })), now = JSON.stringify(list);
    if (now === this.listed && !all) return;
    this.listed = now;
    this.say({ t: "todos", list });
  }

  // ---- the server ----

  private hear(m: Heard): void {
    const { host, feed, runs, browse, tree, finder } = this.o;
    switch (m.t) {
      case "welcome": {
        clearTimeout(this.first);
        const page = webAddress(m.address);
        // Only an address of the server itself is shown.
        this.address = page && new URL(page).origin === this.o.setup.address ? oneLine(page) : this.o.setup.address;
        const p = (m.person !== null && typeof m.person === "object" ? m.person : {}) as Record<string, unknown>;
        this.person = { id: typeof p.id === "string" || typeof p.id === "number" ? String(p.id).slice(0, 200) : "", name: oneLine(p.name, 60) };
        const before = this.o.again ? this.o.computer.shared(host.session.id, this.o.setup.address)?.person : "";
        if (before && before !== this.person.id) { this.forget(); host.ended(look.otherPerson(this.person.name)); break; }
        this.keep(this.person.id);
        this.up = true;
        if (!this.told) { this.told = true; host.show(look.sharing(this.address, this.person.name)); }
        break;
      }
      case "no": if (m.code === "off") this.forget(); if (typeof m.retry !== "number") host.ended(look.refused(String(m.code))); break;
      case "open": if (typeof m.viewer === "string" && m.viewer.length <= 200) { feed.view(m.viewer); runs.tell(); this.sayCommands(true); this.sayWaits(true); this.sayTodos(true); } break;
      case "look": if (typeof m.id === "string" && m.id.length <= 200) { if (m.path !== undefined) browse.look(m.id, m.path); else runs.look(m.id, m.program); } break;
      case "tree": if (typeof m.id === "string" && m.id.length <= 200) tree.look(m.id, m.open); break;
      case "find": if (typeof m.id === "string" && m.id.length <= 200) void this.find(m.id, m.words); break;
      case "unlook": if (typeof m.id === "string") { runs.unlook(m.id); browse.unlook(m.id); tree.unlook(m.id); finder.unlook(m.id); } break;
      case "close": if (typeof m.viewer === "string") feed.unview(m.viewer); break;
      case "watching": this.pages = typeof m.n === "number" && m.n > 0 ? Math.min(999, Math.floor(m.n)) : 0; host.changed(); break;
      case "server": this.loaded(loadOf(m)); host.changed(); break;
      case "restarting": host.leaves?.(true); break;
      case "off": this.forget(); this.ack(m, undefined); host.ended(look.stoppedThere()); break;
      case "send": case "answer": case "stop": case "interrupt": case "name": case "end": case "give": case "tell": this.command(m);
    }
  }
  private ack(m: Heard, why: string | undefined, ran = false): void { this.say({ t: "ack", id: m.id, ok: why === undefined, ...(why ? { why } : {}), ...(ran ? { ran } : {}) }); }

  private command(m: Heard): void {
    if (typeof m.id !== "string" || m.id === "" || m.id.length > 200) return;
    // The same one again is only confirmed again.
    if (this.seen.includes(m.id)) { this.ack(m, undefined); return; }
    const { host } = this.o;
    if (m.t === "end") {
      // It's answered when it has ended, which can take some seconds.
      this.done(m.id);
      void this.o.runs.end(m.program).catch(() => "stays").then((why) => this.ack(m, why));
      return;
    }
    if (m.t === "give") {
      this.done(m.id);
      void this.give(m).catch(() => "failed").then((o) => (typeof o === "object" ? this.say({ t: "ack", id: m.id, ok: true, ...o }) : this.ack(m, o)));
      return;
    }
    if (m.t === "send" && m.files !== undefined) {
      this.done(m.id);
      void this.withFiles(m).catch(() => "failed").then((why) => this.ack(m, why));
      return;
    }
    let why: string | undefined;
    if (m.t === "stop") host.stop();
    else if (m.t === "interrupt") host.interrupt?.();
    else if (m.t === "name") { const name = oneLine(m.text, 100); if (name) host.rename(name); else why = "empty"; }
    else if (m.t === "tell" && m.interrupt === true && m.text === undefined) why = this.o.runs.write(m.program, undefined, true);
    else if (m.t === "tell") { const text = typeof m.text === "string" ? plain(m.text.slice(0, MESSAGE + 1)) : ""; why = text.trim() === "" ? "empty" : text.length > MESSAGE ? "long" : this.o.runs.write(m.program, text, m.interrupt === true); }
    else if (m.t === "answer") why = host.answer(String(m.item), { ...(typeof m.choice === "number" ? { choice: m.choice } : {}), ...(typeof m.text === "string" ? { text: plain(m.text.slice(0, MESSAGE)) } : {}) });
    else if (typeof m.text !== "string" || m.text.length > MESSAGE) why = typeof m.text === "string" ? "long" : "empty";
    else {
      // It's shown in a terminal and given to a model: only what can be read, no commands for either.
      const text = plain(m.text), ran = host.run(text);
      if (ran) {
        // Most are done at once; pi may have to stop first before it makes room.
        this.done(m.id);
        void ran.catch(() => ({ why: "failed" })).then((r: { why?: string }) => this.ack(m, r.why, true));
        return;
      }
      why = text.trim() === "" ? "empty" : host.send(text);
    }
    if (why === undefined) this.done(m.id);
    this.ack(m, why);
  }
  /** Nothing is said when it was called off. */
  private async find(id: string, words: unknown): Promise<void> {
    const found = await this.o.finder.find(id, words).catch(() => null);
    if (found !== undefined) this.say({ t: "ack", id, ...(found ? { ok: true, ...found } : { ok: false, why: "failed" }) });
  }
  /** A picture that a page wants to show. */
  private async give(m: Heard): Promise<string | { part: Omit<Part, "bytes"> & { n: number } } | undefined> {
    if (m.from !== undefined) {
      // A piece of any file, to save or to play it.
      const got = await this.o.browse.part(m.path, m.from, m.most, m.load);
      if (typeof got === "string") return got;
      const { bytes, ...about } = got;
      if (bytes.length) await giveFile(m.to, bytes, { address: this.o.setup.address, key: this.o.key });
      return { part: { ...about, n: bytes.length } };
    }
    const got = m.item === undefined ? await this.o.browse.picture(m.path) : this.pictured(m);
    if (typeof got === "string") return got;
    await giveFile(m.to, got, { address: this.o.setup.address, key: this.o.key });
    return undefined;
  }
  /** One of the conversation. */
  private pictured(m: Heard): Buffer | Why {
    const b = typeof m.item === "string" && m.item.length <= 100 && Number.isSafeInteger(m.n) ? this.o.feed.picture(m.item, m.n as number) : undefined;
    return !b ? "missing" : b.length > PICTURE ? "large" : isPicture(b) ? b : "other";
  }
  /** A message with files: they're fetched first. */
  private async withFiles(m: Heard): Promise<string | undefined> {
    const all = offers(m.files);
    if (!all) return "files";
    if (typeof m.text !== "string" || m.text.length > MESSAGE) return "long";
    let files: Saved[];
    try { files = await fetchFiles(all, { address: this.o.setup.address, key: this.o.key }); } catch (e) { return (e as { disk?: boolean }).disk ? "disk" : "files"; }
    // It was stopped meanwhile, or the page has heard that it didn't arrive.
    const why = this.up ? this.o.host.send(plain(m.text), files) : "failed";
    if (why !== undefined) dropFiles(files);
    return why;
  }
  private done(id: string): void { this.seen.push(id); if (this.seen.length > 200) this.seen.shift(); }

  /** `why`: "off" when it isn't shared any more, "closed" when the session isn't open any more, "new" when another one begins in its place, nothing when it goes on. */
  close(why?: "off" | "closed" | "new"): Promise<void> {
    clearTimeout(this.first);
    clearTimeout(this.away);
    this.up = false;
    this.loaded(undefined);
    this.o.feed.close();
    this.o.runs.close();
    this.unseen();
    return this.link.stop(why ? { t: "bye", why } : undefined);
  }
}
