// What an open page has to do with notifications: it tells the server what one looks at, for which none is needed, and goes where a
// click on one leads (public/sw.js).

import { nanoid } from "nanoid";
import { useEffect, useRef } from "react";
import { useStable } from "@/lib/use-stable";

/** The server forgets it after 75 s. */
export const AGAIN_MS = 30_000;

export interface Seen { path: string; visible: boolean }
/** Says what is seen when that changes, and again and again while it's visible. */
export function reporter(send: (s: Seen) => void, every = AGAIN_MS) {
  let now: Seen | null = null;
  let timer: ReturnType<typeof setInterval> | undefined;
  return {
    is(path: string, visible: boolean) {
      // In a tab in the background nothing was seen yet, or that is known.
      if (visible ? now?.visible && now.path === path : !now?.visible) return;
      now = { path, visible };
      clearInterval(timer);
      send(now);
      if (visible) timer = setInterval(() => now && send(now), every);
    },
    end() {
      clearInterval(timer);
      now = null;
    },
  };
}

/** This page among the windows of one browser. */
const page = nanoid();
/** Not with `call`: whatever comes of it, the page has nothing to do about it. `keepalive`: also when it's being closed. */
const tell = (s: Seen) =>
  void fetch("/api/notifications/seen", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ page, ...s }), keepalive: true }).then((r) => r.body?.cancel(), () => {});

export function useSeen(path: string) {
  const says = useRef<ReturnType<typeof reporter>>(null);
  const look = useStable(() => says.current?.is(path, !document.hidden));
  useEffect(() => {
    says.current = reporter(tell);
    look();
    document.addEventListener("visibilitychange", look);
    return () => {
      document.removeEventListener("visibilitychange", look);
      says.current?.end();
    };
  }, [look]);
  useEffect(() => look(), [path, look]);
}

/** Only an address of this site. */
export const isPath = (path: unknown): path is string => typeof path === "string" && /^\/(?![/\\])/.test(path);

/** `path`: where the page is. */
export function useOpened(path: string, navigate: (to: string) => void) {
  const on = useStable((e: MessageEvent) => {
    const { hic, path: to } = (e.data ?? {}) as { hic?: unknown; path?: unknown };
    if (hic === "where") e.ports[0]?.postMessage(path);
    else if (hic === "open" && isPath(to)) navigate(to);
  });
  useEffect(() => {
    const worker = navigator.serviceWorker as ServiceWorkerContainer | undefined; // not without https
    worker?.addEventListener("message", on);
    return () => worker?.removeEventListener("message", on);
  }, [on]);
}
