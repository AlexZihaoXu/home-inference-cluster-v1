import type { Database } from "bun:sqlite";

/** Migration 20: files of all kinds from the user (state.ts, Upload), and changes that move files or make folders. The images
 * and changes that are there stay as they are. `migrate` has the check of foreign keys off meanwhile: `shares` points at `files`. */
export function migrateUploads(db: Database) {
  const columns = (table: string) => db.query<{ name: string }, []>(`PRAGMA table_info(${table})`).all().map((c) => c.name);
  const has = columns("attachments");
  for (const [name, type] of [["name", "TEXT"], ["info", "TEXT"], ["parent_id", "TEXT REFERENCES attachments(id) ON DELETE CASCADE"], ["part", "TEXT"]] as const) {
    if (!has.includes(name)) db.exec(`ALTER TABLE attachments ADD COLUMN ${name} ${type}`);
  }
  db.exec("CREATE INDEX IF NOT EXISTS attachments_parent ON attachments(parent_id)");
  if (columns("files").includes("to_path")) return;
  // Its list of what can happen to a file grows, and SQLite can't change that in place.
  db.exec(`
    CREATE TABLE files_next (
      id TEXT PRIMARY KEY,
      chat_id TEXT NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
      message_id TEXT NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
      seq INTEGER NOT NULL,
      path TEXT NOT NULL,
      op TEXT NOT NULL CHECK (op IN ('write', 'edit', 'ask', 'delete', 'keep', 'restore', 'move', 'folder')),
      content TEXT,
      size INTEGER NOT NULL DEFAULT 0,
      lines INTEGER NOT NULL DEFAULT 0,
      versions INTEGER,
      ref TEXT,
      created_at INTEGER NOT NULL,
      title TEXT,
      to_path TEXT,
      -- write, restore: what was uploaded, under this name.
      blob_id TEXT,
      by_user INTEGER NOT NULL DEFAULT 0,
      UNIQUE (chat_id, seq)
    );
    INSERT INTO files_next (id, chat_id, message_id, seq, path, op, content, size, lines, versions, ref, created_at, title)
      SELECT id, chat_id, message_id, seq, path, op, content, size, lines, versions, ref, created_at, title FROM files;
    DROP TABLE files;
    ALTER TABLE files_next RENAME TO files;
    CREATE INDEX IF NOT EXISTS files_message ON files(message_id);
  `);
}
