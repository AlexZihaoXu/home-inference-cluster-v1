import type { Database } from "bun:sqlite";

/** Migration 15: files that others may open by a link (shares/store.ts). It needs only `users`, `chats` and `files`. */
export function migrateShares(db: Database) {
  db.exec(`
    -- One for each file (by name) of a chat; no row: not shared.
    CREATE TABLE IF NOT EXISTS shares (
      id TEXT PRIMARY KEY,
      token TEXT NOT NULL UNIQUE,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      chat_id TEXT NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
      path TEXT NOT NULL,
      title TEXT,
      -- The change whose text it shows. A change never changes, so the share stays as it was.
      file_id TEXT NOT NULL REFERENCES files(id) ON DELETE CASCADE,
      access TEXT NOT NULL CHECK (access IN ('people', 'anyone')),
      created_at INTEGER NOT NULL,
      UNIQUE (chat_id, path)
    );
    CREATE INDEX IF NOT EXISTS shares_user ON shares(user_id);
    CREATE INDEX IF NOT EXISTS shares_file ON shares(file_id);
    -- Whom the owner chose, by the email address they typed: whether it has an account isn't looked up.
    CREATE TABLE IF NOT EXISTS share_people (
      id TEXT PRIMARY KEY,
      share_id TEXT NOT NULL REFERENCES shares(id) ON DELETE CASCADE,
      email TEXT NOT NULL,
      email_key TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      UNIQUE (share_id, email_key)
    );
    CREATE INDEX IF NOT EXISTS share_people_email ON share_people(email_key);
  `);
}
