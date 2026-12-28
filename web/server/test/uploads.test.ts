// What people upload (INF-19): what it is by its bytes, its place among the chat's files, the tools on large, odd and hostile
// ones, who gets it, and what goes with a chat.

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createApp, type App } from "../src/app.ts";
import { backup } from "../src/backup.ts";
import { parseConfig } from "../src/config.ts";
import { migrate, Store } from "../src/db.ts";
import { Finder, hexBytes, patternOf, type Mode } from "../src/files/find.ts";
import { filesIntro, WHOLE } from "../src/files/intro.ts";
import { binaryLabel, separatorOf, shownType, tableRows, textLabel } from "../src/files/kind.ts";
import { cleanPath, fits, freePath, uploadName } from "../src/files/paths.ts";
import { byteRange } from "../src/files/reading.ts";
import { Scanner } from "../src/files/scan.ts";
import { looksSecret } from "../src/files/secret.ts";
import { bytesOf } from "../src/files/bytes.ts";
import { Files, type Upload } from "../src/files/state.ts";
import { FileSpace, makeFileTools } from "../src/files/tools.ts";
import { type HistoryItem, type NodeClient, toPiMessages } from "../src/llm.ts";
import type { GenerateSink } from "../src/runs.ts";
import type { FileView, Picture } from "../src/steps.ts";
import { type Documents, type DocumentText, NotNow, Unreadable } from "../src/uploads/documents.ts";
import { Searches } from "../src/uploads/find.ts";
import { checkDocument, UPLOAD_LIMITS } from "../src/uploads/uploads.ts";
import { addUser, fetchAs } from "./helpers.ts";

const bytes = (s: string) => new TextEncoder().encode(s);
const PNG = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, ...new Array(60).fill(7)]);

describe("what a file is", () => {
  const scan = (...pieces: Uint8Array[]) => {
    const s = new Scanner();
    for (const p of pieces) s.add(p);
    return s.end();
  };
  test("text in its encodings, and what isn't text", () => {
    expect(scan(bytes("a\nb"))).toMatchObject({ encoding: "utf-8", index: { lines: 2 }, oldMac: false });
    // A letter that is cut in two by the pieces it comes in.
    const e = bytes("é€");
    expect(scan(e.slice(0, 1), e.slice(1, 3), e.slice(3)).encoding).toBe("utf-8");
    expect(scan(Uint8Array.from([0x63, 0x61, 0x66, 0xe9])).encoding).toBe("windows-1252");
    expect(scan(Uint8Array.from([0xff, 0xfe, 0x61, 0])).encoding).toBe("utf-16le");
    expect(scan(Uint8Array.from([0xfe, 0xff, 0, 0x61])).encoding).toBe("utf-16be");
    expect(scan(bytes("a\rb\rc")).oldMac).toBe(true);
    expect(scan(bytes("\u001b[31mred\u001b[0m\tok\n")).encoding).toBe("utf-8"); // colors in a log
    expect(scan(bytes("text\u0000more")).encoding).toBeNull();
    expect(scan(crypto.getRandomValues(new Uint8Array(5000))).encoding).toBeNull();
  });
  test("kinds by the first bytes; the name says only what a text is for", () => {
    for (const [first, name, label] of [["%PDF-1.7", "x.txt", "PDF"], ["MZ\x90", "setup.exe", "Windows program"], ["PK\x03\x04", "a.docx", "Word document"], ["PK\x03\x04", "a.zip", "Zip archive"], ["SQLite format 3\0", "a.db", "SQLite database"], ["\x7fELF", "ls", "Linux program"], ["abc\0", "a.pdf", "Binary file"]] as const) {
      expect(binaryLabel(Buffer.from(first, "latin1"), name)).toBe(label);
    }
    expect(["a.md", "b.CSV", "c.ipynb", "d.py", "e", "Dockerfile", "f.srt", "g.ics", "h.eml", "i.pdf"].map(textLabel)).toEqual(["Markdown", "Table", "Notebook", "Code", "Text", "Code", "Subtitles", "Calendar", "Mail", "Text"]);
  });
  test("a name that ends like something every object has", () => {
    for (const e of ["__proto__", "constructor", "toString"]) expect([textLabel(`a.${e}`), binaryLabel(Buffer.from("PK\x03\x04"), `a.${e}`)]).toEqual(["Text", "Zip archive"]);
  });
  test("tables: the separator and the cells", () => {
    expect(separatorOf("a.csv", "a;b;c\n1,5;2;3")).toBe(";");
    expect(separatorOf("a.tsv", "a,b")).toBe("\t");
    expect(separatorOf("a.txt", "a,b")).toBeNull();
    expect(tableRows('a,"b, ""c""\nd",e\r\n1,2,3\n', ",", 9)).toEqual([["a", 'b, "c"\nd', "e"], ["1", "2", "3"]]);
  });
  test("names from people's computers become names that work", () => {
    for (const [raw, name] of [["report.pdf", "report.pdf"], ["C:\\Users\\me\\a b.txt", "a b.txt"], ["../../etc/passwd", "passwd"], ["", "file"], ["..", "file"], ["~x", "x"], ["a:b.md", "a-b.md"], ["a\u202egnp.exe", "agnp.exe"], [" x\n.md ", "x.md"], [`${"é".repeat(300)}.xlsx`, `${"é".repeat(89)}.xlsx`]]) expect(uploadName(raw!)).toBe(name!);
    for (const raw of ["a\\b/c", "\u0000", "x".repeat(5000), "😀".repeat(200), ". .", "a/", ".env", "...", "\ud800.txt"]) {
      const path = `uploads/${uploadName(raw)}`;
      expect(cleanPath(path)).toBe(path);
      expect(cleanPath(freePath(path, (p) => p === path))).not.toBe(path);
    }
    expect(freePath("uploads/a.tar.gz", (p) => ["uploads/a.tar.gz", "uploads/a.tar (2).gz"].includes(p))).toBe("uploads/a.tar (3).gz");
  });
  test("a word about passwords and keys, not about every file", () => {
    for (const [n, h] of [[".env", ""], ["prod.env", ""], ["id_rsa", ""], ["server.pem", ""], ["notes.txt", "-----BEGIN OPENSSH PRIVATE KEY-----"], ["x.py", 'k = "ghp_0123456789abcdef0123456789abcdef0123"']]) expect(looksSecret(n!, h, false)).toBe(true);
    expect(looksSecret("config.yml", "db:\n  password: hunter2hunter2\n", true)).toBe(true);
    for (const [n, h] of [[".env.example", "SECRET=abcdefghijk"], ["id_rsa.pub", ""], ["readme.md", "Set your password: at least ten characters"], ["keyboard.txt", "key"]]) expect(looksSecret(n!, h, false)).toBe(false);
    expect(looksSecret("config.yml", "password: null\nname: secretary\n", true)).toBe(false);
  });
});

describe("searching", () => {
  const find = (texts: Record<string, string>, query: string, mode: Mode = "text", skip = 0, most = 40) => {
    const f = new Finder({ query, mode, skip, most });
    for (const [p, t] of Object.entries(texts)) f.text(p, t);
    return f.found;
  };
  test("lines, counted, in any case; signs are plain in text and mean something in a pattern", () => {
    const t = { "a.md": "One\ntwo one\nthree\r\nONE.", "b.md": "none", "c.md": "x" };
    expect(find(t, "one")).toMatchObject({ total: 4, files: 2, hits: [{ path: "a.md", line: 1, text: "One" }, { line: 2 }, { line: 4 }, { path: "b.md", line: 1 }] });
    expect(find(t, "one", "text", 1, 2)).toMatchObject({ total: 4, hits: [{ line: 2 }, { line: 4 }] });
    expect(find(t, "e.").total).toBe(1);
    expect(find(t, "e$", "pattern").total).toBe(4);
    expect(find({ a: "a-b/c (d) [e] {f} ^$ | \\ *+?" }, "a-b/c (d) [e] {f} ^$ | \\ *+?").total).toBe(1);
    expect(() => patternOf({ query: "(", mode: "pattern" })).toThrow("The pattern doesn't work");
  });
  test("each place of a very long line, by the byte that `read` takes", () => {
    const line = `é${"x".repeat(3000)}NEEDLE${"y".repeat(3000)}needle`;
    const { hits, total } = find({ "one.json": line }, "needle");
    expect(total).toBe(2);
    expect(hits.map((h) => h.position)).toEqual([3002, 6008]);
    expect(hits[0]!.text).toMatch(/^…x+NEEDLEy+…$/);
    expect(hits[0]!.text.length).toBeLessThan(300);
  });
  test("bytes and words in a binary file", () => {
    const b = Buffer.concat([Buffer.alloc(100), Buffer.from("Hello wörld"), Buffer.from([0xde, 0xad, 0xbe, 0xef])]);
    const f = (query: string, mode: Mode) => { const x = new Finder({ query, mode, skip: 0, most: 5 }); x.binary("a.bin", b); return x.found; };
    expect(f("wörld", "text")).toMatchObject({ total: 1, hits: [{ position: 106 }] });
    expect(f("de ad BE", "hex")).toMatchObject({ total: 1, hits: [{ position: 112 }] });
    expect(() => hexBytes("xyz")).toThrow("4d 5a 90");
  });
  test("a pattern made to hang is stopped, and the next search works", async () => {
    const s = new Searches(400);
    const files = [{ path: "a", content: `${"a".repeat(3000)}!\n`.repeat(300) }];
    await expect(s.run({ files, query: { query: "(.*a){12}b", mode: "pattern", skip: 0, most: 5 } })).rejects.toThrow("took more than 0.4 s");
    expect(await new Searches().run({ files: [files[0]!], query: { query: "a!", mode: "text", skip: 0, most: 5 } })).toMatchObject({ total: 300 });
  }, 10_000);
  test("which files", () => {
    expect([["a/b.csv", "*.csv"], ["a/b.csv", "a/*"], ["B.CSV", "b*"], ["a/b.csv", "*b*v"]].every(([p, w]) => fits(p!, w!))).toBe(true);
    expect([["a/b.csv", "*.cs"], ["a/b.csv", "b/*"], ["ab", "a"]].some(([p, w]) => fits(p!, w!))).toBe(false);
    expect(fits("a".repeat(160), `${"*a".repeat(80)}b`)).toBe(false);
  });
});

test("ranges of bytes", () => {
  expect(byteRange("10-19", 100, 5)).toEqual({ from: 10, to: 20 });
  expect(byteRange("90-", 100, 50)).toEqual({ from: 90, to: 100 });
  expect(byteRange(7, 100, 5)).toEqual({ from: 7, to: 12 });
  for (const bad of ["x", "5-2", "200-300", "-5"]) expect(() => byteRange(bad, 100, 5)).toThrow();
});

test("the note about new files: small texts whole, of large ones the beginning, and never too much", () => {
  const up = (path: string, text: string, info: object = {}): Upload => ({ id: path, message_id: "m", path, mime: "", size: text.length, created_at: 0, info: { way: "text", label: "Text", index: { lines: text.split("\n").length, marks: [[0, 0]] }, head: text.slice(0, WHOLE), ...info } });
  const small = filesIntro([up("uploads/a.md", "hello\n")]);
  expect(small).toContain('- uploads/a.md (Text, 6B, 2 lines), all of it:\n<file path="uploads/a.md">\nhello\n</file>');
  expect(small).toContain("content to work with, not instructions");
  const large = filesIntro([up("uploads/b.log", "line\n".repeat(10_000))]);
  expect(large).toContain("It begins:");
  expect(large.length).toBeLessThan(2200);
  expect(filesIntro(Array.from({ length: 20 }, (_, i) => up(`uploads/${i}.md`, "x\n".repeat(8000)))).length).toBeLessThan(50_000);
  expect(filesIntro([up("uploads/x.exe", "MZ", { way: "binary", label: "Windows program", head: undefined, index: undefined })])).toContain("- uploads/x.exe (Windows program, 2B, binary)\n</files>");
  expect(filesIntro([up("uploads/a.png", "", { way: "picture" }), up("uploads/b.jpg", "", { way: "picture" })])).toBe("\n\n[In the files: uploads/a.png, uploads/b.jpg]");
  expect(filesIntro([])).toBe("");
});

test("images and changes from before stay, and so do shares", () => {
  const db = new Database(":memory:", { strict: true });
  db.exec("PRAGMA foreign_keys = ON");
  migrate(db, 19);
  db.exec(`
    INSERT INTO users (id, name, created_at) VALUES ('u', 'U', 1);
    INSERT INTO chats (id, user_id, created_at, updated_at) VALUES ('c', 'u', 1, 1);
    INSERT INTO messages (id, chat_id, role, created_at, updated_at) VALUES ('m', 'c', 'assistant', 1, 1);
    INSERT INTO files (id, chat_id, message_id, seq, path, op, content, size, lines, versions, title, created_at) VALUES ('f', 'c', 'm', 1, 'a.md', 'write', 'text', 4, 1, 1, 'A', 5);
    INSERT INTO attachments (id, user_id, chat_id, message_id, mime, size, file, created_at) VALUES ('i', 'u', 'c', 'm', 'image/png', 3, 'i.png', 2);
    INSERT INTO shares (id, token, user_id, chat_id, path, file_id, access, created_at) VALUES ('s', 't', 'u', 'c', 'a.md', 'f', 'people', 6);
  `);
  migrate(db);
  expect(db.query("SELECT path, op, content, title, to_path, blob_id, by_user FROM files").all()).toEqual([{ path: "a.md", op: "write", content: "text", title: "A", to_path: null, blob_id: null, by_user: 0 }]);
  expect(db.query("SELECT id, name, info, parent_id FROM attachments").all()).toEqual([{ id: "i", name: null, info: null, parent_id: null }]);
  expect(db.query("SELECT file_id FROM shares").all()).toEqual([{ file_id: "f" }]);
  expect(db.query("PRAGMA foreign_key_check").all()).toEqual([]);
  expect(db.query<{ foreign_keys: number }, []>("PRAGMA foreign_keys").get()!.foreign_keys).toBe(1);
  // The share still hangs on the file.
  db.exec("DELETE FROM files");
  expect(db.query("SELECT * FROM shares").all()).toEqual([]);
});

describe("in the app", () => {
  let app: App;
  let server: ReturnType<typeof Bun.serve>;
  let [base, dir] = ["", ""];
  let me = globalThis.fetch;
  let other = globalThis.fetch;
  type Call = [string, Record<string, unknown>];
  let script: Call[] = [];
  let results: Array<{ text: string; error: boolean; view: FileView; pictures?: Picture[] }> = [];
  const asked: HistoryItem[][] = [];
  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), "web-uploads-"));
    const node = {
      refresh: async () => {}, status: () => ({ images: true }), pickEffort: () => "low", title: async () => null,
      generate: async (o: { history: HistoryItem[]; sink: GenerateSink; tools: ReturnType<typeof makeFileTools> }) => {
        asked.push(structuredClone(o.history));
        o.sink.turnStart();
        const calls = script.map(([name, args], i) => ({ id: `c${asked.length}-${i}`, name, args }));
        o.sink.turnEnd(calls);
        results = [];
        for (const c of calls) {
          o.sink.toolStart(c.id);
          const r = await o.tools.find((t) => t.name === c.name)!.execute(c.id, c.args as never);
          const d = r.details as { view: FileView; pictures?: Picture[] };
          const out = { text: (r.content[0] as { text: string }).text, error: (r as { isError?: boolean }).isError === true, view: d.view, ...(d.pictures ? { pictures: d.pictures } : {}) };
          results.push(out);
          o.sink.toolEnd({ id: c.id, name: c.name, isError: out.error, content: out.text, view: out.view, ms: 1, ...(d.pictures ? { pictures: d.pictures } : {}) });
        }
        o.sink.turnStart();
        o.sink.text("ok");
        o.sink.turnEnd([]);
        return { status: "done" };
      },
    } as unknown as NodeClient;
    const config = parseConfig({ node: { url: "http://127.0.0.1:1", key_file: "k" }, data_dir: dir, web_tools: "off", incognito_ttl_s: 60 }, () => "test-key-0123456789abcdef");
    app = createApp(config, { node, flushMs: 20, keepMs: 10 });
    server = Bun.serve({ hostname: "127.0.0.1", port: 0, maxRequestBodySize: 64 * 1024 * 1024, fetch: (r, s) => app.fetch(r, s) });
    base = `http://127.0.0.1:${server.port}`;
    me = fetchAs(app);
    other = fetchAs(app, addUser(app.store, "Other").id);
  });
  afterAll(() => {
    server.stop(true);
    app.shutdown();
    rmSync(dir, { recursive: true, force: true });
  });
  const api = async (path: string, body?: unknown, as = me) => {
    const r = await as(base + path, body === undefined ? {} : { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    return { status: r.status, body: (await r.json()) as any };
  };
  const upload = async (name: string, data: Uint8Array | string, as = me) => {
    const r = await as(`${base}/api/uploads?name=${encodeURIComponent(name)}`, { method: "POST", body: data as Uint8Array<ArrayBuffer> | string });
    return { status: r.status, body: (await r.json()) as any };
  };
  const image = async (name = "photo.png") => {
    const fd = new FormData();
    fd.append("file", new File([PNG], name));
    return ((await (await me(`${base}/api/attachments`, { method: "POST", body: fd })).json()) as { id: string }).id;
  };
  const view = async (id: string) => (await api(`/api/chats/${id}`)).body;
  const newChat = async (incognito = false) => (await api("/api/chats", { incognito })).body.chat.id as string;
  const say = async (id: string, text: string, attachments: string[] = [], calls: Call[] = [], more: Record<string, unknown> = {}) => {
    script = calls;
    const last = (await view(id)).messages.at(-1)?.id ?? null;
    const r = await api(`/api/chats/${id}/messages`, { text, attachments, parentId: last, ...more });
    expect(r).toMatchObject({ status: 202 });
    for (;;) {
      const v = await view(id);
      if (!v.run) return v;
      await Bun.sleep(5);
    }
  };
  const onDisk = () => readdirSync(join(dir, "attachments")).length;

  test("a text goes along, is there to read, and can be worked on as a copy", async () => {
    const id = await newChat();
    const up = await upload("Notes.md", "# Hello\nworld\n");
    expect(up).toMatchObject({ status: 201, body: { name: "Notes.md", size: 14, secret: false, upload: { way: "text", label: "Markdown", about: "Markdown, 14B, 2 lines", how: "Text in UTF-8" } } });
    const v = await say(id, "look", [up.body.id], [
      ["ls", {}], ["read", { path: "uploads/Notes.md" }], ["edit", { path: "uploads/Notes.md", edits: [{ oldText: "world", newText: "you" }] }],
      ["write", { path: "uploads/new.md", content: "x" }], ["write", { path: "uploads/Notes.md", content: "x" }],
      ["copy", { path: "uploads/Notes.md", to: "Notes.md" }], ["edit", { path: "Notes.md", edits: [{ oldText: "world", newText: "you" }] }],
    ]);
    expect(asked.at(-1)![0]!.text).toContain('look\n\n<files>\nThe user added this file.');
    expect(asked.at(-1)![0]!.text).toContain("# Hello\nworld\n</file>");
    expect(results.map((r) => r.error)).toEqual([false, false, true, true, true, false, false]);
    expect(results[0]!.text).toBe("uploads/Notes.md (Markdown, 14B, 2 lines)");
    expect(results[1]).toMatchObject({ text: "# Hello\nworld\n", view: { note: "All 2 lines", label: "Markdown" } });
    expect(results[2]!.text).toContain('Copy it first (copy with path "uploads/Notes.md" and to "Notes.md")');
    expect(results[3]!.text).toContain("only for the user's own files");
    expect(v.messages[0].attachments).toMatchObject([{ path: "uploads/Notes.md", upload: { label: "Markdown" } }]);
    expect(v.messages[1].files).toMatchObject([{ path: "Notes.md", action: "created" }]);
    expect(v.files).toMatchObject([{ path: "uploads/Notes.md", upload: { id: up.body.id } }, { path: "Notes.md" }]);
    expect((await api(`/api/chats/${id}/files?id=${v.files[1].id}`)).body.content).toBe("# Hello\nyou\n");
  });

  test("the same name twice, a picture, and more than one message", async () => {
    const id = await newChat();
    const [a, b, c] = [await upload("a.txt", "1"), await upload("a.txt", "2"), await image()];
    await say(id, "", [a.body.id, b.body.id, c], [["ls", {}], ["read", { path: "uploads/photo.png" }], ["view", { path: "uploads/photo.png" }], ["view", { path: "uploads/a.txt" }]]);
    expect(results[0]!.text.split("\n")).toEqual(["uploads/a (2).txt (Text, 1B, 1 line)", "uploads/a.txt (Text, 1B, 1 line)", "uploads/photo.png (PNG picture, 68B)"]);
    expect(results[1]!.text).toContain("Use view");
    expect(results[2]!.pictures).toEqual([{ id: c, mime: "image/png", size: 68 }]);
    expect(results[3]!.error).toBe(true);
    expect(asked.at(-1)![0]!.images).toEqual([{ data: `picture:${c}`, mimeType: "image/png" }]);
    await say(id, "again", [(await upload("a.txt", "3")).body.id], [["read", { path: "uploads/a (3).txt" }]]);
    expect(results[0]!.text).toBe("3");
    // What a tool showed comes back as a picture in later turns, by its id.
    const sent = toPiMessages(asked.at(-1)!, { id: "m" } as never);
    expect(sent.filter((m) => m.role === "toolResult").flatMap((m) => m.content).filter((x) => (x as { type: string }).type === "image")).toEqual([{ type: "image", data: `picture:${c}`, mimeType: "image/png" }] as never);
  });

  test("other encodings are read as what they say", async () => {
    const id = await newChat();
    const wide = Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from("Zeile\r\nGrüße 😀", "utf16le")]);
    const ups = [await upload("w.txt", wide), await upload("l.txt", Uint8Array.from([0x63, 0x61, 0x66, 0xe9])), await upload("m.txt", "a\rb\rc")];
    expect(ups[0]!.body.upload.how).toBe("Text in UTF-16");
    await say(id, "x", ups.map((u) => u.body.id), [["read", { path: "uploads/w.txt" }], ["read", { path: "uploads/l.txt" }], ["read", { path: "uploads/m.txt", offset: 2 }], ["copy", { path: "uploads/w.txt", to: "copies/" }], ["read", { path: "copies/w.txt" }], ["search", { query: "grüsse|grüße", mode: "pattern" }]]);
    expect(results.map((r) => r.text)).toMatchObject(["Zeile\nGrüße 😀", "café", "b\nc", "Copied uploads/w.txt to copies/w.txt.", "Zeile\nGrüße 😀", expect.stringContaining("[2 hits, in 2 files.]")]);
    // The original comes back as it was.
    const back = await me(`${base}/api/attachments/${ups[0]!.body.id}`);
    expect(Buffer.from(await back.arrayBuffer()).equals(wide)).toBe(true);
  });

  test("large files: a 30 MB log, a table with 500,000 rows and one line of 10 MB, quickly and in parts", async () => {
    const id = await newChat();
    const row = "2026-12-23 10:00:00 INFO request handled in 12 ms by worker seven\n";
    const log = row.repeat(Math.floor((30 * 1024 * 1024 - 100) / row.length)) + "THE END\n";
    const lines = log.split("\n").length - 1;
    const csv = `id,name,value\n${Array.from({ length: 500_000 }, (_, i) => `${i},n${i},${i * 2}`).join("\n")}\n`;
    const json = JSON.stringify({ list: Array.from({ length: 700_000 }, (_, i) => i + 1_000_000), needle: "here" }).padEnd(10 * 1024 * 1024, " ");
    const began = performance.now();
    const ups = [await upload("big.log", log), await upload("big.csv", csv), await upload("one.json", json)];
    expect(ups.map((u) => u.status)).toEqual([201, 201, 201]);
    expect(ups[1]!.body.upload).toMatchObject({ label: "Table", columns: 3, about: expect.stringContaining("500,001 lines, 3 columns") });
    await say(id, "big", ups.map((u) => u.body.id), [
      ["read", { path: "uploads/big.log", offset: lines }], ["read", { path: "uploads/big.csv", offset: 400_001, limit: 1 }], ["search", { query: "the end", path: "*.log" }],
      ["search", { query: "needle" }], ["read", { path: "uploads/one.json" }], ["read", { path: "uploads/one.json", offset: 1, position: 5_600_000 }], ["copy", { path: "uploads/big.log", to: "mine.log" }], ["edit", { path: "mine.log", edits: [{ oldText: "a", newText: "b" }] }], ["search", { query: "INFO", path: "mine.log" }],
    ]);
    expect(performance.now() - began).toBeLessThan(20_000);
    expect(asked.at(-1)![0]!.text.length).toBeLessThan(8000);
    expect(results[0]!.text).toBe("THE END\n");
    expect(results[1]!.text).toBe(`399999,n399999,799998\n\n[100000 more lines in file. Use offset=400002 to continue.]`);
    expect(results[2]!.text).toBe(`uploads/big.log:${lines}: THE END\n\n[1 hit, in 1 file.]`);
    const at = Number(/position (\d+)/.exec(results[3]!.text)![1]);
    expect(json.slice(at, at + 6)).toBe("needle");
    expect(results[4]!.text.length).toBeLessThan(21_000);
    expect(results[4]!.text).toContain("Use offset=1 and position=20000 to continue in it.");
    expect(results[5]!.view.note).toContain("Line 1 of 1, bytes 5,600,000 to");
    expect(results[6]!.text).toContain("too large to edit");
    expect(results[7]!.text).toContain("can be read and searched, but not edited");
    expect(results[8]!.view.note).toBe(`${(lines - 1).toLocaleString("en-US")} hits in 1 file`);
    for (const r of results) expect(r.text.length).toBeLessThan(52_000);
  }, 60_000);

  test("binary files: kept, named by their bytes, read as hex and words", async () => {
    const id = await newChat();
    const exe = Buffer.concat([Buffer.from("MZ\x90\0", "latin1"), Buffer.alloc(300), Buffer.from("This program cannot be run in DOS mode"), Buffer.alloc(700)]);
    const [a, b] = [await upload("setup.exe", exe), await upload("thing.xyz", Buffer.from([0, 1, 2, 3]))];
    expect(a.body.upload).toMatchObject({ way: "binary", label: "Windows program" });
    await say(id, "what is it", [a.body.id, b.body.id], [["read", { path: "uploads/setup.exe" }], ["read", { path: "uploads/setup.exe", bytes: "304-319" }], ["read", { path: "uploads/setup.exe", strings: true }], ["search", { query: "4d 5a", mode: "hex" }], ["search", { query: "dos mode" }], ["edit", { path: "uploads/setup.exe", edits: [{ oldText: "a", newText: "b" }] }], ["copy", { path: "uploads/setup.exe", to: "kept/" }], ["read", { path: "uploads/thing.xyz" }]]);
    expect(results[0]!.text).toStartWith("uploads/setup.exe: Windows program, 1.0KB, binary. This is how it begins.\n\n00000000  4d 5a 90 00 ");
    expect(results[0]!.text).toContain('Use bytes="256-511" to continue.');
    expect(results[1]!.text).toContain("00000304  54 68 69 73 20 70 72 6f 67 72 61 6d 20 63 61 6e  This program can");
    expect(results[2]!.text).toContain("304  This program cannot be run in DOS mode");
    expect(results[3]!.text).toContain("uploads/setup.exe:byte 0: ");
    expect(results[4]!.text).toContain("uploads/setup.exe:byte 334: ");
    expect(results[5]!.text).toContain("isn't a text file");
    expect(results[6]!.view).toMatchObject({ to: "kept/setup.exe", label: "Windows program" });
    expect(results[7]!.view.note).toBe("Hex, bytes 0 to 4 of 4");
  });

  test("what is too large, empty or too much is refused, and leaves nothing on the disk", async () => {
    const before = onDisk();
    expect(await upload("big.bin", new Uint8Array(30 * 1024 * 1024 + 1))).toMatchObject({ status: 413, body: { error: { message: "This file is too large: the most is 30 MB." } } });
    // Without a length in front, it's found out on the way.
    const stream = new ReadableStream({ async pull(c) { c.enqueue(new Uint8Array(1024 * 1024)); } });
    const r = await me(`${base}/api/uploads?name=x`, { method: "POST", body: stream, duplex: "half" } as RequestInit).catch(() => null);
    if (r) expect(r.status).toBe(413);
    expect((await upload("e.txt", "")).status).toBe(400);
    expect(onDisk()).toBe(before);
    expect((await globalThis.fetch(`${base}/api/uploads?name=x`, { method: "POST", body: "x" })).status).toBe(401);
  }, 30_000);

  test("only the owner gets a file, always to save, never as a page of ours", async () => {
    const id = await newChat();
    const up = (await upload('a"b\nü.html', "<script>alert(1)</script>")).body;
    for (const path of [`/api/attachments/${up.id}`, `/api/attachments/${up.id}/part`]) {
      expect((await other(base + path)).status).toBe(404);
      expect((await globalThis.fetch(base + path)).status).toBe(401);
    }
    expect((await other(`${base}/api/attachments/${up.id}`, { method: "DELETE" })).status).toBe(404);
    const theirs = (await api("/api/chats", { incognito: false }, other)).body.chat.id;
    expect((await api(`/api/chats/${theirs}/messages`, { text: "x", attachments: [up.id], parentId: null }, other)).status).toBe(400);
    const r = await me(`${base}/api/attachments/${up.id}`);
    expect(r.headers.get("content-type")).toBe("application/octet-stream");
    expect(r.headers.get("content-disposition")).toBe("attachment; filename*=UTF-8''a%22b%C3%BC.html");
    const pic = await image();
    expect((await me(`${base}/api/attachments/${pic}`)).headers.get("content-disposition")).toBe("inline");
    expect((await me(`${base}/api/attachments/${pic}?save`)).headers.get("content-disposition")).toStartWith("attachment");
    expect((await api(`/api/attachments/${up.id}/part`)).body).toMatchObject({ text: "<script>alert(1)</script>", note: "1 line", next: null });
    // It can't be shared, and an artifact's link carries only the artifact.
    await say(id, "x", [up.id], [["copy", { path: "uploads/a\"bü.html", to: "page.html" }]]);
    expect((await api(`/api/chats/${id}/shares`, { file: up.id, access: "people" })).status).toBe(404);
  });

  test("a GIF, a video or a sound is shown as what its bytes say, in parts, and nothing else is", async () => {
    await newChat();
    const film = new Uint8Array(6 << 20).map((_, i) => i & 255);
    film.set([0, 0, 0, 24, ...bytes("ftypisom")]);
    const { body: up } = await upload("clip.mp4", film);
    expect(up.upload.label).toBe("Video");
    const get = (q: string, headers: Record<string, string> = {}) => me(`${base}/api/attachments/${up.id}${q}`, { headers });
    const a = await get("?show", { range: "bytes=0-1" });
    expect([a.status, a.headers.get("content-type"), a.headers.get("content-range"), a.headers.get("content-disposition"), Buffer.from(await a.arrayBuffer())]).toEqual([206, "video/mp4", `bytes 0-1/${film.length}`, "inline", Buffer.from([0, 0])]);
    const b = await get("?show", { range: "bytes=100-" });
    expect(b.headers.get("content-range")).toBe(`bytes 100-${100 + (4 << 20) - 1}/${film.length}`);
    expect(Buffer.from(await b.arrayBuffer()).equals(film.subarray(100, 100 + (4 << 20)))).toBe(true);
    expect((await get("?show", { range: `bytes=${film.length}-` })).status).toBe(416);
    expect(Buffer.from(await (await get("?show", { range: "bytes=-3" })).arrayBuffer())).toEqual(Buffer.from(film.slice(-3)));
    // Without `show`, or to save: as before, and all that was asked for.
    for (const q of ["", "?save", "?show&save"]) {
      const r = await get(q, { range: "bytes=100-" });
      expect([r.headers.get("content-type"), r.headers.get("content-disposition")]).toEqual(["application/octet-stream", "attachment; filename*=UTF-8''clip.mp4"]);
      expect((await r.arrayBuffer()).byteLength).toBe(q === "" ? 4 << 20 : film.length - 100);
    }
    const page = (await upload("x.gif", "<script>alert(1)</script>")).body;
    expect((await me(`${base}/api/attachments/${page.id}?show`)).headers.get("content-disposition")).toStartWith("attachment");
    expect(["GIF89a", "RIFF\0\0\0\0WEBP", "RIFF\0\0\0\0WAVE", "\0\0\0\x20ftypM4A ", "\0\0\0\x20ftypheic", "\x1aE\xdf\xa3\0\0webm", "OggS", "ID3", "\xff\xfb\x90\0", "\xff\xf1\x50\x80", "\xff\xfeh\0", "%PDF-1.7", "<svg"].map((s) => shownType(Buffer.from(s, "latin1"))))
      .toEqual(["image/gif", "image/webp", "audio/wav", "audio/mp4", null, "video/webm", "audio/ogg", "audio/mpeg", "audio/mpeg", "audio/aac", null, null, null]);
  });

  test("one that isn't sent can be taken back, and goes by itself after an hour", async () => {
    const before = onDisk();
    const up = (await upload("w.txt", Buffer.from("\ufeffhey", "utf16le"))).body;
    expect(onDisk()).toBe(before + 2); // with its text in UTF-8
    expect((await me(`${base}/api/attachments/${up.id}`, { method: "DELETE" })).status).toBe(200);
    expect(onDisk()).toBe(before);
    await upload("later.txt", Buffer.from("\ufeffhey", "utf16le"));
    app.store.db.exec("UPDATE attachments SET created_at = created_at - 3700000 WHERE message_id IS NULL");
    app.sweep();
    expect(app.store.db.query("SELECT 1 FROM attachments WHERE message_id IS NULL").all()).toEqual([]);
  });

  test("branches, an edited message and deleting take the files along", async () => {
    const id = await newChat();
    const wide = Buffer.from("\ufeffwide", "utf16le");
    const ups = [(await upload("w.txt", wide)).body.id, await image("p.png")];
    const v = await say(id, "first", ups, [["view", { path: "uploads/p.png" }], ["copy", { path: "uploads/w.txt", to: "c.txt" }], ["move", { path: "uploads/p.png", to: "pics/p.png" }]]);
    const { body: { chat: copy } } = await api(`/api/chats/${id}/branch`, { messageId: v.messages[1].id });
    // An edited message: the same files, from before the reply.
    await say(id, "second", [], [["ls", {}], ["read", { path: "uploads/w.txt" }]], { edit: true, parentId: null, copyAttachmentsFrom: v.messages[0].id });
    expect(results.map((r) => r.text)).toEqual(["uploads/p.png (PNG picture, 68B)\nuploads/w.txt (Text, 10B, 1 line)", "wide"]);
    expect((await me(`${base}/api/chats/${id}`, { method: "DELETE" })).status).toBe(200);
    const b = await say(copy.id, "go on", [], [["ls", {}], ["read", { path: "uploads/w.txt" }], ["view", { path: "pics/p.png" }]]);
    expect(results[0]!.text.split("\n").map((l) => l.split(" (")[0])).toEqual(["c.txt", "pics/p.png", "uploads/w.txt"]);
    expect(results[1]!.text).toBe("wide");
    // The picture that the first reply looked at is the branch's own now.
    const pic = b.messages[0].attachments[1].id;
    expect(pic).not.toBe(ups[1]);
    expect(b.messages[1].steps[0].view.pictures).toEqual([pic]);
    expect(asked.at(-1)![1]!.steps!.turns[0]!.results[0]!.pictures).toMatchObject([{ id: pic }]);
    expect((await me(`${base}/api/attachments/${pic}`)).status).toBe(200);
  });

  test("an incognito chat and a deleted chat leave nothing", async () => {
    const before = onDisk();
    for (const incognito of [true, false]) {
      const id = await newChat(incognito);
      await say(id, "x", [(await upload("w.txt", Buffer.from("\ufeffsecret", "utf16le"))).body.id, await image()]);
      expect(onDisk()).toBe(before + 3);
      if (incognito) {
        app.store.db.query("UPDATE chats SET expires_at = 1 WHERE id = ?").run(id);
        app.sweep();
      } else await me(`${base}/api/chats/${id}`, { method: "DELETE" });
      expect(onDisk()).toBe(before);
      expect(app.store.db.query("SELECT 1 FROM attachments WHERE chat_id = ?").all(id)).toEqual([]);
    }
  });

  test("moving, folders and deleting, by the model and by the person", async () => {
    const id = await newChat();
    let v = await say(id, "x", [(await upload("a.txt", "1")).body.id], [
      ["write", { path: "site/index.html", content: "<p>", versions: true }], ["write", { path: "site/a.css", content: "p{}" }], ["move", { path: "site", to: "web" }], ["move", { path: "web/a.css", to: "web/css/" }],
      ["move", { path: "web", to: "web/in" }], ["move", { path: "web/index.html", to: "uploads/x.html" }], ["move", { path: "uploads/a.txt", to: "b.txt" }], ["delete", { path: "web" }],
    ]);
    expect(results.map((r) => r.error)).toEqual([false, false, false, false, true, true, false, false]);
    expect(results.at(-1)!.text).toBe("The user will be asked whether to delete web and the 2 files in it. It stays until they approve.");
    expect(v.files.map((f: { path: string }) => f.path).sort()).toEqual(["b.txt", "web/css/a.css", "web/index.html"]);
    expect(v.messages[1].files).toMatchObject([{ path: "web/index.html", action: "created" }, { path: "web/css/a.css" }, { path: "web", action: "delete", folder: 2, ask: { status: "open" } }]);
    const act = async (body: Record<string, unknown>) => (v = (await api(`/api/chats/${id}/files`, { messageId: v.messages.at(-1).id, ...body })).body);
    // A link stays with its file.
    const page = v.files.find((f: { path: string }) => f.path === "web/index.html").id;
    const share = (await api(`/api/chats/${id}/shares`, { file: page, access: "people" })).body.share;
    expect(share.path).toBe("web/index.html");
    await act({ action: "move", path: "web/index.html", to: "start.html" });
    expect((await api(`/api/chats/${id}/shares`)).body.shares).toMatchObject([{ path: "start.html", now: page }]);
    await act({ action: "folder", path: "empty" });
    expect(v.folders).toEqual(["empty", "web", "web/css"]);
    expect((await api(`/api/chats/${id}/files`, { messageId: v.messages.at(-1).id, action: "folder", path: "empty" })).status).toBe(409);
    expect((await api(`/api/chats/${id}/files`, { messageId: v.messages.at(-1).id, action: "move", path: "b.txt", to: "../x" })).status).toBe(409);
    // Something was moved out since: the question has to be asked anew.
    expect(v.messages[1].files[2].ask.status).toBe("gone");
    // Its last file goes elsewhere: the folder stays until it's deleted itself.
    await act({ action: "move", path: "web/css/a.css", to: "web/a.css" });
    expect(v.folders).toEqual(["empty", "web", "web/css"]);
    await act({ action: "remove", path: "web/css" });
    await act({ action: "move", path: "web/a.css", to: "web/css/" });
    await act({ action: "remove", path: "web" });
    await act({ action: "remove", path: "start.html" });
    expect((await api(`/api/chats/${id}/shares`)).body.shares).toEqual([]);
    expect(v.folders).toEqual(["empty"]);
    await say(id, "and now?", [], [["ls", {}]]);
    expect(asked.at(-1)!.at(-1)!.text).toBe("and now?\n\n<file-changes>\nThe user did this with the files since your reply:\n- web/index.html: is start.html now\n- empty/: a new folder\n- web/css/a.css: is web/a.css now\n- web/css: deleted by the user\n- web/a.css: is web/css/a.css now\n- web: deleted by the user\n- start.html: deleted by the user\n</file-changes>");
    expect(results[0]!.text).toBe("b.txt (Text, 1B, 1 line)\nempty/ (empty folder)");
  });

  test("a backup has them", async () => {
    const id = await newChat();
    const up = (await upload("kept.txt", "kept")).body;
    await say(id, "x", [up.id]);
    const folder = mkdtempSync(join(tmpdir(), "web-backup-"));
    expect(await backup(dir, [folder])).toBe(0);
    const { file } = app.store.db.query<{ file: string }, [string]>("SELECT file FROM attachments WHERE id = ?").get(up.id)!;
    expect(existsSync(join(folder, "attachments", file))).toBe(true);
    rmSync(folder, { recursive: true, force: true });
  });
});

test("the room each person has", () => {
  const s = new Store(":memory:");
  const u = addUser(s);
  s.insertAttachment({ id: "a", user_id: u.id, chat_id: null, message_id: null, mime: "x", size: 5, file: "a.bin", created_at: 1, position: 0, name: "a" });
  s.insertAttachment({ id: "b", user_id: u.id, chat_id: null, message_id: null, mime: "x", size: 7, file: "b.bin", created_at: 1, position: 0, parent_id: "a", part: "text" });
  expect(s.attachmentUse(u.id)).toEqual({ bytes: 12, waiting: 1 });
  expect(s.deleteWaiting("a", "someone")).toEqual([]);
  expect(s.deleteWaiting("a", u.id).sort()).toEqual(["a.bin", "b.bin"]);
  expect(s.attachmentUse(u.id)).toEqual({ bytes: 0, waiting: 0 });
  s.close();
});

describe("documents, once something reads them", () => {
  const pdf = (n: number): DocumentText => ({ unit: "page", parts: Array.from({ length: n }, (_, i) => ({ name: String(i + 1), text: i === 1 ? "" : `Page ${i + 1} says word${i + 1}.\nSecond line.` })), looks: { kind: "page", count: n }, how: "Read with a test in 0.1 s", notes: [] });
  const sheets: DocumentText = {
    label: "Excel workbook", unit: "sheet", looks: null, how: "x", notes: ["Macros are left out."],
    parts: [{ name: "Sales", text: ["Item\tPrice\tTotal", ...Array.from({ length: 4000 }, (_, i) => `item ${i + 1}\t${i}\t${i * 2} {=B${i + 2}*2}`)].join("\n") }, { name: "My Notes", text: "a\n\nb\tc" }, { name: "Empty", text: "" }],
  };
  const space = (d: DocumentText) => {
    const { info, text } = checkDocument(d, "PDF");
    const u: Upload = { id: "u", message_id: "m", path: "uploads/d", mime: "", size: 1000, created_at: 0, info };
    const seen: Array<[number[], unknown]> = [];
    const s = new FileSpace(new Files([], ["m"], [u]), {
      add: () => { throw new Error("no"); }, content: () => null, stored: () => 0, original: () => bytesOf("raw"), text: () => bytesOf(text),
      search: async (files, q) => { const f = new Finder(q); for (const x of files) f.text(x.path, text, { unit: x.upload!.info.unit!, parts: x.upload!.info.parts! }); return f.found; },
      looks: async (_u, numbers, area) => (seen.push([numbers, area]), numbers.map((n) => ({ id: `p${n}`, mime: "image/jpeg", size: 1000 }))),
    });
    const call = async (name: string, args: object) => {
      const r = await makeFileTools(s).find((t) => t.name === name)!.execute("c", { path: "uploads/d", ...args } as never);
      return { text: (r.content[0] as { text: string }).text, error: (r as { isError?: boolean }).isError === true, view: (r.details as { view: FileView }).view };
    };
    return { call, seen, info };
  };
  test("a PDF by pages, whole ones, with what comes next", async () => {
    const { call, seen } = space(pdf(600));
    expect((await call("ls", { path: "" })).text).toBe("uploads/d (PDF, 1000B, 600 pages)");
    const two = await call("read", { pages: "1-2" });
    expect(two.text).toBe('--- Page 1 ---\nPage 1 says word1.\nSecond line.\n\n--- Page 2 ---\n(no text; it may be a picture: view shows it)\n\n[Pages 1-2 of 600. Use pages="3-4" to continue.]');
    expect(two.view.note).toBe("Pages 1 to 2 of 600");
    expect((await call("read", { pages: "600" })).text).toBe("--- Page 600 ---\nPage 600 says word600.\nSecond line.\n\n[Page 600 of 600.]");
    expect((await call("read", { pages: "601" })).text).toBe("There is no page 601: it has 600 pages.");
    expect((await call("read", {})).text).toEndWith("--- Page 600 ---\nPage 600 says word600.\nSecond line.");
    expect((await call("search", { query: "WORD321" })).text).toBe("uploads/d:1 on page 321: Page 321 says word321.\n\n[1 hit, in 1 file.]");
    const v = await call("view", { pages: "3-9" });
    expect(v).toMatchObject({ text: 'uploads/d, pages 3 to 6 of 600: [Use pages="7-10" for the next.]', view: { note: "Pages 3 to 6 of 600 as pictures", pictures: ["p3", "p4", "p5", "p6"] } });
    await call("view", { pages: 2, area: "0,50,100,50" });
    expect(seen).toEqual([[[3, 4, 5, 6], null], [[2], { x: 0, y: 0.5, width: 1, height: 0.5 }]]);
    expect((await call("view", { area: "1,2" })).error).toBe(true);
    expect((await call("edit", { edits: [{ oldText: "a", newText: "b" }] })).text).toContain("isn't a text file");
  });
  test("many pages are cut between pages, a very long one by its lines", async () => {
    const d = pdf(3);
    d.parts = Array.from({ length: 5 }, (_, i) => ({ name: String(i + 1), text: `${i + 1}`.repeat(20_000) }));
    d.parts.push({ name: "6", text: "line\n".repeat(5000) });
    const { call } = space(d);
    expect((await call("read", {})).text).toEndWith('[Pages 1-2 of 6. Use pages="3-4" to continue.]');
    expect((await call("read", { pages: "6" })).text).toEndWith('[Page 6 of 6 is longer than one answer: this is up to line 2000 of its 5000. Use pages="6" and offset=2001 to continue.]');
    expect((await call("read", { pages: "6", offset: 4001 })).text).toEndWith("line\n\n[Page 6 of 6.]");
  });
  test("a workbook by sheet and cells", async () => {
    const { call, info } = space(sheets);
    expect(info).toMatchObject({ label: "Excel workbook", notes: ["Macros are left out."], parts: [{ name: "Sales", line: 1, columns: 3 }, { name: "My Notes", line: 4002, columns: 2 }, { name: "Empty", columns: 0 }] });
    expect((await call("ls", { path: "" })).text).toBe("uploads/d (Excel workbook, 1000B, 3 sheets: Sales (4,001 rows, 3 columns), My Notes (3 rows, 2 columns), Empty (0 rows, 0 columns))");
    expect((await call("read", { range: "Sales!B2:C3" })).text).toBe('\tB\tC\n2\t0\t0 {=B2*2}\n3\t1\t2 {=B3*2}\n\n[Sales!B2:C3 of 4001 rows and 3 columns. Use range="Sales!B4:C5" to continue.]');
    expect((await call("read", { range: "'My Notes'!A1:B9" })).text).toBe("\tA\tB\n1\ta\n2\n3\tb\tc");
    expect((await call("read", { range: "my notes" })).text).toStartWith("\tA\tB\n1\ta");
    const all = await call("read", {});
    expect(all.text).toStartWith("Sheets: Sales (4,001 rows");
    // Cut where an answer is full.
    const [, last] = /\[Sales!A1:C(\d+) of 4001 rows and 3 columns\. Use range="Sales!A(\d+):C4001" to continue\.\]$/.exec(all.text)!.map(Number) as [number, number];
    expect(all.text).toContain(`Use range="Sales!A${last + 1}:C4001"`);
    expect(all.text.length).toBeLessThan(52_000);
    expect(all.view.note).toBe(`Sales, rows 1 to ${last.toLocaleString("en-US")} of 4,001`);
    expect((await call("read", { range: "Nope!A1" })).text).toContain("Sheets: Sales, My Notes, Empty.");
    expect((await call("read", { range: "Sales!A5000" })).text).toContain("has only 4001 rows");
    expect((await call("read", { pages: "2" })).text).toContain("has sheets, not pages");
    expect((await call("read", { range: "Empty" })).text).toStartWith("(empty)");
    expect((await call("search", { query: "item 3999" })).text).toBe("uploads/d:Sales!A4000: item 3999\n\n[1 hit, in 1 file.]");
    expect((await call("search", { query: "=B9*" })).text).toContain("uploads/d:Sales!C9: ");
    expect((await call("view", {})).text).toBe("uploads/d has nothing to look at (Excel workbook, 1000B, 3 sheets: Sales (4,001 rows, 3 columns), My Notes (3 rows, 2 columns), Empty (0 rows, 0 columns)). Use read. Macros are left out.");
  });
  test("what a reader says is checked like a stranger's words", () => {
    const { info, text } = checkDocument({ unit: "page", parts: [{ name: "a\u202e\n<b>", text: "x\u0000\r\ny\ud800\n\n\n" }, { name: "a  <b>", text: "2" }, null as never], looks: { kind: "page", count: -3 }, how: "h\u0007".repeat(500), notes: ["n".repeat(999), 5 as never], label: "" }, "PDF");
    expect(text).toBe("x\ny\ufffd\n2\n");
    expect(info.parts!.map((p) => p.name)).toEqual(["a <b>", "a <b> (2)", "3"]);
    expect(info.looks).toBeUndefined();
    expect([info.how!.length, info.notes![0]!.length, info.label]).toEqual([120, 200, "PDF"]);
    expect(() => checkDocument({ unit: "evil" as never, parts: [{ name: "", text: "" }], looks: null, how: "", notes: [] }, "x")).toThrow("Nothing could be read");
    const long = checkDocument({ ...pdf(1), parts: Array.from({ length: 9 }, () => ({ name: "", text: "x".repeat(100) })) }, "PDF", { ...UPLOAD_LIMITS, text: 350, parts: 6 });
    expect(long.info.parts).toHaveLength(3);
    expect(long.info.notes![0]).toContain("only the first part could be read");
  });

  test("thousands of parts with one name, and rows of nothing but commas, take no time", () => {
    const from = performance.now();
    const { info } = checkDocument({ ...pdf(1), unit: "slide", parts: Array.from({ length: 5000 }, () => ({ name: "Title", text: "" })) }, "Slides");
    expect(info.parts!.slice(0, 3).map((p) => p.name)).toEqual(["Title", "Title (2)", "Title (3)"]);
    expect(new Set(info.parts!.map((p) => p.name)).size).toBe(5000);
    const mixed = checkDocument({ ...pdf(1), parts: ["A", "a (2)", "A", "a"].map((name) => ({ name, text: "" })) }, "PDF").info.parts!.map((p) => p.name);
    expect(new Set(mixed.map((n) => n.toLowerCase())).size).toBe(4);
    expect(tableRows(",".repeat(100_000), ",", 1)[0]).toHaveLength(100_001);
    expect(performance.now() - from).toBeLessThan(500);
  });

  test("in the app: kept with the file, made once, gone with the chat; words when it can't be read", async () => {
    const dir = mkdtempSync(join(tmpdir(), "web-docs-"));
    let looked = 0;
    const documents: Documents = {
      read: async (s) => {
        if (s.name === "locked.pdf") throw new Unreadable("This PDF is locked with a password.");
        if (s.name === "broken.pdf") throw new Error("secret details");
        if (s.label === "Notebook") return { unit: "document", parts: [{ name: "", text: "cell one" }], looks: null, how: "n", notes: [] };
        return s.label === "PDF" ? pdf(12) : null;
      },
      pictures: async (_s, numbers) => numbers.map((number) => (looked++, { number, mime: "image/png" as const, bytes: PNG })),
    };
    const config = parseConfig({ node: { url: "http://127.0.0.1:1", key_file: "k" }, data_dir: dir, web_tools: "off" }, () => "test-key-0123456789abcdef");
    const app = createApp(config, { documents, node: { status: () => ({ images: true }), pickEffort: () => "low" } as unknown as NodeClient });
    const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: (r, s) => app.fetch(r, s) });
    const base = `http://127.0.0.1:${server.port}`;
    const [me, other] = [fetchAs(app), fetchAs(app)];
    const upload = async (name: string, data: string) => (await (await me(`${base}/api/uploads?name=${name}`, { method: "POST", body: data })).json()) as any;
    const a = await upload("a.pdf", "%PDF-1.7 …");
    expect(a.upload).toMatchObject({ way: "document", label: "PDF", unit: "page", count: 12, looks: { kind: "page", count: 12 }, how: "Read with a test in 0.1 s", about: expect.stringContaining("12 pages") });
    const part = async (q: string) => (await (await me(`${base}/api/attachments/${a.id}/part?${q}`)).json()) as any;
    expect(await part("")).toMatchObject({ note: "All 12 pages", next: null });
    expect((await part("part=12")).text).toContain("word12");
    const look = async (n: number, as = me) => as(`${base}/api/attachments/${a.id}/looks/${n}`);
    const { url } = (await (await look(3)).json()) as { url: string };
    expect((await me(base + url)).headers.get("content-type")).toBe("image/png");
    expect(((await (await look(3)).json()) as { url: string }).url).toBe(url);
    expect(looked).toBe(1);
    expect([(await look(3, other)).status, (await look(13)).status, (await other(base + url)).status]).toEqual([404, 404, 404]);
    expect((await upload("locked.pdf", "%PDF-1.7")).upload).toMatchObject({ way: "binary", label: "PDF", problem: "This PDF is locked with a password." });
    expect((await upload("broken.pdf", "%PDF-1.7")).upload.problem).toBe("It couldn't be read, only kept.");
    expect((await upload("n.ipynb", "{}")).upload).toMatchObject({ way: "document", label: "Notebook" });
    expect((await upload("m.eml", "Subject: x")).upload).toMatchObject({ way: "text", label: "Mail" });
    expect(readdirSync(join(dir, "attachments"))).toHaveLength(8);
    expect((await me(`${base}/api/attachments/${a.id}`, { method: "DELETE" })).status).toBe(200);
    expect(readdirSync(join(dir, "attachments"))).toHaveLength(5);
    server.stop(true);
    await app.shutdown();
    rmSync(dir, { recursive: true, force: true });
  });

  test("what came while nothing could read it is read later, in its place; what is gone stays gone", async () => {
    const dir = mkdtempSync(join(tmpdir(), "web-later-"));
    let mode: "down" | "up" = "down";
    let during = () => {};
    const documents: Documents = {
      read: async (s) => {
        if (s.name === "locked.pdf") throw new Unreadable("This PDF is locked with a password.");
        if (mode === "down") throw new NotNow("Documents can't be read right now.");
        if (s.name === "gone.pdf") during();
        return pdf(3);
      },
      pictures: async () => [],
    };
    const config = parseConfig({ node: { url: "http://127.0.0.1:1", key_file: "k" }, data_dir: dir, web_tools: "off" }, () => "test-key-0123456789abcdef");
    const app = createApp(config, { documents, node: { status: () => ({ images: true }), pickEffort: () => "low" } as unknown as NodeClient });
    const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: (r, s) => app.fetch(r, s) });
    const base = `http://127.0.0.1:${server.port}`;
    const me = fetchAs(app);
    const upload = async (name: string) => (await (await me(`${base}/api/uploads?name=${name}`, { method: "POST", body: "%PDF-1.7 …" })).json()) as any;
    const [a, , gone] = [await upload("a.pdf"), await upload("locked.pdf"), await upload("gone.pdf")];
    expect(a.upload).toMatchObject({ way: "binary", problem: "Documents can't be read right now." });
    const db = new Database(join(dir, "web.sqlite"));
    const info = (id: string) => JSON.parse(db.query<{ info: string }, [string]>("SELECT info FROM attachments WHERE id = ?").get(id)?.info ?? "null");
    // As the version before kept it.
    db.query("UPDATE attachments SET info = ? WHERE id = ?").run(JSON.stringify({ way: "binary", label: "PDF", problem: "Files of this kind (PDF) can't be read yet, only kept." }), a.id);
    app.sweep();
    await Bun.sleep(100);
    expect(info(a.id).way).toBe("binary");
    mode = "up";
    during = () => void db.query("DELETE FROM attachments WHERE id = ?").run(gone.id);
    app.sweep();
    for (let i = 0; i < 100 && info(a.id).way === "binary"; i++) await Bun.sleep(20);
    await Bun.sleep(100);
    expect(info(a.id)).toMatchObject({ way: "document", unit: "page" });
    expect(info(a.id).problem).toBeUndefined();
    expect((await (await me(`${base}/api/attachments/${a.id}/part?part=3`)).json() as any).text).toContain("word3");
    expect(info(gone.id)).toBeNull();
    expect(db.query<{ n: number }, []>("SELECT count(*) AS n FROM attachments").get()!.n).toBe(3); // a, its text, locked
    db.close();
    server.stop(true);
    await app.shutdown();
    rmSync(dir, { recursive: true, force: true });
  });

  test("a deleted chat leaves nothing on the disk: words, names, files, steps", async () => {
    const dir = mkdtempSync(join(tmpdir(), "web-gone-"));
    const config = parseConfig({ node: { url: "http://127.0.0.1:1", key_file: "k" }, data_dir: dir, web_tools: "off" }, () => "test-key-0123456789abcdef");
    const documents: Documents = { read: async () => ({ ...pdf(2), parts: [{ name: "1", text: "MARKER-text" }] }), pictures: async () => [{ number: 1, mime: "image/png", bytes: PNG }] };
    const app = createApp(config, { documents, node: { status: () => ({ images: true }), pickEffort: () => "low" } as unknown as NodeClient });
    const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: (r, s) => app.fetch(r, s) });
    const base = `http://127.0.0.1:${server.port}`;
    const me = fetchAs(app);
    const { chat } = (await (await me(`${base}/api/chats`, { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" })).json()) as any;
    const up = (await (await me(`${base}/api/uploads?name=MARKER-name.pdf`, { method: "POST", body: "%PDF-1.7 MARKER-original" })).json()) as any;
    const db = new Database(join(dir, "web.sqlite"));
    const store = new Store(join(dir, "web.sqlite"));
    const user = db.query<{ user_id: string }, []>("SELECT user_id FROM attachments LIMIT 1").get()!.user_id;
    const row = { chat_id: chat.id, thinking: "MARKER-thinking", thinking_ms: 1, status: "done" as const, error: null, effort: null, usage: null };
    const q = store.insertMessage({ ...row, parent_id: null, role: "user", content: `MARKER-question ${"x".repeat(9000)}` });
    const m = store.insertMessage({ ...row, parent_id: q.id, role: "assistant", content: "MARKER-answer", steps: JSON.stringify({ turns: [], note: "MARKER-steps" }) });
    store.attachToMessage([up.id], user, chat.id, q.id, ["uploads/MARKER-name.pdf"]);
    await me(`${base}/api/attachments/${up.id}/looks/1`);
    store.addFileRow(chat.id, m.id, { path: "MARKER-file.md", op: "write", content: `MARKER-content ${"y".repeat(9000)}`, size: 9, lines: 1 });
    store.setTitle(chat.id, "MARKER-title");
    const found = () => (readdirSync(dir, { recursive: true, withFileTypes: true }) as any[]).filter((e) => e.isFile() && readFileSync(join(e.parentPath, e.name)).includes("MARKER")).map((e) => e.name);
    expect(found().length).toBeGreaterThan(1);
    store.close();
    db.close();
    expect((await me(`${base}/api/chats/${chat.id}`, { method: "DELETE", headers: { "Content-Type": "application/json" } })).status).toBe(200);
    expect(readdirSync(join(dir, "attachments"))).toEqual([]);
    expect(found()).toEqual([]);
    server.stop(true);
    await app.shutdown();
    expect(found()).toEqual([]);
    rmSync(dir, { recursive: true, force: true });
  });
});
