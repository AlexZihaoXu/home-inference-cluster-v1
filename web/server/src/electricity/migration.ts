import type { Database } from "bun:sqlite";
import { FIRST_PLAN, type Machine, type Price } from "./plan.ts";

/**
 * Migration 26: how much electricity was used (INF-30), added up by quarter of an hour, node and person. What it cost isn't
 * stored: that is worked out when it's shown.
 */
export function migrateElectricity(db: Database) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS energy (
      at INTEGER NOT NULL, -- when the quarter of an hour begins (ms, UTC)
      node_id TEXT NOT NULL,
      who TEXT NOT NULL, -- an account, or 'idle', 'other', 'removed'
      wh REAL NOT NULL,
      PRIMARY KEY (at, node_id, who) -- also the order it lies in: a period is one stretch of it
    ) WITHOUT ROWID;
    -- One person's, and all of an account that is removed.
    CREATE INDEX IF NOT EXISTS energy_who ON energy(who, at, wh);
  `);
}

/**
 * Migration 31 (INF-40): one price and one machine for all nodes become a place, which all of them are in, and each node's own
 * estimates.
 */
export function migratePlaces(db: Database) {
  const raw = db.query<{ value: string }, []>("SELECT value FROM settings WHERE id = 'electricity'").get()?.value;
  if (!raw) return;
  let old: { machine: Machine; price: (Price & { currency: string }) | null };
  try {
    old = JSON.parse(raw);
    if (!old?.machine) return;
  } catch {
    return; // It couldn't be read before either.
  }
  const { currency = "USD", ...price } = old.price ?? {};
  const [place] = FIRST_PLAN.places;
  const nodes = db.query<{ id: string }, []>("SELECT id FROM nodes").all().map((n) => [n.id, { machine: old.machine, stays: [{ from: 0, place: place!.id }] }]);
  const plan = { currency, places: [{ ...place, price: old.price && price }], nodes: Object.fromEntries(nodes) };
  db.query("UPDATE settings SET value = ? WHERE id = 'electricity'").run(JSON.stringify(plan));
}
