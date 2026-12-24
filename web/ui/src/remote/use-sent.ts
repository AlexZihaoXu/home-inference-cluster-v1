// Messages on their way to pi. They outlive the session's page, so that one that didn't arrive isn't lost when one looks at
// another session meanwhile.

import { useCallback, useEffect, useSyncExternalStore } from "react";
import { ApiError } from "@/lib/api";
import { remote } from "./calls";
import { type Attached, type Sent, settle } from "./session";
import { arrivedWith, forget } from "./pictures";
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
/** One after the other, so that a short message doesn't overtake one with files. */
const line = new Map<string, Promise<unknown>>();
function inTurn<T>(id: string, run: () => Promise<T>): Promise<T> {
  const mine = (line.get(id) ?? Promise.resolve()).then(run, run);
  const over = mine.catch(() => {}).then(() => void (line.get(id) === over && line.delete(id)));
  line.set(id, over);
  return mine;
}

export function useSent(id: string, items: readonly Item[] | null) {
  const sent = useSyncExternalStore(subscribe, () => get(id));
  // What has arrived in the conversation goes in the same moment: `shown` leaves it out before the list knows.
  const shown = items ? settle(sent, items, arrivedWith) : sent;
  useEffect(() => put(id, shown), [id, shown]);

  const last = items?.[items.length - 1]?.id ?? null;
  const send = useCallback((text: string, files: readonly Attached[] = []) => {
    const key = `sent-${++count}`;
    put(id, [...get(id), { key, text, ...(files.length ? { files } : {}), state: "sending", after: last }]);
    // Its last step is seen by pi's answer, and every hundredth is enough.
    let told = 0;
    const part = (p: number) => {
      if (p - told < 0.01 && p < 1) return;
      told = p;
      mark(id, key, { part: p });
    };
    const go = () => (files.length ? remote.sendFiles(id, text, files.flatMap((f) => f.file ?? []), part) : remote.send(id, text));
    inTurn(id, go).then((r) => (r.ran ? put(id, get(id).filter((m) => m.key !== key)) : mark(id, key, { state: "there" })), (err: Error) => mark(id, key, { state: "failed", why: err instanceof ApiError ? err.message : "This didn't arrive: the server can't be reached." }));
  }, [id, last]);
  /** `again`: its files go into the next one. */
  const drop = useCallback((key: string, again = false) => {
    if (!again) forget(get(id).find((m) => m.key === key)?.files);
    put(id, get(id).filter((m) => m.key !== key));
  }, [id]);
  return { sent: shown, send, drop };
}
