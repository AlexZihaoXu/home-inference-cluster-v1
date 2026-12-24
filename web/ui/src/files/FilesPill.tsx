// "Files 3" above the message box: the chat's files. One file opens at once; several show a list, as a menu
// on a desktop and a sheet from the bottom on a phone.

import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { ScrollFade } from "@/components/ScrollFade";
import { Sheet, SheetContent, SheetDescription, SheetTitle } from "@/components/ui/sheet";
import type { FileInfo } from "@/lib/api";
import { useIsMobile } from "@/hooks/use-mobile";
import { cn } from "@/lib/utils";
import { LayersIcon } from "lucide-react";
import { useState } from "react";
import { FileTile } from "./FileIcon";
import { aboutUpload, linesLabel, type Target, under } from "./model";

export function FilesPill({ files, shown, toggle, list, onList }: { files: readonly FileInfo[]; shown: Target | null; toggle: (t: Target) => void; /** The phone's sheet is open. */ list: boolean; onList: (open: boolean) => void }) {
  const mobile = useIsMobile();
  // Fades in when the chat gets its first file, not when a chat with files opens.
  const [appears, setAppears] = useState(files.length === 0);
  if (!files.some((f) => f.upload?.way !== "picture")) return null; // pictures alone are in the messages
  const label = <><LayersIcon className="size-4" aria-hidden /><span>Files <span className="text-muted-foreground">{files.length}</span></span></>;
  const pill = { type: "button" as const, className: cn("file-pill", appears && "file-in"), onAnimationEnd: () => setAppears(false) };
  const one = files.length === 1 ? files[0]! : null;
  if (one) {
    const open = shown?.path === one.path;
    return <button {...pill} aria-pressed={open} data-on={open || undefined} title={one.path} onClick={() => toggle(open ? shown! : { path: one.path, id: null })}>{label}</button>;
  }
  if (!mobile) {
    return (
      <DropdownMenu>
        <DropdownMenuTrigger asChild><button {...pill}>{label}</button></DropdownMenuTrigger>
        <DropdownMenuContent side="top" align="start" sideOffset={8} className="w-[min(340px,calc(100vw-2rem))] overflow-hidden rounded-2xl p-0" onCloseAutoFocus={(e) => e.preventDefault()}>
          <ScrollFade from="from-popover" className="max-h-[min(50vh,420px)] p-1.5">
            <div>
              {files.map((f) => (
                <DropdownMenuItem key={f.path} className="cursor-pointer gap-3 rounded-[10px] px-2 py-1.5" onSelect={() => shown?.path !== f.path && toggle({ path: f.path, id: null })}>
                  <Row f={f} on={shown?.path === f.path} />
                </DropdownMenuItem>
              ))}
            </div>
          </ScrollFade>
        </DropdownMenuContent>
      </DropdownMenu>
    );
  }
  return (
    <>
      <button {...pill} aria-haspopup="dialog" aria-expanded={list} onClick={() => onList(true)}>{label}</button>
      <Sheet open={list} onOpenChange={onList}>
        <SheetContent
          side="bottom"
          className="gap-0 rounded-t-3xl border-t-0 bg-popover pb-[max(0.75rem,env(safe-area-inset-bottom))] outline-none data-[state=closed]:duration-200 data-[state=open]:duration-250 motion-reduce:animate-none dark:border-t [&>button.absolute]:hidden"
          onOpenAutoFocus={(e) => {
            e.preventDefault();
            (e.currentTarget as HTMLElement).focus();
          }}
        >
          <span className="mx-auto mt-2.5 h-1 w-9 rounded-full bg-border" aria-hidden />
          <SheetTitle className="px-5 pt-3 pb-1.5 text-[17px]">Files</SheetTitle>
          <SheetDescription className="sr-only">The files of this chat.</SheetDescription>
          <ScrollFade from="from-popover" className="max-h-[60dvh] px-2.5 py-1">
            <ul>
              {files.map((f) => (
                <li key={f.path}>
                  <button type="button" className="flex min-h-[60px] w-full items-center gap-3 rounded-2xl px-2.5 py-2 text-left outline-none active:bg-accent focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset" onClick={() => toggle({ path: f.path, id: null })}>
                    <Row f={f} on={false} big />
                  </button>
                </li>
              ))}
            </ul>
          </ScrollFade>
        </SheetContent>
      </Sheet>
    </>
  );
}

function Row({ f, on, big }: { f: FileInfo; on: boolean; big?: boolean }) {
  return (
    <>
      <FileTile path={f.path} upload={f.upload} small={!big} />
      <span className="min-w-0 flex-1">
        <span className={cn("block truncate", big ? "text-[15px]" : "text-[14px]", "leading-5", on && "font-medium")}>{f.title || f.path}</span>
        <span className="block truncate text-[13px] leading-[18px] text-muted-foreground">
          {f.upload ? aboutUpload(f) : `${under(f.path, f.title)}, ${linesLabel(f.lines)}${f.versions && f.v > 1 ? `, version ${f.v}` : ""}`}
        </span>
      </span>
      {on && <span className="mr-1 size-1.5 shrink-0 rounded-full bg-primary" aria-label="Open" />}
    </>
  );
}
