// The page of a folder on a phone, in the way of the iPhone's Files app: a round button back and one for more, the folder's name as a large title, which becomes a small one in
// the bar when it's scrolled away, and below it what is in the folder (Items.tsx).

import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { cn } from "@/lib/utils";
import { ArrowDownIcon, ArrowUpIcon, CheckIcon, ChevronDownIcon, ChevronLeftIcon, EllipsisIcon, FolderIcon, FolderPlusIcon, LayoutGridIcon, ListIcon } from "lucide-react";
import { type ReactNode, useLayoutEffect, useRef } from "react";
import { setLook, useLook } from "./look";
import { type By, sortBy } from "./model";
import "./browser.css";

/** How far each page was scrolled, while the app is open. */
const scrolled = new Map<string, number>();
const ITEM = "min-h-[44px] cursor-pointer gap-3 rounded-xl px-3 text-15 leading-l20";

export interface FolderPageProps {
  title: string;
  /** The folders it is in, the nearest one first. */
  above?: ReadonlyArray<{ name: string; show: () => void }>;
  /** Its own, to be scrolled as far as it was. `ready`: what is in it is here. */
  place: string;
  ready: boolean;
  /** At the right end of the bar. */
  menu?: ReactNode;
  /** What was found, in place of what is in it. */
  results?: ReactNode;
  onBack: () => void;
  children: ReactNode;
}
export function FolderPage({ title, above = [], place, ready, menu, results, onBack, children }: FolderPageProps) {
  const page = useRef<HTMLDivElement>(null), area = useRef<HTMLDivElement>(null), large = useRef<HTMLDivElement>(null);
  const look = () => {
    if (!area.current || !large.current) return;
    page.current!.toggleAttribute("data-scrolled", area.current.scrollTop > large.current.offsetHeight - 14);
    page.current!.toggleAttribute("data-moved", area.current.scrollTop > 2);
  };
  useLayoutEffect(() => {
    if (ready) area.current!.scrollTop = scrolled.get(place) ?? 0;
    look();
  }, [place, ready]);
  const name = (small: boolean) => {
    const cls = small ? "folder-small" : "folder-large";
    if (!above.length) return small ? <span className={cls} aria-hidden><span>{title}</span></span> : <h2 className={cls}>{title}</h2>;
    return (
      <DropdownMenu>
        <DropdownMenuTrigger asChild><button type="button" className={cls} aria-label={`${title}, show the folders above it`}><span>{title}</span><ChevronDownIcon aria-hidden /></button></DropdownMenuTrigger>
        <DropdownMenuContent align={small ? "center" : "start"} className="max-w-[calc(100vw-32px)] min-w-56 rounded-2xl p-1.5" onCloseAutoFocus={(e) => e.preventDefault()}>
          {above.map((a, i) => <DropdownMenuItem key={i} className={ITEM} onSelect={a.show}><FolderIcon className="size-5" /><span className="min-w-0 truncate">{a.name}</span></DropdownMenuItem>)}
        </DropdownMenuContent>
      </DropdownMenu>
    );
  };
  return (
    <div ref={page} className="folder" data-found={!!results || undefined}>
      <div ref={area} className="thin-scroll folder-scroll" inert={!!results} onScroll={() => { if (ready) scrolled.set(place, area.current!.scrollTop); look(); }}>
        <div ref={large} className="folder-title">{name(false)}</div>
        {children}
      </div>
      {results && <div className="thin-scroll folder-scroll folder-found">{results}</div>}
      <header className="folder-bar">
        <button type="button" className="round" aria-label="Back" onClick={onBack}><ChevronLeftIcon aria-hidden /></button>
        <div className="folder-middle">{name(true)}</div>
        {menu ?? <span className="round-none" />}
      </header>
    </div>
  );
}

/** A part of the page. Without a title it's the only one. */
export const Part = ({ title, count, children }: { title?: string; count?: number; children: ReactNode }) => (
  <section aria-label={title} className="folder-part">
    {title && <h3>{title}{count !== undefined && <span>{count.toLocaleString("en-US")}</span>}</h3>}
    {children}
  </section>
);
export const Said = ({ late, children }: { late?: boolean; children: ReactNode }) => <p className={cn("folder-said", late && "remote-late")}>{children}</p>;
/** In place of everything else: an empty folder, or why there's nothing to see. */
export const Nothing = ({ children }: { children: ReactNode }) => <p className="folder-nothing" role="status">{children}</p>;
export const Waits = () => <p className="folder-nothing remote-late" role="status" aria-label="Loading"><span className="pending-dot" aria-hidden /></p>;

const SORTS: Record<By, string> = { name: "Name", kind: "Kind", date: "Date", size: "Size" };
/** The button for more: how things are shown, and in which order. `can`: what is known of them. */
export function ViewMenu({ can, folder }: { can: readonly By[]; /** Makes a new folder here; `off`: not now. */ folder?: { off: boolean; make: () => void } }) {
  const look = useLook();
  const by = can.includes(look.by) ? look.by : "name";
  const turned = look.turned && by === look.by;
  // What one expects goes down for times and sizes, and up for words.
  const up = (by === "name" || by === "kind") !== turned;
  const line = (on: boolean, label: string, onSelect: () => void, end: ReactNode) => (
    <DropdownMenuItem key={label} role="menuitemradio" aria-checked={on} className={ITEM} onSelect={onSelect}>
      <CheckIcon className={cn("size-[18px] !text-foreground", !on && "opacity-0")} strokeWidth={2.25} />{label}<span className="ml-auto pl-6">{end}</span>
    </DropdownMenuItem>
  );
  /** The new folder's window takes the focus itself. */
  const leads = useRef(false);
  return (
    <DropdownMenu onOpenChange={(o) => o && (leads.current = false)}>
      <DropdownMenuTrigger asChild><button type="button" className="round" aria-label="More"><EllipsisIcon aria-hidden /></button></DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="min-w-[230px] rounded-3xl p-1.5" onCloseAutoFocus={(e) => leads.current && e.preventDefault()}>
        {folder && <><DropdownMenuItem className={ITEM} disabled={folder.off} onSelect={() => { leads.current = true; folder.make(); }}><FolderPlusIcon className="size-5" />New folder</DropdownMenuItem><DropdownMenuSeparator /></>}
        {line(look.view === "icons", "Icons", () => setLook({ ...look, view: "icons" }), <LayoutGridIcon className="size-5" />)}
        {line(look.view === "list", "List", () => setLook({ ...look, view: "list" }), <ListIcon className="size-5" />)}
        <DropdownMenuSeparator />
        {can.map((b) => line(by === b, SORTS[b], () => setLook(sortBy({ ...look, by, turned }, b)), by === b && (up ? <ArrowUpIcon className="size-[18px]" aria-label="from the lowest" /> : <ArrowDownIcon className="size-[18px]" aria-label="from the highest" />)))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
