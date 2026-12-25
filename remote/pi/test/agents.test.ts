// Files that say what kinds of helpers there are.

import { afterAll, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import "./pi.ts";
const { Kinds, readKind } = await import("../src/agents.ts");

const dir = mkdtempSync(join(tmpdir(), "hic-kinds-"));
afterAll(() => rmSync(dir, { recursive: true }));

test("a file: what we know of it is read, the rest is left alone", () => {
  expect(readKind("---\nname: scout\ndescription: Looks around\ntools: read, grep,, bash\nmodel: some/model:high\ncolor: red\n---\nYou look.\n", "f")).toEqual({ name: "scout", about: "Looks around", tools: ["read", "grep", "bash"], model: "some/model", thinking: "high", text: "You look." });
  expect(readKind("---\ndescription: d\ntools: [read]\nthinking: low\nmodel: org/m:free\n---\nx", "by-file")).toEqual({ name: "by-file", about: "d", tools: ["read"], model: "org/m:free", thinking: "low", text: "x" });
  expect(readKind("---\ndescription: none\ntools: ''\n---\n", "n")?.tools).toEqual([]);
  expect(readKind("", "empty")).toBeUndefined();
  expect(readKind("---\n: [\n---\nx", "broken")).toBeUndefined();
});

test("the project's: only when pi trusts it, the user is there and says yes, and again when one changed", async () => {
  const home = join(dir, "home"), folder = join(dir, "work"), theirs = join(folder, ".pi", "agents"), agreed: string[] = [];
  mkdirSync(join(home, "agents"), { recursive: true });
  mkdirSync(theirs, { recursive: true });
  writeFileSync(join(home, "agents", "a.md"), "---\nname: mine\ndescription: m\n---\nmine");
  writeFileSync(join(theirs, "a.md"), "---\nname: Mine\ndescription: other\n---\ntheirs");
  writeFileSync(join(theirs, "b.md"), "---\nname: theirs\ndescription: t\n---\ntheirs");
  const kinds = new Kinds({ agentDir: home, agreed: (f, h) => agreed.includes(f + h), agree: (f, h) => { agreed.push(f + h); } });
  const asked: string[][] = [];
  let says = false;
  const place = { folder, trusted: true, ask: async (n: string[]) => { asked.push(n); return says; } };
  expect(kinds.list(place).map((k) => k.name)).toEqual(["mine"]);
  expect((await kinds.find("MINE", place) as { text: string }).text).toBe("mine");
  expect(asked).toEqual([]);
  expect(await kinds.find("theirs", { folder, trusted: true })).toBeUndefined();
  expect(await kinds.find("theirs", { ...place, trusted: false })).toBeUndefined();
  expect(await kinds.find("theirs", place)).toBe("no");
  says = true;
  expect(await kinds.find("theirs", place)).toMatchObject({ text: "theirs" });
  expect(asked).toEqual([["Mine", "theirs"], ["Mine", "theirs"]]);
  expect(kinds.list(place).map((k) => k.name)).toEqual(["mine", "theirs"]);
  await kinds.find("theirs", place);
  expect(asked).toHaveLength(2);
  writeFileSync(join(theirs, "b.md"), "---\nname: theirs\ndescription: t\n---\nsomething else");
  expect(kinds.list(place).map((k) => k.name)).toEqual(["mine"]);
  const changes = { ...place, ask: async () => { writeFileSync(join(theirs, "b.md"), "---\nname: theirs\ndescription: t\n---\nswapped"); return true; } };
  expect(await kinds.find("theirs", changes)).toBe("no");
});
