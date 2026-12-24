// What is at a path of the session's folder, for as long as somebody looks at it. It follows the disk.

import { useEffect, useState } from "react";
import { type Held, NOTHING, type Shown, type Told, told } from "./browse";
import { stream } from "./stream";

/** What was seen last is there at once on the way back, until pi has said how it is now. */
const MOST = 30;
const kept = new Map<string, Shown>();
function keep(key: string, shown: Shown | null) {
  kept.delete(key);
  if (!shown || shown.kind === "none" || (shown.kind === "text" && !shown.whole)) return;
  kept.set(key, shown);
  if (kept.size > MOST) kept.delete(kept.keys().next().value!);
}

export function useFile(session: string, path: string, on: boolean): { shown: Shown | null; /** Why there is nothing, in words for people. */ trouble: string | null } {
  const key = `${session}\n${path}`;
  const [now, setNow] = useState<{ key: string; held: Held }>(() => ({ key, held: { shown: kept.get(key) ?? null, coming: null } }));
  const [trouble, setTrouble] = useState<string | null>(null);
  const held = now.key === key ? now.held : { shown: kept.get(key) ?? null, coming: null };
  useEffect(() => {
    if (!on) return;
    let state: Held = { shown: kept.get(key) ?? null, coming: null };
    let waiting: Told[] = [];
    let frame = 0;
    setTrouble(null);
    const flush = () => {
      frame = 0;
      state = waiting.reduce(told, state ?? NOTHING);
      waiting = [];
      keep(key, state.shown);
      setNow({ key, held: state });
      setTrouble(null);
    };
    const stop = stream(`/api/remote/${encodeURIComponent(session)}/file?path=${encodeURIComponent(path)}`, ["file", "gone"], {
      on: (name, data) => {
        if (name === "gone") return;
        waiting.push(data as Told);
        frame ||= requestAnimationFrame(flush);
      },
      onRefused: (status, message) => status !== 404 && setTrouble(message),
    });
    return () => {
      stop();
      cancelAnimationFrame(frame);
    };
  }, [session, path, on, key]);
  return { shown: held.shown, trouble };
}
