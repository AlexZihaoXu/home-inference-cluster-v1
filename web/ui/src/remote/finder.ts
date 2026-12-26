// The files beside a session, worked out: the rows of the tree, where a key goes, what pi changed, and what was opened. No React here, so it can be tested with bun test.

import { nameOf } from "@/files/model";
import { inside, parentOf, type Why } from "./browse";
import type { Folder, Folders } from "./tree";
import type { Item } from "./types";

// ---- the tree ----

export type Row =
  | { kind: "folder" | "file"; path: string; name: string; depth: number; size?: number; open?: boolean; /** Opened, but what is in it isn't here yet. */ waits?: boolean; /** Its place among those beside it, from 1, and how many they are. */ at: number; of: number }
  /** Nothing to choose: what is said in place of rows. */
  | { kind: "note"; path: string; depth: number; text: string };

/** In place of what is in a folder. */
const NOTHING: Record<Why, string> = {
  missing: "Not there any more", outside: "Leads out of this folder", secret: "Not shown here", denied: "pi may not read this", large: "Too large", other: "Not a folder any more", failed: "Couldn't be read",
};

/** What there is to say of a folder besides what is in it. */
export const noteOf = ({ list, more, why }: Folder): string | null => (!list.length ? (why ? (NOTHING[why] ?? NOTHING.failed) : "Empty") : more ? `Only the first ${list.length.toLocaleString("en-US")} are shown` : null);

/** What is in the open folders, from top to bottom. */
export function rowsOf(folders: Folders, open: ReadonlySet<string>): Row[] {
  const out: Row[] = [];
  const into = (folder: string, depth: number) => {
    const { list, more, why } = folders.get(folder)!;
    const note = noteOf({ list, more, why });
    if (note && !list.length) out.push({ kind: "note", path: folder, depth, text: note });
    list.forEach((f, i) => {
      const path = inside(folder, f.name);
      const row = { path, name: f.name, depth, at: i + 1, of: list.length };
      if (!f.dir) return void out.push({ ...row, kind: "file", size: f.size });
      const isOpen = open.has(path);
      const there = folders.has(path);
      out.push({ ...row, kind: "folder", open: isOpen, waits: isOpen && !there });
      if (isOpen && there) into(path, depth + 1);
    });
    if (note && list.length) out.push({ kind: "note", path: folder, depth, text: note });
  };
  if (folders.has("")) into("", 0);
  return out;
}

/** The folders a path is in, the outermost first. */
export function above(path: string): string[] {
  const out: string[] = [];
  for (let p = parentOf(path); p; p = parentOf(p)) out.unshift(p);
  return out;
}

/** A folder with nothing in it but one folder: opening it goes on to that one. */
export const onlyFolder = (folders: Folders, path: string): string | null => {
  const f = folders.get(path);
  return f && !f.more && f.list.length === 1 && f.list[0]!.dir ? inside(path, f.list[0]!.name) : null;
};

/** What a key does in the tree when `path` has the focus: go to another row, or open or close a folder. */
export function moveOf(rows: readonly Row[], path: string, key: string): { to: string } | { toggle: string } | null {
  const all = rows.filter((r) => r.kind !== "note");
  const i = all.findIndex((r) => r.path === path);
  const row = all[i];
  const to = (r: Row | undefined) => (r && r.path !== path ? { to: r.path } : null);
  switch (key) {
    case "ArrowDown": return to(all[i + 1]);
    case "ArrowUp": return to(all[i - 1]);
    case "Home": return to(all[0]);
    case "End": return to(all.at(-1));
    case "ArrowRight":
      if (row?.kind !== "folder") return null;
      return !row.open ? { toggle: path } : parentOf(all[i + 1]?.path ?? "") === path ? to(all[i + 1]) : null;
    case "ArrowLeft":
      if (row?.kind === "folder" && row.open) return { toggle: path };
      return parentOf(path) ? { to: parentOf(path) } : null;
    default: return null;
  }
}

/** Letters typed one after another go to the next row that begins with them. One letter again and again goes through those. */
export function typedTo(rows: readonly Row[], path: string, typed: string): string | null {
  const all = rows.filter((r) => r.kind !== "note");
  const again = typed.length > 1 && [...typed].every((c) => c === typed[0]);
  const begin = (again ? typed[0]! : typed).toLowerCase();
  // With more letters the row where one is may still be the one.
  const from = Math.max(0, all.findIndex((r) => r.path === path)) + (typed.length === 1 || again ? 1 : 0);
  for (let i = 0; i < all.length; i++) {
    const r = all[(from + i) % all.length]!;
    if (r.name.toLowerCase().startsWith(begin)) return r.path;
  }
  return null;
}

/** A name without its middle, as long as it fits: its end says what it is ("sc…e.test.ts", not "scale.te…"). null: not even that. */
export function shorten(name: string, fits: (text: string) => boolean): string | null {
  const end = /(?:\.\w{1,8}){1,2}$/.exec(name)?.index || name.length;
  for (const more of [Math.min(4, Math.floor(end / 4)), 0]) {
    const tail = name.slice(end - more);
    const short = (n: number) => `${name.slice(0, n)}…${tail}`;
    let from = 0, to = end - more;
    while (from < to) {
      const n = Math.ceil((from + to) / 2);
      if (fits(short(n))) from = n;
      else to = n - 1;
    }
    if (from && tail) return short(from);
  }
  return null;
}

/** The last ones of these widths that there's room for, by how many go. Then something stands in their place, `sign` wide. */
export function left(widths: readonly number[], room: number, sign: number): number {
  let sum = widths.reduce((a, b) => a + b, 0), n = 0;
  while (n < widths.length - 1 && sum + (n ? sign : 0) > room) sum -= widths[n++]!;
  return n;
}

// ---- searching ----

/** A name in pieces: those that one of the words is in, and the rest. */
export function pieces(name: string, words: string): Array<{ text: string; hit: boolean }> {
  const low = name.toLowerCase();
  const hits = new Array<boolean>(name.length).fill(false);
  // (A letter that gets longer when it's made small would shift them.)
  if (low.length === name.length) for (const word of words.toLowerCase().split(/\s+/)) {
    const w = word.slice(word.lastIndexOf("/") + 1);
    const at = w ? low.indexOf(w) : -1;
    if (at >= 0) hits.fill(true, at, at + w.length);
  }
  const out: Array<{ text: string; hit: boolean }> = [];
  for (let i = 0; i < name.length; i++) {
    const last = out.at(-1);
    if (last && last.hit === hits[i]) last.text += name[i];
    else out.push({ text: name[i]!, hit: hits[i]! });
  }
  return out;
}

// ---- what pi changed ----

export interface Changed { path: string; add: number; del: number; /** pi writes it right now. */ busy: boolean }

/** A path from a step of pi, as one of the session's folder; null when it's elsewhere. `folder` as people write it: "~/projects/site". */
export function pathIn(folder: string, what: string): string | null {
  const clean = (s: string) => s.replace(/\\/g, "/").replace(/\/+$/, "");
  const root = clean(folder);
  let path = clean(what.trim()).replace(/^@/, "");
  if (/^(\/|~|[a-z]:\/)/i.test(path)) {
    const full = `${path}/`;
    const home = root.startsWith("~/") ? /^(?:~|\/(?:home|Users)\/[^/]+|\/root|[a-z]:\/Users\/[^/]+)(\/.*)$/i.exec(full)?.[1] : null;
    const begin = home ? `${root.slice(1)}/` : `${root}/`;
    const at = home ?? full;
    if (!root || !at.startsWith(begin)) return null;
    path = at.slice(begin.length, -1);
  }
  const parts: string[] = [];
  for (const p of path.split("/")) {
    if (!p || p === ".") continue;
    if (p !== "..") parts.push(p);
    else if (!parts.pop()) return null;
  }
  return parts.join("/") || null;
}

/** The files pi edited or wrote. The one it came to last is first; changing one again leaves it where it is. */
export function changedBy(items: readonly Item[], folder: string): Changed[] {
  const out = new Map<string, Changed>();
  for (const i of items) {
    if (i.kind !== "tool" || (i.tool !== "edit" && i.tool !== "write") || i.state === "error" || !i.what) continue;
    const path = pathIn(folder, i.what);
    if (!path) continue;
    const was = out.get(path) ?? { path, add: 0, del: 0, busy: false };
    const busy = i.state === "running";
    out.set(path, { path, add: was.add + (busy ? 0 : (i.add ?? 0)), del: was.del + (busy ? 0 : (i.del ?? 0)), busy });
  }
  return [...out.values()].reverse();
}
/** The old list where nothing in it changed, so that nothing is drawn again. */
export const sameChanged = (a: readonly Changed[], b: readonly Changed[]) =>
  a.length === b.length && a.every((x, i) => { const y = b[i]!; return x.path === y.path && x.add === y.add && x.del === y.del && x.busy === y.busy; });

/** Those of them that aren't there any more, as far as the lists of their folders are known. */
export function deletedOf(changed: readonly Changed[], folders: Folders): ReadonlySet<string> {
  // Large and small letters are the same on many computers.
  const plain = (name: string) => name.normalize("NFC").toLowerCase();
  const names = new Map<string, ReadonlySet<string>>();
  return new Set(changed.filter(({ path, busy }) => {
    const dir = parentOf(path);
    const f = folders.get(dir);
    if (!f || f.more || busy) return false;
    if (f.why) return f.why === "missing";
    if (!names.has(dir)) names.set(dir, new Set(f.list.map((e) => plain(e.name))));
    return !names.get(dir)!.has(plain(nameOf(path)));
  }).map((c) => c.path));
}

/** The changed files and all folders they're in. */
export function marked(changed: readonly Changed[]): { files: ReadonlySet<string>; folders: ReadonlySet<string> } {
  return { files: new Set(changed.map((c) => c.path)), folders: new Set(changed.flatMap((c) => above(c.path))) };
}
/** Those before and after `path` among the changed files. */
export function beside(changed: readonly Changed[], path: string | null): { at: number; before: Changed | null; after: Changed | null } | null {
  const i = changed.findIndex((c) => c.path === path);
  return i < 0 ? null : { at: i + 1, before: changed[i - 1] ?? null, after: changed[i + 1] ?? null };
}

// ---- what is open ----

export interface Place {
  /** The file that's shown. */
  file: string | null;
  /** Where there's only room for one of them: the file is in front, not the tree. */
  front: boolean;
  /** Folders. */
  open: ReadonlySet<string>;
  /** Files opened last, in the order of their tabs. */
  tabs: readonly string[];
  /** The same ones, the one looked at last at the end. */
  used: readonly string[];
}
export const START: Place = { file: null, front: false, open: new Set(), tabs: [], used: [] };
/** Then the one not looked at for longest goes. */
export const TABS = 5;

export function openFile(p: Place, path: string): Place {
  const used = [...p.used.filter((x) => x !== path), path].slice(-TABS);
  const tabs = p.tabs.includes(path) ? p.tabs : [...p.tabs, path].filter((x) => used.includes(x));
  return { ...p, file: path, front: true, tabs, used };
}
/** The one beside it takes its place. */
export function closeTab(p: Place, path: string): Place {
  const i = p.tabs.indexOf(path);
  const tabs = p.tabs.filter((x) => x !== path);
  const used = p.used.filter((x) => x !== path);
  if (p.file !== path) return { ...p, tabs, used };
  const file = tabs[i] ?? tabs[i - 1] ?? null;
  return { ...p, tabs, used: file ? [...used.filter((x) => x !== file), file] : used, file, front: p.front && !!file };
}
export function toggleFolder(p: Place, path: string): Place {
  const open = new Set(p.open);
  if (!open.delete(path)) open.add(path);
  return { ...p, open };
}
/** All folders around a path are open. */
export const unfold = (p: Place, path: string, itself = false): Place => ({ ...p, open: new Set([...p.open, ...above(path), ...(itself ? [path] : [])]) });

/** Names for tabs: with the folder where two are the same. */
export const tabNames = (tabs: readonly string[]): Array<{ path: string; name: string; dir: string }> =>
  tabs.map((path) => ({ path, name: nameOf(path), dir: tabs.some((t) => t !== path && nameOf(t) === nameOf(path)) ? nameOf(parentOf(path)) : "" }));

/** The tabs there is room for, those looked at last before the others. One whose width isn't known yet is shown, to find out. */
export function fitting(tabs: readonly string[], used: readonly string[], widths: ReadonlyMap<string, number>, room: number): readonly string[] {
  let left = room;
  const shown = new Set<string>();
  for (const path of [...used].reverse()) {
    left -= widths.get(path) ?? 0;
    if (left < 0 && shown.size) break;
    shown.add(path);
  }
  return tabs.filter((t) => shown.has(t));
}
