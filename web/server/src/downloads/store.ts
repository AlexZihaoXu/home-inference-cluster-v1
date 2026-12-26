// Links to download one file of a chat, for 24 hours (INF-37). The model makes them, and it reads what strangers wrote: so a link
// opens for nobody but the owner of the chat, signed in, and can't make anything public. The rows hang on the file, the chat and
// the account, and go with them; one that has ended is removed as soon as anyone looks.

import type { Database } from "bun:sqlite";
import { newId } from "../db.ts";

export const DAY_MS = 24 * 3600_000;
/** Of one person at a time: beyond that the ones that end first go. */
const MOST = 200;
const TOKEN_LENGTH = 22;
const TOKEN = /^[A-Za-z0-9]{22}$/;

export interface DownloadRow {
  id: string;
  token: string;
  user_id: string;
  chat_id: string;
  path: string;
  file_id: string | null;
  upload_id: string | null;
  expires_at: number;
}

export class Downloads {
  constructor(private readonly db: Database, private readonly now: () => number = Date.now) {}

  /** For the same state of the same file it's the same link, with its 24 hours from now. */
  add(d: Pick<DownloadRow, "user_id" | "chat_id" | "path" | "file_id" | "upload_id">): DownloadRow {
    this.sweep();
    const until = this.now() + DAY_MS;
    const same = this.db.query<DownloadRow, [number, string, string, string | null, string | null]>(
      "UPDATE downloads SET expires_at = ? WHERE chat_id = ? AND path = ? AND file_id IS ? AND upload_id IS ? RETURNING *",
    ).get(until, d.chat_id, d.path, d.file_id, d.upload_id);
    if (same) return same;
    this.db.query("DELETE FROM downloads WHERE id IN (SELECT id FROM downloads WHERE user_id = ? ORDER BY expires_at DESC, rowid DESC LIMIT -1 OFFSET ?)").run(d.user_id, MOST - 1);
    return this.db.query<DownloadRow, [string, string, string, string, string, string | null, string | null, number]>(
      "INSERT INTO downloads (id, token, user_id, chat_id, path, file_id, upload_id, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?) RETURNING *",
    ).get(newId(), newId(TOKEN_LENGTH), d.user_id, d.chat_id, d.path, d.file_id, d.upload_id, until)!;
  }

  /** Every "no" is the same null. */
  open(token: string, userId: string): DownloadRow | null {
    if (!TOKEN.test(token)) return null;
    this.sweep();
    return this.db.query<DownloadRow, [string, string]>("SELECT * FROM downloads WHERE token = ? AND user_id = ?").get(token, userId);
  }

  /** A file or a whole folder was deleted. */
  endFiles(chatId: string, path: string) {
    this.db.query("DELETE FROM downloads WHERE chat_id = ?1 AND (path = ?2 OR substr(path, 1, length(?2) + 1) = ?2 || '/')").run(chatId, path);
  }
  /** A file or folder has another name: its links stay. */
  moveFiles(chatId: string, from: string, to: string) {
    this.db.query("UPDATE downloads SET path = ?3 || substr(path, length(?2) + 1) WHERE chat_id = ?1 AND (path = ?2 OR substr(path, 1, length(?2) + 1) = ?2 || '/')").run(chatId, from, to);
  }

  sweep() {
    this.db.query("DELETE FROM downloads WHERE expires_at <= ?").run(this.now());
  }
}
