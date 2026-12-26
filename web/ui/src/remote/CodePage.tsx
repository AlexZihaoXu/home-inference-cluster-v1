// The Code page beside the sidebar: a session, or what there is to say when none is open.

import { Face } from "@/components/Face";
import { Button } from "@/components/ui/button";
import { useApp } from "@/state";
import { FolderIcon } from "lucide-react";
import { useRef } from "react";
import { PanelButton } from "@/components/PanelButton";
import { HowToBegin } from "./HowToBegin";
import { ClockIcon } from "@/components/icons/ClockIcon";
import { HelperIcon } from "@/components/icons/HelperIcon";
import { panelTitle } from "./helpers";
import { togglePanel, usePanel } from "./panel";
import { RunsIcon } from "./Programs";
import { useRows } from "./rows";
import { SessionPage } from "./SessionPage";
import type { Row } from "./types";

export const sessionOf = (path: string) => /^\/code\/([^/]{1,64})$/.exec(path)?.[1] ?? null;

export function CodePage({ path }: { path: string }) {
  const id = sessionOf(path);
  const rows = useRows();
  const row = rows?.find((r) => r.id === id) ?? null;
  // One that went offline while it was open stays on the page; it can't be opened anew.
  const opened = useRef<string | null>(null);
  if (row?.live) opened.current = id;

  if (!rows) return null;
  if (id && opened.current === id) return <SessionPage key={id} id={id} row={row} next={rows.find((r) => r.live && r.after === id)?.id ?? null} />;
  if (id) return <NotHere row={row} />;
  if (!rows.length) return <div className="min-h-0 flex-1 overflow-y-auto"><div className="flex min-h-full items-center justify-center px-6 pt-4 pb-[12vh]"><HowToBegin /></div></div>;
  return (
    <div className="flex flex-1 flex-col items-center justify-center px-6 pb-[12vh] text-center">
      <Face mood={rows.some((r) => r.live) ? "awake" : "asleep"} className="mb-5 size-[72px]" />
      <p className="max-w-sm text-[15px] leading-6 text-pretty text-muted-foreground">
        {rows.some((r) => r.live) ? "Choose a session to follow it." : <>All your sessions are offline. Type <code className="remote-code text-foreground">/remote-control</code> in pi to share one again.</>}
      </p>
    </div>
  );
}

/** An address that can't be opened. */
function NotHere({ row }: { row: Row | null }) {
  const { navigate } = useApp();
  return (
    <div className="flex flex-1 flex-col items-center justify-center gap-3 p-6 pb-[12vh] text-center">
      <Face mood={row ? "asleep" : "sad"} className="mb-2 size-[84px]" />
      <p className="max-w-sm text-[15px] leading-6 text-pretty">
        {row ? <><span className="font-medium break-words">{row.name}</span> is offline.</> : "This session isn't on your list."}
      </p>
      {row && <p className="-mt-1 max-w-sm text-[15px] leading-6 text-pretty text-muted-foreground">It opens again once pi shares it on {row.device.name}.</p>}
      <Button className="mt-1 rounded-full" onClick={() => navigate("/code", true)}>
        All sessions
      </Button>
    </div>
  );
}

/** The session's name and where it runs, for the top bar, and what else can be opened. */
export function SessionHead({ row }: { row: Row }) {
  const panel = usePanel(row.id);
  const running = panel.running ?? row.running ?? 0;
  return (
    <>
      <div className="min-w-0 flex-1 px-2.5 md:px-2">
        <h1 className="truncate text-[15px] leading-5 font-medium" title={row.name}>{row.name}</h1>
        <p className="flex min-w-0 text-[13px] leading-[18px] text-muted-foreground" title={`${row.folder} on ${row.device.name}`}>
          <span className="min-w-0 truncate">{row.folder}</span>
          <span className="max-w-[60%] shrink-0 truncate whitespace-pre">{row.folder ? " on " : ""}{row.device.name}</span>
        </p>
      </div>
      <div className="flex shrink-0 items-center gap-1">
        <PanelButton label={panelTitle(panel)} there={row.live && (panel.commands || panel.helpers || panel.jobs || running > 0)} open={panel.open === "commands"} mark={running} icon={panel.commands ? <RunsIcon className="size-[18px] shrink-0" /> : panel.helpers ? <HelperIcon className="size-[18px] shrink-0" /> : panel.jobs ? <ClockIcon className="size-[18px] shrink-0" /> : <RunsIcon className="size-[18px] shrink-0" />} onClick={() => togglePanel(row.id, "commands")} />
        <PanelButton label="Files" there={row.live} open={panel.open === "files"} icon={<FolderIcon className="size-[18px] shrink-0" aria-hidden />} onClick={() => togglePanel(row.id, "files")} />
      </div>
    </>
  );
}
