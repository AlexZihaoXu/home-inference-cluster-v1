// The sidebar in Code: the shared sessions by computer, each with what it's doing. One that is offline is gray: it can't be
// opened, only taken off the list.

import { IconButton } from "@/components/Sidebar";
import { useSlidingTitle } from "@/components/SlidingTitle";
import { useApp } from "@/state";
import { cn } from "@/lib/utils";
import { LaptopIcon, MonitorIcon, XIcon } from "lucide-react";
import { useMemo, useRef } from "react";
import { remote } from "./calls";
import { Mark } from "./Mark";
import { RunsIcon } from "./Programs";
import { byComputer, type Computer } from "./list";
import { forget, reload, useRows, useTrouble } from "./rows";
import { SessionMenu } from "./SessionMenu";
import type { Row } from "./types";
import { useNow } from "./use-now";
import { stateOf } from "./words";

export const pageOf = (id: string) => `/code/${id}`;

export function SessionList({ path, go }: { path: string; go: (to: string) => void }) {
  const { navigate, notify } = useApp();
  const rows = useRows();
  const now = useNow();
  const computers = useMemo(() => byComputer(rows ?? []), [rows]);
  const trouble = useTrouble();
  if (!rows) return trouble && <p role="alert" className="px-2.5 pt-2 leading-5 text-pretty text-muted-foreground">{trouble}</p>;
  if (!rows.length) return <p className="px-2.5 pt-2 text-muted-foreground">No shared sessions</p>;

  /** Off the page first, then on the server. */
  const remove = (ids: string[], ask: () => Promise<unknown>) => {
    if (ids.some((id) => path === pageOf(id))) navigate("/code", true);
    forget(ids);
    ask().catch((err: Error) => {
      notify(err.message);
      void reload();
    });
  };
  return (
    <div className="animate-in duration-150 fade-in-0 motion-reduce:animate-none">
      {computers.map((c) => (
        <section key={c.id} className="mt-4 first:mt-2">
          <Heading c={c} onRemove={() => remove(c.rows.map((r) => r.id), () => remote.removeDevice(c.id))} />
          <ul>
            {c.rows.map((r) => (
              <li key={r.id}>
                {r.live ? (
                  <LiveRow row={r} now={now} active={path === pageOf(r.id)} onOpen={() => go(pageOf(r.id))} />
                ) : (
                  <OfflineRow row={r} now={now} onRemove={() => remove([r.id], () => remote.remove(r.id))} />
                )}
              </li>
            ))}
          </ul>
        </section>
      ))}
    </div>
  );
}

function Heading({ c, onRemove }: { c: Computer; onRemove: () => void }) {
  const Icon = /laptop|book|notebook/i.test(c.name) ? LaptopIcon : MonitorIcon;
  const box = useRef<HTMLDivElement>(null);
  const removable = !c.live && c.rows.length > 1;
  return (
    <div ref={box} className="flex h-7 items-center gap-2 pr-[7px] pb-0.5 pl-2.5 text-muted-foreground">
      <Icon className="size-4 shrink-0" aria-hidden />
      <div className="flex min-w-0 flex-1 items-baseline gap-2">
        <h2 className="min-w-0 flex-1 truncate" title={c.name}>{c.name}</h2>
        {c.new && <span className={cn("shrink-0 text-[13px] text-link", !removable && "mr-[8.25px]")}>New computer</span>}
      </div>
      {removable && (
        <IconButton label={`Remove all of ${c.name}`} size="sm" className="text-muted-foreground hover:text-foreground" onClick={() => fold(box.current?.closest("section"), onRemove)}>
          <XIcon className="size-4" />
        </IconButton>
      )}
    </div>
  );
}

function LiveRow({ row, now, active, onOpen }: { row: Row; now: number; active: boolean; onOpen: () => void }) {
  const { tone, words } = stateOf(row, now);
  /** What still runs says more than that pi has finished. */
  const runs = !!row.running && tone === "done";
  const { node, measure } = useSlidingTitle(row.name);
  return (
    <SessionMenu row={row}>
      <button
        type="button"
        onClick={onOpen}
        onMouseEnter={measure}
        aria-current={active ? "page" : undefined}
        title={`${row.name}\n${row.folder}`}
        className={cn("group/row flex w-full items-center gap-2.5 rounded-lg py-2 pr-[15.25px] pl-2.5 text-left transition-colors hover:bg-sidebar-hover data-[state=open]:bg-sidebar-active", active && "bg-sidebar-active hover:bg-sidebar-active")}
      >
        <span className="min-w-0 flex-1">
          <span className="flex leading-5">{node}</span>
          <span className={cn("block truncate text-[13px] leading-[18px]", active ? "text-foreground/75" : "text-muted-foreground")}>{runs ? `${row.running} running in the background` : words}</span>
        </span>
        {!!row.running && (
          <span className="remote-in shrink-0 text-muted-foreground" title={`${row.running} running in the background`}>
            <RunsIcon on={runs} className={cn("size-3.5", runs && "text-ring")} />
            {!runs && <span className="sr-only">{row.running} running in the background</span>}
          </span>
        )}
        {!runs && <Mark tone={tone} />}
      </button>
    </SessionMenu>
  );
}

function OfflineRow({ row, now, onRemove }: { row: Row; now: number; onRemove: () => void }) {
  const box = useRef<HTMLDivElement>(null);
  const away = () => fold(box.current, onRemove);
  return (
    <SessionMenu row={row} onRemove={away}>
      <div ref={box} className="flex items-center gap-2.5 rounded-lg py-2 pr-[7px] pl-2.5 transition-colors data-[state=open]:bg-sidebar-hover" title={`${row.name}\n${row.folder}`}>
        <span className="min-w-0 flex-1 cursor-default text-muted-foreground">
          <span className="block truncate leading-5 opacity-85">{row.name}</span>
          <span className="block truncate text-[13px] leading-[18px] opacity-85">{stateOf(row, now).words}</span>
        </span>
        <IconButton label="Remove from the list" size="sm" className="text-muted-foreground hover:text-foreground" onClick={away}>
          <XIcon className="size-4" />
        </IconButton>
      </div>
    </SessionMenu>
  );
}

/** Folds something away, and then takes it off the page. */
function fold(el: HTMLElement | null | undefined, then: () => void) {
  if (!el || matchMedia("(prefers-reduced-motion: reduce)").matches) return then();
  const style = getComputedStyle(el);
  el.style.overflow = "hidden";
  const now = { height: `${el.offsetHeight}px`, opacity: 1, paddingBlock: style.paddingBlock, marginTop: style.marginTop };
  el.animate([now, { height: "0px", opacity: 0, paddingBlock: "0px", marginTop: "0px" }], { duration: 180, easing: "cubic-bezier(0.33, 1, 0.68, 1)", fill: "forwards" }).onfinish = then;
}
