// What a folder's page on a phone shows, worked out: the order of its items, a name in two lines, and what is in a chat's folders. No React here, so it can be tested with bun test.

import type { FileInfo, UploadView } from "@/lib/api";
import { shorten } from "@/remote/finder";
import { aboutUpload, fileSize, labelOf, linesLabel, nameOf, playsAs, under } from "../model";
import { folderOf, UPLOADS } from "../tree";

/** One thing in a folder, wherever that is. */
export interface Item {
  /** Its own, also after it was moved, if that is known. */
  key: string;
  path: string;
  /** What it's called on the page: a file's title, if it has one. */
  name: string;
  folder: boolean;
  /** What to sort by, as far as it's known. */
  kind: string; date?: number; size?: number;
  /** The line below its name, where there is little room and where there is more. */
  line?: string; about?: string;
  upload?: UploadView;
  /** Where a small picture of it can be had. */
  picture?: string;
  /** pi changed it, or something in it. */
  dot?: boolean;
  /** It's being written right now. */
  busy?: boolean;
  /** It isn't there any more, and can't be opened. */
  gone?: boolean;
  added?: number; removed?: number;
}

// ---- how it's shown ----

export type By = "name" | "kind" | "date" | "size";
/** `turned`: the other way round than one expects (names from A, the newest and the largest first). */
export interface Look { view: "icons" | "list"; by: By; turned: boolean }
export const LOOK: Look = { view: "icons", by: "name", turned: false };

/** Chosen in the menu: the same once more turns it round. */
export const sortBy = (l: Look, by: By): Look => (l.by === by ? { ...l, turned: !l.turned } : { ...l, by, turned: false });
/** What was kept on the device, or as much of it as still makes sense. */
export function lookOf(kept: string | null): Look {
  try {
    const l = JSON.parse(kept ?? "") as Partial<Look> | null;
    return { view: l?.view === "list" ? "list" : "icons", by: (["name", "kind", "date", "size"] as const).find((b) => b === l?.by) ?? "name", turned: l?.turned === true };
  } catch {
    return LOOK;
  }
}

const names = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });
const byName = (a: Item, b: Item) => names.compare(a.name, b.name) || (a.path < b.path ? -1 : 1);
/** Folders first, by their names: nothing else is known of them. `can`: what is known here. */
export function sorted(items: readonly Item[], { by: asked, turned }: Look, can: readonly By[]): Item[] {
  const by = can.includes(asked) ? asked : "name";
  const way = turned && by === asked ? -1 : 1;
  const first: Record<By, (a: Item, b: Item) => number> = { name: byName, kind: (a, b) => names.compare(a.kind, b.kind), date: (a, b) => (b.date ?? 0) - (a.date ?? 0), size: (a, b) => (b.size ?? 0) - (a.size ?? 0) };
  return [...items].sort((a, b) => Number(b.folder) - Number(a.folder) || (a.folder ? byName(a, b) * (by === "name" ? way : 1) : first[by](a, b) * way || byName(a, b)));
}

/** With more than this in it there is a search. */
export const MANY = 8;
export const count = (n: number) => `${n.toLocaleString("en-US")} ${n === 1 ? "item" : "items"}`;

// ---- a name below an icon ----

/** Where a name may go on in the next line: after a sign between words, or before a capital letter. */
const breaks = (name: string, i: number) => /[-_. ]/.test(name[i - 1]!) || (/[A-Z]/.test(name[i]!) && /[a-z0-9]/.test(name[i - 1]!));
/** A name in at most two lines. One that is still too long loses its middle, as its end says what it is. */
export function twoLines(name: string, fits: (text: string) => boolean): readonly [string] | readonly [string, string] {
  if (fits(name)) return [name];
  let full = 1;
  while (full < name.length - 1 && fits(name.slice(0, full + 1))) full++;
  const rest = (at: number) => name.slice(at).trimStart();
  // Between two words, if the rest fits then; else as much as there is room for.
  for (let at = full; at >= Math.ceil(full * 0.35); at--) if (breaks(name, at) && fits(rest(at))) return [name.slice(0, at), rest(at)];
  if (fits(rest(full))) return [name.slice(0, full), rest(full)];
  let at = full;
  while (at > full * 0.6 && !breaks(name, at)) at--;
  if (!breaks(name, at)) at = full;
  return [name.slice(0, at), shorten(rest(at), fits) ?? rest(at)];
}

// ---- a chat's files ----

const inside = (path: string, folder: string) => path.startsWith(`${folder}/`);
/** All folders of a chat: those that were made, and those that something is in. */
function foldersOf(files: readonly FileInfo[], folders: readonly string[]): ReadonlySet<string> {
  const all = new Set(folders);
  for (const f of files) for (let p = folderOf(f.path); p; p = folderOf(p)) all.add(p);
  return all;
}

function fileItem(f: FileInfo): Item {
  const u = f.upload;
  const version = f.versions && f.v > 1 ? `, version ${f.v}` : "";
  return {
    key: u?.id ?? f.history[0]?.id ?? f.id, path: f.path, name: f.title || nameOf(f.path), folder: false, kind: u?.label ?? labelOf(f.path), date: f.at, size: f.size, upload: u,
    line: u && !f.lines ? fileSize(f.size) : linesLabel(f.lines), about: `${u ? aboutUpload(f) : `${under(f.path, f.title)}, ${linesLabel(f.lines)}`}${version}`,
    picture: u?.way === "picture" ? `/api/attachments/${u.id}` : u && playsAs(f.path, u) === "picture" ? `/api/attachments/${u.id}?show` : undefined,
  };
}

/** What is in a folder of a chat; "" is what isn't in any, and without the uploads, which are a part of their own. */
export function chatItems(files: readonly FileInfo[], folders: readonly string[], folder: string): Item[] {
  const all = foldersOf(files, folders);
  const within = (f: string) => files.filter((x) => folderOf(x.path) === f).length + [...all].filter((x) => folderOf(x) === f).length;
  return [
    ...[...all].filter((p) => folderOf(p) === folder && p !== UPLOADS).map((path): Item => { const line = count(within(path)); return { key: `${path}/`, path, name: nameOf(path), folder: true, kind: "", line, about: line }; }),
    ...files.filter((f) => folderOf(f.path) === folder).map(fileItem),
  ];
}
/** How many files are anywhere below it: what a menu says before it's deleted. */
export const filesIn = (files: readonly FileInfo[], folder: string) => files.filter((f) => inside(f.path, folder)).length;

/** The folders one is in, from the first one down; one that isn't there any more, and all below it, are left out. The uploads are a part of the first page. */
export function wayTo(files: readonly FileInfo[], folders: readonly string[], folder: string): string[] {
  const all = foldersOf(files, folders);
  const way: string[] = [];
  for (let p = folder; p; p = folderOf(p)) way.unshift(p);
  const gone = way.findIndex((p) => !all.has(p));
  return (gone < 0 ? way : way.slice(0, gone)).filter((p) => p !== UPLOADS);
}

const wordsOf = (words: string) => words.toLowerCase().split(/\s+/).filter(Boolean);
/** Everything in a chat that has each of these words in its name, its title or its folders' names. */
export function chatFound(files: readonly FileInfo[], folders: readonly string[], words: string): Item[] {
  const asked = wordsOf(words);
  const has = (text: string) => asked.every((w) => text.toLowerCase().includes(w));
  const places = [...foldersOf(files, folders)].filter((p) => p !== UPLOADS && has(p));
  const place = (path: string) => folderOf(path).replace(/^uploads(?=\/|$)/, "Uploads");
  return [
    ...places.flatMap((p) => chatItems(files, folders, folderOf(p)).filter((i) => i.folder && i.path === p)),
    ...files.filter((f) => has(`${f.path}\n${f.title ?? ""}`)).map(fileItem),
  ].map((i) => ({ ...i, about: [place(i.path), i.about].filter(Boolean).join(", ") })).sort((a, b) => Number(b.folder) - Number(a.folder) || byName(a, b));
}
