// What pages are shown of the session's folder, with real files.

import { afterEach, beforeEach, expect, test } from "bun:test";
import { appendFileSync, mkdirSync, mkdtempSync, renameSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { rename } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Browse, isPicture, keepsSecrets } from "../hic-core/src/browse.ts";
import { sizeOf, type Said } from "../hic-core/src/protocol.ts";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const until = async (f: () => unknown, ms = 6000) => { for (const end = Date.now() + ms; Date.now() < end; await sleep(3)) if (f()) return; throw new Error("timed out"); };
const KEY = "the-very-secret-key";
let top = "", dir = "", said: any[] = [], b: Browse;
beforeEach(() => {
  top = mkdtempSync(join(tmpdir(), "hic-browse-"));
  dir = join(top, "work");
  mkdirSync(join(dir, "src"), { recursive: true });
  said = [];
  b = new Browse({ root: () => dir, say: (m: Said) => said.push(m), secrets: () => [KEY], every: 15, pace: 2 });
});
afterEach(() => { b.close(); rmSync(top, { recursive: true, force: true }); });
const of = (to: string) => said.filter((m) => m.to === to);
/** The text as a page has it. */
const page = (to: string) => of(to).reduce((t, { text: x }) => (x ? (x.fresh ? "" : t).slice(0, x.from) + x.add + (x.fresh ? "" : t).slice(x.from + x.del) : ""), "");
const last = (to: string) => of(to).at(-1);
const see = async (path: unknown, to = String(path)) => { b.look(to, path); await until(() => last(to) && (!last(to).text || last(to).text.whole)); return last(to); };

test("a folder: folders first, in the order people expect, and what changes in it", async () => {
  for (const n of ["b10.ts", "b2.ts", "A.md", ".env"]) writeFileSync(join(dir, n), "123");
  symlinkSync(join(dir, "src"), join(dir, "link"));
  symlinkSync(join(dir, "nowhere"), join(dir, "broken"));
  expect((await see("", "a")).folder).toEqual({ list: [{ name: "link", dir: true }, { name: "src", dir: true }, { name: ".env", size: 3 }, { name: "A.md", size: 3 }, { name: "b2.ts", size: 3 }, { name: "b10.ts", size: 3 }, { name: "broken" }] });
  await sleep(60);
  expect(of("a")).toHaveLength(1);
  writeFileSync(join(dir, "new.txt"), "");
  await until(() => of("a").length === 2);
  expect(last("a").folder.list).toContainEqual({ name: "new.txt", size: 0 });
  b.unlook("a");
  writeFileSync(join(dir, "newer.txt"), "");
  await sleep(60);
  expect(of("a")).toHaveLength(2);
});

test("a long text comes in pieces, and an edit is only what is different", async () => {
  const lines = Array.from({ length: 12_000 }, (_, i) => `line ${i} "ü😀"`);
  const f = join(dir, "long.txt");
  writeFileSync(f, lines.join("\n"));
  await see("long.txt");
  expect(page("long.txt")).toBe(lines.join("\n"));
  expect(of("long.txt").length).toBeGreaterThan(3);
  for (const m of said) expect(sizeOf(m)).toBeLessThan(70_000);
  expect(of("long.txt").filter((m) => m.text.fresh)).toHaveLength(1);
  const n = said.length;
  lines[6000] = "another line";
  writeFileSync(f, lines.join("\n"));
  await until(() => page("long.txt") === lines.join("\n"));
  expect(said.slice(n).reduce((sum, m) => sum + m.text.add.length, 0)).toBeLessThan(20);
  appendFileSync(f, "\nthe end");
  await until(() => page("long.txt").endsWith("\nthe end"));
  // Lost on the way: from the beginning.
  b.again();
  await until(() => of("long.txt").filter((m) => m.text.fresh).length === 2 && last("long.txt").text.whole);
  expect(page("long.txt")).toBe(`${lines.join("\n")}\nthe end`);
});

test("one that goes, comes back, is replaced, or turns into something else", async () => {
  const f = join(dir, "a.txt");
  writeFileSync(f, "");
  expect((await see("a.txt")).text).toEqual({ from: 0, del: 0, add: "", size: 0, fresh: true, whole: true });
  unlinkSync(f);
  await until(() => last("a.txt").none);
  expect(last("a.txt").none).toEqual({ why: "missing" });
  writeFileSync(join(dir, "tmp"), "back\r\nagain");
  renameSync(join(dir, "tmp"), f);
  await until(() => last("a.txt").text);
  expect(page("a.txt")).toBe("back\nagain");
  writeFileSync(f, new Uint8Array([1, 2, 0, 3]));
  await until(() => last("a.txt").none);
  expect(last("a.txt").none).toEqual({ why: "other", size: 4 });
});

test("nothing outside of the folder, by no way, and no pipe is opened", async () => {
  writeFileSync(join(top, "private.txt"), "private");
  mkdirSync(join(top, "work2"));
  symlinkSync(top, join(dir, "up"));
  symlinkSync(join(top, "private.txt"), join(dir, "file"));
  for (const p of ["..", "../private.txt", "src/../../private.txt", join(top, "private.txt"), "/etc/passwd", "../work2", "up", "up/private.txt", "file"]) expect([p, (await see(p)).none]).toEqual([p, { why: "outside" }]), b.unlook(p);
  for (const p of ["nope", "src/nope", "a\0b", "x".repeat(3000), 5, null, { a: 1 }]) expect((await see(p, `bad ${said.length}`)).none, String(p)).toEqual({ why: "missing" }), b.close();
  expect(await b.picture("../private.txt")).toBe("outside");
  if (process.platform === "win32") return;
  Bun.spawnSync(["mkfifo", join(dir, "pipe")]);
  expect((await see("pipe")).none).toEqual({ why: "other" });
  expect(JSON.stringify(said)).not.toContain('"private"');
});

test("secrets: hidden in a text, and a file that is there for them isn't shown", async () => {
  writeFileSync(join(dir, "config.ts"), `const a = "${KEY}";\nPASSWORD=hunter2000\nok\n`);
  await see("config.ts");
  expect(page("config.ts")).toBe('const a = "[hidden]";\nPASSWORD=[hidden]\nok\n');
  mkdirSync(join(dir, ".ssh"));
  for (const n of [".env", ".env.local", "server.pem", "id_ed25519", ".npmrc", "credentials.json", ".ssh/config"]) {
    writeFileSync(join(dir, n), "\x89PNG 12345678");
    expect([n, (await see(n)).none]).toEqual([n, { why: "secret", size: 14 }]);
    expect(await b.picture(n)).toBe("secret");
    b.close();
  }
  for (const n of [".env.example", "auth.ts", "secrets.test.ts", "keys.md", "monkey.txt", "environment.ts", "src/token.go"]) expect([n, keepsSecrets(n)]).toEqual([n, false]);
});

test("pictures, by what is in them", async () => {
  const png = Buffer.from("\x89PNG\r\n\x1a\n and more", "latin1");
  writeFileSync(join(dir, "p.dat"), png);
  writeFileSync(join(dir, "fake.png"), "<script>");
  expect((await see("p.dat")).picture).toEqual({ size: png.length, v: expect.any(String) });
  expect(await b.picture("p.dat")).toEqual(png);
  expect((await see("fake.png")).text.add).toBe("<script>");
  expect([await b.picture("fake.png"), await b.picture("src"), await b.picture("none.png")]).toEqual(["other", "other", "missing"]);
  expect(isPicture(Buffer.from("RIFF1234WEBPVP8 "))).toBe(true);
});

test("a very long one is cut at a line, the rest of pi goes on meanwhile, and at most 8 are open", async () => {
  writeFileSync(join(dir, "big.log"), "0123456789 some words, a=b, and more of them\n".repeat(60_000));
  b.look("big", "big.log");
  let late = 0;
  for (let was = performance.now(); !last("big")?.text.whole; ) { await sleep(2); const now = performance.now(); late = Math.max(late, now - was); was = now; }
  expect(late).toBeLessThan(150);
  expect(last("big").text).toMatchObject({ cut: true, size: 60_000 * 45 });
  expect(page("big").length).toBeGreaterThan(1_000_000);
  expect(page("big").endsWith("them\n")).toBe(true);
  for (let i = 0; i < 8; i++) b.look(`l${i}`, "");
  expect(last("l7").none).toEqual({ why: "failed" });
});

test("what is exchanged for a link while it's read isn't shown: a folder, a text, a picture", async () => {
  mkdirSync(join(top, "private"));
  writeFileSync(join(top, "private/diary"), "the diary");
  writeFileSync(join(top, "private/p.png"), Buffer.from("\x89PNG diary", "latin1"));
  // The session's folder is asked for before each step: the second time something else is there.
  let asked = 0;
  const root = () => { if (++asked === 2) { renameSync(join(dir, "src"), join(top, "away")); symlinkSync(join(top, "private"), join(dir, "src")); } return dir; };
  const x = new Browse({ root, say: (m: Said) => said.push(m), secrets: () => [], every: 15, pace: 2 });
  x.look("x", "src");
  await until(() => last("x"));
  x.close();
  expect(of("x")).toEqual([{ t: "file", to: "x", none: { why: "outside" } }]);
  // The same for files, over and over.
  let over = false;
  const swaps = (async () => {
    for (const [n, to] of [["b.txt", "private/diary"], ["b.png", "private/p.png"]] as const) { writeFileSync(join(dir, n), n === "b.png" ? Buffer.from("\x89PNG mine", "latin1") : "mine"); symlinkSync(join(top, to), join(top, `link-${n}`)); }
    while (!over) for (const n of ["b.txt", "b.png"]) {
      await rename(join(dir, n), join(top, `away-${n}`));
      await rename(join(top, `link-${n}`), join(dir, n));
      await rename(join(dir, n), join(top, `link-${n}`));
      await rename(join(top, `away-${n}`), join(dir, n));
    }
  })();
  const pictures: unknown[] = [];
  for (const end = Date.now() + 700; Date.now() < end; await sleep(2)) {
    b.look("t", "b.txt");
    const p = await b.picture("b.png");
    if (typeof p !== "string") pictures.push(p.toString("latin1"));
    b.unlook("t");
  }
  over = true;
  await swaps;
  expect(JSON.stringify([said, pictures])).not.toContain("diary");
});
