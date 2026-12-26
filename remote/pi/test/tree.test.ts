// The open folders of a page's tree, with real files.

import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, renameSync, rmSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import * as fs from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { isPath } from "../hic-core/src/browse.ts";
import { sizeOf, type Said } from "../hic-core/src/protocol.ts";
import { Trees } from "../hic-core/src/tree.ts";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const until = async (f: () => unknown, ms = 6000) => { for (const end = Date.now() + ms; Date.now() < end; await sleep(3)) if (f()) return; throw new Error("timed out"); };
let top = "", dir = "", said: any[] = [], t: Trees;
beforeEach(() => {
  top = mkdtempSync(join(tmpdir(), "hic-tree-"));
  dir = join(top, "work");
  mkdirSync(join(dir, "src/deep"), { recursive: true });
  said = [];
  t = new Trees({ root: () => dir, say: (m: Said) => said.push(m), every: 15, pace: 2 });
});
afterEach(() => { t.close(); rmSync(top, { recursive: true, force: true }); });

const of = (to: string) => said.filter((m) => m.to === to).flatMap((m) => m.folders);
/** The folders as a page has them, made only of what it was told. */
function page(to: string): Record<string, string[] | string> {
  const all = new Map<string, Map<string, any> | string>();
  for (const f of of(to)) {
    if (f.none) { all.set(f.path, f.none); continue; }
    const was = all.get(f.path);
    if (f.fresh) all.set(f.path, new Map()); else if (!(was instanceof Map)) throw new Error(`a change to nothing: ${f.path}`);
    const names = all.get(f.path) as Map<string, any>;
    for (const n of f.gone ?? []) if (!names.delete(n)) throw new Error(`it wasn't there: ${n}`);
    for (const e of f.list ?? []) names.set(e.name, e);
  }
  return Object.fromEntries([...all].map(([p, v]) => [p, typeof v === "string" ? v : [...v.values()].map((e) => `${e.name}${e.dir ? "/" : e.size === undefined ? "" : ` ${e.size}`}`).sort()]));
}
/** Long ago, so that a folder needn't be read twice to be sure. */
const old = (...paths: string[]) => { for (const p of paths) utimesSync(join(dir, p), 1000, 1000); };

test("many folders in one stream: they open and close, and only what is different is told", async () => {
  writeFileSync(join(dir, "a.ts"), "123");
  writeFileSync(join(dir, "src/b.ts"), "1");
  t.look("p", []);
  await until(() => page("p")[""]);
  expect(page("p")).toEqual({ "": ["a.ts 3", "src/"] });
  t.look("p", ["src", "src/deep"]);
  await until(() => page("p")["src/deep"]);
  expect(page("p")).toEqual({ "": ["a.ts 3", "src/"], src: ["b.ts 1", "deep/"], "src/deep": [] });
  expect(of("p").map((f) => f.path)).toEqual(["", "src", "src/deep"]);
  let n = said.length;
  await sleep(80);
  expect(said).toHaveLength(n);
  writeFileSync(join(dir, "src/c.ts"), "12");
  await until(() => said.length > n);
  expect(said.at(-1)).toEqual({ t: "tree", to: "p", folders: [{ path: "src", list: [{ name: "c.ts", size: 2 }] }] });
  n = said.length;
  renameSync(join(dir, "src/b.ts"), join(dir, "src/deep/b.ts"));
  await until(() => page("p")["src/deep"]!.length && (page("p").src as string[]).length === 2);
  expect(of("p").slice(-2)).toContainEqual({ path: "src", gone: ["b.ts"] });
  // A closed one is over; open again, it begins again.
  t.look("p", ["src"]);
  await sleep(30);
  n = said.length;
  writeFileSync(join(dir, "src/deep/d.ts"), "");
  await sleep(60);
  expect(said).toHaveLength(n);
  t.look("p", ["src", "src/deep"]);
  await until(() => said.length > n);
  expect(of("p").at(-1)).toEqual({ path: "src/deep", fresh: true, list: [{ name: "b.ts", size: 1 }, { name: "d.ts", size: 0 }] });
  t.unlook("p");
  n = said.length;
  writeFileSync(join(dir, "src/e.ts"), "");
  await sleep(60);
  expect(said).toHaveLength(n);
});

test("two pages, each with what it has open; what got lost is told again; at most four", async () => {
  t.look("a", ["src"]);
  await until(() => page("a").src);
  t.look("b", ["src"]);
  await until(() => page("b").src);
  t.look("a", []);
  writeFileSync(join(dir, "src/x.ts"), "");
  await until(() => page("b").src!.length === 2);
  expect(page("a").src).toEqual(["deep/"]);
  const n = said.length;
  t.again();
  await until(() => said.slice(n).some((m) => m.to === "a") && said.slice(n).some((m) => m.to === "b"));
  expect(said.slice(n).flatMap((m) => m.folders).every((f) => f.fresh)).toBe(true);
  for (const to of ["c", "d", "e"]) t.look(to, []);
  await until(() => page("d")[""]);
  expect(said.filter((m) => m.gone)).toEqual([{ t: "tree", to: "e", gone: true }]);
});

test("a folder that goes, comes back, or was never one", async () => {
  writeFileSync(join(dir, "file"), "");
  t.look("p", ["src/deep", "file", "nope"]);
  await until(() => Object.keys(page("p")).length === 4);
  expect(page("p")).toMatchObject({ "src/deep": [], file: "other", nope: "missing" });
  rmSync(join(dir, "src/deep"), { recursive: true });
  await until(() => page("p")["src/deep"] === "missing");
  mkdirSync(join(dir, "src/deep"));
  writeFileSync(join(dir, "src/deep/new"), "");
  await until(() => page("p")["src/deep"]!.length === 1);
});

test("nothing outside of the folder, by no way", async () => {
  mkdirSync(join(top, "private"));
  writeFileSync(join(top, "private/diary.txt"), "12345");
  symlinkSync(join(top, "private"), join(dir, "out"));
  symlinkSync(join(top, "private/diary.txt"), join(dir, "file"));
  symlinkSync(join(dir, "src"), join(dir, "in"));
  symlinkSync("..", join(dir, "src/up"));
  t.look("p", ["..", "../private", "out", "src/../..", "/", join(top, "private"), "a\0b", "a//b", "./src", 5, null, { a: 1 }, "x".repeat(3000), "in", "src/up"]);
  await until(() => Object.keys(page("p")).length === 4);
  await sleep(50);
  // Of a link that leads out there's only its name: not what it is, nor how large.
  expect(page("p")).toEqual({ "": ["file", "in/", "out", "src/"], out: "outside", in: ["deep/", "up/"], "src/up": ["file", "in/", "out", "src/"] });
  expect(JSON.stringify(said)).not.toContain("diary");
  // An open folder that turns into a link.
  t.look("p", ["src/deep"]);
  await until(() => page("p")["src/deep"]);
  rmSync(join(dir, "src/deep"), { recursive: true });
  symlinkSync(join(top, "private"), join(dir, "src/deep"));
  await until(() => page("p")["src/deep"] === "outside");
  expect(JSON.stringify(said)).not.toContain("diary");
  for (const [p, ok] of [["", true], ["a/b c/ü", true], ["a/", false], ["/a", false], ["a/./b", false], ["a/../b", false], ["a\nb", false], [5, false]] as const) expect([p, isPath(p)]).toEqual([p, ok]);
});

test("a folder that is exchanged for a link all the time never shows what is behind it", async () => {
  mkdirSync(join(top, "private"));
  for (let i = 0; i < 50; i++) writeFileSync(join(top, `private/diary${i}`), "");
  symlinkSync(join(top, "private"), join(top, "link"));
  const at = join(dir, "src/deep"), away = join(top, "away");
  t.look("p", ["src/deep"]);
  for (const end = Date.now() + 700; Date.now() < end; ) {
    await fs.rename(at, away);
    await fs.rename(join(top, "link"), at);
    await fs.rename(at, join(top, "link"));
    await fs.rename(away, at);
  }
  expect(of("p").some((f) => f.path === "src/deep")).toBe(true);
  expect(JSON.stringify(said)).not.toContain("diary");
});

test("a large folder: the first thousand, in pieces that fit; and there is an end to all of them together", async () => {
  const long = "n".repeat(200);
  for (let i = 0; i < 1200; i++) writeFileSync(join(dir, `src/${long}${i}`), "");
  t.look("p", ["src"]);
  await until(() => (page("p").src as string[] | undefined)?.length === 1000);
  expect(of("p").filter((f) => f.path === "src").length).toBeGreaterThan(2);
  for (const m of said) expect(sizeOf(m)).toBeLessThan(70_000);
  expect(of("p").at(-1).more).toBe(true);
  // One goes and another moves up, and nothing else is told.
  const n = said.length;
  rmSync(join(dir, `src/${long}0`));
  await until(() => said.length > n);
  expect(of("p").at(-1)).toEqual({ path: "src", list: [{ name: `${long}999`, size: 0 }], gone: [`${long}0`], more: true });

  const many = Array.from({ length: 25 }, (_, i) => `many${i}`);
  for (const d of many) { mkdirSync(join(dir, d)); for (let i = 0; i < 1000; i++) writeFileSync(join(dir, d, `${i}`), ""); }
  t.look("q", many);
  const count = () => Object.values(page("q")).reduce((n, l) => n + l.length, 0);
  await until(() => count() === 20_000, 15_000);
  await sleep(60);
  expect(count()).toBe(20_000);
  // Closing some makes room for others.
  t.look("q", many.slice(-6));
  await until(() => many.slice(-6).every((d) => page("q")[d]?.length === 1000), 15_000);
}, 40_000);

test("200 folders that don't change cost one question to the disk each, and nothing is read", async () => {
  const all = Array.from({ length: 200 }, (_, i) => `d${i}`);
  for (const d of all) { mkdirSync(join(dir, d)); writeFileSync(join(dir, d, "f"), ""); }
  old(...all, "");
  t.look("p", all);
  await until(() => Object.keys(page("p")).length === 201);
  const n = said.length;
  // What was known is given back as it is, only when the folder wasn't read.
  const reads = t["read"].bind(t), kept: boolean[] = [];
  t["read"] = async (p, was) => { const now = await reads(p, was); kept.push(now === was); return now; };
  await sleep(300);
  expect(kept.length).toBeGreaterThan(200);
  expect(kept.every(Boolean)).toBe(true);
  expect(said).toHaveLength(n);
});

test("whoever opens others all the time waits", async () => {
  t["lately"] = 58_000;
  t["readAt"] = performance.now();
  t.look("p", ["src"]);
  await sleep(150);
  expect(said).toEqual([]);
  await until(() => page("p").src);
  expect(page("p").src).toEqual(["deep/"]);
});
