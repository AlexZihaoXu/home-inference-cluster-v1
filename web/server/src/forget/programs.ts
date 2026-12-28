// What requests with an API key (pi, other programs) leave on the nodes, so that it goes again.
//
// A node saves a conversation on its disk only under a name, so that it can be told to forget it. Programs give their
// conversations no name, and needn't. So each key gets a random one here, and a new one every hour. What goes on moves to the
// newer name, as a node keeps what any name still leads to; what doesn't go on has only its old one. That one is forgotten
// 23 hours after its last request, so everything is gone a day after it was last used, and at once when the key is deleted.
//
// Kept are the key's id, the name and two times: nothing of what was asked. The rest is as with chats (forgotten.ts): a trigger
// notes each name that goes, in the same transaction, also when it goes with its key or account.

import type { Database } from "bun:sqlite";

/** One name is used for so long. */
const EACH_MS = 3600_000;
/** And forgotten so long after its last request. With EACH_MS: a day at most. */
const KEEP_MS = 23 * 3600_000;

/** Migration 32. */
export function migratePrograms(db: Database) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS key_names (
      keep_id TEXT PRIMARY KEY, -- what nodes know it by: random, made for this
      key_id TEXT NOT NULL REFERENCES api_keys(id) ON DELETE CASCADE,
      since INTEGER NOT NULL,
      used_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS key_names_key ON key_names(key_id, since);
    CREATE TRIGGER IF NOT EXISTS key_names_forgotten AFTER DELETE ON key_names BEGIN
      INSERT OR IGNORE INTO forgotten (keep_id, chat_id, at, backups) VALUES (OLD.keep_id, '', CAST(unixepoch('subsec') * 1000 AS INTEGER), 0);
      INSERT OR IGNORE INTO forgotten_nodes (keep_id, node_id) SELECT OLD.keep_id, id FROM nodes WHERE key_inference IS NOT NULL;
    END;
  `);
}

export class ProgramNames {
  constructor(private readonly db: Database, private readonly now: () => number = Date.now) {}

  /** For a request that begins now. The key has to be there still. */
  of(key: string): string {
    const now = this.now();
    // (Not one from the future either: the clock may have been set back.)
    const had = this.db.query<{ keep: string }, [string, number, number]>("SELECT keep_id AS keep FROM key_names WHERE key_id = ? AND since > ? AND since <= ? ORDER BY since DESC LIMIT 1").get(key, now - EACH_MS, now);
    if (had) {
      this.db.query("UPDATE key_names SET used_at = ? WHERE keep_id = ?").run(now, had.keep);
      return had.keep;
    }
    const keep = crypto.randomUUID().replaceAll("-", "");
    this.db.query("INSERT INTO key_names (keep_id, key_id, since, used_at) VALUES (?, ?, ?, ?)").run(keep, key, now, now);
    return keep;
  }

  /** Every half a minute, before the nodes are told. */
  sweep() {
    const now = this.now();
    this.db.query("DELETE FROM key_names WHERE used_at <= ? OR used_at > ?").run(now - KEEP_MS, now + EACH_MS);
  }
}
