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
  /** Those of them that take turns, as others have the slots, or the only ones that are large enough (Turns.slicing). */
  waiting: number | null;
  /** What it draws from the wall, in steps of 10. */
  watts: number | null;
  /** °C, of the hottest part of its graphics cards. */
  temp: number | null;
}
const UNKNOWN: Load = { state: null, slots: null, requests: null, waiting: null, watts: null, temp: null };

/** They go up and down a little all the time: a new figure only when it's clearly another. */
export const steady = (n: number, before: number | null | undefined, step: number, apart: number): number => (typeof before === "number" && Math.abs(n - before) < apart ? before : Math.round(n / step) * step);

/** What Loads asks: each round, every node is looked at once. */
export function loads(pool: Pick<NodePool, "nodeOf" | "trouble">, meter: Pick<Meter, "wattsOf" | "tempOf">): () => (user: string) => Load {
  const before = new Map<string, Pick<Load, "watts" | "temp">>();
  const look = (n: ComputeNode): Load => {
    const { running, waiting } = n.busy;
    const [w, t, was] = [meter.wattsOf(n.id), meter.tempOf(n.id), before.get(n.id)];
    const now = { watts: w === null ? null : steady(w, was?.watts, 10, 8), temp: t === null ? null : steady(t, was?.temp, 1, 1.5) };
    before.set(n.id, now);
    const requests = running + waiting;
    return { state: "ready", slots: n.slots, requests, waiting: Math.min(requests, n.queue.turns.slicing), ...now };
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
  /** Whoever follows it hears this often of a change, and without one after so much. */
  loadMs: number; loadQuietMs: number;
}
/** `changed`: it isn't the same as the last time. False: it couldn't be told now. */
type Hear = (load: Load, changed: boolean) => boolean | void;
interface Follower { user: string; hear: Hear; text: string; at: number }

/** Tells everyone who shows it, all in the same round. Without anyone nothing is asked. */
export class Loads {
  private readonly all = new Set<Follower>();
  private timer?: ReturnType<typeof setInterval>;
  private stopped = false;
  constructor(private readonly look: () => (user: string) => Load, private readonly clock: () => number, private readonly times: LoadTimes = { loadMs: 2000, loadQuietMs: 20_000 }) {}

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
      clearInterval(this.timer);
      this.timer = undefined;
    };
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
    clearInterval(this.timer);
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
