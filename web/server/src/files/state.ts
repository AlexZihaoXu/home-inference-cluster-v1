// The files of a chat, as they stand at a message (INF-6, INF-19). What the user uploaded comes with their message; every
// change is a row that belongs to an assistant message. Walking the path from the first message to the last one shown gives
// the files at that point. So editing an old message, Retry and switching versions need nothing of their own. Pure functions,
// no database.

import type { LineIndex } from "./bytes.ts";
import type { Way } from "./kind.ts";
import type { PartPlace, Unit } from "./parts.ts";
import { UPLOADS } from "./paths.ts";

/** By the model: write, edit, copy, ask (to delete). By the user: delete, keep (both answer an ask), restore, folder. By
 * both: move. A copy of something that isn't text to work on is a write with `blob_id`, and so is what a run of Python made. */
export type FileOp = "write" | "edit" | "ask" | "delete" | "keep" | "restore" | "move" | "folder";

/** One change, without the text. */
export interface FileRow {
  id: string;
  message_id: string;
  seq: number;
  path: string;
  op: FileOp;
  /** Of the text after the change (write, edit, restore); else 0. */
  size: number;
  lines: number;
  /** Whether the file keeps versions from here on (write); null: as it was. */
  versions: number | null;
  /** Its name for people from here on (write), such as "Snake Game"; null: as it was. */
  title: string | null;
  /** delete and keep: the ask they answer. restore: the change that was brought back. */
  ref: string | null;
  /** move: where to. */
  to_path: string | null;
  /** write: what was uploaded, under another name. It has no text of its own. */
  blob_id: string | null;
  /** Made by the user (move, delete, folder). */
  by_user: number;
  created_at: number;
}

/** What is known of an uploaded file, from when it came. It never changes. */
export interface UploadInfo {
  way: Way;
  /** "PDF", "Markdown", "Windows program". */
  label: string;
  /** Of its text: how many lines, and where they are. */
  index?: LineIndex;
  /** The text is a file of its own: the original isn't UTF-8. */
  apart?: boolean;
  textSize?: number;
  /** A document whose original is a text too (a notebook): that is what a copy of it holds. */
  plain?: boolean;
  columns?: number;
  /** A document's pages, sheets, …: where each is in its text. */
  unit?: Unit;
  parts?: PartPlace[];
  /** What of it can be looked at. */
  looks?: { kind: "page" | "slide" | "picture"; count: number };
  /** What isn't in the text, or what helps, in plain sentences. */
  notes?: string[];
  /** Why it couldn't be read, in plain words. */
  problem?: string;
  /** That was only for the moment: it's tried again. */
  again?: boolean;
  /** How its text begins. */
  head?: string;
  /** What read it, for people who want to know. */
  how?: string;
}
export interface Upload {
  id: string;
  message_id: string | null;
  path: string;
  mime: string;
  size: number;
  info: UploadInfo;
  /** Not the user's: a run of Python made it (python/tool.ts). It has a place in the chat only through a change with its `blob_id`. */
  made?: boolean;
  created_at: number;
}

export interface FileVersion {
  /** The change whose text this version is. */
  id: string;
  at: number;
  message: string;
  /** The version it brought back. */
  restored?: number;
  /** It isn't a text of the chat's own, but this. */
  upload?: Upload;
}

export interface FileState {
  path: string;
  /** Its name for people, if the model gave it one. */
  title: string | null;
  /** The change that holds the current text; of an uploaded file, its own id. */
  id: string;
  size: number;
  lines: number;
  versions: boolean;
  /** Every state worth going back to, oldest first; several changes in one reply count once. */
  history: FileVersion[];
  /** An open question whether to delete it. */
  ask: string | null;
  deleted: boolean;
  /** It's as the user uploaded it, and stays so. */
  upload: Upload | null;
}

export type AskStatus = "open" | "deleted" | "kept" | "gone";
/** What a reply did with a file: the card under it. */
export interface FileCard {
  path: string;
  action: "created" | "edited" | "delete";
  /** The file's text after this reply; "" for a folder. */
  id: string;
  v: number;
  ask?: { id: string; status: AskStatus };
  /** delete: a folder with so many files. */
  folder?: number;
}

const hasText = (op: FileOp) => op === "write" || op === "edit" || op === "restore";
export const byUser = (r: Pick<FileRow, "op" | "by_user">) => r.op === "keep" || r.op === "restore" || r.op === "folder" || r.op === "delete" || r.by_user === 1;
const inside = (path: string, folder: string) => path.startsWith(`${folder}/`);

export const versionOf = (f: FileState, id: string): number => f.history.findIndex((v) => v.id === id) + 1;

export class Files {
  readonly all = new Map<string, FileState>();
  /** By message. */
  readonly cards = new Map<string, FileCard[]>();
  readonly userRows = new Map<string, FileRow[]>();
  /** For each change of a file that was there: the change before it, whose text it started from. */
  readonly was = new Map<string, string>();
  /** Folders that the user made: they are there without a file, too. */
  private readonly made = new Set<string>();
  /** The model's changes by card, as they came. */
  private readonly changes = new Map<FileCard, string[]>();
  private readonly asks = new Map<string, FileCard>();
  /** Open questions about folders. */
  private readonly folderAsks = new Map<string, string>();
  private readonly uploads = new Map<string, Upload>();
  /** The file that each change of a text belongs to, wherever it is by now. */
  private readonly holders = new Map<string, FileState>();

  constructor(rows: readonly FileRow[], messageIds: readonly string[], uploads: readonly Upload[] = []) {
    const place = new Map(messageIds.map((id, i) => [id, i]));
    const on = new Map<string, { up: Upload[]; rows: FileRow[] }>();
    const at = (id: string) => on.get(id) ?? on.set(id, { up: [], rows: [] }).get(id)!;
    for (const u of uploads) if (u.message_id && place.has(u.message_id)) at(u.message_id).up.push(u);
    for (const r of rows) if (place.has(r.message_id)) at(r.message_id).rows.push(r);
    for (const id of messageIds) {
      const m = on.get(id);
      for (const u of m?.up ?? []) this.upload(u);
      for (const r of (m?.rows ?? []).sort((a, b) => a.seq - b.seq)) this.apply(r);
    }
  }

  /** Something that a change can point at from now on. */
  know(u: Upload) {
    this.uploads.set(u.id, u);
  }
  private upload(u: Upload) {
    this.know(u);
    if (u.made) return;
    this.stale(u.path);
    this.all.set(u.path, this.asUploaded(u, u.path, u.id, u.created_at, u.message_id ?? ""));
  }
  private asUploaded(u: Upload, path: string, id: string, at: number, message: string): FileState {
    return { path, title: null, id, size: u.size, lines: u.info.index?.lines ?? 0, versions: false, history: [{ id, at, message, upload: u }], ask: null, deleted: false, upload: u };
  }

  /** What a reply did to a file, change by change. */
  changesOf(card: FileCard): readonly string[] {
    return this.changes.get(card) ?? [];
  }

  /** Files that exist, by name. */
  list(): FileState[] {
    return [...this.all.values()].filter((f) => !f.deleted).sort((a, b) => (a.path.toLowerCase() < b.path.toLowerCase() ? -1 : 1));
  }

  /** The file that a change made, also when it has another name since. */
  holderOf(change: string): FileState | undefined {
    return this.holders.get(change);
  }

  get(path: string): FileState | undefined {
    const f = this.all.get(path);
    return f && !f.deleted ? f : undefined;
  }

  /** The files in a folder and the folders in it. */
  under(folder: string): FileState[] {
    return this.list().filter((f) => inside(f.path, folder));
  }
  /** Every folder: those of files, and those that were made. */
  folders(): string[] {
    const out = new Set(this.made);
    for (const f of [...this.list().map((f) => f.path), ...this.made].flatMap((p) => p.split("/").slice(0, -1).map((_, i, parts) => parts.slice(0, i + 1).join("/")))) out.add(f);
    return [...out].sort((a, b) => (a.toLowerCase() < b.toLowerCase() ? -1 : 1));
  }
  isFolder(path: string): boolean {
    return this.made.has(path) || [...this.made].some((p) => inside(p, path)) || this.list().some((f) => inside(f.path, path));
  }

  apply(r: FileRow) {
    if (byUser(r)) this.userRows.set(r.message_id, [...(this.userRows.get(r.message_id) ?? []), r]);
    if (r.op === "move") {
      this.move(r.path, r.to_path ?? r.path);
      return this.stays(r);
    }
    if (r.op === "folder") return void this.made.add(r.path);
    const f = this.all.get(r.path);
    if (hasText(r.op)) {
      const isNew = !f || f.deleted;
      const s: FileState = f ?? { path: r.path, title: null, id: r.id, size: 0, lines: 0, versions: true, history: [], ask: null, deleted: false, upload: null };
      if (!isNew && !s.upload && !r.blob_id) this.was.set(r.id, s.id);
      if (r.versions !== null) s.versions = r.versions === 1;
      if (r.title !== null || (isNew && r.op !== "restore")) s.title = r.title;
      this.stale(r.path);
      this.settle(s, "gone"); // changed since: the question no longer stands
      const upload = (r.blob_id && this.uploads.get(r.blob_id)) || null;
      Object.assign(s, { id: r.id, size: r.size, lines: r.lines, deleted: false, upload });
      const last = s.history[s.history.length - 1];
      const now = { id: r.id, at: r.created_at, message: r.message_id, upload: upload ?? undefined };
      if (r.op === "restore") s.history.push({ ...now, restored: versionOf(s, r.ref ?? "") || undefined });
      else if (last && last.message === r.message_id && last.restored === undefined) Object.assign(last, now);
      else s.history.push(now);
      this.all.set(r.path, s);
      this.holders.set(r.id, s);
      if (r.op !== "restore") {
        const card = this.card(r.message_id, { path: r.path, action: isNew ? "created" : "edited", id: r.id, v: s.history.length });
        this.changes.set(card, [...(this.changes.get(card) ?? []), r.id]);
      }
      return;
    }
    if (!f || f.deleted) return this.onFolder(r);
    if (r.op === "ask") {
      this.settle(f, "gone");
      f.ask = r.id;
      this.asks.set(r.id, this.card(r.message_id, { path: r.path, action: "delete", id: f.id, v: f.history.length, ask: { id: r.id, status: "open" } }));
    } else if (r.op === "keep") this.settle(f, "kept");
    else {
      this.settle(f, "deleted");
      f.deleted = true;
      this.stays(r);
    }
  }

  /** A folder that a person takes the last file out of is still there, as on a computer. */
  private stays(r: FileRow) {
    const folder = r.path.slice(0, Math.max(0, r.path.lastIndexOf("/")));
    if (r.by_user && folder && folder !== UPLOADS && !this.isFolder(folder) && !this.get(folder)) this.made.add(folder);
  }

  /** ask, keep and delete, for a folder with all that's in it. */
  private onFolder(r: FileRow) {
    if (!this.isFolder(r.path)) return;
    if (r.op === "ask") {
      this.settleFolder(r.path, "gone");
      this.folderAsks.set(r.path, r.id);
      this.asks.set(r.id, this.card(r.message_id, { path: r.path, action: "delete", id: "", v: 0, folder: this.under(r.path).length, ask: { id: r.id, status: "open" } }));
    } else if (r.op === "keep") this.settleFolder(r.path, "kept");
    else {
      this.settleFolder(r.path, "deleted");
      for (const f of this.under(r.path)) {
        this.settle(f, "deleted");
        f.deleted = true;
      }
      for (const p of [...this.made]) if (p === r.path || inside(p, r.path)) this.made.delete(p);
      for (const p of [...this.folderAsks.keys()]) if (inside(p, r.path)) this.settleFolder(p, "deleted");
    }
  }

  /** A file or a folder gets another name or place. What is known of it, and the cards about it, go along. */
  private move(from: string, to: string) {
    const renamed = (p: string) => (p === from ? to : inside(p, from) ? to + p.slice(from.length) : null);
    this.settleFolder(from, "gone");
    this.stale(from);
    this.stale(to);
    const file = this.get(from);
    for (const f of file ? [file] : this.under(from)) {
      const path = renamed(f.path)!;
      this.all.delete(f.path);
      for (const list of this.cards.values()) for (const c of list) if (c.path === f.path) c.path = path;
      f.path = path;
      this.all.set(path, f);
    }
    if (!file) {
      for (const p of [...this.made]) {
        const next = renamed(p);
        if (next === null) continue;
        this.made.delete(p);
        this.made.add(next);
      }
    }
  }

  /** The open question about a file, or about a folder. */
  askOn(path: string): string | null {
    return this.get(path)?.ask ?? this.folderAsks.get(path) ?? null;
  }

  private settle(f: FileState, status: AskStatus) {
    const card = f.ask ? this.asks.get(f.ask) : undefined;
    if (card) card.ask!.status = status;
    f.ask = null;
  }
  private settleFolder(path: string, status: AskStatus) {
    const id = this.folderAsks.get(path);
    if (!id) return;
    this.asks.get(id)!.ask!.status = status;
    this.folderAsks.delete(path);
  }
  /** Something in these folders changed: whether to delete them has to be asked anew. */
  private stale(path: string) {
    for (const p of [...this.folderAsks.keys()]) if (inside(path, p)) this.settleFolder(p, "gone");
  }

  /** One card for each file in a reply: the last thing that happened to it; made in this reply stays "created". */
  private card(message: string, card: FileCard): FileCard {
    const list = this.cards.get(message) ?? [];
    const i = list.findIndex((c) => c.path === card.path);
    if (i === -1) list.push(card);
    else {
      const old = list[i]!;
      if (old.action === "created" && card.action === "edited") card.action = "created";
      this.changes.set(card, [...this.changesOf(old)]);
      list[i] = card;
    }
    this.cards.set(message, list);
    return card;
  }
}

/**
 * What the user did with the files after a reply, for the model, at the end of the user's next message. It follows
 * from the rows of that reply, and those can't change any more once a message follows it: so earlier turns stay as
 * they were sent (and the node's prompt cache keeps working).
 */
export function fileNote(files: Files, replyId: string | null): string {
  const rows = replyId ? files.userRows.get(replyId) : undefined;
  if (!rows?.length) return "";
  const lines = rows.map((r) => {
    if (r.op === "delete") return r.ref ? `- ${r.path}: deleted, as you asked` : `- ${r.path}: deleted by the user`;
    if (r.op === "keep") return `- ${r.path}: kept; the user doesn't want it deleted`;
    if (r.op === "move") return `- ${r.path}: is ${r.to_path} now`;
    if (r.op === "folder") return `- ${r.path}/: a new folder`;
    return `- ${r.path}: an earlier version was brought back. Read it before you change it.`;
  });
  return `\n\n<file-changes>\nThe user did this with the files since your reply:\n${lines.join("\n")}\n</file-changes>`;
}
