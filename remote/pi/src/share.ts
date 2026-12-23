// One session that is shared: what the server says is done here, and pi's side of it is told. index.ts connects it with pi.

import { hostname, homedir } from "node:os";
import { Feed } from "./feed.ts";
import { Link, type Heard, type Socket } from "./link.ts";
import * as look from "./look.ts";
import type { Computer } from "./computer.ts";
import { oneLine, plain, webAddress, type Ended, type Facts, type State } from "./protocol.ts";
import type { Setup } from "./remove.ts";
import { hideSecrets } from "./secrets.ts";

export interface Now { state: State; since: number; ended?: Ended }
/** What sharing needs from pi. */
export interface Host {
  session: { id: string; name: () => string; folder: string };
  now: () => Now;
  facts: () => Facts;
  /** What the owner does from HIC. The result is why not. */
  send: (text: string) => string | undefined;
  answer: (item: string, a: { choice?: number; text?: string }) => string | undefined;
  stop: () => void;
  rename: (name: string) => void;
  show: (b: look.Block | undefined) => void;
  /** The status line may be different. */
  changed: () => void;
  /** It's over, from the other side. */
  ended: (b: look.Block) => void;
}
export interface ShareOptions {
  setup: Setup; key: string; computer: Computer; feed: Feed; host: Host;
  /** After /reload: nobody has to be told that it goes on. */
  quiet?: boolean;
  /** It was shared when it was open the last time: only goes on for the same person. */
  again?: boolean;
  make?: (url: string) => Socket;
}

const OS: Record<string, string> = { darwin: "macos", win32: "windows" };
/** A message from a page. */
const MESSAGE = 64_000;

export class Share {
  up = false;
  /** How long the server takes to answer, in ms; `slow`: it doesn't right now. */
  ms: number | undefined;
  slow = false;
  /** Without a connection for so long that it's no longer only a moment. */
  gone = false;
  pages = 0;
  address = "";
  person = { id: "", name: "" };
  private readonly o: ShareOptions;
  private readonly link: Link;
  private told: boolean;
  private known = "";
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
        const { state, since, ended } = o.host.now(), facts = this.facts();
        this.known = JSON.stringify(facts);
        return {
          t: "hello", v: 1, key: o.key, device: { id: device, name: oneLine(hostname(), 100), os: OS[process.platform] ?? process.platform },
          session: { id: o.host.session.id, name: this.hide(o.host.session.name()), folder: this.hide(this.folder()) },
          state, since, ...(ended ? { ended } : {}), facts, replies: true, can: ["name"],
        };
      },
      hear: (m) => this.hear(m),
      up: (on) => this.connected(on),
      lost: () => o.feed.again(),
      beat: (ms) => { this.slow = ms === null; if (ms !== null) this.ms = ms; o.host.changed(); },
    });
    this.first = setTimeout(() => { if (!this.up && !this.told) o.host.show(look.notReached()); }, 4000);
    this.first.unref?.();
    this.leave();
    this.link.start();
  }

  private hide(s: string): string { return oneLine(hideSecrets(s.slice(0, 1000), [this.o.key]), 300); }
  private folder(): string { const f = this.o.host.session.folder, h = homedir(); return f === h || (f.startsWith(h) && /^[\\/]/.test(f.slice(h.length))) ? `~${f.slice(h.length)}` : f; }
  private facts(): Facts { const f = this.o.host.facts(); return { ...f, model: oneLine(f.model), level: oneLine(f.level, 40), name: this.hide(f.name) }; }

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
    if (on) { clearTimeout(this.away); this.gone = false; }
    else { this.ms = undefined; this.pages = 0; this.o.feed.close(); this.leave(); }
    this.o.host.changed();
  }

  /** Without it the session is shared all the same. */
  private keep(person: string): void { try { this.o.computer.keep({ id: this.o.host.session.id, server: this.o.setup.address, person }); } catch { /* it isn't when it's opened again */ } }
  /** Somebody stopped it: it isn't shared again by itself. */
  forget(): void { try { this.o.computer.forget(this.o.host.session.id); } catch { /* the file can't be written */ } }

  say(m: { t: string } & Record<string, unknown>): void { this.link.send(m); }
  sayState(): void { const n = this.o.host.now(); this.say({ t: "state", state: n.state, since: n.since, ...(n.ended ? { ended: n.ended } : {}) }); }
  /** Only when one is different. */
  sayFacts(): void {
    const facts = this.facts(), now = JSON.stringify(facts);
    if (now === this.known) return;
    this.known = now;
    this.say({ t: "facts", ...facts });
  }
  // ---- the server ----

  private hear(m: Heard): void {
    const { host, feed } = this.o;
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
      case "open": if (typeof m.viewer === "string" && m.viewer.length <= 200) feed.view(m.viewer); break;
      case "close": if (typeof m.viewer === "string") feed.unview(m.viewer); break;
      case "watching": this.pages = typeof m.n === "number" && m.n > 0 ? Math.min(999, Math.floor(m.n)) : 0; host.changed(); break;
      case "off": this.forget(); this.ack(m, undefined); host.ended(look.stoppedThere()); break;
      case "send": case "answer": case "stop": case "name": this.command(m);
    }
  }
  private ack(m: Heard, why: string | undefined): void { this.say({ t: "ack", id: m.id, ok: why === undefined, ...(why ? { why } : {}) }); }

  private command(m: Heard): void {
    if (typeof m.id !== "string" || m.id === "" || m.id.length > 200) return;
    // The same one again is only confirmed again.
    if (this.seen.includes(m.id)) { this.ack(m, undefined); return; }
    const { host } = this.o;
    let why: string | undefined;
    if (m.t === "stop") host.stop();
    else if (m.t === "name") { const name = oneLine(m.text, 100); if (name) host.rename(name); else why = "empty"; }
    else if (m.t === "answer") why = host.answer(String(m.item), { ...(typeof m.choice === "number" ? { choice: m.choice } : {}), ...(typeof m.text === "string" ? { text: plain(m.text.slice(0, MESSAGE)) } : {}) });
    else if (typeof m.text !== "string" || m.text.length > MESSAGE) why = typeof m.text === "string" ? "long" : "empty";
    else {
      // It's shown in a terminal and given to a model: only what can be read, no commands for either.
      const text = plain(m.text);
      why = text.trim() === "" ? "empty" : host.send(text);
    }
    if (why === undefined) { this.seen.push(m.id); if (this.seen.length > 200) this.seen.shift(); }
    this.ack(m, why);
  }

  /** `why`: "off" when it isn't shared any more, "closed" when the session isn't open any more, nothing when it goes on. */
  close(why?: "off" | "closed"): Promise<void> {
    clearTimeout(this.first);
    clearTimeout(this.away);
    this.up = false;
    this.o.feed.close();
    return this.link.stop(why ? { t: "bye", why } : undefined);
  }
}
