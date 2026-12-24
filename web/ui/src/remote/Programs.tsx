// What pi has running in the background: a card above the reply box, opened from the line there. One command at a time shows what
// it writes, and only then is that sent.

import { Button } from "@/components/ui/button";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { FOLD, RowChevron } from "@/components/WebSteps";
import { cn } from "@/lib/utils";
import { useApp } from "@/state";
import { CheckIcon, CircleStopIcon, ClockAlertIcon, TriangleAlertIcon } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { remote } from "./calls";
import { Output } from "./Output";
import { inOrder, runs } from "./running";
import type { Placed } from "./types";
import { useNow } from "./use-now";
import { useOutput } from "./use-output";
import { programWords } from "./words";

/** A terminal, whose cursor blinks while something runs in it (the drawing is Lucide's). */
export function RunsIcon({ on, className }: { on?: boolean; className?: string }) {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" className={className} aria-hidden>
      <path d="m4 17 6-6-6-6" />
      <path d="M12 19h8" className={on ? "remote-cursor" : undefined} />
    </svg>
  );
}

function StateIcon({ p }: { p: Placed }) {
  const cls = "size-4";
  const icon = runs(p) ? <RunsIcon on={p.state === "running"} className={cls} />
    : p.state === "done" ? <CheckIcon className={cls} aria-hidden />
    : p.state === "stopped" ? <CircleStopIcon className={cls} aria-hidden />
    : p.state === "time" ? <ClockAlertIcon className={cls} aria-hidden />
    : <TriangleAlertIcon className={cn(cls, "text-destructive")} aria-hidden />;
  return <span key={runs(p) ? "runs" : p.state} className="remote-turns shrink-0">{icon}</span>;
}

export function Programs({ id, list, open, off }: { id: string; list: readonly Placed[]; open: boolean; /** Nothing can be asked of pi just now. */ off: boolean }) {
  return (
    <Collapsible open={open && list.length > 0}>
      <CollapsibleContent className={FOLD}>
        <Card id={id} list={list} off={off} />
      </CollapsibleContent>
    </Collapsible>
  );
}

function Card({ id, list, off }: { id: string; list: readonly Placed[]; off: boolean }) {
  const [shown, setShown] = useState<string | null>(null);
  // Where they stand when it's opened: one that ends stays there.
  const order = useRef<string[]>([]);
  const all = inOrder(list, order.current);
  useEffect(() => void (order.current = all.map((p) => p.id)));
  const now = useNow(list.some(runs) ? 1000 : 20_000);
  return (
    <div className="pb-3">
      <section aria-label="Commands in the background" className="overflow-hidden rounded-2xl border bg-card">
        {/* Room for the scrollbar all the time, so nothing moves sideways when it comes. */}
        <ul className="thin-scroll max-h-[min(27rem,48dvh)] overflow-y-auto overscroll-contain py-1 [scrollbar-gutter:stable]">
          {all.map((p) => (
            <Item key={p.id} id={id} p={p} now={now} off={off} open={shown === p.id} onOpen={(o) => setShown(o ? p.id : null)} />
          ))}
        </ul>
      </section>
    </div>
  );
}

function Item({ id, p, now, off, open, onOpen }: { id: string; p: Placed; now: number; off: boolean; open: boolean; onOpen: (open: boolean) => void }) {
  const { notify } = useApp();
  const { text, cut, trouble } = useOutput(id, p.id, open && !off);
  const first = p.command.trimStart().split("\n")[0]!;
  // It opens once there is something to show, so its height doesn't jump.
  const ready = text !== null || trouble !== null;
  return (
    <li className="remote-in">
      <Collapsible open={open && ready} onOpenChange={() => onOpen(!open)}>
        <div className="flex items-center gap-2">
          <CollapsibleTrigger aria-expanded={open} title={p.command} className="group/row flex min-w-0 flex-1 items-center gap-3 rounded-lg py-2 pl-3.5 text-left text-muted-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:ring-inset">
            <StateIcon p={p} />
            <span className="min-w-0 flex-1">
              <span className="flex min-w-0 items-center gap-1.5">
                <span className={cn("min-w-0 truncate font-mono text-[13px] leading-5", runs(p) && "text-foreground")}>{first}</span>
                <RowChevron open={open} />
              </span>
              <span className="block truncate text-[13px] leading-[18px] tabular-nums">{programWords(p, now)}</span>
            </span>
          </CollapsibleTrigger>
          {runs(p) && <Stop off={off || p.state === "stopping"} onStop={() => remote.end(id, p.id).catch((err: Error) => notify(err.message))} />}
        </div>
        <CollapsibleContent className={FOLD}>
          <div className="pt-0.5 pr-0.5 pb-2 pl-2.5">
            {trouble ? <p role="alert" className="px-1 pb-0.5 text-[13px] leading-5 text-muted-foreground">{trouble}</p>
              : <Output text={text ?? ""} cut={cut} live command={first.length < p.command.trim().length || first.length > 60 ? p.command : undefined} empty={runs(p) ? "It has written nothing yet." : "Nothing was written."} />}
          </div>
        </CollapsibleContent>
      </Collapsible>
    </li>
  );
}

/** So long the second press counts. */
const SURE_MS = 4000;
/** Pressed twice, as in pi's /ps: it's beside what one touches to open the row. */
function Stop({ off, onStop }: { off: boolean; onStop: () => void }) {
  const [sure, setSure] = useState(false);
  useEffect(() => {
    if (!sure) return;
    const t = setTimeout(() => setSure(false), SURE_MS);
    return () => clearTimeout(t);
  }, [sure]);
  const press = () => {
    if (sure) onStop();
    setSure(!sure);
  };
  return (
    <Button variant="ghost" size="sm" disabled={off} onClick={press} onBlur={() => setSure(false)} className={cn("h-8 shrink-0 rounded-full px-3 text-[13px]", sure ? "text-destructive hover:text-destructive" : "text-muted-foreground hover:text-foreground")}>
      {/* As wide as the longer word all the time. */}
      <span className="grid">
        <span className={cn("col-start-1 row-start-1", sure && "invisible")}>Stop</span>
        <span className={cn("col-start-1 row-start-1", !sure && "invisible")}>Stop it?</span>
      </span>
    </Button>
  );
}
