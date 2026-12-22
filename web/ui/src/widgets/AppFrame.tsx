// An app the model wrote inside an answer (HTML, CSS and JavaScript), in a frame of its own (SandboxFrame, INF-5).

import { Glare } from "@/components/Glare";
import { PaletteIcon } from "@/components/icons/PaletteIcon";
import { MessageResponse } from "@/components/ai-elements/message";
import { ScrollFade } from "@/components/ScrollFade";
import { Button } from "@/components/ui/button";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import { Maximize2Icon, Minimize2Icon, RotateCcwIcon } from "lucide-react";
import { useCallback, useRef, useState, type ReactNode } from "react";
import { useHost } from "./host";
import type { AppSource } from "./parse";
import { SandboxFrame, useRunGuard } from "./SandboxFrame";

const MIN_H = 48;
const MAX_H = 1600;

export function AppFrame({ app, stateKey }: { app: AppSource; stateKey: string }) {
  const { state, live } = useHost();
  const id = `${state.id}/${stateKey}`;
  const { phase, turn, again, stuck } = useRunGuard(id, app.done, live);
  const name = app.title || "the app";
  if (!app.done) {
    // Still being written, or cut off.
    return live ? (
      <div className="wg wg-card wg-building" role="status">
        <Glare on />
        <span className="file-tile" aria-hidden><PaletteIcon className="size-[18px]" /></span>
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
  return <Frame key={turn} app={app} id={id} stateKey={stateKey} onStuck={stuck} onRestart={again} />;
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
  const frame = useRef<HTMLIFrameElement>(null);
  const box = useRef<HTMLDialogElement>(null);
  const [height, setHeight] = useState(Math.min(MAX_H, Math.max(MIN_H, app.height ?? 160)));
  const [error, setError] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [code, setCode] = useState(false);
  const [full, setFull] = useState(false);
  const fullNow = useRef(false);
  const growths = useRef(0);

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
  const onHeight = (to: number) => {
    if (fullNow.current) return;
    const h = Math.min(MAX_H, Math.max(MIN_H, to));
    // An app that grows because its frame grew would never end.
    setHeight((old) => (h > old && ++growths.current > 60 && !navigator.userActivation?.hasBeenActive ? old : h));
  };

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
        <SandboxFrame
          frameRef={frame}
          html={app.html}
          id={id}
          title={title}
          saved={() => state.get(stateKey)}
          onSave={(data) => state.set(stateKey, data)}
          onStuck={onStuck}
          onHeight={onHeight}
          onError={setError}
          onProblem={(m) => setProblem((first) => first ?? m)}
          onEscape={() => setFullScreen(false)}
          style={full ? undefined : { height }}
        />
        <div className="wg-app-bar">
          <BarButton label="Start again" onClick={onRestart}><RotateCcwIcon className="size-4" /></BarButton>
          <BarButton label={full ? "Leave full screen" : "Full screen"} full onClick={() => setFullScreen(!full)}><Icon className="size-4" /></BarButton>
        </div>
      </dialog>
      {(error || problem) && (
        <div className="wg-app-error">
          <span className="wg-label">{problem ?? "Something in this didn't work."}</span>
          <Button variant="ghost" className="h-8 rounded-full px-3" aria-expanded={code} onClick={() => setCode(!code)}>{code ? "Hide code" : "Show code"}</Button>
          {code && <Code html={`<!-- ${(error ?? problem)!.replace(/--/g, "- -")} -->\n${app.html}`} />}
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
