// A scheduled job in the panel beside the session: when it runs, how it went the last time, and how to get rid of it. While it runs,
// it opens what its helper does.

import { ClockIcon } from "@/components/icons/ClockIcon";
import { cn } from "@/lib/utils";
import { CheckIcon } from "lucide-react";
import { remote } from "./calls";
import { Twice } from "./Twice";
import type { PlacedHelper, PlacedJob } from "./types";
import { helperWords, jobWords, lastWords, runsOf } from "./words";

/** A number stays with its unit where a line breaks. */
const held = (words: string) => words.replace(/(\d) (?=(?:s|min|h|days?)\b)/g, "$1\u00a0");

/** `h`: the helper that is at work on it. */
export function JobRow({ id, j, h, now, off, onOpen }: { id: string; j: PlacedJob; h: PlacedHelper | null; now: number; off: boolean; onOpen: (helper: string) => void }) {
  const over = j.state === "over", on = j.state === "running", last = lastWords(j, now), bad = j.last?.end === "failed";
  const what = (
    <>
      <span key={j.state} className="remote-turns shrink-0">{over ? <CheckIcon className="size-4" aria-hidden /> : <ClockIcon on={on && !off} className="size-4" />}</span>
      <span className="min-w-0 flex-1">
        <span className={cn("block truncate text-[14px] leading-5", !over && "text-foreground")}>{j.name}</span>
        <span className={cn("block text-[13px] leading-[18px] tabular-nums", h ? "truncate" : "break-words")}>{h ? helperWords(h, now) : held(jobWords(j, now))}</span>
        <span className="line-clamp-2 text-[13px] leading-[18px] text-pretty break-words tabular-nums">
          {runsOf(j)}{last && <>, <span className={bad ? "text-destructive" : undefined}>{held(last)}</span></>}{last && j.last!.line && `: ${j.last!.line}`}
        </span>
      </span>
    </>
  );
  const ROW = "flex min-w-0 flex-1 items-center gap-3 rounded-lg py-2 pl-2.5 text-left text-muted-foreground";
  return (
    <div className="flex items-center gap-1 rounded-lg pr-1 transition-colors has-[>button:first-child:hover]:bg-muted/60">
      {h ? <button type="button" onClick={() => onOpen(h.id)} title={h.task} className={cn(ROW, "outline-none focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:ring-inset")}>{what}</button>
        : <div className={ROW} title={j.last?.line || undefined}>{what}</div>}
      <Twice word="Remove" off={off} does={() => remote.removeJob(id, j.id)} />
    </div>
  );
}
