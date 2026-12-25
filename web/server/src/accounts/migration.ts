import type { Database } from "bun:sqlite";

/** Migration 6: accounts. Existing users keep their row, without an email. */
export function migrateAccounts(db: Database) {
  const cols = db.query<{ name: string }, []>("PRAGMA table_info(users)").all().map((c) => c.name);
  const add = {
    email: "TEXT",
    email_key: "TEXT",
    role: "TEXT NOT NULL DEFAULT 'user' CHECK (role IN ('admin', 'user'))",
    disabled: "INTEGER NOT NULL DEFAULT 0",
    last_used_at: "INTEGER",
  };
  for (const [name, type] of Object.entries(add)) if (!cols.includes(name)) db.exec(`ALTER TABLE users ADD COLUMN ${name} ${type}`);
  db.exec(`
    CREATE UNIQUE INDEX IF NOT EXISTS users_email ON users(email_key);
    -- How someone signs in. kind 'password': secret is the argon2id hash. An outside provider (later): kind is its name
    -- and subject the person's id there.
    CREATE TABLE IF NOT EXISTS sign_in_methods (
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      kind TEXT NOT NULL,
      subject TEXT,
      secret TEXT,
      created_at INTEGER NOT NULL,
      PRIMARY KEY (user_id, kind),
      UNIQUE (kind, subject)
    );
    CREATE TABLE IF NOT EXISTS sessions (
      token_hash TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      created_at INTEGER NOT NULL,
      expires_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS sessions_user ON sessions(user_id);
    CREATE TABLE IF NOT EXISTS invites (
      id TEXT PRIMARY KEY,
      token_hash TEXT NOT NULL UNIQUE,
      email TEXT,
      created_by TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      created_at INTEGER NOT NULL,
      expires_at INTEGER NOT NULL
    );
    -- Images of removed accounts, until they're gone from the disk too.
    CREATE TABLE IF NOT EXISTS files_to_remove (file TEXT PRIMARY KEY);
    CREATE INDEX IF NOT EXISTS attachments_user ON attachments(user_id);
  `);
}

/** Migration 9: only admins make accounts, with a temporary password; invite links are gone. */
export function migrateTemporaryPasswords(db: Database) {
  const cols = db.query<{ name: string }, []>("PRAGMA table_info(users)").all().map((c) => c.name);
  if (!cols.includes("must_change_password")) db.exec("ALTER TABLE users ADD COLUMN must_change_password INTEGER NOT NULL DEFAULT 0");
  db.exec("DROP TABLE IF EXISTS invites");
}

/** Migration 17: who may sign in with Google (allowed.ts). Not used where people have passwords. */
export function migrateAllowed(db: Database) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS allowed_people (
      id TEXT PRIMARY KEY,
      email TEXT NOT NULL UNIQUE, -- as listedEmail() writes it
      note TEXT NOT NULL DEFAULT '', -- who it is, for the admins
      added_by TEXT, -- a user's id, also after that account is gone; NULL: from the server's command
      created_at INTEGER NOT NULL
    );
  `);
}

/** Migration 27: each person's time zone, and the notes with the time for the model (clock.ts). */
export function migrateClock(db: Database) {
  const has = (table: string, column: string) => db.query<{ name: string }, []>(`PRAGMA table_info(${table})`).all().some((c) => c.name === column);
  if (!has("users", "time_zone")) db.exec("ALTER TABLE users ADD COLUMN time_zone TEXT"); // NULL: their device's
  if (!has("messages", "clock")) db.exec("ALTER TABLE messages ADD COLUMN clock TEXT");
}

/** Migration 19: whether answers to someone's API keys come at an even pace (outside/even.ts). On until they turn it off. */
export function migrateEvenApi(db: Database) {
  const cols = db.query<{ name: string }, []>("PRAGMA table_info(users)").all().map((c) => c.name);
  if (!cols.includes("even_api")) db.exec("ALTER TABLE users ADD COLUMN even_api INTEGER NOT NULL DEFAULT 1");
}
