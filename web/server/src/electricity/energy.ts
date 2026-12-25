// The stored energy: watt-hours by quarter of an hour, node and who caused it. Numbers only, as in usage/ledger.ts: neither
// a chat nor what was asked can be found out from here.

import type { Database } from "bun:sqlite";
import type { Span } from "../usage/calendar.ts";
import { breath, REMOVED } from "../usage/report.ts";
import type { Price } from "./plan.ts";
import { PriceBook, QUARTER, type Stretch } from "./price.ts";

/** Nobody caused it: the machine is on. */
export const IDLE = "idle";
/** None of ours: someone uses the node directly, or nobody said whose request it was. */
export const OTHER = "other";
const NOBODY = [IDLE, OTHER, REMOVED];

export interface Entry {
  /** When its quarter of an hour begins. */
  at: number;
  node: string;
  /** An account, IDLE or OTHER. */
  who: string;
  wh: number;
}

/** `cost`: in whole units of the currency; null when none of it has a price. */
export interface Used { wh: number; cost: number | null }
export interface Electricity {
  total: Used;
  /** The part of it that has no price. */
  unpricedWh: number;
  /** By who caused it. */
  by: Map<string, Used>;
  series: Array<Span & { total: Used; parts: Record<string, Used> }>;
}

interface Sum { who: string; wh: number; cents: number | null; unpriced: number }

class Adding {
  wh = 0;
  unpriced = 0;
  private cents: number | null;
  /** `priced`: there are prices at all, so that nothing costs nothing. */
  constructor(private readonly priced: boolean) {
    this.cents = priced ? 0 : null;
  }
  add(s: Sum) {
    this.wh += s.wh;
    this.unpriced += s.unpriced;
    if (s.cents !== null) this.cents = (this.cents ?? 0) + s.cents;
  }
  get used(): Used {
    const none = this.wh > 0 && this.unpriced >= this.wh;
    return { wh: this.wh, cost: !this.priced || none || this.cents === null ? null : this.cents / 100 };
  }
}

/**
 * How many tokens a kWh writes, and what the electricity for a million of them costs. Null: nothing was written or measured, or
 * there is no price. Energy from before there was a price counts at the average of the rest.
 */
export function perToken({ total, unpricedWh }: Pick<Electricity, "total" | "unpricedWh">, output: number): { tokensPerKwh: number | null; perMillion: number | null } {
  if (output <= 0 || total.wh <= 0) return { tokensPerKwh: null, perMillion: null };
  const priced = total.wh - unpricedWh;
  return { tokensPerKwh: (output / total.wh) * 1000, perMillion: total.cost !== null && priced > 0 ? ((total.cost / priced) * total.wh * 1e6) / output : null };
}

export class Energy {
  constructor(private readonly db: Database) {}

  /** Adds to what is there. An account that is gone meanwhile counts as removed. */
  add(entries: Iterable<Entry>) {
    const there = this.db.query<{ id: string }, [string]>("SELECT id FROM users WHERE id = ?");
    const put = this.db.query("INSERT INTO energy (at, node_id, who, wh) VALUES (?, ?, ?, ?) ON CONFLICT DO UPDATE SET wh = wh + excluded.wh");
    this.db.transaction(() => {
      for (const e of entries) put.run(e.at, e.node, NOBODY.includes(e.who) || there.get(e.who) ? e.who : REMOVED, e.wh);
    })();
  }

  /** The first quarter of an hour that was measured, or null. */
  since(): number | null {
    return this.db.query<{ at: number | null }, []>("SELECT MIN(at) AS at FROM energy").get()?.at ?? null;
  }

  private sums(stretches: Stretch[], who: string | undefined): Sum[] {
    // Stretch by stretch, each a few steps in an index: CROSS JOIN keeps SQLite from starting at the other end.
    return this.db.query<Sum, string[]>(`
      WITH s AS MATERIALIZED (SELECT value ->> 'start' AS a, value ->> 'end' AS b, value ->> 'cents' AS cents FROM json_each(?1))
      SELECT e.who, SUM(e.wh) AS wh, SUM(e.wh * s.cents) / 1000 AS cents, SUM(iif(s.cents IS NULL, e.wh, 0)) AS unpriced
      FROM s CROSS JOIN energy e ${who === undefined ? "NOT INDEXED" : "INDEXED BY energy_who"} ON ${who === undefined ? "" : "e.who = ?2 AND "}e.at >= s.a AND e.at < s.b
      GROUP BY e.who`).all(JSON.stringify(stretches), ...(who === undefined ? [] : [who]));
  }

  /** What was used in each of these spans, one after the other, and what it costs by today's plan. `who`: only that. */
  async report(spans: Span[], price: Price | null, who?: string): Promise<Electricity> {
    const adding = () => new Adding(price !== null);
    const total = adding();
    const by = new Map<string, Adding>();
    const series: Electricity["series"] = [];
    const book = price && new PriceBook(price);
    const [since, last] = [this.since() ?? Infinity, this.db.query<{ at: number | null }, []>("SELECT MAX(at) AS at FROM energy").get()?.at ?? 0];
    for (const span of spans) {
      const column = adding();
      const parts: Record<string, Used> = {};
      // Only where something was measured: the period can be ten years.
      const measured = { start: Math.max(span.start, since), end: Math.min(span.end, last + QUARTER) };
      if (measured.start < measured.end) {
        for (const s of this.sums(book ? book.stretches(measured) : [{ ...measured, cents: null }], who)) {
          let sum = by.get(s.who);
          if (!sum) by.set(s.who, (sum = adding()));
          const part = adding();
          for (const x of [total, column, sum, part]) x.add(s);
          parts[s.who] = part.used;
        }
        await breath();
      }
      series.push({ ...span, total: column.used, parts });
    }
    return { total: total.used, unpricedWh: total.unpriced, by: new Map([...by].map(([id, a]) => [id, a.used])), series };
  }
}

/** What an account that is about to be removed has used stays, for the totals: added up with that of all others that were. */
export function detachEnergy(db: Database, userId: string) {
  db.query("INSERT INTO energy (at, node_id, who, wh) SELECT at, node_id, ?1, wh FROM energy WHERE who = ?2 ON CONFLICT DO UPDATE SET wh = wh + excluded.wh").run(REMOVED, userId);
  db.query("DELETE FROM energy WHERE who = ?").run(userId);
}
