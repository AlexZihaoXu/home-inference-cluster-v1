// Adds up what was used in a period, by category, person and model, and what it would have cost elsewhere.

import type { Database } from "bun:sqlite";
import type { Prices } from "../models.ts";
import type { Category } from "./ledger.ts";
import type { Resolved, Span } from "./calendar.ts";

/** Whose use: one person's, everyone's, or that of accounts that were removed. */
export type Scope = { person: string } | "everyone" | "removed";

/** The id that stands for removed accounts (account ids are 16 characters long). */
export const REMOVED = "removed";

/** `timed`: how many requests say when their first token came, `firstMs`: those times added up. Without chat titles: they are
 * short work that goes first, nobody waits for them, and they would make the average look better than what people see. */
interface Sums { timed: number; firstMs: number; requests: number; input: number; cached: number; /** Part of `cached`. */ disk: number; output: number; estimated: number }
interface LineSum extends Sums { user_id: string | null; category: Category; key_id: string | null; key_name: string | null; model: string }

/** An estimate from today's prices. `usd` null: no model that was used has prices. */
export interface Value {
  usd: number | null;
  /** Tokens of models without prices, which aren't in it. */
  unpriced: number;
}
/** The average time to the first token, over `n` requests; null: none says. */
export type First = { ms: number; n: number } | null;
export interface Total extends Omit<Sums, "timed" | "firstMs"> { tokens: number; first: First; value: Value }
/** `deleted`: an API key that is no longer there. */
export interface CategoryUse { id: string; kind: Category; name: string | null; deleted: boolean; tokens: number; requests: number; value: Value }
export interface PersonUse { id: string; tokens: number; input: number; output: number; requests: number; first: First; value: Value }

export interface Usage {
  total: Total;
  /** Tokens in the period before; null when there is nothing fair to compare with. */
  before: number | null;
  categories: CategoryUse[];
  /** `usd`: what this stretch would have cost; null without prices. */
  series: Array<Span & { tokens: Record<string, number>; usd: number | null }>;
  /** Everyone's: who used something. */
  people: PersonUse[];
}

/** Adds up tokens and their value. */
class Adding {
  tokens = 0;
  readonly sums: Sums = { timed: 0, firstMs: 0, requests: 0, input: 0, cached: 0, disk: 0, output: 0, estimated: 0 };
  private usd = 0;
  private priced = false;
  private unpriced = 0;
  constructor(private readonly prices: (model: string) => Prices | null) {}

  add(l: LineSum) {
    const tokens = l.input + l.output;
    for (const k of Object.keys(this.sums) as Array<keyof Sums>) this.sums[k] += l[k];
    this.tokens += tokens;
    const p = this.prices(l.model);
    if (!p) return void (this.unpriced += tokens);
    this.priced = true;
    this.usd += ((l.input - l.cached) * p.input + l.cached * p.cached + l.output * p.output) / 1e6;
  }
  get first(): First {
    const { timed: n, firstMs } = this.sums;
    return n > 0 ? { ms: Math.round(firstMs / n), n } : null;
  }
  get value(): Value {
    return { usd: this.priced ? this.usd : null, unpriced: this.unpriced };
  }
}

/** The ids of the API keys there are. What a deleted one has used stays under its name. */
export const existingKeys = (db: Database) => new Set(db.query<{ id: string }, []>("SELECT id FROM api_keys").all().map((k) => k.id));

/** Lets other requests through. */
export const breath = () => new Promise<void>((r) => setImmediate(r));

export class Reports {
  constructor(private readonly db: Database, private readonly prices: (model: string) => Prices | null) {}

  /** Scope, as a condition on the lines, with its parameter. Only the lines that are use. */
  private where(s: Scope): [string, string | null] {
    return s === "everyone" ? ["l.counts AND ?1 IS NULL", null] : s === "removed" ? ["l.counts AND l.user_id IS NULL AND ?1 IS NULL", null] : ["l.counts AND l.user_id = ?1", s.person];
  }

  /** Line by line, each a stretch of the index usage_sums: CROSS JOIN keeps SQLite from starting at the other end. */
  private sums(s: Scope, span: Span): LineSum[] {
    const [where, who] = this.where(s);
    return this.db.query<LineSum, [string | null, number, number]>(`
      SELECT l.user_id, l.category, l.key_id, l.key_name, l.model, COUNT(*) AS requests,
        SUM(u.input) AS input, SUM(u.cached) AS cached, ifnull(SUM(u.disk), 0) AS disk, SUM(u.output) AS output, SUM(u.estimated) AS estimated,
        iif(l.category = 'title', 0, COUNT(u.first)) AS timed, iif(l.category = 'title', 0, ifnull(SUM(u.first), 0)) AS firstMs
      FROM usage_lines l CROSS JOIN usage u ON u.line = l.id AND u.at >= ?2 AND u.at < ?3
      WHERE ${where} GROUP BY l.id`).all(who, span.start, span.end);
  }

  /** All tokens written in these stretches. */
  async output(s: Scope, spans: Span[]): Promise<number> {
    let n = 0;
    for (const span of spans) {
      for (const l of this.sums(s, span)) n += l.output;
      await breath();
    }
    return n;
  }

  /** When something was used first, or null. */
  first(s: Scope): number | null {
    const [where, who] = this.where(s);
    return this.db.query<{ at: number | null }, [string | null]>(`SELECT MIN((SELECT MIN(at) FROM usage WHERE line = l.id)) AS at FROM usage_lines l WHERE ${where}`).get(who)?.at ?? null;
  }

  /** When each person last used something; removed accounts under REMOVED. */
  lastUse(): Map<string, number> {
    const rows = this.db.query<{ who: string; at: number | null }, [string]>("SELECT ifnull(l.user_id, ?) AS who, MAX((SELECT MAX(at) FROM usage WHERE line = l.id)) AS at FROM usage_lines l WHERE l.counts GROUP BY l.user_id").all(REMOVED);
    return new Map(rows.filter((r) => r.at !== null).map((r) => [r.who, r.at!]));
  }

  /** Each model's tokens since `from`. */
  byModel(from: number): Map<string, number> {
    const out = new Map<string, number>();
    for (const l of this.sums("everyone", { start: from, end: Number.MAX_SAFE_INTEGER })) out.set(l.model, (out.get(l.model) ?? 0) + l.input + l.output);
    return out;
  }

  /** `keys`: API keys one by one; else all of them as one category. Lets other requests through between two columns. */
  async usage(s: Scope, period: Resolved, first: number | null, keys: boolean): Promise<Usage> {
    const total = new Adding(this.prices);
    const [categories, people] = [new Map<string, Adding & { kind: Category; name: string | null }>(), new Map<string, Adding>()];
    const series: Usage["series"] = [];
    const idOf = (l: LineSum) => (keys && l.category === "key" && l.key_id ? `key:${l.key_id}` : l.category);
    for (const span of period.spans) {
      const tokens: Record<string, number> = {};
      const cost = new Adding(this.prices);
      for (const l of this.sums(s, span)) {
        const id = idOf(l);
        tokens[id] = (tokens[id] ?? 0) + l.input + l.output;
        let c = categories.get(id);
        if (!c) categories.set(id, (c = Object.assign(new Adding(this.prices), { kind: l.category, name: id === l.category ? null : l.key_name })));
        const who = l.user_id ?? REMOVED;
        let p = people.get(who);
        if (!p) people.set(who, (p = new Adding(this.prices)));
        for (const x of [total, c, p, cost]) x.add(l);
      }
      series.push({ ...span, tokens, usd: cost.value.usd });
      await breath();
    }
    // Someone who has only just begun didn't use less before: they weren't there.
    const fair = period.before && first !== null && first <= period.before.start;
    const { timed: _, firstMs: __, ...sums } = total.sums;
    const there = existingKeys(this.db);
    const before = fair ? this.sums(s, period.before!).reduce((n, l) => n + l.input + l.output, 0) : null;
    return {
      total: { tokens: total.tokens, ...sums, first: total.first, value: total.value },
      before: before || null,
      categories: [...categories].map(([id, c]) => ({ id, kind: c.kind, name: c.name, deleted: id.startsWith("key:") && !there.has(id.slice(4)), tokens: c.tokens, requests: c.sums.requests, value: c.value })).sort((a, b) => b.tokens - a.tokens),
      series,
      people: s === "everyone" ? [...people].map(([id, p]) => ({ id, tokens: p.tokens, input: p.sums.input, cached: p.sums.cached, disk: p.sums.disk, output: p.sums.output, requests: p.sums.requests, first: p.first, value: p.value })).sort((a, b) => b.tokens - a.tokens) : [],
    };
  }
}
