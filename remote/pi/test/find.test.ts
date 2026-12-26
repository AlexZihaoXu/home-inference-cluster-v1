// Finding files by a part of their name, with real files, and what a .gitignore leaves out.

import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { Finder, score } from "../hic-core/src/find.ts";
import { isIgnored, rulesOf } from "../hic-core/src/ignore.ts";

let top = "", dir = "", f: Finder;
beforeEach(() => { top = mkdtempSync(join(tmpdir(), "hic-find-")); dir = join(top, "work"); mkdirSync(dir); f = new Finder({ root: () => dir }); });
afterEach(() => { f.close(); rmSync(top, { recursive: true, force: true }); });
const put = (path: string, text = "") => { const p = join(dir, path); mkdirSync(dirname(p), { recursive: true }); writeFileSync(p, text); };
const find = async (words: unknown) => (await new Finder({ root: () => dir }).find("1", words))!;

test("the best first: the name, its beginning, a word in it, a part of it, then its folders", async () => {
  for (const p of ["src/list/other.ts", "src/checklist.ts", "src/SessionList.tsx", "src/listing.ts", "src/deep/list.ts", "list.ts", "README.md"]) put(p);
  expect(await find("list")).toEqual({ hits: ["list.ts", "src/deep/list.ts", "src/listing.ts", "src/SessionList.tsx", "src/checklist.ts", "src/list/other.ts"], more: false });
  expect((await find("LIST deep")).hits).toEqual(["src/deep/list.ts"]);
  expect((await find("src/list")).hits).toEqual(["src/listing.ts", "src/list/other.ts"].sort((a, b) => a.length - b.length));
  for (const none of ["", "  ", 5, null, "nothing-like-it"]) expect(await find(none)).toEqual({ hits: [], more: false });
  // One character may be written in two ways, and a Mac has the longer one.
  put("cafe\u0301.txt");
  expect((await find("caf\u00e9")).hits).toEqual(["cafe\u0301.txt"]);
  expect([score("a/session-list.ts", ["list"]), score("a/sessionlist.ts", ["list"]), score("a/b.ts", ["list"])]).toEqual([2, 4, -1]);
});

test("not in folders that programs make, nor what .gitignore says, nor in those for keys", async () => {
  for (const d of [".git", "node_modules", "dist", "build", "target", ".gradle", "venv", "a/node_modules", ".ssh", "out", "a/gen"]) put(`${d}/hit.ts`);
  put("a/hit.ts");
  put("a/hit.log");
  put("b/hit.log");
  put("dist.hit");
  put(".gitignore", "/out\n*.log\n");
  put("a/.gitignore", "gen/\n!hit.log\n");
  expect((await find("hit")).hits.sort()).toEqual(["a/hit.log", "a/hit.ts", "dist.hit"]);
});

test("only files that are in the folder, not over links, and no end to a circle", async () => {
  mkdirSync(join(top, "private"));
  writeFileSync(join(top, "private/hit.txt"), "");
  put("src/hit.ts");
  symlinkSync(join(top, "private"), join(dir, "out"));
  symlinkSync(join(top, "private/hit.txt"), join(dir, "hit-out"));
  symlinkSync(join(dir, "src/hit.ts"), join(dir, "hit-in"));
  symlinkSync(join(dir, "src"), join(dir, "hit-folder"));
  symlinkSync("..", join(dir, "src/round"));
  symlinkSync("nowhere", join(dir, "hit-broken"));
  expect((await find("hit")).hits).toEqual(["src/hit.ts", "hit-in"]);
  // One that went, or leads out by now, since the folder was walked.
  put("src/hit2.ts");
  put("src/hit3/x");
  await f.find("1", "hit");
  rmSync(join(dir, "src"), { recursive: true });
  symlinkSync(join(top, "private"), join(dir, "src"));
  expect((await f.find("2", "hit"))!.hits).toEqual([]);
});

test("a .gitignore that is a link isn't read, and a bad name isn't told", async () => {
  writeFileSync(join(top, "rules"), "*.ts\n");
  symlinkSync(join(top, "rules"), join(dir, ".gitignore"));
  put("hit.ts");
  if (process.platform !== "win32") put("hit\n2.ts");
  expect((await find("hit")).hits).toEqual(["hit.ts"]);
});

test("many: the best hundred; whoever types on calls the last one off, and one walk is enough for all", async () => {
  for (let i = 0; i < 40; i++) for (let j = 0; j < 50; j++) put(`d${i}/file${j}.ts`);
  const all = ["f", "fi", "fil", "file"].map((w, i) => f.find(`${i}`, w));
  f.unlook("2");
  const got = await Promise.all(all);
  expect(got.map((g) => g?.hits.length)).toEqual([undefined, 100, undefined, 100]);
  expect(got[3]!.more).toBe(true);
  put("file-new.ts");
  expect((await f.find("9", "file-new"))!.hits).toEqual([]); // for some seconds it's what was found before
  const going = f.find("10", "file");
  f.close();
  expect(await going).toBeUndefined();
  expect((await f.find("11", "file-new"))!.hits).toEqual(["file-new.ts"]);
});

test("a walk that nobody waits for ends", async () => {
  for (let i = 0; i < 30; i++) put(`d${i}/x`);
  const going = f.find("1", "x");
  f.unlook("1");
  expect(await going).toBeUndefined();
  expect(f["asked"].size).toBe(0);
});

test(".gitignore, as git reads it", async () => {
  const cases: [string, string, boolean?][] = [
    ["*.log", "a.log b/c.log !a.logs"], ["/a", "a !b/a"], ["a/b", "a/b !x/a/b !a/bc"], ["doc/*.txt", "doc/a.txt !doc/x/a.txt"], ["**/foo", "foo a/foo a/b/foo !a/food"],
    ["abc/**", "abc/x abc/x/y !abc !x/abc/y"], ["a/**/b", "a/b a/x/b a/x/y/b !a/xb"], ["f?o", "foo !fo !f/o"], ["[a-c]x", "ax cx !dx"], ["[!a-c]x", "dx !ax"], ["[]a]x", "]x ax !bx"], ["[[:digit:]]x", "1x !ax"], ["[z", "!z ![z"],
    ["\\#a", "#a !a"], ["\\!a", "!!a"], ["a\\ ", "a\\s !a"], ["a  ", "a"], ["#a", "!#a"], ["*", "a a/b"], ["a*b*c", "abc aXbYc !abd"], ["a.b", "a.b !aXb"], ["(x+)+$", "(x+)+$ !xx"], ["**", "a a/b"], ["\ufeffa\r", "a"], ["b/", "!b"], ["/", "!a"], ["\\", "!\\"],
    ["*\n!keep", "a !keep"], ["!a\na", "a"],
  ];
  for (const [text, all] of cases) {
    const rules = rulesOf(text, 0, undefined);
    for (const x of all.split(" ")) {
      const not = x.startsWith("!"), path = (not ? x.slice(1) : x).replace("\\s", " ");
      // "!!a" is a file with that name.
      const want = x.startsWith("!!") ? true : !not;
      expect([text, path, isIgnored(path, false, rules)]).toEqual([text, path, want]);
    }
  }
  expect([isIgnored("b", true, rulesOf("b/", 0, undefined)), isIgnored("x/b", true, rulesOf("b/", 0, undefined)), isIgnored("x/b", true, rulesOf("/b/", 0, undefined))]).toEqual([true, true, false]);
  // Of the folder that the file is in, and the nearest one counts.
  const above = rulesOf("*.ts\n/y", 0, undefined), below = rulesOf("!a.ts\n/x", 1, above);
  expect(["d/a.ts", "d/b.ts", "d/x", "d/e/x", "d/y"].map((p) => isIgnored(p, false, below))).toEqual([false, true, true, false, false]);
  // Made to take for ever.
  const t = performance.now();
  expect(isIgnored("a".repeat(250), false, rulesOf(`${"*a".repeat(120)}b\n${"[a-z]*".repeat(100)}!\n${"**/a/".repeat(100)}b`, 0, undefined))).toBe(false);
  expect(performance.now() - t).toBeLessThan(200);
});

/** The longest time that nothing else could happen. */
async function still(during: Promise<unknown>): Promise<number> {
  let last = performance.now(), most = 0;
  const look = () => { const now = performance.now(); most = Math.max(most, now - last); last = now; }, tick = setInterval(look, 1);
  await during;
  look();
  clearInterval(tick);
  return most;
}
test("pi goes on whatever a .gitignore says, whatever files are called and whatever is looked for; and there's an end", async () => {
  put(".gitignore", `*${"a".repeat(60)}b*\n`.repeat(1000));
  for (let i = 0; i < 60; i++) put("a".repeat(240) + i);
  expect(await still(find("a"))).toBeLessThan(1000);
  // All that count together have an end, also those of the folders above.
  const long = rulesOf("x".repeat(999).concat("\n").repeat(100), 0, undefined);
  expect([long.list.length, rulesOf("b\n", 1, long).list.length, rulesOf("x".repeat(999).concat("\n"), 1, long).list.length]).toEqual([32, 1, 0]);

  f["walked"] = { files: Array.from({ length: 100_000 }, (_, i) => `b${"a".repeat(240)}${i}`), rules: 0, more: false, done: Promise.resolve() };
  const began = performance.now(), going = f.find("1", Array.from({ length: 19 }, (_, i) => "a".repeat(i + 1)).join(" "));
  expect(await still(going)).toBeLessThan(1000);
  expect((await going)!.more).toBe(true);
  expect(performance.now() - began).toBeLessThan(8000);
}, 20_000);
