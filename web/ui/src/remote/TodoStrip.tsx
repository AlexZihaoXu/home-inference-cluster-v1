// The to-do list that pi keeps, on top of the reply box and of what runs in the background (Strip.tsx): one line that says what pi is
// at, and unfolds to all of it. When everything is done, it goes a moment later.

import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { FOLD, RowChevron } from "@/components/WebSteps";
import { cn } from "@/lib/utils";
import { CircleCheckIcon, CircleIcon, LoaderCircleIcon } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { LINE } from "./strip-line";
import type { Todo } from "./types";
import { useLeaving } from "./use-leaving";

/** `still`: pi doesn't work, or can't be seen. */
export function TodoStrip({ list, still }: { list: readonly Todo[]; still: boolean }) {
  const over = !list.some((t) => t.state !== "done");
  // When it's cleared, what goes is what was there.
  const last = useRef(list);
  if (list.length) last.current = list;
  const known = [{ id: "todo", state: over ? "done" as const : "running" as const }];
  const { above, folds } = useLeaving(known);
  const [open, setOpen] = useState(false);
  // While it's unfolded, nothing is taken from under the reader's eyes.
  const kept = useRef(false);
  const there = above(known[0]!) || (kept.current && open);
  kept.current = there;
  useEffect(() => { if (!there) setOpen(false); }, [there]);
  if (!there) return null;
  return <TodoBox list={last.current} still={still} open={open} onOpen={setOpen} leaves={!open && folds(known[0]!)} />;
}

export function TodoBox({ list, still, open, onOpen, leaves }: { list: readonly Todo[]; still: boolean; open: boolean; onOpen: (open: boolean) => void; leaves?: boolean }) {
  const done = list.filter((t) => t.state === "done").length;
  const at = list.find((t) => t.state === "now") ?? list.find((t) => t.state === "open");
  return (
    <div className="remote-fold" data-fresh data-folds={leaves || undefined} data-still={still || undefined}>
      <div>
        <section aria-label="To-do list" className="remote-strip mx-6 overflow-hidden rounded-t-2xl border border-b-0 bg-muted/50 text-[13px] text-muted-foreground">
          <Collapsible open={open} onOpenChange={onOpen}>
            <CollapsibleTrigger className={LINE}>
              {at ? <Ring share={done / list.length} /> : <CircleCheckIcon className="remote-turns size-4 shrink-0" aria-hidden />}
              <span className="shrink-0 text-foreground">{done} of {list.length}</span>
              <span className={cn("min-w-0 flex-1 truncate transition-opacity", open && "opacity-0")}>{at ? wordsOf(at) : "All done"}</span>
              <RowChevron />
            </CollapsibleTrigger>
            <CollapsibleContent className={FOLD}>
              <ul className="thin-scroll max-h-[45dvh] overflow-y-auto overscroll-contain border-t px-3.5 py-1.5 text-[14px] leading-5">
                {list.map((t, i) => <Row key={i} t={t} />)}
              </ul>
            </CollapsibleContent>
          </Collapsible>
        </section>
      </div>
    </div>
  );
}

const wordsOf = (t: Todo) => (t.state === "now" ? (t.now ?? t.text) : t.text);

function Row({ t }: { t: Todo }) {
  const cls = "mt-0.5 size-4 shrink-0";
  return (
    <li className={cn("flex gap-2.5 py-1", t.state === "now" && "text-foreground")}>
      {t.state === "done" ? <CircleCheckIcon className={cn(cls, "remote-turns")} aria-hidden /> : t.state === "now" ? <LoaderCircleIcon className={cn(cls, "animate-spin text-ring motion-reduce:animate-none")} aria-hidden /> : <CircleIcon className={cls} aria-hidden />}
      <span className={cn("min-w-0 break-words", t.state === "done" && "line-through decoration-muted-foreground/60")}>{wordsOf(t)}</span>
      <span className="sr-only">{t.state === "done" ? "(done)" : t.state === "now" ? "(in progress)" : "(to do)"}</span>
    </li>
  );
}

const ROUND = 2 * Math.PI * 9;
/** How much of it is done. */
function Ring({ share }: { share: number }) {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2.5} className="todo-ring size-4 shrink-0 text-ring" aria-hidden>
      <circle cx="12" cy="12" r="9" opacity={0.28} />
      <circle data-done cx="12" cy="12" r="9" strokeDasharray={`${ROUND * share} ${ROUND}`} transform="rotate(-90 12 12)" />
    </svg>
  );
}
