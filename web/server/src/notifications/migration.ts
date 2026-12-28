import type { Database } from "bun:sqlite";

/** Migration 25: notifications (INF-29). Which browsers get them, and what each person wants. A notification itself is stored nowhere. */
export function migrateNotifications(db: Database) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS push_devices (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      -- A device goes with its login, however that ends.
      login TEXT NOT NULL UNIQUE REFERENCES sessions(token_hash) ON DELETE CASCADE,
      endpoint TEXT NOT NULL UNIQUE, -- where the browser's maker takes them
      p256dh TEXT NOT NULL, -- the browser's public key, and the secret beside it: only this browser can read what is sent
      auth TEXT NOT NULL,
      name TEXT NOT NULL,
      added INTEGER NOT NULL,
      last_ok INTEGER
    );
    CREATE INDEX IF NOT EXISTS push_devices_user ON push_devices(user_id);
    -- No row: as it is at first.
    CREATE TABLE IF NOT EXISTS notification_settings (
      user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
      pi_question INTEGER NOT NULL DEFAULT 1,
      pi_done INTEGER NOT NULL DEFAULT 1,
      pi_message INTEGER NOT NULL DEFAULT 1,
      names INTEGER NOT NULL DEFAULT 0
    );
    -- What this server signs with. One row; the private half is encrypted (nodes/secrets.ts).
    CREATE TABLE IF NOT EXISTS push_key (id INTEGER PRIMARY KEY CHECK (id = 1), public TEXT NOT NULL, private TEXT NOT NULL);
  `);
}

/** Migration 33: one for the answers in chats; and of pi's ends only the failed ones are told, as its agent tells the others itself. */
export function migrateChatNotifications(db: Database) {
  const has = new Set(db.query<{ name: string }, []>("PRAGMA table_info(notification_settings)").all().map((c) => c.name));
  if (has.has("pi_done")) db.exec("ALTER TABLE notification_settings RENAME COLUMN pi_done TO pi_error");
  if (!has.has("chat_done")) db.exec("ALTER TABLE notification_settings ADD COLUMN chat_done INTEGER NOT NULL DEFAULT 1");
}

/** Migration 34: one for admins, when a node is offline and when it's back. */
export function migrateNodeNotifications(db: Database) {
  const has = db.query<{ name: string }, []>("PRAGMA table_info(notification_settings)").all().some((c) => c.name === "node_down");
  if (!has) db.exec("ALTER TABLE notification_settings ADD COLUMN node_down INTEGER NOT NULL DEFAULT 1");
}
