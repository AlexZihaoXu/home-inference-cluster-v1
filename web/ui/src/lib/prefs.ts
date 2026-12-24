// Choices about answers, saved in this browser like the appearance. They go to the server with each request.

import { useSyncExternalStore } from "react";

const KEY = "answers";
export interface Prefs {
  /** The model may answer with widgets. Off: it isn't told about them; old ones still show. */
  widgets: boolean;
  /** While replies take turns, their text comes at an even pace instead of in bursts. */
  even: boolean;
  /** Reads answers aloud; null: the server's first. */
  voice: string | null;
}
export const DEFAULT_PREFS: Prefs = { widgets: true, even: true, voice: null };

export function parsePrefs(raw: string | null): Prefs {
  try {
    const v = JSON.parse(raw ?? "null") as Partial<Prefs> | null;
    const flag = (k: "widgets" | "even") => (typeof v?.[k] === "boolean" ? v[k] : DEFAULT_PREFS[k]);
    return { widgets: flag("widgets"), even: flag("even"), voice: typeof v?.voice === "string" ? v.voice : null };
  } catch {
    return DEFAULT_PREFS;
  }
}

const load = () => {
  try {
    return parsePrefs(localStorage.getItem(KEY));
  } catch {
    return DEFAULT_PREFS; // storage is blocked
  }
};
let current = load();
const listeners = new Set<() => void>();
const show = (p: Prefs) => {
  current = p;
  listeners.forEach((l) => l());
};
window.addEventListener("storage", (e) => {
  if (e.key === KEY || e.key === null) show(load());
});

/** What was saved has changed under us (someone else signed in). */
export const reloadPrefs = () => show(load());
export const prefs = () => current;
export function setPrefs(patch: Partial<Prefs>) {
  const next = { ...current, ...patch };
  try {
    localStorage.setItem(KEY, JSON.stringify(next));
  } catch {
    // storage is blocked or full: the choice lasts until the page closes
  }
  show(next);
}
export const usePrefs = (): Prefs =>
  useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => current,
  );
