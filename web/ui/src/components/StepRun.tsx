// Steps that follow each other in a reply. A few are just their rows. Many are kept low, like a thought: while they come, a small box
// follows the newest one, and a click on the line above it ("12 searches, 6 pages"), or on a step in it, makes it tall. When the
// reply goes on, it folds into that line, unless it was made tall.

import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import type { Step } from "@/lib/api";
import { foldSummary } from "@/lib/timeline";
import { boxLooks, useFollowEnd } from "@/lib/use-follow-end";
import { useLiveFold } from "@/lib/use-live-fold";
import { cn } from "@/lib/utils";
import { useRef, type ReactNode } from "react";
import { CAP, FOLD, ROW, RowChevron, SummaryLine } from "./WebSteps";

/** More than this many rows are a long run: about what the small box holds. */
export const FEW_STEPS = 5;

/** `grows`: nothing came after it yet. */
export function StepRun({ steps, grows, children }: { steps: Step[]; grows: boolean; children: ReactNode }) {
  const long = steps.length > FEW_STEPS;
  const box = useRef<HTMLDivElement>(null);
  const heightBefore = useRef<number | null>(null);
  const fold = useLiveFold(grows, { beforeSwitch: () => (heightBefore.current = box.current?.offsetHeight ?? null) });
  const boxed = long && fold.boxed;
  const { onScroll, letGo } = useFollowEnd({ box, heightBefore, boxed, grows, tall: fold.tall, content: steps.map((s) => s.id + s.status).join() });
  const short = boxed && grows && !fold.tall;
  // (The same elements for few and many, so that nothing starts anew when one more comes.)
  return (
    <Collapsible className="min-w-0" open={!long || fold.isOpen} onOpenChange={fold.onOpenChange}>
      {long && (
        <CollapsibleTrigger className={ROW} aria-expanded={fold.expanded}>
          <SummaryLine parts={foldSummary({ thought: false, thinkingMs: null, steps })} />
          <RowChevron open={fold.expanded} />
        </CollapsibleTrigger>
      )}
      <CollapsibleContent className={FOLD}>
        <div className={cn(long && "pt-1 pb-1", long && !boxed && CAP)}>
          <div
            ref={box}
            onScroll={boxed ? onScroll : undefined}
            // A step can't be read in the small box: opening one, or going to it with the keyboard, makes the box tall and leaves it where it is.
            onClickCapture={short ? () => (letGo(), fold.onOpenChange(true)) : undefined}
            onFocusCapture={short ? (e) => e.target.matches(":focus-visible") && (letGo(), fold.onOpenChange(true)) : undefined}
            className={cn("step-run flex min-w-0 flex-col gap-3 border-l-2", long ? "ml-[7px] border-border pl-4" : "-ml-0.5 border-transparent", boxed && boxLooks(grows, fold.tall))}
          >
            {children}
          </div>
        </div>
      </CollapsibleContent>
    </Collapsible>
  );
}
