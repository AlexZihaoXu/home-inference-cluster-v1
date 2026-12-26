// The rows of remote sessions: name, folder, computer, last seen. It's all that is kept of them, with when each
// computer was first seen. Every question names the person, so that nobody's row is ever found for someone else.

import type { Database } from "bun:sqlite";
import { newId } from "../db.ts";

export interface RemoteRow {
  id: string;
  user_id: string;
  device_id: string;
  device_name: string;
  device_os: string;
  session_id: string;
  name: string;
  folder: string;
  created_at: number;
  seen_at: number;
  /** Of the computer. */
  first_seen_at: number;
  /** When this person first opened a session of it on the page. */
  paired_at: number | null;
}
export interface Device { id: string; name: string; os: string }
export interface Session { id: string; name: string; folder: string }

/** Rows one person can have; then the oldest that aren't live go. */
export const MAX_ROWS = 200;

/** Our id of a computer. The same computer of two people has two, and pi's own is known only to pi. */
export const deviceId = (userId: string, id: string) => new Bun.CryptoHasher("sha256").update(JSON.stringify([userId, id])).digest("hex").slice(0, 32);

/** A computer counts as new for so long, or until its person opens a session of it: who only looks knows it too. */
export const NEW_MS = 24 * 60 * 60_000;

const ROWS = "SELECT * FROM remote_sessions JOIN remote_devices USING (user_id, device_id)";

export class RemoteRows {
  constructor(private readonly db: Database, private readonly now: () => number = Date.now) {}

  /** The last seen first. */
  of(userId: string): RemoteRow[] {
    return this.db.query<RemoteRow, [string]>(`${ROWS} WHERE user_id = ? ORDER BY seen_at DESC, remote_sessions.rowid DESC`).all(userId);
  }

  get(userId: string, id: string): RemoteRow | null {
    return this.db.query<RemoteRow, [string, string]>(`${ROWS} WHERE user_id = ? AND id = ?`).get(userId, id);
  }

  ofDevice(userId: string, device: string): RemoteRow[] {
    return this.db.query<RemoteRow, [string, string]>(`${ROWS} WHERE user_id = ? AND device_id = ?`).all(userId, device);
  }

  find(userId: string, device: string, session: string): RemoteRow | null {
    return this.db.query<RemoteRow, [string, string, string]>(`${ROWS} WHERE user_id = ? AND device_id = ? AND session_id = ?`).get(userId, device, session);
  }

  /** The row of a session that is live now, made when it's the first time. `device.id`: ours. */
  seenNow(userId: string, device: Device, session: Session): RemoteRow {
    return this.db.transaction(() => {
      this.db.query("INSERT INTO remote_devices (user_id, device_id, first_seen_at) VALUES (?, ?, ?) ON CONFLICT DO NOTHING").run(userId, device.id, this.now());
      this.db.query(`
        INSERT INTO remote_sessions (id, user_id, device_id, device_name, device_os, session_id, name, folder, created_at, seen_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?9)
        ON CONFLICT (user_id, device_id, session_id) DO UPDATE SET name = ?7, folder = ?8, seen_at = ?9`)
        .run(newId(), userId, device.id, device.name, device.os, session.id, session.name, session.folder, this.now());
      // A computer has one name, also in its older rows.
      this.db.query("UPDATE remote_sessions SET device_name = ?, device_os = ? WHERE user_id = ? AND device_id = ?").run(device.name, device.os, userId, device.id);
      return this.find(userId, device.id, session.id)!;
    }).immediate();
  }

  isNew = (row: RemoteRow) => row.paired_at === null && this.now() - row.first_seen_at < NEW_MS;

  /** Its person opened it, and saw that it was new. Whether that is news. */
  known(row: RemoteRow): boolean {
    return row.paired_at === null && this.db.query("UPDATE remote_devices SET paired_at = ? WHERE user_id = ? AND device_id = ? AND paired_at IS NULL").run(this.now(), row.user_id, row.device_id).changes > 0;
  }

  /** HIC was removed from it: the next time it's a new computer. Without rows alone it isn't, or it would be one each time the list was empty. */
  forget(userId: string, device: string) {
    this.db.query("DELETE FROM remote_devices WHERE user_id = ? AND device_id = ?").run(userId, device);
  }

  /** Those over the limit, without the live ones: the ids of what went. */
  trim(userId: string, live: (id: string) => boolean): string[] {
    const over = this.of(userId).slice(MAX_ROWS).filter((r) => !live(r.id)).map((r) => r.id);
    this.remove(userId, over);
    return over;
  }

  /** What live sessions are called now, and that they were there. */
  keep(rows: ReadonlyArray<Pick<RemoteRow, "id" | "name">>) {
    if (!rows.length) return;
    this.db.transaction(() => {
      for (const r of rows) this.db.query("UPDATE remote_sessions SET name = ?, seen_at = ? WHERE id = ?").run(r.name, this.now(), r.id);
    }).immediate();
  }

  remove(userId: string, ids: readonly string[]) {
    if (!ids.length) return;
    this.db.transaction(() => {
      for (const id of ids) this.db.query("DELETE FROM remote_sessions WHERE user_id = ? AND id = ?").run(userId, id);
    }).immediate();
  }
}
