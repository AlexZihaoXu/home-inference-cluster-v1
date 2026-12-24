// The chat's files as folders and what is in them, for the files panel. No React here, so it can be tested with bun test.

import type { FileInfo } from "@/lib/api";
import { nameOf } from "./model";

export type TreeRow =
  | { kind: "folder"; key: string; path: string; name: string; depth: number; /** Everything below it. */ files: number; open: boolean }
  | { kind: "file"; key: string; path: string; name: string; depth: number; file: FileInfo };

/** Where the person's own files come to (server: UPLOADS in web/server/src/files/paths.ts). They have a part of the list to themselves. */
export const UPLOADS = "uploads";

export const folderOf = (path: string) => path.slice(0, Math.max(0, path.lastIndexOf("/")));
const inside = (path: string, folder: string) => path.startsWith(`${folder}/`);
const byName = (a: string, b: string) => a.localeCompare(b, undefined, { numeric: true, sensitivity: "base" });

/** What is in `root` ("": all but the uploads), in order: folders first, then files, by name. What is in a closed folder is left out. */
export function treeRows(files: readonly FileInfo[], folders: readonly string[], closed: ReadonlySet<string>, root = ""): TreeRow[] {
  const all = new Set(folders);
  for (const f of files) for (let p = folderOf(f.path); p; p = folderOf(p)) all.add(p);
  const out: TreeRow[] = [];
  const into = (folder: string, depth: number) => {
    for (const path of [...all].filter((p) => folderOf(p) === folder && p !== UPLOADS).sort((a, b) => byName(nameOf(a), nameOf(b)))) {
      const open = !closed.has(path);
      out.push({ kind: "folder", key: `${path}/`, path, name: nameOf(path), depth, files: files.filter((f) => inside(f.path, path)).length, open });
      if (open) into(path, depth + 1);
    }
    // (The id of a file's first state stays when it's moved or changed: so its row glides to its new place.)
    for (const file of files.filter((f) => folderOf(f.path) === folder).sort((a, b) => byName(nameOf(a.path), nameOf(b.path)))) out.push({ kind: "file", key: file.upload?.id ?? file.history[0]?.id ?? file.id, path: file.path, name: nameOf(file.path), depth, file });
  };
  into(root, 0);
  return out;
}

/** Every folder something can be moved to, "" first, each below the one it's in. */
export const allFolders = (files: readonly FileInfo[], folders: readonly string[]): string[] => {
  const of = (root: string) => treeRows(files, folders, new Set(), root).filter((r) => r.kind === "folder").map((r) => r.path);
  const uploads = folders.includes(UPLOADS) || files.some((f) => inside(f.path, UPLOADS));
  return ["", ...of(""), ...(uploads ? [UPLOADS, ...of(UPLOADS)] : [])];
};

/** Whether something can go into a folder ("": out of all of them): not where it is already, nor into itself. */
export const canMove = (path: string, folder: string) => folderOf(path) !== folder && path !== folder && !inside(folder, path);
export const movedTo = (path: string, folder: string) => (folder ? `${folder}/${nameOf(path)}` : nameOf(path));
