// What can be done to a chat's files from their menus, with the windows for it: a new folder, another name, another place,
// deleting, and sharing. One for the whole chat, so that it's the same wherever a file shows.

import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { SaveToArtifacts } from "@/artifacts/SaveToArtifacts";
import type { FileInfo } from "@/lib/api";
import { useSharing } from "@/share/use-share";
import { FolderIcon } from "lucide-react";
import { createContext, type ReactNode, useContext, useEffect, useMemo, useRef, useState } from "react";
import type { FilesApi } from "./FileCards";
import { nameOf } from "./model";
import { allFolders, canMove, folderOf, movedTo, UPLOADS } from "./tree";

/** A file or a folder. */
export interface Thing { kind: "file" | "folder"; path: string; name: string; /** In a folder. */ files: number }
export type Doing = { what: "rename" | "delete" | "move"; row: Thing } | { what: "folder"; in: string } | { what: "share" | "artifact"; file: FileInfo; version: string } | null;

interface Actions { chatId: string; incognito: boolean; busy: boolean; api: FilesApi; start: (d: Doing) => void }
const Context = createContext<Actions | null>(null);
export const useFileActions = () => useContext(Context);

export const still = () => window.matchMedia("(prefers-reduced-motion: reduce)").matches;

/** `busy`: a reply is being written, and nothing can be changed now. */
export function FileActions({ chatId, incognito, api, folders, busy, children }: { chatId: string; incognito: boolean; api: FilesApi; folders: readonly string[]; busy: boolean; children: ReactNode }) {
  const [doing, setDoing] = useState<Doing>(null);
  const actions = useMemo<Actions>(() => ({ chatId, incognito, busy, api, start: setDoing }), [chatId, incognito, busy, api]);
  const files = api.files.filter((f) => !f.deleted);
  const close = () => setDoing(null);
  /** Its row in the panel fades out while the server is told, and is back if that refuses. */
  const remove = async (row: Thing) => {
    const el = [...document.querySelectorAll<HTMLElement>(".tree-row")].find((e) => e.dataset.path === row.path);
    const gone = el?.animate([{ opacity: 1 }, { opacity: 0 }], { duration: still() ? 0 : 160, fill: "forwards", easing: "ease-out" });
    if (!(await api.remove(row.path))) gone?.cancel();
  };
  return (
    <Context.Provider value={actions}>
      {children}
      {(doing?.what === "rename" || doing?.what === "folder") && (
        <NameDialog
          title={doing.what === "folder" ? "New folder" : `Rename ${doing.row.kind}`} start={doing.what === "folder" ? "" : doing.row.name} action={doing.what === "folder" ? "Make" : "Save"} onClose={close}
          onName={(name) => {
            const at = doing.what === "folder" ? doing.in : folderOf(doing.row.path);
            const path = at ? `${at}/${name}` : name;
            return doing.what === "folder" ? api.makeFolder(path) : path === doing.row.path ? Promise.resolve(true) : api.move(doing.row.path, path);
          }}
        />
      )}
      {doing?.what === "move" && <MoveDialog row={doing.row} folders={allFolders(files, folders)} onClose={close} onMove={(folder) => void api.move(doing.row.path, movedTo(doing.row.path, folder))} />}
      {doing?.what === "share" && <ShareHere key={doing.version} chatId={chatId} file={doing.file} version={doing.version} onClose={close} />}
      {doing?.what === "artifact" && <SaveToArtifacts key={doing.version} chatId={chatId} version={doing.version} onClose={close} />}
      <DeleteDialog row={doing?.what === "delete" ? doing.row : null} onClose={close} onDelete={(row) => void remove(row)} />
    </Context.Provider>
  );
}

/** The window of the panel's Share button, without the panel. */
function ShareHere({ chatId, file, version, onClose }: { chatId: string; file: FileInfo; version: string; onClose: () => void }) {
  const share = useSharing({ chatId, path: file.path, name: file.title || nameOf(file.path), file: version, old: version !== file.id, deleted: file.deleted, incognito: false, onClosed: onClose });
  const open = useRef(share?.open);
  useEffect(() => open.current?.(), []);
  return <>{share?.window}</>;
}

export function NameDialog({ title, about = "Its name among the files of this chat.", start, action, onClose, onName }: { title: string; about?: string; start: string; action: string; onClose: () => void; onName: (name: string) => Promise<boolean> }) {
  const [value, setValue] = useState(start);
  const [sending, setSending] = useState(false);
  const name = value.trim();
  const field = useRef<HTMLInputElement>(null);
  const save = async () => {
    if (!name || sending) return;
    setSending(true);
    if (await onName(name)) onClose();
    else setSending(false);
  };
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent
        className="rounded-2xl sm:max-w-md"
        onOpenAutoFocus={(e) => {
          // The name is selected without its ending, as on a computer.
          e.preventDefault();
          field.current?.focus();
          field.current?.setSelectionRange(0, /^(.+)\.[^.]+$/.exec(start)?.[1]?.length ?? start.length);
        }}
      >
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription className="sr-only">{about}</DialogDescription>
        </DialogHeader>
        <Input
          ref={field} value={value} maxLength={100} aria-label="Name" className="h-10 text-[15px] md:text-[15px]"
          onChange={(e) => setValue(e.target.value)}
          onKeyDown={(e) => e.key === "Enter" && void save()}
        />
        <DialogFooter>
          <Button variant="outline" className="rounded-full" onClick={onClose}>Cancel</Button>
          <Button className="rounded-full" disabled={!name || sending} onClick={() => void save()}>{action}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function MoveDialog({ row, folders, onClose, onMove }: { row: Thing; folders: string[]; onClose: () => void; onMove: (folder: string) => void }) {
  const places = folders.filter((f) => canMove(row.path, f));
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="rounded-2xl sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Move {row.name}</DialogTitle>
          <DialogDescription>{places.length ? "Choose where it goes." : "There is no other folder yet. Make one first."}</DialogDescription>
        </DialogHeader>
        <div className="thin-scroll -mx-2 max-h-[50dvh] overflow-y-auto">
          {places.map((f) => (
            <button
              key={f} type="button" className="flex min-h-11 w-full items-center gap-3 rounded-xl px-2 text-left text-[15px] outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
              style={{ paddingLeft: f ? 8 + (f.split("/").length - 1) * 20 : 8 }}
              onClick={() => {
                onMove(f);
                onClose();
              }}
            >
              <FolderIcon className="size-4 shrink-0 text-muted-foreground" aria-hidden />
              <span className="min-w-0 truncate">{f === UPLOADS ? "Uploads" : f ? nameOf(f) : "Not in a folder"}</span>
            </button>
          ))}
        </div>
      </DialogContent>
    </Dialog>
  );
}

function DeleteDialog({ row, onClose, onDelete }: { row: Thing | null; onClose: () => void; onDelete: (row: Thing) => void }) {
  // Its words stay while it closes.
  const last = useRef(row);
  if (row) last.current = row;
  const it = last.current;
  return (
    <AlertDialog open={!!row} onOpenChange={(o) => !o && onClose()}>
      <AlertDialogContent className="rounded-2xl sm:max-w-md">
        <AlertDialogHeader>
          <AlertDialogTitle>Delete {it?.kind}?</AlertDialogTitle>
          <AlertDialogDescription>
            <strong className="font-semibold text-foreground">{it?.name}</strong>
            {it?.kind === "folder" && it.files > 0 ? ` and the ${it.files === 1 ? "file" : `${it.files} files`} in it` : ""} can&apos;t be used in this chat any more.
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel className="rounded-full">Cancel</AlertDialogCancel>
          <AlertDialogAction className="rounded-full bg-destructive-solid text-white hover:bg-destructive-solid/90" onClick={() => row && onDelete(row)}>Delete</AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
