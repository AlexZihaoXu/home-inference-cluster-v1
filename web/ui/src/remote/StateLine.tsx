// The line above the reply box: what pi is doing, with which model, and how full its context is.

import { cn } from "@/lib/utils";
import { Mark } from "./Mark";
import { runs } from "./running";
import { RunsIcon } from "./Programs";
import type { Live } from "./session";
import { useNow } from "./use-now";
import { size, stateOf } from "./words";

const int = (n: number) => n.toLocaleString("en-US");

/** `open`, `onOpen`: of the commands in the background. */
export function StateLine({ live, broken, open, onOpen }: { live: Live; broken: boolean; open: boolean; onOpen: (open: boolean) => void }) {
  const now = useNow();
  const { tone, words } = stateOf(live, now);
  const { used, size: most } = live.context ?? { used: null, size: null };
  const full = used !== null && most ? Math.min(1, used / most) : null;
  const model = [live.model, live.level && live.level !== "off" ? live.level : null].filter(Boolean).join(", ");
  return (
    <div className="flex h-5 min-w-0 items-center gap-4 px-2 text-[13px] text-muted-foreground">
      <span role="status" className="flex shrink-0 items-center gap-2">
        <Mark tone={broken ? "off" : tone} />
        <span className={!broken && tone === "turn" ? "text-foreground" : undefined}>{broken ? "Reconnecting…" : words}</span>
      </span>
      {model && <span className="min-w-0 truncate" title={live.level ? `Thinking level: ${live.level}` : undefined}>{model}</span>}
      {!!live.programs?.length && <Background n={live.programs.filter(runs).length} ended={live.programs.length} still={broken} open={open} onOpen={onOpen} />}
      {used !== null && (
        <span className={cn("flex shrink-0 items-center gap-2 tabular-nums", !live.programs?.length && "ml-auto")} title={most ? `${int(used)} of ${int(most)} tokens of context used` : `${int(used)} tokens of context used`}>
          {full !== null && (
            <span className="remote-meter max-sm:hidden" aria-hidden>
              <i style={{ width: `${full * 100}%` }} />
            </span>
          )}
          {most ? `${size(used)} of ${size(most)}` : size(used)}
        </span>
      )}
    </div>
  );
}

/** How many commands run in the background; opens their list. */
function Background({ n, ended, still, open, onOpen }: { n: number; ended: number; still: boolean; open: boolean; onOpen: (open: boolean) => void }) {
  const words = n > 0 ? `${n} running` : `${ended} ended`;
  return (
    <button
      type="button"
      aria-expanded={open}
      aria-label={`Commands in the background: ${words}`}
      title="Commands in the background"
      onClick={() => onOpen(!open)}
      className={cn("remote-in -my-1 -mr-2 ml-auto flex h-7 shrink-0 items-center gap-1.5 rounded-full px-2.5 tabular-nums transition-colors outline-none hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50", open && "bg-accent text-foreground")}
    >
      <RunsIcon on={n > 0 && !still} className="size-3.5" />
      {n > 0 ? n : ended}
      <span className="-ml-0.5 max-sm:sr-only">{n > 0 ? "running" : "ended"}</span>
    </button>
  );
}
