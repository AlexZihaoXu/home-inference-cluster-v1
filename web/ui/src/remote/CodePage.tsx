// The Code page beside the sidebar: a session, or what there is to say when none is open. On a phone the list is a page of
// its own (App.tsx) and this is only the session.

import { Face } from "@/components/Face";
import { Button } from "@/components/ui/button";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription,
  AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { useApp } from "@/state";
import { useRef, useState } from "react";
import { remote } from "./calls";
import { HowToBegin } from "./HowToBegin";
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
  if (id && opened.current === id) return <SessionPage key={id} id={id} row={row} />;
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

/** The session's name and where it runs, for the top bar, and the end of its sharing. */
export function SessionHead({ row }: { row: Row }) {
  const { navigate, notify } = useApp();
  const [asks, setAsks] = useState(false);
  const off = () => {
    remote.off(row.id).then(() => navigate("/code"), (err: Error) => notify(err.message));
  };
  return (
    <>
      <div className="min-w-0 flex-1 px-2.5 md:px-2">
        <h1 className="truncate text-[15px] leading-5 font-medium" title={row.name}>{row.name}</h1>
        <p className="flex min-w-0 text-[13px] leading-[18px] text-muted-foreground" title={`${row.folder} on ${row.device.name}`}>
          <span className="min-w-0 truncate">{row.folder}</span>
          <span className="max-w-[60%] shrink-0 truncate whitespace-pre">{row.folder ? " on " : ""}{row.device.name}</span>
        </p>
      </div>
      {row.live && (
        <Button variant="ghost" className="shrink-0 rounded-full px-3.5 text-muted-foreground hover:text-foreground" onClick={() => setAsks(true)}>
          Stop sharing
        </Button>
      )}
      <AlertDialog open={asks} onOpenChange={setAsks}>
        <AlertDialogContent className="rounded-2xl sm:max-w-md">
          <AlertDialogHeader>
            <AlertDialogTitle>Stop sharing this session?</AlertDialogTitle>
            <AlertDialogDescription>It goes on in pi on {row.device.name}, but can't be seen here any more. Type /remote-control there to share it again.</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel className="rounded-full">Cancel</AlertDialogCancel>
            <AlertDialogAction className="rounded-full" onClick={off}>Stop sharing</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
