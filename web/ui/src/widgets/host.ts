// What a widget can ask of the page around it (INF-5).

import type { FadeClock } from "@/lib/smooth";
import { createContext, useContext, useLayoutEffect, useRef, useState } from "react";
import type { WidgetState } from "./state";

export interface WidgetHost {
  state: WidgetState;
  /** The answer is still being written: new parts fade in. */
  live: boolean;
  clock: FadeClock | null;
  /** Where this answer's text starts in the clock's text. */
  offset: number;
  /** Send a follow-up question as the reader's next message; null while that isn't possible. */
  ask: ((text: string) => void) | null;
}

export const HostContext = createContext<WidgetHost | null>(null);
export function useHost(): WidgetHost {
  const h = useContext(HostContext);
  if (!h) throw new Error("widget outside an answer");
  return h;
}

/** The class for something that appears while the answer is written; nothing for what was there. */
export function useAppear(): string {
  const { live } = useHost();
  const [first] = useState(live);
  return first ? "wg-in" : "";
}

/** The element's width, measured before the first paint and kept up to date. */
export function useWidth<T extends HTMLElement>(): [React.RefObject<T | null>, number] {
  const ref = useRef<T>(null);
  const [width, setWidth] = useState(0);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const read = () => setWidth(Math.floor(el.clientWidth));
    read();
    const o = new ResizeObserver(read);
    o.observe(el);
    return () => o.disconnect();
  }, []);
  return [ref, width];
}
