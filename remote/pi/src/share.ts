// One session that is shared: what the server says is done here, and pi's side of it is told. index.ts connects it with pi.

import { hostname, homedir } from "node:os";
import { Feed } from "./feed.ts";
import { Link, type Heard, type Socket } from "./link.ts";
import * as look from "./look.ts";
import { newCode, Permission, tryCode, type Code } from "./permission.ts";
import { oneLine, plain, webAddress, type Ended, type Facts, type State } from "./protocol.ts";
import type { Setup } from "./remove.ts";
import { hideSecrets } from "./secrets.ts";

export interface Now { state: State; since: number; ended?: Ended }
/** What sharing needs from pi. */
export interface Host {
  session: { id: string; name: () => string; folder: string };
  now: () => Now;
  facts: () => Facts;
  /** The three things that need permission. The result is why not. */
  send: (text: string) => string | undefined;
  answer: (item: string, a: { choice?: number; text?: string }) => string | undefined;
  stop: () => void;
  show: (b: look.Block | undefined) => void;
  /** The status line may be different. */
  changed: () => void;
  /** It's over, from the other side. */
  ended: (b: look.Block) => void;
}
export interface ShareOptions {
  setup: Setup; key: string; permission: Permission; feed: Feed; host: Host;
  /** After /reload: nobody has to be told that it goes on. */
  quiet?: boolean; code?: Code | undefined;
  make?: (url: string) => Socket;
}

const OS: Record<string, string> = { darwin: "macos", win32: "windows" };
/** A message from a page. */
const MESSAGE = 64_000;

export class Share {
  up = false;
  /** Whether a try to connect is over, so that "connecting" isn't said for ever. */
  tried = false;
  pages = 0;
  address = "";
  code: Code | undefined;
  wrong = false;
  /** Somebody goes on working in pi: the code takes only one line. */
  small = false;
  person = { id: "", name: "" };
  private readonly o: ShareOptions;
  private readonly link: Link;
  private told: boolean;
  private replies = false;
  private known = "";
  private readonly seen: string[] = [];
  private codeTimer: ReturnType<typeof setTimeout> | undefined;
  private readonly slow: ReturnType<typeof setTimeout>;

  constructor(o: ShareOptions) {
    this.o = o;
    this.told = o.quiet ?? false;
    const device = o.permission.device();
    if (o.code && o.code.until > Date.now() && o.code.left > 0) this.setCode(o.code);
    this.link = new Link({
      url: `${o.setup.address.replace(/^http/, "ws")}/v1/remote`,
      ...(o.make ? { make: o.make } : {}),
      hello: () => {
        const { state, since, ended } = o.host.now(), facts = this.facts();
        this.known = JSON.stringify(facts);
        return {
          t: "hello", v: 1, key: o.key, device: { id: device, name: oneLine(hostname(), 100), os: OS[process.platform] ?? process.platform },
          session: { id: o.host.session.id, name: this.hide(o.host.session.name()), folder: this.hide(this.folder()) },
          state, since, ...(ended ? { ended } : {}), facts, replies: this.replies,
        };
      },
      hear: (m) => this.hear(m),
      up: (on) => this.connected(on),
      lost: () => o.feed.again(),
    });
    // "Connecting" is for a moment; then it's said that it takes longer.
    this.slow = setTimeout(() => { if (!this.up) this.late(); }, 4000);
    this.slow.unref?.();
    this.link.start();
  }

  private hide(s: string): string { return oneLine(hideSecrets(s.slice(0, 1000), [this.o.key]), 300); }
  private folder(): string { const f = this.o.host.session.folder, h = homedir(); return f === h || (f.startsWith(h) && /^[\\/]/.test(f.slice(h.length))) ? `~${f.slice(h.length)}` : f; }
  private facts(): Facts { const f = this.o.host.facts(); return { ...f, model: oneLine(f.model), level: oneLine(f.level, 40), name: this.hide(f.name) }; }

  get allowed(): boolean { try { return this.o.permission.given(this.o.setup.address, this.person.id) !== undefined; } catch { return false; } }

  private late(): void {
    if (this.tried) return;
    this.tried = true;
    this.o.host.changed();
    if (!this.told) this.o.host.show(look.notReached());
  }
  private connected(on: boolean): void {
    this.up = on;
    this.tried = true;
    if (!on) { this.pages = 0; this.o.feed.close(); }
    this.o.host.changed();
  }

  say(m: { t: string } & Record<string, unknown>): void { this.link.send(m); }
  sayState(): void { const n = this.o.host.now(); this.say({ t: "state", state: n.state, since: n.since, ...(n.ended ? { ended: n.ended } : {}) }); }
  /** Only when one is different. */
  sayFacts(): void {
    const facts = this.facts(), now = JSON.stringify(facts);
    if (now === this.known) return;
    this.known = now;
    this.say({ t: "facts", ...facts });
  }
  sayReplies(): void {
    const now = this.allowed;
    this.replies = now;
    this.say({ t: "replies", allowed: now });
    this.o.host.changed();
  }

  // ---- the code ----

  /** One that is still good, or a new one. */
  needCode(): Code {
    this.small = false;
    if (!this.code || Date.now() >= this.code.until - 30_000) { this.wrong = false; this.setCode(newCode()); }
    return this.code!;
  }
  private setCode(c: Code | undefined): void {
    clearTimeout(this.codeTimer);
    this.code = c;
    if (!c) return;
    this.codeTimer = setTimeout(() => { this.code = undefined; try { this.o.host.show(look.codeOver()); } catch { /* only told */ } }, Math.max(0, c.until - Date.now()));
    this.codeTimer.unref?.();
  }
  private typed(m: Heard): void {
    const pair = (ok: boolean, left: number) => this.say({ t: "pair", to: m.viewer, ok, left, wait: 0 });
    if (this.allowed) { pair(true, 0); this.sayReplies(); return; }
    if (this.person.id === "") { pair(false, 0); return; }
    const r = tryCode(this.code, typeof m.code === "string" ? m.code : "");
    if (r.ok) {
      try { this.o.permission.give(this.o.setup.address, this.person.id, this.person.name); } catch {
        this.setCode(undefined);
        pair(false, 0);
        this.o.host.show(look.cantWrite(this.o.permission.file));
        return;
      }
      this.setCode(undefined);
      pair(true, 0);
      this.sayReplies();
      this.o.host.show(look.codeRight());
      return;
    }
    pair(false, r.left);
    if (!this.code) return;
    if (r.gone) { this.setCode(undefined); this.o.host.show(look.codeUsedUp()); }
    else { this.wrong = true; this.o.host.show(this.small ? look.codeOnly(this.code, true) : look.sharing(this.address, this.person.name, this.code, true)); }
  }
  /** The permission is gone: from /hic, here or in another pi. */
  repliesOff(): void { this.setCode(undefined); this.sayReplies(); }

  // ---- the server ----

  private hear(m: Heard): void {
    const { host, feed } = this.o;
    switch (m.t) {
      case "welcome": {
        clearTimeout(this.slow);
        const page = webAddress(m.address);
        // Only an address of the server itself is shown.
        this.address = page && new URL(page).origin === this.o.setup.address ? oneLine(page) : this.o.setup.address;
        const p = (m.person !== null && typeof m.person === "object" ? m.person : {}) as Record<string, unknown>;
        this.person = { id: typeof p.id === "string" || typeof p.id === "number" ? String(p.id).slice(0, 200) : "", name: oneLine(p.name, 60) };
        this.up = true;
        this.sayReplies();
        if (!this.told) { this.told = true; host.show(look.sharing(this.address, this.person.name, this.allowed || this.person.id === "" ? undefined : this.needCode(), this.wrong)); }
        break;
      }
      case "no": if (typeof m.retry !== "number") host.ended(look.refused(String(m.code))); break;
      case "open": if (typeof m.viewer === "string" && m.viewer.length <= 200) feed.view(m.viewer); break;
      case "close": if (typeof m.viewer === "string") feed.unview(m.viewer); break;
      case "watching": this.pages = typeof m.n === "number" && m.n > 0 ? Math.min(999, Math.floor(m.n)) : 0; host.changed(); break;
      case "code": this.typed(m); break;
      case "off": this.ack(m, undefined); host.ended(look.stoppedThere()); break;
      case "send": case "answer": case "stop": this.command(m);
    }
  }
  private ack(m: Heard, why: string | undefined): void { this.say({ t: "ack", id: m.id, ok: why === undefined, ...(why ? { why } : {}) }); }

  private command(m: Heard): void {
    if (typeof m.id !== "string" || m.id === "" || m.id.length > 200) return;
    if (!this.allowed) { this.ack(m, "permission"); if (this.replies) this.sayReplies(); return; }
    // The same one again is only confirmed again.
    if (this.seen.includes(m.id)) { this.ack(m, undefined); return; }
    try { this.o.permission.use(this.o.setup.address, this.person.id); } catch { /* then it ends sooner */ }
    const { host } = this.o;
    let why: string | undefined;
    if (m.t === "stop") host.stop();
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
    clearTimeout(this.slow);
    clearTimeout(this.codeTimer);
    this.up = false;
    this.o.feed.close();
    return this.link.stop(why ? { t: "bye", why } : undefined);
  }
}
