// The admin's list of requests: each one with who sent it, through what, what the node still knew of its prompt, and how
// long it took. Numbers only, as in the ledger whose rows these are: that someone asked, never what they asked or got, nor
// in which chat. Keep it that way: no prompt, answer, title or chat id belongs in here.

import type { Database } from "bun:sqlite";
import type { Span } from "./calendar.ts";
import type { Category, Outcome } from "./ledger.ts";
import { existingKeys, REMOVED } from "./report.ts";

export const OUTCOMES = ["running", "done", "stopped", "failed"] as const satisfies readonly Outcome[];
/** Where most of a prompt came from (ledger.ts, SOURCE). */
export const SOURCES = ["memory", "disk", "new"] as const;
export type Source = (typeof SOURCES)[number];

export interface Filter {
  /** An account's id, or REMOVED. */
  person?: string;
  category?: Category;
  /** One API key. */
  key?: string;
  /** The id of the node it was on. */
  node?: string;
  source?: Source;
  outcome?: Outcome;
}

/** A place in the list: after the request with this time and id. */
export interface Place { at: number; id: number }

export interface RequestRow {
  id: number;
  /** When it reached the server. (Rows from before the list: when its first token came.) */
  at: number;
  /** Null: a removed account. */
  person: string | null;
  category: Category;
  /** Its API key's name. */
  key: string | null;
  /** That key was deleted since. */
  keyDeleted: boolean;
  model: string;
  /** The id of the node it was on last; null: none, or it wasn't kept yet. */
  node: string | null;
  /** Whether it is in the usage pages' sums. */
  counts: boolean;
  /** All of the prompt; `cached` of it wasn't read again, `disk` of that was loaded from disk (null: the node didn't say). */
  input: number;
  cached: number;
  disk: number | null;
  /** What this turn added to the prompt; null: the node didn't say. */
  added: number | null;
  output: number;
  thinking: number | null;
  estimated: boolean;
  source: Source | null;
  // How it went (ledger.ts, Course); null in rows from before the list.
  outcome: Outcome | null;
  error: string | null;
  waited: number | null;
  first: number | null;
  paused: number | null;
  wrote: number | null;
  /** While it runs: the time so far. */
  took: number | null;
}

interface Line { id: number; user_id: string | null; category: Category; key_id: string | null; key_name: string | null; model: string; node_id: string | null }

/** The newest first; of two at the same time, the one written last. */
const newer = (a: Place, b: Place) => b.at - a.at || b.id - a.id;

export class Requests {
  constructor(private readonly db: Database) {}

  private lines(): Line[] {
    return this.db.query<Line, []>("SELECT id, user_id, category, key_id, key_name, model, node_id FROM usage_lines").all();
  }

  /**
   * The newest `n` requests of a period that fit, and whether there are more. Line by line, each a few steps in an index,
   * so that it takes as long with a million rows as with a thousand. Once `n` are found, the other lines only need to be
   * asked for newer ones.
   */
  page(f: Filter, span: Span, n: number, after?: Place): { ids: number[]; more: boolean } {
    const lines = this.lines().filter((l) =>
      (f.person === undefined || (l.user_id ?? REMOVED) === f.person) && (f.category === undefined || l.category === f.category) && (f.key === undefined || l.key_id === f.key) && (f.node === undefined || l.node_id === f.node));
    // usage_find is by outcome, source and time: what the filter leaves open is gone through one by one.
    const cells = f.outcome === undefined && f.source === undefined ? [null]
      : (f.outcome ? [f.outcome] : [null, ...OUTCOMES]).flatMap((o) => (f.source ? [f.source] : [null, ...SOURCES]).map((s) => [o, s] as const));
    const upTo = Math.min(span.end - 1, after?.at ?? Infinity);
    const below = after?.at === upTo ? after.id : Number.MAX_SAFE_INTEGER; // of those at the very time `upTo`
    let found: Place[] = [];
    for (const l of lines) for (const cell of cells) {
      const from = found.length > n ? found[n]!.at : span.start;
      const rows = this.db.query<Place, Array<string | number | null>>(`
        SELECT at, id FROM usage ${cell ? "INDEXED BY usage_find" : "INDEXED BY usage_sums"}
        WHERE line = ?1 ${cell ? "AND outcome IS ?6 AND source IS ?7" : ""} AND at BETWEEN ?2 AND ?3 AND (at < ?3 OR id < ?4)
        ORDER BY at DESC, id DESC LIMIT ?5`).all(l.id, from, upTo, below, n + 1, ...(cell ?? []));
      if (rows.length) found = [...found, ...rows].sort(newer).slice(0, n + 1);
    }
    return { ids: found.slice(0, n).map((r) => r.id), more: found.length > n };
  }

  /** The rows with these ids, the newest first. `now`: for those still running. */
  rows(ids: number[], now: number): RequestRow[] {
    interface Raw extends Omit<RequestRow, "counts" | "estimated" | "keyDeleted"> { counts: number; estimated: number; keyDeleted: number }
    return this.db.query<Raw, [string]>(`
      SELECT u.id, u.at, l.user_id AS person, l.category, l.key_name AS key, l.key_id IS NOT NULL AND l.key_id NOT IN (SELECT id FROM api_keys) AS keyDeleted, l.model, l.node_id AS node, l.counts, u.input, u.cached, u.disk, u.added, u.output, u.thinking, u.estimated, u.source,
        u.outcome, u.error, u.waited, u.first, u.paused, u.wrote, u.took
      FROM json_each(?) j CROSS JOIN usage u ON u.id = j.value JOIN usage_lines l ON l.id = u.line`).all(JSON.stringify(ids))
      .map((r) => ({ ...r, counts: r.counts === 1, keyDeleted: r.keyDeleted === 1, estimated: r.estimated === 1, took: r.outcome === "running" ? Math.max(0, now - r.at) : r.took }))
      .sort(newer);
  }

  /** What one can filter by: who has sent something, the API keys it came with, and the nodes it was on. */
  choices(): { nodes: string[]; people: string[]; removed: boolean; keys: Array<{ id: string; name: string; person: string | null; deleted: boolean }> } {
    const lines = this.lines();
    const there = existingKeys(this.db);
    const keys = new Map(lines.filter((l) => l.key_id !== null).map((l) => [l.key_id!, { id: l.key_id!, name: l.key_name ?? "", person: l.user_id, deleted: !there.has(l.key_id!) }]));
    return { nodes: [...new Set(lines.flatMap((l) => l.node_id ?? []))], people: [...new Set(lines.flatMap((l) => l.user_id ?? []))], removed: lines.some((l) => l.user_id === null), keys: [...keys.values()] };
  }
}
