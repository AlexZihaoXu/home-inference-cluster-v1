// The cards under a reply: one for each file it made or changed, live while it's written, and the question
// whether to delete one (INF-6).

import { Glare } from "@/components/Glare";
import { Button } from "@/components/ui/button";
import type { FileCardInfo, FileDraft, FileInfo } from "@/lib/api";
import { cn } from "@/lib/utils";
import { DownloadIcon } from "lucide-react";
import { useState } from "react";
import { Changes, type Counts } from "./Changes";
import { FileTile } from "./FileIcon";
import { FileMenu } from "./FileMenu";
import { atVersion, cardLine, cardRows, linesLabel, nameOf, sameTarget, targetOf, type Target, under } from "./model";

export interface FilesApi {
  files: readonly FileInfo[];
  folders: readonly string[];
  /** What the panel shows; null while it's closed. */
  shown: Target | null;
  /** Opens it, or closes it when it's what is shown. */
  toggle: (t: Target) => void;
  download: (id: string) => void;
  answer: (path: string, ask: string, action: "delete" | "keep") => Promise<boolean>;
  restore: (path: string, version: string) => Promise<boolean>;
  /** The person's own changes, of a file or a folder. False: it didn't work, and they were told. */
  move: (path: string, to: string) => Promise<boolean>;
  remove: (path: string) => Promise<boolean>;
  makeFolder: (path: string) => Promise<boolean>;
}

export function FileCards({ cards, drafts, live, busy, api }: { cards: readonly FileCardInfo[]; drafts: readonly FileDraft[]; /** The reply is being written, or just was: new cards fade in. */ live: boolean; busy: boolean; api: FilesApi }) {
  const rows = cardRows(cards, drafts);
  if (!rows.length) return null;
  return (
    <div className="not-prose file-cards" data-many={rows.length > 1 || undefined}>
      {rows.map((r) =>
        r.card?.action === "delete" && !r.draft ? (
          <DeleteCard key={`${r.key}?`} card={r.card} live={live} busy={busy} api={api} />
        ) : (
          <FileCard key={r.key} path={r.path} card={r.card} draft={r.draft} growing={r.growing} live={live} api={api} />
        ),
      )}
    </div>
  );
}

const countsOf = (x: Counts | null): Counts => ({ added: x?.added, removed: x?.removed });

function FileCard({ path, card, draft, growing, live, api }: { path: string; card: FileCardInfo | null; draft: FileDraft | null; growing: boolean; live: boolean; api: FilesApi }) {
  const [appears] = useState(live);
  const target: Target = card ? targetOf(card, api.files) : { path, id: null };
  const now = api.files.find((f) => f.path === path);
  const file = now && atVersion(now, target.id);
  const open = !!path && sameTarget(api.shown, target);
  const title = draft?.title ?? file?.title;
  const name = title || (path ? nameOf(path) : "New file");
  return (
    <FileMenu about={file ? { kind: "file", file, version: target.id, writing: !!draft } : null} open={open} onOpen={() => api.toggle(target)}>
    <div className={cn("file-card", appears && "file-in")} data-open={open || undefined}>
      <button type="button" className="file-card-button" disabled={!path} aria-pressed={open} aria-label={open ? `Close ${name}` : `Open ${name}`} onClick={() => api.toggle(target)} />
      <Glare on={growing} />
      <FileTile path={path} upload={file?.upload} busy={growing} />
      <span className="file-card-text">
        <span className="file-card-title" title={path || undefined}>{name}</span>
        <span className="file-card-line" role={growing ? "status" : undefined}>
          {draft && !growing ? <>{under(path, title)}{draft.lines > 0 && `, ${linesLabel(draft.lines)}`}<Changes {...countsOf(draft)} /></> : draft ? <><span className="shimmer-text">{draft.name === "edit" ? "Editing" : "Writing"}{title && path && ` ${nameOf(path)}`}</span>{draft.lines > 0 && `, ${linesLabel(draft.lines)}`}<Changes {...countsOf(draft)} /></> : <>{cardLine(card!, file)}<Changes {...countsOf(card)} /></>}
        </span>
      </span>
      {card && !draft && (
        <Button variant="ghost" size="icon-sm" className="file-card-download size-9 text-muted-foreground hover:text-foreground" aria-label={`Download ${name}`} title="Download" onClick={() => api.download(target.id ?? file?.id ?? card.id)}>
          <DownloadIcon className="size-4" />
        </Button>
      )}
    </div>
    </FileMenu>
  );
}

/** "Delete …?" The file stays until Delete is pressed, also when nobody answers. */
function DeleteCard({ card, live, busy, api }: { card: FileCardInfo; live: boolean; busy: boolean; api: FilesApi }) {
  const [appears] = useState(live);
  const [sending, setSending] = useState(false);
  const file = api.files.find((f) => f.path === card.path);
  const status = card.ask?.status ?? "gone";
  const asking = status === "open";
  const name = file?.title || nameOf(card.path);
  const folder = card.folder !== undefined;
  const kind = folder ? `Folder with ${card.folder} ${card.folder === 1 ? "file" : "files"}` : file?.upload ? file.upload.label : under(card.path, file?.title);
  const target = targetOf(card, api.files);
  const open = sameTarget(api.shown, target);
  const act = async (f: () => Promise<boolean>) => {
    setSending(true);
    await f();
    setSending(false);
  };
  const line = asking
    ? `${kind}${file && !file.upload ? `, ${linesLabel(file.lines)}` : ""}`
    : status === "deleted" ? (folder || file?.deleted ? `${kind}, deleted` : `${kind}, deleted, then brought back`) : status === "kept" ? `${kind}, kept` : `${kind}, changed since, so it stays`;
  return (
    <FileMenu about={file ? { kind: "file", file, version: target.id } : folder && api.folders.includes(card.path) ? { kind: "folder", path: card.path, name, files: api.files.filter((f) => !f.deleted && f.path.startsWith(`${card.path}/`)).length } : null} open={open} onOpen={() => api.toggle(target)}>
    <div className={cn("file-card file-card-ask", appears && "file-in")} data-open={open || undefined} role="group" aria-label={asking ? `Delete ${name}?` : name}>
      <button type="button" className="file-card-button" disabled={folder} aria-pressed={open} aria-label={open ? `Close ${name}` : `Open ${name}`} onClick={() => api.toggle(target)} />
      <FileTile path={card.path} upload={file?.upload} folder={folder} trash={asking || status === "deleted"} />
      <span className="file-card-text">
        <span className="file-card-title" title={card.path}>{asking ? `Delete ${name}?` : name}</span>
        <span className="file-card-line">{line}</span>
      </span>
      {status === "deleted" && file?.deleted && (
        <Button variant="ghost" className="file-ask-button file-undo" disabled={busy || sending} onClick={() => void act(() => api.restore(card.path, file.id))}>Bring back</Button>
      )}
      <div className="file-ask" data-open={asking} inert={!asking}>
        <div>
          <Button variant="outline" className="file-ask-button bg-transparent" disabled={busy || sending} onClick={() => void act(() => api.answer(card.path, card.ask!.id, "keep"))}>Keep</Button>
          <Button variant="destructive" className="file-ask-button" disabled={busy || sending} onClick={() => void act(() => api.answer(card.path, card.ask!.id, "delete"))}>Delete</Button>
        </div>
      </div>
    </div>
    </FileMenu>
  );
}
