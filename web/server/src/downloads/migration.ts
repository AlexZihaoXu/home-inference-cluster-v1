import type { Database } from "bun:sqlite";

/** Migration 29: links with an end (INF-37). A share can have one; and links to download a file that only work for its owner
 * (downloads/store.ts). */
export function migrateDownloads(db: Database) {
  const has = db.query<{ name: string }, []>("PRAGMA table_info(shares)").all().map((c) => c.name);
  // Null: until it's turned off.
  if (!has.includes("expires_at")) db.exec("ALTER TABLE shares ADD COLUMN expires_at INTEGER");
  db.exec(`
    CREATE TABLE IF NOT EXISTS downloads (
      id TEXT PRIMARY KEY,
      token TEXT NOT NULL UNIQUE,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      chat_id TEXT NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
      path TEXT NOT NULL,
      -- The change whose text it gives, or what was uploaded or made. Neither ever changes.
      file_id TEXT REFERENCES files(id) ON DELETE CASCADE,
      upload_id TEXT REFERENCES attachments(id) ON DELETE CASCADE,
      expires_at INTEGER NOT NULL,
      CHECK ((file_id IS NULL) <> (upload_id IS NULL))
    );
    CREATE INDEX IF NOT EXISTS downloads_user ON downloads(user_id);
    CREATE INDEX IF NOT EXISTS downloads_chat ON downloads(chat_id);
    CREATE INDEX IF NOT EXISTS downloads_file ON downloads(file_id);
    CREATE INDEX IF NOT EXISTS downloads_upload ON downloads(upload_id);
  `);
}
