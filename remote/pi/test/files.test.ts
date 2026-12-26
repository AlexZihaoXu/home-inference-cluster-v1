import { expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Coming, Commands } from "../hic-core/src/commands.ts";
import { clearFiles, fileName, note, offers, upToNote, withoutNote } from "../hic-core/src/files.ts";
import { Mapping } from "../hic-core/src/items.ts";

const png = { path: "/tmp/hic-files-abcdef/a (1).png", name: "a (1).png", type: "image/png", size: 120_400 };
const log = { path: "C:\\Temp\\hic-files-abcdef\\b.log", name: "b.log", type: "text/plain", size: 12 };

test("names are names of a file, on every system", () => {
  const names = { "a.png": "a.png", "../../etc/passwd": "passwd", "C:\\x\\y.txt": "y.txt", "a\nb\u202e.txt": "a b.txt", "": "file", "..": "file", "con.txt": "file-con.txt", 'q?"*.md': "q---.md", "~/x": "x", ".env": ".env", "a. ": "a", "[x](y).md": "-x-(y).md" };
  for (const [from, to] of Object.entries(names)) expect([from, fileName(from)]).toEqual([from, to]);
  expect(fileName(`${"é".repeat(300)}.jpeg`)).toBe(`${"é".repeat(75)}.jpeg`);
  expect(fileName(undefined)).toBe("file");
  expect(offers([{ id: "a", name: "x", type: "image/png", size: 5 }])).toEqual([{ id: "a", name: "x", type: "image/png", size: 5 }]);
  expect(offers(Array(21).fill({ id: "a", name: "x", type: "image/png", size: 5 }))).toBeUndefined();
});

test("what the message says about them is taken out again for the page, also after pi has added to it", () => {
  const said = `Look at this\n\n${note([png, log])}`, hint = "\n\n[Image: original 4000x3000, displayed at 1568x1176. Multiply coordinates by 2.55 to map to original image.]";
  expect(said).toBe("Look at this\n\n[Files sent from HIC, saved on this computer:\n- /tmp/hic-files-abcdef/a (1).png (image/png, 120 KB)\n- C:\\Temp\\hic-files-abcdef\\b.log (text/plain, 12 B)]");
  expect([withoutNote(said), withoutNote(said + hint), withoutNote(note([png]) + hint), withoutNote("no files")]).toEqual(["Look at this", "Look at this", "", "no files"]);
  expect(upToNote(said + hint)).toBe(said);

  const coming = new Coming(), map = new Mapping();
  coming.add({ text: said, files: ["b.log"] });
  expect(coming.take("Look at this")).toBeUndefined();
  const from = coming.take(said + hint)!;
  expect(from).toEqual({ files: ["b.log"] });
  map.entry({ type: "custom", id: "1", parentId: null, timestamp: "", customType: "hic", data: { from: "hic", what: "message", ...from } });
  const content = [{ type: "text", text: said + hint }, { type: "image" }];
  expect(map.message({ role: "user", timestamp: 1, content })).toEqual([{ kind: "user", id: "u1", at: 1, text: "Look at this", images: 1, from: "hic", files: ["b.log"] }]);
  // Without the mark it's a message like any other.
  expect(map.message({ role: "user", timestamp: 2, content: said })).toMatchObject([{ text: said, from: "pi" }]);
  map.entry({ type: "custom", id: "2", parentId: null, timestamp: "", customType: "hic", data: { from: "hic", what: "message", typed: "/skill:pdf", files: ["b.log"] } });
  expect(map.message({ role: "user", timestamp: 3, content: `<skill name="pdf" location="/x">\nLong\n</skill>\n\n${note([log])}` })).toMatchObject([{ text: "/skill:pdf", typed: "/skill:pdf", files: ["b.log"] }]);
});

test("files go along with a message, also with a skill, but not with a command or a template", () => {
  const others = [{ name: "deploy", source: "extension" }, { name: "review", source: "prompt" }, { name: "skill:pdf", source: "skill" }];
  const c = new Commands({ others: () => others } as never);
  for (const [text, takes] of [["", true], ["look", true], ["/home/me/x is broken", true], ["/new files aren't seen", true], ["/skill:pdf", true], ["/skill:pdf read it", true], ["/compact", false], ["/deploy", false], ["/review a", false], ["/settings", false]] as const) expect([text, c.takesFiles(text)]).toEqual([text, takes]);
});

test("only our folders are cleared, and only old ones", () => {
  const root = mkdtempSync(join(tmpdir(), "clear-")), old = new Date(Date.now() - 100_000);
  for (const n of ["hic-files-aaaaaa", "hic-files-bbbbbb", "hic-files-other", "x"]) { mkdirSync(join(root, n)); writeFileSync(join(root, n, "f"), ""); if (n !== "hic-files-bbbbbb") utimesSync(join(root, n, "f"), old, old); utimesSync(join(root, n), old, old); }
  clearFiles(50_000, root);
  expect(["hic-files-aaaaaa", "hic-files-bbbbbb", "hic-files-other", "x"].map((n) => existsSync(join(root, n)))).toEqual([false, true, true, true]);
  rmSync(root, { recursive: true });
});
