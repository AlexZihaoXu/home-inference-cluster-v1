// Shared files (INF-6): a link to one file of a chat, as it was when it was shared. Off is no row at all, so nothing is
// left of a link that was turned off. The rows hang on the file, the chat and the account, and go with them.

import type { Database } from "bun:sqlite";
import { newId } from "../db.ts";

/** Who may open it, besides the owner. */
export type Access = "people" | "anyone";
export interface ShareRow {
  id: string;
  token: string;
  user_id: string;
  chat_id: string;
  path: string;
  title: string | null;
  file_id: string;
  access: Access;
  created_at: number;
}
export interface SharePerson {
  id: string;
  email: string;
}

/** Base62 from the system's secure source: 190 random bits. */
const TOKEN_LENGTH = 32;
const TOKEN = /^[A-Za-z0-9]{32}$/;
export const LIMITS = { shares: 200, people: 50 };

/** An account is going: it's taken off everyone's lists. (What it shared itself hangs on it.) */
export function forgetSharePerson(db: Database, userId: string) {
  db.query("DELETE FROM share_people WHERE email_key = (SELECT email_key FROM users WHERE id = ?)").run(userId);
}

export class Shares {
  constructor(private readonly db: Database, private readonly now: () => number = Date.now) {}

  // ---- for the owner ----

  /** Newest first. */
  of(userId: string): ShareRow[] {
    return this.db.query<ShareRow, [string]>("SELECT * FROM shares WHERE user_id = ? ORDER BY created_at DESC, rowid DESC").all(userId);
  }

  ofChat(chatId: string): ShareRow[] {
    return this.db.query<ShareRow, [string]>("SELECT * FROM shares WHERE chat_id = ? ORDER BY path").all(chatId);
  }

  /** One of this person's own. */
  get(id: string, userId: string): ShareRow | null {
    return this.db.query<ShareRow, [string, string]>("SELECT * FROM shares WHERE id = ? AND user_id = ?").get(id, userId);
  }

  /** Null: this file is shared already. */
  add(s: Pick<ShareRow, "user_id" | "chat_id" | "path" | "title" | "file_id" | "access">): ShareRow | null {
    return this.db.query<ShareRow, [string, string, string, string, string, string | null, string, string, number]>(`
      INSERT INTO shares (id, token, user_id, chat_id, path, title, file_id, access, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT (chat_id, path) DO NOTHING RETURNING *`)
      .get(newId(), newId(TOKEN_LENGTH), s.user_id, s.chat_id, s.path, s.title, s.file_id, s.access, this.now());
  }

  setAccess(id: string, access: Access) {
    this.db.query("UPDATE shares SET access = ? WHERE id = ?").run(access, id);
  }

  /** Shows another state of the file from now on. */
  setFile(id: string, fileId: string, title: string | null) {
    this.db.query("UPDATE shares SET file_id = ?, title = ? WHERE id = ?").run(fileId, title, id);
  }

  /** The link is gone for good. */
  end(id: string) {
    this.db.query("DELETE FROM shares WHERE id = ?").run(id);
  }

  /** A file or a whole folder was deleted. */
  endFiles(chatId: string, path: string) {
    this.db.query("DELETE FROM shares WHERE chat_id = ?1 AND (path = ?2 OR substr(path, 1, length(?2) + 1) = ?2 || '/')").run(chatId, path);
  }

  /** A file or folder has another name: its links stay. (Unless a file of that name is shared from another branch.) */
  moveFiles(chatId: string, from: string, to: string) {
    this.db.query("UPDATE OR IGNORE shares SET path = ?3 || substr(path, length(?2) + 1) WHERE chat_id = ?1 AND (path = ?2 OR substr(path, 1, length(?2) + 1) = ?2 || '/')").run(chatId, from, to);
  }

  people(shareId: string): SharePerson[] {
    return this.db.query<SharePerson, [string]>("SELECT id, email FROM share_people WHERE share_id = ? ORDER BY created_at, rowid").all(shareId);
  }

  /** False: they are on the list already. */
  addPerson(shareId: string, email: string, key: string): boolean {
    return this.db.query("INSERT INTO share_people (id, share_id, email, email_key, created_at) VALUES (?, ?, ?, ?, ?) ON CONFLICT (share_id, email_key) DO NOTHING")
      .run(newId(), shareId, email, key, this.now()).changes > 0;
  }

  removePerson(shareId: string, id: string) {
    this.db.query("DELETE FROM share_people WHERE share_id = ? AND id = ?").run(shareId, id);
  }

  // ---- for whoever has the link ----

  /** The file behind a link, if this visitor may see it now. Every other case is the same null. */
  open(token: string, visitor: { id: string; email_key: string | null } | null, publicLinks: boolean): { path: string; title: string | null; content: string } | null {
    if (!TOKEN.test(token)) return null;
    const s = this.db.query<ShareRow, [string]>("SELECT s.* FROM shares s JOIN users u ON u.id = s.user_id WHERE s.token = ? AND u.disabled = 0").get(token);
    if (!s) return null;
    const allowed = visitor?.id === s.user_id || (s.access === "anyone" ? publicLinks : !!visitor?.email_key && this.isChosen(s.id, visitor.email_key));
    if (!allowed) return null;
    const file = this.db.query<{ content: string }, [string, string]>("SELECT content FROM files WHERE id = ? AND chat_id = ? AND content IS NOT NULL").get(s.file_id, s.chat_id);
    return file && { path: s.path, title: s.title, content: file.content };
  }

  private isChosen(shareId: string, key: string): boolean {
    return this.db.query("SELECT 1 FROM share_people WHERE share_id = ? AND email_key = ?").get(shareId, key) !== null;
  }
}
