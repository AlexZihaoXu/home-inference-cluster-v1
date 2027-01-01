// The models the nodes offer, as cards (INF-9): what the nodes say about them, and what admins add, a name and prices. A
// model that several nodes have is one card. They stay when a node is off or a model goes away: past use still needs its name and prices.

import type { Database } from "bun:sqlite";
import { normalized } from "./files/unicode.ts";
import { HttpError } from "./http.ts";
import { effortInfo, type NodeModelInfo } from "./llm.ts";

/** US dollars for a million tokens. */
export interface Prices { input: number; cached: number; output: number }

interface ModelRow { id: string; name: string | null; price_input: number | null; price_cached: number | null; price_output: number | null; info: string }

export interface ModelCard {
  id: string;
  /** Given by an admin; null: it's shown by its id. */
  name: string | null;
  /** Its id for programs (`publicId`). */
  publicId: string;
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
/** The row in `settings` that names the model replies use. */
const CHOSEN = "defaultModel";
/** The one with the ids made from names: which model each was last given to. */
const GIVEN = "modelIds";
/** For programs: the model replies use, whichever that is at that moment (outside/api.ts). No name makes this id. */
export const DEFAULT = "default";

/** An id for programs, made from a name: "Example Nano 95B" is example-nano-95b. "": none that says the same in plain letters. */
export function idFrom(name: string): string {
  const plain = name.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase();
  return /[^\x00-\x7f]/.test(plain.replace(/[^\p{L}\p{N}]/gu, "")) ? "" : plain.replace(/[^a-z0-9.]+/g, "-").replace(/^[-.]+|[-.]+$/g, "");
}

export class Models {
  private readonly cards = new Map<string, ModelRow>();
  /** The model an admin chose for replies; null: the first one that can be used (nodes/pool.ts). */
  chosen: string | null;
  private readonly given: Map<string, string>;

  constructor(private readonly db: Database) {
    for (const r of db.query<ModelRow, []>("SELECT * FROM models ORDER BY rowid").all()) this.cards.set(r.id, r);
    this.chosen = db.query<{ value: string }, [string]>("SELECT value FROM settings WHERE id = ?").get(CHOSEN)?.value ?? null;
    this.given = new Map(Object.entries(JSON.parse(db.query<{ value: string }, [string]>("SELECT value FROM settings WHERE id = ?").get(GIVEN)?.value ?? "{}") as Record<string, string>));
    // Named before there were such ids.
    for (const r of this.cards.values()) if (!this.given.has(idFrom(r.name ?? ""))) this.give(r);
  }

  /** Null: none in particular. */
  choose(id: string | null) {
    if (id === null) this.db.query("DELETE FROM settings WHERE id = ?").run(CHOSEN);
    else this.db.query("INSERT INTO settings (id, value) VALUES (?1, ?2) ON CONFLICT (id) DO UPDATE SET value = ?2").run(CHOSEN, id);
    this.chosen = id;
  }

  has = (id: string): boolean => this.cards.has(id);

  // ---- ids for programs ----
  // /v1 and the coding agents show a model by its id, so they get a readable one, made from its name. Everywhere inside it stays
  // the node's. The node's works for programs too, and so does an id from an earlier name, until another model gets that name.

  /** The model's own id if it has no name, or one whose id is another model's. */
  publicId = (id: string): string => {
    const made = idFrom(this.cards.get(id)?.name ?? "");
    return made && made !== DEFAULT && !this.cards.has(made) && this.given.get(made) === id ? made : id;
  };

  /** The model a program means; null: none that is known. */
  meant = (asked: string): string | null => (this.cards.has(asked) ? asked : (this.given.get(asked) ?? null));

  /** All other ids a program may have for it. */
  otherIds(id: string): string[] {
    const now = this.publicId(id);
    return [id, ...[...this.given].filter(([made, of]) => of === id && !this.cards.has(made)).map(([made]) => made)].filter((x) => x !== now);
  }

  private give(r: ModelRow) {
    const made = idFrom(r.name ?? "");
    const has = this.given.get(made);
    if (!made || made === DEFAULT || has === r.id || (has !== undefined && this.publicId(has) === made)) return;
    this.given.set(made, r.id);
    this.db.query("INSERT INTO settings (id, value) VALUES (?1, ?2) ON CONFLICT (id) DO UPDATE SET value = ?2").run(GIVEN, JSON.stringify(Object.fromEntries(this.given)));
  }

  /** In the order they became known; new ones last. */
  sorted(ids: string[]): string[] {
    const place = new Map([...this.cards.keys()].map((id, i) => [id, i]));
    return ids.map((id, i) => ({ id, at: place.get(id) ?? place.size + i })).sort((a, b) => a.at - b.at).map((x) => x.id);
  }

  /** The nodes have listed their models. */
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
        id: r.id, name: r.name, publicId: this.publicId(r.id), maxContext: info.max_context, images: info.capabilities?.images === true, tools: info.capabilities?.tools === true,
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
    this.give(next);
  }
}

function checkName(raw: unknown): string | null {
  const name = typeof raw === "string" ? normalized(raw, "NFC").replace(/\p{C}/gu, " ").replace(/\s+/g, " ").trim() : "";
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
