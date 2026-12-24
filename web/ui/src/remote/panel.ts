// The panel beside a session shows its commands in the background or the files of its folder. It's opened from the top bar, and what
// is in it is known to the page of the session: what the two have to know of each other.

import { useSyncExternalStore } from "react";
import { runs } from "./running";
import type { Placed } from "./types";

export type View = "commands" | "files";
export interface Panel {
  session: string | null;
  open: View | null;
  /** There are commands to show. */
  some: boolean;
  /** How many run; null: not known yet. */
  running: number | null;
}
const NONE: Panel = { session: null, open: null, some: false, running: null };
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

/** The page of a session is there, with these commands (null: it knows of none). */
export function tellPanel(session: string, list: readonly Placed[] | null) {
  const open = now.session === session ? now.open : null;
  set({ session, open: open === "commands" && !list?.length ? null : open, some: !!list?.length, running: list ? list.filter(runs).length : null });
}
/** The page of a session is gone, or it's offline. */
export const endPanel = (session: string) => now.session === session && set(NONE);
/** The other one takes its place. */
export const togglePanel = (session: string, view: View) => now.session === session && set({ ...now, open: now.open === view ? null : view });
export const closePanel = () => set({ ...now, open: null });

export const panelOf = (session: string): Panel => (now.session === session ? now : NONE);
export const usePanel = (session: string): Panel => useSyncExternalStore(subscribe, () => panelOf(session));
