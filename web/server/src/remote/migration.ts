import type { Database } from "bun:sqlite";

/** Migration 18: pi sessions shown on the Code page (remote/). Only the row, and
 * since when a computer is known: what happens in a session is stored nowhere. */
export function migrateRemote(db: Database) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS remote_sessions (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      device_id TEXT NOT NULL, -- ours, made from pi's and the person (rows.ts)
      device_name TEXT NOT NULL,
      device_os TEXT NOT NULL,
      session_id TEXT NOT NULL, -- pi's
      name TEXT NOT NULL,
      folder TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      seen_at INTEGER NOT NULL,
      UNIQUE (user_id, device_id, session_id)
    );
    CREATE TABLE IF NOT EXISTS remote_devices (
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      device_id TEXT NOT NULL,
      first_seen_at INTEGER NOT NULL,
      paired_at INTEGER, -- when its person first opened a session of it on the page (once: wrote to it, or when it got a code)
      PRIMARY KEY (user_id, device_id)
    );
  `);
}
