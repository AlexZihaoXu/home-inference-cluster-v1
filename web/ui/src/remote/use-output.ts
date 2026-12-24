// What one command in the background writes, while somebody looks at it.

import { useEffect, useState } from "react";
import { type Written, written } from "./running";
import { stream } from "./stream";

interface Piece { text: string; fresh?: boolean; cut?: boolean }
export interface Seen { /** Null: nothing came yet. */ text: string | null; cut: boolean; /** Why there is none, in words for people. */ trouble: string | null }

/** Off, what was there stays until it's on again: then it begins with the end of the output. */
export function useOutput(session: string, program: string, on: boolean): Seen {
  const [now, setNow] = useState<Written | null>(null);
  const [trouble, setTrouble] = useState<string | null>(null);
  useEffect(() => {
    if (!on) return;
    let frame = 0;
    let waiting: Piece[] = [];
    const flush = () => {
      frame = 0;
      const all = waiting;
      waiting = [];
      setNow((w) => all.reduce<Written | null>(written, w));
      setTrouble(null);
    };
    const stop = stream(`/api/remote/${encodeURIComponent(session)}/output?program=${encodeURIComponent(program)}`, ["out", "gone"], {
      on: (name, data) => {
        if (name === "gone") {
          stop();
          return setTrouble("Its output isn't there any more.");
        }
        const piece = data as Piece;
        if (piece.fresh) waiting = [];
        waiting.push(piece);
        frame ||= requestAnimationFrame(flush);
      },
      // Offline is for the page to say.
      onRefused: (status, message) => status !== 409 && status !== 404 && setTrouble(message),
    });
    return () => {
      stop();
      cancelAnimationFrame(frame);
    };
  }, [session, program, on]);
  return { text: now?.text ?? null, cut: now?.cut ?? false, trouble };
}
