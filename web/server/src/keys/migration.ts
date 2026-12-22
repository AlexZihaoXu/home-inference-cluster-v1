import type { Database } from "bun:sqlite";

/** Migration 16: API keys (INF-11). It stands on its own: nothing else in the database refers to it. */
export function migrateKeys(db: Database) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS api_keys (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      name TEXT NOT NULL,
      hash TEXT NOT NULL UNIQUE, -- SHA-256 of the key; the key itself is nowhere
      tail TEXT NOT NULL, -- its last 4 characters, to tell keys apart
      off INTEGER NOT NULL DEFAULT 0, -- switched off by an admin
      created_at INTEGER NOT NULL,
      last_used_at INTEGER
    );
    CREATE INDEX IF NOT EXISTS api_keys_user ON api_keys(user_id);
  `);
}
