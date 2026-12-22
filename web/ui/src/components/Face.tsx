// The app's face (lib/icon.ts), larger and with a mood, for pages where one can't go on. It blinks and breathes a little.

import { useAppearance } from "@/lib/appearance";
import { BODY, EYES, inkOn } from "@/lib/icon";
import { cn } from "@/lib/utils";
import "./face.css";

/** sad: what one looks for isn't there. asleep: something doesn't answer. */
export type Mood = "sad" | "asleep";

export function Face({ mood, className }: { mood: Mood; className?: string }) {
  useAppearance(); // the accent can change
  const ink = inkOn(document.documentElement.style.getPropertyValue("--primary").trim());
  const [[lx, ly], [rx, ry]] = EYES;
  return (
    <svg viewBox="-1 -1 36 34" className={cn("face overflow-visible", className)} data-mood={mood} aria-hidden>
      <g className="face-all">
        <path className="fill-primary" d={BODY} />
        {mood === "sad" ? (
          <>
            <g className="face-eyes" fill={ink}>
              {/* The tops lean towards each other. */}
              <rect x={lx - 1.7} y={ly - 1.6} width="3.4" height="6" rx="1.7" transform={`rotate(14 ${lx} ${ly + 1.4})`} />
              <rect x={rx - 1.7} y={ry - 1.6} width="3.4" height="6" rx="1.7" transform={`rotate(-28 ${rx} ${ry + 1.4})`} />
            </g>
            <path d="M13.1 24.2Q16.4 20.9 20.7 23.3" fill="none" stroke={ink} strokeWidth="1.9" strokeLinecap="round" />
          </>
        ) : (
          <g fill="none" stroke={ink} strokeWidth="1.9" strokeLinecap="round">
            <path d={`M${lx - 2.6} ${ly + 1.3}q2.7 2.3 5.2 -.5`} />
            <path d={`M${rx - 2.6} ${ry + 1.3}q2.7 2.3 5.2 -.5`} />
            <path d="M15.4 22.1q1.4 .9 2.7 -.3" />
          </g>
        )}
      </g>
      {mood === "asleep" && (
        <g className="fill-muted-foreground font-semibold" aria-hidden>
          <text className="face-z" x="28.5" y="4.5" fontSize="6">z</text>
          <text className="face-z face-z-2" x="32" y="0" fontSize="4.5">z</text>
        </g>
      )}
    </svg>
  );
}
