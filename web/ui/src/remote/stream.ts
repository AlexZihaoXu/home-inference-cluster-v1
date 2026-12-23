// One event stream that is kept open: the browser tries again by itself after a break, but not when the server refused it.

import { checkSession } from "@/lib/session";

const AGAIN_MS = 2000;

/** `on` gets every event's name and data. `onBreak`: the connection is gone, and it's being tried again. Returns how to stop. */
export function stream(url: string, names: readonly string[], on: (name: string, data: unknown) => void, onBreak: () => void = () => {}): () => void {
  let es: EventSource | null = null;
  let again: ReturnType<typeof setTimeout> | undefined;
  let over = false;
  const open = () => {
    es = new EventSource(url);
    for (const name of names) {
      es.addEventListener(name, (e) => {
        let data: unknown;
        try {
          data = JSON.parse((e as MessageEvent<string>).data);
        } catch {
          return;
        }
        if (!over) on(name, data);
      });
    }
    es.onerror = () => {
      if (over) return;
      onBreak();
      if (es?.readyState !== EventSource.CLOSED) return;
      void checkSession(); // the session here may have ended
      again = setTimeout(open, AGAIN_MS);
    };
  };
  open();
  return () => {
    over = true;
    es?.close();
    clearTimeout(again);
  };
}
