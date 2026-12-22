// Live data for the nodes' pages: asked again every few seconds while the page is seen, and kept, so that going back shows a
// page at once.

import { ApiError } from "@/lib/api";
import { useCallback, useEffect, useRef, useState } from "react";

const EVERY_MS = 2500;
const kept = new Map<string, unknown>();

export interface Live<T> {
  data: T | null;
  /** Why the last try failed. */
  error: string | null;
  /** It isn't there any more. */
  gone: boolean;
  /** Asks again now. */
  again: () => Promise<void>;
  /** An answer to something else already says how it is now. */
  put: (data: T) => void;
}

export function useLive<T>(name: string, load: () => Promise<T>): Live<T> {
  const [data, setData] = useState<T | null>(() => (kept.get(name) as T | undefined) ?? null);
  const [error, setError] = useState<{ text: string; gone: boolean } | null>(null);
  const loader = useRef(load);
  loader.current = load;
  /** Counts what was shown: an answer that was asked for before that is old. */
  const round = useRef(0);
  const put = useCallback((d: T) => {
    round.current++;
    kept.set(name, d);
    setData(d);
    setError(null);
  }, [name]);
  const again = useCallback(async () => {
    const mine = ++round.current;
    try {
      const d = await loader.current();
      if (round.current === mine) put(d);
    } catch (err) {
      if (round.current === mine) setError({ text: (err as Error).message, gone: err instanceof ApiError && err.status === 404 });
    }
  }, [put]);
  useEffect(() => {
    let timer = 0;
    /** The round that counts: one that is still asking when a new one begins doesn't go on. */
    let now = 0;
    const tick = async () => {
      const mine = ++now;
      window.clearTimeout(timer);
      if (!document.hidden) await again();
      if (mine === now) timer = window.setTimeout(() => void tick(), EVERY_MS);
    };
    void tick();
    const seen = () => void (document.hidden || tick());
    document.addEventListener("visibilitychange", seen);
    return () => {
      now = -1;
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", seen);
    };
  }, [again]);
  return { data, error: error?.text ?? null, gone: error?.gone ?? false, again, put };
}
