// The pieces that a workflow's tree is drawn with, in the conversation (FlowSteps.tsx) and in the panel (FlowTree.tsx).

import { FlowIcon, StepByStepIcon, TogetherIcon } from "@/components/icons/FlowIcon";
import { HourglassIcon } from "@/components/icons/HourglassIcon";
import { cn } from "@/lib/utils";
import { CheckIcon, CircleStopIcon, TriangleAlertIcon } from "lucide-react";
import { badOf, branchWords, type Twig, wrongOf } from "./flow";
import { runs } from "./running";
import type { Helper } from "./types";

/** How something is that helpers work on. While it runs it's drawn as `works`. */
function Mark({ state, still, works, className }: { state: Helper["state"]; still: boolean; works: React.ReactNode; className?: string }) {
  const icon = () => {
    switch (state) {
      case "waiting": return <HourglassIcon className={cn(className, still && "remote-still")} />;
      case "done": return <CheckIcon className={className} aria-hidden />;
      case "stopped": return <CircleStopIcon className={className} aria-hidden />;
      case "failed": return <TriangleAlertIcon className={cn(className, "text-destructive")} aria-hidden />;
      default: return works;
    }
  };
  return <span key={state} className="remote-turns shrink-0">{icon()}</span>;
}

/** A workflow in the lists. */
export const FlowStateIcon = ({ state, still, className }: { state: Helper["state"]; still: boolean; className?: string }) => (
  <Mark state={state} still={still} className={className} works={<FlowIcon on={state === "running" && !still} className={className} />} />
);

/** A branch: a group says how its parts go, the others how they are. */
export function BranchIcon({ t: { n }, still, className }: { t: Twig; still: boolean; className?: string }) {
  const on = n.state === "running" && !still;
  if (n.kind === "parallel") return <TogetherIcon on={on} className={cn("shrink-0", className)} />;
  if (n.kind === "pipeline") return <StepByStepIcon on={on} className={cn("shrink-0", className)} />;
  return <Mark state={n.state} still={still} className={className} works={<span className={cn("flow-dot", className)} data-on={on || undefined} />} />;
}

/** Longer ones only say it. */
const PIPS = 8;
/** How far a branch is: in words, and of an item in a pipeline as a row of steps. */
export function BranchCount({ t, className }: { t: Twig; className?: string }) {
  const { step, of, n } = t, wrong = wrongOf(t), bad = badOf(t);
  if (wrong) return <span className={cn("min-w-16 shrink-[99] truncate text-destructive", className)}>{wrong}</span>;
  const failed = bad > 0 && n.state !== "failed" && <span className="text-destructive">{bad} failed</span>;
  if (n.kind === "item" && step && of) {
    if (n.state === "done") return failed ? <span className={cn("shrink-0 tabular-nums", className)}>{failed}</span> : null;
    return (
      <span className={cn("flex shrink-0 items-center gap-1.5 tabular-nums", className)}>
        {of <= PIPS && <span className="flow-pips" aria-hidden>{Array.from({ length: of }, (_, i) => <i key={i} data-is={i + 1 < step ? "over" : i + 1 === step ? (runs(n) ? "now" : n.state) : undefined} />)}</span>}
        <span><span className="sr-only">Step </span>{step} of {of}</span>
      </span>
    );
  }
  const words = branchWords(t);
  return words || failed ? <span className={cn("shrink-0 tabular-nums", className)}>{words}{words && failed && ", "}{failed}</span> : null;
}

/** Which step of its item something belongs to. */
export const StepNumber = ({ t }: { t: Twig }) => (t.step && t.n.kind !== "item" ? <span className="flow-number"><span className="sr-only">Step </span>{t.step}</span> : null);
