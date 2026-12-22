// A message further up in a chat that is being opened: empty room of about its height, drawn when the page has time for it
// or when the reader comes near.

import { filling, inPlace, whenNear } from "@/lib/fill";
import { later } from "@/lib/later";
import { type ReactNode, useLayoutEffect, useRef, useState } from "react";

/** `far`: may wait. Only counts when it appears. `text`: to guess the height. */
export function Later({ far, text, children }: { far: boolean; text: string; children: ReactNode }) {
  const [waits, setWaits] = useState(far && !filling.off);
  const room = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = room.current;
    if (!waits || !el) return;
    const draw = () => inPlace(el, () => setWaits(false));
    const stop = [later(() => {
      draw();
      return false;
    }), whenNear(el, draw, 100)];
    return () => stop.forEach((f) => f());
  }, [waits]);
  // 90 letters on a line of 26 px, and what's around the text.
  return waits ? <div ref={room} aria-hidden style={{ height: Math.round(Math.max(1, text.length / 80) * 26) + 60 }} /> : children;
}
