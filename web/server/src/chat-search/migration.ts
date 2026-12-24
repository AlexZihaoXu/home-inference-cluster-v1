import type { Database } from "bun:sqlite";

/** Migration 22: what a search of someone's other chats found (finder.ts), and in which chats they allowed it for good.
 * No text is copied: a row says where it stands. So it goes with the chat it's from, here and in every copy of the database. */
export function migrateChatFinds(db: Database) {
  const has = db.query<{ name: string }, []>("PRAGMA table_info(chats)").all().some((c) => c.name === "search_allowed_at");
  // Only its owner's click sets it (approvals.ts). A copy of the chat starts without.
  if (!has) db.exec("ALTER TABLE chats ADD COLUMN search_allowed_at INTEGER");
  // (Its own columns by the table's name: an UPDATE in a trigger takes no alias, which only shows when a later step alters a table.)
  const where = "chats.id <> OLD.id AND chats.keep_id IS NOT NULL AND chats.id IN (SELECT chat_id FROM chat_finds WHERE from_chat_id = OLD.id)";
  db.exec(`
    CREATE TABLE IF NOT EXISTS chat_finds (
      chat_id TEXT NOT NULL REFERENCES chats(id) ON DELETE CASCADE, -- where it was asked for
      message_id TEXT NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
      set_id TEXT NOT NULL, -- one call of a tool
      position INTEGER NOT NULL,
      from_chat_id TEXT NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
      from_message_id TEXT NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
      start INTEGER NOT NULL,
      stop INTEGER NOT NULL,
      PRIMARY KEY (chat_id, set_id, position)
    );
    CREATE INDEX IF NOT EXISTS chat_finds_message ON chat_finds(message_id);
    CREATE INDEX IF NOT EXISTS chat_finds_from ON chat_finds(from_chat_id);
    CREATE INDEX IF NOT EXISTS chat_finds_from_message ON chat_finds(from_message_id);
    -- Nodes remember conversations as they were sent, with what was found in them. When a chat goes, they forget those that
    -- found something in it, and know them by a new id from then on. (0: these chats stay in the backups.)
    CREATE TRIGGER IF NOT EXISTS chats_found_in BEFORE DELETE ON chats BEGIN
      INSERT OR IGNORE INTO forgotten (keep_id, chat_id, at, backups)
        SELECT chats.keep_id, chats.id, CAST(unixepoch('subsec') * 1000 AS INTEGER), 0 FROM chats WHERE ${where};
      INSERT OR IGNORE INTO forgotten_nodes (keep_id, node_id)
        SELECT chats.keep_id, n.id FROM chats JOIN nodes n ON n.key_inference IS NOT NULL WHERE ${where};
      UPDATE chats SET keep_id = lower(hex(randomblob(16))) WHERE ${where};
    END;
  `);
}
