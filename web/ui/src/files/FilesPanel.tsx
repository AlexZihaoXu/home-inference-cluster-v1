// All files of a chat in the panel: the person's uploads, and what the model made, each as a tree. Open one, make a folder,
// move by dragging; the rest is in each row's menu (FileMenu.tsx). What changes glides to its new place instead of jumping there.

import type { FileInfo } from "@/lib/api";
import { cn } from "@/lib/utils";
import { ArrowLeftIcon, ChevronRightIcon, FolderPlusIcon, XIcon } from "lucide-react";
import { type DragEvent, useLayoutEffect, useMemo, useRef, useState } from "react";
import { still, useFileActions } from "./FileActions";
import type { FilesApi } from "./FileCards";
import { FileTile } from "./FileIcon";
import { FileMenu, FileMenuButton } from "./FileMenu";
import { Tool } from "./FileView";
import { aboutUpload, linesLabel, under } from "./model";
import { canMove, folderOf, movedTo, treeRows, UPLOADS } from "./tree";
import "./files.css";

/** Which folders are closed, by chat, while the app is open. */
const closedIn = new Map<string, Set<string>>();
/** Marks what is dragged as ours, not a file from the computer. */
const DRAG = "application/x-chat-file";

/** `busy`: a reply is being written, and nothing can be changed now. */
export function FilesPanel({ chatId, api, folders, compact, busy, onClose }: { chatId: string; api: FilesApi; folders: readonly string[]; compact: boolean; busy: boolean; onClose: () => void }) {
  const [closed, setClosed] = useState<ReadonlySet<string>>(() => closedIn.get(chatId) ?? new Set());
  const start = useFileActions()!.start;
  const [over, setOver] = useState<string | null>(null);
  const [dragged, setDragged] = useState<string | null>(null);
  const files = useMemo(() => api.files.filter((f) => !f.deleted), [api.files]);
  const parts = useMemo(() => [
    { root: UPLOADS, name: "Uploads", rows: treeRows(files, folders, closed, UPLOADS) },
    { root: "", name: "Made in this chat", rows: treeRows(files, folders, closed) },
  ].filter((p) => p.rows.length), [files, folders, closed]);
  const area = useGlide(parts.map((p) => p.rows.map((r) => r.key).join("\n")).join("\n\n"));
  const fold = (path: string) => {
    const next = new Set(closed);
    if (!next.delete(path)) next.add(path);
    closedIn.set(chatId, next);
    setClosed(next);
  };
  const move = (path: string, folder: string) => void (canMove(path, folder) && api.move(path, movedTo(path, folder)));
  /** Dropping onto a folder's row, onto a file in it, or anywhere in a part. */
  const drop = (folder: string) => ({
    onDragOver: (e: DragEvent) => {
      if (dragged === null) return;
      e.stopPropagation();
      if (!canMove(dragged, folder)) return setOver(null);
      e.preventDefault();
      e.dataTransfer.dropEffect = "move";
      setOver(folder);
    },
    onDrop: (e: DragEvent) => {
      if (dragged === null) return;
      e.preventDefault();
      e.stopPropagation();
      setOver(null);
      setDragged(null);
      move(dragged, folder);
    },
  });

  return (
    <div className="file-view" data-compact={compact || undefined}>
      <header className="file-head">
        {compact && <Tool label="Back" big onClick={onClose}><ArrowLeftIcon className="size-5" /></Tool>}
        <div className="file-name"><span className="file-name-title">Files</span></div>
        <Tool label="New folder" big={compact} disabled={busy} onClick={() => start({ what: "folder", in: "" })}><FolderPlusIcon className={compact ? "size-5" : "size-4"} /></Tool>
        {!compact && <Tool label="Close" onClick={onClose}><XIcon className="size-[18px]" /></Tool>}
      </header>
      <div className="file-body">
        <div ref={area} className="thin-scroll file-scroll tree">
          {parts.map((p) => (
            <section key={p.root} className="tree-part-of" data-over={over === p.root || undefined} aria-label={p.name} {...drop(p.root)}>
              {parts.length > 1 && <h3>{p.name}</h3>}
              <ul>
                {p.rows.map((r) => (
                  <FileMenu key={r.key} about={r.kind === "file" ? { kind: "file", file: r.file } : { kind: "folder", path: r.path, name: r.name, files: r.files }} open={false} onOpen={() => api.toggle({ path: r.path, id: null })} button={compact ? "large" : "small"}>
                  <li
                    data-key={r.key} data-path={r.path} className="tree-row" style={{ paddingLeft: r.depth * 20 }}
                    data-over={(r.kind === "folder" && over === r.path) || undefined} data-dragged={dragged === r.path || undefined}
                    draggable={!busy && !compact}
                    onDragStart={(e) => {
                      e.dataTransfer.setData(DRAG, r.path);
                      e.dataTransfer.effectAllowed = "move";
                      setDragged(r.path);
                    }}
                    onDragEnd={() => {
                      setDragged(null);
                      setOver(null);
                    }}
                    {...drop(r.kind === "folder" ? r.path : folderOf(r.path))}
                  >
                      <button
                        type="button" className="tree-button" aria-expanded={r.kind === "folder" ? r.open : undefined} title={r.path}
                        onClick={() => (r.kind === "folder" ? fold(r.path) : api.toggle({ path: r.path, id: null }))}
                      >
                        <FileTile path={r.path} upload={r.kind === "file" ? r.file.upload : undefined} folder={r.kind === "folder"} small={!compact} />
                        <span className="min-w-0 flex-1">
                          <span className="tree-name">{r.kind === "file" && r.file.title ? r.file.title : r.name}</span>
                          <span className="tree-line">{r.kind === "file" ? lineOf(r.file) : r.files ? `${r.files} ${r.files === 1 ? "file" : "files"}` : "Empty"}</span>
                        </span>
                        {r.kind === "folder" && <ChevronRightIcon className={cn("fold-chevron size-3.5 shrink-0 text-muted-foreground", r.open && "rotate-90")} aria-hidden />}
                      </button>
                    <FileMenuButton name={r.name} />
                  </li>
                  </FileMenu>
                ))}
              </ul>
            </section>
          ))}
          {!parts.length && <p className="file-note text-muted-foreground">No files in this chat.</p>}
        </div>
      </div>
    </div>
  );
}

const lineOf = (f: FileInfo) => (f.upload ? aboutUpload(f) : `${under(f.path, f.title)}, ${linesLabel(f.lines)}${f.versions && f.v > 1 ? `, version ${f.v}` : ""}`);

/** Rows glide to their new places, and new ones ease in, when `order` changes. Not when the list opens. */
function useGlide(order: string) {
  const ref = useRef<HTMLDivElement>(null);
  const was = useRef<Map<string, number> | null>(null);
  useLayoutEffect(() => {
    const area = ref.current;
    if (!area) return;
    const rows = [...area.querySelectorAll<HTMLElement>("[data-key]")];
    const from = area.getBoundingClientRect().top - area.scrollTop;
    const now = new Map(rows.map((el) => [el.dataset.key!, el.getBoundingClientRect().top - from]));
    const before = was.current;
    was.current = now;
    if (!before || still()) return;
    const easing = "cubic-bezier(0.33, 1, 0.68, 1)";
    for (const el of rows) {
      const top = before.get(el.dataset.key!);
      const by = top === undefined ? 0 : top - now.get(el.dataset.key!)!;
      if (top === undefined) el.animate([{ opacity: 0, transform: "translateY(5px)" }, { opacity: 1, transform: "none" }], { duration: 260, easing });
      else if (by) el.animate([{ transform: `translateY(${by}px)` }, { transform: "none" }], { duration: 240, easing });
    }
  }, [order]);
  return ref;
}
