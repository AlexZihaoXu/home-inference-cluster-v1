import type { Database } from "bun:sqlite";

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
