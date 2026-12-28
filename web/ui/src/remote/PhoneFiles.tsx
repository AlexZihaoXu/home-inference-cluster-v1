// The files of the session's folder on a phone: each folder is a page, and so is a file that is opened (files/browser/). On the first page what pi changed is above the rest.
// Nothing is changed from here, and what is open follows the disk.

import { Find } from "@/files/browser/Find";
import { FolderPage, Nothing, Part, Said, ViewMenu, Waits } from "@/files/browser/Folder";
import { Items } from "@/files/browser/Items";
import { useLook } from "@/files/browser/look";
import { type By, count, type Item, sorted } from "@/files/browser/model";
import { type Page, Pages } from "@/files/browser/Pages";
import { fileSize, labelOf, nameOf } from "@/files/model";
import { useStable } from "@/lib/use-stable";
import { type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import { inside, parentOf } from "./browse";
import { File, useDeleted, wantedOf } from "./Files";
import { above, type Changed, marked, noteOf } from "./finder";
import { PathMenu, SHOWN } from "./Tree";
import { asWords, useFind, useTree } from "./use-tree";

/** No times are known of these. */
const KNOWN: readonly By[] = ["name", "kind", "size"];
/** So many changed files are seen before one asks for all: two rows of icons, or a part of the list, so that the folder stays in sight. */
const FEW = { icons: 6, list: 5 };

/** In which folder one was, and the file that was open there, by session, while the app is open. */
interface Place { folder: string; file: string | null }
const places = new Map<string, Place>();
const TOP: Place = { folder: "", file: null };

interface PhoneFilesProps { id: string; /** The session's, as people write it. */ folder: string; /** By pi, in this session. */ changed: readonly Changed[]; /** Nothing can be asked of pi just now. */ off: boolean; /** Any file can be saved. */ parts: boolean; onClose: () => void }
export function PhoneFiles({ id, folder, changed, off, parts, onClose }: PhoneFilesProps) {
  const [place, setPlace] = useState(() => places.get(id) ?? TOP);
  useEffect(() => void places.set(id, place), [id, place]);
  const { folder: here, file } = place;
  const [query, setQuery] = useState<string | null>(null);
  const found = useFind(id, query ?? "", !off);
  const words = asWords(query ?? "");
  const way = ["", ...above(here), ...(here ? [here] : [])];
  const { folders, trouble } = useTree(id, wantedOf(way, changed), !off);
  const deleted = useDeleted(changed, folders);
  const there = useMemo(() => (deleted.size ? changed.filter((c) => !deleted.has(c.path)) : changed), [changed, deleted]);
  const marks = useMemo(() => marked(there), [there]);
  const look = useLook();
  const [all, setAll] = useState(false);
  /** This one was asked for: where it is, is shown. */
  const [meant, setMeant] = useState<string | null>(null);
  useEffect(() => {
    if (!meant || !folders.has(parentOf(meant))) return;
    document.querySelector(`.folder .item[data-path="${CSS.escape(meant)}"]`)?.scrollIntoView({ block: "center" });
    const t = setTimeout(() => setMeant(null), 1800);
    return () => clearTimeout(t);
  }, [meant, folders]);

  const go = useStable((to: string) => {
    setPlace({ folder: to, file: null });
    if (to !== here) setQuery(null);
  });
  const show = useStable((path: string) => setPlace((p) => ({ ...p, file: path })));
  const reveal = useStable((path: string) => {
    go(parentOf(path));
    setQuery(null);
    setMeant(path);
  });
  /** Enter was pressed for these words before there was an answer. */
  const entered = useRef("");
  const enter = useStable(() => {
    entered.current = found.words === words ? "" : words;
    if (!entered.current && found.hits?.length === 1) show(found.hits[0]!);
  });
  useEffect(() => {
    if (entered.current && entered.current === found.words) enter();
  }, [found, enter]);

  const list = (items: readonly Item[], view = look.view, words?: string) => (
    <Held session={parts && !off ? id : null}><Items items={items} view={view} words={words} meant={meant} onOpen={(i) => (i.folder ? go(i.path) : show(i.path))} /></Held>
  );
  const fileItem = (path: string): Item => ({ key: path, path, name: nameOf(path), folder: false, kind: labelOf(path) });

  const inFolder = (path: string) => {
    const f = folders.get(path);
    if (!f) return trouble ? <Nothing>{trouble}</Nothing> : <Waits />;
    if (!f.list.length) return <Nothing>{f.why ? noteOf(f) : "Empty folder"}</Nothing>;
    const items = f.list.map((e): Item => {
      const at = inside(path, e.name), size = e.size === undefined ? undefined : fileSize(e.size);
      return { ...fileItem(at), folder: !!e.dir, size: e.size, line: size, dot: (e.dir ? marks.folders : marks.files).has(at) };
    });
    return (
      <>
        {list(sorted(items, look, KNOWN))}
        <Said>{f.more ? noteOf(f) : count(items.length)}</Said>
      </>
    );
  };
  const changes = () => {
    const few = FEW[look.view];
    const shown = all || changed.length <= few + 1 ? changed : changed.slice(0, few);
    return (
      <Part title="Changed by pi" count={changed.length}>
        {list(shown.map((c): Item => ({ ...fileItem(c.path), key: `changed ${c.path}`, about: parentOf(c.path) || undefined, added: c.add, removed: c.del, busy: c.busy, gone: deleted.has(c.path) })))}
        {shown.length < changed.length && <button type="button" className="folder-more" onClick={() => setAll(true)}>Show {changed.length - shown.length} more</button>}
      </Part>
    );
  };
  const results = () => {
    const { hits, more } = found;
    const none = found.trouble ?? (off ? "pi can be searched once it's connected again." : hits && !hits.length ? "No file has this in its name. What git ignores isn't searched." : null);
    if (none) return <Nothing>{none}</Nothing>;
    if (!hits) return <Waits />;
    return (
      <>
        <Part>{list(hits.map((p) => ({ ...fileItem(p), about: parentOf(p) || undefined })), "list", found.words)}</Part>
        <Said>{!more ? count(hits.length) : hits.length < SHOWN ? "This folder is large, so not all of it was searched." : `Only the first ${SHOWN} are shown.`}</Said>
      </>
    );
  };

  const titleOf = (path: string) => nameOf(path || folder.replace(/[/\\]+$/, "").replaceAll("\\", "/")) || "Files";
  const pages: Page[] = way.map((path, i) => ({
    key: `/${path}`, label: titleOf(path), show: () => go(path),
    node: (
      <FolderPage
        title={titleOf(path)} above={way.slice(0, i).reverse().map((p) => ({ name: titleOf(p), show: () => go(p) }))} place={`${id}\n${path}`} ready={folders.has(path)}
        onBack={() => (i ? go(way[i - 1]!) : onClose())} menu={<ViewMenu can={KNOWN} />} results={i === way.length - 1 && words ? results() : undefined}
      >
        {path || !changed.length ? inFolder(path) : <>{changes()}<Part title="All files">{inFolder(path)}</Part></>}
      </FolderPage>
    ),
  }));
  if (file) {
    pages.push({
      key: "file", label: nameOf(file), full: true, show: () => show(file),
      node: (
        <div className="file-view finder" data-compact>
          <div className="finder-file">
            <File id={id} folder={folder} path={file} tabs={[]} used={[]} changed={there} off={off} parts={parts} compact both={false} hidden={false} inSight={false} onOpen={show} onShut={() => {}} onReveal={reveal} onHide={() => {}} onBack={() => go(here)} onClose={onClose} canReveal />
          </div>
        </div>
      ),
    });
  }
  return (
    <>
      <Pages pages={pages} />
      <Find label="Find a file" query={query} onQuery={setQuery} onEnter={enter} />
    </>
  );
}

/** One menu for all that is in it. */
function Held({ session, children }: { /** Its files can be saved. */ session: string | null; children: ReactNode }) {
  const [path, setPath] = useState<string | null>(null);
  const [folder, setFolder] = useState(false);
  const item = useRef<HTMLElement | null>(null);
  const mean = (el: HTMLElement | null) => {
    delete item.current?.dataset.menu;
    item.current = el;
  };
  const about = (el: HTMLElement | null) => {
    setPath(el?.dataset.path ?? null);
    setFolder(el?.dataset.folder !== undefined);
  };
  const at = (e: { target: EventTarget }) => (e.target as Element).closest<HTMLElement>(".item");
  return (
    <PathMenu path={path} session={folder ? null : session} onOpened={() => { if (item.current) item.current.dataset.menu = ""; }} onClosed={() => mean(null)}>
      <div
        // (An iPhone doesn't tell of a context menu: there the menu goes by how long the finger rests.)
        onPointerDownCapture={(e) => { mean(at(e)); about(at(e)); }}
        onPointerDown={(e) => { if (!at(e)) e.preventDefault(); }}
        onContextMenuCapture={(e) => { const el = at(e); if (!el) return e.stopPropagation(); mean(el); about(el); }}
      >{children}</div>
    </PathMenu>
  );
}
