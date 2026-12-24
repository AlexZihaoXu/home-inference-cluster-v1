// The model's files (INF-6): names, edits, reading, state along branches, approval, restore, limits, the tools
// and the API around them.

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Database } from "bun:sqlite";
import { createApp, type App } from "../src/app.ts";
import { parseConfig } from "../src/config.ts";
import { MIGRATIONS, Store } from "../src/db.ts";
import { applyEdits, prepareEditArguments } from "../src/files/edit-diff.ts";
import { bytesOf, lineIndexOf } from "../src/files/bytes.ts";
import { countLines } from "../src/files/lines.ts";
import { Finder } from "../src/files/find.ts";
import { filesIntro } from "../src/files/intro.ts";
import { cleanPath } from "../src/files/paths.ts";
import { readText, said } from "../src/files/reading.ts";
import { fileNote, Files, type FileRow } from "../src/files/state.ts";
import { cleanTitle, FileSpace, LIMITS, listFolder, makeFileTools, shortArgs, type FileLog, type Limits } from "../src/files/tools.ts";
import { systemPrompt, type HistoryItem, type NodeClient } from "../src/llm.ts";
import { Run, type GenerateSink } from "../src/runs.ts";
import { uiSteps, type FileView, type StoredSteps } from "../src/steps.ts";
import { addUser, fetchAs } from "./helpers.ts";

test("the file code can't reach a file system, a process or the network", () => {
  const dir = join(import.meta.dir, "../src/files");
  const files = readdirSync(dir);
  expect(files.length).toBeGreaterThan(4);
  for (const f of files) {
    const src = readFileSync(join(dir, f), "utf8").replace(/^\s*\/\/.*$|\/\*[\s\S]*?\*\//gm, "");
    const from = [...src.matchAll(/^\s*(?:import|export)\s+(type\s)?[^;"]*?from\s+"([^"]+)"/gm)];
    // Only its own files; anything else only as types, which are gone when it runs.
    for (const [, type, name] of from) expect({ f, name, ok: /^\.\/[\w-]+\.ts$/.test(name!) || !!type }).toMatchObject({ ok: true });
    expect((src.match(/\bimport\b/g) ?? []).length).toBe(from.filter((m) => m[0].trim().startsWith("import")).length);
    expect(src).not.toMatch(/\brequire\b|\bBun\b|\bprocess\b|node:|bun:|\bfetch\b|\beval\b|\bFunction\(|globalThis|\bDeno\b|child_process/);
  }
});

describe("names", () => {
  test("plain names and folders; one leading / or ./ goes", () => {
    for (const [a, b] of [["snake.html", "snake.html"], ["/notes.md", "notes.md"], ["./a/b.md", "a/b.md"], [" trip plan.md ", "trip plan.md"], ["Montre\u0301al.md", "Montréal.md"], [".env", ".env"], ["旅行.md", "旅行.md"]]) expect(cleanPath(a)).toBe(b!);
  });
  test("everything else is refused", () => {
    for (const p of ["", "  ", "..", "../x", "a/../b", "a/./b", "/../x", ".//x", "//x", "a//b", "a/", "/", "./", "~/x", "C:\\x", "C:/x", "a\\b", "file:x", "a\u0000b", "a\nb", "a\n", "\u202Egnp.html", "a\u200bb", "x".repeat(101), "a/".repeat(6) + "b", "ab/".repeat(70) + "c", "a/ b", 5, null, undefined, {}]) {
      expect(() => cleanPath(p)).toThrow();
    }
  });
});

describe("edits (pi's rules)", () => {
  const e = (oldText: string, newText: string) => ({ oldText, newText });
  test("one and several, all matched against the original", () => {
    expect(applyEdits("a b c", [e("b", "x")], "f")).toBe("a x c");
    expect(applyEdits("one\ntwo\nthree\n", [e("three", "one"), e("one", "three")], "f")).toBe("three\ntwo\none\n");
  });
  test("not found, more than once, empty, overlapping, no change", () => {
    expect(() => applyEdits("abc", [e("x", "y")], "f.md")).toThrow("Could not find the exact text in f.md");
    expect(() => applyEdits("abc", [e("a", "y"), e("x", "y")], "f.md")).toThrow("Could not find edits[1] in f.md");
    expect(() => applyEdits("aa", [e("a", "y")], "f.md")).toThrow("Found 2 occurrences");
    expect(() => applyEdits("abc", [e("", "y")], "f.md")).toThrow("oldText must not be empty");
    expect(() => applyEdits("abcd", [e("abc", "x"), e("cd", "y")], "f.md")).toThrow("edits[0] and edits[1] overlap");
    expect(() => applyEdits("abc", [e("a", "a")], "f.md")).toThrow("No changes made");
  });
  test("touching edits don't overlap; special patterns are plain text", () => {
    expect(applyEdits("abcd", [e("ab", "1"), e("cd", "2")], "f")).toBe("12");
    expect(applyEdits("price: X", [e("X", "$& $1 $$")], "f")).toBe("price: $& $1 $$");
  });
  test("fuzzy: smart quotes, dashes and trailing spaces; other lines keep their text", () => {
    const text = "say “hi”  \nkeep “this” — as is  \nend\n";
    expect(applyEdits(text, [e('say "hi"\n', "say hello\n")], "f")).toBe("say hello\nkeep “this” — as is  \nend\n");
    // Two that are the same after normalizing count as two.
    expect(() => applyEdits("a – b\na - b\n", [e("a - b", "x")], "f")).toThrow("Found 2 occurrences");
    expect(applyEdits("a\u00a0b\nc\n", [e("a b", "x"), e("c", "d")], "f")).toBe("x\nd\n");
  });
  test("line endings and a byte order mark stay", () => {
    expect(applyEdits("a\r\nb\r\nc\r\n", [e("b\nc", "x\ny")], "f")).toBe("a\r\nx\r\ny\r\n");
    expect(applyEdits("a\r\nb\nc\n", [e("b", "x\ny")], "f")).toBe("a\r\nx\ny\nc\n");
    expect(applyEdits("\uFEFFa\nb", [e("a", "x")], "f")).toBe("\uFEFFx\nb");
    expect(applyEdits("a\rb\rc", [e("b", "x\ny")], "f")).toBe("a\rx\ry\rc");
  });
  test("arguments the way models get them wrong", () => {
    const want = { path: "f", edits: [e("a", "b")] };
    expect(prepareEditArguments({ path: "f", edits: JSON.stringify([e("a", "b")]) })).toEqual(want);
    expect(prepareEditArguments({ path: "f", edits: JSON.stringify(e("a", "b")) })).toEqual(want);
    expect(prepareEditArguments({ path: "f", edits: e("a", "b") })).toEqual(want);
    expect(prepareEditArguments({ path: "f", oldText: "a", newText: "b" })).toEqual(want);
    expect(prepareEditArguments({ path: "f", edits: [e("a", "b")], oldText: "c", newText: "d" })).toEqual({ path: "f", edits: [e("a", "b"), e("c", "d")] });
    expect(prepareEditArguments({ path: "f", edits: "not json" })).toEqual({ path: "f", edits: "not json" });
    expect(prepareEditArguments(null)).toBe(null);
    // What came stays as it came: it goes back to the model as its history.
    const raw = { path: "f", edits: "[]" };
    prepareEditArguments(raw);
    expect(raw).toEqual({ path: "f", edits: "[]" });
  });
});

describe("reading", () => {
  const text = Array.from({ length: 10 }, (_, i) => `line ${i + 1}`).join("\n");
  const readLines = async (t: string, offset?: number, limit?: number, position?: number) => said(await readText(bytesOf(t), lineIndexOf(t), { offset, limit, position }));
  test("offset and limit", async () => {
    expect(await readLines(text)).toBe(text);
    expect(await readLines(text, 9)).toBe("line 9\nline 10");
    expect(await readLines(text, 2, 2)).toBe("line 2\nline 3\n\n[7 more lines in file. Use offset=4 to continue.]");
    expect(await readLines(text, 9, 50)).toBe("line 9\nline 10");
    expect(await readLines(`${text}\n`, 9, 2)).toBe("line 9\nline 10\n");
    expect(readLines(text, 11)).rejects.toThrow("Offset 11 is beyond end of file (10 lines total)");
    expect(await readLines("")).toBe("");
  });
  test("long ones are cut at whole lines and say how to go on", async () => {
    const many = Array.from({ length: 2500 }, (_, i) => `l${i + 1}`).join("\n");
    expect(await readLines(many)).toEndWith("l2000\n\n[Showing lines 1-2000 of 2500. Use offset=2001 to continue.]");
    expect(await readLines(many, 2001)).toEndWith("l2500");
    const wide = Array.from({ length: 100 }, () => "é".repeat(500)).join("\n");
    expect(await readLines(wide)).toMatch(/\[Showing lines 1-51 of 100 \(50\.0KB limit\)\. Use offset=52 to continue\.\]$/);
    expect(await readLines(Array.from({ length: 2000 }, () => "a").join("\n") + "\n")).not.toContain("Showing");
  });
  test("a very long line is read by place, never in the middle of a letter", async () => {
    const t = `first\n${"é€😀".repeat(20_000)}\nnext`;
    const all: string[] = [];
    for (let position = 0; ; ) {
      const p = await readText(bytesOf(t), lineIndexOf(t), { offset: 2, position });
      expect(p.text).not.toContain("\ufffd");
      expect(p.text.length).toBeGreaterThan(0);
      all.push(p.text);
      if (p.next?.position === undefined) {
        expect(p.next).toEqual({ offset: 3 });
        expect(p.notice).toContain("That is its end. Use offset=3 for the next line.");
        break;
      }
      expect(p.notice).toContain(`Use offset=2 and position=${p.next.position} to continue in it.`);
      position = p.next.position;
    }
    expect(all.join("")).toBe("é€😀".repeat(20_000));
    // Lines before it come whole, and then it's named.
    expect(await readLines(t, 1)).toBe("first\n\n[Showing lines 1-1 of 3 (50.0KB limit). Use offset=2 to continue.]");
    expect(readLines(t, 2, undefined, 999_999)).rejects.toThrow("beyond the end of line 2");
  });
  test("lines are counted like an editor does", () => {
    expect(["", "a", "a\n", "a\nb", "\n", "\n\n"].map(countLines)).toEqual([0, 1, 1, 2, 1, 2]);
  });
  test("ls: everything below a folder, with what it is", async () => {
    const m = memory();
    const s = m.space(["a1"]);
    for (const path of ["b.md", "site/index.html", "site/css/a.css", "A.md"]) await call(s, "write", { path, content: "one\ntwo" });
    s.makeFolder("later");
    expect(listFolder(s.files, "")).toEqual(["A.md (Markdown, 7B, 2 lines)", "b.md (Markdown, 7B, 2 lines)", "site/css/a.css (Code, 7B, 2 lines)", "site/index.html (Page, 7B, 2 lines)", "later/ (empty folder)"]);
    expect(listFolder(s.files, "site")).toEqual(["site/css/a.css (Code, 7B, 2 lines)", "site/index.html (Page, 7B, 2 lines)"]);
  });
});

/** Rows kept in memory, for one chat with several messages. */
function memory() {
  const rows: Array<FileRow & { content: string | null }> = [];
  const log = (message: string): FileLog => ({
    add: (c) => {
      const row = { id: `r${rows.length + 1}`, message_id: message, seq: rows.length + 1, path: c.path, op: c.op, size: c.size, lines: c.lines, versions: c.versions == null ? null : +c.versions, title: c.title ?? null, ref: c.ref ?? null, to_path: c.to_path ?? null, blob_id: c.blob_id ?? null, by_user: +(c.by_user ?? false), created_at: rows.length + 1, content: c.content };
      rows.push(row);
      return row;
    },
    content: (id) => rows.find((r) => r.id === id)?.content ?? null,
    stored: () => rows.reduce((n, r) => n + r.size, 0),
    original: () => { throw new Error("no uploads here"); },
    text: () => { throw new Error("no uploads here"); },
    looks: () => { throw new Error("no uploads here"); },
    search: async (files, q) => {
      const f = new Finder(q);
      for (const x of files) f.text(x.path, x.content!);
      return f.found;
    },
  });
  const at = (...path: string[]) => new Files(rows, path);
  const space = (path: string[], limits?: Limits) => new FileSpace(at(...path), log(path[path.length - 1]!), limits);
  const text = (path: string[], name: string) => log("").content(at(...path).get(name)!.id);
  return { rows, at, space, text };
}
const none: FileLog = { add: () => { throw new Error("no"); }, content: () => null, stored: () => 0, original: () => bytesOf(""), text: () => bytesOf(""), looks: async () => [], search: async () => ({ hits: [], total: 0, files: 0 }) };
const call = async (s: FileSpace, name: string, args: Record<string, unknown>) => {
  const r = await makeFileTools(s).find((t) => t.name === name)!.execute("c", args as never);
  return { text: (r.content[0] as { text: string }).text, error: (r as { isError?: boolean }).isError === true, view: (r.details as { view: FileView }).view };
};

describe("state along the path", () => {
  test("an edited message, a retry and another branch each start from what was there", async () => {
    const m = memory();
    await call(m.space(["a1"]), "write", { path: "f.md", content: "one", versions: true });
    await call(m.space(["a1", "a2"]), "edit", { path: "f.md", edits: [{ oldText: "one", newText: "two" }] });
    await call(m.space(["a1", "b2"]), "edit", { path: "f.md", edits: [{ oldText: "one", newText: "three" }] });
    await call(m.space(["a1", "b2"]), "write", { path: "g.md", content: "g" });
    expect(m.text(["a1"], "f.md")).toBe("one");
    expect(m.text(["a1", "a2"], "f.md")).toBe("two");
    expect(m.text(["a1", "b2"], "f.md")).toBe("three");
    expect(m.at("a1", "a2").list().map((f) => f.path)).toEqual(["f.md"]);
    expect(m.at("c1").list()).toEqual([]);
  });
  test("one version for each reply, one card for each file", async () => {
    const m = memory();
    const s = m.space(["a1"]);
    await call(s, "write", { path: "f.html", content: "1" });
    await call(s, "edit", { path: "f.html", edits: [{ oldText: "1", newText: "2" }] });
    const t = m.space(["a1", "a2"]);
    await call(t, "edit", { path: "f.html", edits: [{ oldText: "2", newText: "3" }] });
    await call(t, "edit", { path: "f.html", edits: [{ oldText: "3", newText: "4" }] });
    const f = m.at("a1", "a2");
    expect(f.get("f.html")).toMatchObject({ versions: true, id: "r4", history: [{ id: "r2" }, { id: "r4" }] });
    expect(f.cards.get("a1")).toEqual([{ path: "f.html", action: "created", id: "r2", v: 1 }]);
    expect(f.cards.get("a2")).toEqual([{ path: "f.html", action: "edited", id: "r4", v: 2 }]);
  });
  test("versions: the model decides, and a rewrite without it keeps the setting", async () => {
    const m = memory();
    const s = m.space(["a1"]);
    await call(s, "write", { path: "f.md", content: "1", versions: false });
    expect(s.files.get("f.md")!.versions).toBe(false);
    await call(s, "write", { path: "f.md", content: "2" });
    expect(s.files.get("f.md")!.versions).toBe(false);
    await call(s, "write", { path: "f.md", content: "2", versions: true });
    expect(s.files.get("f.md")!.versions).toBe(true);
  });
});

describe("deleting needs the user", () => {
  const start = async () => {
    const m = memory();
    await call(m.space(["a1"]), "write", { path: "f.md", content: "text" });
    const r = await call(m.space(["a1", "a2"]), "delete", { path: "f.md" });
    expect(r.text).toBe("The user will be asked whether to delete f.md. It stays until they approve.");
    return { m, ask: m.at("a1", "a2").get("f.md")!.ask! };
  };
  test("the tool only asks", async () => {
    const { m } = await start();
    expect(m.text(["a1", "a2"], "f.md")).toBe("text");
    expect(m.at("a1", "a2").cards.get("a2")).toMatchObject([{ action: "delete", ask: { status: "open" } }]);
    expect(m.rows.some((r) => r.op === "delete")).toBe(false);
  });
  test("delete, then bring it back", async () => {
    const { m, ask } = await start();
    m.space(["a1", "a2"]).answer("f.md", ask, "delete");
    const f = m.at("a1", "a2");
    expect(f.list()).toEqual([]);
    expect(f.cards.get("a2")![0]!.ask!.status).toBe("deleted");
    expect(fileNote(f, "a2")).toBe("\n\n<file-changes>\nThe user did this with the files since your reply:\n- f.md: deleted, as you asked\n</file-changes>");
    expect((await call(m.space(["a1", "a2", "a3"]), "read", { path: "f.md" })).text).toBe("File not found: f.md. This chat has no files yet.");
    expect(() => m.space(["a1", "a2"]).answer("f.md", ask, "delete")).toThrow("no longer open");
    m.space(["a1", "a2"]).restore("f.md", "r1");
    expect(m.text(["a1", "a2"], "f.md")).toBe("text");
    expect(m.at("a1").get("f.md")).toBeDefined(); // the branch before never changed
  });
  test("keep, also some replies later; a change in between withdraws the question", async () => {
    const { m, ask } = await start();
    m.space(["a1", "a2", "a3"]).answer("f.md", ask, "keep");
    const f = m.at("a1", "a2", "a3");
    expect(f.cards.get("a2")![0]!.ask!.status).toBe("kept");
    expect(fileNote(f, "a3")).toContain("- f.md: kept; the user doesn't want it deleted");
    expect(fileNote(f, "a2")).toBe("");
    const n = await start();
    await call(n.m.space(["a1", "a2", "a3"]), "write", { path: "f.md", content: "new" });
    expect(n.m.at("a1", "a2", "a3").cards.get("a2")![0]!.ask!.status).toBe("gone");
    expect(() => n.m.space(["a1", "a2", "a3"]).answer("f.md", n.ask, "delete")).toThrow("no longer open");
  });
});

test("restoring adds a version on top, and the model is told to read it", async () => {
  const m = memory();
  await call(m.space(["a1"]), "write", { path: "f.md", content: "one" });
  await call(m.space(["a1", "a2"]), "write", { path: "f.md", content: "two" });
  expect(() => m.space(["a1", "a2"]).restore("f.md", "r2")).toThrow("current version");
  expect(() => m.space(["a1", "a2"]).restore("f.md", "zzz")).toThrow("isn't here");
  m.space(["a1", "a2"]).restore("f.md", "r1");
  const f = m.at("a1", "a2");
  expect(m.text(["a1", "a2"], "f.md")).toBe("one");
  expect(f.get("f.md")!.history.map((v) => [v.id, v.restored])).toEqual([["r1", undefined], ["r2", undefined], ["r3", 1]]);
  expect(f.cards.get("a2")).toMatchObject([{ id: "r2", v: 2 }]);
  expect(fileNote(f, "a2")).toContain("- f.md: an earlier version was brought back. Read it before you change it.");
  await call(m.space(["a1", "a2", "a3"]), "edit", { path: "f.md", edits: [{ oldText: "one", newText: "four" }] });
  expect(m.at("a1", "a2", "a3").get("f.md")!.history).toHaveLength(4);
});

test("limits and refusals, in words the model can act on", async () => {
  const limits = { file: 100, edited: 100, files: 2, stored: 250 };
  const m = memory();
  const s = m.space(["a1"], limits);
  const err = async (name: string, args: Record<string, unknown>) => {
    const r = await call(s, name, args);
    expect(r.error).toBe(true);
    expect(r.view.error).toBeTruthy();
    return r.text;
  };
  expect(await err("write", { path: "a.md", content: "x".repeat(101) })).toContain("over the limit of 100B for one file");
  await call(s, "write", { path: "a.md", content: "x".repeat(90) });
  expect(await err("edit", { path: "a.md", edits: [{ oldText: "x".repeat(90), newText: "y".repeat(200) }] })).toContain("over the limit");
  expect(await err("write", { path: "a.md/b.md", content: "x" })).toContain("a.md is a file, not a folder");
  await call(s, "write", { path: "d/b.md", content: "x".repeat(90) });
  expect(await err("write", { path: "c.md", content: "x" })).toContain("already has 2 files");
  expect(await err("write", { path: "a.md", content: "z".repeat(90) })).toContain("storage for this chat's files is full");
  expect(await err("write", { path: "a.md", content: "a\u0000b" })).toContain("only hold text");
  expect(await err("write", { path: "../a.md", content: "x" })).toContain("isn't allowed");
  expect(await err("read", { path: "nope.md" })).toBe("File not found: nope.md. Files in this chat: a.md, d/b.md.");
  expect(await err("delete", { path: "nope.md" })).toContain("File not found");
  expect(await err("ls", { path: "nope" })).toBe("Path not found: nope");
  const t = m.space(["z1"]);
  expect((await call(t, "write", { path: "x.pdf", content: "x" })).text).toContain("Only text files can be written, not .pdf");
  expect((await call(t, "write", { path: "d", content: "x" })).error).toBe(false);
  expect((await call(t, "ls", {})).text).toBe("d (Text, 1B, 1 line)");
  expect((await call(m.space(["y1"]), "ls", {})).text).toBe("(empty directory)");
  // The same text again is no change.
  const before = m.rows.length;
  expect((await call(t, "write", { path: "d", content: "x" })).error).toBe(false);
  expect(m.rows.length).toBe(before);
  // Half a character pair would break the database's text.
  await call(t, "write", { path: "e", content: "a\ud800b" });
  expect(m.rows.at(-1)!.content).toBe("a\ufffdb");
  expect(LIMITS.file).toBeGreaterThan(100_000);
});

test("steps for the browser never hold the text", () => {
  expect(shortArgs("write", { path: "f", content: "SECRET\nx", versions: true })).toEqual({ path: "f", lines: 2 });
  expect(shortArgs("edit", { path: "f", edits: [{ oldText: "SECRET", newText: "x" }], oldText: "SECRET" })).toEqual({ path: "f", edits: 1 });
  expect(shortArgs("web_search", { query: "q" })).toEqual({ query: "q" });
  const s: StoredSteps = { v: 1, turns: [{ text: "", calls: [{ id: "1", name: "write", args: { path: "f", content: "SECRET" }, at: 0 }], results: [] }] };
  expect(JSON.stringify(uiSteps(s))).not.toContain("SECRET");
});

describe("a file while it's written", () => {
  test("is sent on in pieces, with the whole text for a browser that joins, and isn't stored", async () => {
    const run = new Run("r", "c", "m", "low");
    const got: Array<Record<string, unknown>> = [];
    run.attach(0, (e) => e.type === "file" && got.push(e.data));
    run.onTurnStart();
    run.onThinking("hm");
    run.onFileDraft({ id: "1", name: "write", path: "", text: "" });
    expect(run.phase).toBe("tool");
    const text = "one\ntwo\nthree\n";
    for (let i = 1; i <= text.length; i++) run.onFileDraft({ id: "1", name: "write", path: "f.md", text: text.slice(0, i) });
    expect(run.snapshot().drafts).toEqual([{ id: "1", name: "write", path: "f.md", text, lines: 3 }]);
    await Bun.sleep(160);
    let shown = "";
    for (const d of got) shown = shown.slice(0, d.from as number) + String(d.d);
    expect(shown).toBe(text);
    expect(got.length).toBe(2);
    expect(run.draftEvents()).toEqual([{ seq: 0, type: "file", data: { id: "1", name: "write", path: "f.md", lines: 3, from: 0, d: text } }]);
    // Text that changes at its end (half an escape) starts over.
    run.onFileDraft({ id: "1", name: "write", path: "f.md", text: "other" });
    await Bun.sleep(160);
    expect(got.at(-1)).toMatchObject({ from: 0, d: "other" });
    expect(run.events.some((e) => e.type === "file")).toBe(false);
    expect(JSON.stringify(run.takeUnsaved())).not.toContain("three");
    run.onTurnEnd([{ id: "1", name: "write", args: { path: "f.md", content: "other" } }]);
    run.onToolStart("1");
    run.onToolEnd({ id: "1", name: "write", isError: false, content: "ok", view: { kind: "file", op: "write", path: "f.md" }, ms: 1 });
    expect(run.snapshot().drafts).toEqual([]);
    expect(run.events.find((e) => e.type === "tool_start")!.data.args).toEqual({ path: "f.md", lines: 1 });
  });
});

test("the prompt has the file part only with the tools, and the widget rule fits it", () => {
  const now = new Date("2026-12-22T00:00:00Z");
  const [none, files, widgets, both] = [systemPrompt(now), systemPrompt(now, false, false, true), systemPrompt(now, false, true, false), systemPrompt(now, false, true, true)];
  expect(none).not.toContain("# Files");
  expect(files).toContain("# Files");
  expect(files).not.toContain("widget");
  expect(widgets).toContain("They want to play or watch something: an app.");
  expect(widgets).not.toContain("file");
  expect(both).toContain("not a widget but a file");
  expect(both).not.toContain("play or watch");
  // It goes with every request. (With the sentence to write before working.)
  expect(files.length - none.length).toBeLessThan(2_100);
});

test("a database at version 4 is upgraded to 5 and keeps its messages", () => {
  const dir = mkdtempSync(join(tmpdir(), "web-mig5-"));
  const path = join(dir, "web.sqlite");
  const s = new Store(path);
  const u = addUser(s);
  const c = s.createChat(u.id, false, 60);
  const m = s.insertMessage({ chat_id: c.id, parent_id: null, role: "user", content: "hello", thinking: "", thinking_ms: null, status: "done", error: null, effort: null, usage: null });
  s.close();
  const raw = new Database(path);
  raw.exec("DROP TABLE files; PRAGMA user_version = 4");
  raw.close();
  for (let i = 0; i < 2; i++) {
    const again = new Store(path);
    expect(again.db.query<{ user_version: number }, []>("PRAGMA user_version").get()!.user_version).toBe(MIGRATIONS.length);
    expect(again.messagesOf(c.id)).toMatchObject([{ content: "hello" }]);
    again.addFileRow(c.id, m.id, { path: "a", op: "write", content: "x", size: 1, lines: 1, versions: null, ref: null });
    expect(again.fileRows(c.id)).toHaveLength(i + 1);
    again.close();
  }
  const last = new Store(path);
  last.deleteChat(c.id);
  expect(last.db.query<{ n: number }, []>("SELECT COUNT(*) AS n FROM files").get()!.n).toBe(0);
  last.close();
  rmSync(dir, { recursive: true, force: true });
});

describe("in the app", () => {
  let fetch = globalThis.fetch; // signed in, once the app runs
  let app: App;
  let server: ReturnType<typeof Bun.serve>;
  let base = "";
  let dir = "";
  type Call = [string, Record<string, unknown>];
  /** What the next reply does, and what the model was sent. */
  let script: Call[] = [];
  let fail = false;
  const asked: HistoryItem[][] = [];
  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), "web-files-"));
    const node = {
      refresh: async () => {}, status: () => ({}), pickEffort: () => "low", title: async () => "Title",
      generate: async (o: { history: HistoryItem[]; sink: GenerateSink; tools: ReturnType<typeof makeFileTools>; signal: AbortSignal }) => {
        asked.push(structuredClone(o.history));
        o.sink.turnStart();
        const calls = script.map(([name, args], i) => ({ id: `c${asked.length}-${i}`, name, args }));
        for (const c of calls) if (c.name === "write") o.sink.fileDraft({ id: c.id, name: "write", path: String(c.args.path), text: String(c.args.content) });
        if (fail) return { status: "error", error: "broke off" };
        o.sink.turnEnd(calls);
        for (const c of calls) {
          o.sink.toolStart(c.id);
          const r = await o.tools.find((t) => t.name === c.name)!.execute(c.id, c.args as never);
          o.sink.toolEnd({ id: c.id, name: c.name, isError: (r as { isError?: boolean }).isError === true, content: (r.content[0] as { text: string }).text, view: (r.details as { view: FileView }).view, ms: 1 });
        }
        o.sink.turnStart();
        o.sink.text("ok");
        o.sink.turnEnd([]);
        return { status: "done" };
      },
    } as unknown as NodeClient;
    const config = parseConfig({ node: { url: "http://127.0.0.1:1", key_file: "k" }, data_dir: dir, web_tools: "off", incognito_ttl_s: 60 }, () => "test-key-0123456789abcdef");
    app = createApp(config, { node, flushMs: 20, keepMs: 10 });
    server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: (r, s) => app.fetch(r, s) });
    base = `http://127.0.0.1:${server.port}`;
    fetch = fetchAs(app);
  });
  afterAll(() => {
    server.stop(true);
    app.shutdown();
    rmSync(dir, { recursive: true, force: true });
  });
  const api = async (path: string, body?: unknown) => {
    const r = await fetch(base + path, body === undefined ? {} : { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    return { status: r.status, type: r.headers.get("content-type"), body: (await r.json()) as any };
  };
  const view = async (id: string) => (await api(`/api/chats/${id}`)).body;
  const idle = async (id: string) => {
    for (;;) {
      const v = await view(id);
      if (!v.run) return v;
      await Bun.sleep(5);
    }
  };
  const newChat = async (incognito = false) => (await api("/api/chats", { incognito })).body.chat.id as string;
  const say = async (id: string, text: string, calls: Call[] = [], more: Record<string, unknown> = {}) => {
    script = calls;
    const v = await view(id);
    const r = await api(`/api/chats/${id}/messages`, { text, parentId: v.messages.at(-1)?.id ?? null, ...more });
    expect(r.status).toBe(202);
    return idle(id);
  };
  const textOf = async (id: string, v: any, path: string) => (await api(`/api/chats/${id}/files?id=${v.files.find((f: any) => f.path === path).id}`)).body.content;
  const last = () => asked.at(-1)!;

  test("edit an old message, retry, switch, branch: each has its own files", async () => {
    const id = await newChat();
    let v = await say(id, "make it", [["write", { path: "f.md", content: "one", versions: true }]]);
    const first = v.messages[1];
    expect(first.files).toMatchObject([{ path: "f.md", action: "created", v: 1 }]);
    expect(JSON.stringify(v)).not.toContain('"one"');
    v = await say(id, "change it", [["edit", { path: "f.md", edits: [{ oldText: "one", newText: "two" }] }]]);
    const second = v.messages[3];
    expect(await textOf(id, v, "f.md")).toBe("two");
    // The history holds the exact calls.
    v = await say(id, "thanks");
    expect(last()[1]!.steps!.turns[0]!.calls[0]!.args).toEqual({ path: "f.md", content: "one", versions: true });
    // Edit the second message: from "one" again.
    v = await say(id, "other change", [["edit", { path: "f.md", edits: [{ oldText: "one", newText: "three" }] }]], { parentId: first.id, edit: true });
    expect(await textOf(id, v, "f.md")).toBe("three");
    expect(v.files[0].history).toHaveLength(2);
    // Back to the other version.
    v = (await api(`/api/chats/${id}/switch`, { messageId: v.messages[2].versions.ids[0] })).body;
    expect(await textOf(id, v, "f.md")).toBe("two");
    // Retry the change: again from "one".
    script = [["edit", { path: "f.md", edits: [{ oldText: "one", newText: "four" }] }]];
    await api(`/api/chats/${id}/retry`, { messageId: second.id });
    v = await idle(id);
    expect(v.messages[3].steps[0].status).toBe("done");
    expect(await textOf(id, v, "f.md")).toBe("four");
    // Branch at the first reply, then at the last one.
    const b1 = (await api(`/api/chats/${id}/branch`, { messageId: first.id })).body.chat.id;
    const w1 = await view(b1);
    expect(await textOf(b1, w1, "f.md")).toBe("one");
    expect(w1.messages[1].files).toHaveLength(1);
    const b2 = (await api(`/api/chats/${id}/branch`, { messageId: v.messages[3].id })).body.chat.id;
    let w2 = await view(b2);
    expect(await textOf(b2, w2, "f.md")).toBe("four");
    expect(w2.files[0].history).toHaveLength(2);
    // Its own copy: a change there isn't seen here, and this chat's texts can't be read through that one.
    w2 = await say(b2, "more", [["write", { path: "f.md", content: "five" }]]);
    expect(await textOf(id, await view(id), "f.md")).toBe("four");
    expect((await api(`/api/chats/${b2}/files?id=${v.files[0].id}`)).status).toBe(404);
  });

  test("approval and restore are told to the model once, and earlier turns stay the same", async () => {
    const id = await newChat();
    await say(id, "make two", [["write", { path: "a.md", content: "A" }], ["write", { path: "b.md", content: "B" }]]);
    await say(id, "more", [["write", { path: "a.md", content: "A2" }]]);
    let v = await say(id, "delete both", [["delete", { path: "a.md" }], ["delete", { path: "b.md" }]]);
    const leaf = v.messages.at(-1);
    expect(leaf.files.map((c: any) => [c.action, c.ask.status])).toEqual([["delete", "open"], ["delete", "open"]]);
    const act = (action: string, path: string, file: string, messageId = leaf.id) => api(`/api/chats/${id}/files`, { action, path, id: file, messageId });
    expect((await act("delete", "a.md", "nope")).status).toBe(409);
    expect((await act("explode", "a.md", "nope")).status).toBe(400);
    expect((await act("delete", "a.md", leaf.files[0].ask.id, v.messages[1].id)).status).toBe(409);
    v = (await act("delete", "a.md", leaf.files[0].ask.id)).body;
    expect(v.files.find((f: any) => f.path === "a.md").deleted).toBe(true);
    v = (await act("keep", "b.md", leaf.files[1].ask.id)).body;
    expect(v.messages.at(-1).files.map((c: any) => c.ask.status)).toEqual(["deleted", "kept"]);
    const first = v.files.find((f: any) => f.path === "a.md").history[0].id;
    v = (await act("restore", "a.md", first)).body;
    expect(await textOf(id, v, "a.md")).toBe("A");
    await say(id, "next");
    const sent = last().at(-1)!.text;
    expect(sent).toBe("next\n\n<file-changes>\nThe user did this with the files since your reply:\n- a.md: deleted, as you asked\n- b.md: kept; the user doesn't want it deleted\n- a.md: an earlier version was brought back. Read it before you change it.\n</file-changes>");
    // Later requests start with exactly the same messages, also after more actions.
    const before = structuredClone(last());
    v = await view(id);
    v = (await act("restore", "a.md", v.files.find((f: any) => f.path === "a.md").history[1].id, v.messages.at(-1).id)).body;
    await say(id, "and on");
    expect(last().slice(0, before.length)).toEqual(before);
    expect(last().at(-1)!.text).toContain("- a.md: an earlier version was brought back");
    // The message on screen shows only what was typed.
    expect((await view(id)).messages.at(-2).content).toBe("and on");
  });

  test("a reply that fails keeps only finished writes", async () => {
    const id = await newChat();
    await say(id, "make", [["write", { path: "a.md", content: "A" }]]);
    fail = true;
    const v = await say(id, "again", [["write", { path: "b.md", content: "half" }]]);
    fail = false;
    expect(v.messages.at(-1).status).toBe("error");
    expect(v.messages.at(-1).files).toEqual([]);
    expect(v.files.map((f: any) => f.path)).toEqual(["a.md"]);
  });

  test("a title for people: given once, kept by edits and branches, changed by a new one", async () => {
    const id = await newChat();
    let v = await say(id, "make", [["write", { path: "snake_game.html", title: "  Snake\n Game ", content: "<p>1</p>" }]]);
    expect(v.files[0]).toMatchObject({ path: "snake_game.html", title: "Snake Game" });
    v = await say(id, "edit", [["edit", { path: "snake_game.html", edits: [{ oldText: "1", newText: "2" }] }]]);
    expect(v.files[0].title).toBe("Snake Game");
    v = await say(id, "again", [["write", { path: "snake_game.html", content: "<p>3</p>" }], ["write", { path: "plain.txt", content: "x" }]]);
    expect(v.files.map((f: any) => [f.path, f.title])).toEqual([["snake_game.html", "Snake Game"], ["plain.txt", null]]);
    v = await say(id, "rename", [["write", { path: "snake_game.html", title: "Snake Deluxe", content: "<p>3</p>" }]]);
    expect(v.files[0].title).toBe("Snake Deluxe");
    expect(cleanTitle("\u202Egnp\u0000 x".repeat(40))!.length).toBeLessThanOrEqual(80);
    expect([cleanTitle(5), cleanTitle("  "), cleanTitle(undefined)]).toEqual([null, null, null]);
  });

  test("texts are only ever JSON, and go with their chat", async () => {
    const id = await newChat(true);
    const v = await say(id, "make", [["write", { path: "x.html", content: "<script>alert(1)</script>" }]]);
    const r = await fetch(`${base}/api/chats/${id}/files?id=${v.files[0].id}`);
    expect(r.headers.get("content-type")).toBe("application/json; charset=utf-8");
    expect(r.headers.get("x-content-type-options")).toBe("nosniff");
    const count = () => app.store.db.query<{ n: number }, [string]>("SELECT COUNT(*) AS n FROM files WHERE chat_id = ?").get(id)!.n;
    expect(count()).toBe(1);
    app.store.db.query("UPDATE chats SET expires_at = 1 WHERE id = ?").run(id);
    app.sweep();
    expect(count()).toBe(0);
    expect((await fetch(`${base}/api/chats/${id}/files?id=${v.files[0].id}`)).status).toBe(404);
  });
});

test("what the real model got wrong: alternatives as plain words, and digging in the bytes of a PDF", async () => {
  const m = memory();
  const s = m.space(["a1"]);
  await call(s, "write", { path: "a.log", content: "ok\nFATAL: pool exhausted\n" });
  expect((await call(s, "search", { query: "error|fatal" })).text).toBe('Nothing found. This looked for exactly "error|fatal". For alternatives such as error|fatal, use mode "pattern".');
  expect((await call(s, "search", { query: "error|fatal", mode: "pattern" })).text).toContain("a.log:2: FATAL");
  expect((await call(s, "search", { query: "nothing" })).text).toBe("Nothing found.");
  const pdf = { id: "u", message_id: "m", path: "uploads/c.pdf", mime: "", size: 8000, created_at: 0, info: { way: "binary" as const, label: "PDF", problem: "This PDF is locked with a password." } };
  const t = new FileSpace(new Files([], ["m"], [pdf]), { ...none, original: () => bytesOf("%PDF") });
  for (const tool of ["read", "view"]) expect(await call(t, tool, { path: "uploads/c.pdf" })).toMatchObject({ error: true, text: "This PDF is locked with a password. Tell the user so. Its raw bytes don't help." });
  expect((await call(t, "read", { path: "uploads/c.pdf", bytes: "0-3" })).text).toContain("25 50 44 46");
  expect(filesIntro([pdf])).toContain("- uploads/c.pdf (PDF, 7.8KB, binary). This PDF is locked with a password. Tell the user so.");
});
