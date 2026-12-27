// What a token of each kind needs, for each model: input the model reads, input it still had (cached), and output.
//
// The meter knows what was drawn for a request until its first token, and after it. The second part is the output's. The
// first is for both kinds of input at once, so it's split by comparing many requests: those with much new input and little
// cached, and the other way round (`split`). Where they don't tell the two apart, nobody gets a number.
//
// Stored are sums by quarter of an hour, node and model. Numbers only: not whose requests they were, nor how many each made.

import type { Database } from "bun:sqlite";
import type { Span } from "../usage/calendar.ts";
import { nodeIs, nodesOf, type Pricing, QUARTER, unpriced } from "./price.ts";

/** The node's own numbers of a finished request. `fresh`: input that wasn't cached. */
export interface Tokens { fresh: number; cached: number; output: number }

/** One request at a node, as the meter sees it. The queue says how it stands, the meter what it needed. */
export class Work {
  /** Its first token has come: from here on it's output, also when it's paused and fetched again. */
  writing = false;
  /** Nothing more comes. */
  over = false;
  /** Null: it was stopped, or broke off. Then it doesn't count. */
  tokens: Tokens | null = null;
  /** Something of it wasn't measured, or it held a slot for nothing. */
  missed = false;
  /** Wh above idle. */
  readonly wh = { read: 0, wrote: 0 };
  constructor(readonly model: string) {}
}

export function migrateTokenEnergy(db: Database) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS token_energy (
      at INTEGER NOT NULL, -- when the quarter of an hour begins (ms, UTC) in which the requests were over
      node_id TEXT NOT NULL,
      model TEXT NOT NULL,
      n INTEGER NOT NULL, -- requests
      read_wh REAL NOT NULL, wrote_wh REAL NOT NULL,
      fresh INTEGER NOT NULL, cached INTEGER NOT NULL, output INTEGER NOT NULL,
      -- For the split (electricity/tokens.ts): weighted sums, w x (1, f, c) x (1, f, c, e); f and c in 1,000 tokens, e in Wh.
      ${SUMS.map((s) => `${s} REAL NOT NULL`).join(", ")},
      PRIMARY KEY (at, node_id, model)
    ) WITHOUT ROWID;
  `);
}
const SUMS = ["w", "wf", "wc", "wff", "wfc", "wcc", "we", "wfe", "wce", "wee"] as const;
type Sums = Record<(typeof SUMS)[number], number>;
const PLAIN = ["n", "read_wh", "wrote_wh", "fresh", "cached", "output"] as const;
export type Row = Record<(typeof PLAIN)[number], number> & Sums;
const ALL = [...PLAIN, ...SUMS];

/** One request as a row. The larger it is, the more its energy is off, in Wh; so each counts by its size, and a few huge prompts don't decide everything. */
export function rowOf(t: Tokens, wh: Work["wh"]): Row {
  const [f, c, e] = [t.fresh / 1000, t.cached / 1000, wh.read];
  const w = 1 / (1 + f + c / 30) ** 2;
  return {
    n: 1, read_wh: e, wrote_wh: wh.wrote, ...t,
    w, wf: w * f, wc: w * c, wff: w * f * f, wfc: w * f * c, wcc: w * c * c, we: w * e, wfe: w * f * e, wce: w * c * e, wee: w * e * e,
  };
}
export const addRow = (to: Row, from: Row) => ALL.forEach((k) => (to[k] += from[k]));

/** Wh for a million tokens. `most`: it's less than this; how much exactly can't be told. Null: not known. */
export interface Rate { wh: number; most?: true }
export interface Rates { input: Rate | null; cached: Rate | null; output: Rate | null }

/** From so many requests on, and so many written tokens. */
const [ENOUGH, ENOUGH_OUTPUT] = [20, 1000];
/** A number may be off by so much of itself (one standard error). */
const OFF = 0.2;
/** Cached input that is surely below this part of new input is "less than". */
const LITTLE = 0.1;

/**
 * The model: a request needs `start + a x new + b x cached` until its first token. `b` is found by weighted least squares.
 * What a million new tokens need is then all the rest of the energy by all new tokens, so it has the start of each request in
 * it, and input, cached and output together are again all that was drawn.
 */
export function split(r: Row): Rates {
  const output = r.output >= ENOUGH_OUTPUT ? { wh: (r.wrote_wh / r.output) * 1e6 } : null;
  const none = { input: null, cached: null, output };
  if (r.n < ENOUGH || r.fresh <= 0) return none;
  if (r.cached === 0) return { ...none, input: { wh: (r.read_wh / r.fresh) * 1e6 } };
  const M = [[r.w, r.wf, r.wc], [r.wf, r.wff, r.wfc], [r.wc, r.wfc, r.wcc]];
  const V = [r.we, r.wfe, r.wce];
  const inv = inverse(M);
  if (!inv) return none;
  // None of the three can be below nothing: the best of those that aren't, with some of them at 0.
  let best: { left: number; b: number } | null = null;
  for (const use of [[0, 1, 2], [1, 2], [0, 1], [1], [0, 2], [2], [0]]) {
    const x = solve(use.map((i) => use.map((j) => M[i]![j]!)), use.map((i) => V[i]!));
    if (!x || x.some((v) => v < 0)) continue;
    const left = r.wee - use.reduce((n, i, k) => n + V[i]! * x[k]!, 0);
    if (!best || left < best.left - 1e-12 * r.wee) best = { left, b: use.includes(2) ? x[use.indexOf(2)]! : 0 };
  }
  if (!best) return none;
  const off = Math.sqrt((Math.max(0, best.left) / (r.n - 3)) * inv[2]![2]!); // of b
  const [fresh, cached] = [r.fresh / 1000, r.cached / 1000];
  const a = (r.read_wh - best.b * cached) / fresh;
  if (a <= 0 || (off * cached) / fresh > OFF * a) return none;
  const top = best.b + 2 * off;
  return {
    output,
    input: { wh: a * 1000 },
    cached: off <= OFF * best.b ? { wh: best.b * 1000 } : top <= LITTLE * a ? { wh: top * 1000, most: true } : null,
  };
}

function solve(m: number[][], v: number[]): number[] | null {
  const n = v.length;
  // Each unknown in its own measure first, so that "nearly the same" means the same for all.
  const s = m.map((row, i) => Math.sqrt(row[i]!));
  if (s.some((x) => !(x > 0))) return null;
  const a = m.map((row, i) => [...row.map((x, j) => x / (s[i]! * s[j]!)), v[i]! / s[i]!]);
  for (let i = 0; i < n; i++) {
    let p = i;
    for (let k = i + 1; k < n; k++) if (Math.abs(a[k]![i]!) > Math.abs(a[p]![i]!)) p = k;
    if (Math.abs(a[p]![i]!) < 1e-9) return null;
    [a[i], a[p]] = [a[p]!, a[i]!];
    for (let k = 0; k < n; k++) {
      if (k === i) continue;
      const q = a[k]![i]! / a[i]![i]!;
      for (let j = i; j <= n; j++) a[k]![j]! -= q * a[i]![j]!;
    }
  }
  return a.map((row, i) => row[n]! / row[i]! / s[i]!);
}
function inverse(m: number[][]): number[][] | null {
  const columns = m.map((_, k) => solve(m, m.map((_, i) => (i === k ? 1 : 0))));
  return columns.some((c) => !c) ? null : m.map((_, i) => columns.map((c) => c![i]!));
}

export interface TokenEntry { at: number; node: string; model: string; row: Row }
/** For a million tokens; `cost` in whole units of the currency, null without a price. */
export type Priced = Rate & { cost: number | null };
export interface ModelRates { id: string; input: Priced | null; cached: Priced | null; output: Priced | null }

export class TokenEnergy {
  constructor(private readonly db: Database) {}

  add(entries: Iterable<TokenEntry>) {
    const put = this.db.query(`INSERT INTO token_energy (at, node_id, model, ${ALL.join(", ")}) VALUES (?, ?, ?, ${ALL.map(() => "?").join(", ")})
      ON CONFLICT DO UPDATE SET ${ALL.map((k) => `${k} = ${k} + excluded.${k}`).join(", ")}`);
    this.db.transaction(() => {
      for (const e of entries) put.run(e.at, e.node, e.model, ...ALL.map((k) => e.row[k]));
    })();
  }

  /** The models with something to say about in this time, the one that worked most first. All at one price: that of an average kWh of this work. */
  report({ start, end }: Span, pricing: Pricing | null): ModelRates[] {
    const known = this.db.query<{ first: number | null; last: number | null }, []>("SELECT (SELECT MIN(at) FROM token_energy) AS first, (SELECT MAX(at) FROM token_energy) AS last").get()!;
    if (known.first === null) return [];
    const span = { start: Math.max(start, known.first), end: Math.min(end, known.last! + QUARTER) };
    if (span.start >= span.end) return [];
    type Found = Row & { model: string; cents: number; priced: number };
    const by = new Map<string, Found>();
    for (const g of pricing?.in(span) ?? unpriced(span)) {
      for (const r of this.db.query<Found, string[]>(`
        WITH s AS MATERIALIZED (SELECT value ->> 'start' AS a, value ->> 'end' AS b, value ->> 'cents' AS cents FROM json_each(?1))
        SELECT e.model, ${ALL.map((k) => `SUM(e.${k}) AS ${k}`).join(", ")},
          ifnull(SUM((e.read_wh + e.wrote_wh) * s.cents), 0) AS cents, SUM(iif(s.cents IS NULL, 0, e.read_wh + e.wrote_wh)) AS priced
        FROM s CROSS JOIN token_energy e ON e.at >= s.a AND e.at < s.b${nodeIs(g, 2)}
        GROUP BY e.model`).all(JSON.stringify(g.stretches), ...nodesOf(g))) {
        const all = by.get(r.model);
        if (!all) by.set(r.model, r);
        else for (const k of [...ALL, "cents", "priced"] as const) all[k] += r[k];
      }
    }
    const rows = [...by.values()].sort((a, b) => b.read_wh + b.wrote_wh - a.read_wh - a.wrote_wh);
    const [cents, priced] = [rows.reduce((n, r) => n + r.cents, 0), rows.reduce((n, r) => n + r.priced, 0)];
    const at = (r: Rate | null): Priced | null => r && { ...r, cost: priced > 0 ? (r.wh / 1000) * (cents / priced / 100) : null };
    return rows.flatMap((r) => {
      const { input, cached, output } = split(r);
      return input || output ? [{ id: r.model, input: at(input), cached: at(cached), output: at(output) }] : [];
    });
  }
}
