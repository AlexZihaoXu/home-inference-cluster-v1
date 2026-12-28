// The column beside an open file: a search, what pi changed in this session, and the session's folder as a tree. With little room it
// has the whole panel, in turns with the file.

import { MENU_ITEM } from "@/components/ChatMenu";
import { useCopy } from "@/components/CopyCode";
import { WritingIcon } from "@/components/icons/WritingIcon";
import { Button } from "@/components/ui/button";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { ContextMenu, ContextMenuContent, ContextMenuItem, ContextMenuTrigger } from "@/components/ui/context-menu";
import { Input } from "@/components/ui/input";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { FOLD, RowChevron } from "@/components/WebSteps";
import { Changes } from "@/files/Changes";
import { FileGlyph } from "@/files/FileIcon";
import { closeMenu } from "@/files/FileMenu";
import { Tool } from "@/files/FileView";
import { fileSize, nameOf } from "@/files/model";
import { saveFrom } from "@/files/text";
import { still, useGlide } from "@/files/use-glide";
import { useStable } from "@/lib/use-stable";
import { cn } from "@/lib/utils";
import { ArrowLeftIcon, CheckIcon, ChevronRightIcon, ChevronsDownUpIcon, CopyIcon, DownloadIcon, SearchIcon, XIcon } from "lucide-react";
import { type CSSProperties, type KeyboardEvent, memo, type ReactNode, type RefObject, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { isPicture, parentOf, rawOf } from "./browse";
import { Name } from "./Name";
import { type Changed, marked, moveOf, pieces, type Row, rowsOf, typedTo } from "./finder";
import type { Folders } from "./tree";
import { asWords, type Finding } from "./use-tree";

/** Somewhere in the tree to go to, once it's there. */
export interface Seek { path: string; focus: boolean }
export interface SideProps {
  id: string;
  folder: string;
  folders: Folders;
  trouble: string | null;
  open: ReadonlySet<string>;
  /** The file that's shown, or was last. */
  file: string | null;
  /** Any file can be saved. */
  parts: boolean;
  changed: readonly Changed[];
  /** Those of them that aren't there any more, and the others. */
  deleted: ReadonlySet<string>;
  there: readonly Changed[];
  query: string;
  found: Finding;
  /** Nothing can be asked of pi just now. */
  off: boolean;
  seek: Seek | null;
  compact: boolean;
  onQuery: (q: string) => void;
  onOpen: (path: string) => void;
  onToggle: (path: string) => void;
  onReveal: (path: string) => void;
  onCloseAll: () => void;
  onSought: () => void;
  /** Leaves the panel; null: that's beside the file. */
  onClose: (() => void) | null;
}

/** By session, while the app is open: how far it was scrolled, and whether what pi changed is folded away. */
const scrolled = new Map<string, number>();
const folded = new Set<string>();
/** More than these are shown when they're asked for; on a phone the folder should still be in sight. */
const FEW = 8, FEW_COMPACT = 5;

const rowIn = (area: HTMLElement | null, path: string) => area?.querySelector<HTMLElement>(`[role=treeitem][data-path="${CSS.escape(path)}"]`) ?? null;

export function Side(p: SideProps) {
  const { compact, query, found, onOpen, onClose } = p;
  const field = useRef<HTMLInputElement>(null);
  const area = useRef<HTMLDivElement>(null);
  const [menu, setMenu] = useState<{ path: string; folder: boolean } | null>(null);
  /** The row whose menu is open. */
  const meant = useRef<HTMLElement | null>(null);
  const mean = (row: HTMLElement | null) => {
    delete meant.current?.dataset.menu;
    meant.current = row;
    if (row) row.dataset.menu = "";
  };
  const words = asWords(query);
  /** Enter was pressed for these before there was an answer. */
  const entered = useRef("");
  const enter = useStable(() => {
    entered.current = found.words === words ? "" : words;
    const first = found.hits?.[0];
    if (first && !entered.current) onOpen(first);
  });
  useEffect(() => {
    if (entered.current && entered.current === found.words) enter();
  }, [found, enter]);

  // The arrows go through all rows, whatever part they're in, and from the first one back to the search.
  const step = (e: KeyboardEvent, from: Element | null) => {
    if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
    const all = [...area.current!.querySelectorAll<HTMLElement>("[data-row]")].filter((el) => el.offsetParent);
    const to = from ? all.indexOf(from as HTMLElement) + (e.key === "ArrowDown" ? 1 : -1) : e.key === "ArrowDown" ? 0 : -2;
    e.preventDefault();
    if (to === -1) field.current?.focus({ preventScroll: true });
    else all[to]?.focus();
  };

  return (
    <div className="finder-column">
      <header className="file-head finder-head">
        {compact && onClose && <Tool label="Back" big onClick={onClose}><ArrowLeftIcon className="size-5" /></Tool>}
        <div className="finder-search">
          <SearchIcon aria-hidden />
          <Input
            ref={field} value={query} maxLength={200} placeholder="Find a file" aria-label="Find a file" autoComplete="off" autoCapitalize="off" autoCorrect="off" spellCheck={false} enterKeyHint="go"
            onChange={(e) => p.onQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing) return;
              if (e.key === "Enter" && words) enter();
              else if (e.key === "Escape" && query) {
                e.stopPropagation();
                e.nativeEvent.stopImmediatePropagation();
                p.onQuery("");
              } else step(e, null);
            }}
          />
          {query && <button type="button" aria-label="Clear" onClick={() => { p.onQuery(""); field.current?.focus({ preventScroll: true }); }}><XIcon aria-hidden /></button>}
        </div>
        {!compact && onClose && <Tool label="Close" onClick={onClose}><XIcon className="size-[18px]" /></Tool>}
      </header>
      <PathMenu path={menu?.path ?? null} session={p.parts && !p.off && !menu?.folder ? p.id : null} onClosed={() => mean(null)}>
        <div
          className="min-h-0 flex-1" ref={area}
          onKeyDown={(e) => !e.defaultPrevented && step(e, (e.target as Element).closest("[data-row]"))}
          onContextMenuCapture={(e) => {
            const row = (e.target as Element).closest<HTMLElement>("[data-path]");
            if (!row) return e.stopPropagation();
            setMenu({ path: row.dataset.path!, folder: row.hasAttribute("aria-expanded") });
            mean(row);
          }}
        >
          {words ? <Results {...p} /> : <Whole {...p} />}
        </div>
      </PathMenu>
    </div>
  );
}

/** The menu of a row: nothing can be changed from here, but its path is good to have, and a file can be saved. */
export function PathMenu({ path, session, onOpened, onClosed, children }: { path: string | null; /** Whose file it is, if it can be saved. */ session: string | null; onOpened?: () => void; onClosed: () => void; children: ReactNode }) {
  const [state, copy] = useCopy();
  const [open, setOpen] = useState(false);
  useEffect(() => {
    if (state !== "ok" || !open) return;
    const t = setTimeout(closeMenu, 600);
    return () => clearTimeout(t);
  }, [state, open]);
  return (
    <ContextMenu onOpenChange={(o) => { setOpen(o); if (o) onOpened?.(); else onClosed(); }}>
      <ContextMenuTrigger asChild>{children}</ContextMenuTrigger>
      <ContextMenuContent>
        <ContextMenuItem className={MENU_ITEM} onSelect={(e) => { e.preventDefault(); if (path !== null) copy(path); }}>
          {state === "ok" ? <CheckIcon /> : <CopyIcon />}{state === "ok" ? "Copied" : state === "fail" ? "Couldn't copy" : "Copy path"}
        </ContextMenuItem>
        {session !== null && path !== null && <ContextMenuItem className={MENU_ITEM} onSelect={() => saveFrom(rawOf(session, path, true), nameOf(path))}><DownloadIcon />Download</ContextMenuItem>}
      </ContextMenuContent>
    </ContextMenu>
  );
}

// ---- what a search finds ----

/** pi tells no more than these (remote/pi/hic-core/src/find.ts). */
export const SHOWN = 100;

function Results({ found: { hits, words, more, trouble }, off, file, onOpen }: SideProps) {
  const none = trouble ?? (off ? "pi can be searched once it's connected again." : hits && !hits.length ? "No file has this in its name. What git ignores isn't searched." : null);
  return (
    <div className="thin-scroll finder-scroll">
      <p className="sr-only" role="status">{none ?? (hits ? `${hits.length} found` : "")}</p>
      <ul>
        {hits?.map((path) => (
          <li key={path}>
            <Line path={path} on={path === file} onClick={() => onOpen(path)} name={pieces(nameOf(path), words).map((p, i) => (p.hit ? <b key={i}>{p.text}</b> : p.text))} />
          </li>
        ))}
      </ul>
      {hits?.length ? more && <p className="finder-said">{hits.length < SHOWN ? "This folder is large, so not all of it was searched." : `Only the first ${SHOWN} are shown.`}</p>
        : none ? <p className="finder-said remote-in" aria-hidden>{none}</p>
        : <p className="finder-said remote-late"><span className="pending-dot" aria-hidden /></p>}
    </div>
  );
}

/** A file outside of the tree: its name, and the folder it's in as far as there's room. `gone`: it can't be opened any more. */
function Line({ path, on, name, busy, gone, onClick, children }: { path: string; on: boolean; name?: ReactNode; busy?: boolean; gone?: boolean; onClick: () => void; children?: ReactNode }) {
  const dir = parentOf(path);
  return (
    <button type="button" className="finder-row finder-line" data-row data-path={path} data-on={on || undefined} data-gone={gone || undefined} aria-current={on || undefined} aria-disabled={gone || undefined} title={path} onClick={gone ? undefined : onClick}>
      {busy ? <WritingIcon on className="finder-glyph" /> : <FileGlyph path={path} picture={isPicture(path)} className="finder-glyph" />}
      <span className="finder-words">
        {name ? <span className="finder-name">{name}</span> : <Name name={nameOf(path)} />}
        {dir && <span className="finder-dir finder-dir-all"><bdi>{dir}</bdi></span>}
        {/* In a narrow column the last folder says enough, and it's there whole or not at all. */}
        {dir && <span className="finder-dir-last"><span>{nameOf(dir)}</span></span>}
      </span>
      {children}
    </button>
  );
}

// ---- what pi changed, and the tree ----

function Whole(p: SideProps) {
  const { id, folder, folders, trouble, changed, deleted, open, file, compact, onOpen, onCloseAll } = p;
  const area = useRef<HTMLDivElement>(null);
  const [hides, setHides] = useState(folded.has(id));
  const [all, setAll] = useState(false);
  /** Those that were there from the beginning just stand there. */
  const first = useRef(new Set(changed.map((c) => c.path)));
  const few = compact ? FEW_COMPACT : FEW;
  const shown = all || changed.length <= few + 1 ? changed : changed.slice(0, few);
  useLayoutEffect(() => {
    area.current!.scrollTop = scrolled.get(id) ?? 0;
  }, [id]);
  const fold = (hide: boolean) => {
    if (hide) folded.add(id); else folded.delete(id);
    setHides(hide);
  };
  return (
    <div ref={area} className="thin-scroll finder-scroll" onScroll={(e) => scrolled.set(id, e.currentTarget.scrollTop)}>
      {changed.length > 0 && (
        <Collapsible open={!hides} onOpenChange={(o) => fold(!o)} className="finder-part" asChild>
          <section aria-label="Changed by pi">
            <h3 className="finder-title">
              <CollapsibleTrigger className="group/row">Changed by pi<span className="tabular-nums">{changed.length}</span><RowChevron /></CollapsibleTrigger>
            </h3>
            <CollapsibleContent className={FOLD}>
              <ul>
                {shown.map((c) => (
                  <li key={c.path} className="remote-fold" data-fresh={!first.current.has(c.path) || undefined}>
                    <div>
                      <Line path={c.path} on={c.path === file} busy={c.busy} gone={deleted.has(c.path)} onClick={() => onOpen(c.path)}>
                        {deleted.has(c.path) ? <span className="finder-gone">Deleted</span> : <Changes added={c.add} removed={c.del} />}
                      </Line>
                    </div>
                  </li>
                ))}
              </ul>
              {shown.length < changed.length && <button type="button" data-row className="finder-row finder-more" onClick={() => setAll(true)}>Show {changed.length - shown.length} more</button>}
            </CollapsibleContent>
          </section>
        </Collapsible>
      )}
      <section aria-label="Files" className="finder-part">
        <h3 className="finder-title">
          <span className="min-w-0 truncate" title={folder}>{nameOf(folder.replace(/[/\\]+$/, "").replaceAll("\\", "/")) || "Files"}</span>
          {open.size > 0 && (
            <Tooltip>
              <TooltipTrigger asChild><Button variant="ghost" size="icon-sm" className={cn("remote-in ml-auto shrink-0 text-muted-foreground hover:text-foreground", compact ? "-mr-[14px] size-10" : "-mr-[5px] size-6 rounded-md")} aria-label="Close all folders" onClick={onCloseAll}><ChevronsDownUpIcon className={compact ? "size-4" : "!size-3.5"} /></Button></TooltipTrigger>
              <TooltipContent side="bottom">Close all folders</TooltipContent>
            </Tooltip>
          )}
        </h3>
        {trouble && !folders.has("") ? <p className="finder-said">{trouble}</p>
          : !folders.has("") ? <p className="finder-said remote-late" role="status" aria-label="Loading"><span className="pending-dot" aria-hidden /></p>
          : <Tree {...p} />}
      </section>
    </div>
  );
}

/** So long letters belong together. */
const TYPED_MS = 700;

function Tree({ folder, folders, open, file, there: changed, seek, compact, onOpen, onToggle, onSought }: SideProps) {
  const rows = useMemo(() => rowsOf(folders, open), [folders, open]);
  const marks = useMemo(() => marked(changed), [changed]);
  // As in finder.css.
  const height = compact ? 44 : 28;
  const order = useMemo(() => rows.map((r) => `${r.kind === "note" ? "/" : ""}${r.path}`).join("\n"), [rows]);
  const area = useGlide(order, height);
  const [from, to] = useInSight(area, rows.length, height);
  /** Where one was last. `goes`: the focus is still on its way there. */
  const last = useRef<{ path: string; goes: boolean } | null>(null);
  const [, draw] = useState(0);
  const setLast = (path: string, goes: boolean) => {
    last.current = { path, goes };
    draw((n) => n + 1);
  };
  // The one that Tab goes to: where one was, else the open file, else the first.
  const there = (path: string | undefined | null) => path != null && rows.some((r) => r.path === path && r.kind !== "note");
  const at = [seek?.path, last.current?.path, file].find(there) ?? rows[0]?.path ?? null;
  const typed = useRef({ text: "", at: 0 });

  useLayoutEffect(() => {
    if (!last.current?.goes) return;
    last.current.goes = false;
    const el = rowIn(area.current, last.current.path);
    el?.focus({ preventScroll: true });
    el?.scrollIntoView({ block: "nearest" });
  });

  useEffect(() => {
    const el = seek && rowIn(area.current, seek.path);
    if (!seek || !el) return;
    onSought();
    setLast(seek.path, false);
    const box = el.closest(".finder-scroll")!.getBoundingClientRect();
    const mine = el.getBoundingClientRect();
    if (mine.top < box.top || mine.bottom > box.bottom) el.scrollIntoView({ block: "center" });
    if (!seek.focus) return;
    el.focus({ preventScroll: true });
    // This is the one that was meant.
    if (!still()) el.animate([{ backgroundColor: "color-mix(in srgb, var(--ring) 26%, transparent)" }, {}], { duration: 900, easing: "ease-out" });
  }, [seek, rows, onSought, area]);

  const choose = useStable((path: string, folder: boolean) => {
    setLast(path, false);
    (folder ? onToggle : onOpen)(path);
  });

  const press = (e: KeyboardEvent) => {
    if (e.altKey || e.ctrlKey || e.metaKey || at === null) return;
    const row = rows.find((r) => r.path === at);
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      return row?.kind === "folder" ? onToggle(at) : onOpen(at);
    }
    const m = moveOf(rows, at, e.key);
    const letter = e.key.length === 1 ? e.key : "";
    if (letter) typed.current = { text: e.timeStamp - typed.current.at < TYPED_MS ? typed.current.text + letter : letter, at: e.timeStamp };
    const to = m && "to" in m ? m.to : letter ? typedTo(rows, at, typed.current.text) : null;
    if (m || letter || ["ArrowLeft", "ArrowRight", "Home", "End"].includes(e.key)) e.preventDefault();
    if (m && "toggle" in m) onToggle(m.toggle);
    else if (to) setLast(to, true);
  };

  // The one with the focus stays, also out of sight.
  const focus = rows.findIndex((r) => r.path === at && r.kind !== "note");
  const drawn = [...(focus >= 0 && focus < from ? [focus] : []), ...Array.from({ length: to - from }, (_, i) => from + i), ...(focus >= to ? [focus] : [])];
  let next = 0;
  const gap = (until: number) => {
    const n = until - next;
    next = until + 1;
    return n > 0 && <div key={`gap ${until}`} role="none" style={{ height: n * height }} />;
  };
  return (
    <div ref={area} role="tree" aria-label={`Files of ${folder || "the session"}`} className="finder-tree" onKeyDown={press}>
      {drawn.flatMap((i) => {
        const r = rows[i]!;
        const before = gap(i);
        const row = r.kind === "note"
          ? <div key={`/${r.path}`} role="none" data-key={`/${r.path}`} className="finder-row finder-none" style={{ "--depth": r.depth } as CSSProperties}><Guides depth={r.depth} />{r.text}</div>
          : <TreeRow key={r.path} row={r} on={r.path === file} tab={i === focus} mark={(r.kind === "file" ? marks.files : r.open ? NONE : marks.folders).has(r.path)} onPress={choose} />;
        return before ? [before, row] : [row];
      })}
      {gap(rows.length)}
    </div>
  );
}

/** With more rows than this only those in sight are drawn, and these around them; the part that's drawn moves in steps. */
const DRAWN = 300, AROUND = 60, STEP = 30;
/** From which row to which one they're drawn. */
function useInSight(area: RefObject<HTMLElement | null>, count: number, height: number): readonly [number, number] {
  const many = count > DRAWN;
  const [part, setPart] = useState<readonly [number, number]>([0, 2 * AROUND]);
  const read = useStable(() => {
    const box = area.current!.closest(".finder-scroll")!;
    const top = (box.getBoundingClientRect().top - area.current!.getBoundingClientRect().top) / height;
    const from = Math.max(0, Math.floor(top / STEP) * STEP - AROUND);
    const to = Math.ceil((top + box.clientHeight / height) / STEP) * STEP + AROUND;
    if (from !== part[0] || to !== part[1]) setPart([from, to]);
  });
  useLayoutEffect(() => {
    if (!many) return;
    read();
    const box = area.current!.closest(".finder-scroll")!;
    // At once, or a long way would show nothing for a moment.
    const now = () => flushSync(read);
    box.addEventListener("scroll", now);
    const size = new ResizeObserver(read);
    // What is above it can change its height too.
    for (const el of [box, ...box.children]) size.observe(el);
    return () => {
      box.removeEventListener("scroll", now);
      size.disconnect();
    };
  }, [many, count, height, read, area]);
  return many ? [Math.min(part[0], count), Math.min(part[1], count)] : [0, count];
}
const NONE: ReadonlySet<string> = new Set();

const Guides = ({ depth }: { depth: number }) => (depth > 0 ? <span className="finder-guides" aria-hidden /> : null);

const TreeRow = memo(function TreeRow({ row: r, on, tab, mark, onPress }: { row: Exclude<Row, { kind: "note" }>; on: boolean; tab: boolean; mark: boolean; onPress: (path: string, folder: boolean) => void }) {
  const isFolder = r.kind === "folder";
  return (
    <div
      role="treeitem" aria-level={r.depth + 1} aria-setsize={r.of} aria-posinset={r.at} aria-expanded={isFolder ? !!r.open : undefined} aria-selected={on} aria-label={`${r.name}${mark ? (isFolder ? ", with files pi changed" : ", changed by pi") : ""}`}
      tabIndex={tab ? 0 : -1} data-row data-key={r.path} data-path={r.path} data-on={on || undefined} title={r.path} className="finder-row" style={{ "--depth": r.depth } as CSSProperties} onClick={() => onPress(r.path, isFolder)}
    >
      <Guides depth={r.depth} />
      {isFolder ? <ChevronRightIcon className={cn("finder-chevron fold-chevron", r.open && "rotate-90")} aria-hidden /> : <span className="finder-chevron" />}
      <FileGlyph path={r.path} folder={isFolder} open={r.open} picture={!isFolder && isPicture(r.name)} className={cn("finder-glyph", isFolder && "finder-folder")} />
      <Name name={r.name} />
      {r.waits && <span className="remote-late finder-waits"><span className="pending-dot" /></span>}
      {mark && <span className="finder-dot" />}
      {r.size !== undefined && <span className="finder-size">{fileSize(r.size)}</span>}
    </div>
  );
});
