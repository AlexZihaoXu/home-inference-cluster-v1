// Loads a report and keeps the last ones, so that going back shows a page at once, as it was, while it's asked for anew.

import { useCallback, useEffect, useRef, useState } from "react";

const kept = new Map<string, unknown>();
const MAX_KEPT = 30;

export interface Loaded<T> {
  /** What to show. While another period loads: still the one before. */
  data: T | null;
  /** `data` isn't what was asked for yet. */
  stale: boolean;
  error: string | null;
  retry: () => void;
}

export function useReport<T>(name: string, load: () => Promise<T>): Loaded<T> {
  const [shown, setShown] = useState<{ name: string; data: T } | null>(() => (kept.has(name) ? { name, data: kept.get(name) as T } : null));
  const [error, setError] = useState<{ name: string; text: string } | null>(null);
  const [round, setRound] = useState(0);
  const loader = useRef(load);
  loader.current = load;
  useEffect(() => {
    let current = true;
    setError(null);
    if (kept.has(name)) setShown({ name, data: kept.get(name) as T });
    loader.current().then(
      (data) => {
        kept.delete(name);
        kept.set(name, data);
        if (kept.size > MAX_KEPT) kept.delete(kept.keys().next().value!);
        if (current) setShown({ name, data });
      },
      (err: Error) => current && setError({ name, text: err.message }),
    );
    return () => {
      current = false;
    };
  }, [name, round]);
  return { data: shown?.data ?? null, stale: shown !== null && shown.name !== name, error: error?.name === name ? error.text : null, retry: useCallback(() => setRound((n) => n + 1), []) };
}
