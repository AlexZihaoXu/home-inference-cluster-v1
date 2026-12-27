// The frame that code from the model runs in: apps in answers (AppFrame, INF-5) and .html files (files/, INF-6).
//
// The frame loads /widget-frame, a fixed page from our server whose own CSP allows inline code and
// nothing from any network, and whose sandbox gives it no origin: it can't read this page, its storage
// or cookies, open windows, submit forms or navigate the tab. It may capture the mouse, for games: only after a click,
// and the browser itself says so and ends it with Escape. This page's CSP (frame-src 'self') keeps
// the frame from going anywhere else. The HTML goes in by message; only the few messages in
// frame-protocol.ts come out. A frame that stops answering is taken away. When the HTML uses Three.js, the library's
// text goes in with it (three/).

import { useAppearance } from "@/lib/appearance";
import { cn } from "@/lib/utils";
import { needs, prepare } from "@/three/prepare";
import { threeSource } from "@/three/source";
import { useEffect, useRef, useState, type CSSProperties, type RefObject } from "react";
import { flushSync } from "react-dom";
import { markEnded, markRunning, MAX_SAVED, MAX_SAVED_PAGE, prepareHtml, readFrameMessage, wasStuck } from "./frame-protocol";

/** No answer for this long while the page is visible: stuck. */
const HUNG_MS = 5_000;

/** The colours an app may use, from the page's own. */
function theme(): { vars: Record<string, string>; dark: boolean } {
  const css = getComputedStyle(document.documentElement);
  const v = (n: string) => css.getPropertyValue(n).trim();
  return {
    dark: document.documentElement.classList.contains("dark"),
    vars: {
      "--text": v("--foreground"), "--muted": v("--muted-foreground"), "--border": v("--border"), "--card": v("--card"), "--bg": v("--background"),
      "--soft": v("--muted"), "--accent": v("--primary"), "--accent-text": v("--primary-foreground"), "--good": v("--wg-good"), "--bad": v("--wg-bad"), "--blue": v("--wg-s1"),
      "--font": v("--font-sans") || "system-ui, sans-serif",
    },
  };
}

/** Whether to run it: a page load with its mark still there means it froze the page last time, so ask first. */
export function useRunGuard(id: string, ready: boolean, live: boolean) {
  const [phase, setPhase] = useState<"run" | "stuck" | "ask">("run");
  const [turn, setTurn] = useState(0);
  const checked = useRef(false);
  if (ready && !checked.current) {
    checked.current = true;
    if (!live && wasStuck(id)) setPhase("ask");
  }
  const again = () => {
    setPhase("run");
    setTurn((n) => n + 1);
  };
  return { phase, turn, again, stuck: () => setPhase("stuck") };
}

export interface SandboxFrameProps {
  html: string;
  /** Names it among those that may freeze the page. */
  id: string;
  title: string;
  /** A page of its own that fills the frame: no styles of ours, and its "vh" is the frame's height. */
  page?: boolean;
  /** What it kept in localStorage last time. */
  saved: () => unknown;
  onSave: (data: Record<string, string>) => void;
  onStuck: () => void;
  onHeight?: (h: number) => void;
  /** An error before it was up. */
  onError?: (message: string) => void;
  /** A reason to tell the reader why it doesn't work. */
  onProblem?: (message: string) => void;
  onEscape?: () => void;
  className?: string;
  style?: CSSProperties;
  frameRef?: RefObject<HTMLIFrameElement | null>;
}

export function SandboxFrame({ html, id, title, page = false, className, style, frameRef, ...handlers }: SandboxFrameProps) {
  const { mode, preset, accent, dark } = useAppearance();
  const own = useRef<HTMLIFrameElement>(null);
  const frame = frameRef ?? own;
  const [shown, setShown] = useState(false);
  const on = useRef(handlers);
  on.current = handlers;

  // A page that's left can be kept whole for the Back button. A frame in it would keep its process, which all
  // sandboxed frames share: if one of them froze then, none could start again. So the frame goes, and comes back anew.
  const [away, setAway] = useState(false);
  useEffect(() => {
    const leave = (e: PageTransitionEvent) => e.persisted && flushSync(() => setAway(true));
    const back = () => setAway(false);
    window.addEventListener("pagehide", leave);
    window.addEventListener("pageshow", back);
    return () => {
      window.removeEventListener("pagehide", leave);
      window.removeEventListener("pageshow", back);
    };
  }, []);

  useEffect(() => {
    if (away) return;
    const el = frame.current!;
    const post = (m: Record<string, unknown>) => el.contentWindow?.postMessage(m, "*"); // it has no origin to name
    let started = false;
    let loaded = false;
    let three = false;
    let gone = false;
    let answered = performance.now();
    markRunning(id);
    const onMessage = (e: MessageEvent) => {
      if (e.source !== el.contentWindow || !e.source) return;
      const m = readFrameMessage(e.data, page ? MAX_SAVED_PAGE : MAX_SAVED);
      if (!m) return;
      answered = performance.now();
      if (m.w === "ready") {
        // Once: a frame that loads again (it navigated) gets nothing more.
        if (started) return on.current.onStuck();
        started = true;
        const ready = prepare(html);
        three = ready.three;
        if (ready.missing.length) on.current.onProblem?.(needs(ready.missing));
        const init = (lib?: string) => {
          if (gone) return;
          const saved = on.current.saved();
          post({ w: "init", html: page ? ready.html : prepareHtml(ready.html), page, lib, theme: theme(), saved: saved && typeof saved === "object" && !Array.isArray(saved) ? saved : {} });
        };
        if (!three) init();
        else {
          threeSource().then(init, () => {
            if (!gone) on.current.onProblem?.("The 3D library couldn't be loaded. Start it again to retry.");
            init();
          });
        }
      } else if (m.w === "loaded") {
        loaded = true;
        setShown(true);
      } else if (m.w === "height") on.current.onHeight?.(m.h);
      else if (m.w === "error") {
        if (loaded) return;
        on.current.onError?.(m.message);
        // A 3D page that fails at the start is mostly an empty one. About missing WebGL it says something itself.
        if (three && !/WebGL context/.test(m.message)) on.current.onProblem?.(`This 3D view has an error: ${m.message.replace(/^(?:Uncaught )?(?:\w*Error: )?/, "")}`);
      } else if (m.w === "ask") {
        // Only after a real click, and only as a draft: the app decided the words, the reader sends them.
        if (navigator.userActivation?.isActive && document.activeElement === el) window.dispatchEvent(new CustomEvent("composer-draft", { detail: m.text }));
      } else if (m.w === "save") on.current.onSave({ ...m.data });
      else if (m.w === "escape") on.current.onEscape?.();
    };
    window.addEventListener("message", onMessage);
    let n = 0;
    let last = performance.now();
    const watch = setInterval(() => {
      const now = performance.now();
      // The page was asleep (a background tab, a closed lid): start counting again.
      if (document.hidden || now - last > 2_500) answered = now;
      last = now;
      if (now - answered > HUNG_MS + (started ? 0 : 10_000)) return on.current.onStuck();
      markRunning(id);
      post({ w: "ping", n: ++n });
    }, 1_000);
    const onHide = () => markEnded(id);
    window.addEventListener("pagehide", onHide);
    return () => {
      gone = true;
      clearInterval(watch);
      window.removeEventListener("message", onMessage);
      window.removeEventListener("pagehide", onHide);
      markEnded(id);
    };
  }, [html, id, page, frame, away]);

  // The theme, when it changes while the app runs.
  const first = useRef(true);
  useEffect(() => {
    if (first.current) {
      first.current = false;
      return;
    }
    frame.current?.contentWindow?.postMessage({ w: "theme", theme: theme() }, "*");
  }, [mode, preset, accent, dark, frame]);

  if (away) return null;
  return (
    <iframe
      ref={frame}
      src="/widget-frame"
      title={title}
      sandbox="allow-scripts allow-pointer-lock"
      referrerPolicy="no-referrer"
      allow=""
      className={cn("wg-iframe", shown && "wg-iframe-shown", className)}
      style={style}
    />
  );
}
