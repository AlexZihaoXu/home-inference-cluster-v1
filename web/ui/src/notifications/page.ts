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

/** Without a mouse, a key or a finger for so long, nobody may be there, though the page is open. */
export const AWAY_MS = 2 * 60_000;
/** Whether somebody is at the page. `changed`: they came back, or were gone for so long. */
export function presence(on: EventTarget, changed: () => void, away = AWAY_MS) {
  let here = true;
  let at = "";
  let timer: ReturnType<typeof setTimeout>;
  const wait = () => {
    clearTimeout(timer);
    timer = setTimeout(() => ((here = false), changed()), away);
  };
  const acts = (e: Event) => {
    if (e.type === "pointermove") {
      // The browser also says this when something moves below a mouse that lies still, as text does that is being written.
      const { screenX, screenY } = e as PointerEvent;
      const was = at;
      at = `${screenX} ${screenY}`;
      if (!was || at === was) return;
    }
    wait();
    if (!here) ((here = true), changed());
  };
  const events = ["pointermove", "pointerdown", "keydown", "wheel", "touchmove"];
  for (const e of events) on.addEventListener(e, acts, { passive: true, capture: true });
  wait();
  return {
    get here() {
      return here;
    },
    /** They just came to it. */
    comes() {
      here = true;
      wait();
    },
    end() {
      clearTimeout(timer);
      for (const e of events) on.removeEventListener(e, acts, { capture: true });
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
  const who = useRef<ReturnType<typeof presence>>(null);
  const look = useStable(() => says.current?.is(path, !document.hidden && who.current?.here !== false));
  useEffect(() => {
    says.current = reporter(tell);
    who.current = presence(window, look);
    look();
    const turns = () => {
      if (!document.hidden) who.current?.comes();
      look();
    };
    document.addEventListener("visibilitychange", turns);
    return () => {
      document.removeEventListener("visibilitychange", turns);
      who.current?.end();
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
