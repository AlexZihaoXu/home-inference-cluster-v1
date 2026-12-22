// The models the node offers, as cards (INF-9): what the node says about them, and what admins add, a name and prices.
// They stay when the node is off or a model goes away: past use still needs its name and prices.

import type { Database } from "bun:sqlite";
import { HttpError } from "./http.ts";
import { effortInfo, type NodeModelInfo } from "./llm.ts";

/** US dollars for a million tokens. */
export interface Prices { input: number; cached: number; output: number }

interface ModelRow { id: string; name: string | null; price_input: number | null; price_cached: number | null; price_output: number | null; info: string }

export interface ModelCard {
  id: string;
  /** Given by an admin; null: it's shown by its id. */
  name: string | null;
  maxContext: number;
  images: boolean;
  tools: boolean;
  /** The names of its thinking levels, as in the effort picker; empty: it doesn't think. */
  thinking: string[];
  prices: Prices | null;
}

const MAX_NAME = 60;
const MAX_PRICE = 10_000;
const PRICES = ["input", "cached", "output"] as const;

export class Models {
  private readonly cards = new Map<string, ModelRow>();

  constructor(private readonly db: Database) {
    for (const r of db.query<ModelRow, []>("SELECT * FROM models ORDER BY rowid").all()) this.cards.set(r.id, r);
  }

  /** The node has listed its models. */
  seen(list: NodeModelInfo[]) {
    for (const m of list) {
      const { id, max_context, capabilities, thinking } = m;
      const info = JSON.stringify({ id, max_context, capabilities, thinking });
      const old = this.cards.get(id);
      if (old?.info === info) continue;
      this.db.query("INSERT INTO models (id, info) VALUES (?1, ?2) ON CONFLICT (id) DO UPDATE SET info = ?2").run(id, info);
      this.cards.set(id, { ...(old ?? { id, name: null, price_input: null, price_cached: null, price_output: null }), info });
    }
  }

  all(): ModelCard[] {
    return [...this.cards.values()].map((r) => {
      const info = JSON.parse(r.info) as NodeModelInfo;
      return {
        id: r.id, name: r.name, maxContext: info.max_context, images: info.capabilities?.images === true, tools: info.capabilities?.tools === true,
        thinking: effortInfo(info).levels.map((l) => l.label), prices: this.prices(r.id),
      };
    });
  }

  nameOf = (id: string): string => this.cards.get(id)?.name ?? id;

  prices = (id: string): Prices | null => {
    const r = this.cards.get(id);
    return r?.price_input == null || r.price_cached == null || r.price_output == null ? null : { input: r.price_input, cached: r.price_cached, output: r.price_output };
  };

  get anyPrices(): boolean {
    return [...this.cards.keys()].some((id) => this.prices(id) !== null);
  }

  /** What an admin changes; what isn't named stays. `name` "": by its id again. `prices` null: none. */
  change(id: string, change: { name?: unknown; prices?: unknown }) {
    const r = this.cards.get(id);
    if (!r) throw new HttpError(404, "This model isn't known here.");
    const next = { ...r };
    if (change.name !== undefined) next.name = checkName(change.name);
    if (change.prices !== undefined) {
      const p = change.prices === null ? null : checkPrices(change.prices);
      [next.price_input, next.price_cached, next.price_output] = [p?.input ?? null, p?.cached ?? null, p?.output ?? null];
    }
    this.db.query("UPDATE models SET name = $name, price_input = $price_input, price_cached = $price_cached, price_output = $price_output WHERE id = $id")
      .run({ id, name: next.name, price_input: next.price_input, price_cached: next.price_cached, price_output: next.price_output });
    this.cards.set(id, next);
  }
}

function checkName(raw: unknown): string | null {
  const name = typeof raw === "string" ? raw.normalize("NFC").replace(/\p{C}/gu, " ").replace(/\s+/g, " ").trim() : "";
  if ([...name].length > MAX_NAME) throw new HttpError(400, `Use at most ${MAX_NAME} characters.`, "name");
  return name || null;
}

function checkPrices(raw: unknown): Prices {
  const given = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const out = {} as Prices;
  for (const k of PRICES) {
    const v = given[k];
    if (v === undefined || v === null) throw new HttpError(400, "Set all three prices, or none.", k);
    if (typeof v !== "number" || !Number.isFinite(v) || v < 0) throw new HttpError(400, "Use a price like 0.25.", k);
    if (v > MAX_PRICE) throw new HttpError(400, `Use at most ${MAX_PRICE.toLocaleString("en-US")} dollars.`, k);
    out[k] = Math.round(v * 1e6) / 1e6;
  }
  if (out.cached > out.input) throw new HttpError(400, "Cached input can't cost more than input.", "cached");
  return out;
}
