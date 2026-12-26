// How the server that answers this session is doing: what it draws, how hot it is, and how many of its slots are in use. The same as at
// the right end of pi's first line (remote/pi/hic/src/look.ts).

import { follow } from "@/lib/stats";
import { useEffect, useRef, useState } from "react";
import type { ServerLoad as Load } from "./types";
import { slotBars, slotWords } from "./words";

/** ms in which most of the way to a new number is done. */
const GLIDE_MS = 160;
/** ms between two pictures: 30 a second, and never more. (A little less, as frames don't come to the ms.) */
const FRAME_MS = 33 - 4;

/** A number that glides to a new value. The first one is there at once. */
function Gliding({ n, unit }: { n: number; unit: string }) {
  const el = useRef<HTMLSpanElement>(null);
  const [first] = useState(n);
  const shown = useRef(n);
  /** When it was last written: the next value may come before this one is reached. */
  const at = useRef(-Infinity);
  useEffect(() => {
    const show = (x: number) => {
      shown.current = x;
      const text = `${Math.round(x)}${unit}`;
      // Written straight into the page, so nothing else is drawn again.
      if (el.current && el.current.textContent !== text) el.current.textContent = text;
    };
    if (matchMedia("(prefers-reduced-motion: reduce)").matches) return show(n);
    let last = Math.max(at.current, performance.now() - FRAME_MS);
    let frame = requestAnimationFrame(function step(t) {
      if (t - at.current < FRAME_MS) return void (frame = requestAnimationFrame(step));
      at.current = t;
      const next = follow(shown.current, n, Math.min(250, Math.max(0, t - last)), GLIDE_MS);
      last = t;
      const there = Math.abs(next - n) < 0.5;
      show(there ? n : next);
      if (!there) frame = requestAnimationFrame(step);
    });
    return () => cancelAnimationFrame(frame);
  }, [n, unit]);
  return <span ref={el}>{`${first}${unit}`}</span>;
}

/** Above 85 °C it's orange, above 90 °C red, as in pi. */
const heatOf = (temp: number) => (temp > 90 ? "hot" : temp > 85 ? "warm" : undefined);

/** What has a `data-part` is left out first where there's no room (`data-fit` in StateLine.tsx, remote.css). */
export function ServerLoad({ server }: { server: Load }) {
  const { state, slots, requests, speed = null, watts, temp } = server;
  if (state === "offline") return <span className="remote-server text-(--wg-bad)">Model offline</span>;
  if (state === "starting") return <span className="remote-server text-(--wg-warn)">Model starting</span>;
  if (state !== "ready") return null;
  const waiting = server.waiting ?? 0;
  return (
    <span className="remote-server">
      {speed !== null && <span data-part="speed" title="How fast one reply is written, on average over the last seconds"><Gliding n={speed} unit=" tok/s" /></span>}
      {watts !== null && <span data-part="watts" title="What the server draws from the wall"><Gliding n={watts} unit=" W" /></span>}
      {temp !== null && <span data-part="temp" data-heat={heatOf(temp)} title="Hottest part of the graphics card"><Gliding n={temp} unit="°C" /></span>}
      {slots !== null && requests !== null && (
        <span className="flex items-center gap-1.5" role="img" aria-label={slotWords(slots, requests, waiting)} title={slotWords(slots, requests, waiting)}>
          <span className="remote-slots">{slotBars(slots, requests, waiting).map((tone, i) => <i key={i} data-tone={tone} />)}</span>
          <span>
            {requests}/{slots}
            <span data-part="slots"> slots</span>
            {waiting > 0 && <span data-part="slicing"> (time slicing)</span>}
          </span>
        </span>
      )}
    </span>
  );
}
