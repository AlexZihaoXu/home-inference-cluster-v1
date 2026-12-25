// What runs in the background, on top of the reply box: one line, that unfolds to what the command writes or the helper does, or to a
// list when there are several. All of them, also those that have ended, are in the panel (Programs.tsx).

import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { FOLD, RowChevron } from "@/components/WebSteps";
import { cn } from "@/lib/utils";
import { useEffect, useRef, useState } from "react";
import { isFlow } from "./flow";
import { Sketch } from "./FlowSteps";
import { HelperView } from "./HelperView";
import { Output } from "./Output";
import { firstLine, StateIcon, Stop, wordsOf } from "./Programs";
import { isHelper, runs, several } from "./running";
import type { Entry, Placed } from "./types";
import { useLeaving } from "./use-leaving";
import { useNow } from "./use-now";
import { useOutput } from "./use-output";
import { lasting } from "./words";

/** Shows one in the panel, or a helper of a workflow. */
type Opens = (one: string, helper?: string) => void;
export function Strip({ id, list, off, onOpen: onShow }: { id: string; list: readonly Entry[]; /** Nothing can be asked of pi just now. */ off: boolean; onOpen: Opens }) {
  const { above, folds } = useLeaving(list);
  const [open, setOpen] = useState(false);
  /** While it's unfolded, nothing is taken from under the reader's eyes. */
  const kept = useRef(new Set<string>());
  if (!open) kept.current.clear();
  const shown = list.filter((p) => above(p) || kept.current.has(p.id));
  if (open) shown.forEach((p) => kept.current.add(p.id));
  const some = shown.length > 0;
  useEffect(() => { if (!some) setOpen(false); }, [some]);
  const now = useNow(shown.some(runs) ? 1000 : 20_000);
  if (!some) return null;
  const one = shown.length === 1 ? shown[0]! : null;
  const leaves = !open && shown.every(folds);
  return (
    <div className="remote-fold" data-fresh data-folds={leaves || undefined}>
      <div>
        <section aria-label="In the background" className="mx-6 overflow-hidden rounded-t-2xl border border-b-0 bg-muted/50 text-[13px] text-muted-foreground">
          {one ? <Line key={one.id} id={id} p={one} now={now} off={off} open={open} onOpen={setOpen} onShow={onShow} alone /> : (
            <Collapsible open={open} onOpenChange={setOpen}>
              <CollapsibleTrigger className={LINE}>
                <StateIcon p={shown.findLast((p) => runs(p) && p.state !== "waiting") ?? shown.findLast(runs) ?? shown.at(-1)!} still={off} className="text-ring" />
                <span className="shrink-0 text-foreground">{several(shown)}</span>
                <span className={cn("min-w-0 flex-1 truncate transition-opacity", !shown.some(isHelper) && "font-mono", open && "opacity-0")}>{[...shown].reverse().map(firstLine).join(", ")}</span>
                <RowChevron />
              </CollapsibleTrigger>
              <CollapsibleContent className={FOLD}>
                <Several id={id} list={shown} now={now} off={off} onShow={onShow} />
              </CollapsibleContent>
            </Collapsible>
          )}
        </section>
      </div>
    </div>
  );
}

const LINE = "group/row flex h-[34px] w-full min-w-0 items-center gap-2.5 px-3.5 text-left tabular-nums transition-colors outline-none hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:ring-inset";

/** One of them at a time shows what it writes. */
function Several({ id, list, now, off, onShow }: { id: string; list: readonly Entry[]; now: number; off: boolean; onShow: Opens }) {
  const [at, setAt] = useState<string | null>(null);
  return (
    <ul className="thin-scroll max-h-[45dvh] overflow-y-auto overscroll-contain border-t">
      {[...list].reverse().map((p) => <li key={p.id}><Line id={id} p={p} now={now} off={off} open={at === p.id} onOpen={(o) => setAt(o ? p.id : null)} onShow={onShow} /></li>)}
    </ul>
  );
}

function Line({ id, p, now, off, open, onOpen, onShow, alone }: { id: string; p: Entry; now: number; off: boolean; open: boolean; onOpen: (open: boolean) => void; onShow: Opens; /** The strip itself: it says that it runs, and can be stopped once it's unfolded. */ alone?: boolean }) {
  const on = runs(p), stop = on && (open || !alone);
  return (
    <Collapsible open={open} onOpenChange={onOpen} className="relative">
      <CollapsibleTrigger className={LINE} title={isHelper(p) ? p.task : p.command}>
        <StateIcon p={p} still={off} className={on ? "text-ring" : undefined} />
        {alone && on && <span className="shrink-0 text-foreground">{p.state === "stopping" ? "Stopping" : p.state === "waiting" ? "Waiting" : isHelper(p) ? "Working" : "Running"}</span>}
        <span className={cn("min-w-0 flex-1 truncate", !isHelper(p) && "font-mono")}>{firstLine(p)}</span>
        {on && isHelper(p) && isFlow(p) && <span className="shrink-0">{p.flow.done + p.flow.failed} of {p.flow.total}</span>}
        <span className={cn("shrink-0", stop && "mr-[62px]")}>{p.state === "waiting" ? (alone ? "" : "Waiting") : on ? lasting(now - p.began) : wordsOf(p, now, "state")}</span>
        <RowChevron />
      </CollapsibleTrigger>
      {/* Beside the time, but not a part of what unfolds it. */}
      {stop && <span className="remote-in absolute top-0 right-[34px] flex h-[34px] w-[68px] items-center justify-end"><Stop id={id} p={p} off={off} small /></span>}
      <CollapsibleContent className={FOLD}>{isHelper(p) ? isFlow(p) ? <div className="remote-strip-out thin-scroll overflow-y-auto overscroll-contain px-1.5 py-1.5" data-helper><Sketch f={p} session={id} still={off} onOpen={onShow} /></div> : <div className="remote-strip-out" data-helper><HelperView id={id} h={p} off={off} small /></div> : <Writes id={id} p={p} off={off} />}</CollapsibleContent>
    </Collapsible>
  );
}

function Writes({ id, p, off }: { id: string; p: Placed; off: boolean }) {
  const { text, cut, trouble } = useOutput(id, p.id, !off);
  return (
    <div className="remote-strip-out">
      {trouble ? <p role="alert" className="px-3.5 py-2.5">{trouble}</p>
        : text !== null && <Output text={text} cut={cut} live fill empty={runs(p) ? "It has written nothing yet." : "Nothing was written."} />}
    </div>
  );
}
