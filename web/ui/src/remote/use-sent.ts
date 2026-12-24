// Messages on their way to pi. They outlive the session's page, so that one that didn't arrive isn't lost when one looks at
// another session meanwhile.

import { useCallback, useEffect, useSyncExternalStore } from "react";
import { ApiError } from "@/lib/api";
import { remote } from "./calls";
import { type Sent, settle } from "./session";
import type { Item } from "./types";

const all = new Map<string, readonly Sent[]>();
const listeners = new Set<() => void>();
const NONE: readonly Sent[] = [];
const get = (id: string) => all.get(id) ?? NONE;
function put(id: string, next: readonly Sent[]) {
  if (next === get(id)) return;
  if (next.length) all.set(id, next);
  else all.delete(id);
  listeners.forEach((l) => l());
}
const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => void listeners.delete(l);
};
const mark = (id: string, key: string, patch: Partial<Sent>) => put(id, get(id).map((m) => (m.key === key ? { ...m, ...patch } : m)));

let count = 0;

export function useSent(id: string, items: readonly Item[] | null) {
  const sent = useSyncExternalStore(subscribe, () => get(id));
  // What has arrived in the conversation goes in the same moment: `shown` leaves it out before the list knows.
  const shown = items ? settle(sent, items) : sent;
  useEffect(() => put(id, shown), [id, shown]);

  const last = items?.[items.length - 1]?.id ?? null;
  const send = useCallback((text: string) => {
    const key = `sent-${++count}`;
    put(id, [...get(id), { key, text, state: "sending", after: last }]);
    remote.send(id, text).then((r) => (r.ran ? put(id, get(id).filter((m) => m.key !== key)) : mark(id, key, { state: "there" })), (err: Error) => mark(id, key, { state: "failed", why: err instanceof ApiError ? err.message : "This didn't arrive: the server can't be reached." }));
  }, [id, last]);
  const drop = useCallback((key: string) => put(id, get(id).filter((m) => m.key !== key)), [id]);
  return { sent: shown, send, drop };
}
