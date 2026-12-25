// Messages on their way to pi. They outlive the session's page, so that one that didn't arrive isn't lost when one looks at
// another session meanwhile.

import { useCallback, useEffect, useRef, useSyncExternalStore } from "react";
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

// ---- to a helper at work ----

const toHelper = (session: string, helper: string) => `${session} ${helper}`;
/** The last thing each helper had done when it was looked at. */
const ends = new Map<string, string | null>();
/** pi shows a message at once when it has it. One that it shows with other words (a password is hidden) isn't recognised, and goes after this time. */
const SHOWN_MS = 1500;

/** One that doesn't arrive is taken away again: its text goes back into the box. */
export async function tell(session: string, helper: string, text: string): Promise<void> {
  const id = toHelper(session, helper), key = `sent-${++count}`;
  const away = () => put(id, get(id).filter((m) => m.key !== key));
  put(id, [...get(id), { key, text, state: "sending", after: ends.get(id) ?? null }]);
  try {
    await remote.tell(session, helper, text);
  } catch (err) {
    away();
    throw err;
  }
  mark(id, key, { state: "there" });
  setTimeout(away, SHOWN_MS);
}

/** Messages that aren't among what pi tells of the helper yet. `keyOf`: the one that came of such a message keeps its key, so it stays as it is on the page. */
export function useTold(session: string, helper: string, items: readonly Item[] | null) {
  const id = toHelper(session, helper);
  const sent = useSyncExternalStore(subscribe, () => get(id));
  const keys = useRef(new Map<string, string>());
  const told = items ? settle(sent, items, (m, i) => void (keys.current.has(i.id) || keys.current.set(i.id, m.key))) : sent;
  const last = items?.findLast((i) => !(i.kind === "user" && i.waits))?.id ?? null;
  useEffect(() => {
    put(id, told);
    ends.set(id, last);
  }, [id, told, last]);
  return { told, keyOf: (item: string) => keys.current.get(item) ?? item };
}
