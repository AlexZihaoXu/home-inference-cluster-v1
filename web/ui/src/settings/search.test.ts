import { expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { ENTRIES, findSettings } from "./search";

const ALL = [["general", "General"], ["account", "Account"], ["notifications", "Notifications"], ["usage", "Usage"], ["keys", "API keys"], ["shared", "Shared links"], ["all-usage", "Usage"], ["requests", "Requests"], ["people", "People"], ["models", "Models"], ["nodes", "Nodes"], ["server", "Server"]].map(([id, title]) => ({ id: id!, title: title! }));
const MINE = ALL.slice(0, 6);

test("finds settings by name and by what they're about", () => {
  expect(findSettings("dark", MINE)).toEqual([{ section: "general", titles: ["Color mode"] }]);
  expect(findSettings("  PASS ", MINE)).toEqual([{ section: "account", titles: ["Password"] }]);
  expect(findSettings("color", MINE)[0]!.titles[0]).toBe("Color mode");
  expect(findSettings("slice", ALL)).toEqual([{ section: "server", titles: ["Slice length"] }]);
  expect(findSettings("usage", ALL)).toEqual([{ section: "usage", titles: [] }, { section: "all-usage", titles: [] }]);
  expect(findSettings("first token", ALL)).toEqual([{ section: "requests", titles: [] }]);
  expect(findSettings("requests", ALL).map((s) => s.section)).toEqual(["usage", "all-usage", "requests"]);
  expect(findSettings("api", MINE)).toEqual([{ section: "general", titles: ["Even pace for API keys"] }, { section: "keys", titles: ["Create key", "Address", "Model name", "Example", "Set up a coding agent"] }]);
  expect(findSettings("opencode", MINE)).toEqual([{ section: "general", titles: ["Even pace for API keys"] }, { section: "keys", titles: ["Set up a coding agent"] }]);
  expect(findSettings("python", MINE)).toEqual([{ section: "keys", titles: ["Example"] }]);
  expect(findSettings("share", MINE)).toEqual([{ section: "shared", titles: [] }]);
  expect(findSettings("public links", ALL)).toEqual([{ section: "shared", titles: [] }, { section: "server", titles: ["Public links"] }]);
  for (const q of ["push", "alert", "alerts", "phone", "notify", "notifications", "test"]) expect([q, findSettings(q, MINE).find((s) => s.section === "notifications")?.titles.length]).not.toEqual([q, undefined]);
  expect(findSettings("lock screen", MINE)).toEqual([{ section: "notifications", titles: ["Show names"] }]);
  expect(findSettings("xyz", ALL)).toEqual([]);
  expect(findSettings(" ", ALL)).toEqual([]);
});
test("what goes with the way people sign in", () => {
  expect(findSettings("pass", ALL, "google")).toEqual([]);
  expect(findSettings("add pe", ALL)).toEqual([{ section: "people", titles: ["Add person"] }]);
  expect(findSettings("add pe", ALL, "google")).toEqual([{ section: "people", titles: ["Add people"] }]);
});
test("others don't find what admins have", () => {
  expect(findSettings("price person slice", MINE)).toEqual([]);
  expect(findSettings("offline", ALL)).toEqual([{ section: "notifications", titles: ["Node offline"] }]);
  expect(findSettings("offline", MINE)).toEqual([]);
});
test("every row can be found, and every entry is there", () => {
  const src = readdirSync(import.meta.dir).filter((f) => f.endsWith(".tsx")).map((f) => readFileSync(join(import.meta.dir, f), "utf8")).join("\n");
  const rows = [...src.matchAll(/<(?:Row|NumberRow)\b[^>]*?\btitle="([^"]+)"/g)].map((m) => m[1]!);
  const marked = [...src.matchAll(/data-setting="([^"]+)"/g)].map((m) => m[1]!);
  expect(rows.length).toBeGreaterThan(8);
  const titles = ENTRIES.flatMap((e) => (e.title ? [e.title] : []));
  for (const r of rows) expect(titles).toContain(r);
  for (const t of titles) expect([...rows, ...marked]).toContain(t);
});
