// Who used how many tokens (INF-9): one row for each model request that reached the node, written by node-queue.ts.
// Numbers only: nothing here says what a request was about, or which chat it came from.
//
// What rows have in common (person, category, key, model, node) is a line of its own, `usage_lines`. A report adds up one line
// after the other through one index, which stays fast with a million rows; and a removed account is a few lines to change.

import type { Database } from "bun:sqlite";

export type Category = "chat" | "title" | "key";

/** Whose request it is, and what for. */
export interface Use {
  /** The account; without one it counts for the totals only. */
  person?: string;
  category: Category;
  /** Category "key": the API key it came with. */
  key?: { id: string; name: string };
  model: string;
  /** The id of the node that did the work. */
  node?: string;
}

/** What a request has used so far. */
export interface Count {
  /** All of the prompt, of which `cached` were still known to the node. */
  input: number;
  cached: number;
  /** Of the cached ones, those the node loaded from its disk; the others were still in memory. Null: the node doesn't say. */
  disk?: number | null;
  /** Everything written: thinking, answer and tool calls. */
  output: number;
  /** The thinking in it, if the node says. */
  thinking: number | null;
  /** Counted here, because the node's own numbers didn't come (the reply was stopped or broke off). */
  estimated: boolean;
}

export function migrateUsage(db: Database) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS usage_lines (
      id INTEGER PRIMARY KEY,
      user_id TEXT REFERENCES users(id) ON DELETE SET NULL, -- NULL: a removed account
      category TEXT NOT NULL CHECK (category IN ('chat', 'title', 'key')),
      key_id TEXT,
      key_name TEXT,
      model TEXT NOT NULL
    );
    CREATE UNIQUE INDEX IF NOT EXISTS usage_lines_what ON usage_lines(user_id, category, model, ifnull(key_id, '')) WHERE user_id IS NOT NULL;
    CREATE TABLE IF NOT EXISTS usage (
      id INTEGER PRIMARY KEY,
      line INTEGER NOT NULL REFERENCES usage_lines(id),
      at INTEGER NOT NULL,
      input INTEGER NOT NULL,
      cached INTEGER NOT NULL,
      output INTEGER NOT NULL,
      thinking INTEGER,
      estimated INTEGER NOT NULL
    );
    -- Holds all that a report reads.
    CREATE INDEX IF NOT EXISTS usage_sums ON usage(line, at, input, cached, output, estimated);
  `);
}

/** Migration 12: cached tokens that came from the node's disk. Rows from before keep NULL and count as from memory. */
export function migrateDisk(db: Database) {
  const cols = db.query<{ name: string }, []>("PRAGMA table_info(usage)").all().map((c) => c.name);
  if (!cols.includes("disk")) db.exec("ALTER TABLE usage ADD COLUMN disk INTEGER");
  db.exec("DROP INDEX IF EXISTS usage_sums; CREATE INDEX usage_sums ON usage(line, at, input, cached, disk, output, estimated)");
}

const whole = (n: number | null) => (n !== null && Number.isFinite(n) && n > 0 ? Math.round(n) : 0);

export class Ledger {
  constructor(private readonly db: Database, private readonly now: () => number = Date.now) {}

  /** Counts one request. The first call writes its row, each later one puts newer numbers in it: there is never a second. */
  open(use: Use): (c: Count) => void {
    let row: number | null = null;
    return (c) => {
      const n = { input: whole(c.input), cached: Math.min(whole(c.cached), whole(c.input)), disk: c.disk == null ? null : Math.min(whole(c.disk), whole(c.cached), whole(c.input)), output: whole(c.output), thinking: c.thinking === null ? null : whole(c.thinking), estimated: c.estimated ? 1 : 0 };
      if (row === null) row = this.insert(use, n);
      else this.db.query("UPDATE usage SET input = $input, cached = $cached, disk = $disk, output = $output, thinking = $thinking, estimated = $estimated WHERE id = $id").run({ ...n, id: row });
    };
  }

  private insert(use: Use, n: Record<string, number | null>): number {
    return this.db.transaction(() => {
      const line = this.line(use);
      return Number(this.db.query("INSERT INTO usage (line, at, input, cached, disk, output, thinking, estimated) VALUES ($line, $at, $input, $cached, $disk, $output, $thinking, $estimated)").run({ ...n, line, at: this.now() }).lastInsertRowid);
    })();
  }

  private line(use: Use): number {
    // The account can have been removed since the request was sent.
    const person = use.person === undefined ? null : (this.db.query<{ id: string }, [string]>("SELECT id FROM users WHERE id = ?").get(use.person)?.id ?? null);
    const key = person === null ? null : (use.key ?? null);
    const found = this.db.query<{ id: number; key_name: string | null }, [string | null, string, string, string, string]>(
      "SELECT id, key_name FROM usage_lines WHERE user_id IS ? AND category = ? AND model = ? AND ifnull(key_id, '') = ? AND ifnull(node_id, '') = ?",
    ).get(person, use.category, use.model, key?.id ?? "", use.node ?? "");
    if (!found) return Number(this.db.query("INSERT INTO usage_lines (user_id, category, key_id, key_name, model, node_id) VALUES (?, ?, ?, ?, ?, ?)").run(person, use.category, key?.id ?? null, key?.name ?? null, use.model, use.node ?? null).lastInsertRowid);
    if (key && key.name !== found.key_name) this.db.query("UPDATE usage_lines SET key_name = ? WHERE id = ?").run(key.name, found.id);
    return found.id;
  }
}

/** The rows of an account that is about to be removed stay, for the totals; nothing in them leads to the person any more. */
export function detachUsage(db: Database, userId: string) {
  db.query("UPDATE usage_lines SET user_id = NULL, key_id = NULL, key_name = NULL WHERE user_id = ?").run(userId);
}
