// What pages are shown of the session's folder, with real files.

import { afterEach, beforeEach, expect, test } from "bun:test";
import { appendFileSync, mkdirSync, mkdtempSync, renameSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { rename } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Browse, isPicture, keepsSecrets, mediaType, PART } from "../hic-core/src/browse.ts";
import { sizeOf, type Said } from "../hic-core/src/protocol.ts";
import { shownType } from "../../../web/server/src/files/kind.ts";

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

test("a video or a sound, and what is neither", async () => {
  writeFileSync(join(dir, "clip.mp4"), Buffer.from("\0\0\0\x18ftypisom\0\0", "latin1"));
  writeFileSync(join(dir, "doc.pdf"), "%PDF-1.7\n1 0 obj\n");
  writeFileSync(join(dir, "colors.log"), "\x1b[31mred\x1b[0m\tok\n");
  expect((await see("clip.mp4")).media).toEqual({ size: 14, v: expect.any(String), type: "video/mp4" });
  expect((await see("doc.pdf")).none).toEqual({ why: "other", size: 17 });
  await see("colors.log");
  expect(page("colors.log")).toContain("red");
  // The server knows the same kinds.
  for (const s of ["\0\0\0\x20ftypM4A ", "\0\0\0\x20ftypheic", "\0\0\0\x20ftypavif", "\0\0\0\x20ftypqt  ", "\x1aE\xdf\xa3\0\0webm", "\x1aE\xdf\xa3\0\0matroska", "OggS", "OggS\0\x80theora", "ID3", "fLaC", "RIFF\0\0\0\0WAVE", "RIFF\0\0\0\0AVI ", "\xff\xfb\x90\0", "\xff\xf1\x50\x80", "\xff\xfeh\0", "GIF89a", "text", ""]) {
    const b = Buffer.from(s, "latin1"), theirs = shownType(b);
    expect([s, mediaType(b)]).toEqual([s, theirs?.startsWith("image/") ? undefined : theirs ?? undefined]);
  }
});

test("any file in parts: bytes as they are from any place, a text with its secrets hidden to the end", async () => {
  const all = async (path: string, load: string) => { const got: Buffer[] = []; for (let from = 0; ; ) { const p = await b.part(path, from, PART, load); if (typeof p === "string") return p; got.push(p.bytes); from += p.bytes.length; if (p.last) return Buffer.concat(got); } };
  const film = Buffer.alloc(PART * 2 + 77, "\0abc\xff\xd8", "latin1");
  writeFileSync(join(dir, "x.bin"), film);
  expect(await b.part("x.bin", PART * 2, PART, "a")).toMatchObject({ bytes: film.subarray(PART * 2), size: film.length, last: true, type: "application/octet-stream" });
  expect(await b.part("x.bin", 5, 3, "a")).toMatchObject({ bytes: film.subarray(5, 8), last: false });
  expect((await all("x.bin", "a") as Buffer).equals(film)).toBe(true);
  // Line ends, a mark at the beginning and letters of any encoding stay. One secret lies across two parts, another at the end.
  const before = Buffer.concat([Buffer.from("\ufeffone\r\nGr\u00fc\u00dfe\r\n"), Buffer.from([0x63, 0x61, 0x66, 0xe9, 10])]), line = "a plain line of text\n";
  const fill = Buffer.from(line.repeat(Math.ceil((PART - before.length) / line.length)).slice(0, PART - before.length - 10));
  writeFileSync(join(dir, "big.log"), Buffer.concat([before, fill, Buffer.from(` ${KEY} \n`), Buffer.from(line.repeat(PART / line.length)), Buffer.from(KEY)]));
  const text = await all("big.log", "t") as Buffer;
  expect(text.equals(Buffer.concat([before, fill, Buffer.from(" [hidden] \n"), Buffer.from(line.repeat(PART / line.length)), Buffer.from("[hidden]")]))).toBe(true);
  // It changes meanwhile: half of each would be neither.
  expect(await b.part("big.log", 0, PART, "u")).toMatchObject({ last: false });
  writeFileSync(join(dir, "big.log"), "new");
  expect(await b.part("big.log", PART, PART, "u")).toBe("failed");
  writeFileSync(join(dir, ".env"), "A=1");
  writeFileSync(join(dir, "none"), "");
  expect([await b.part(".env", 0, 9, "x"), await b.part("../x", 0, 9, "x"), await b.part("src", 0, 9, "x"), await b.part("x.bin", -1, 9, "x"), await b.part("x.bin", 0, 0, "x")]).toEqual(["secret", "outside", "other", "failed", "failed"]);
  expect(await b.part("none", 0, 9, "x")).toMatchObject({ bytes: Buffer.alloc(0), last: true });
});
