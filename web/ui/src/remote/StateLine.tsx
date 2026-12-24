// The line above the reply box: what pi is doing, with which model, and how full its context is.

import { Mark } from "./Mark";
import type { Live } from "./session";
import { useNow } from "./use-now";
import { size, stateOf } from "./words";

const int = (n: number) => n.toLocaleString("en-US");

export function StateLine({ live, broken }: { live: Live; broken: boolean }) {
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
      {used !== null && (
        <span className="ml-auto flex shrink-0 items-center gap-2 tabular-nums" title={most ? `${int(used)} of ${int(most)} tokens of context used` : `${int(used)} tokens of context used`}>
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
