// What ends in a list of things at work goes from it slowly: commands, helpers, and the pieces of a workflow.

import { useEffect, useRef, useState } from "react";
import { isReady, runs } from "./running";
import type { Entry } from "./types";

type Known = Pick<Entry, "id" | "state">;
const stands = (p: Known) => runs(p) || isReady(p);
/** One that ends stays where it is for a moment, to see how it went, and then goes to the others that have ended. */
const STAYS_MS = 2000, FOLDS_MS = 220;
/** A list where one that is gone stays in its place for as long as it folds away. */
export function useGoing<T extends { id: string }>(list: readonly T[]): Array<{ it: T; goes: boolean }> {
  const kept = useRef(list);
  const [, again] = useState(0);
  const now = new Map(list.map((x) => [x.id, x]));
  const had = new Set(kept.current.map((x) => x.id));
  kept.current = [...kept.current.map((x) => now.get(x.id) ?? x), ...list.filter((x) => !had.has(x.id))];
  useEffect(() => {
    if (kept.current.length === list.length) return;
    const t = setTimeout(() => {
      kept.current = list;
      again((n) => n + 1);
    }, FOLDS_MS);
    return () => clearTimeout(t);
  }, [list]);
  return kept.current.map((it) => ({ it, goes: !now.has(it.id) }));
}

export function useLeaving(list: readonly Known[]) {
  const ran = useRef(new Set(list.filter(stands).map((p) => p.id)));
  const [left, setLeft] = useState<Record<string, "stays" | "folds">>({});
  const timers = useRef(new Set<ReturnType<typeof setTimeout>>());
  useEffect(() => {
    const later = (ms: number, f: () => void) => void timers.current.add(setTimeout(f, ms));
    for (const p of list) {
      if (stands(p)) ran.current.add(p.id);
      else if (ran.current.delete(p.id)) {
        setLeft((l) => ({ ...l, [p.id]: "stays" }));
        later(STAYS_MS, () => setLeft((l) => ({ ...l, [p.id]: "folds" })));
        later(STAYS_MS + FOLDS_MS, () => setLeft(({ [p.id]: _, ...l }) => l));
      }
    }
  }, [list]);
  useEffect(() => {
    const all = timers.current;
    return () => all.forEach(clearTimeout);
  }, []);
  return { above: (p: Known) => stands(p) || ran.current.has(p.id) || p.id in left, folds: (p: Known) => left[p.id] === "folds" };
}
