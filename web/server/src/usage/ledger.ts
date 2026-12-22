// Who used how many tokens (INF-9): one row for each model request, kept from its start to its end
// (entry.ts).
// Numbers only: nothing here says what a request was about, or which chat it came from. That goes for the admin's list of
// requests too (requests.ts), which is made of these rows: it says that someone asked, never what.
//
// What rows have in common (person, category, key, model, node) is a line of its own, `usage_lines`. A report adds up one line
// after the other through one index, which stays fast with a million rows; and a removed account is a few lines to change.
//
// A request that was refused, or failed before anything was written, isn't use. Its row is on a line with `counts` 0, which
// the reports leave out; so is that of a request that hasn't begun yet.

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
  /** When it reached this server (performance.now()); now, if it isn't said. */
  since?: number;
}

/** What a request has used so far. */
export interface Count {
  /** All of the prompt, of which `cached` were still known to the node. */
  input: number;
  cached: number;
  /** Of the cached ones, those the node loaded from its disk; the others were still in memory. Null: the node doesn't say. */
  disk?: number | null;
  /** What this turn added to the prompt, whether or not it was cached. Null: the node doesn't say. */
  added?: number | null;
  /** Everything written: thinking, answer and tool calls. */
  output: number;
  /** The thinking in it, if the node says. */
  thinking: number | null;
  /** Counted here, because the node's own numbers didn't come (the reply was stopped or broke off). */
  estimated: boolean;
}

export type Outcome = "running" | "done" | "stopped" | "failed";

/** How a request goes or went. Times in ms; null: not known (yet). */
export interface Course {
  /** It is use: something was written, or the model read for it until it was stopped. */
  counts: boolean;
  /** The id of the node it's on, once there is one. */
  node?: string;
  outcome: Outcome;
  /** Failed: the reason as a short code. The node's own text isn't kept: it could repeat something of the request. */
  error?: string;
  /** In the queue before its first turn, here and at the node. */
  waited: number | null;
  /** From when it reached this server to its first token, the wait included. */
  first: number | null;
  /** Between its slices, while others had their turn. */
  paused: number | null;
  /** Writing, by the node's clock. */
  wrote: number | null;
  /** From when it reached this server to its end. */
  took: number | null;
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

/** Where most of a prompt came from: "memory", "disk", or "new" (read anew). NULL: no prompt, or the node didn't say from where. */
const SOURCE = `CASE
  WHEN input <= 0 THEN NULL
  WHEN input - cached >= max(cached - ifnull(disk, 0), ifnull(disk, 0)) THEN 'new'
  WHEN disk IS NULL THEN NULL
  WHEN disk >= cached - disk THEN 'disk'
  ELSE 'memory' END`;

/**
 * Migration 14: how each request went, for the admin's list (requests.ts). Rows from before keep NULL. Works with and
 * without migration 13 (nodes), which gives the lines a node.
 */
export function migrateRequests(db: Database) {
  const has = (table: string, column: string) => db.query<{ name: string }, []>(`PRAGMA table_xinfo(${table})`).all().some((c) => c.name === column);
  const add = (table: string, column: string, type: string) => void (has(table, column) || db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${type}`));
  add("usage_lines", "counts", "INTEGER NOT NULL DEFAULT 1");
  for (const c of ["added", "waited", "first", "paused", "wrote", "took"]) add("usage", c, "INTEGER");
  add("usage", "outcome", "TEXT");
  add("usage", "error", "TEXT");
  add("usage", "source", `TEXT GENERATED ALWAYS AS (${SOURCE}) VIRTUAL`);
  const node = has("usage_lines", "node_id") ? ", ifnull(node_id, '')" : "";
  db.exec(`
    DROP INDEX IF EXISTS usage_lines_what;
    CREATE UNIQUE INDEX usage_lines_what ON usage_lines(user_id, category, model, ifnull(key_id, '')${node}, counts) WHERE user_id IS NOT NULL;
    -- Again, with the time to the first token.
    DROP INDEX IF EXISTS usage_sums;
    CREATE INDEX usage_sums ON usage(line, at, input, cached, disk, output, estimated, first);
    -- The list with a filter; without one it goes through usage_sums.
    CREATE INDEX IF NOT EXISTS usage_find ON usage(line, outcome, source, at);
  `);
}

const ms = (n: number | null | undefined) => (n == null || !Number.isFinite(n) ? null : Math.max(0, Math.round(n)));
const whole = (n: number | null) => (n !== null && Number.isFinite(n) && n > 0 ? Math.round(n) : 0);

export class Ledger {
  constructor(private readonly db: Database, private readonly now: () => number = Date.now) {}

  /**
   * Counts one request. The first call writes its row, each later one puts newer numbers in it: there is never a second.
   * Without a course the row says nothing about how it went, like those from before there was a list.
   */
  open(use: Use): (c: Count, how?: Course) => void {
    const at = this.now() - (use.since === undefined ? 0 : performance.now() - use.since);
    let row: { id: number; line: number; counts: boolean; node: string | undefined } | null = null;
    return (c, how) => {
      const [counts, node] = [how?.counts ?? true, how?.node ?? use.node];
      const n = {
        input: whole(c.input), cached: Math.min(whole(c.cached), whole(c.input)), disk: c.disk == null ? null : Math.min(whole(c.disk), whole(c.cached), whole(c.input)),
        added: c.added == null ? null : Math.min(whole(c.added), whole(c.input)), output: whole(c.output), thinking: c.thinking === null ? null : whole(c.thinking), estimated: c.estimated && counts ? 1 : 0,
        waited: ms(how?.waited), first: ms(how?.first), paused: ms(how?.paused), wrote: ms(how?.wrote), took: ms(how?.took),
        outcome: how?.outcome ?? null, error: how?.error === undefined ? null : /^[a-z][a-z0-9_]{0,39}$/.test(how.error) ? how.error : "node_error",
      };
      this.db.transaction(() => {
        const line = row?.counts === counts && row.node === node ? row.line : this.line(use, counts, node);
        const id = row?.id ?? Number(this.db.query("INSERT INTO usage (line, at, input, cached, output, estimated) VALUES (?, ?, 0, 0, 0, 0)").run(line, Math.round(at)).lastInsertRowid);
        this.db.query(`UPDATE usage SET line = $line, input = $input, cached = $cached, disk = $disk, added = $added, output = $output, thinking = $thinking, estimated = $estimated,
          waited = $waited, first = $first, paused = $paused, wrote = $wrote, took = $took, outcome = $outcome, error = $error WHERE id = $id`).run({ ...n, line, id });
        row = { id, line, counts, node };
      })();
    };
  }

  /** The server starts: what was still running when it was last stopped has ended, nobody knows when. */
  settle() {
    this.db.query("UPDATE usage SET outcome = 'failed', error = 'server_stopped' WHERE line IN (SELECT id FROM usage_lines) AND outcome = 'running'").run();
  }

  private line(use: Use, counts: boolean, node: string | undefined): number {
    // The account can have been removed since the request was sent.
    const person = use.person === undefined ? null : (this.db.query<{ id: string }, [string]>("SELECT id FROM users WHERE id = ?").get(use.person)?.id ?? null);
    const key = person === null ? null : (use.key ?? null);
    // It may have been given another name.
    if (key) this.db.query("UPDATE usage_lines SET key_name = ?1 WHERE key_id = ?2 AND key_name IS NOT ?1").run(key.name, key.id);
    const found = this.db.query<{ id: number }, [string | null, string, string, string, string, boolean]>(
      "SELECT id FROM usage_lines WHERE user_id IS ? AND category = ? AND model = ? AND ifnull(key_id, '') = ? AND ifnull(node_id, '') = ? AND counts = ?",
    ).get(person, use.category, use.model, key?.id ?? "", node ?? "", counts);
    if (!found) return Number(this.db.query("INSERT INTO usage_lines (user_id, category, key_id, key_name, model, node_id, counts) VALUES (?, ?, ?, ?, ?, ?, ?)").run(person, use.category, key?.id ?? null, key?.name ?? null, use.model, node ?? null, counts).lastInsertRowid);
    return found.id;
  }
}

/** The rows of an account that is about to be removed stay, for the totals; nothing in them leads to the person any more. */
export function detachUsage(db: Database, userId: string) {
  db.query("UPDATE usage_lines SET user_id = NULL, key_id = NULL, key_name = NULL WHERE user_id = ?").run(userId);
}
