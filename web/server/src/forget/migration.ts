import type { Database } from "bun:sqlite";

/** Migration 21: what is left to do about deleted chats (forgotten.ts). By triggers, so that no way to delete a chat can leave it
 * out, also not when it goes with its account: the note is in the same transaction as the deletion. */
export function migrateForgotten(db: Database) {
  const has = db.query<{ name: string }, []>("PRAGMA table_info(chats)").all().some((c) => c.name === "keep_id");
  if (!has) db.exec("ALTER TABLE chats ADD COLUMN keep_id TEXT");
  db.exec(`
    UPDATE chats SET keep_id = lower(hex(randomblob(16))) WHERE keep_id IS NULL;
    CREATE TABLE IF NOT EXISTS forgotten (
      keep_id TEXT PRIMARY KEY, -- what nodes know the chat by: random, made for this
      chat_id TEXT NOT NULL,
      at INTEGER NOT NULL,
      backups INTEGER NOT NULL -- 1: may still be in a copy
    );
    -- The nodes that weren't told yet.
    CREATE TABLE IF NOT EXISTS forgotten_nodes (
      keep_id TEXT NOT NULL REFERENCES forgotten(keep_id) ON DELETE CASCADE,
      node_id TEXT NOT NULL REFERENCES nodes(id) ON DELETE CASCADE,
      PRIMARY KEY (keep_id, node_id)
    );
    CREATE INDEX IF NOT EXISTS forgotten_nodes_node ON forgotten_nodes(node_id);
    CREATE TRIGGER IF NOT EXISTS chats_keep_id AFTER INSERT ON chats WHEN NEW.keep_id IS NULL BEGIN
      UPDATE chats SET keep_id = lower(hex(randomblob(16))) WHERE id = NEW.id;
    END;
    CREATE TRIGGER IF NOT EXISTS chats_forgotten AFTER DELETE ON chats WHEN OLD.keep_id IS NOT NULL BEGIN
      INSERT OR IGNORE INTO forgotten (keep_id, chat_id, at, backups)
        VALUES (OLD.keep_id, OLD.id, CAST(unixepoch('subsec') * 1000 AS INTEGER), OLD.incognito = 0);
      INSERT OR IGNORE INTO forgotten_nodes (keep_id, node_id) SELECT OLD.keep_id, id FROM nodes WHERE key_inference IS NOT NULL;
    END;
  `);
}
