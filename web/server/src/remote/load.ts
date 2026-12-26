// How the node of someone's requests is doing, for the lines below the editor of their pi and on the Code page: numbers only, never
// whose the requests are, which node it is or what anything costs.

import type { Meter } from "../electricity/meter.ts";
import { type Route, withKey } from "../http.ts";
import type { ComputeNode } from "../nodes/node.ts";
import type { NodePool } from "../nodes/pool.ts";
import { ApiError } from "../outside/errors.ts";
import { RateLimit } from "../shares/limit.ts";
import { Waiting } from "./limits.ts";
import { Outbox, sse } from "./outbox.ts";

/** null: it isn't known. */
export interface Load {
  /** Whether replies are written now. Else the rest is null. */
  state: "ready" | "starting" | "offline" | null;
  /** How many requests it can write at the same time. */
  slots: number | null;
  /** All that run or wait there. */
  requests: number | null;
  /** Those of them that take turns, as others have the slots, or the only ones that are large enough (Turns.slicing). With more requests than slots
   * some always do, also when they went to the node another way than through here. */
  waiting: number | null;
  /** Tokens a second in which one reply is written there: the average of the last ones, without waiting and reading. */
  speed: number | null;
  /** What it draws from the wall, in steps of 10. */
  watts: number | null;
  /** °C, of the hottest part of its graphics cards. */
  temp: number | null;
}
const UNKNOWN: Load = { state: null, slots: null, requests: null, waiting: null, speed: null, watts: null, temp: null };

/** They go up and down a little all the time: a new figure only when it's clearly another. */
export const steady = (n: number, before: number | null | undefined, step: number, apart: number): number => (typeof before === "number" && Math.abs(n - before) < apart ? before : Math.round(n / step) * step);

/** ms the shown figures look back. While a prompt is read, a card's power jumps by 60 W and more ten times a second, up and down: nobody
 * could read that. So short a time still shows a new load at once. */
const MEAN_MS = 200;
/** The shown power is the average of so many ms on top: even while a reply is written it goes up and down by about a twentieth. */
const WINDOW_MS = 2000;

/** The average of the last WINDOW_MS. Each value stands for the time since the one before, the first one for all of it: so after a while in
 * which nobody asked, only the new one counts. */
export class Window {
  private all: { at: number; v: number }[] = [];
  add(at: number, v: number | null): number | null {
    if (v === null) {
      this.all = [];
      return null;
    }
    const from = at - WINDOW_MS;
    this.all = this.all.filter((x) => x.at > from && x.at < at);
    this.all.push({ at, v });
    let sum = 0, since = from;
    for (const x of this.all) {
      sum += x.v * (x.at - since);
      since = x.at;
    }
    return sum / WINDOW_MS;
  }
}

/** At least 1: a reply that is written at all isn't written at 0. */
const whole = (speed: number | null) => (speed === null ? null : Math.max(1, Math.round(speed)));

/** What Loads asks: each round, every node is looked at once. */
export function loads(pool: Pick<NodePool, "nodeOf" | "trouble">, meter: Pick<Meter, "wattsOf" | "tempOf">, clock: () => number = () => performance.now()): () => (user: string) => Load {
  const before = new Map<string, { at: number; w: number | null; t: number | null; power: Window; watts: number | null; temp: number | null }>();
  const look = (n: ComputeNode): Load => {
    const { running, waiting } = n.busy;
    const [at, was] = [clock(), before.get(n.id)];
    const mean = (v: number | null, b: number | null | undefined) => (v === null || typeof b !== "number" ? v : v + (b - v) * Math.exp((was!.at - at) / MEAN_MS));
    const [w, t] = [mean(meter.wattsOf(n.id), was?.w), mean(meter.tempOf(n.id), was?.t)];
    const power = was?.power ?? new Window(), shown = power.add(at, w);
    const now = { watts: shown === null ? null : steady(shown, was?.watts, 10, 8), temp: t === null ? null : steady(t, was?.temp, 1, 1.5) };
    before.set(n.id, { at, w, t, power, ...now });
    const requests = running + waiting;
    return { state: "ready", slots: n.slots, requests, waiting: Math.min(requests, Math.max(n.queue.turns.slicing, requests - (n.slots ?? requests))), speed: whole(n.tokensPerS), ...now };
  };
  return () => {
    const round = new Map<ComputeNode, Load>();
    return (user) => {
      const n = pool.nodeOf(user);
      if (!n) return { ...UNKNOWN, state: pool.trouble };
      if (!round.has(n)) round.set(n, look(n));
      return round.get(n)!;
    };
  };
}

export interface LoadTimes {
  /** Whoever follows it hears of a change at once, but no more often than `loadLeastMs`; of what nothing tells, because only time
   * passed, after `loadMs`; and without a change after `loadQuietMs`. */
  loadMs: number; loadQuietMs: number; loadLeastMs?: number;
}
/** `changed`: it isn't the same as the last time. False: it couldn't be told now. */
type Hear = (load: Load, changed: boolean) => boolean | void;
interface Follower { user: string; hear: Hear; text: string; at: number }

/** Tells everyone who shows it, all in the same round. Without anyone nothing is asked. */
export class Loads {
  private readonly all = new Set<Follower>();
  private timer?: ReturnType<typeof setInterval>;
  private soon?: ReturnType<typeof setTimeout>;
  private toldAt = -Infinity;
  private stopped = false;
  constructor(private readonly look: () => (user: string) => Load, private readonly clock: () => number, private readonly times: LoadTimes = { loadMs: 1000, loadQuietMs: 20_000 }) {}

  /** The first time at once. Returns how to stop. */
  follow(user: string, hear: Hear): () => void {
    if (this.stopped) return () => {};
    const f: Follower = { user, hear, text: "", at: -Infinity };
    this.all.add(f);
    this.tell([f]);
    this.timer ??= setInterval(() => this.tell(this.all), this.times.loadMs);
    return () => {
      this.all.delete(f);
      if (this.all.size > 0) return;
      this.rest();
    };
  }

  private rest() {
    clearInterval(this.timer);
    clearTimeout(this.soon);
    this.timer = this.soon = undefined;
  }

  /** Something may be different now. Called in the middle of it, so it's looked at right after. */
  poke() {
    if (this.stopped || this.all.size === 0 || this.soon) return;
    this.soon = setTimeout(() => {
      this.soon = undefined;
      this.toldAt = this.clock();
      this.tell(this.all);
    }, Math.max(0, this.toldAt + (this.times.loadLeastMs ?? 100) - this.clock()));
  }

  /** What goes wrong here is only a number that isn't shown. */
  private tell(to: Iterable<Follower>) {
    try {
      const [of, now, known] = [this.look(), this.clock(), new Map<string, { load: Load; text: string }>()];
      for (const f of [...to]) {
        let mine = known.get(f.user);
        if (!mine) {
          const load = of(f.user);
          known.set(f.user, (mine = { load, text: JSON.stringify(load) }));
        }
        const changed = mine.text !== f.text;
        if ((!changed && now - f.at < this.times.loadQuietMs) || !this.all.has(f) || f.hear(mine.load, changed) === false) continue;
        [f.text, f.at] = [mine.text, now];
      }
    } catch (err) {
      console.error("remote: the load isn't known:", err instanceof Error ? err.name : typeof err);
    }
  }

  stop() {
    this.stopped = true;
    this.all.clear();
    this.rest();
  }
}

/** One for each pi that isn't shared. */
const MAX_STREAMS = 20;

/** The same for a pi that isn't shared: GET /v1/remote/load, for as long as its key works. */
export class LoadStreams {
  private readonly open = new Map<Outbox, { key: string; user: string }>();
  private readonly waiting = new Waiting();
  private readonly opens: RateLimit;
  constructor(private readonly d: { loads: Loads; clock: () => number; /** Why a key that worked doesn't any more. */ refused: (key: string) => string | null }) {
    this.opens = new RateLimit(60, 1, d.clock);
  }

  readonly route: Route = withKey("GET", "/v1/remote/load", (c, key) => {
    const user = key.user_id;
    const wait = this.opens.take(user);
    if (wait > 0) throw new ApiError(429, "too_many_requests", "Too many requests. Try again in a moment.", null, wait);
    if ([...this.open.values()].filter((s) => s.user === user).length >= MAX_STREAMS) throw new ApiError(429, "too_many_requests", `At most ${MAX_STREAMS} of these can be open at the same time.`, null, 60);
    let leave: (() => void) | undefined;
    const out: Outbox = new Outbox({
      person: user, waiting: this.waiting, clock: this.d.clock,
      closed: () => {
        this.open.delete(out);
        leave?.();
      },
    });
    this.open.set(out, { key: key.id, user });
    leave = this.d.loads.follow(user, (load, changed) => (changed ? out.push(sse("server", load)) : out.tick()));
    c.server.timeout(c.req, 0); // it's quiet most of the time
    return out.response();
  });

  get busy(): boolean {
    return this.open.size > 0;
  }

  /** A key was deleted or switched off, or its owner can't use it any more. */
  recheck() {
    for (const [out, { key }] of [...this.open]) if (this.d.refused(key)) out.close();
  }

  shutdown() {
    for (const out of [...this.open.keys()]) out.close();
  }
}
