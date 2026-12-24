// Whether the page is catching up. A tab that nobody sees gets no frames, so everything that flows in, fades or glides would be
// played late, all of it, once somebody looks again. While the page is behind, what comes is simply there; then it goes on as ever.

import { useSyncExternalStore } from "react";

/** After somebody looks again: what the browser had put aside comes in one go, and on a phone also over the network. */
const BACK_MS = 1000;

const page = typeof document === "undefined" ? null : document;
let until = 0;
let timer: ReturnType<typeof setTimeout> | undefined;
const listeners = new Set<() => void>();
const tell = () => listeners.forEach((l) => l());

export const behind = () => page?.hidden === true || performance.now() < until;

/** What comes in the next moment is old: a connection is back and brings what was missed. */
export function catchUp(ms = BACK_MS) {
  until = Math.max(until, performance.now() + ms);
  clearTimeout(timer);
  // A timer may come a little early.
  timer = setTimeout(tell, until - performance.now() + 20);
  tell();
}

page?.addEventListener("visibilitychange", () => (page.hidden ? tell() : catchUp()));

const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => void listeners.delete(l);
};
export const useBehind = () => useSyncExternalStore(subscribe, behind, () => false);
