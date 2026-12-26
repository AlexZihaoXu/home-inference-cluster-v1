// Shared links: to one file of a chat, as it was when it was shared (INF-6), or to an artifact, always its newest version unless
// the owner says that the link stays on one (INF-24). Off is no row at all, so nothing is left of a link that was turned off. The
// rows hang on the file and the chat, or on the artifact, and on the account, and go with them.

import type { Database } from "bun:sqlite";
import { newId } from "../db.ts";

/** Who may open it, besides the owner. */
export type Access = "people" | "anyone";
interface Row {
  id: string;
  token: string;
  user_id: string;
  access: Access;
  created_at: number;
  /** The link ends then; null: when it's turned off. */
  expires_at: number | null;
}
export interface FileShare extends Row {
  chat_id: string;
  path: string;
  title: string | null;
  file_id: string;
  artifact_id: null;
}
/** `version` and the title it had then: the link stays on that one. Both null: it shows the newest. */
export interface ArtifactShare extends Row {
  chat_id: null;
  path: null;
  title: string | null;
  file_id: null;
  artifact_id: string;
  version: number | null;
}
export type ShareRow = FileShare | ArtifactShare;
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

  /** Links whose time is over are gone like those that were turned off. Each way to a row asks this first. */
  sweep() {
    this.db.query("DELETE FROM shares WHERE expires_at <= ?").run(this.now());
  }

  inHours(hours: number): number {
    return this.now() + hours * 3600_000;
  }
  setEnd(id: string, at: number | null) {
    this.db.query("UPDATE shares SET expires_at = ? WHERE id = ?").run(at, id);
  }

  // ---- for the owner ----

  /** Newest first. */
  of(userId: string): ShareRow[] {
    this.sweep();
    return this.db.query<ShareRow, [string]>("SELECT * FROM shares WHERE user_id = ? ORDER BY created_at DESC, rowid DESC").all(userId);
  }

  ofChat(chatId: string): FileShare[] {
    this.sweep();
    return this.db.query<FileShare, [string]>("SELECT * FROM shares WHERE chat_id = ? ORDER BY path").all(chatId);
  }

  /** One of this person's own. */
  get(id: string, userId: string): ShareRow | null {
    this.sweep();
    return this.db.query<ShareRow, [string, string]>("SELECT * FROM shares WHERE id = ? AND user_id = ?").get(id, userId);
  }

  /** Null: this file is shared already. */
  add(s: Pick<FileShare, "user_id" | "chat_id" | "path" | "title" | "file_id" | "access">): FileShare | null {
    this.sweep();
    return this.db.query<FileShare, [string, string, string, string, string, string | null, string, string, number]>(`
      INSERT INTO shares (id, token, user_id, chat_id, path, title, file_id, access, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT (chat_id, path) DO NOTHING RETURNING *`)
      .get(newId(), newId(TOKEN_LENGTH), s.user_id, s.chat_id, s.path, s.title, s.file_id, s.access, this.now());
  }

  ofArtifact(artifactId: string): ArtifactShare | null {
    this.sweep();
    return this.db.query<ArtifactShare, [string]>("SELECT * FROM shares WHERE artifact_id = ?").get(artifactId);
  }

  /** Null: this artifact is shared already. */
  addArtifact(userId: string, artifactId: string, access: Access): ArtifactShare | null {
    this.sweep();
    return this.db.query<ArtifactShare, [string, string, string, string, string, number]>(`
      INSERT INTO shares (id, token, user_id, artifact_id, access, created_at) VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT (artifact_id) DO NOTHING RETURNING *`)
      .get(newId(), newId(TOKEN_LENGTH), userId, artifactId, access, this.now());
  }

  /** The link stays on this version from now on, or shows the newest again (null). False: that version isn't there. */
  stayOn(s: ArtifactShare, version: number | null): boolean {
    if (version === null) return this.db.query("UPDATE shares SET version = NULL, title = NULL WHERE id = ?").run(s.id).changes > 0;
    return this.db.query(`UPDATE shares SET version = ?2, title = (SELECT title FROM artifacts WHERE id = shares.artifact_id)
      WHERE id = ?1 AND EXISTS (SELECT 1 FROM artifact_versions v WHERE v.artifact_id = shares.artifact_id AND v.n = ?2)`).run(s.id, version).changes > 0;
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

  /** What is behind a link, if this visitor may see it now. Every other case is the same null. */
  open(token: string, visitor: { id: string; email_key: string | null } | null, publicLinks: boolean): { path: string; title: string | null; content: string } | null {
    if (!TOKEN.test(token)) return null;
    this.sweep();
    const s = this.db.query<ShareRow, [string]>("SELECT s.* FROM shares s JOIN users u ON u.id = s.user_id WHERE s.token = ? AND u.disabled = 0").get(token);
    if (!s) return null;
    const allowed = visitor?.id === s.user_id || (s.access === "anyone" ? publicLinks : !!visitor?.email_key && this.isChosen(s.id, visitor.email_key));
    if (!allowed) return null;
    if (s.artifact_id !== null) {
      // The version's own file name: its ending says what that text is.
      const v = this.db.query<{ path: string; title: string; content: string }, [string, number | null, string | null]>(`
        SELECT v.name AS path, coalesce(?3, a.title) AS title, v.content FROM artifacts a JOIN artifact_versions v ON v.artifact_id = a.id AND v.n = coalesce(?2, a.version) WHERE a.id = ?1`)
        .get(s.artifact_id, s.version, s.title);
      return v && { ...v, title: v.title === v.path ? null : v.title };
    }
    const file = this.db.query<{ content: string }, [string, string]>("SELECT content FROM files WHERE id = ? AND chat_id = ? AND content IS NOT NULL").get(s.file_id, s.chat_id);
    return file && { path: s.path, title: s.title, content: file.content };
  }

  private isChosen(shareId: string, key: string): boolean {
    return this.db.query("SELECT 1 FROM share_people WHERE share_id = ? AND email_key = ?").get(shareId, key) !== null;
  }
}
