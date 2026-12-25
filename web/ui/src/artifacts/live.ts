// The list of artifacts, kept up to date while the panel is open, and what the panel shows.

import { useEffect, useSyncExternalStore } from "react";
import { stream } from "@/remote/stream";
import { change } from "./model";
import type { Artifact, Shown } from "./types";

const listeners = new Set<() => void>();
const tell = () => listeners.forEach((l) => l());
const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => void listeners.delete(l);
};

/** Null: not known yet. */
let list: Artifact[] | null = null;
/** Why they can't be followed, in words for people. */
let trouble: string | null = null;
let users = 0;
let stop: (() => void) | null = null;
let leaving: ReturnType<typeof setTimeout> | undefined;
const show = (next: Artifact[] | null) => {
  list = next;
  trouble = null;
  tell();
};
function join() {
  clearTimeout(leaving);
  users++;
  stop ??= stream("/api/artifacts/stream", ["list", "artifact", "gone"], {
    on: (name, data) => show(change(name, data, list)),
    onRefused: (_status, message) => {
      trouble = message;
      tell();
    },
  });
  return () => {
    if (--users > 0) return;
    // Not at once: the panel slides out with it.
    leaving = setTimeout(() => {
      stop?.();
      stop = null;
      list = trouble = null;
    }, 1000);
  };
}
/** The artifacts; null while they aren't known, or when `on` is false. */
export function useArtifacts(on: boolean): Artifact[] | null {
  useEffect(() => (on ? join() : undefined), [on]);
  return useSyncExternalStore(subscribe, () => list);
}
export const useArtifactTrouble = () => useSyncExternalStore(subscribe, () => trouble);
/** Changed here: seen at once, before the stream says so. */
export const changed = (artifact: Artifact) => show(change("artifact", { artifact }, list));
export const gone = (id: string) => show(change("gone", { id }, list));

/** The window that is open about one of them. */
export type Doing = { what: "rename" | "delete" | "share"; artifact: Artifact } | null;
let doing: Doing = null;
export const startDoing = (next: Doing) => {
  doing = next;
  tell();
};
export const useDoing = () => useSyncExternalStore(subscribe, () => doing);

export interface ArtifactPanel {
  open: boolean;
  /** Null: the list. */
  shown: Shown | null;
  /** The version that is seen when `shown.n` is null. */
  seen: number | null;
  /** It was opened from the list: Back leads there. */
  listed: boolean;
}
let panel: ArtifactPanel = { open: false, shown: null, seen: null, listed: false };
const set = (next: ArtifactPanel) => {
  panel = next;
  tell();
};
export const usePanel = () => useSyncExternalStore(subscribe, () => panel);
export const closeArtifacts = () => panel.open && set({ ...panel, open: false });
export const openList = () => set({ open: true, shown: null, seen: null, listed: true });
export const openArtifact = (shown: Shown, listed = false) => set({ open: true, shown, seen: null, listed });
export const pickVersion = (n: number | null) => panel.shown && set({ ...panel, shown: { ...panel.shown, n }, seen: null });
/** The panel shows the current version, and it's this one. */
export const nowSeen = (id: string, n: number) => panel.shown?.id === id && panel.shown.n === null && panel.seen !== n && set({ ...panel, seen: n });
export const isShown = (p: ArtifactPanel, id: string, n: number) => p.open && p.shown?.id === id && (p.shown.n ?? p.seen) === n;
