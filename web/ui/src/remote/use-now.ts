import { useEffect, useState } from "react";

/** The time, again every `every` ms, for words like "8 min ago". */
export function useNow(every = 20_000): number {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), every);
    return () => clearInterval(t);
  }, [every]);
  // What happened since the last tick isn't in the future.
  return Math.max(now, Date.now() - every);
}
