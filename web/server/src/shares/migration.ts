import type { Database } from "bun:sqlite";

/** Migration 24: a share is for a chat's file or for an artifact (INF-24). SQLite can't take NOT NULL off a column in place, so the
 * table is made anew. `migrate` has the check of foreign keys off meanwhile: `share_people` points here. */
export function migrateArtifactShares(db: Database) {
  const columns = db.query<{ name: string }, []>("PRAGMA table_info(shares)").all().map((c) => c.name);
  if (columns.includes("artifact_id")) return;
  db.exec(`
    CREATE TABLE shares_next (
      id TEXT PRIMARY KEY,
      token TEXT NOT NULL UNIQUE,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      -- A chat's file: which one, and the change whose text it shows. A change never changes, so the share stays as it was.
      chat_id TEXT REFERENCES chats(id) ON DELETE CASCADE,
      path TEXT,
      file_id TEXT REFERENCES files(id) ON DELETE CASCADE,
      -- Or an artifact, and the version that the link stays on; null: always the newest.
      artifact_id TEXT UNIQUE REFERENCES artifacts(id) ON DELETE CASCADE,
      version INTEGER,
      -- What it was called when it was shared; for an artifact only with a version, else it's the present one.
      title TEXT,
      access TEXT NOT NULL CHECK (access IN ('people', 'anyone')),
      created_at INTEGER NOT NULL,
      UNIQUE (chat_id, path),
      CHECK (CASE WHEN artifact_id IS NULL
        THEN chat_id IS NOT NULL AND path IS NOT NULL AND file_id IS NOT NULL AND version IS NULL
        ELSE chat_id IS NULL AND path IS NULL AND file_id IS NULL AND (version IS NULL) = (title IS NULL) END)
    );
    INSERT INTO shares_next (rowid, id, token, user_id, chat_id, path, title, file_id, access, created_at)
      SELECT rowid, id, token, user_id, chat_id, path, title, file_id, access, created_at FROM shares;
    DROP TABLE shares;
    ALTER TABLE shares_next RENAME TO shares;
    CREATE INDEX shares_user ON shares(user_id);
    CREATE INDEX shares_file ON shares(file_id);
  `);
}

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
