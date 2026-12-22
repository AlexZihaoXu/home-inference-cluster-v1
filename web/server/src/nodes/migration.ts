import type { Database } from "bun:sqlite";

/** Migration 13: compute nodes (INF-10). */
export function migrateNodes(db: Database) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS nodes (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL, -- '': it goes by the name it gives itself
      address TEXT NOT NULL,
      place TEXT NOT NULL UNIQUE, -- the address without http or https (address.ts)
      paused INTEGER NOT NULL DEFAULT 0,
      web INTEGER NOT NULL DEFAULT 0, -- the web tools may send their requests through it
      removing INTEGER NOT NULL DEFAULT 0, -- goes as soon as its last reply is written
      -- Encrypted (secrets.ts). Without an inference key it's there for web access only.
      key_inference TEXT,
      key_admin TEXT,
      key_web TEXT,
      created_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS node_changes (
      id INTEGER PRIMARY KEY,
      at INTEGER NOT NULL,
      user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
      node_id TEXT NOT NULL,
      node_name TEXT NOT NULL,
      what TEXT NOT NULL
    );
  `);
  const has = (table: string, column: string) => db.query<{ name: string }, []>(`PRAGMA table_info(${table})`).all().some((c) => c.name === column);
  // The node that wrote in a chat last: it may still know the conversation.
  if (!has("chats", "node_id")) db.exec("ALTER TABLE chats ADD COLUMN node_id TEXT REFERENCES nodes(id) ON DELETE SET NULL");
  // Which node a use was on. It stays when the node goes.
  if (!has("usage_lines", "node_id")) db.exec("ALTER TABLE usage_lines ADD COLUMN node_id TEXT");
  db.exec(`
    DROP INDEX IF EXISTS usage_lines_what;
    CREATE UNIQUE INDEX usage_lines_what ON usage_lines(user_id, category, model, ifnull(key_id, ''), ifnull(node_id, '')) WHERE user_id IS NOT NULL;
  `);
}
