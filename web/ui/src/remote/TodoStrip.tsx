// The to-do list that pi keeps, on top of the reply box and of what runs in the background (Strip.tsx): one line that says what pi is
// at, and unfolds to all of it. When everything is done, it goes a moment later.

import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { FOLD, RowChevron } from "@/components/WebSteps";
import { cn } from "@/lib/utils";
import { CircleAlertIcon, CircleCheckIcon, CircleIcon, CirclePauseIcon, LoaderCircleIcon } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { LINE } from "./strip-line";
import type { Todo } from "./types";
import { useLeaving } from "./use-leaving";

/** `still`: neither pi nor a subagent works, or that can't be seen. `paused`: it's known that they don't. */
export function TodoStrip({ list, still, paused = false }: { list: readonly Todo[]; still: boolean; paused?: boolean }) {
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
  return <TodoBox list={last.current} still={still} paused={paused} open={open} onOpen={setOpen} leaves={!open && folds(known[0]!)} />;
}

export function TodoBox({ list, still, paused = false, open, onOpen, leaves }: { list: readonly Todo[]; still: boolean; paused?: boolean; open: boolean; onOpen: (open: boolean) => void; leaves?: boolean }) {
  const done = list.filter((t) => t.state === "done").length;
  const at = list.find((t) => t.state === "now") ?? list.find((t) => t.state === "blocked") ?? list.find((t) => t.state === "open");
  const stuck = at?.state === "blocked" ? at : null;
  return (
    <div className="remote-fold" data-fresh data-folds={leaves || undefined} data-still={still || undefined}>
      <div>
        <section aria-label="To-do list" className="remote-strip mx-6 overflow-hidden rounded-t-2xl border border-b-0 bg-muted/50 text-13 text-muted-foreground">
          <Collapsible open={open} onOpenChange={onOpen}>
            <CollapsibleTrigger className={LINE}>
              {stuck ? <CircleAlertIcon className="remote-turns size-4 shrink-0 text-(--wg-warn)" aria-hidden /> : at ? <Ring share={done / list.length} /> : <CircleCheckIcon className="remote-turns size-4 shrink-0" aria-hidden />}
              <span className="shrink-0 text-foreground">{done} of {list.length}</span>
              <span className={cn("min-w-0 flex-1 truncate transition-opacity", open && "opacity-0")}>{stuck ? (stuck.why ?? stuck.text) : at ? wordsOf(at, paused) : "All done"}</span>
              <RowChevron />
            </CollapsibleTrigger>
            <CollapsibleContent className={FOLD}>
              <ul className="thin-scroll max-h-[45dvh] overflow-y-auto overscroll-contain border-t px-3.5 py-1.5 text-14 leading-5">
                {list.map((t, i) => <Row key={i} t={t} paused={paused} />)}
              </ul>
            </CollapsibleContent>
          </Collapsible>
        </section>
      </div>
    </div>
  );
}

/** What pi is doing ("Running the tests") is only said while it does it. */
const wordsOf = (t: Todo, paused: boolean) => (t.state === "now" && !paused ? (t.now ?? t.text) : t.text);

function Row({ t, paused }: { t: Todo; paused: boolean }) {
  const cls = "mt-0.5 size-4 shrink-0";
  const now = () => (paused ? <CirclePauseIcon className={cn(cls, "remote-turns text-ring")} aria-hidden /> : <LoaderCircleIcon className={cn(cls, "animate-spin text-ring motion-reduce:animate-none")} aria-hidden />);
  return (
    <li className={cn("flex gap-2.5 py-1", (t.state === "now" || t.state === "blocked") && "text-foreground")}>
      {t.state === "done" ? <CircleCheckIcon className={cn(cls, "remote-turns")} aria-hidden /> : t.state === "now" ? now() : t.state === "blocked" ? <CircleAlertIcon className={cn(cls, "remote-turns text-(--wg-warn)")} aria-hidden /> : <CircleIcon className={cls} aria-hidden />}
      <span className={cn("min-w-0 break-words", t.state === "done" && "line-through decoration-muted-foreground/60")}>
        {wordsOf(t, paused)}
        {t.why && <span className="block text-13 text-(--wg-warn)">{t.why}</span>}
      </span>
      <span className="sr-only">{t.state === "done" ? "(done)" : t.state === "now" ? (paused ? "(paused)" : "(in progress)") : t.state === "blocked" ? "(blocked)" : "(to do)"}</span>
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
