// What ends in a list of things at work goes from it slowly: commands, helpers, and the pieces of a workflow.

import { useEffect, useRef, useState } from "react";
import { runs } from "./running";
import type { Entry } from "./types";

type Known = Pick<Entry, "id" | "state">;
/** One that ends stays where it is for a moment, to see how it went, and then goes to the others that have ended. */
const STAYS_MS = 2000, FOLDS_MS = 220;
export function useLeaving(list: readonly Known[]) {
  const ran = useRef(new Set(list.filter(runs).map((p) => p.id)));
  const [left, setLeft] = useState<Record<string, "stays" | "folds">>({});
  const timers = useRef(new Set<ReturnType<typeof setTimeout>>());
  useEffect(() => {
    const later = (ms: number, f: () => void) => void timers.current.add(setTimeout(f, ms));
    for (const p of list) {
      if (runs(p)) ran.current.add(p.id);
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
  return { above: (p: Known) => runs(p) || ran.current.has(p.id) || p.id in left, folds: (p: Known) => left[p.id] === "folds" };
}
