// Monitors: each line that a command writes, or each that has a text in it, is something pi is told. This takes the lines out of the
// output and keeps to the limits; background.ts tells pi.

import { StringDecoder } from "node:string_decoder";
import { finder, type Program } from "./programs.ts";
import { plain } from "./protocol.ts";

/** More lines than this in a minute, or more messages than this in ten, and it's ended: pi would do nothing else any more. */
const LINES = 200, MESSAGES = 30;
/** In one message; before them only how many there were. */
const SHOWN = 20, WIDTH = 500;
/** Of a line that isn't over yet. */
const OPEN = 8 * 1024;

export interface Monitor {
  /** From the same numbers as the commands. */
  id: string;
  /** What it watches: with `own` a command that was started for it, which ends with it. */
  p: Program; own: boolean; pattern?: string;
  /** When its time is up; the command of its own has the limit itself. */
  until?: number; minutes: number;
  /** Not told yet, and how many before them are left out. */
  lines: string[]; more: number;
  /** In this minute, and when pi was told in the last ten. */
  minute: { from: number; n: number }; said: number[];
  open: [string, string]; decode: [StringDecoder, StringDecoder];
  /** It was ended, as it said too much. */
  flood?: true;
}
export interface Told { lines: string[]; more: number }

export interface MonitorEvents { line: (m: Monitor) => void; flood: (m: Monitor) => void; expired: (m: Monitor) => void }

/** A line as it's read: no colors, and of one that was written over what it is now. */
const clean = (l: string) => { const t = plain(l.replace(/\r+$/, "").replace(/^.*\r/s, "")).trim(); return t.length > WIDTH ? `${t.slice(0, WIDTH - 1)}…` : t; };

export class Monitors {
  private readonly on: MonitorEvents;
  private readonly all = new Map<Monitor, ReturnType<typeof setTimeout> | undefined>();
  constructor(on: MonitorEvents) { this.on = on; }

  list(): Monitor[] { return [...this.all.keys()]; }
  of(p: Program): Monitor[] { return this.list().filter((m) => m.p === p); }

  add(o: { id: string; p: Program; own: boolean; pattern?: string | undefined; minutes: number }): Monitor {
    const m: Monitor = {
      id: o.id, p: o.p, own: o.own, minutes: o.minutes, ...(o.pattern ? { pattern: o.pattern } : {}), ...(o.own ? {} : { until: Date.now() + o.minutes * 60_000 }),
      lines: [], more: 0, minute: { from: Date.now(), n: 0 }, said: [], open: ["", ""], decode: [new StringDecoder("utf8"), new StringDecoder("utf8")],
    };
    this.keep(m);
    return m;
  }
  private keep(m: Monitor): void {
    m.p.watched = true;
    const t = m.until === undefined ? undefined : setTimeout(() => { this.drop(m); this.on.expired(m); }, Math.max(0, m.until - Date.now()));
    t?.unref?.();
    this.all.set(m, t);
  }
  drop(m: Monitor): void {
    if (!this.all.has(m)) return;
    clearTimeout(this.all.get(m));
    this.all.delete(m);
    if (this.of(m.p).length === 0) delete m.p.watched;
  }

  wrote(p: Program, b: Buffer, which: 0 | 1): void {
    if (!p.watched) return;
    for (const m of this.of(p)) {
      const all = (m.open[which] + m.decode[which].write(b)).split("\n");
      m.open[which] = all.pop()!.slice(-OPEN);
      this.take(m, all);
    }
  }
  /** The command is over. What it wrote last may have no line's end. Gives back those that ended with it. */
  ended(p: Program): Monitor[] {
    const all = this.of(p);
    for (const m of all) { this.take(m, m.open); this.drop(m); }
    return all;
  }

  private take(m: Monitor, all: readonly string[]): void {
    const find = m.pattern === undefined ? undefined : finder(m.pattern);
    let any = false;
    for (const l of all) {
      const line = clean(l.slice(-OPEN));
      if (line === "" || (find && find(line) === undefined)) continue;
      any = true;
      m.lines.push(line);
      if (m.lines.length > SHOWN) { m.lines.shift(); m.more++; }
      const now = Date.now();
      if (now - m.minute.from > 60_000) m.minute = { from: now, n: 0 };
      if (++m.minute.n > LINES) { this.tooMuch(m); return; }
    }
    if (any) this.on.line(m);
  }
  private tooMuch(m: Monitor): void { m.flood = true; this.drop(m); this.on.flood(m); }

  /** What pi hasn't been told: now it is. With `message` it counts as one, and too many of them end it. */
  told(m: Monitor, message: boolean): Told {
    const t = { lines: m.lines, more: m.more }, now = Date.now();
    m.lines = [];
    m.more = 0;
    if (message && this.all.has(m)) {
      m.said = [...m.said.filter((at) => now - at < 600_000), now];
      if (m.said.length > MESSAGES) this.tooMuch(m);
    }
    return t;
  }

  /** Over /reload. */
  hand(): Monitor[] { const all = this.list(); for (const t of this.all.values()) clearTimeout(t); this.all.clear(); return all; }
  again(all: readonly Monitor[]): void { for (const m of all) this.keep(m); }
}
