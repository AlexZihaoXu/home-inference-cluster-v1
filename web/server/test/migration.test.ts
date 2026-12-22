// Databases of earlier versions become today's and keep what they have.

import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { migrate, MIGRATIONS } from "../src/db.ts";

/** Tables, columns and indexes. */
const shape = (db: Database) =>
  db.query<{ name: string; type: string }, []>("SELECT name, type FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' ORDER BY type, name").all()
    .map((t) => [t.type, t.name, t.type === "table" ? db.query<{ name: string }, []>(`SELECT name FROM pragma_table_info('${t.name}') ORDER BY name`).all().map((c) => c.name) : null]);
const at = (version: number) => {
  const db = new Database(":memory:", { strict: true });
  db.exec("PRAGMA foreign_keys = ON");
  migrate(db, version);
  return db;
};
const fresh = shape(at(MIGRATIONS.length));

describe("upgrades", () => {
  for (let v = 0; v < MIGRATIONS.length; v++) {
    test(`from version ${v}: the same tables as a new database`, () => {
      const db = at(v);
      migrate(db);
      expect(shape(db)).toEqual(fresh);
      expect(db.query("PRAGMA user_version").get()).toEqual({ user_version: MIGRATIONS.length });
      migrate(db); // again: nothing to do
      expect(shape(db)).toEqual(fresh);
    });
  }

  test("from version 5, before accounts: the old user and chat are still there", () => {
    const db = at(5);
    db.exec("INSERT INTO users VALUES ('old', 'Default User', 1); INSERT INTO chats VALUES ('c1', 'old', 'Old chat', 0, NULL, NULL, NULL, 1, 2)");
    migrate(db);
    expect(db.query("SELECT id, email, role, must_change_password FROM users").all()).toEqual([{ id: "old", email: null, role: "user", must_change_password: 0 }]);
    expect(db.query("SELECT title FROM chats").all()).toEqual([{ title: "Old chat" }]);
  });

  test("from version 7: accounts, sessions and chats stay, open invites go", () => {
    const db = at(7);
    db.exec(`INSERT INTO users (id, name, email, email_key, role, created_at) VALUES ('a', 'Ada', 'ada@example.com', 'ada@example.com', 'admin', 1);
      INSERT INTO sign_in_methods (user_id, kind, secret, created_at) VALUES ('a', 'password', 'hash', 1);
      INSERT INTO sessions VALUES ('t', 'a', 1, 2);
      INSERT INTO invites VALUES ('i', 'h', NULL, 'a', 1, 2);
      INSERT INTO chats VALUES ('c1', 'a', 'A chat', 0, NULL, NULL, NULL, 1, 2)`);
    migrate(db);
    expect(db.query("SELECT name, role, must_change_password FROM users").all()).toEqual([{ name: "Ada", role: "admin", must_change_password: 0 }]); // no new password asked of her
    for (const t of ["sign_in_methods", "sessions", "chats"]) expect(db.query(`SELECT 1 FROM ${t}`).all()).toHaveLength(1);
    expect(db.query("SELECT 1 FROM sqlite_master WHERE name = 'invites'").get()).toBeNull();
    expect(db.query("PRAGMA foreign_key_check").all()).toEqual([]);
  });

  test("from version 12: old use stays use, without times; with the nodes' column too", () => {
    for (const nodes of [false, true]) {
      const db = at(12);
      if (nodes) db.exec("ALTER TABLE usage_lines ADD COLUMN node_id TEXT; DROP INDEX usage_lines_what; CREATE UNIQUE INDEX usage_lines_what ON usage_lines(user_id, category, model, ifnull(key_id, ''), ifnull(node_id, '')) WHERE user_id IS NOT NULL");
      db.exec(`INSERT INTO users (id, name, created_at) VALUES ('a', 'Ada', 1);
        INSERT INTO usage_lines (id, user_id, category, model) VALUES (1, 'a', 'chat', 'm');
        INSERT INTO usage (line, at, input, cached, disk, output, estimated) VALUES (1, 5, 100, 90, NULL, 7, 0), (1, 6, 100, 10, NULL, 7, 0), (1, 7, 100, 90, 60, 7, 0), (1, 8, 100, 90, 40, 7, 1)`);
      migrate(db);
      expect(db.query("SELECT u.output, u.outcome, u.first, u.source, l.counts FROM usage u JOIN usage_lines l ON l.id = u.line ORDER BY u.id").all()).toEqual(
        [null, "new", "disk", "memory"].map((source) => ({ output: 7, outcome: null, first: null, source, counts: 1 })));
      const line = (model: string, node: string | null, counts: number) => db.query(`INSERT INTO usage_lines (user_id, category, model, counts${nodes ? ", node_id" : ""}) VALUES ('a', 'chat', ?, ?${nodes ? ", ?" : ""})`).run(...[model, counts, ...(nodes ? [node] : [])]);
      line("m", null, 0); // beside the one that counts
      expect(() => line("m", null, 0)).toThrow();
      if (nodes) line("m", "n1", 0);
    }
  });
});
