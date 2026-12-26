// The panel beside a session shows its helpers, commands in the background and scheduled jobs, or the files of its folder. It's opened from the top bar
// or from a helper's step, and what is in it is known to the page of the session: what they have to know of each other.

import { useSyncExternalStore } from "react";
import { isHelper, runs } from "./running";
import type { Entry, Job } from "./types";

export type View = "commands" | "files";
export interface Panel {
  session: string | null;
  open: View | null;
  /** There are commands to show, helpers, and scheduled jobs. */
  commands: boolean;
  helpers: boolean;
  jobs: boolean;
  /** How many run (a job that waits doesn't); null: not known yet. */
  running: number | null;
  /** The command or helper that is open in it. */
  one: string | null;
  /** Of a workflow: its helper that is open in front of the tree. */
  helper: string | null;
  /** It was opened from the conversation, and not from the list. */
  direct: boolean;
}
const NONE: Panel = { session: null, open: null, commands: false, helpers: false, jobs: false, running: null, one: null, helper: null, direct: false };
let now = NONE;
const listeners = new Set<() => void>();
function set(next: Panel) {
  if ((Object.keys(next) as Array<keyof Panel>).every((k) => next[k] === now[k])) return;
  now = next;
  listeners.forEach((l) => l());
}
const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => void listeners.delete(l);
};

/** The page of a session is there, with these commands and helpers (null: it knows of none), and jobs. */
export function tellPanel(session: string, list: readonly Entry[] | null, jobs?: readonly Job[] | null) {
  const was = now.session === session ? now : NONE;
  set({
    ...was, session, open: was.open === "commands" && !list?.length && !jobs?.length ? null : was.open,
    commands: !!list?.some((e) => !isHelper(e)), helpers: !!list?.some(isHelper), jobs: !!jobs?.length, running: list ? list.filter(runs).length : null,
  });
}
/** The page of a session is gone, or it's offline. */
export const endPanel = (session: string) => now.session === session && set(NONE);
/** The other one takes its place. */
export const togglePanel = (session: string, view: View) => now.session === session && set(now.open === view ? { ...now, open: null } : { ...now, open: view, one: null, helper: null, direct: false });
/** One of the list; null: the list itself. */
export const showOne = (one: string | null) => set({ ...now, one, helper: null, direct: false });
/** One of the helpers of the workflow that is open; null: its tree. */
export const showHelper = (helper: string | null) => set({ ...now, helper });
/** One of them, or a helper of a workflow, from where the conversation tells of it. */
export const openOne = (session: string, one: string, helper: string | null = null) => now.session === session && set({ ...now, open: "commands", one, helper, direct: true });
/** What it showed stays, for as long as it slides away. */
export const closePanel = () => set({ ...now, open: null });

export const panelOf = (session: string): Panel => (now.session === session ? now : NONE);
export const usePanel = (session: string): Panel => useSyncExternalStore(subscribe, () => panelOf(session));
