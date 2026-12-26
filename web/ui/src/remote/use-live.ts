// Follows one session. What comes in is put together at most once a frame.

import { catchUp } from "@/lib/behind";
import { normalizeMath } from "@/lib/math";
import { loadMath, mathRenderer } from "@/lib/math-loader";
import { useEffect, useRef, useState } from "react";
import { EMPTY, follow, type Live } from "./session";
import { stream } from "./stream";
import type { SessionEvent } from "./types";

const EVENTS = ["snap", "item", "add", "state", "programs", "agents", "jobs", "commands", "waits", "todos", "facts", "server", "replies", "gone"] as const;
/** A break shorter than this isn't mentioned. */
const PATIENCE_MS = 1500;
/** Out of sight there are no frames. */
const HIDDEN_MS = 500;
/** The time to draw what was missed. */
const MISSED_MS = 400;

const hasMath = (live: Live) => live.items?.some((i) => i.kind === "text" && normalizeMath(i.text).hasMath) ?? false;

export interface Following {
  live: Live;
  /** The connection broke a while ago: the page's own, or pi's. */
  broken: boolean;
  /** Why the server doesn't let it be followed, in words for people. */
  trouble: string | null;
}

/** `on`: the session is live. Off, and for another session, it starts over. */
export function useLive(id: string, on: boolean): Following {
  const [live, setLive] = useState(EMPTY);
  const [broken, setBroken] = useState(false);
  const [trouble, setTrouble] = useState<string | null>(null);
  const now = useRef(EMPTY);

  useEffect(() => {
    if (!on) return;
    let queue: SessionEvent[] = [];
    let frame = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let patience: ReturnType<typeof setTimeout> | undefined;
    let over = false;
    let holding = false;

    const whole = () => {
      clearTimeout(patience);
      patience = undefined;
      setBroken(false);
      setTrouble(null);
    };
    const breaks = () => {
      patience ??= setTimeout(() => setBroken(true), PATIENCE_MS);
    };
    const flush = () => {
      cancelAnimationFrame(frame);
      clearTimeout(timer);
      frame = 0;
      timer = undefined;
      if (over || holding || !queue.length) return;
      const events = queue;
      queue = [];
      const before = now.current;
      const next = follow(before, events);
      now.current = next;
      if (next.gone === "lost") breaks();
      else if (next.gone || next.snaps !== before.snaps) whole();
      if (before.items && next.snaps !== before.snaps) catchUp(MISSED_MS);
      // Formulas don't show as source first and then jump.
      if (!before.items && next.items && !mathRenderer() && hasMath(next)) {
        holding = true;
        void loadMath().catch(() => {}).then(() => {
          holding = false;
          if (over) return;
          setLive(now.current);
          flush();
        });
        return;
      }
      setLive(next);
    };
    // Whoever looks again sees it as it is.
    document.addEventListener("visibilitychange", flush);
    const stop = stream(
      `/api/remote/${encodeURIComponent(id)}/stream`,
      EVENTS,
      {
        on: (t, data) => {
          queue.push({ ...(data as object), t } as SessionEvent);
          if (document.hidden) timer ??= setTimeout(flush, HIDDEN_MS);
          else frame ||= requestAnimationFrame(flush);
        },
        onBreak: breaks,
        // Offline (409) and gone (404) are for the list to say, which knows when it's back.
        onRefused: (status, message) => status !== 409 && status !== 404 && setTrouble(message),
      },
    );
    return () => {
      over = true;
      document.removeEventListener("visibilitychange", flush);
      stop();
      cancelAnimationFrame(frame);
      clearTimeout(timer);
      clearTimeout(patience);
      setBroken(false);
    };
  }, [id, on]);

  return { live, broken, trouble };
}
