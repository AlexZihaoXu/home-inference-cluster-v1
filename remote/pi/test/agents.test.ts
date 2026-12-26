// Files that say what kinds of helpers there are.

import { afterAll, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import "./pi.ts";
const { BUILT_IN, Kinds, readKind } = await import("../hic-subagents/src/agents.ts");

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
  const asked: string[][] = [], ours = BUILT_IN.map((k) => k.name);
  let says = false;
  const place = { folder, trusted: true, ask: async (n: string[]) => { asked.push(n); return says; } };
  expect(kinds.list(place).map((k) => k.name)).toEqual(["mine", ...ours]);
  expect((await kinds.find("MINE", place) as { text: string }).text).toBe("mine");
  expect(asked).toEqual([]);
  expect(await kinds.find("theirs", { folder, trusted: true })).toBeUndefined();
  expect(await kinds.find("theirs", { ...place, trusted: false })).toBeUndefined();
  expect(await kinds.find("theirs", place)).toBe("no");
  says = true;
  expect(await kinds.find("theirs", place)).toMatchObject({ text: "theirs" });
  expect(asked).toEqual([["Mine", "theirs"], ["Mine", "theirs"]]);
  expect(kinds.list(place).map((k) => k.name)).toEqual(["mine", "theirs", ...ours]);
  await kinds.find("theirs", place);
  expect(asked).toHaveLength(2);
  writeFileSync(join(theirs, "b.md"), "---\nname: theirs\ndescription: t\n---\nsomething else");
  expect(kinds.list(place).map((k) => k.name)).toEqual(["mine", ...ours]);
  const changes = { ...place, ask: async () => { writeFileSync(join(theirs, "b.md"), "---\nname: theirs\ndescription: t\n---\nswapped"); return true; } };
  expect(await kinds.find("theirs", changes)).toBe("no");
});

test("three are there without a file; a file with the name is used instead, a project's only if the user wants it", async () => {
  const home = join(dir, "home2"), folder = join(dir, "work2"), theirs = join(folder, ".pi", "agents");
  for (const d of [join(home, "agents"), theirs]) mkdirSync(d, { recursive: true });
  const kinds = new Kinds({ agentDir: home, agreed: () => false, agree: () => {} }), says = (yes: boolean) => ({ folder, trusted: true, ask: async () => yes });
  expect(kinds.list(says(false)).map((k) => k.name)).toEqual(["scout", "reviewer", "second-opinion"]);
  for (const k of BUILT_IN) { expect(k.about.length).toBeLessThanOrEqual(100); expect(k.tools).not.toContain("edit"); expect(k.tools).not.toContain("write"); }
  writeFileSync(join(home, "agents", "s.md"), "---\nname: Scout\ndescription: m\n---\nmine");
  writeFileSync(join(theirs, "r.md"), "---\nname: reviewer\ndescription: t\n---\ntheirs");
  expect(kinds.list(says(false)).map((k) => k.name)).toEqual(["Scout", "reviewer", "second-opinion"]);
  expect(await kinds.find("scout", says(false))).toMatchObject({ text: "mine" });
  expect(await kinds.find("reviewer", says(true))).toMatchObject({ text: "theirs" });
  expect(await kinds.find("reviewer", says(false))).toBe(BUILT_IN[1]!);
  expect(await kinds.find("Second-Opinion", says(false))).toBe(BUILT_IN[2]!);
});
