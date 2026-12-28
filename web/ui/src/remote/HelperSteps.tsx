// The steps with which pi gives tasks to helpers: one is a line like the others, and below it what the helper does right now; several
// are a list under one line. What a helper did is opened in the panel (HelperView.tsx).

import { HelperIcon } from "@/components/icons/HelperIcon";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { FOLD, ROW, RowChevron } from "@/components/WebSteps";
import { seconds } from "@/lib/timeline";
import { cn } from "@/lib/utils";
import { ChevronRightIcon } from "lucide-react";
import { createContext, useContext, useEffect, useRef, useState } from "react";
import { askedWords, groupWords, nowWords, stateOfAsked } from "./helpers";
import { HelperStateIcon } from "./HelperStateIcon";
import { ended, isReady, runs } from "./running";
import { ToolLine, What } from "./Steps";
import type { PlacedHelper, ToolItem } from "./types";
import { useNow } from "./use-now";
import { helperCount } from "./words";

/** `still`: nothing is heard of pi just now. `open`: shows what one did, also one of a workflow; null: that can't be asked. */
export interface Helping { session: string; byCall: ReadonlyMap<string, PlacedHelper>; still: boolean; open: ((id: string, helper?: string) => void) | null }
export const HelpersContext = createContext<Helping | null>(null);
/** Whether pi's package has helpers. Apart from the others, as this one never changes. */
export const HasHelpersContext = createContext(false);

/** What was open stays for a moment once all are done, as a command's output does. */
export const CLOSES_MS = 1500;

export function HelperSteps({ items, fresh }: { items: readonly ToolItem[]; fresh: boolean }) {
  const helping = useContext(HelpersContext);
  const all = items.map((item) => ({ item, h: helping?.byCall.get(item.id) }));
  if (all.length > 1) return <Group all={all} helping={helping} />;
  const { item, h } = all[0]!;
  return h && helping ? <div data-lives={(runs(h) && !helping.still) || undefined}><Single h={h} waits={item.state === "running"} helping={helping} /></div> : <ToolLine item={item} fresh={fresh} asks="agent" />;
}

/** How far it is. It counts on by itself between two messages. */
function Count({ h, still, className }: { h: PlacedHelper; still: boolean; className?: string }) {
  return <span className={cn("shrink-0 text-13 tabular-nums", className)}>{h.state === "running" && !still ? <Counts h={h} /> : h.state === "running" ? helperCount(h, h.ms) : <Over h={h} />}</span>;
}
const Counts = ({ h }: { h: PlacedHelper }) => helperCount(h, useNow(1000) - h.began);
/** Once it's over: like the time of a command. On a phone what it was asked needs the room more than its steps. */
const Over = ({ h }: { h: PlacedHelper }) => (h.ms || h.steps ? <>{h.steps > 0 && <span className="max-sm:hidden">{h.steps === 1 ? "1 step" : `${h.steps} steps`}, </span>}{seconds(h.ms)}{h.speed && <span className="max-sm:hidden">, {h.speed} tok/s</span>}{isReady(h) && ", ready for messages"}</> : null);
/** What thinks in it. Where there is little room, only the model's name gets shorter: how much it thinks can always be read. */
export const Mind = ({ h, className }: { h: Pick<PlacedHelper, "model" | "level">; className?: string }) => (h.model ? (
  <span className={cn("flex min-w-[7em] whitespace-pre max-sm:hidden text-13 text-muted-foreground", className)}><span className="truncate">{h.model}</span>{h.level && <span className="shrink-0"> ({h.level})</span>}</span>
) : null);

/** "Reading: src/auth/login.ts" */
function Now({ h }: { h: PlacedHelper }) {
  const { verb, what } = nowWords(h);
  return (
    <>
      <span className="shrink-0">{what ? `${verb}:` : verb}</span>
      {what && h.now && <What item={{ kind: "tool", id: "", at: 0, state: "running", tool: h.now.tool, what }} />}
    </>
  );
}

function Single({ h, waits, helping: { still, open } }: { h: PlacedHelper; waits: boolean; helping: Helping }) {
  const live = runs(h);
  // The line below takes its room away slowly once it's over; one that was over already never had it.
  const [was, setWas] = useState(live);
  if (live && !was) setWas(true);
  return (
    <button type="button" disabled={!open} onClick={() => open?.(h.id)} title={h.task} className={cn(ROW, "w-fit flex-col !items-stretch !gap-0 rounded-sm outline-none focus-visible:ring-2 focus-visible:ring-ring/50")}>
      <span className="flex min-w-0 items-center gap-1.5">
        {live ? <HelperIcon on={h.state === "running"} className="size-3.5 shrink-0" /> : <HelperStateIcon h={h} plain className="size-3.5" />}
        <span className="flex min-w-0 items-baseline gap-1.5">
          <span className={cn("shrink-0", h.state === "running" && waits && "shimmer-text")}>{askedWords(h.state, h.name, waits)}:</span>
          <span className="min-w-0 truncate">{h.task}</span>
          <Mind h={h} className="pl-1" />
          {!live && <Count h={h} still={still} className="remote-in pl-1" />}
        </span>
        {open && <ChevronRightIcon className="size-3.5 shrink-0" aria-hidden />}
      </span>
      {was && (
        <span className="remote-fold" data-fresh data-folds={!live || undefined} aria-hidden={!live || undefined}>
          <span className="flex min-w-0 items-center gap-1.5 pl-5 text-13 leading-l22">
            <HelperStateIcon h={h} className="size-3.5" />
            <Now h={h} />
            {h.state === "running" && <Count h={h} still={still} className="pl-1" />}
          </span>
        </span>
      )}
    </button>
  );
}

type Asked = { item: ToolItem; h: PlacedHelper | undefined };
function Group({ all, helping }: { all: readonly Asked[]; helping: Helping | null }) {
  const states = all.map(({ item, h }) => stateOfAsked(item, h));
  const live = states.some((state) => runs({ state })), waits = all.some(({ item }) => item.state === "running");
  const [open, setOpen] = useState(live);
  const touched = useRef(false);
  useEffect(() => {
    if (touched.current || live === open) return;
    const t = setTimeout(() => setOpen(live), live ? 0 : CLOSES_MS);
    return () => clearTimeout(t);
  }, [live]); // eslint-disable-line react-hooks/exhaustive-deps
  const over = ended(states.map((state) => ({ state }))).filter((e) => live || !e.words.endsWith("finished"));
  return (
    <Collapsible open={open} onOpenChange={(o) => ((touched.current = true), setOpen(o))} data-lives={(live && !helping?.still && all.some(({ h }) => h && runs(h))) || undefined} className="not-prose min-w-0">
      <CollapsibleTrigger className={ROW}>
        <HelperIcon on={states.includes("running")} className="size-3.5 shrink-0" />
        <span className="min-w-0 truncate">
          <span className={live && waits ? "shimmer-text" : undefined}>{groupWords(states, waits)}</span>
          {over.map(({ words, bad }) => <span key={bad ? "bad" : words.replace(/\d+ /, "")} className="tabular-nums">, <span className={bad ? "text-destructive" : undefined}>{words}</span></span>)}
        </span>
        <RowChevron />
      </CollapsibleTrigger>
      <CollapsibleContent className={FOLD}>
        <ul className="my-1 ml-[6px] border-l-2 border-border pl-2.5">
          {all.map(({ item, h }) => <li key={item.id}><One item={item} h={h} helping={helping} /></li>)}
        </ul>
      </CollapsibleContent>
    </Collapsible>
  );
}

/** One of several: its task, and below what it does while it works. */
function One({ item, h, helping }: Asked & { helping: Helping | null }) {
  const open = h && helping?.open;
  return <HelperLine h={h} state={stateOfAsked(item, h)} task={item.what} still={helping?.still ?? true} onOpen={open ? () => open(h.id) : null} />;
}

/** `state`, `task`: of one that isn't known (any more). `error`: why it failed. */
export function HelperLine({ h, state = h?.state ?? "done", task, error, before, still, onOpen }: { h: PlacedHelper | undefined; state?: PlacedHelper["state"]; task?: string; error?: string; before?: React.ReactNode; still: boolean; onOpen: (() => void) | null }) {
  const live = runs({ state });
  return (
    <button type="button" disabled={!onOpen} onClick={onOpen ?? undefined} title={h?.task ?? task} className="group/row flex w-full min-w-0 items-start gap-2 rounded-lg px-1.5 py-1 text-left text-14 leading-5 text-muted-foreground transition-colors outline-none enabled:hover:bg-muted/60 enabled:hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50">
      <HelperStateIcon h={h ?? { state }} still={still} className="mt-[3px] size-3.5" />
      <span className="min-w-0 flex-1">
        <span className="flex min-w-0 items-baseline gap-1.5">
          {before}
          <span className={cn("min-w-0 truncate", live && "text-foreground")}>{h?.name && `${h.name}: `}{h?.task ?? task}</span>
          {h && <Mind h={h} className="pl-1" />}
          {h && !live && <Count h={h} still={still} className="remote-in pl-1" />}
        </span>
        {h && live && (
          <span className="flex min-w-0 items-baseline gap-1.5 text-13 leading-l18">
            <Now h={h} />
            {h.state === "running" && <Count h={h} still={still} className="pl-1" />}
          </span>
        )}
        {state === "failed" && error && <span className="block truncate text-13 leading-l18">{error}</span>}
      </span>
    </button>
  );
}
