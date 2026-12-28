// The files of the session's folder, in the panel beside it: the tree in a column and the open file next to it, or, with little room,
// the two in turns. Nothing is changed from here, and what is open follows the disk.

import { ImagePreview } from "@/components/ImagePreview";
import { MessageResponse } from "@/components/ai-elements/message";
import { Changes } from "@/files/Changes";
import { FileGlyph } from "@/files/FileIcon";
import { CodeText, CopyTool, Drawing, Fits, More, Tool, ViewSwitch } from "@/files/FileView";
import { FileMenu } from "@/files/FileMenu";
import "@/files/files.css";
import { fileSize, kindOf, nameOf } from "@/files/model";
import { Handle, useBackCloses, useBeforeEscape } from "@/files/panel-host";
import { MediaView, NoPreview } from "@/files/MediaView";
import { saveFile, saveFrom } from "@/files/text";
import { sharpen } from "@/lib/tiny";
import { useStable } from "@/lib/use-stable";
import { cn } from "@/lib/utils";
import { ArrowLeftIcon, ChevronLeftIcon, ChevronRightIcon, DownloadIcon, FolderIcon, PanelLeftIcon, XIcon } from "lucide-react";
import { type KeyboardEvent, type ReactNode, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { isPicture, parentOf, rawOf, type Shown, type Why } from "./browse";
import { above, beside, type Changed, closeTab, deletedOf, fitting, left, onlyFolder, openFile, type Place, START, tabNames, toggleFolder, unfold } from "./finder";
import "./finder.css";
import { Name } from "./Name";
import { type Seek, Side } from "./Tree";
import type { Folders } from "./tree";
import { useFile } from "./use-file";
import { useFind, useTree } from "./use-tree";

/** What was open, by session, while the app is open; and how far each file was scrolled. */
const places = new Map<string, Place>();
const scrolled = new Map<string, { top: number; left: number }>();

/** The column's width, and whether it's hidden, on this computer. */
const WIDTH_KEY = "files-tree-width", HIDDEN_KEY = "files-tree-hidden";
const COLUMN = 240, COLUMN_MIN = 180;
/** What stays for the file; and from this width on there's room for both. */
const FILE_MIN = 320, BOTH = 560;
const SLIDES_MS = 240;
/** Between two tabs, as in finder.css. */
const TAB_GAP = 2;
/** What stands for the folders that there's no room for. */
const GONE_SIGN = 12;

const WHY: Record<Why, string> = {
  missing: "This isn't there any more.",
  outside: "It leads out of the session's folder, and only what is in there can be shown.",
  secret: "This file isn't shown here, as it may hold passwords or keys.",
  denied: "pi may not read this.",
  large: "This picture is too large to show here.",
  other: "There's no preview for this kind of file.",
  failed: "This couldn't be read. Close another file or output and try again.",
};
/** With a package that can't give any file yet: what helps. */
const UPDATE = " To play or download it here, update HIC on this session's computer: run the command in Settings > API keys there again, then type /reload in pi.";
/** A preview that needs nothing else: a page would miss its scripts and styles. */
const previews = (path: string) => kindOf(path) === "document" || kindOf(path) === "drawing";

/** So many folders of changed files are followed as well, to know which of those files are still there. */
const CHANGED_IN = 20;
/** The list of a folder is up to a second behind a file that pi has just made. */
const SURE_MS = 1500;
/** What is followed on the disk: the folders one sees, and those of the changed files. */
export const wantedOf = (open: readonly string[], changed: readonly Changed[]): ReadonlySet<string> => new Set([...open, ...[...new Set(changed.map((c) => parentOf(c.path)))].slice(0, CHANGED_IN)]);
export function useDeleted(changed: readonly Changed[], folders: Folders): ReadonlySet<string> {
  const now = useMemo(() => [...deletedOf(changed, folders)].join("\n"), [changed, folders]);
  const [sure, setSure] = useState("");
  useEffect(() => {
    const t = setTimeout(() => setSure(now), SURE_MS);
    return () => clearTimeout(t);
  }, [now]);
  return useMemo(() => {
    const there = new Set(sure.split("\n"));
    return new Set(now ? now.split("\n").filter((p) => there.has(p)) : []);
  }, [now, sure]);
}

interface PanelProps { id: string; /** The session's, as people write it. */ folder: string; /** By pi, in this session. */ changed: readonly Changed[]; /** Nothing can be asked of pi just now. */ off: boolean; /** Any file can be saved, and videos and sounds played. */ parts: boolean; compact: boolean; onClose: () => void }
export function FilesPanel({ id, folder, changed, off, parts, compact, onClose }: PanelProps) {
  const [place, setPlace] = useState(() => places.get(id) ?? START);
  useEffect(() => void places.set(id, place), [id, place]);
  const { file, open } = place;

  // ---- the folders ----
  const [query, setQuery] = useState("");
  const searches = query.trim() !== "";
  const found = useFind(id, query, !off);
  // Of the open ones only those one can see.
  const wanted = wantedOf([...open].filter((p) => above(p).every((x) => open.has(x))), changed);
  const { folders, trouble } = useTree(id, wanted, !off);
  const deleted = useDeleted(changed, folders);
  const there = useMemo(() => (deleted.size ? changed.filter((c) => !deleted.has(c.path)) : changed), [changed, deleted]);

  /** Opened by hand: with nothing in it but another folder, that one opens as well. */
  const follows = useRef<string | null>(null);
  useEffect(() => {
    const path = follows.current;
    if (path === null || !folders.has(path)) return;
    const next = open.has(path) ? onlyFolder(folders, path) : null;
    follows.current = next;
    if (next) setPlace((p) => unfold(p, next, true));
  }, [folders, open]);
  const toggle = useStable((path: string) => {
    follows.current = open.has(path) ? null : path;
    setPlace((p) => toggleFolder(p, path));
  });

  // ---- going somewhere ----
  const [seek, setSeek] = useState<Seek | null>(null);
  const show = useStable((path: string) => {
    setPlace((p) => openFile(searches ? unfold(p, path) : p, path));
    // Where it is will be in sight when the search is over.
    if (searches) setSeek({ path, focus: false });
  });
  /** Shows where something is in the tree. */
  const reveal = useStable((path: string) => {
    setQuery("");
    setHidden(false);
    setPlace((p) => ({ ...unfold(p, path, path !== file), front: false }));
    setSeek({ path, focus: true });
  });
  const back = useStable(() => setPlace((p) => ({ ...p, front: false })));
  const sought = useStable(() => setSeek(null));

  // ---- the room ----
  const root = useRef<HTMLDivElement>(null);
  const [room, setRoom] = useState(0);
  useLayoutEffect(() => {
    const el = root.current!;
    const read = () => setRoom(el.clientWidth);
    read();
    const size = new ResizeObserver(read);
    size.observe(el);
    return () => size.disconnect();
  }, []);
  const both = !compact && room >= BOTH;
  const [saved, setSaved] = useState(() => Number(localStorage.getItem(WIDTH_KEY)) || COLUMN);
  const clamp = (w: number) => Math.round(Math.min(room - FILE_MIN, Math.max(COLUMN_MIN, w)));
  const width = clamp(saved);
  const resize = (w: number) => {
    setSaved(clamp(w));
    localStorage.setItem(WIDTH_KEY, String(clamp(w)));
  };
  const [isHidden, setIsHidden] = useState(() => localStorage.getItem(HIDDEN_KEY) === "1");
  const [slides, setSlides] = useState(false);
  const setHidden = (h: boolean) => {
    if (h === isHidden) return;
    setSlides(true);
    setIsHidden(h);
    if (h) localStorage.setItem(HIDDEN_KEY, "1");
    else localStorage.removeItem(HIDDEN_KEY);
  };
  useEffect(() => {
    if (!slides) return;
    const t = setTimeout(() => setSlides(false), SLIDES_MS);
    return () => clearTimeout(t);
  }, [slides, isHidden]);
  // With nothing open there is only the tree.
  const hidden = isHidden && file !== null;
  const front = !both && place.front && file !== null;
  useBackCloses(compact && front, back, 1);
  /** One step back: from the file to the list, and from what was found to all files. */
  const less = () => {
    if (front) back();
    else if (query) setQuery("");
    else return false;
    return true;
  };
  useBeforeEscape(compact, less);
  // What went out of sight has no focus.
  const pane = useRef<HTMLElement>(null), side = useRef<HTMLElement>(null);
  const was = useRef(front);
  useEffect(() => {
    if (was.current === front) return;
    was.current = front;
    if (both) return;
    if (front) pane.current?.focus({ preventScroll: true });
    else (side.current?.querySelector<HTMLElement>("[data-row][data-on]") ?? side.current?.querySelector<HTMLElement>("[role=treeitem][tabindex='0']"))?.focus({ preventScroll: true });
  }, [front, both]);

  const inSight = both ? !hidden : !front;
  return (
    <div ref={root} className="file-view finder" data-compact={compact || undefined} data-both={both || undefined} data-front={front || undefined}
      onKeyDown={(e) => {
        // (On a phone it doesn't come here: panel-host.tsx.) A menu or a picture that it closed was above this.
        if (!both && e.key === "Escape" && !e.defaultPrevented && less()) e.preventDefault();
      }}
    >
      <section ref={side} aria-label="All files" className={cn("finder-side", slides && "slide-width")} style={both ? { width: hidden ? 0 : width } : undefined} inert={!inSight}>
        <div className="h-full" style={both ? { width } : undefined}>
          {room > 0 && (
            <Side
              id={id} folder={folder} folders={folders} trouble={trouble} open={open} file={file} changed={changed} deleted={deleted} there={there} query={query} found={found} off={off} parts={parts} seek={seek} compact={compact}
              onQuery={setQuery} onOpen={show} onToggle={toggle} onReveal={reveal} onCloseAll={() => setPlace((p) => ({ ...p, open: new Set() }))} onSought={sought} onClose={both ? null : onClose}
            />
          )}
        </div>
      </section>
      <section ref={pane} tabIndex={-1} aria-label={file ? nameOf(file) : "File"} className="finder-file" inert={!both && !front}>
        {both && !hidden && <Handle label="Resize the list" before width={width} min={COLUMN_MIN} max={room - FILE_MIN} onWidth={resize} />}
        {(both || file) && (
          <File
            id={id} folder={folder} path={file} tabs={place.tabs} used={place.used} changed={there} off={off} parts={parts} compact={compact} both={both} hidden={hidden} inSight={inSight}
            onOpen={(path) => setPlace((p) => openFile(p, path))} onShut={(path) => setPlace((p) => closeTab(p, path))} onReveal={reveal} onHide={() => setHidden(!isHidden)} onBack={back} onClose={onClose}
          />
        )}
      </section>
    </div>
  );
}

// ---- the file ----

interface FileProps {
  id: string; folder: string; path: string | null; tabs: readonly string[]; used: readonly string[]; changed: readonly Changed[]; off: boolean; parts: boolean; compact: boolean;
  both: boolean; hidden: boolean; /** The tree is. */ inSight: boolean;
  onOpen: (path: string) => void; onShut: (path: string) => void; onReveal: (path: string) => void; onHide: () => void; onBack: () => void; onClose: () => void;
  /** On a phone, where nothing else says where it is. */ canReveal?: boolean;
}
export function File({ id, folder, path: at, tabs, used, changed, off, parts, compact, both, hidden, inSight, onOpen, onShut, onReveal, onHide, onBack, onClose, canReveal }: FileProps) {
  const path = at ?? "";
  /** Those of which one wants to see the text and not the preview. */
  const [texts, setTexts] = useState<ReadonlySet<string>>(new Set());
  const code = texts.has(path);
  const setCode = (on: boolean) => setTexts((t) => new Set([...[...t].filter((x) => x !== path), ...(on ? [path] : [])]));
  const { shown, trouble } = useFile(id, path, !off && at !== null);
  const text = shown?.kind === "text" ? shown.text : null;
  const picture = shown?.kind === "picture" ? `/api/remote/${encodeURIComponent(id)}/picture?path=${encodeURIComponent(path)}&v=${encodeURIComponent(shown.v)}` : null;
  const name = nameOf(path);
  const complete = shown?.kind === "text" && shown.whole && !shown.cut;
  // As it is on the disk, from pi; with an older package only what is here already.
  const there = !!shown && shown.kind !== "folder" && (shown.kind !== "none" || shown.why === "large" || shown.why === "other");
  const save = there && parts && !off ? () => saveFrom(rawOf(id, path, true), name) : picture ? () => saveFrom(picture, name) : complete ? () => void saveFile(name, shown.text) : null;
  const viewSwitch = text !== null && previews(path) && <ViewSwitch code={code} disabled={false} compact={compact} onCode={setCode} />;
  const mine = changed.find((c) => c.path === path);
  const counts = mine && <Changes added={mine.add} removed={mine.del} className="finder-counts" />;
  const next = inSight || at === null ? null : beside(changed, at);
  const close = <Tool label="Close" onClick={onClose}><XIcon className="size-[18px]" /></Tool>;
  const tools = (
    <>
      {text !== null && <CopyTool text={text} />}
      {there && <Tool label={save ? "Download" : off ? "pi isn't connected" : "To download this, update HIC on that computer"} disabled={!save} onClick={() => save?.()}><DownloadIcon className="size-4" /></Tool>}
    </>
  );
  return (
    <>
      {both ? (
        <>
          <header className="file-head">
            {at !== null && <Tool label={hidden ? "Show the list" : "Hide the list"} onClick={onHide}><PanelLeftIcon className="size-4" /></Tool>}
            <Tabs tabs={tabs} used={used} path={at} onOpen={onOpen} onShut={onShut} />
            {close}
          </header>
          {at !== null && (
            <div className="finder-bar">
              <Crumbs key={at} folder={folder} path={at} onReveal={onReveal}>{counts}</Crumbs>
              {viewSwitch}
              {tools}
            </div>
          )}
        </>
      ) : (
        <header className="file-head">
          <Tool label="Back" big={compact} onClick={onBack}><ArrowLeftIcon className={compact ? "size-5" : "size-[18px]"} /></Tool>
          {!compact && viewSwitch}
          <div className="file-name" key={path}>
            <h2 className="file-name-title" title={path}><Name name={name} /></h2>
            {compact
              ? <span className="file-name-line flex gap-2.5"><span className="finder-dir"><bdi>{parentOf(path) || folder}</bdi></span>{counts}</span>
              : <><Fits title={path}>{parentOf(path) || folder}</Fits>{counts}</>}
          </div>
          {compact ? (
            <>
              {viewSwitch}
              <More text={text} name={name} path={path} reload={null} save={save ?? undefined} items={canReveal ? [{ label: "Show in folder", Icon: FolderIcon, onSelect: () => onReveal(path) }] : undefined} />
            </>
          ) : <>{tools}{close}</>}
        </header>
      )}
      <div className="file-body" data-bar={both || undefined}>
        {at === null ? <Note>Choose a file to see it here.</Note> : (
          <Kept key={path} place={`${id}\n${path}\n${code}`} ready={shown?.kind === "text"}>
            {trouble ? <Note>{trouble}</Note>
              : !shown ? <p className="remote-late flex px-[18px] py-4" role="status" aria-label="Loading"><span className="pending-dot" aria-hidden /></p>
              : shown.kind === "none" && shown.why === "missing" && mine?.busy ? <Note>{"pi is writing this file. You'll see it here once it's saved."}</Note>
              : <Content key={shown.kind} path={path} shown={shown} picture={picture} code={code} session={id} parts={parts} save={save} />}
          </Kept>
        )}
      </div>
      {next && (next.before || next.after) && (
        <nav aria-label="Changed by pi" className="finder-beside">
          <Beside file={next.before} label="Before" onOpen={onOpen}><ChevronLeftIcon aria-hidden /></Beside>
          <span className="tabular-nums">{next.at} of {changed.length} changed</span>
          <Beside file={next.after} label="Next" onOpen={onOpen} />
        </nav>
      )}
    </>
  );
}

/** Scrolled as far as it was when one looked at it last. */
function Kept({ place, ready, children }: { place: string; ready: boolean; children: ReactNode }) {
  const area = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = area.current?.querySelector(".file-scroll");
    const at = scrolled.get(place);
    if (ready && el && at) el.scrollTo(at);
  }, [place, ready]);
  return (
    <div ref={area} className="remote-in absolute inset-0" onScrollCapture={(e) => {
      const el = e.target as HTMLElement;
      if (el.classList.contains("file-scroll")) scrolled.set(place, { top: el.scrollTop, left: el.scrollLeft });
    }}>{children}</div>
  );
}

function Beside({ file, label, onOpen, children }: { file: Changed | null; label: string; onOpen: (path: string) => void; children?: ReactNode }) {
  if (!file) return <span />;
  return (
    <button type="button" aria-label={`${label}: ${nameOf(file.path)}`} title={file.path} onClick={() => onOpen(file.path)}>
      {children}
      <span key={file.path} className="remote-in min-w-0 truncate">{nameOf(file.path)}</span>
      {!children && <ChevronRightIcon aria-hidden />}
    </button>
  );
}

/** The files opened last, as many as there's room for. */
function Tabs({ tabs: all, used, path, onOpen, onShut }: { tabs: readonly string[]; used: readonly string[]; path: string | null; onOpen: (path: string) => void; onShut: (path: string) => void }) {
  const area = useRef<HTMLDivElement>(null);
  const focus = useRef(false);
  const widths = useRef(new Map<string, number>());
  const [room, setRoom] = useState(Infinity);
  const [, measured] = useState(0);
  const names = tabNames(all);
  const key = (path: string) => { const t = names.find((n) => n.path === path)!; return `${t.dir}/${t.name}`; };
  const tabs = fitting(all, used, new Map(all.flatMap((p) => { const w = widths.current.get(key(p)); return w === undefined ? [] : [[p, w] as const]; })), room);
  useLayoutEffect(() => {
    let news = false;
    for (const el of area.current!.querySelectorAll<HTMLElement>("[data-width]")) {
      const name = el.dataset.width!;
      if (widths.current.has(name)) continue;
      widths.current.set(name, el.offsetWidth + TAB_GAP);
      news = true;
    }
    if (news) measured((n) => n + 1);
  });
  useLayoutEffect(() => {
    const el = area.current!;
    const read = () => setRoom(el.clientWidth + TAB_GAP);
    read();
    const size = new ResizeObserver(read);
    size.observe(el);
    return () => size.disconnect();
  }, []);
  useLayoutEffect(() => {
    if (focus.current) area.current?.querySelector<HTMLElement>("[data-on] > [role=tab]")?.focus();
    focus.current = false;
  }, [path]);
  const press = (e: KeyboardEvent) => {
    const i = tabs.indexOf(path ?? "");
    const to = e.key === "ArrowRight" ? tabs[i + 1] : e.key === "ArrowLeft" ? tabs[i - 1] : e.key === "Home" ? tabs[0] : e.key === "End" ? tabs.at(-1) : undefined;
    if (e.key === "Delete" && path) onShut(path);
    else if (to) onOpen(to);
    else return;
    e.preventDefault();
    focus.current = true;
  };
  return (
    <div ref={area} role="tablist" aria-label="Files opened last" className="finder-tabs" onKeyDown={press}>
      {names.filter((t) => tabs.includes(t.path)).map((t) => (
        <div key={t.path} role="none" data-width={key(t.path)} className="finder-tab remote-in" data-on={t.path === path || undefined} onAuxClick={(e) => e.button === 1 && onShut(t.path)}>
          <button type="button" role="tab" aria-selected={t.path === path} tabIndex={t.path === path ? 0 : -1} title={t.path} onClick={() => onOpen(t.path)}>
            <FileGlyph path={t.path} picture={isPicture(t.path)} className="finder-glyph" />
            <Name name={t.name} />
            {t.dir && <span className="finder-tab-dir">{t.dir}</span>}
          </button>
          <button type="button" tabIndex={-1} aria-label={`Close ${t.name}`} className="finder-tab-x" onClick={() => onShut(t.path)}><XIcon aria-hidden /></button>
        </div>
      ))}
    </div>
  );
}

/** The folders the file is in. Each shows where it is in the tree. Where there isn't room for all, the outer ones go. */
function Crumbs({ folder, path, onReveal, children }: { folder: string; path: string; onReveal: (path: string) => void; children?: ReactNode }) {
  const area = useRef<HTMLElement>(null);
  const widths = useRef<number[]>([]);
  const [gone, setGone] = useState(0);
  const all = [{ to: path, name: nameOf(folder.replace(/[/\\]+$/, "").replaceAll("\\", "/")) || "Files", title: "Show this file in the list" }, ...above(path).map((p) => ({ to: p, name: nameOf(p), title: `Show ${p} in the list` }))];
  useLayoutEffect(() => {
    const el = area.current!;
    widths.current = [...el.querySelectorAll<HTMLElement>("[data-crumb]")].map((c) => c.scrollWidth);
    const read = () => setGone(left(widths.current, el.clientWidth - (el.querySelector<HTMLElement>(".changes")?.offsetWidth ?? 0), GONE_SIGN));
    read();
    const size = new ResizeObserver(read);
    size.observe(el);
    return () => size.disconnect();
  }, []);
  return (
    <nav ref={area} aria-label="Folders" className="finder-crumbs">
      {gone > 0 && <span title={parentOf(path)} aria-hidden>…</span>}
      {all.map((c, i) => i >= gone && (
        <span key={i} data-crumb>
          {i > 0 && <ChevronRightIcon aria-hidden />}
          <button type="button" title={c.title} onClick={() => onReveal(c.to)}>{c.name}</button>
        </span>
      ))}
      {children}
    </nav>
  );
}

const Note = ({ children }: { children: string }) => <div className="file-note text-muted-foreground"><p className="max-w-sm text-pretty">{children}</p></div>;

interface ContentProps { path: string; shown: Shown; picture: string | null; code: boolean; session: string; parts: boolean; save: (() => void) | null }
function Content({ path, shown, picture, code, session, parts, save }: ContentProps) {
  switch (shown.kind) {
    case "none": return <NoPreview onSave={save}>{(WHY[shown.why] ?? WHY.failed) + (!parts && (shown.why === "other" || shown.why === "large") ? UPDATE : "")}</NoPreview>;
    case "media": return parts ? <Plays session={session} path={path} v={shown.v} type={shown.type} save={save} /> : <Note>{WHY.other + UPDATE}</Note>;
    case "folder": return <Note>This is a folder now.</Note>;
    case "picture": return <Picture src={picture!} name={nameOf(path)} />;
    case "text":
      if (!shown.text) return <Note>{shown.whole ? "This file is empty." : ""}</Note>;
      if (!code && kindOf(path) === "drawing" && shown.whole && !shown.cut) return <Drawing text={shown.text} name={nameOf(path)} />;
      return (
        <div className="absolute inset-0 flex flex-col">
          {shown.cut && shown.whole && <p className="shrink-0 border-b px-[18px] py-2 text-13 leading-5 text-muted-foreground">Only the first 1 MB of {fileSize(shown.size)} is shown.</p>}
          <div className="relative min-h-0 flex-1">
            {!code && kindOf(path) === "document" ? <div className="thin-scroll file-scroll"><div className="file-doc text-content"><MessageResponse>{shown.text}</MessageResponse></div></div> : <CodeText path={path} text={shown.text} />}
          </div>
        </div>
      );
  }
}

/** While a video is still being written, it isn't begun anew each second. */
const SETTLED_MS = 1500;
function Plays({ session, path, v: now, type, save }: { session: string; path: string; v: string; type: string; save: (() => void) | null }) {
  const [v, setV] = useState(now);
  useEffect(() => {
    if (v === now) return;
    const t = setTimeout(() => setV(now), SETTLED_MS);
    return () => clearTimeout(t);
  }, [v, now]);
  return <MediaView src={rawOf(session, path, false, v)} name={nameOf(path)} media={type.startsWith("audio/") ? "audio" : "video"} onSave={save} />;
}

function Picture({ src, name }: { src: string; name: string }) {
  // A new version takes the old one's place once it's there.
  const [there, setThere] = useState<string | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [at, setAt] = useState<number | null>(null);
  // A very small one is enlarged as far as there's room in the narrowest place for a file.
  const most = FILE_MIN - 40;
  if (failed === src && !there) return <Note>This picture couldn't be loaded. Go back and open it again.</Note>;
  return (
    <div className="absolute inset-0 flex items-center justify-center overflow-auto p-5">
      {src !== there && failed !== src && <img src={src} alt="" className="hidden" onLoad={() => setThere(src)} onError={() => setFailed(src)} />}
      {there ? (
        <FileMenu about={{ kind: "picture", src: there, save: there }} open={false} onOpen={() => setAt(0)}>
          <button type="button" aria-label="Show the picture large" onClick={() => setAt(0)} className="has-menu remote-in flex max-h-full max-w-full rounded-xl outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50">
            <img src={there} alt={name} onLoad={(e) => sharpen(e.currentTarget, most)} className="remote-picture max-h-full max-w-full rounded-xl object-contain" />
          </button>
        </FileMenu>
      ) : <span className="remote-late pending-dot" role="status" aria-label="Loading" />}
      <ImagePreview images={[{ src: there ?? src, alt: name, save: there ?? src }]} at={at} onAt={setAt} />
    </div>
  );
}
