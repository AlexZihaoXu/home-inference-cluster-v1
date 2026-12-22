// The files of a chat, as they stand at a message (INF-6). Every change is a row that belongs to an assistant
// message; walking the path from the first message to the last one shown gives the files at that point. So
// editing an old message, Retry and switching versions need nothing of their own. Pure functions, no database.

/** By the model: write, edit, ask (to delete). By the user: delete, keep (both answer an ask), restore. */
export type FileOp = "write" | "edit" | "ask" | "delete" | "keep" | "restore";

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
  created_at: number;
}

export interface FileVersion {
  /** The change whose text this version is. */
  id: string;
  at: number;
  message: string;
  /** The version it brought back. */
  restored?: number;
}

export interface FileState {
  path: string;
  /** Its name for people, if the model gave it one. */
  title: string | null;
  /** The change that holds the current text. */
  id: string;
  size: number;
  lines: number;
  versions: boolean;
  /** Every state worth going back to, oldest first; several changes in one reply count once. */
  history: FileVersion[];
  /** An open question whether to delete it. */
  ask: string | null;
  deleted: boolean;
}

export type AskStatus = "open" | "deleted" | "kept" | "gone";
/** What a reply did with a file: the card under it. */
export interface FileCard {
  path: string;
  action: "created" | "edited" | "delete";
  /** The file's text after this reply. */
  id: string;
  v: number;
  ask?: { id: string; status: AskStatus };
}

const hasText = (op: FileOp) => op === "write" || op === "edit" || op === "restore";
export const byUser = (op: FileOp) => op === "delete" || op === "keep" || op === "restore";

export const versionOf = (f: FileState, id: string): number => f.history.findIndex((v) => v.id === id) + 1;

export class Files {
  readonly all = new Map<string, FileState>();
  /** By message. */
  readonly cards = new Map<string, FileCard[]>();
  readonly userRows = new Map<string, FileRow[]>();
  /** For each change of a file that was there: the change before it, whose text it started from. */
  readonly was = new Map<string, string>();
  /** The model's changes by message and file, as they came. */
  private readonly changes = new Map<string, string[]>();
  private readonly asks = new Map<string, FileCard>();

  constructor(rows: readonly FileRow[], messageIds: readonly string[]) {
    const place = new Map(messageIds.map((id, i) => [id, i]));
    for (const r of rows.filter((r) => place.has(r.message_id)).sort((a, b) => place.get(a.message_id)! - place.get(b.message_id)! || a.seq - b.seq)) this.apply(r);
  }

  /** What a reply did to a file, change by change. */
  changesOf(message: string, path: string): readonly string[] {
    return this.changes.get(`${message} ${path}`) ?? [];
  }

  /** Files that exist, by name. */
  list(): FileState[] {
    return [...this.all.values()].filter((f) => !f.deleted).sort((a, b) => (a.path.toLowerCase() < b.path.toLowerCase() ? -1 : 1));
  }

  get(path: string): FileState | undefined {
    const f = this.all.get(path);
    return f && !f.deleted ? f : undefined;
  }

  apply(r: FileRow) {
    if (byUser(r.op)) this.userRows.set(r.message_id, [...(this.userRows.get(r.message_id) ?? []), r]);
    const f = this.all.get(r.path);
    if (hasText(r.op)) {
      const isNew = !f || f.deleted;
      const s: FileState = f ?? { path: r.path, title: null, id: r.id, size: 0, lines: 0, versions: true, history: [], ask: null, deleted: false };
      if (!isNew) this.was.set(r.id, s.id);
      if (r.op !== "restore") {
        const key = `${r.message_id} ${r.path}`;
        this.changes.set(key, [...(this.changes.get(key) ?? []), r.id]);
      }
      if (r.versions !== null) s.versions = r.versions === 1;
      if (r.title !== null || (isNew && r.op !== "restore")) s.title = r.title;
      Object.assign(s, { id: r.id, size: r.size, lines: r.lines, deleted: false });
      this.settle(s, "gone"); // changed since: the question no longer stands
      const last = s.history[s.history.length - 1];
      if (r.op === "restore") s.history.push({ id: r.id, at: r.created_at, message: r.message_id, restored: versionOf(s, r.ref ?? "") || undefined });
      else if (last && last.message === r.message_id && last.restored === undefined) Object.assign(last, { id: r.id, at: r.created_at });
      else s.history.push({ id: r.id, at: r.created_at, message: r.message_id });
      this.all.set(r.path, s);
      if (r.op !== "restore") this.card(r, { path: r.path, action: isNew ? "created" : "edited", id: r.id, v: s.history.length });
      return;
    }
    if (!f || f.deleted) return;
    if (r.op === "ask") {
      this.settle(f, "gone");
      f.ask = r.id;
      const card: FileCard = { path: r.path, action: "delete", id: f.id, v: f.history.length, ask: { id: r.id, status: "open" } };
      this.asks.set(r.id, card);
      this.card(r, card);
    } else if (r.op === "keep") this.settle(f, "kept");
    else {
      this.settle(f, "deleted");
      f.deleted = true;
    }
  }

  private settle(f: FileState, status: AskStatus) {
    const card = f.ask ? this.asks.get(f.ask) : undefined;
    if (card) card.ask!.status = status;
    f.ask = null;
  }

  /** One card for each file in a reply: the last thing that happened to it; made in this reply stays "created". */
  private card(r: FileRow, card: FileCard) {
    const list = this.cards.get(r.message_id) ?? [];
    const i = list.findIndex((c) => c.path === card.path);
    if (i === -1) list.push(card);
    else {
      if (list[i]!.action === "created" && card.action === "edited") card.action = "created";
      list[i] = card;
    }
    this.cards.set(r.message_id, list);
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
    if (r.op === "delete") return `- ${r.path}: deleted, as you asked`;
    if (r.op === "keep") return `- ${r.path}: kept; the user doesn't want it deleted`;
    return `- ${r.path}: an earlier version was brought back. Read it before you change it.`;
  });
  return `\n\n<file-changes>\nThe user did this with the files since your reply:\n${lines.join("\n")}\n</file-changes>`;
}
