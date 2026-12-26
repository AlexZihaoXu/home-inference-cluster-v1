// The commands in the background as HIC's pages see them: which there are, and what one writes while somebody looks at it. Nothing
// is sent that nobody looks at, and one that writes without end costs no more than one that writes a lot.

import { StringDecoder } from "node:string_decoder";
import { headless } from "../../hic-core/src/feed.ts";
import type { Page } from "../../hic-core/src/hub.ts";
import { bare, plain, type Listed, type Said } from "../../hic-core/src/protocol.ts";
import { Hider, hideSecrets } from "../../hic-core/src/secrets.ts";
import { monitorText } from "./look.ts";
import type { Monitor } from "./monitor.ts";
import type { Program, Programs } from "./programs.ts";

/** Pages are told so often what was written, and how often at most when it's more than they can be told. */
const EVERY = 250, SLOWER = 500;
/** So much of its end one begins with, and all of them together get so much at a time. */
const BEGIN = 64 * 1024, MOST = 32 * 1024;
/** After so long without a word a line without an end is shown as it is: it may be a question. */
const QUIET = 1000;
const LOOKS = 8, COMMAND = 2000;

/** Takes what is for a terminal out of a text that comes in pieces. A line that is written over keeps its "\r". */
export class Cleaner {
  private held = "";
  push(text: string): string {
    let s = this.held + text;
    // What may go on in the next piece: an escape sequence, or a line's end of Windows.
    const esc = s.lastIndexOf("\u001b"), at = esc >= 0 && /^\u001b(?:\[[0-9;?<=>]{0,64}[ -/]{0,4}|\][^\u0007\u001b]{0,2048})?$/.test(s.slice(esc)) ? esc : /\r+$/.exec(s)?.index ?? s.length;
    this.held = s.slice(at);
    s = bare(s.slice(0, at)).replace(/\r+\n/g, "\n");
    // Of a line that was written over again and again only what it is now.
    return s.replace(/[^\n]*\r(?=[^\n])/g, (_, from: number) => (from === 0 ? "\r" : ""));
  }
}

interface Look {
  p: Program; hider: Hider; clean: Cleaner; decode: StringDecoder;
  waiting: Buffer[]; bytes: number;
  /** It begins again with the end of the output; too much came. */
  anew: boolean;
  /** Not before. */
  next: number;
  /** All that there is was shown, also what a secret could have begun with. */
  settled: boolean;
  over: boolean;
}

export interface WatchOptions {
  programs: Programs;
  say: (m: Said) => void;
  /** Whether a page has the session open. */
  open: () => boolean;
  secrets: () => readonly string[];
  /** Ends one, for the user. False: something of it still runs. */
  stop: (p: Program) => Promise<boolean>;
  /** Monitors on a command: each is in the list too, and what one sees of it is how it goes. */
  monitors?: () => readonly Monitor[]; stopMonitor?: (m: Monitor) => Promise<boolean>;
}

export class Watch implements Page {
  private readonly o: WatchOptions;
  private readonly looks = new Map<string, Look>();
  private timer: ReturnType<typeof setTimeout> | undefined;

  constructor(o: WatchOptions) {
    this.o = o;
    o.programs.heard = (p, b) => { try { this.heard(p, b); } catch { this.close(); } };
  }

  get running(): number { return this.o.programs.running().length; }

  /** One as it leaves the computer. How long, and not since when: the clocks of two computers aren't the same. */
  private listed(p: Program): Listed {
    const all = plain(p.command.slice(0, COMMAND * 2)).trim(), command = hideSecrets(all, this.o.secrets()), cut = p.command.length > COMMAND * 2 || command.length > COMMAND;
    return {
      id: p.id, command: cut ? `${command.slice(0, COMMAND)}…` : command, ms: Math.max(0, (p.ended ?? Date.now()) - p.started),
      state: p.stopping ? "stopping" : p.ended === undefined ? "running" : p.why === "stopped" || p.why === "closed" ? "stopped" : p.why === "time" ? "time" : p.why === "exit" && p.code === 0 ? "done" : "failed",
      ...(p.why === "exit" && p.code ? { code: p.code } : {}), ...(p.how === "left" ? { left: true } : {}), ...(p.watched ? { watched: true } : {}), ...(p.monitor ? { monitor: true } : {}),
    };
  }
  /** Which there are, to every page. */
  tell(): void { if (this.o.open()) this.o.say({ t: "programs", list: [...this.o.programs.list().map((p) => this.listed(p)), ...this.monitors.map((m): Listed => ({ id: m.id, command: this.hidden(`monitor "${m.pattern}": ${m.p.command}`, COMMAND), monitor: true, state: "running", ms: Math.max(0, Date.now() - m.until! + m.minutes * 60_000) }))] }); }
  private get monitors(): readonly Monitor[] { return this.o.monitors?.() ?? []; }
  private hidden(s: string, most: number): string { const t = hideSecrets(plain(s.slice(0, most * 2)).trim(), this.o.secrets()); return t.length > most ? `${t.slice(0, most)}…` : t; }
  private readonly seen = new Map<string, Monitor>();
  private show(to: string, m: Monitor): void { this.o.say({ t: "out", to, text: this.hidden(monitorText(m), 12_000), fresh: true }); }
  /** One began, ends or is over. */
  changed(): void { this.tell(); for (const [to, m] of this.seen) if (this.monitors.includes(m)) this.show(to, m); else { this.seen.delete(to); this.o.say({ t: "out", to, gone: true }); } if ([...this.looks.values()].some((l) => l.p.ended !== undefined && !l.over)) this.later(0); }

  /** Only one of ours, by the whole name that it has here. */
  private find(id: unknown): Program | undefined { return this.o.programs.list().find((p) => p.id === id); }

  async end(id: unknown): Promise<string | undefined> {
    const p = this.find(id), m = p ? undefined : this.monitors.find((x) => x.id === id);
    if (m) return (await this.o.stopMonitor?.(m)) ? undefined : "stays";
    if (!p) return "unknown";
    return (await this.o.stop(p)) ? undefined : "stays";
  }

  // ---- output ----

  look(to: string, program: unknown): void {
    const p = this.find(program), m = p ? undefined : this.monitors.find((x) => x.id === program);
    if (m && this.seen.size < LOOKS) { this.seen.set(to, m); this.show(to, m); return; }
    if (!p || this.looks.size >= LOOKS) { this.o.say({ t: "out", to, gone: true }); return; }
    const l = this.fresh(p);
    this.looks.set(to, l);
    this.begin(to, l, BEGIN);
  }
  unlook(to: string): void { this.seen.delete(to); this.looks.delete(to); if (this.looks.size === 0) this.rests(); }
  /** What was sent got lost on the way. */
  again(): void { for (const [to, m] of this.seen) this.show(to, m); for (const l of this.looks.values()) l.anew = true; this.later(0); }
  close(): void { this.seen.clear(); this.looks.clear(); this.rests(); }
  private rests(): void { clearTimeout(this.timer); this.timer = undefined; }

  private fresh = (p: Program): Look => ({ p, hider: new Hider(this.o.secrets()), clean: new Cleaner(), decode: new StringDecoder("utf8"), waiting: [], bytes: 0, anew: false, next: 0, settled: false, over: false });

  private heard(p: Program, b: Buffer): void {
    if (this.looks.size === 0) return;
    for (const l of this.looks.values()) {
      if (l.p !== p || l.anew) continue;
      l.waiting.push(b);
      l.bytes += b.length;
      if (l.bytes > this.most) { l.anew = true; l.waiting = []; }
      this.later(EVERY);
    }
  }
  private get most(): number { return MOST / Math.max(1, this.looks.size); }

  /** The end of what it has written, from the start of a line. */
  private begin(to: string, l: Look, bytes: number): void {
    Object.assign(l, this.fresh(l.p), { next: Date.now() + SLOWER });
    const { end, all } = this.o.programs.tail(l.p, bytes), cut = end.length < all;
    let text = l.clean.push(l.decode.write(end));
    if (cut) { const line = text.indexOf("\n"); text = headless(line >= 0 ? text.slice(line + 1) : text.replace(/^\S*/, "")); }
    this.say(to, l, l.hider.push(text) + this.rest(l), { fresh: true, ...(cut ? { cut } : {}) });
    if (!l.over) this.later(EVERY);
  }
  /** What was held back, once it's over or nothing more comes. */
  private rest(l: Look): string {
    if (l.p.ended !== undefined) { l.over = l.settled = true; return l.hider.end(); }
    if (l.settled || Date.now() - (l.p.wrote ?? 0) < QUIET) return "";
    l.settled = true;
    return l.hider.settle();
  }
  private say(to: string, l: Look, text: string, more: object = {}): void { if (text !== "" || "fresh" in more) this.o.say({ t: "out", to, text, ...more }); }

  private later(ms: number): void {
    if (ms === 0) { clearTimeout(this.timer); this.timer = undefined; }
    this.timer ??= setTimeout(() => { this.timer = undefined; try { this.flush(); } catch { this.close(); } }, ms);
    this.timer.unref?.();
  }
  private flush(): void {
    const now = Date.now();
    for (const [to, l] of this.looks) {
      if (l.over && !l.anew) continue;
      if (l.anew) { if (now >= l.next || l.p.ended !== undefined) this.begin(to, l, l.p.ended === undefined ? this.most : BEGIN); continue; }
      let text = "";
      if (l.waiting.length > 0) {
        text = l.hider.push(l.clean.push(l.decode.write(Buffer.concat(l.waiting))));
        l.waiting = [];
        l.bytes = 0;
        l.settled = false;
      }
      this.say(to, l, text + this.rest(l));
    }
    if ([...this.looks.values()].some((l) => l.anew || !l.settled)) this.later(EVERY);
  }
}
