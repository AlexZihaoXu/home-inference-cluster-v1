// The list of shared sessions, kept up to date while the Code page is open.

import { useEffect, useSyncExternalStore } from "react";
import { remote } from "./calls";
import { stream } from "./stream";
import { change } from "./list";
import type { Row } from "./types";

/** Null: not known yet. */
let rows: Row[] | null = null;
const listeners = new Set<() => void>();
const show = (next: Row[] | null) => {
  rows = next;
  listeners.forEach((l) => l());
};

let users = 0;
let stop: (() => void) | null = null;
/** Leaves with the last user, but not at once: the page's parts come and go. */
let leaving: ReturnType<typeof setTimeout> | undefined;
function join() {
  clearTimeout(leaving);
  users++;
  stop ??= stream("/api/remote/stream", ["rows", "row", "removed"], (name, data) => show(change(name, data, rows)));
  return () => {
    if (--users > 0) return;
    leaving = setTimeout(() => {
      stop?.();
      stop = null;
      rows = null;
    }, 1000);
  };
}

/** The sessions; null while they aren't known, or when `on` is false. */
export function useRows(on = true): Row[] | null {
  useEffect(() => (on ? join() : undefined), [on]);
  const now = useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => void listeners.delete(l);
    },
    () => rows,
  );
  return on ? now : null;
}

/** Removed here: gone at once, before the server says so. */
export const forget = (ids: readonly string[]) => show(rows?.filter((r) => !ids.includes(r.id)) ?? null);

/** Asks for all of them: a removal didn't work. */
export const reload = () => remote.rows().then((r) => stop && show(change("rows", r, rows)), () => {});
