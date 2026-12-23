// One event stream that is kept open. After a break the browser tries again by itself, but not when the server refused it:
// then this does, and finds out why. A person can only have so many streams, so a page that nobody looks at gives its own back.

import { checkSession } from "@/lib/session";

const AGAIN_MS = 2000;
const AGAIN_MOST_MS = 15_000;
/** Out of sight for this long, the stream ends until somebody looks again. */
const HIDDEN_MS = 60_000;

export interface StreamHandlers {
  /** Every event's name and data. */
  on: (name: string, data: unknown) => void;
  /** The connection is gone, and it's being tried again. */
  onBreak?: () => void;
  /** The server refused it, in words for people. It's tried again all the same. */
  onRefused?: (status: number, message: string) => void;
}

/** Why the server says no: an EventSource doesn't tell. */
async function reason(url: string, signal: AbortSignal): Promise<{ status: number; message: string } | null> {
  const res = await fetch(url, { signal, headers: { Accept: "text/event-stream" } });
  if (res.ok) {
    void res.body?.cancel();
    return null;
  }
  const said = (await res.json().catch(() => null)) as { error?: { message?: string } } | null;
  return { status: res.status, message: said?.error?.message ?? `HTTP ${res.status}` };
}

/** Returns how to stop. */
export function stream(url: string, names: readonly string[], { on, onBreak, onRefused }: StreamHandlers): () => void {
  let es: EventSource | null = null;
  let again: ReturnType<typeof setTimeout> | undefined;
  let hidden: ReturnType<typeof setTimeout> | undefined;
  let tries = 0;
  let over = false;
  const asking = new AbortController();

  const close = () => {
    es?.close();
    es = null;
    clearTimeout(again);
    again = undefined;
  };
  const open = () => {
    close();
    const mine = (es = new EventSource(url));
    es.onopen = () => (tries = 0);
    for (const name of names) {
      mine.addEventListener(name, (e) => {
        let data: unknown;
        try {
          data = JSON.parse((e as MessageEvent<string>).data);
        } catch {
          return;
        }
        if (es === mine) on(name, data);
      });
    }
    mine.onerror = () => {
      if (es !== mine) return;
      onBreak?.();
      if (mine.readyState !== EventSource.CLOSED) return;
      es = null;
      again = setTimeout(open, Math.min(AGAIN_MOST_MS, AGAIN_MS * 2 ** tries++));
      void checkSession(); // the session here may have ended
      if (onRefused) reason(url, asking.signal).then((r) => r && !over && onRefused(r.status, r.message), () => {});
    };
  };
  const look = () => {
    clearTimeout(hidden);
    if (document.hidden) hidden = setTimeout(close, HIDDEN_MS);
    else if (!es) {
      tries = 0;
      open();
    }
  };

  document.addEventListener("visibilitychange", look);
  open();
  if (document.hidden) look();
  return () => {
    over = true;
    document.removeEventListener("visibilitychange", look);
    clearTimeout(hidden);
    asking.abort();
    close();
  };
}
