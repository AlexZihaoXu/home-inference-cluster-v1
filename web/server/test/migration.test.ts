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
});
