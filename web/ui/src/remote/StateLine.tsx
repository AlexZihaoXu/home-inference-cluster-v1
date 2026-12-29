// The line above the reply box: what pi is doing, with which model, how the server is doing that answers it, and how full its context is.
// Signs more than words, on a phone with the least there can be; a click or tap on it says all of it in words.

import { useCallback, useEffect, useLayoutEffect, useRef } from "react";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Mark } from "./Mark";
import { ServerLoad } from "./ServerLoad";
import { runs } from "./running";
import type { Live } from "./session";
import { useNow } from "./use-now";
import { ago, size, slotWords, stateOf } from "./words";

const int = (n: number) => n.toLocaleString("en-US");
/** Steps in which what the server does gets shorter (remote.css); then the model's name does, as long as so much of it (px) can be read, then that's gone, and at last the server is. */
const SHORT = 3, NO_NAME = 4, NO_SERVER = 5, NAME_LEAST = 48;
/** From so much of the context on it's yellow, and red. */
const MUCH = 0.75, NEARLY_ALL = 0.9;

export function StateLine({ live, broken }: { live: Live; broken: boolean }) {
  const now = useNow();
  const line = useRef<HTMLDivElement>(null);
  const { tone, words } = stateOf(live, now);
  const when = live.since ? ` ${ago(live.since, now)}` : "", timed = when !== "" && words.endsWith(when);
  const { used, size: most } = live.context ?? { used: null, size: null };
  const full = used !== null && most ? Math.min(1, used / most) : null;
  const model = [live.model, live.level && live.level !== "off" ? live.level : null].filter(Boolean).join(", ");
  const server = broken ? null : live.server;
  // The numbers are the whole server's: while nothing of this session is at work, they come from someone else's.
  const uses = live.state === "working" || !!live.helpers?.some(runs);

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

  const { slots = null, requests = null, watts = null, temp = null, speed = null } = server?.state === "ready" ? server : {};
  const facts: [string, string][] = [];
  const say = (name: string, what: string | null | false | undefined) => { if (what) facts.push([name, what]); };
  say("State", !broken && words);
  say("Model", live.model);
  say("Thinking", live.model && live.level);
  say("Context", used !== null && (most ? `${int(used)} of ${int(most)} tokens` : `${int(used)} tokens`));
  say("Server", server?.state === "offline" ? "offline" : server?.state === "starting" && "starting");
  say("Slots", slots !== null && requests !== null && slotWords(slots, requests, server?.waiting ?? 0).replace("slots in use", "in use"));
  say("Speed", uses && speed !== null && `${Math.round(speed)} tok/s`);
  say("Power", watts !== null && `${Math.round(watts)} W`);
  say("Temperature", temp !== null && `${Math.round(temp)}°C`);

  return (
    <Popover>
      <div ref={line} className="relative flex h-5 min-w-0 items-center gap-4 px-2 text-13 text-muted-foreground max-sm:gap-3">
        <span role="status" className="flex shrink-0 items-center gap-2">
          <Mark tone={broken ? "off" : tone} />
          <span className={!broken && tone === "turn" ? "text-foreground" : undefined}>{broken ? "Reconnecting…" : timed ? <>{words.slice(0, -when.length)}<span className="max-sm:hidden">{when}</span></> : words}</span>
        </span>
        {model && <span data-model className="min-w-0 truncate max-sm:hidden">{model}</span>}
        <span className="ml-auto flex shrink-0 items-center gap-4 max-sm:gap-3">
          {server && (uses || server.state !== "ready") && <ServerLoad server={server} />}
          {used !== null && (
            <span data-full={full === null || full < MUCH ? undefined : full < NEARLY_ALL ? "much" : "nearly"} className="remote-context">
              {full !== null && <Ring part={full} />}
              {full !== null ? `${Math.round(full * 100)}%` : size(used)}
            </span>
          )}
        </span>
        {/* Over the whole line, and somewhat more, for a finger. */}
        {!broken && <PopoverTrigger aria-label="Details in words" className="remote-details" />}
      </div>
      <PopoverContent side="top" align="end" className="w-[min(20rem,calc(100vw-2rem))] p-3.5" aria-label="Details">
        <dl className="remote-facts">
          {facts.map(([name, what]) => <div key={name}><dt>{name}</dt><dd>{what}</dd></div>)}
        </dl>
      </PopoverContent>
    </Popover>
  );
}

/** A ring that fills up. */
const Ring = ({ part }: { part: number }) => (
  <svg viewBox="0 0 16 16" className="remote-ring" aria-hidden>
    <circle cx="8" cy="8" r="6" />
    {part > 0 && <circle cx="8" cy="8" r="6" pathLength={100} strokeDasharray={`${part * 100} 100`} />}
  </svg>
);
