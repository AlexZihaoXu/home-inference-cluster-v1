// The line above the reply box: what pi is doing, with which model, how the server is doing that answers it, and how full its context is.

import { useCallback, useEffect, useLayoutEffect, useRef } from "react";
import { Mark } from "./Mark";
import { ServerLoad } from "./ServerLoad";
import type { Live } from "./session";
import { useNow } from "./use-now";
import { size, stateOf } from "./words";

const int = (n: number) => n.toLocaleString("en-US");
/** Steps in which what the server does gets shorter (remote.css); then the model's name does, as long as so much of it (px) can be read, then that's gone, and at last the server is. */
const SHORT = 5, NO_NAME = 6, NO_SERVER = 7, NAME_LEAST = 28;
/** From so much of the context on it's yellow, and red. */
const MUCH = 0.75, NEARLY_ALL = 0.9;

export function StateLine({ live, broken }: { live: Live; broken: boolean }) {
  const now = useNow();
  const line = useRef<HTMLDivElement>(null);
  const { tone, words } = stateOf(live, now);
  const { used, size: most } = live.context ?? { used: null, size: null };
  const full = used !== null && most ? Math.min(1, used / most) : null;
  const model = [live.model, live.level && live.level !== "off" ? live.level : null].filter(Boolean).join(", ");
  const server = broken ? null : live.server;

  const fit = useCallback(() => {
    const el = line.current;
    if (!el) return;
    if (!el.querySelector(".remote-server")) {
      delete el.dataset.fit; // else the name could stay hidden
      return;
    }
    const name = el.querySelector("[data-model]");
    for (let n = 0; n <= NO_SERVER; n++) {
      el.dataset.fit = String(n);
      const named = !name || n >= NO_NAME || name.scrollWidth <= name.clientWidth || (n === SHORT && name.clientWidth >= NAME_LEAST);
      if (named && el.scrollWidth <= el.clientWidth) return;
    }
  }, []);
  useLayoutEffect(fit);
  useEffect(() => {
    const seen = new ResizeObserver(fit);
    seen.observe(line.current!);
    return () => seen.disconnect();
  }, [fit]);

  return (
    <div ref={line} className="flex h-5 min-w-0 items-center gap-4 px-2 text-[13px] text-muted-foreground max-sm:gap-3">
      <span role="status" className="flex shrink-0 items-center gap-2">
        <Mark tone={broken ? "off" : tone} />
        <span className={!broken && tone === "turn" ? "text-foreground" : undefined}>{broken ? "Reconnecting…" : words}</span>
      </span>
      {model && <span data-model className="min-w-0 truncate" title={live.level ? `Thinking level: ${live.level}` : undefined}>{model}</span>}
      {server && <ServerLoad server={server} />}
      {used !== null && (
        <span data-full={full === null || full < MUCH ? undefined : full < NEARLY_ALL ? "much" : "nearly"} className="remote-context ml-auto flex shrink-0 items-center gap-2 tabular-nums" title={most ? `${int(used)} of ${int(most)} tokens of context used` : `${int(used)} tokens of context used`}>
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
