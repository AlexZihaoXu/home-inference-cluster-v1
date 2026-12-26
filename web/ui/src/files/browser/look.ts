// How folders are shown on this device: as icons or as a list, and in which order. The same for the files of chats and of pi's sessions.

import { useSyncExternalStore } from "react";
import { type Look, lookOf } from "./model";

const KEY = "files-look";
const listeners = new Set<() => void>();
let now: Look | null = null;
const read = (): Look => (now ??= lookOf(localStorage.getItem(KEY)));

export function setLook(next: Look): void {
  now = next;
  try { localStorage.setItem(KEY, JSON.stringify(next)); } catch { /* No storage: for as long as the app is open. */ }
  listeners.forEach((l) => l());
}
export const useLook = (): Look => useSyncExternalStore((l) => (listeners.add(l), () => void listeners.delete(l)), read);
