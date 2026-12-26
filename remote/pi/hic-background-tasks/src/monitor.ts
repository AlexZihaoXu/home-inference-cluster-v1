// Monitors: each line that a command writes, or each that a pattern is in, is something pi is told. This takes the lines out of the
// output, writes them all to a file, and decides when pi is told: each message wakes the model. background.ts does the telling.

import { StringDecoder } from "node:string_decoder";
import { known } from "./pattern.ts";
import { append, shut, type Program } from "./programs.ts";
import { plain } from "../../hic-core/src/protocol.ts";

/** In one message; more of them are a summary. */
export const SHOWN = 20;
const WIDTH = 500;
/** So long a line can be in the file, and so much is read at once, or what came in so many ms. */
const WHOLE = 64 * 1024, GATHER = 50;
/** Messages that go out as things happen: so many at once, and then one more every 3 minutes. Or this many lines in a minute. After
 *  that they're collected, for so many minutes, until it's calm and there is room for some again. */
const FREE = 10, REFILL = 3 * 60_000, LINES = 100, CALM = 5, STEPS = [1, 2, 5, 10, 15].map((m) => m * 60_000);
/** Lines that differ only in numbers and ids are one kind. Kept: these since the last message, and those that pi knows of. */
const KINDS = 200, KNOWN = 1000, KEY = 200;
/** Lines whose kind is looked at in a second; it costs more than the rest. */
const LOOKED = 50_000;

interface Kind { n: number; example: string }
export interface Monitor {
  /** From the same numbers as the commands. */
  id: string;
  /** What it watches: with `own` a command that was started for it, which ends with it. */
  p: Program; own: boolean; pattern?: string;
  /** When its time is up; the command of its own has the limit itself. */
  until?: number; minutes: number;
  /** ms from one message to the next, if pi chose it. */
  every?: number;
  /** Not told yet: how many, the last of them, and their kinds. */
  n: number; lines: string[]; kinds: Map<string, Kind>;
  known: Set<string>;
  /** Since it began, and the file with all of them; without a pattern that is the command's log. */
  total: number; file: string; saved: { file?: number; written: number };
  /** Messages it may still send as things happen, as of `at`. */
  free: number; at: number;
  /** They're collected, and how long the next time; or that has just ended. */
  busy: boolean; step: number; calm: boolean;
  /** When pi was told last, and when it may be again. */
  last: number; next: number;
  /** In this minute, and those whose kind was looked at in this second. */
  minute: { from: number; n: number }; second: { from: number; n: number };
  open: [string, string]; decode: [StringDecoder, StringDecoder];
  /** It was ended, as its pattern takes too long. */
  slow?: true;
  /** Who looks at its lines before pi does (looks.ts), what counts as news then, and what one look leaves for the next. Without it, and from before 1.24.0, they go to pi. */
  where?: "branch" | "fresh" | "direct"; prompt?: string; note?: string;
  /** What is being looked at. It stays here until the look is over. */
  taken?: Pick<Monitor, "n" | "lines" | "kinds"> & { /** Kinds that pi didn't know of. */ fresh: string[] };
  /** How many looks there were, how the last one went, and how many in a row have failed. */
  looks?: number; looked?: { at: number; end: "nothing" | "report" | "merge" | "failed"; line: string }; fails?: number;
}
export interface Told {
  n: number;
  /** The last of them, or their kinds if there were too many. */
  lines: string[]; kinds?: { n: number; example: string; fresh: boolean }[];
  /** Of kinds that aren't in the list, or that weren't looked at. */
  rest: number;
  /** The time in which they came. */
  ms: number;
  /** When the next message comes, if they're collected; or that they no longer are. */
  wait?: number; calm?: boolean;
}

export interface MonitorEvents { line: (m: Monitor) => void; slow: (m: Monitor) => void; expired: (m: Monitor) => void }
interface Timers { end?: ReturnType<typeof setTimeout>; read?: ReturnType<typeof setTimeout>; next?: ReturnType<typeof setTimeout> }

/** Anything but plain letters and signs. */
const ODD = /[^\n\t -~]/;
const clip = (l: string, most = WIDTH) => { const t = l.trim(); return t.length > most ? `${t.slice(0, most - 1)}…` : t; };
/** "GET /items/17 took 0.3 s" and "GET /items/9 took 12 s" are one kind. */
export const kindOf = (l: string): string => l.trim().slice(0, KEY).replace(/[\w.:-]+/g, (w) => (/\d/.test(w) || /^[a-f]{8,}$/i.test(w) ? "#" : w)).replace(/#(?:[\s,/+-]*#)+/g, "#");
const two = (n: number) => String(n).padStart(2, "0");
const stamp = (at: number) => { const d = new Date(at); return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())} ${two(d.getHours())}:${two(d.getMinutes())}:${two(d.getSeconds())}`; };

const fresh = (o: { id: string; p: Program; pattern?: string | undefined }, now: number) => ({
  n: 0, lines: [] as string[], kinds: new Map<string, Kind>(), known: new Set<string>(), total: 0, saved: { written: 0 },
  file: o.pattern === undefined ? o.p.log : o.p.log.replace(/[^/\\]*$/, `${o.id}.matches.log`),
  free: FREE, at: now, busy: false, step: 0, calm: false, last: now, next: 0, minute: { from: now, n: 0 }, second: { from: now, n: 0 },
});

export class Monitors {
  private readonly on: MonitorEvents;
  private readonly all = new Map<Monitor, Timers>();
  constructor(on: MonitorEvents) { this.on = on; }

  list(): Monitor[] { return [...this.all.keys()]; }
  of(p: Program): Monitor[] { return this.list().filter((m) => m.p === p); }

  add(o: { id: string; p: Program; own: boolean; pattern?: string | undefined; minutes: number; every?: number | undefined; look?: Pick<Monitor, "where" | "prompt" | "note"> | undefined }): Monitor {
    const now = Date.now(), m: Monitor = {
      id: o.id, p: o.p, own: o.own, minutes: o.minutes, ...(o.pattern ? { pattern: o.pattern } : {}), ...(o.every ? { every: o.every } : {}), ...(o.own ? {} : { until: now + o.minutes * 60_000 }),
      ...fresh(o, now), ...o.look, open: ["", ""], decode: [new StringDecoder("utf8"), new StringDecoder("utf8")],
    };
    this.keep(m);
    return m;
  }
  private keep(m: Monitor): void {
    m.p.watched = true;
    const t: Timers = {};
    this.all.set(m, t);
    if (m.until !== undefined) this.timer(t, "end", m.until - Date.now(), () => { this.drop(m); this.on.expired(m); });
    // It's there before anything is in it, or looking into it would be an error.
    if (m.pattern !== undefined) append(m.saved, m.file, Buffer.alloc(0));
  }
  private timer(t: Timers, which: keyof Timers, ms: number, f: () => void): void {
    clearTimeout(t[which]);
    t[which] = setTimeout(() => { delete t[which]; f(); }, Math.max(0, ms));
    t[which]!.unref?.();
  }
  /** `end`: also a line that isn't over yet. */
  drop(m: Monitor, end = false): void {
    if (!this.all.has(m)) return;
    this.read(m, end);
    for (const t of Object.values(this.all.get(m) ?? {})) clearTimeout(t);
    this.all.delete(m);
    shut(m.saved);
    if (this.of(m.p).length === 0) delete m.p.watched;
  }

  wrote(p: Program, b: Buffer, which: 0 | 1): void {
    if (!p.watched) return;
    for (const m of this.of(p)) {
      m.open[which] += m.decode[which].write(b);
      const t = this.all.get(m)!;
      if (m.open[which].length >= WHOLE) this.read(m); else if (!t.read) this.timer(t, "read", GATHER, () => this.read(m));
    }
  }
  /** The command is over. What it wrote last may have no line's end. Gives back those that ended with it. */
  ended(p: Program): Monitor[] {
    const all = this.of(p);
    for (const m of all) { this.drop(m, true); if (m.n > 0) this.on.line(m); }
    return all;
  }

  // ---- lines ----

  private read(m: Monitor, end = false): void {
    for (const which of [0, 1] as const) {
      if (m.slow || m.open[which] === "") continue;
      const text = m.open[which], at = end ? text.length : text.lastIndexOf("\n") + 1, rest = text.slice(at);
      // Of a line that is written over again and again only what it is now, and of one without end its beginning.
      m.open[which] = rest.slice(rest.lastIndexOf("\r", rest.length - 2) + 1).slice(0, WHOLE);
      if (at > 0) this.take(m, text.slice(0, at));
    }
  }
  private take(m: Monitor, text: string): void {
    let all = text.split("\n");
    if (ODD.test(text)) all = all.map((l) => plain(l.replace(/\r+$/, "").replace(/^.*\r/s, "")));
    all = all.map((l) => l.trimEnd()).filter(Boolean);
    if (m.pattern !== undefined) {
      try { const from = all; all = known(m.pattern).find(from).map((i) => from[i]!); } catch { m.slow = true; this.drop(m); this.on.slow(m); return; }
    }
    if (all.length === 0) return;
    const now = Date.now();
    if (m.pattern !== undefined) { const at = stamp(now); append(m.saved, m.file, Buffer.from(all.map((l) => `${at} ${l}\n`).join(""))); }
    m.n += all.length;
    m.total += all.length;
    m.lines = [...m.lines, ...all.slice(-SHOWN).map((l) => clip(l))].slice(-SHOWN);
    this.sort(m, all, now);
    if (now - m.minute.from > 60_000) m.minute = { from: now, n: 0 };
    m.minute.n += all.length;
    if (m.minute.n > LINES && !m.every) m.busy = true;
    this.due(m);
  }
  private sort(m: Monitor, all: readonly string[], now: number): void {
    if (now - m.second.from > 1000) m.second = { from: now, n: 0 };
    const some = all.slice(0, Math.max(0, LOOKED - m.second.n));
    m.second.n += some.length;
    let before = "", kind: Kind | undefined;
    for (const l of some) {
      if (l !== before) {
        const key = kindOf(l);
        kind = m.kinds.get(key);
        if (!kind && m.kinds.size < KINDS) m.kinds.set(key, (kind = { n: 0, example: clip(l, 300) }));
        before = l;
      }
      if (kind) kind.n++;
    }
  }

  // ---- when pi is told ----

  private refill(m: Monitor, now: number): void { m.free = Math.min(FREE, m.free + Math.max(0, now - m.at) / REFILL); m.at = now; }
  /** Now, or when the time for the next message has come. */
  due(m: Monitor): void {
    const now = Date.now(), t = this.all.get(m);
    if (m.n === 0 || !t) return;
    if (now < m.next) { if (!t.next) this.timer(t, "next", m.next - now, () => this.due(m)); return; }
    this.refill(m, now);
    // The first of a flood has no time behind it that could have been calm.
    if (m.busy && m.next > 0 && m.n <= SHOWN && m.free >= CALM) Object.assign(m, { busy: false, step: 0, calm: true });
    this.on.line(m);
  }

  /** What pi hasn't been told: now it is. `message`: it's one of its own, and not part of something else. */
  told(m: Monitor, message: boolean): Told {
    const now = Date.now(), t: Told = { n: m.n, lines: m.lines, rest: 0, ms: now - m.last };
    if (m.n > SHOWN) {
      const kinds = [...m.kinds].map(([key, k]) => ({ ...k, fresh: m.known.size > 0 && !m.known.has(key) })).sort((a, b) => b.n - a.n), news = kinds.filter((k) => k.fresh).slice(0, 5);
      t.kinds = [...news, ...kinds.filter((k) => !news.includes(k)).slice(0, 8 - news.length)];
      t.rest = m.n - t.kinds.reduce((n, k) => n + k.n, 0);
    }
    for (const key of m.kinds.keys()) { m.known.delete(key); m.known.add(key); }
    for (const key of m.known) { if (m.known.size <= KNOWN) break; m.known.delete(key); }
    Object.assign(m, { n: 0, lines: [], kinds: new Map(), last: now });
    if (t.n === 0 || !this.all.has(m)) return t;
    this.refill(m, now);
    if (message) m.free = Math.max(0, m.free - 1);
    if (m.every) m.next = now + m.every;
    else {
      if (m.free < 1) m.busy = true;
      if (m.busy) { t.wait = STEPS[Math.min(m.step++, STEPS.length - 1)]!; m.next = now + t.wait; }
      else { m.next = 0; if (m.calm) t.calm = true; }
    }
    m.calm = false;
    return t;
  }

  /** The same for a look, and the next one isn't sooner than in `apart` ms. If this one isn't finished, `back` has it all again. */
  look(m: Monitor, apart: number): Told {
    this.back(m);
    const taken = { n: m.n, lines: m.lines, kinds: m.kinds, fresh: [...m.kinds.keys()].filter((k) => !m.known.has(k)) }, t = this.told(m, true);
    m.taken = taken;
    m.next = Math.max(m.next, Date.now() + apart);
    return t;
  }
  back(m: Monitor): void {
    const { taken } = m;
    if (!taken) return;
    delete m.taken;
    const kinds = new Map([...taken.kinds].map(([key, k]) => [key, { ...k }]));
    for (const [key, k] of m.kinds) { const was = kinds.get(key); if (was) was.n += k.n; else if (kinds.size < KINDS) kinds.set(key, k); }
    for (const key of taken.fresh) m.known.delete(key);
    Object.assign(m, { n: taken.n + m.n, lines: [...taken.lines, ...m.lines].slice(-SHOWN), kinds, next: 0 });
  }

  /** Over /reload. */
  hand(): Monitor[] {
    for (const [m, t] of this.all) { for (const x of Object.values(t)) clearTimeout(x); shut(m.saved); }
    const all = this.list();
    this.all.clear();
    return all;
  }
  again(all: readonly Monitor[]): void {
    for (const m of all) {
      // Before 1.11.0 there was less to a monitor, and the lines had a count of those left out.
      if (m.total === undefined) { const n = m.lines.length + ((m as { more?: number }).more ?? 0); Object.assign(m, { ...fresh(m, Date.now()), n, total: n, lines: m.lines }); }
      this.keep(m);
      this.back(m);
      this.due(m);
      this.wrote(m.p, Buffer.alloc(0), 0);
    }
  }
}
