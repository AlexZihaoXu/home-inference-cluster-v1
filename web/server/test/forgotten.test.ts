// A deleted chat leaves the backups too (forget/): only that one, whatever stops in the middle, and also when an old copy is put
// back. And the nodes are told to forget it, whenever they answer.

import { Database } from "bun:sqlite";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, type Mock, spyOn, test } from "bun:test";
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { gunzipSync, gzipSync } from "node:zlib";
import { createApp } from "../src/app.ts";
import { backup, locked } from "../src/backup.ts";
import { parseConfig } from "../src/config.ts";
import { type ChatRow, migrate, newId, Store } from "../src/db.ts";
import { cleanCopies, runCleaning } from "../src/forget/copies.ts";
import { type Backups, Forgotten } from "../src/forget/forgotten.ts";
import type { NodeClient } from "../src/llm.ts";
import { NodeLink } from "../src/nodes/link.ts";
import { addUser, fetchAs } from "./helpers.ts";

const dirs: string[] = [];
let [out, err] = [undefined!, undefined!] as [Mock<typeof console.log>, Mock<typeof console.error>];
beforeEach(() => {
  out = spyOn(console, "log").mockImplementation(() => {});
  err = spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  out.mockRestore();
  err.mockRestore();
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});
const temp = () => (dirs.push(mkdtempSync(join(tmpdir(), "web-forget-"))), dirs.at(-1)!);
const said = () => [...out.mock.calls, ...err.mock.calls].map((c) => c.join(" ")).filter((l) => l.startsWith("deleted chats"));

/** A data folder with chats full of a word that is looked for later, also where a location would be (ask/). */
function data(dir = temp()) {
  mkdirSync(join(dir, "attachments"), { recursive: true });
  const store = new Store(join(dir, "web.sqlite"));
  const user = addUser(store);
  const chat = (word: string, incognito = false): ChatRow & { file: string } => {
    const c = store.createChat(user.id, incognito, 600);
    const row = { chat_id: c.id, thinking: `${word} thinking`, thinking_ms: 1, status: "done" as const, error: null, effort: null, usage: null };
    const q = store.insertMessage({ ...row, parent_id: null, role: "user", content: `${word} ${"x".repeat(9000)}`, answer: JSON.stringify({ step: "1", kind: "place", near: `near ${word}` }) });
    const a = store.insertMessage({ ...row, parent_id: q.id, role: "assistant", content: `${word} answer` });
    const id = newId();
    writeFileSync(join(dir, "attachments", `${id}.bin`), `${word} file`);
    store.insertAttachment({ id, user_id: user.id, chat_id: c.id, message_id: q.id, mime: "x", size: `${word} file`.length, file: `${id}.bin`, created_at: 1, position: 0, name: `uploads/${word}.txt`, info: JSON.stringify({ way: "text", label: "Text", head: word }) });
    store.addFileRow(c.id, a.id, { path: `${word}.md`, op: "write", content: `${word} ${"y".repeat(9000)}`, size: 9, lines: 1 });
    store.setTitle(c.id, `${word} title`);
    return { ...c, file: `${id}.bin` };
  };
  return { dir, store, user, chat };
}
const day = (n: number) => new Date(Date.UTC(2026, 0, n, 9, 17));
const copies = (folder: string) => readdirSync(folder).filter((f) => f.endsWith(".gz")).sort();
const unpacked = (b: Buffer) => {
  try {
    return gunzipSync(b);
  } catch {
    return b;
  }
};
/** Every file below the folder, the packed ones unpacked, that has the word in it. (Not the lock: reading it here would free it,
 * so the system wants it.) */
const holding = (folder: string, word: string) =>
  readdirSync(folder, { recursive: true, withFileTypes: true }).filter((e) => e.isFile() && e.name !== ".lock").filter((e) => {
    const b = readFileSync(join(e.parentPath, e.name));
    return e.name.includes(word) || (e.name.endsWith(".gz") ? unpacked(b) : b).includes(word);
  }).map((e) => e.name).sort();
/** All that a copy says, table by table. */
function contents(file: string, without: string[] = []) {
  const path = join(temp(), "c.sqlite");
  writeFileSync(path, gunzipSync(readFileSync(file)));
  const db = new Database(path);
  const tables = db.query<{ name: string }, []>("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all().map((t) => t.name);
  const all = Object.fromEntries(tables.map((t) => [t, db.query<Record<string, unknown>, []>(`SELECT * FROM "${t}"`).all().filter((r) => !without.includes(String(t === "chats" ? r.id : r.chat_id))).map((r) => JSON.stringify(r)).sort()]));
  db.close();
  return all;
}

describe("the copies", () => {
  test("a deleted chat is gone from each, and nothing else changes", async () => {
    const d = data();
    const folder = temp();
    const [keep, gone] = [d.chat("KEEPSAKE"), d.chat("MARKER")];
    for (const n of [1, 2]) expect(await backup(d.dir, [folder], day(n))).toBe(0);
    d.chat("LATER");
    expect(await backup(d.dir, [folder], day(3))).toBe(0);
    d.store.deleteChat(gone.id);
    expect(await backup(d.dir, [folder], day(4))).toBe(0); // it was never in this one
    expect(holding(folder, "MARKER")).toHaveLength(4); // three copies and the file
    const before = copies(folder).map((c) => ({ c, stat: statSync(join(folder, c)), all: contents(join(folder, c), [gone.id]), raw: readFileSync(join(folder, c)) }));

    expect(await cleanCopies(folder, [gone.id])).toEqual({ changed: 3, left: [] });
    expect(holding(folder, "MARKER")).toEqual([]);
    expect(holding(folder, gone.file)).toEqual([]);
    expect(holding(folder, gone.id)).toEqual([]);
    expect(copies(folder)).toEqual(before.map((b) => b.c));
    for (const b of before) {
      expect(contents(join(folder, b.c))).toEqual(b.all);
      const now = statSync(join(folder, b.c));
      expect([Math.floor(now.mtimeMs), now.mode & 0o777]).toEqual([Math.floor(b.stat.mtimeMs), 0o600]);
    }
    expect(readFileSync(join(folder, before[3]!.c)).equals(before[3]!.raw)).toBe(true);
    expect(readFileSync(join(folder, "attachments", keep.file), "utf8")).toBe("KEEPSAKE file");
    expect(readdirSync(join(folder, "attachments"))).toHaveLength(2);
    // Again, and with ids that nobody has: nothing to do.
    expect(await cleanCopies(folder, [gone.id, "nobody", ""])).toEqual({ changed: 0, left: [] });
    // The days and weeks go on as before.
    for (let n = 5; n <= 12; n++) expect(await backup(d.dir, [folder], day(n))).toBe(0);
    expect(copies(folder)).toContain("db-2026-01-04T091700Z.sqlite.gz");
    d.store.close();
  });

  test("a copy that can't be read stays as it is, with its files, and the others are cleaned", async () => {
    const d = data();
    const folder = temp();
    const gone = d.chat("MARKER");
    for (const n of [1, 2, 3, 4]) expect(await backup(d.dir, [folder], day(n))).toBe(0);
    const [cut, junk, odd] = copies(folder).map((c) => join(folder, c)) as [string, string, string];
    writeFileSync(cut, readFileSync(cut).subarray(0, 900));
    const bytes = Buffer.from(gunzipSync(readFileSync(junk)));
    bytes.fill(0x5a, 4096, 4096 * 12);
    writeFileSync(junk, gzipSync(bytes));
    writeFileSync(odd, gzipSync("not a database"));
    const before = [cut, junk, odd].map((f) => readFileSync(f));
    const r = await cleanCopies(folder, [gone.id]);
    expect([r.changed, r.left.map((l) => join(folder, l.copy))]).toEqual([1, [cut, junk, odd]]);
    [cut, junk, odd].forEach((f, i) => expect(readFileSync(f).equals(before[i]!)).toBe(true));
    expect(readdirSync(join(folder, "attachments"))).toEqual([gone.file]);
    expect(readdirSync(folder).filter((f) => f.startsWith(".part"))).toEqual([]);
    // Once those are gone, so is the file.
    for (const f of [cut, junk, odd]) for (const n of [f, f.replace(".sqlite.gz", ".images")]) rmSync(n);
    expect(await cleanCopies(folder, [gone.id])).toEqual({ changed: 0, left: [] });
    expect(holding(folder, "MARKER")).toEqual([]);
    d.store.close();
  });

  test("a stop at any step: every copy is whole, nothing is lost, and the next time finishes it", async () => {
    for (const [step, nth] of [["written", 1], ["packed", 1], ["named", 1], ["named", 2], ["copies", 1]] as const) {
      const d = data();
      const folder = temp();
      const [keep, gone] = [d.chat("KEEPSAKE"), d.chat("MARKER")];
      for (const n of [1, 2]) expect(await backup(d.dir, [folder], day(n))).toBe(0);
      // A process of its own that ends right there, as when the power goes.
      let n = 0;
      const code = `const { cleanCopies } = await import(${JSON.stringify(join(import.meta.dir, "../src/forget/copies.ts"))}); let n = 0;
        await cleanCopies(${JSON.stringify(folder)}, [${JSON.stringify(gone.id)}], 0, (s) => { if (s === ${JSON.stringify(step)} && ++n === ${nth}) process.kill(process.pid, "SIGKILL"); });`;
      const p = Bun.spawn([process.execPath, "-e", code], { stdout: "ignore", stderr: "ignore" });
      expect([step, await p.exited]).toEqual([step, 137]);
      for (const c of copies(folder)) {
        const all = contents(join(folder, c));
        expect(all.chats!.some((r) => r.includes(keep.id))).toBe(true);
        for (const f of (all.attachments ?? []).map((r) => JSON.parse(r).file)) expect(existsSync(join(folder, "attachments", f))).toBe(true);
        n++;
      }
      expect(n).toBe(2);
      expect((await cleanCopies(folder, [gone.id])).left).toEqual([]);
      expect([step, holding(folder, "MARKER"), readdirSync(folder).filter((f) => f.startsWith(".part"))]).toEqual([step, [], []]);
      expect(readdirSync(join(folder, "attachments"))).toEqual([keep.file]);
      d.store.close();
    }
  }, 30_000);

  test("never while a backup is made, and the other way round", async () => {
    const d = data();
    const folder = temp();
    const gone = d.chat("MARKER");
    expect(await backup(d.dir, [folder], day(1))).toBe(0);
    let free = () => {};
    const held = locked(folder, 0, () => new Promise<void>((go) => (free = go)));
    await expect(cleanCopies(folder, [gone.id])).rejects.toThrow("another process is working in the folder");
    expect(holding(folder, "MARKER")).toHaveLength(2);
    // One of another process waits until it's free.
    const waits = Bun.spawn([process.execPath, "-e", `const { cleanCopies } = await import(${JSON.stringify(join(import.meta.dir, "../src/forget/copies.ts"))}); await cleanCopies(${JSON.stringify(folder)}, [${JSON.stringify(gone.id)}], 10000)`], { stderr: "ignore" });
    await Bun.sleep(600);
    expect(holding(folder, "MARKER")).toHaveLength(2);
    free();
    await held;
    expect(await waits.exited).toBe(0);
    expect(holding(folder, "MARKER")).toEqual([]);
    d.store.close();
  });

  test("a folder without copies, or without anything", async () => {
    expect(await cleanCopies(temp(), ["x"])).toEqual({ changed: 0, left: [] });
    await expect(cleanCopies(join(temp(), "none"), ["x"])).rejects.toThrow();
  });
});

describe("the list", () => {
  const config = (dir: string) => parseConfig({ node: { url: "http://127.0.0.1:1", key_file: "k" }, data_dir: dir, web_tools: "off" }, () => "test-key-0123456789abcdef");
  const start = (dir: string, backups?: Backups, clock?: () => number) =>
    createApp(config(dir), { backups, clock, node: { status: () => ({ images: true }), pickEffort: () => "low" } as unknown as NodeClient });
  const clean = (folder: string, chats: readonly string[]) => cleanCopies(folder, chats);
  const rows = (store: Store) => store.db.query<{ chat_id: string; backups: number }, []>("SELECT chat_id, backups FROM forgotten ORDER BY chat_id").all();
  /** Those that the copies still wait for. (The app also has a node from its config, which is told later.) */
  const left = (store: Store) => rows(store).filter((r) => r.backups === 1).map((r) => r.chat_id);
  /** The cleaning that it has begun is over. */
  const idle = (f: Forgotten) => (f as unknown as { cleaning: Promise<void> | null }).cleaning;
  const until = async (ok: () => boolean) => {
    for (let i = 0; i < 1000 && !ok(); i++) await Bun.sleep(10);
    expect(ok()).toBe(true);
  };

  test("each way to delete a chat puts it there: ids and a time, nothing of the chat", () => {
    const d = data();
    const [a, b, secret] = [d.chat("MARKER"), d.chat("MARKER"), d.chat("MARKER", true)];
    expect(new Set([a, b, secret].map((c) => c.keep_id)).size).toBe(3);
    for (const c of [a, b, secret]) {
      expect(c.keep_id).toMatch(/^[0-9a-f]{32}$/);
      expect(d.store.chatOfAnyone(c.id)!.keep_id).toBe(c.keep_id);
    }
    d.store.db.exec("INSERT INTO nodes (id, name, address, place, key_inference, created_at) VALUES ('n1', '', 'http://a', 'a', 'k', 1), ('n2', '', 'http://b', 'b', NULL, 1)");
    d.store.deleteChat(a.id);
    d.store.deleteChat(secret.id);
    d.store.db.query("DELETE FROM users WHERE id = ?").run(d.user.id); // with all that hangs on it
    const all = d.store.db.query<Record<string, unknown>, []>("SELECT * FROM forgotten").all();
    expect(all.map((r) => [r.keep_id, r.chat_id, r.backups]).sort()).toEqual([[a.keep_id, a.id, 1], [b.keep_id, b.id, 1], [secret.keep_id, secret.id, 0]].sort());
    for (const r of all) {
      expect(Object.keys(r).sort()).toEqual(["at", "backups", "chat_id", "keep_id"]);
      expect(Math.abs(Number(r.at) - Date.now())).toBeLessThan(5000);
    }
    // Only a node that writes replies has to hear of it.
    expect(d.store.db.query<{ node_id: string }, []>("SELECT node_id FROM forgotten_nodes").all().map((r) => r.node_id)).toEqual(["n1", "n1", "n1"]);
    // One that nobody deletes in the end isn't there.
    d.store.db.exec("INSERT INTO users (id, name, created_at) VALUES ('u', 'U', 1)");
    const c = d.store.createChat("u", false, 0);
    try {
      d.store.db.transaction(() => {
        d.store.deleteChat(c.id);
        throw new Error("no");
      })();
    } catch {
      // as it should
    }
    expect(d.store.chatOfAnyone(c.id)).not.toBeNull();
    expect(rows(d.store).map((r) => r.chat_id)).not.toContain(c.id);
    d.store.close();
  });

  test("chats from before get an id each", () => {
    const db = new Database(":memory:", { strict: true });
    db.exec("PRAGMA foreign_keys = ON");
    migrate(db, 20);
    db.exec("INSERT INTO users (id, name, created_at) VALUES ('u', 'U', 1); INSERT INTO chats (id, user_id, created_at, updated_at, incognito) VALUES ('a', 'u', 1, 1, 0), ('b', 'u', 1, 1, 0)");
    migrate(db);
    db.exec("INSERT INTO chats (id, user_id, created_at, updated_at, incognito) VALUES ('c', 'u', 1, 1, 0)"); // as an older version does, after a way back
    const ids = db.query<{ keep_id: string }, []>("SELECT keep_id FROM chats").all().map((r) => r.keep_id);
    expect(new Set(ids).size).toBe(3);
    for (const id of ids) expect(id).toMatch(/^[0-9a-f]{32}$/);
    db.close();
  });

  test("in the app: gone from the backups folder too, at most every 20 minutes, and then off the list", async () => {
    const d = data();
    const folder = temp();
    const [one, two, keep] = [d.chat("MARKER"), d.chat("MARKER"), d.chat("KEEPSAKE")];
    expect(await backup(d.dir, [folder], day(1))).toBe(0);
    d.store.close();
    let now = 0;
    const app = start(d.dir, { folder, clean }, () => now);
    app.store.deleteChat(one.id);
    app.sweep();
    expect(JSON.parse(readFileSync(join(folder, "deleted-chats.json"), "utf8"))).toEqual({ v: 1, chats: [{ keep: one.keep_id, chat: one.id, at: expect.any(Number) }] });
    expect(statSync(join(folder, "deleted-chats.json")).mode & 0o777).toBe(0o600);
    await until(() => left(app.store).length === 0);
    expect(existsSync(join(folder, "deleted-chats.json"))).toBe(false);
    app.store.deleteChat(two.id);
    now += 19 * 60_000;
    app.sweep();
    await Bun.sleep(100);
    expect(left(app.store)).toEqual([two.id]);
    expect(holding(folder, "MARKER")).toHaveLength(2);
    now += 2 * 60_000;
    app.sweep();
    await until(() => left(app.store).length === 0);
    expect(holding(folder, "MARKER")).toEqual([]);
    expect(contents(join(folder, copies(folder)[0]!)).chats).toHaveLength(1);
    expect(app.store.chatOfAnyone(keep.id)).not.toBeNull();
    expect(said()).toEqual(Array(2).fill("deleted chats: gone from the backups too (1 copy written anew)"));
    expect(JSON.stringify(said())).not.toContain("MARKER");
    await app.shutdown();
  });

  test("an older copy that is put back comes without what was deleted since", async () => {
    const d = data();
    const folder = temp();
    const [gone, keep] = [d.chat("MARKER"), d.chat("KEEPSAKE")];
    expect(await backup(d.dir, [folder], day(1))).toBe(0);
    const copy = readFileSync(join(folder, copies(folder)[0]!)); // from before it's cleaned
    d.store.close();
    const never = () => new Promise<never>(() => {});
    const app = start(d.dir, { folder, clean: never });
    app.store.deleteChat(gone.id);
    await app.shutdown(); // before any sweep: the list is written all the same
    expect(existsSync(join(folder, "deleted-chats.json"))).toBe(true);

    const dir = temp();
    writeFileSync(join(dir, "web.sqlite"), gunzipSync(copy));
    cpSync(join(folder, "attachments"), join(dir, "attachments"), { recursive: true });
    const again = start(dir, { folder, clean });
    expect(again.store.chatOfAnyone(gone.id)).toBeNull();
    expect(again.store.chatOfAnyone(keep.id)).not.toBeNull();
    expect(readdirSync(join(dir, "attachments"))).toEqual([keep.file]);
    expect(holding(dir, "MARKER")).toEqual([]);
    expect(rows(again.store)).toEqual([{ chat_id: gone.id, backups: 1 }]);
    expect(said()).toEqual(["deleted chats: 1 that came back with an older copy is deleted again"]);
    again.sweep();
    await until(() => left(again.store).length === 0);
    expect(holding(folder, "MARKER")).toEqual([]);
    await again.shutdown();
  });

  test("a list that is damaged or made by someone else deletes nothing that it doesn't name rightly", async () => {
    const d = data();
    const folder = temp();
    const c = d.chat("KEEPSAKE");
    d.store.close();
    for (const text of ["", "{", "null", "[]", '{"chats":7}', JSON.stringify({ chats: [null, 1, {}, { keep: "x", chat: c.id, at: 1 }, { keep: "0".repeat(32), chat: ["a"], at: 1 }, { keep: "0".repeat(32), chat: "' OR 1", at: 1 }] })]) {
      writeFileSync(join(folder, "deleted-chats.json"), text);
      const app = start(d.dir, { folder, clean });
      expect(app.store.chatOfAnyone(c.id)).not.toBeNull();
      expect(rows(app.store)).toEqual([]);
      await app.shutdown();
    }
  });

  test("a copy that can't be cleaned: said once, tried again later, and new deletions don't wait for it", async () => {
    const d = data();
    const folder = temp();
    const [one, two] = [d.chat("MARKER"), d.chat("MARKER")];
    for (const n of [1, 2]) expect(await backup(d.dir, [folder], day(n))).toBe(0);
    const bad = join(folder, copies(folder)[0]!);
    writeFileSync(bad, "junk");
    let [now, runs] = [0, 0];
    const f = new Forgotten(d.store.db, { folder, clean: (a, b) => (runs++, cleanCopies(a, b)) }, () => [], () => now);
    const sweep = async () => (f.sweep(), await idle(f));
    d.store.deleteChat(one.id);
    await sweep();
    expect(said()).toEqual([expect.stringContaining("1 of the backups couldn't be cleaned and is as before: db-2026-01-01T091700Z.sqlite.gz (")]);
    now += 60 * 60_000;
    await sweep();
    expect([runs, rows(d.store).length]).toEqual([1, 1]);
    d.store.deleteChat(two.id);
    await sweep();
    expect([runs, holding(folder, two.id)]).toEqual([2, ["deleted-chats.json"]]); // the good copy is clean of it
    rmSync(bad); // too old by now
    now += 7 * 3600_000;
    await sweep();
    expect([runs, rows(d.store)]).toEqual([3, []]);
    d.store.close();
  });

  test("no folder, no room, no backups at all", async () => {
    const d = data();
    const [one, two] = [d.chat("MARKER"), d.chat("MARKER")];
    d.store.deleteChat(one.id);
    const folder = join(temp(), "later");
    let now = 0;
    const gone = new Forgotten(d.store.db, { folder, clean }, () => [], () => now);
    gone.apply(() => {});
    gone.sweep();
    gone.sweep();
    gone.shutdown();
    expect([rows(d.store).length, said()]).toEqual([1, ["deleted chats: the backups folder isn't there; the copies are cleaned once it is"]]);
    // It fails as a whole (a full disk, another process at work): later.
    mkdirSync(folder);
    let full = true;
    const f = new Forgotten(d.store.db, { folder, clean: async (a, b) => { if (full) throw new Error("ENOSPC"); return cleanCopies(a, b); } }, () => [], () => now);
    f.sweep();
    await idle(f);
    expect([rows(d.store).length, said().at(-1)]).toEqual([1, "deleted chats: the backups can't be cleaned yet: ENOSPC"]);
    full = false;
    now += 21 * 60_000;
    f.sweep();
    await until(() => rows(d.store).length === 0);
    // Without backups there is nothing to wait for.
    d.store.deleteChat(two.id);
    new Forgotten(d.store.db, null).sweep();
    expect(rows(d.store)).toEqual([]);
    d.store.close();
  });

  test("the process that does it: started as the app does, and ended with it", async () => {
    const d = data();
    const folder = temp();
    const gone = d.chat("MARKER");
    expect(await backup(d.dir, [folder], day(1))).toBe(0);
    const index = join(import.meta.dir, "../src/index.ts");
    expect(await runCleaning(folder, [gone.id], new AbortController().signal, index)).toEqual({ changed: 1, left: [] });
    expect(holding(folder, "MARKER")).toEqual([]);
    await expect(runCleaning(join(folder, "none"), ["x"], new AbortController().signal, index)).rejects.toThrow("clean-backups: FAILED");
    const stop = new AbortController();
    const p = runCleaning(folder, ["x"], stop.signal, index);
    stop.abort();
    await expect(p).rejects.toThrow();
    d.store.close();
  });
});

describe("the nodes", () => {
  const KEY = "test-key-0123456789abcdef";
  type Json = Record<string, any>;
  const mocks: Array<ReturnType<typeof Bun.spawn>> = [];
  let [able, old, quick] = ["", "", ""];
  beforeAll(async () => {
    [able, old, quick] = (await Promise.all([{}, { MOCK_FORGET: "0" }, { MOCK_LOAD_S: "1" }].map(async (env) => {
      const p = Bun.spawn(["bun", resolve(import.meta.dir, "../../dev/mock-node.ts"), "--port", "0"], { env: { ...process.env, MOCK_NODE_KEY: KEY, MOCK_TOKENS_PER_S: "5000", MOCK_THINK_SCALE: "0.2", ...env }, stdout: "pipe", stderr: "inherit" });
      mocks.push(p);
      return /listening on (http:\/\/\S+)/.exec(new TextDecoder().decode((await p.stdout.getReader().read()).value))![1]!;
    }))) as [string, string, string];
  });
  afterAll(() => mocks.forEach((m) => m.kill()));

  /** The app with one node, behind a relay that says what was asked, and that can be cut. */
  function site(node: string) {
    const dir = temp();
    const sent: Array<{ method: string; path: string; body: Json | null }> = [];
    const s = { up: true, sent };
    const relay = Bun.serve({
      hostname: "127.0.0.1", port: 0, idleTimeout: 0,
      fetch: async (q) => {
        if (!s.up) return new Promise<Response>(() => {});
        const bytes = q.method === "POST" ? Buffer.from(await q.arrayBuffer()) : undefined;
        const packed = q.headers.get("content-encoding");
        const path = new URL(q.url).pathname;
        if (!q.url.includes("/v1/node/") && !q.url.endsWith("/v1/models")) sent.push({ method: q.method, path, body: bytes ? JSON.parse(Buffer.from(packed ? Bun.gunzipSync(bytes) : bytes).toString()) : null });
        return fetch(node + path, { method: q.method, headers: { authorization: q.headers.get("authorization") ?? "", "content-type": "application/json", ...(packed ? { "content-encoding": packed } : {}) }, body: bytes, signal: q.signal });
      },
    });
    const config = parseConfig({ node: { url: `http://127.0.0.1:${relay.port}`, key_file: "k" }, data_dir: dir, web_tools: "off" }, () => KEY);
    const app = createApp(config, { flushMs: 20, keepMs: 20, nodeTimes: { checkMs: 100, downMs: [100], timeoutMs: 400 } });
    const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: (q, v) => app.fetch(q, v) });
    const me = fetchAs(app);
    const ask = async (method: string, path: string, body: unknown = {}) => {
      const r = await me(`http://127.0.0.1:${server.port}${path}`, { method, headers: { "content-type": "application/json" }, ...(method === "GET" ? {} : { body: JSON.stringify(body) }) });
      if (!r.ok) throw new Error(`${path}: ${r.status} ${await r.text()}`);
      return (await r.json()) as Json;
    };
    const program = async (secret: string) => {
      const r = await fetch(`http://127.0.0.1:${server.port}/v1/chat/completions`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${secret}` }, body: JSON.stringify({ model: app.nodes.models()[0]!.id, messages: [{ role: "user", content: "Hello there" }] }) });
      await r.text();
      return r.status;
    };
    const mock = async (set?: object) => (await fetch(`${node}/mock`, { method: set ? "POST" : "GET", headers: { authorization: `Bearer ${KEY}` }, ...(set ? { body: JSON.stringify(set) } : {}) })).json() as Promise<Json>;
    /** A chat with a reply and its title. */
    const chat = async (text = "Hello there") => {
      const { chat: c } = await ask("POST", "/api/chats");
      await ask("POST", `/api/chats/${c.id}/messages`, { text });
      const row = () => app.store.chatOfAnyone(c.id)!;
      for (let i = 0; i < 500 && !(row().title && app.store.messagesOf(c.id).every((m) => m.status === "done")); i++) await Bun.sleep(20);
      expect(row().title).toBeTruthy();
      return row();
    };
    const notes = () => app.store.db.query<{ keep_id: string }, []>("SELECT keep_id FROM forgotten_nodes").all().map((r) => r.keep_id);
    /** As if some seconds had gone by. */
    const later = () => {
      app.store.db.exec("UPDATE forgotten SET at = at - 5000");
      app.sweep();
    };
    return Object.assign(s, { app, ask, program, mock, chat, notes, later, stop: async () => (server.stop(true), await app.shutdown(), void relay.stop(true)) });
  }
  const until = async (ok: () => unknown) => {
    for (let i = 0; i < 700; i++) if (await ok()) return;
      else await Bun.sleep(20);
    throw new Error("timed out");
  };

  test("a chat's requests say which it is, its title too, and once it's deleted the node is told to forget that one", async () => {
    const s = site(able);
    await until(() => s.app.store.db.query("SELECT 1 FROM nodes").get());
    const [a, b] = [await s.chat(), await s.chat("Another one, with a few more words")];
    const chats = s.sent.filter((r) => r.body?.messages);
    expect(chats).toHaveLength(4); // a reply and a title each
    expect(chats.map((r) => r.body!.keep)).toEqual([a, a, b, b].map((c) => ({ id: c.keep_id })));
    for (const r of s.sent.filter((r) => r.body?.resume_id)) expect(r.body!.keep).toBeUndefined();
    for (const r of s.sent) for (const c of [a, b]) expect(JSON.stringify(r)).not.toContain(c.id);
    const before = await s.mock();
    expect(before.kept).toEqual([a.keep_id, b.keep_id]);

    await s.ask("DELETE", `/api/chats/${a.id}`);
    s.app.sweep(); // too early: something may still be on its way there
    await Bun.sleep(50);
    expect([s.notes(), (await s.mock()).forgotten]).toEqual([[a.keep_id], before.forgotten]);
    s.later();
    await until(() => s.notes().length === 0);
    const after = await s.mock();
    expect([after.kept, after.forgotten.at(-1), after.remembered < before.remembered]).toEqual([[b.keep_id], a.keep_id, true]);
    expect(s.sent.filter((r) => r.method === "DELETE" && r.path.startsWith("/v1/conversations/"))).toEqual([{ method: "DELETE", path: `/v1/conversations/${a.keep_id}`, body: null }]);
    await until(() => (s.app.sweep(), !s.app.store.db.query("SELECT 1 FROM forgotten").get()));
    // The other goes on as ever.
    await s.ask("POST", `/api/chats/${b.id}/messages`, { text: "More", parentId: s.app.store.messagesOf(b.id).at(-1)!.id });
    await until(() => s.app.store.messagesOf(b.id).length === 4 && s.app.store.messagesOf(b.id).every((m) => m.status === "done"));
    await s.stop();
  }, 30_000);

  test("requests with an API key have a name too, a new one every hour, and the node forgets each a day later", async () => {
    const s = site(able);
    await until(() => s.app.nodes.models().length > 0);
    const key = async (name: string) => (await s.ask("POST", "/api/keys", { name })) as { key: { id: string }; secret: string };
    const [pi, other] = [await key("pi"), await key("other")];
    /** Asks as a program does, and says under which name that went to the node. */
    const as = async (k: { secret: string }) => {
      const at = s.sent.length;
      const r = await s.program(k.secret);
      expect(r).toBe(200);
      // (Twice when the node had forgotten how it begins: then it's sent whole.)
      const names = [...new Set(s.sent.slice(at).filter((x) => x.body?.messages).map((x) => x.body!.keep?.id))];
      expect(names).toEqual([expect.stringMatching(/^[0-9a-f]{32}$/)]);
      return names[0] as string;
    };
    const past = (hours: number) => s.app.store.db.query("UPDATE key_names SET since = since - ?1, used_at = used_at - ?1").run(hours * 3600_000);
    const left = () => s.app.store.db.query<{ k: string }, []>("SELECT keep_id AS k FROM key_names ORDER BY since, rowid").all().map((r) => r.k);
    const first = await as(pi);
    expect(await as(pi)).toBe(first);
    const theirs = await as(other);
    expect(theirs).not.toBe(first);
    for (const r of s.sent) expect(JSON.stringify(r)).not.toContain(pi.key.id);

    past(1);
    const second = await as(pi);
    expect(second).not.toBe(first);
    s.app.sweep();
    expect([left(), s.notes()]).toEqual([[first, theirs, second], []]);
    past(22); // the first two: 23 hours, the last: 22
    s.app.sweep();
    expect([left(), s.notes().sort()]).toEqual([[second], [first, theirs].sort()]);
    s.later();
    await until(() => s.notes().length === 0);
    const now = await s.mock();
    expect([now.kept.includes(second), now.kept.includes(first), now.kept.includes(theirs)]).toEqual([true, false, false]);
    expect(now.forgotten.slice(-2).sort()).toEqual([first, theirs].sort());

    // With its key it goes at once; and it's a new name after a day away.
    const third = await as(pi);
    expect([first, second]).not.toContain(third);
    await s.ask("DELETE", `/api/keys/${pi.key.id}`);
    expect([left(), s.notes().sort()]).toEqual([[], [second, third].sort()]);
    s.later();
    await until(() => s.notes().length === 0);
    expect((await s.mock()).kept).not.toContain(third);
    // And with the account.
    await as(other);
    s.app.store.db.exec("DELETE FROM users");
    expect([left(), s.notes().length]).toEqual([[], 1]);
    await s.stop();
  }, 30_000);

  test("deleted while the reply is written: nothing of it goes there after the word to forget it", async () => {
    const s = site(able);
    const { chat: c } = await s.ask("POST", "/api/chats");
    const keep = s.app.store.chatOfAnyone(c.id)!.keep_id;
    await s.ask("POST", `/api/chats/${c.id}/messages`, { text: "/slow" });
    await until(() => s.sent.some((r) => r.body?.keep?.id === keep));
    await s.ask("DELETE", `/api/chats/${c.id}`);
    s.later();
    await until(() => s.notes().length === 0);
    await Bun.sleep(300);
    const at = s.sent.findIndex((r) => r.path === `/v1/conversations/${keep}`);
    expect(at).toBeGreaterThan(0);
    expect(s.sent.slice(at + 1).filter((r) => r.method === "POST")).toEqual([]);
    expect((await s.mock()).kept).not.toContain(keep);
    expect(s.app.store.db.query("SELECT outcome FROM usage ORDER BY id DESC LIMIT 1").get()).toEqual({ outcome: "stopped" });
    await s.stop();
  }, 30_000);

  test("a branched chat has an id of its own, and the page never hears of either", async () => {
    const s = site(able);
    const a = await s.chat();
    const { chat: copy } = await s.ask("POST", `/api/chats/${a.id}/branch`, { messageId: s.app.store.messagesOf(a.id).at(-1)!.id });
    expect(s.app.store.chatOfAnyone(copy.id)!.keep_id).toMatch(/^[0-9a-f]{32}$/);
    expect(s.app.store.chatOfAnyone(copy.id)!.keep_id).not.toBe(a.keep_id);
    // Nor does the page get to know it.
    expect(JSON.stringify([await s.ask("GET", "/api/chats"), await s.ask("GET", `/api/chats/${a.id}`)])).not.toContain(a.keep_id);
    await s.stop();
  }, 30_000);

  test("an older node: it's sent the ids all the same, and isn't told, but nothing is lost until it can", async () => {
    const s = site(old);
    const c = await s.chat();
    expect(s.sent.filter((r) => r.body?.messages).map((r) => r.body!.keep)).toEqual(Array(2).fill({ id: c.keep_id }));
    await s.ask("DELETE", `/api/chats/${c.id}`);
    s.later();
    await Bun.sleep(200);
    expect(s.notes()).toEqual([c.keep_id]);
    expect([s.sent.filter((r) => r.path.startsWith("/v1/conversations")), said()]).toEqual([[], []]);
    await s.stop();
  }, 30_000);

  test("only so many wait for one that never can: the newest", () => {
    const d = data();
    d.store.db.exec("INSERT INTO nodes (id, name, address, place, key_inference, created_at) VALUES ('n1', '', 'http://a', 'a', 'k', 1), ('n2', '', 'http://b', 'b', 'k', 1)");
    const chats = Array.from({ length: 6 }, () => d.store.createChat(d.user.id, false, 0));
    for (const c of chats) d.store.deleteChat(c.id);
    const never = { id: "n1", name: "n1", canForget: false, forget: () => Promise.reject(new Error("no")) };
    new Forgotten(d.store.db, null, () => [never], undefined, 4).sweep();
    const of = (n: string) => d.store.db.query<{ keep_id: string }, [string]>("SELECT keep_id FROM forgotten_nodes WHERE node_id = ? ORDER BY rowid").all(n).map((r) => r.keep_id);
    expect(of("n1")).toEqual(chats.slice(2).map((c) => c.keep_id));
    expect(of("n2")).toHaveLength(6); // one that isn't there now is waited for
    d.store.close();
  });

  test("the node starts again: what was deleted before, meanwhile and right after is forgotten, and no request goes without its id", async () => {
    const s = site(quick);
    const [a, b, c] = [await s.chat(), await s.chat(), await s.chat()];
    s.app.store.deleteChat(a.id);
    await s.mock({ restart: true });
    s.later(); // it still seems to be ready: 503
    s.app.store.deleteChat(b.id);
    await until(() => s.app.nodes.all()[0]!.engine === "starting");
    s.later();
    await Bun.sleep(150);
    expect(s.notes().sort()).toEqual([a.keep_id, b.keep_id].sort());
    expect((await s.mock()).forgotten).toEqual([]);
    // The first request after it, when the server may not know yet that the node can forget.
    await until(() => s.app.nodes.all()[0]!.engine === "ready");
    const d = await s.chat("After it");
    expect(s.sent.filter((r) => r.body?.messages && !r.body.keep)).toEqual([]);
    expect((await s.mock()).kept).toContain(d.keep_id);
    s.app.store.deleteChat(c.id);
    await until(() => (s.later(), s.notes().length === 0));
    expect((await s.mock()).forgotten.sort()).toEqual([a.keep_id, b.keep_id, c.keep_id].sort());
    expect(said()).toEqual([]); // that is how it goes, not a trouble
    await s.stop();
  }, 30_000);

  test("any answer but 204 is no; one conversation that can't go yet doesn't hold up the others", async () => {
    const s = site(able);
    const [a, b] = [await s.chat(), await s.chat()];
    await s.mock({ refuseForget: ["not_forgotten", a.keep_id] });
    s.app.store.deleteChat(a.id);
    s.app.store.deleteChat(b.id);
    s.later();
    await until(() => s.notes().length === 1);
    expect(s.notes()).toEqual([a.keep_id]);
    await until(() => said().length === 1);
    expect(said()[0]).toContain("hasn't forgotten all of them yet: mock: not_forgotten");
    await s.mock({ refuseForget: ["forget_unsupported"] });
    s.later();
    await Bun.sleep(150);
    expect(s.notes()).toEqual([a.keep_id]);
    await s.mock({ refuseForget: null });
    await until(() => (s.later(), s.notes().length === 0));
    // A 200 isn't a 204.
    const node = s.app.nodes.all()[0]!;
    const link = node.link;
    node.link = new NodeLink(link.address, async () => Response.json({ ok: true }));
    await expect(node.forget("0".repeat(32))).rejects.toThrow("doesn't say that it's done");
    node.link = link;
    await s.stop();
  }, 30_000);

  test("a request of a conversation that the node has forgotten ends quietly: no other node, no trouble, no failure", async () => {
    const s = site(able);
    const dir = temp();
    writeFileSync(join(dir, "k"), KEY);
    const pool = s.app.nodes;
    await until(() => pool.all()[0]?.usable);
    const second = pool.add({ name: "second", address: old, keys: { inference: KEY }, web: false } as never);
    await until(() => second.usable);
    const outcomes = () => s.app.store.db.query<{ outcome: string; error: string | null }, []>("SELECT outcome, error FROM usage ORDER BY id DESC LIMIT 1").get();
    const tell = (keep: string) => fetch(`${able}/v1/conversations/${keep}`, { method: "DELETE", headers: { authorization: `Bearer ${KEY}` } });
    const ask = (keep: string, text: string) => pool.open({ chat: `c-${keep}`, keep, person: s.app.store.db.query<{ id: string }, []>("SELECT id FROM users").get()!.id, category: "chat" })
      .fetch("http://any/v1/chat/completions", { method: "POST", headers: {}, body: JSON.stringify({ model: "mock-nemochonk_mxfp4", messages: [{ role: "user", content: text }], stream: true }) });
    second.queue.write = () => {
      throw new Error("the other node was asked");
    };
    const first = pool.all()[0]!;
    const doubted = spyOn(first, "doubt");
    // The first one gets it, and from then on the second could have it as well.
    second.row.paused = true;
    const write = first.queue.write.bind(first.queue);
    first.queue.write = (...a) => {
      second.row.paused = false;
      return write(...a);
    };
    // While it's written.
    const running = "a".repeat(32);
    const res = await ask(running, "/slow");
    const reader = res.body!.getReader();
    let text = "";
    while (!text.includes('"content":"') || !/"(reasoning_)?content":"[^"]/.test(text)) text += new TextDecoder().decode((await reader.read()).value);
    expect(second.usable).toBe(true);
    expect((await tell(running)).status).toBe(204);
    for (let r = await reader.read(); !r.done; r = await reader.read()) text += new TextDecoder().decode(r.value);
    expect(text).toContain('"code":"conversation_deleted"');
    await until(() => outcomes()?.outcome !== "running");
    expect(outcomes()).toEqual({ outcome: "stopped", error: null });
    // And a late one.
    second.row.paused = true;
    const refused = await ask(running, "hello");
    expect([refused.status, ((await refused.json()) as Json).error.code]).toEqual([410, "conversation_deleted"]);
    await until(() => outcomes()?.outcome !== "running");
    expect(outcomes()).toEqual({ outcome: "stopped", error: null });
    expect(doubted).not.toHaveBeenCalled();
    expect([...out.mock.calls, ...err.mock.calls].map((c) => c.join(" ")).filter((l) => l.includes("didn't take"))).toEqual([]);
    expect(first.failures).toBe(0);
    await s.stop();
  }, 30_000);

  test("one that is off, or refuses, is told later; one that is taken out isn't waited for", async () => {
    const s = site(able);
    const [a, b] = [await s.chat(), await s.chat()];
    await s.mock({ refuseForget: ["engine_error"] });
    s.app.store.deleteChat(a.id);
    for (let i = 0; i < 3; i++) {
      s.later();
      await Bun.sleep(60);
    }
    expect(s.notes()).toEqual([a.keep_id]);
    expect(said()).toEqual([expect.stringContaining("hasn't forgotten all of them yet: mock: engine_error")]);
    await s.mock({ refuseForget: null });
    s.up = false;
    const node = s.app.store.db.query<{ id: string }, []>("SELECT id FROM nodes").get()!.id;
    s.app.store.deleteChat(b.id);
    await Bun.sleep(700); // it's noticed
    s.later();
    await Bun.sleep(600);
    expect(s.notes().sort()).toEqual([a.keep_id, b.keep_id].sort());
    s.up = true;
    await until(() => (s.later(), s.notes().length === 0));
    expect((await s.mock()).forgotten).toEqual(expect.arrayContaining([a.keep_id, b.keep_id]));
    expect(said()).toHaveLength(1);
    // Off for good.
    const c = await s.chat();
    s.up = false;
    await Bun.sleep(600);
    s.app.store.deleteChat(c.id);
    expect(s.notes()).toEqual([c.keep_id]);
    s.app.store.db.query("DELETE FROM nodes WHERE id = ?").run(node); // as when an admin takes it out
    s.app.sweep();
    expect(s.app.store.db.query("SELECT 1 FROM forgotten").get()).toBeNull();
    await s.stop();
  }, 30_000);
});
