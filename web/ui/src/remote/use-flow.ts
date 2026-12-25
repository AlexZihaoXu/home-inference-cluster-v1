// The tree of a workflow, while somebody looks at it. The conversation, the strip and the panel can all show the same one: they share one stream.

import { useCallback, useEffect, useMemo, useSyncExternalStore } from "react";
import { type Twig, treeOf } from "./flow";
import { place } from "./running";
import { stream } from "./stream";
import type { FlowNode, Item, PlacedNode } from "./types";

export interface Grown {
  /** Null: nothing came yet, or pi's package doesn't tell of a tree. */
  nodes: readonly PlacedNode[] | null;
  items: readonly Item[];
  /** Something of it was left out. */
  cut: boolean;
  /** pi has told something. */
  came: boolean;
  /** Why there is nothing, in words for people. */
  trouble: string | null;
}
const NOTHING: Grown = { nodes: null, items: [], cut: false, came: false, trouble: null };
interface One { now: Grown; users: number; stop: (() => void) | null; ends?: ReturnType<typeof setTimeout>; listeners: Set<() => void> }
const all = new Map<string, One>();
/** Trees that nobody looks at now are kept for when somebody does again, as many as these. */
const KEPT = 6;
/** Between two that show it, as one opens and the other closes, the stream goes on. */
const ENDS_MS = 500;

const keyOf = (session: string, flow: string) => `${session} ${flow}`;
function oneOf(key: string): One {
  let one = all.get(key);
  if (!one) {
    all.set(key, (one = { now: NOTHING, users: 0, stop: null, listeners: new Set() }));
    for (const [k, o] of all) if (all.size > KEPT && k !== key && !o.users && !o.stop && !o.listeners.size) all.delete(k);
  }
  return one;
}

function watch(session: string, flow: string): () => void {
  const one = oneOf(keyOf(session, flow));
  const set = (change: Partial<Grown>) => {
    one.now = { ...one.now, ...change };
    one.listeners.forEach((l) => l());
  };
  one.users++;
  clearTimeout(one.ends);
  if (!one.stop) {
    let frame = 0;
    let last: { items?: Item[]; tree?: FlowNode[]; treeCut?: boolean } = {};
    const stop = stream(`/api/remote/${encodeURIComponent(session)}/agent?agent=${encodeURIComponent(flow)}`, ["agent", "gone"], {
      on: (name, data) => {
        if (name === "gone") {
          stop();
          return set({ came: true, trouble: "Its steps aren't there any more." });
        }
        // Each has all of it, so only the last one counts.
        last = data as typeof last;
        frame ||= requestAnimationFrame(() => {
          frame = 0;
          const { nodes } = one.now;
          set({ nodes: last.tree ? place(last.tree.map((n) => ({ ...n, ms: n.ms ?? 0 })), nodes) : nodes, items: last.items ?? [], cut: !!last.treeCut, came: true, trouble: null });
        });
      },
      // Offline is for the page to say.
      onRefused: (status, message) => status !== 409 && status !== 404 && set({ trouble: message }),
    });
    one.stop = () => {
      stop();
      cancelAnimationFrame(frame);
    };
  }
  return () => {
    if (--one.users) return;
    one.ends = setTimeout(() => {
      one.stop?.();
      one.stop = null;
    }, ENDS_MS);
  };
}

/** `flow`: null when there's none. Off, what was there stays until it's on again. */
export function useFlow(session: string, flow: string | null, on: boolean): Grown & { tree: readonly Twig[] | null } {
  const key = flow === null ? null : keyOf(session, flow);
  const now = useSyncExternalStore(
    useCallback((l: () => void) => {
      if (key === null) return () => {};
      const one = oneOf(key);
      one.listeners.add(l);
      return () => void one.listeners.delete(l);
    }, [key]),
    () => (key === null ? NOTHING : (all.get(key)?.now ?? NOTHING)),
    () => NOTHING,
  );
  useEffect(() => (on && flow !== null ? watch(session, flow) : undefined), [session, flow, on]);
  const { nodes } = now;
  const tree = useMemo(() => nodes && treeOf(nodes), [nodes]);
  return useMemo(() => ({ ...now, tree }), [now, tree]);
}
