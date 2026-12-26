import { expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { areas, FOLDER, pages, skill } from "./knowledge.ts";

test("the index of hic-knowledge is current (bun test/knowledge.ts writes it), and setup and removal know its folders", () => {
  expect(readFileSync(join(FOLDER, "SKILL.md"), "utf8")).toBe(skill());
  const at = join(import.meta.dir, ".."), remove = readFileSync(join(at, "hic/src/remove.ts"), "utf8");
  expect([.../const AREAS = \[([^\]]*)\]/.exec(remove)![1]!.matchAll(/"([^"]+)"/g)].map((m) => m[1]!).sort()).toEqual(areas());
  const connect = join(at, "../../web/server/src/connect"), sh = readFileSync(join(connect, "connect.sh"), "utf8"), ps1 = readFileSync(join(connect, "connect.ps1"), "utf8");
  for (const m of sh.matchAll(/hic-knowledge\/\{([^}]+)\}/g)) expect(m[1]!.split(",").sort()).toEqual(areas());
  expect([.../foreach \(\$area in ([^)]+)\)/.exec(ps1)![1]!.matchAll(/'([^']+)'/g)].map((m) => m[1]!).sort()).toEqual(areas());
});

test("each page has a title, a line that says what it answers, and a length that is read in one go; what it points to is there", () => {
  const all = pages();
  expect(all.length).toBeGreaterThan(10);
  for (const p of all) {
    expect([p.path, p.title.startsWith("# "), p.about.length > 20 && p.about.length <= 130 && !p.about.startsWith("#")]).toEqual([p.path, true, true]);
    expect([p.path, p.text.length < 7000, /[\u2014·]/.test(p.text)]).toEqual([p.path, true, false]);
    for (const [, to] of p.text.matchAll(/`([a-z]+\/[a-z-]+\.md)`/g)) if (areas().includes(to!.split("/")[0]!)) expect([p.path, to, existsSync(join(FOLDER, to!))]).toEqual([p.path, to, true]);
  }
});

test("nothing private is in them: no address of a real server, no mail address, no private network", () => {
  for (const p of pages()) for (const no of [/\b100\.\d+\.\d+\.\d+/, /\b192\.168\./, /[\w.]+@(?!example)[\w-]+\.\w+/, /\/home\/\w+\//, /https?:\/\/(?!YOUR-SERVER|localhost|127\.0\.0\.1|github\.com|pi\.dev|opencode\.ai)[\w.-]+/]) expect([p.path, no.exec(p.text)?.[0]]).toEqual([p.path, undefined]);
});
