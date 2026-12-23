// The app's face (lib/icon.ts), larger and with a mood, for pages where one can't go on. It blinks and breathes a little.

import { useAppearance } from "@/lib/appearance";
import { BODY, EYES, inkOn } from "@/lib/icon";
import { cn } from "@/lib/utils";
import { useEffect, useRef } from "react";
import "./face.css";

/** awake: as in the tab, and its eyes follow the pointer. sad: what one looks for isn't there. asleep: something doesn't
 * answer. */
export type Mood = "awake" | "sad" | "asleep";

/** How far the eyes go, in the drawing's units. */
const LOOK = 2.1;

/** Turns the eyes to the pointer. */
function useLook(on: boolean) {
  const ref = useRef<SVGGElement>(null);
  useEffect(() => {
    if (!on) return;
    const look = (e: PointerEvent) => {
      const box = ref.current?.ownerSVGElement?.getBoundingClientRect();
      if (!box) return;
      const [dx, dy] = [e.clientX - (box.x + box.width / 2), e.clientY - (box.y + box.height / 2)];
      const far = Math.hypot(dx, dy) || 1;
      const much = (LOOK * Math.min(1, far / 160)) / far;
      ref.current!.style.transform = `translate(${(dx * much).toFixed(2)}px, ${(dy * much).toFixed(2)}px)`;
    };
    window.addEventListener("pointermove", look);
    return () => window.removeEventListener("pointermove", look);
  }, [on]);
  return ref;
}

export function Face({ mood, className }: { mood: Mood; className?: string }) {
  useAppearance(); // the accent can change
  const ink = inkOn(document.documentElement.style.getPropertyValue("--primary").trim());
  const [[lx, ly], [rx, ry]] = EYES;
  const eyes = useLook(mood === "awake");
  return (
    <svg viewBox="-1 -1 34 34" className={cn("face overflow-visible", className)} data-mood={mood} aria-hidden>
      <g className="face-all">
        <path className="fill-primary" d={BODY} />
        {mood === "awake" ? (
          <g ref={eyes} className="face-look">
            <g className="face-eyes" fill={ink}>
              {EYES.map(([x, y]) => (
                <rect key={x} x={x - 1.8} y={y - 4} width="3.6" height="8" rx="1.8" transform={`rotate(-7 ${x} ${y})`} />
              ))}
            </g>
          </g>
        ) : mood === "sad" ? (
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
