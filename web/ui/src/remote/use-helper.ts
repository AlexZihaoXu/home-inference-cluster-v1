// What one helper does, while somebody looks at it.

import { useEffect, useState } from "react";
import { type Steps, stepsOf } from "./helpers";
import { stream } from "./stream";

/** Off, what was there stays until it's on again. `trouble`: why there is nothing, in words for people. */
export function useHelper(session: string, helper: string, on: boolean): { steps: Steps | null; trouble: string | null } {
  const [steps, setSteps] = useState<Steps | null>(null);
  const [trouble, setTrouble] = useState<string | null>(null);
  useEffect(() => {
    if (!on) return;
    let frame = 0;
    let last: Partial<Steps> = {};
    const stop = stream(`/api/remote/${encodeURIComponent(session)}/agent?agent=${encodeURIComponent(helper)}`, ["agent", "gone"], {
      on: (name, data) => {
        if (name === "gone") {
          stop();
          return setTrouble("Its steps aren't there any more.");
        }
        // Each has all of them, so only the last one counts.
        last = data as Partial<Steps>;
        frame ||= requestAnimationFrame(() => {
          frame = 0;
          setSteps((s) => stepsOf(s, last));
          setTrouble(null);
        });
      },
      // Offline is for the page to say.
      onRefused: (status, message) => status !== 409 && status !== 404 && setTrouble(message),
    });
    return () => {
      stop();
      cancelAnimationFrame(frame);
    };
  }, [session, helper, on]);
  return { steps, trouble };
}
