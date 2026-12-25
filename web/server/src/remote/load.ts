// How the node of someone's requests is doing, for the status line of their pi: numbers only, never whose the requests are, which
// node it is or what anything costs.

import type { Meter } from "../electricity/meter.ts";
import type { ComputeNode } from "../nodes/node.ts";
import type { NodePool } from "../nodes/pool.ts";

/** null: it isn't known. */
export interface Load {
  /** Whether replies are written now. Else the rest is null. */
  state: "ready" | "starting" | "offline" | null;
  /** How many requests it can write at the same time. */
  slots: number | null;
  /** All that run or wait there: with more than `slots` they take turns. */
  requests: number | null;
  /** What it draws from the wall, in steps of 10. */
  watts: number | null;
}

/** It goes up and down a little all the time: a new figure only when it's clearly another. */
export const steady = (watts: number, before: number | null | undefined): number => (typeof before === "number" && Math.abs(watts - before) < 8 ? before : Math.round(watts / 10) * 10);

/** For the hub: each round, every node is looked at once. */
export function loads(pool: Pick<NodePool, "nodeOf" | "trouble">, meter: Pick<Meter, "wattsOf">): () => (user: string) => Load {
  const shown = new Map<string, number>();
  const look = (n: ComputeNode): Load => {
    const [now, { running, waiting }] = [meter.wattsOf(n.id), n.busy];
    const watts = now === null ? null : steady(now, shown.get(n.id));
    if (watts === null) shown.delete(n.id);
    else shown.set(n.id, watts);
    return { state: "ready", slots: n.slots, requests: running + waiting, watts };
  };
  return () => {
    const round = new Map<ComputeNode, Load>();
    return (user) => {
      const n = pool.nodeOf(user);
      if (!n) return { state: pool.trouble, slots: null, requests: null, watts: null };
      if (!round.has(n)) round.set(n, look(n));
      return round.get(n)!;
    };
  };
}
