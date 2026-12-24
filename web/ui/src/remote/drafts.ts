// What was typed for a session and not sent, for when one comes back to it. It stays in this tab.

import { useSyncExternalStore } from "react";
import type { Attached } from "./session";

const KEY = (id: string) => `remote-draft:${id}`;
const kept = new Map<string, string>();

export function draftOf(id: string): string {
  const here = kept.get(id);
  if (here !== undefined) return here;
  try {
    return sessionStorage.getItem(KEY(id)) ?? "";
  } catch {
    return "";
  }
}
/** The files stay in the page's memory: they're gone when it's closed. */
const files = new Map<string, readonly Attached[]>();
const listeners = new Set<() => void>();
const NONE: readonly Attached[] = [];
export function changeFiles(id: string, to: (now: readonly Attached[]) => readonly Attached[]) {
  const next = to(files.get(id) ?? NONE);
  if (next.length) files.set(id, next);
  else files.delete(id);
  listeners.forEach((l) => l());
}
export const useDraftFiles = (id: string): readonly Attached[] =>
  useSyncExternalStore((l) => (listeners.add(l), () => void listeners.delete(l)), () => files.get(id) ?? NONE);

export function saveDraft(id: string, text: string) {
  kept.set(id, text);
  try {
    if (text) sessionStorage.setItem(KEY(id), text);
    else sessionStorage.removeItem(KEY(id));
  } catch {
    // storage is blocked or full: it lasts until the page is closed
  }
}
