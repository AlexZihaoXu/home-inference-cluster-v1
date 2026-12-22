// An app the model wrote (HTML, CSS and JavaScript), run in a frame of its own (INF-5).
//
// The frame loads /widget-frame, a fixed page from our server whose own CSP allows inline code and
// nothing from any network, and whose sandbox gives it no origin: it can't read this page, its storage
// or cookies, open windows, submit forms or navigate the tab. This page's CSP (frame-src 'self') keeps
// the frame from going anywhere else. The app's HTML goes in by message; only the few messages in
// frame-protocol.ts come out. A frame that stops answering is taken away.

import { MessageResponse } from "@/components/ai-elements/message";
import { ScrollFade } from "@/components/ScrollFade";
import { Button } from "@/components/ui/button";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { useAppearance } from "@/lib/appearance";
import { cn } from "@/lib/utils";
import { Maximize2Icon, Minimize2Icon, RotateCcwIcon } from "lucide-react";
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { markEnded, markRunning, prepareHtml, readFrameMessage, wasStuck } from "./frame-protocol";
import { useHost } from "./host";
import type { AppSource } from "./parse";

const MIN_H = 48;
const MAX_H = 1600;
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

type Phase = "run" | "stuck" | "ask";

export function AppFrame({ app, stateKey }: { app: AppSource; stateKey: string }) {
  const { state, live } = useHost();
  const id = `${state.id}/${stateKey}`;
  const [phase, setPhase] = useState<Phase>("run");
  const [turn, setTurn] = useState(0);
  // A page load with this app's mark still there: it froze the page last time. Ask before running it.
  const checked = useRef(false);
  if (app.done && !checked.current) {
    checked.current = true;
    if (!live && wasStuck(id)) setPhase("ask");
  }
  const again = () => {
    setPhase("run");
    setTurn((n) => n + 1);
  };
  const name = app.title || "the app";
  if (!app.done) {
    // Still being written, or cut off.
    return live ? (
      <div className="wg wg-card wg-building" role="status">
        <span className="pending-dot" aria-hidden />
        <span className="shimmer-text">Building {name}…</span>
      </div>
    ) : (
      <Stopped app={app} text="This one was cut off before it was finished." />
    );
  }
  if (!app.html) return null;
  if (phase !== "run") {
    return (
      <Stopped app={app} text={phase === "stuck" ? `${app.title || "This widget"} stopped responding, so it was closed.` : `${app.title || "This widget"} was still running when the page closed. It may have frozen it.`}>
        <Button variant="outline" className="h-8 rounded-full px-3.5" onClick={again}>{phase === "stuck" ? "Start again" : "Run it"}</Button>
      </Stopped>
    );
  }
  return <Frame key={turn} app={app} id={id} stateKey={stateKey} onStuck={() => setPhase("stuck")} onRestart={again} />;
}

function Stopped({ app, text, children }: { app: AppSource; text: string; children?: ReactNode }) {
  const [code, setCode] = useState(false);
  return (
    <div className="wg wg-card">
      <p className="wg-label">{text}</p>
      <div className="mt-3 flex flex-wrap gap-2">
        {children}
        {app.html && <Button variant={children ? "ghost" : "outline"} className="h-8 rounded-full px-3.5" aria-expanded={code} onClick={() => setCode(!code)}>{code ? "Hide code" : "Show code"}</Button>}
      </div>
      {code && <Code html={app.html} />}
    </div>
  );
}

const Code = ({ html }: { html: string }) => (
  <div className="wg-code">
    <ScrollFade from="from-(--code)" className="max-h-[min(60dvh,480px)]">
      <MessageResponse>{`~~~~html\n${html.replace(/^~~~~/gm, "~~~")}\n~~~~`}</MessageResponse>
    </ScrollFade>
  </div>
);

function Frame({ app, id, stateKey, onStuck, onRestart }: { app: AppSource; id: string; stateKey: string; onStuck: () => void; onRestart: () => void }) {
  const { state } = useHost();
  const { mode, preset, accent, dark } = useAppearance();
  const frame = useRef<HTMLIFrameElement>(null);
  const box = useRef<HTMLDialogElement>(null);
  const [height, setHeight] = useState(Math.min(MAX_H, Math.max(MIN_H, app.height ?? 160)));
  const [shown, setShown] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [code, setCode] = useState(false);
  const [full, setFull] = useState(false);
  const fullNow = useRef(false);
  const stuck = useRef(onStuck);
  stuck.current = onStuck;

  const setFullScreen = useCallback((on: boolean) => {
    const d = box.current;
    if (!d || fullNow.current === on) return;
    fullNow.current = on;
    // The same element, moved to the browser's top layer: the frame keeps running.
    d.close();
    if (on) d.showModal();
    else d.show();
    setFull(on);
    if (on) frame.current?.focus();
    else d.querySelector<HTMLElement>("[data-full]")?.focus({ preventScroll: true });
  }, []);

  useEffect(() => {
    const el = frame.current!;
    const post = (m: Record<string, unknown>) => el.contentWindow?.postMessage(m, "*"); // it has no origin to name
    let started = false;
    let loaded = false;
    let answered = performance.now();
    let growths = 0;
    markRunning(id);
    const onMessage = (e: MessageEvent) => {
      if (e.source !== el.contentWindow || !e.source) return;
      const m = readFrameMessage(e.data);
      if (!m) return;
      answered = performance.now();
      if (m.w === "ready") {
        // Once: a frame that loads again (it navigated) gets nothing more.
        if (started) return stuck.current();
        started = true;
        const saved = state.get(stateKey);
        post({ w: "init", html: prepareHtml(app.html), theme: theme(), saved: saved && typeof saved === "object" && !Array.isArray(saved) ? saved : {} });
      } else if (m.w === "loaded") {
        loaded = true;
        setShown(true);
      } else if (m.w === "height") {
        if (fullNow.current) return;
        const h = Math.min(MAX_H, Math.max(MIN_H, m.h));
        // An app that grows because its frame grew would never end.
        setHeight((old) => (h > old && ++growths > 60 && !navigator.userActivation?.hasBeenActive ? old : h));
      } else if (m.w === "error") {
        if (!loaded) setError(m.message);
      } else if (m.w === "ask") {
        // Only after a real click, and only as a draft: the app decided the words, the reader sends them.
        if (navigator.userActivation?.isActive && document.activeElement === el) window.dispatchEvent(new CustomEvent("composer-draft", { detail: m.text }));
      } else if (m.w === "save") state.set(stateKey, { ...m.data });
      else if (m.w === "escape") setFullScreen(false);
    };
    window.addEventListener("message", onMessage);
    let n = 0;
    let last = performance.now();
    const watch = setInterval(() => {
      const now = performance.now();
      // The page was asleep (a background tab, a closed lid): start counting again.
      if (document.hidden || now - last > 2_500) answered = now;
      last = now;
      if (now - answered > HUNG_MS + (started ? 0 : 10_000)) return stuck.current();
      markRunning(id);
      post({ w: "ping", n: ++n });
    }, 1_000);
    const onHide = () => markEnded(id);
    window.addEventListener("pagehide", onHide);
    return () => {
      clearInterval(watch);
      window.removeEventListener("message", onMessage);
      window.removeEventListener("pagehide", onHide);
      markEnded(id);
    };
  }, [app.html, id, state, stateKey, setFullScreen]);

  // The theme, when it changes while the app runs.
  const first = useRef(true);
  useEffect(() => {
    if (first.current) {
      first.current = false;
      return;
    }
    frame.current?.contentWindow?.postMessage({ w: "theme", theme: theme() }, "*");
  }, [mode, preset, accent, dark]);

  const title = app.title || "App";
  const Icon = full ? Minimize2Icon : Maximize2Icon;
  return (
    <div className="wg wg-app">
      <dialog
        ref={box}
        open
        aria-label={title}
        role={full ? "dialog" : "group"}
        className={cn("wg-stage", full && "wg-stage-full")}
        onCancel={(e) => {
          e.preventDefault();
          setFullScreen(false);
        }}
      >
        <iframe
          ref={frame}
          src="/widget-frame"
          title={title}
          sandbox="allow-scripts"
          referrerPolicy="no-referrer"
          allow=""
          className={cn("wg-iframe", shown && "wg-iframe-shown")}
          style={full ? undefined : { height }}
        />
        <div className="wg-app-bar">
          <BarButton label="Start again" onClick={onRestart}><RotateCcwIcon className="size-4" /></BarButton>
          <BarButton label={full ? "Leave full screen" : "Full screen"} full onClick={() => setFullScreen(!full)}><Icon className="size-4" /></BarButton>
        </div>
      </dialog>
      {error && (
        <div className="wg-app-error">
          <span className="wg-label">Something in this didn&apos;t work.</span>
          <Button variant="ghost" className="h-8 rounded-full px-3" aria-expanded={code} onClick={() => setCode(!code)}>{code ? "Hide code" : "Show code"}</Button>
          {code && <Code html={`<!-- ${error.replace(/--/g, "- -")} -->\n${app.html}`} />}
        </div>
      )}
    </div>
  );
}

function BarButton({ label, full, onClick, children }: { label: string; full?: boolean; onClick: () => void; children: ReactNode }) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button variant="ghost" size="icon-sm" className="size-8 text-muted-foreground" aria-label={label} data-full={full || undefined} onClick={onClick}>
          {children}
        </Button>
      </TooltipTrigger>
      <TooltipContent side="bottom">{label}</TooltipContent>
    </Tooltip>
  );
}
