// Loads the list of requests and follows it while it's on screen.

import { api, type RequestPage } from "@/lib/api";
import { useCallback, useEffect, useRef, useState } from "react";
import { append, begin, type List, placeOf, refresh, show } from "./request-list";

/** How often it asks for what is new, while the page can be seen. */
const EVERY_MS = 2000;

interface Shown extends List { asked: string; choices: RequestPage["choices"] }

/** `asked`: the period and the filters. `calm`: nobody is reading the list right now, so new rows may go in. */
export function useRequests(asked: string, calm: () => boolean) {
  const [shown, setShown] = useState<Shown | null>(null);
  const [error, setError] = useState<{ asked: string; text: string } | null>(null);
  const [older, setOlder] = useState<"loading" | "failed" | null>(null);
  const [round, setRound] = useState(0);
  const now = useRef(shown);
  now.current = shown;
  const isCalm = useRef(calm);
  isCalm.current = calm;

  useEffect(() => {
    let on = true;
    let timer = 0;
    setError(null);
    setOlder(null);
    const look = async () => {
      window.clearTimeout(timer);
      const list = now.current?.asked === asked ? now.current : null;
      const running = list?.rows.filter((r) => r.outcome === "running").map((r) => r.id) ?? [];
      try {
        const page = await api.requests(`${asked}${running.length ? `&also=${running.join(",")}` : ""}`);
        if (!on) return;
        setShown((s) => ({ ...(s?.asked === asked ? refresh(s, page, isCalm.current()) : begin(page)), asked, choices: page.choices }));
        setError(null);
      } catch (err) {
        if (!on) return;
        // A list that is there stays; it goes on asking.
        if (now.current?.asked !== asked) return setError({ asked, text: (err as Error).message });
      }
      window.clearTimeout(timer);
      if (!document.hidden) timer = window.setTimeout(look, EVERY_MS);
    };
    const seen = () => !document.hidden && void look();
    void look();
    document.addEventListener("visibilitychange", seen);
    return () => {
      on = false;
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", seen);
    };
  }, [asked, round]);

  const loadOlder = useCallback(async () => {
    const list = now.current;
    const last = list?.rows.at(-1);
    if (!list?.more || !last) return;
    setOlder("loading");
    try {
      const page = await api.requests(`${list.asked}&before=${placeOf(last)}`);
      setShown((s) => (s?.asked === list.asked && s.rows.at(-1)?.id === last.id ? { ...s, ...append(s, page) } : s));
      setOlder(null);
    } catch {
      setOlder("failed");
    }
  }, []);

  return {
    list: shown, stale: shown !== null && shown.asked !== asked, error: error?.asked === asked ? error.text : null,
    retry: useCallback(() => setRound((n) => n + 1), []),
    showHeld: useCallback(() => setShown((s) => s && { ...s, ...show(s) }), []),
    loadOlder, older,
  };
}
