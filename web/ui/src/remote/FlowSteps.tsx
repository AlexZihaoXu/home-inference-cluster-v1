// The step with which pi begins a workflow: what it's about, how far it is, and while it runs a small tree of what happens right now. All of the
// tree is in the panel (FlowTree.tsx).

import { FlowIcon } from "@/components/icons/FlowIcon";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { FOLD, ROW, RowChevron } from "@/components/WebSteps";
import { seconds } from "@/lib/timeline";
import { cn } from "@/lib/utils";
import { ChevronRightIcon, PanelRightIcon } from "lucide-react";
import { useContext, useEffect, useMemo, useRef, useState } from "react";
import { countWords, FEW, fewOf, flowVerb, helperOf, isFlow, nameOf, type PlacedFlow, type Twig } from "./flow";
import { BranchCount, BranchIcon, StepNumber } from "./FlowParts";
import { CLOSES_MS, HelperLine, HelpersContext, type Helping } from "./HelperSteps";
import { ended, runs } from "./running";
import { ToolLine } from "./Steps";
import type { ToolItem } from "./types";
import { useFlow } from "./use-flow";
import { useLeaving } from "./use-leaving";
import { useNow } from "./use-now";
import { lastingExact } from "./words";

export function FlowStep({ item, fresh }: { item: ToolItem; fresh: boolean }) {
  const helping = useContext(HelpersContext);
  const f = helping?.byCall.get(item.id);
  return f && helping && isFlow(f) ? <Flow f={f} helping={helping} /> : <ToolLine item={item} fresh={fresh} asks="workflow" />;
}

/** What is open closes a moment after it's over, unless the reader touched it. */
function useOpen(live: boolean) {
  const [open, setOpen] = useState(live);
  const touched = useRef(false);
  useEffect(() => {
    if (touched.current || live === open) return;
    const t = setTimeout(() => setOpen(live), live ? 0 : CLOSES_MS);
    return () => clearTimeout(t);
  }, [live]); // eslint-disable-line react-hooks/exhaustive-deps
  return [open, (o: boolean) => ((touched.current = true), setOpen(o))] as const;
}

function Flow({ f, helping }: { f: PlacedFlow; helping: Helping }) {
  const live = runs(f);
  const [open, setOpen] = useOpen(live);
  // The line below takes its room away slowly once it's over; one that was over already never had it.
  const [was, setWas] = useState(live);
  if (live && !was) setWas(true);
  const { still } = helping, { failed, total } = f.flow;
  return (
    <Collapsible open={open} onOpenChange={setOpen} data-lives={(live && !still) || undefined} className="not-prose min-w-0">
      <div className="flex min-w-0 items-center gap-1">
        <CollapsibleTrigger className={cn(ROW, "rounded-sm outline-none focus-visible:ring-2 focus-visible:ring-ring/50")} title={f.task}>
          <FlowIcon on={f.state === "running" && !still} className="size-3.5 shrink-0" />
          <span className="flex min-w-0 items-baseline gap-1.5">
            <span className={cn("shrink-0", f.state === "running" && "shimmer-text", f.state === "failed" && "text-destructive")}>{flowVerb(f.state)}:</span>
            <span className="min-w-0 truncate">{f.task}</span>
            {!live && (
              <span className="remote-in shrink-0 pl-1 text-[13px] tabular-nums">
                <span className="max-sm:hidden">{total} {total === 1 ? "subagent" : "subagents"}, </span>{f.state === "done" && failed > 0 && <span className="text-destructive">{failed} failed, </span>}{seconds(f.ms)}
              </span>
            )}
          </span>
          <RowChevron />
        </CollapsibleTrigger>
        {helping.open && (
          <button type="button" aria-label="Show the workflow beside the conversation" title="Show it beside the conversation" onClick={() => helping.open!(f.id)} className="flow-beside">
            <PanelRightIcon className="size-3.5" aria-hidden />
          </button>
        )}
      </div>
      {was && (
        <div className="remote-fold" data-folds={!live || undefined} aria-hidden={!live || undefined}>
          <p className="flex min-w-0 items-baseline gap-1.5 pl-5 text-[13px] leading-[22px] text-muted-foreground tabular-nums">
            {f.flow.phase && <span className="min-w-0 truncate">{f.flow.phase}:</span>}
            <span className="shrink-0">{f.state === "stopping" ? "Stopping" : countWords(f.flow) || "Beginning"}{failed > 0 && <>, <span className="text-destructive">{failed} failed</span></>}</span>
            <span className="shrink-0 pl-1">{live && !still ? <Lasts f={f} /> : lastingExact(f.ms)}</span>
          </p>
        </div>
      )}
      <CollapsibleContent className={FOLD}>
        <div className="pt-1 pb-1.5"><Sketch f={f} session={helping.session} still={still} onOpen={helping.open} /></div>
      </CollapsibleContent>
    </Collapsible>
  );
}
const Lasts = ({ f }: { f: PlacedFlow }) => lastingExact(useNow(1000) - f.began);

type Opens = ((id: string, helper?: string) => void) | null;
interface Of { f: PlacedFlow; still: boolean; onOpen: Opens }

/** The tree in short: of many beside each other only those at work, and what is over folds to a line. */
export function Sketch({ session, ...o }: Of & { session: string }) {
  const { tree, trouble, came } = useFlow(session, o.f.id, !o.still);
  if (!tree?.length) return <p className="flow-sketch py-1 pl-3 text-[13px] leading-5 text-muted-foreground" role="status">{trouble ?? (came ? (runs(o.f) ? "No subagent was asked yet." : "No subagent was asked.") : <span className="remote-late flex h-5 items-center"><span className="pending-dot" aria-label="Loading" /></span>)}</p>;
  return <div className="flow-sketch"><Twigs kids={tree} {...o} /></div>;
}

/** `stepped`: they're the steps of an item that is on its way through them. */
function Twigs({ kids, stepped, ...o }: Of & { kids: readonly Twig[]; stepped?: boolean }) {
  const { above, folds } = useLeaving(useMemo(() => kids.map((t) => ({ id: t.id, state: t.n.state })), [kids]));
  const known = (t: Twig) => ({ id: t.id, state: t.n.state });
  const few = fewOf(kids, stepped, (t) => above(known(t)));
  /** Those that were there when it was opened just stand there. */
  const first = useRef<ReadonlySet<string> | null>(null);
  first.current ??= new Set(few.shown.map((t) => t.id));
  const [over, rest] = [ended([...states(few.over.done, "done"), ...states(few.over.failed, "failed"), ...states(few.over.stopped, "stopped")]), [few.more && `${few.more} more at work`, few.waiting && `${few.waiting} waiting`].filter(Boolean).join(", ")];
  return (
    <ul>
      {over.length > 0 && <More key="over" {...o}>{over.map(({ words, bad }, i) => <span key={bad ? "bad" : i}>{i > 0 && ", "}<span className={bad ? "text-destructive" : undefined}>{words}</span></span>)}</More>}
      {few.shown.map((t) => (
        <li key={t.id} className="remote-fold" data-fresh={!first.current!.has(t.id) || undefined} data-folds={((stepped || kids.length > FEW) && folds(known(t))) || undefined}>
          <div>{t.n.kind === "helper" ? <Leaf t={t} {...o} /> : <Branch t={t} at={kids.indexOf(t) + 1} {...o} />}</div>
        </li>
      ))}
      {rest && <More key="rest" {...o}>{rest}</More>}
    </ul>
  );
}
const states = (n: number, state: "done" | "failed" | "stopped") => Array.from({ length: n }, () => ({ state }));

/** Those that aren't shown here are in the panel. */
const More = ({ f, onOpen, children }: Of & { children: React.ReactNode }) => (
  <li><button type="button" disabled={!onOpen} onClick={() => onOpen?.(f.id)} className="flow-line tabular-nums"><span>{children}</span>{onOpen && <ChevronRightIcon className="size-3.5 shrink-0" aria-hidden />}</button></li>
);

const Leaf = ({ t, f, still, onOpen }: Of & { t: Twig }) => (
  <HelperLine h={helperOf(t.n)} error={t.n.error} before={<StepNumber t={t} />} still={still} onOpen={onOpen && t.n.helper ? () => onOpen(f.id, t.n.helper) : null} />
);

function Branch({ t, at, ...o }: Of & { t: Twig; at: number }) {
  const [open, setOpen] = useOpen(runs(t.n));
  const line = (
    <>
      <BranchIcon t={t} still={o.still} className="size-3.5" />
      <StepNumber t={t} />
      <span className={cn("min-w-0 truncate", runs(t.n) && t.n.state !== "waiting" && "text-foreground")}>{nameOf(t, at)}</span>
      <BranchCount t={t} className="pl-1 text-[13px]" />
    </>
  );
  if (!t.kids.length) return <div className="flow-line">{line}</div>;
  return (
    <Collapsible open={open} onOpenChange={setOpen}>
      <CollapsibleTrigger className="group/row flow-line" title={t.n.title || undefined}>{line}<RowChevron /></CollapsibleTrigger>
      <CollapsibleContent className={FOLD}><div className="flow-below"><Twigs kids={t.kids} stepped={!!t.of && runs(t.n)} {...o} /></div></CollapsibleContent>
    </Collapsible>
  );
}
