// Measures how much electricity the nodes use, and whose requests use it (docs/electricity.md).
//
// A node says what its cards draw at a moment, by itself up to 10 times a second, or an older one when it's asked; the rest of the machine is an admin's estimate. Between two such samples the
// power is taken to go evenly from one to the other. What the machine draws anyway is idle; what is above that belongs to
// those whose requests hold a slot, moment by moment, in equal parts. The sum of all parts is always all of the energy.
//
// For each request it also adds up what was drawn until its first token and after it, for what a token needs (tokens.ts).
//
// It only watches: replies never wait for it, and when something fails here, a sample is missing and nothing else.

import type { Power } from "../nodes/node.ts";
import type { Held, Turns } from "../node-queue.ts";
import { type Energy, type Entry, IDLE, OTHER } from "./energy.ts";
import type { Machine } from "./plan.ts";
import { QUARTER } from "./price.ts";
import { addRow, rowOf, type TokenEnergy, type TokenEntry, type Work } from "./tokens.ts";

/** Samples further apart than this say nothing about the time between them. */
const MAX_GAP_MS = 60_000;
/** The card needs a moment to calm down: that long after the last reply, what it draws is still that person's. */
const AFTER_MS = 6000;
/** An idle card draws no more than this. What it really draws is learned. */
const [FIRST_IDLE_W, MOST_IDLE_W] = [12, 60];
/** From how many quiet stretches. */
const LOWS = 5;
/** A sample this long after the first request came: by then the card works. */
const FIRST_MS = 200;
const EVERY_MS = 2000;
const QUIET_MS = 12_000;
const SAVE_MS = 30_000;
const MS_PER_H = 3_600_000;

type Who = string | null;

/**
 * Splits the energy of one node. `t`: ms that are never set back, for how long something took; `wall`: the time of day at that moment.
 */
export class Splitter {
  private holders: readonly Held[] = [];
  /** Who was the last to hold a slot, and until when. */
  private last: Who = null;
  private ended = -Infinity;

  /** The last real sample. */
  private sampled = -Infinity;
  /** Where the open stretch begins: what was drawn there, and whether nothing ran. */
  private from = { watts: 0, quiet: false };
  private card = 0;
  private running = false;
  /** Up to when `held` is counted. */
  private counted = 0;
  /** ms of the open stretch, by quarter of an hour and person. */
  private held = new Map<number, Map<string, number>>();
  /** Stretches that are worked out, but only count if the next sample comes in time. */
  private waiting: Array<Omit<Entry, "node">> = [];
  /** ms of the open stretch by request, until its first token and after it; and what waits with the above. */
  private worked = new Map<Work, { read: number; wrote: number }>();
  private wattHours: Array<{ work: Work; read: number; wrote: number }> = [];
  /** The requests that aren't told yet. */
  private readonly works = new Set<Work>();

  /** The least the card drew in each of the last quiet stretches. */
  private readonly lows: number[] = [];

  constructor(private readonly machine: () => Machine, private readonly put: (e: Omit<Entry, "node">) => void, private readonly done: (w: Work, at: number) => void = () => {}) {}

  /** What is known from the last sample: watts, or null when that is too long ago. */
  watts(t: number): number | null {
    return t - this.sampled <= MAX_GAP_MS ? this.power(this.card, this.running) : null;
  }

  /** A request holds a slot, or did until a moment ago. */
  active(t: number): boolean {
    return this.holders.length > 0 || t - this.ended < AFTER_MS || (this.running && t - this.sampled <= MAX_GAP_MS);
  }

  private power(card: number, running: boolean): number {
    const m = this.machine();
    return (card + (running ? m.workingW : m.idleW)) / (m.efficiency / 100);
  }
  private get idleCard(): number {
    return this.lows.length ? Math.min(MOST_IDLE_W, ...this.lows) : FIRST_IDLE_W;
  }

  /** Others hold the slots now. True: it was quiet until this moment. */
  turn(holders: readonly Held[], t: number, wall: number): boolean {
    this.count(t, wall);
    const begins = holders.length > 0 && this.holders.length === 0 && t - this.ended >= AFTER_MS;
    if (begins) {
      // Up to here it was as before. Else a part of what this reply needs would count for the quiet time.
      this.close(this.from.watts, this.from.quiet);
      this.running = true;
      this.from = { watts: this.power(this.card, true), quiet: false };
    }
    if (holders.length === 0 && this.holders.length > 0) [this.last, this.ended] = [this.holders[0]!.who, t];
    this.holders = holders;
    for (const { work } of holders) if (work) this.works.add(work);
    return begins;
  }

  sample(p: Power, t: number, wall: number) {
    this.count(t, wall);
    const known = t - this.sampled <= MAX_GAP_MS;
    this.running = this.holders.length > 0 || p.busy === true;
    const quiet = !this.running && t - this.ended >= AFTER_MS;
    if (quiet) {
      if (this.from.quiet && this.lows.length) this.lows.push(Math.min(this.lows.pop()!, p.card));
      else this.lows.push(p.card);
      if (this.lows.length > LOWS) this.lows.shift();
    }
    const watts = this.power(p.card, this.running);
    if (known) {
      this.close(watts, quiet);
      this.keep();
    }
    this.tell(wall);
    this.sampled = t;
    this.card = p.card;
    this.from = { watts, quiet };
  }

  /** Nothing more comes: what is open goes on as it was. */
  end(t: number, wall: number) {
    this.count(t, wall);
    this.close(this.from.watts, this.from.quiet);
    this.keep();
    this.tell(wall);
    this.sampled = -Infinity;
  }

  private keep() {
    this.waiting.forEach(this.put);
    for (const { work, read, wrote } of this.wattHours) {
      work.wh.read += read;
      work.wh.wrote += wrote;
    }
    this.waiting = [];
    this.wattHours = [];
  }

  /** The requests that are over: all that was drawn for them is known now. */
  private tell(wall: number) {
    for (const w of this.works) {
      if (!w.over) continue;
      this.works.delete(w);
      if (w.tokens && !w.missed) this.done(w, Math.floor(wall / QUARTER) * QUARTER);
    }
  }

  /** Counts the time up to now for those who had the slots in it. */
  private count(t: number, wall: number) {
    const from = this.counted;
    this.counted = t;
    if (t - this.sampled > MAX_GAP_MS) {
      this.held.clear();
      this.waiting = [];
      for (const w of [...this.worked.keys(), ...this.wattHours.map((x) => x.work), ...this.holders.map((h) => h.work)]) if (w) w.missed = true;
      this.worked.clear();
      this.wattHours = [];
      // A node may never say what it draws: nothing of its requests is kept.
      for (const w of this.works) if (w.over) this.works.delete(w);
      return;
    }
    const toWall = wall - t;
    const add = (who: Who, a: number, b: number, share: number) => {
      while (a < b) {
        const at = Math.floor((a + toWall) / QUARTER) * QUARTER;
        // (Rounding could leave it on the spot.)
        const until = Math.min(b, Math.max(a + 1e-3, at + QUARTER - toWall));
        let by = this.held.get(at);
        if (!by) this.held.set(at, (by = new Map()));
        by.set(who ?? OTHER, (by.get(who ?? OTHER) ?? 0) + (until - a) * share);
        a = until;
      }
    };
    if (this.holders.length > 0) {
      for (const { who, work, writing } of this.holders) {
        add(who, from, t, 1 / this.holders.length);
        if (!work) continue;
        const ms = this.worked.get(work) ?? { read: 0, wrote: 0 };
        ms[writing ? "wrote" : "read"] += (t - from) / this.holders.length;
        this.worked.set(work, ms);
      }
      return;
    }
    const calm = Math.min(t, Math.max(from, this.ended + AFTER_MS));
    add(this.last, from, calm, 1);
    add(null, calm, t, 1);
  }

  /** Works out the open stretch, which ends with this power. */
  private close(watts: number, quiet: boolean) {
    const drawn = (this.from.watts + watts) / 2;
    // While nothing runs, all of it is idle: a card's figures go up and down a little by themselves.
    const idle = Math.min(drawn, this.power(this.from.quiet && quiet ? MOST_IDLE_W : this.idleCard, false));
    for (const [at, by] of this.held) {
      let all = 0;
      for (const [who, ms] of by) {
        all += ms;
        if (drawn > idle) this.waiting.push({ at, who, wh: ((drawn - idle) * ms) / MS_PER_H });
      }
      this.waiting.push({ at, who: IDLE, wh: (idle * all) / MS_PER_H });
    }
    this.held.clear();
    const wh = Math.max(0, drawn - idle) / MS_PER_H;
    for (const [work, ms] of this.worked) this.wattHours.push({ work, read: ms.read * wh, wrote: ms.wrote * wh });
    this.worked.clear();
  }
}

/** What the meter needs of a node (nodes/node.ts). */
export interface Metered {
  readonly id: string;
  readonly queue: { readonly turns: Pick<Turns, "holders" | "onHeld"> };
  readonly reachable: boolean;
  /** It says by itself what it draws, to `onPower`. Else it's asked. */
  readonly tellsPower?: boolean;
  onPower?: ((p: Power) => void) | null;
  power(): Promise<Power | null>;
}

export interface MeterDeps {
  nodes: () => Metered[];
  energy: Pick<Energy, "add">;
  tokens?: Pick<TokenEnergy, "add">;
  /** Of a node, by its id. */
  machine: (node: string) => Machine;
  now?: () => number;
  clock?: () => number;
  /** There is a new sample. */
  sampled?: () => void;
  /** How often nodes are asked while they work, and while they don't. */
  everyMs?: number;
  quietMs?: number;
}

export class Meter {
  private readonly on = new Map<Metered, { split: Splitter; asking: boolean; askedAt: number; temp: number | null }>();
  /** Not saved yet. */
  private readonly open = new Map<string, Entry>();
  private readonly openTokens = new Map<string, TokenEntry>();
  private savedAt: number;
  private readonly timer: ReturnType<typeof setInterval>;
  private readonly now: () => number;
  private readonly clock: () => number;
  private stopped = false;

  constructor(private readonly d: MeterDeps) {
    this.now = d.now ?? Date.now;
    this.clock = d.clock ?? (() => performance.now());
    this.savedAt = this.clock();
    this.timer = setInterval(() => safely(() => this.tick()), d.everyMs ?? EVERY_MS);
    this.timer.unref?.();
    safely(() => this.tick());
  }

  /** What all nodes that say it draw now; null: none does. */
  get watts(): number | null {
    const all = [...this.on.values()].map((m) => m.split.watts(this.clock())).filter((w) => w !== null);
    return all.length ? all.reduce((a, b) => a + b, 0) : null;
  }

  /** What one of them draws now; null: it doesn't say. */
  wattsOf(id: string): number | null {
    for (const [n, m] of this.on) if (n.id === id) return m.split.watts(this.clock());
    return null;
  }

  /** How hot the hottest part of its cards is, in °C, from the same moment. */
  tempOf(id: string): number | null {
    for (const [n, m] of this.on) if (n.id === id) return m.split.watts(this.clock()) === null ? null : m.temp;
    return null;
  }

  private tick() {
    const nodes = this.d.nodes();
    for (const n of [...this.on.keys()]) if (!nodes.includes(n)) this.leave(n);
    for (const n of nodes) {
      const m = this.on.get(n) ?? this.follow(n);
      const [age, every] = [this.clock() - m.askedAt, this.d.everyMs ?? EVERY_MS];
      // (Half a step: timers don't come to the ms.)
      if (age >= (m.split.active(this.clock()) ? every : (this.d.quietMs ?? QUIET_MS)) - every / 2) void this.ask(n);
    }
    if (this.clock() - this.savedAt >= SAVE_MS) this.save();
  }

  private follow(n: Metered) {
    const split = new Splitter(() => this.d.machine(n.id), (e) => {
      const key = `${e.at} ${n.id} ${e.who}`;
      const entry = this.open.get(key);
      if (entry) entry.wh += e.wh;
      else this.open.set(key, { ...e, node: n.id });
    }, (w, at) => {
      const [key, row] = [`${at} ${n.id} ${w.model}`, rowOf(w.tokens!, w.wh)];
      const entry = this.openTokens.get(key);
      if (entry) addRow(entry.row, row);
      else this.openTokens.set(key, { at, node: n.id, model: w.model, row });
    });
    const m = { split, asking: false, askedAt: -Infinity, temp: null };
    this.on.set(n, m);
    // Called in the middle of a reply's way through the queue.
    n.queue.turns.onHeld = () => safely(() => {
      if (split.turn(n.queue.turns.holders, this.clock(), this.now())) setTimeout(() => void this.ask(n), Math.min(FIRST_MS, this.d.everyMs ?? EVERY_MS)).unref?.();
    });
    split.turn(n.queue.turns.holders, this.clock(), this.now());
    n.onPower = (p) => this.heard(n, p);
    return m;
  }

  private leave(n: Metered) {
    n.queue.turns.onHeld = n.onPower = null;
    this.on.get(n)?.split.end(this.clock(), this.now());
    this.on.delete(n);
  }

  private async ask(n: Metered) {
    const m = this.on.get(n);
    if (this.stopped || !m || m.asking || !n.reachable || n.tellsPower) return;
    m.asking = true;
    m.askedAt = this.clock();
    const p = await n.power().catch(() => null);
    m.asking = false;
    // (It may have begun to say it by itself meanwhile, and this is older.)
    if (p && this.on.get(n) === m && !n.tellsPower) this.heard(n, p);
  }

  private heard(n: Metered, p: Power) {
    const m = this.on.get(n);
    if (this.stopped || !m) return;
    m.temp = p.temp ?? null;
    m.askedAt = this.clock();
    safely(() => m.split.sample(p, this.clock(), this.now()));
    this.d.sampled?.();
  }

  /** Stores what was measured up to the last sample. What can't be stored now is kept for the next time. */
  save() {
    this.savedAt = this.clock();
    if (this.open.size > 0) safely(() => {
      this.d.energy.add(this.open.values());
      this.open.clear();
    });
    if (this.openTokens.size > 0) safely(() => {
      this.d.tokens?.add(this.openTokens.values());
      this.openTokens.clear();
    });
  }

  stop() {
    if (this.stopped) return;
    this.stopped = true;
    clearInterval(this.timer);
    safely(() => [...this.on.keys()].forEach((n) => this.leave(n)));
    this.save();
  }
}

/** Nothing that goes wrong here may reach a reply. */
function safely(what: () => void) {
  try {
    what();
  } catch (err) {
    console.error("electricity: not measured:", err instanceof Error ? err.message : err);
  }
}
