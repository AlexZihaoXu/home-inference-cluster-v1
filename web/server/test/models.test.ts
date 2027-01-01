// The models' ids for programs (models.ts): made from the names admins give.

import { Database } from "bun:sqlite";
import { expect, test } from "bun:test";
import { idFrom, Models } from "../src/models.ts";

const tables = () => {
  const db = new Database(":memory:");
  db.exec("CREATE TABLE models (id TEXT PRIMARY KEY, name TEXT, price_input REAL, price_cached REAL, price_output REAL, info TEXT NOT NULL); CREATE TABLE settings (id TEXT PRIMARY KEY, value TEXT NOT NULL)");
  return db;
};
const seen = (m: Models, ...ids: string[]) => m.seen(ids.map((id) => ({ id, max_context: 1000 })));

test("an id from a name: plain letters, digits and dots, all else one dash", () => {
  const names = {
    "Example Nano 95B": "example-nano-95b", "  Big (v2.5) – fast!  ": "big-v2.5-fast", "a_b/c:d#e": "a-b-c-d-e", "Modèle Émile": "modele-emile", "...": "", "../x": "x", "": "", "!?": "",
    "模型 3": "", "Модель": "", "Fast ⚡ one": "fast-one",
  };
  for (const [name, id] of Object.entries(names)) expect([name, idFrom(name)]).toEqual([name, id]);
});

test("each id means one model, and those from before still do", () => {
  const db = tables(), m = new Models(db);
  seen(m, "pub/A", "pub/B", "taken");
  expect([m.publicId("pub/A"), m.meant("pub/A"), m.meant("nothing"), m.otherIds("pub/A")]).toEqual(["pub/A", "pub/A", null, []]);
  m.change("pub/A", { name: "Nano" });
  expect([m.publicId("pub/A"), m.meant("nano"), m.otherIds("pub/A")]).toEqual(["nano", "pub/A", ["pub/A"]]);
  // The first one has it, also after a start; so does a model whose own id it is.
  m.change("pub/B", { name: "nano!" });
  expect([m.publicId("pub/B"), new Models(db).publicId("pub/B"), new Models(db).publicId("pub/A")]).toEqual(["pub/B", "pub/B", "nano"]);
  m.change("pub/B", { name: "Taken" });
  expect([m.publicId("pub/B"), m.meant("taken"), m.publicId("taken")]).toEqual(["pub/B", "taken", "taken"]);
  // Renamed, the id from before goes on, until another model gets that name.
  m.change("pub/A", { name: "Micro" });
  expect([m.publicId("pub/A"), m.meant("nano"), m.otherIds("pub/A"), new Models(db).meant("nano")]).toEqual(["micro", "pub/A", ["pub/A", "nano"], "pub/A"]);
  m.change("pub/B", { name: "Nano" });
  expect([m.publicId("pub/B"), m.meant("nano"), m.otherIds("pub/A")]).toEqual(["nano", "pub/B", ["pub/A"]]);
  // Without a name it's its own again.
  m.change("pub/A", { name: "" });
  expect([m.publicId("pub/A"), m.meant("micro"), m.otherIds("pub/A")]).toEqual(["pub/A", "pub/A", ["micro"]]);
  // A new model whose own id is one made from a name.
  seen(m, "nano");
  expect([m.publicId("pub/B"), m.meant("nano"), m.otherIds("pub/B")]).toEqual(["pub/B", "nano", []]);
});

test("names from before there were such ids count too", () => {
  const db = tables();
  for (const [id, name] of [["a", "Same"], ["b", "same"], ["c", null]] as const) db.query("INSERT INTO models (id, name, info) VALUES (?, ?, '{}')").run(id, name);
  const m = new Models(db);
  expect(["a", "b", "c"].map(m.publicId)).toEqual(["same", "b", "c"]);
});

test("no name makes the id default, which stands for the model replies use", () => {
  const m = new Models(tables());
  seen(m, "pub/A");
  m.change("pub/A", { name: "Default" });
  expect([m.publicId("pub/A"), m.meant("default"), m.otherIds("pub/A")]).toEqual(["pub/A", null, []]);
});
