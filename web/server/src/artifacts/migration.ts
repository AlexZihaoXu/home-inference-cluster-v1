import type { Database } from "bun:sqlite";

/** Migration 23: artifacts (INF-22). They belong to a person and not to a chat, so a deleted chat only takes itself out of them:
 * the ids below go by themselves, and a chat's title is never copied here. What a deleted artifact leaves to do in the backups is
 * noted by a trigger, as for chats (forget/migration.ts); no node ever knew of it. */
export function migrateArtifacts(db: Database) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS artifacts (
      id TEXT PRIMARY KEY, -- "art" and 16 letters or digits, so never a chat's
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      title TEXT NOT NULL,
      name TEXT NOT NULL, -- a file's, whose ending says what it is
      chat_id TEXT REFERENCES chats(id) ON DELETE SET NULL, -- where it began
      version INTEGER NOT NULL, -- the newest
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS artifacts_user ON artifacts(user_id, updated_at);
    CREATE INDEX IF NOT EXISTS artifacts_chat ON artifacts(chat_id);
    CREATE TABLE IF NOT EXISTS artifact_versions (
      artifact_id TEXT NOT NULL REFERENCES artifacts(id) ON DELETE CASCADE,
      n INTEGER NOT NULL,
      name TEXT NOT NULL, -- the file's then
      content TEXT NOT NULL,
      size INTEGER NOT NULL,
      lines INTEGER NOT NULL,
      added INTEGER, -- lines, against the version before
      removed INTEGER,
      note TEXT, -- what changed, in a line
      source TEXT NOT NULL CHECK (source IN ('chat', 'session', 'hand', 'key')),
      chat_id TEXT REFERENCES chats(id) ON DELETE SET NULL, -- chat, hand
      message_id TEXT REFERENCES messages(id) ON DELETE SET NULL,
      restored INTEGER, -- hand: this version again; null: saved from a chat
      key_id TEXT REFERENCES api_keys(id) ON DELETE SET NULL, -- session, key
      device_id TEXT, -- session: ours, as in remote_sessions
      device_name TEXT,
      session_id TEXT, -- pi's
      session_name TEXT,
      folder TEXT,
      created_at INTEGER NOT NULL,
      PRIMARY KEY (artifact_id, n)
    );
    CREATE INDEX IF NOT EXISTS artifact_versions_chat ON artifact_versions(chat_id);
    CREATE INDEX IF NOT EXISTS artifact_versions_message ON artifact_versions(message_id);
    CREATE INDEX IF NOT EXISTS artifact_versions_key ON artifact_versions(key_id);
    -- A state of a chat's file that has the text of a version: published from there, or brought in.
    CREATE TABLE IF NOT EXISTS artifact_files (
      file_id TEXT PRIMARY KEY REFERENCES files(id) ON DELETE CASCADE,
      artifact_id TEXT NOT NULL REFERENCES artifacts(id) ON DELETE CASCADE,
      n INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS artifact_files_artifact ON artifact_files(artifact_id);
    CREATE TRIGGER IF NOT EXISTS artifacts_forgotten AFTER DELETE ON artifacts BEGIN
      INSERT INTO forgotten (keep_id, chat_id, at, backups) VALUES (lower(hex(randomblob(16))), OLD.id, CAST(unixepoch('subsec') * 1000 AS INTEGER), 1);
    END;
  `);
}
