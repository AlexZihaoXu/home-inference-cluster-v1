// The files of the session's folder, in the panel beside it: go through its folders and look into files. Nothing is changed from
// here, and what is open follows the disk.

import { ImagePreview } from "@/components/ImagePreview";
import { MessageResponse } from "@/components/ai-elements/message";
import { FileTile } from "@/files/FileIcon";
import { CodeText, CopyTool, Drawing, Fits, More, Tool, ViewSwitch } from "@/files/FileView";
import { FileMenu } from "@/files/FileMenu";
import "@/files/files.css";
import { fileSize, kindOf, labelOf, nameOf } from "@/files/model";
import { saveFile } from "@/files/text";
import type { UploadView } from "@/lib/api";
import { sharpen } from "@/lib/tiny";
import { ArrowLeftIcon, ChevronRightIcon, DownloadIcon, XIcon } from "lucide-react";
import { useLayoutEffect, useRef, useState } from "react";
import { inside, isPicture, type Listed, parentOf, type Shown, type Why } from "./browse";
import { useFile } from "./use-file";

/** Where one was, by session, while the app is open; and how far a folder was scrolled. */
const places = new Map<string, string>();
const scrolled = new Map<string, number>();

const PICTURE = { way: "picture", label: "Picture" } as UploadView;
const WHY: Record<Why, string> = {
  missing: "This isn't there any more.",
  outside: "It leads out of the session's folder, and only what is in there can be shown.",
  secret: "This file isn't shown here, as it may hold passwords or keys.",
  denied: "pi may not read this.",
  large: "This picture is too large to show here.",
  other: "This is neither a text nor a picture, so it can't be shown here.",
  failed: "This couldn't be read. Close another file or output and try again.",
};
/** A preview that needs nothing else: a page would miss its scripts and styles. */
const previews = (path: string) => kindOf(path) === "document" || kindOf(path) === "drawing";

function savePicture(src: string, name: string) {
  const a = Object.assign(document.createElement("a"), { href: src, download: name, hidden: true });
  document.body.append(a);
  a.click();
  a.remove();
}

interface PanelProps { id: string; /** The session's, as people write it. */ folder: string; /** Nothing can be asked of pi just now. */ off: boolean; compact: boolean; onClose: () => void }
export function FilesPanel({ id, folder, off, compact, onClose }: PanelProps) {
  const [path, setPath] = useState(() => places.get(id) ?? "");
  const [code, setCode] = useState(false);
  const go = (to: string) => {
    places.set(id, to);
    setPath(to);
    setCode(false);
  };
  const { shown, trouble } = useFile(id, path, !off);
  const text = shown?.kind === "text" ? shown.text : null;
  const picture = shown?.kind === "picture" ? `/api/remote/${encodeURIComponent(id)}/picture?path=${encodeURIComponent(path)}&v=${encodeURIComponent(shown.v)}` : null;
  const name = path ? nameOf(path) : "Files";
  const under = path ? parentOf(path) || folder : folder;
  const complete = shown?.kind === "text" && shown.whole && !shown.cut;
  const save = picture ? () => savePicture(picture, name) : complete ? () => void saveFile(name, shown.text) : null;
  const viewSwitch = text !== null && previews(path) && <ViewSwitch code={code} disabled={false} compact={compact} onCode={setCode} />;
  return (
    <div className="file-view" data-compact={compact || undefined}>
      <header className="file-head">
        {(compact || path) && <Tool label="Back" big={compact} onClick={() => (path ? go(parentOf(path)) : onClose())}><ArrowLeftIcon className={compact ? "size-5" : "size-[18px]"} /></Tool>}
        {!compact && viewSwitch}
        <div className="file-name" key={path}>
          <h2 className="file-name-title" title={path || folder}>{name}</h2>
          {compact ? <span className="file-name-line truncate">{under}</span> : <Fits title={under}>{under}</Fits>}
        </div>
        {compact ? (
          <>
            {viewSwitch}
            {(text !== null || picture) && <More text={text} name={name} reload={null} save={save ?? undefined} />}
          </>
        ) : (
          <>
            {text !== null && <CopyTool text={text} />}
            {(text !== null || picture) && <Tool label={shown?.kind === "text" && shown.cut ? "Too long to download here" : "Download"} disabled={!save} onClick={() => save?.()}><DownloadIcon className="size-4" /></Tool>}
            <Tool label="Close" onClick={onClose}><XIcon className="size-[18px]" /></Tool>
          </>
        )}
      </header>
      <div className="file-body">
        <div key={path} className="remote-in absolute inset-0">
          {trouble ? <Note>{trouble}</Note>
            : !shown ? <p className="remote-late flex px-[18px] py-4" role="status" aria-label="Loading"><span className="pending-dot" aria-hidden /></p>
            : <Content key={shown.kind} id={id} path={path} shown={shown} picture={picture} code={code} compact={compact} onOpen={go} />}
        </div>
      </div>
    </div>
  );
}

const Note = ({ children }: { children: string }) => <div className="file-note text-muted-foreground"><p className="max-w-sm text-pretty">{children}</p></div>;

function Content({ id, path, shown, picture, code, compact, onOpen }: { id: string; path: string; shown: Shown; picture: string | null; code: boolean; compact: boolean; onOpen: (path: string) => void }) {
  switch (shown.kind) {
    case "none": return <Note>{WHY[shown.why] ?? WHY.failed}</Note>;
    case "folder": return <Folder key={path} place={`${id}\n${path}`} path={path} list={shown.list} more={shown.more} compact={compact} onOpen={onOpen} />;
    case "picture": return <Picture src={picture!} name={nameOf(path)} />;
    case "text":
      if (!shown.text) return <Note>{shown.whole ? "This file is empty." : ""}</Note>;
      if (!code && kindOf(path) === "drawing" && shown.whole && !shown.cut) return <Drawing text={shown.text} name={nameOf(path)} />;
      return (
        <div className="absolute inset-0 flex flex-col">
          {shown.cut && shown.whole && <p className="shrink-0 border-b px-[18px] py-2 text-[13px] leading-5 text-muted-foreground">Only the first 1 MB of {fileSize(shown.size)} is shown.</p>}
          <div className="relative min-h-0 flex-1">
            {!code && kindOf(path) === "document" ? <div className="thin-scroll file-scroll"><div className="file-doc text-content"><MessageResponse>{shown.text}</MessageResponse></div></div> : <CodeText path={path} text={shown.text} />}
          </div>
        </div>
      );
  }
}

function Folder({ place, path, list, more, compact, onOpen }: { place: string; path: string; list: readonly Listed[]; more: boolean; compact: boolean; onOpen: (path: string) => void }) {
  const area = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (area.current) area.current.scrollTop = scrolled.get(place) ?? 0;
  }, [place]);
  if (!list.length) return <Note>This folder is empty.</Note>;
  return (
    <div ref={area} className="thin-scroll file-scroll tree" onScroll={(e) => scrolled.set(place, e.currentTarget.scrollTop)}>
      <ul>
        {list.map((f) => (
          <li key={f.name} className="tree-row">
            <button type="button" className="tree-button" title={f.name} onClick={() => onOpen(inside(path, f.name))}>
              <FileTile path={f.name} folder={f.dir} upload={!f.dir && isPicture(f.name) ? PICTURE : undefined} small={!compact} />
              <span className="min-w-0 flex-1">
                <span className="tree-name">{f.name}</span>
                <span className="tree-line">{f.dir ? "Folder" : [isPicture(f.name) ? "Picture" : labelOf(f.name), f.size === undefined ? "" : fileSize(f.size)].filter(Boolean).join(", ")}</span>
              </span>
              {f.dir && <ChevronRightIcon className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />}
            </button>
          </li>
        ))}
      </ul>
      {more && <p className="px-2 pt-3 text-[13px] text-muted-foreground">Only the first {list.length.toLocaleString("en-US")} are shown.</p>}
    </div>
  );
}

function Picture({ src, name }: { src: string; name: string }) {
  // A new version takes the old one's place once it's there.
  const [there, setThere] = useState<string | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [at, setAt] = useState<number | null>(null);
  if (failed === src && !there) return <Note>This picture couldn't be loaded. Go back and open it again.</Note>;
  return (
    <div className="absolute inset-0 flex items-center justify-center overflow-auto p-5">
      {src !== there && failed !== src && <img src={src} alt="" className="hidden" onLoad={() => setThere(src)} onError={() => setFailed(src)} />}
      {there ? (
        <FileMenu about={{ kind: "picture", src: there, save: there }} open={false} onOpen={() => setAt(0)}>
          <button type="button" aria-label="Show the picture large" onClick={() => setAt(0)} className="has-menu remote-in flex max-h-full max-w-full rounded-xl outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50">
            <img src={there} alt={name} onLoad={(e) => sharpen(e.currentTarget, 320)} className="remote-picture max-h-full max-w-full rounded-xl object-contain" />
          </button>
        </FileMenu>
      ) : <span className="remote-late pending-dot" role="status" aria-label="Loading" />}
      <ImagePreview images={[{ src: there ?? src, alt: name, save: there ?? src }]} at={at} onAt={setAt} />
    </div>
  );
}
