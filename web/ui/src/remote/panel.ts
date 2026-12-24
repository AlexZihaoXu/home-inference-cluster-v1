// The panel with the commands in the background is opened from the top bar, and what is in it is known to the page of the session:
// what the two have to know of each other.

import { useSyncExternalStore } from "react";
import { runs } from "./running";
import type { Placed } from "./types";

export interface Panel {
  session: string | null;
  open: boolean;
  /** There are commands to show. */
  some: boolean;
  /** How many run; null: not known yet. */
  running: number | null;
}
const NONE: Panel = { session: null, open: false, some: false, running: null };
let now = NONE;
const listeners = new Set<() => void>();
function set(next: Panel) {
  if (next.session === now.session && next.open === now.open && next.some === now.some && next.running === now.running) return;
  now = next;
  listeners.forEach((l) => l());
}
const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => void listeners.delete(l);
};

/** The page of a session has these now; null: it knows of none, or it's gone. */
export function tellPanel(session: string, list: readonly Placed[] | null) {
  if (!list) return now.session === session ? set(NONE) : undefined;
  set({ session, open: now.session === session && now.open && list.length > 0, some: list.length > 0, running: list.filter(runs).length });
}
export const togglePanel = (session: string) => now.session === session && set({ ...now, open: !now.open });
export const closePanel = () => set({ ...now, open: false });

export function usePanel(session: string): Panel {
  const p = useSyncExternalStore(subscribe, () => now);
  return p.session === session ? p : NONE;
}
export const usePanelOpen = (session: string) => usePanel(session).open;
