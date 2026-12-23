// The list of shared sessions, kept up to date while the Code page is open.

import { useEffect, useSyncExternalStore } from "react";
import { remote } from "./calls";
import { stream } from "./stream";
import { change } from "./list";
import type { Row } from "./types";

/** Null: not known yet. */
let rows: Row[] | null = null;
/** Why they can't be followed, in words for people. */
let trouble: string | null = null;
const listeners = new Set<() => void>();
const show = (next: Row[] | null) => {
  rows = next;
  trouble = null;
  listeners.forEach((l) => l());
};

const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => void listeners.delete(l);
};

let users = 0;
let stop: (() => void) | null = null;
/** Leaves with the last user, but not at once: the page's parts come and go. */
let leaving: ReturnType<typeof setTimeout> | undefined;
function join() {
  clearTimeout(leaving);
  users++;
  stop ??= stream("/api/remote/stream", ["rows", "row", "removed"], {
    on: (name, data) => show(change(name, data, rows)),
    onRefused: (_status, message) => {
      trouble = message;
      listeners.forEach((l) => l());
    },
  });
  return () => {
    if (--users > 0) return;
    leaving = setTimeout(() => {
      stop?.();
      stop = null;
      rows = trouble = null;
    }, 1000);
  };
}

/** The sessions; null while they aren't known, or when `on` is false. */
export function useRows(on = true): Row[] | null {
  useEffect(() => (on ? join() : undefined), [on]);
  const now = useSyncExternalStore(subscribe, () => rows);
  return on ? now : null;
}
export const useTrouble = () => useSyncExternalStore(subscribe, () => trouble);

/** Removed here: gone at once, before the server says so. */
export const forget = (ids: readonly string[]) => show(rows?.filter((r) => !ids.includes(r.id)) ?? null);

/** Asks for all of them: a removal didn't work. */
export const reload = () => remote.rows().then((r) => stop && show(change("rows", r, rows)), () => {});
