// The backup command (backup.ts): what is in a copy and what isn't, that it can be put back, and which copies stay.

import { Database } from "bun:sqlite";
import { afterEach, beforeEach, expect, type Mock, spyOn, test } from "bun:test";
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";
import { backup, toKeep } from "../src/backup.ts";
import { newId, Store } from "../src/db.ts";
import { addUser } from "./helpers.ts";

const dirs: string[] = [];
let out: Mock<typeof console.log>;
let err: Mock<typeof console.error>;
beforeEach(() => {
  out = spyOn(console, "log").mockImplementation(() => {});
  err = spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  out.mockRestore();
  err.mockRestore();
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});
const temp = () => (dirs.push(mkdtempSync(join(tmpdir(), "web-backup-"))), dirs.at(-1)!);
const said = () => [...out.mock.calls, ...err.mock.calls].map((c) => c.join(" "));

function app() {
  const data = temp();
  mkdirSync(join(data, "attachments"));
  writeFileSync(join(data, "server.key"), "the-secret-server-key");
  mkdirSync(join(data, "photos"));
  writeFileSync(join(data, "photos/x-0"), "a photo");
  const store = new Store(join(data, "web.sqlite"));
  const user = addUser(store);
  /** A chat with a message and an image. */
  const chat = (text: string, incognito = false) => {
    const c = store.createChat(user.id, incognito, 600);
    const m = store.insertMessage({ chat_id: c.id, parent_id: null, role: "user", content: text, thinking: "", thinking_ms: null, status: "done", error: null, effort: null, usage: null });
    return { id: c.id, file: image(c.id, m.id) };
  };
  const image = (chat_id: string | null, message_id: string | null) => {
    const id = newId();
    const file = `${id}.png`;
    writeFileSync(join(data, "attachments", file), `image ${file}`);
    store.insertAttachment({ id, user_id: user.id, chat_id, message_id, mime: "image/png", size: `image ${file}`.length, file, created_at: Date.now(), position: 0 });
    return file;
  };
  return { data, store, user, chat, image };
}
const copies = (folder: string) => readdirSync(folder).filter((f) => f.endsWith(".gz")).sort();
const unpack = (folder: string, name = copies(folder).at(-1)!) => gunzipSync(readFileSync(join(folder, name)));

test("next to the running app: whole, private, without incognito chats, the photos or the key", async () => {
  const a = app();
  const folder = temp();
  const kept = a.chat("words to keep");
  const secret = a.chat("whispered in private", true);
  const unsent = a.image(null, null);
  a.store.db.query("INSERT INTO runs (id, chat_id, message_id, status, started_at) SELECT 'r1', chat_id, id, 'done', 0 FROM messages WHERE chat_id = ?").run(secret.id);
  a.store.saveRunEvents("r1", [{ seq: 1, seq_to: 1, type: "text", data: "whispered in private" }], 1);
  a.store.db.query("INSERT INTO downloads (id, token, user_id, chat_id, path, upload_id, expires_at) SELECT 'd1', 'only-for-a-day', user_id, chat_id, 'a.pdf', id, ?1 FROM attachments WHERE file = ?2").run(Date.now() + 1e6, kept.file);
  // The app goes on writing meanwhile.
  let n = 0;
  const writing = setInterval(() => a.store.setTitle(kept.id, `title ${n++}`), 1);
  expect(await backup(a.data, [folder], new Date("2026-12-23T09:17:00Z"))).toBe(0);
  clearInterval(writing);

  expect(readdirSync(folder).sort()).toEqual([".lock", "attachments", "db-2026-12-23T091700Z.images", "db-2026-12-23T091700Z.sqlite.gz"]);
  expect(readdirSync(join(folder, "attachments"))).toEqual([kept.file]);
  for (const f of ["db-2026-12-23T091700Z.images", "db-2026-12-23T091700Z.sqlite.gz", `attachments/${kept.file}`]) expect([f, statSync(join(folder, f)).mode & 0o777]).toEqual([f, 0o600]);
  const bytes = unpack(folder);
  expect(bytes.includes("words to keep")).toBe(true);
  for (const s of ["whispered in private", secret.id, secret.file, unsent, "the-secret-server-key", "only-for-a-day"]) expect([s, bytes.includes(s)]).toEqual([s, false]);
  expect(said()).toEqual([expect.stringMatching(/^backup: done: db-2026-12-23T091700Z\.sqlite\.gz \(0\.\d MiB\), 1 new of 1 images; 1 copies kept$/)]);
  // The app's own data is as it was.
  expect(a.store.messagesOf(secret.id)).toHaveLength(1);
  a.store.close();
});

test("put back, it's the app as it was, images too", async () => {
  const a = app();
  const folder = temp();
  const [one, two] = [a.chat("first"), a.chat("second")];
  expect(await backup(a.data, [folder])).toBe(0);
  a.store.deleteChat(one.id);
  a.store.close();

  const data = temp();
  writeFileSync(join(data, "web.sqlite"), unpack(folder));
  cpSync(join(folder, "attachments"), join(data, "attachments"), { recursive: true });
  const store = new Store(join(data, "web.sqlite"));
  expect(store.listChats(a.user.id).map((c) => c.id).sort()).toEqual([one.id, two.id].sort());
  for (const c of [one, two]) {
    const [img] = store.attachmentsOf(c.id);
    expect(readFileSync(join(data, "attachments", img!.file), "utf8")).toBe(`image ${c.file}`);
  }
  store.close();
});

test("the next day: only new images are copied; deleted ones go once no copy has them", async () => {
  const a = app();
  const folder = temp();
  const [one, two] = [a.chat("first"), a.chat("second")];
  const day = (n: number) => new Date(Date.UTC(2026, 0, n, 9, 17));
  expect(await backup(a.data, [folder], day(1))).toBe(0);
  const old = new Date(2020, 0, 1);
  utimesSync(join(folder, "attachments", one.file), old, old);
  a.store.deleteChat(two.id);
  rmSync(join(a.data, "attachments", two.file));
  const three = a.chat("third");
  expect(await backup(a.data, [folder], day(2))).toBe(0);
  expect(said().at(-1)).toContain("1 new of 2 images; 2 copies kept");
  expect(statSync(join(folder, "attachments", one.file)).mtimeMs).toBe(old.getTime());
  expect(readdirSync(join(folder, "attachments")).sort()).toEqual([one.file, two.file, three.file].sort());
  for (let n = 3; n <= 40; n++) expect(await backup(a.data, [folder], day(n))).toBe(0);
  expect(readdirSync(join(folder, "attachments")).sort()).toEqual([one.file, three.file].sort());
  // 2026-02-09 was a Monday: seven days (one of them the Sunday before), and the last ones of the two weeks before that.
  expect(copies(folder)).toEqual(["01-25", "02-01", ...["03", "04", "05", "06", "07", "08", "09"].map((d) => `02-${d}`)].map((d) => `db-2026-${d}T091700Z.sqlite.gz`));
  expect(readdirSync(folder).filter((f) => f.endsWith(".images"))).toHaveLength(copies(folder).length);
  a.store.close();
}, 20_000);

test("which copies stay: the newest of a day, however many; days without one don't count", () => {
  const at = (s: string) => `db-${s}Z.sqlite.gz`;
  expect([...toKeep([at("2026-12-23T091700"), at("2026-12-23T200000"), at("2026-12-23T000001")])]).toEqual([at("2026-12-23T200000")]);
  const sparse = Array.from({ length: 12 }, (_, i) => at(`2026-${String(i + 1).padStart(2, "0")}-15T091700`));
  expect([...toKeep(sparse)].sort()).toEqual(sparse.slice(-7));
});

test("other files in the folder are never touched, and what a broken run left goes", async () => {
  const a = app();
  const folder = temp();
  mkdirSync(join(folder, "attachments"));
  const mine = ["notes.txt", "db-2020-01-01T000000Z.sqlite", "db-2020-01-01.sqlite.gz", "xdb-2020-01-01T000000Z.sqlite.gz", "attachments/readme.md"];
  for (const f of mine) writeFileSync(join(folder, f), "mine");
  for (const f of [".part-0a1b", ".part-0a1b-journal", "attachments/.part-0a1b", ".part-0a1c"]) writeFileSync(join(folder, f), "half");
  expect(await backup(a.data, [folder])).toBe(0);
  for (let i = 1; i < 10; i++) expect(await backup(a.data, [folder], new Date(Date.now() + i * 86_400_000))).toBe(0);
  for (const f of mine) expect([f, existsSync(join(folder, f))]).toEqual([f, true]);
  for (const f of [".part-0a1b", ".part-0a1b-journal", "attachments/.part-0a1b", ".part-0a1c"]) expect([f, existsSync(join(folder, f))]).toEqual([f, false]);
  a.store.close();
});

test("when it fails: one line, not 0, and the old copies stay", async () => {
  const a = app();
  const folder = temp();
  a.chat("first");
  for (let n = 1; n <= 7; n++) expect(await backup(a.data, [folder], new Date(Date.UTC(2026, 0, n)))).toBe(0);
  const before = copies(folder);
  const fails = async (args: string[], what: RegExp, data = a.data) => {
    err.mockClear();
    expect(await backup(data, args, new Date(Date.UTC(2026, 0, 20)))).not.toBe(0);
    expect(err.mock.calls).toHaveLength(1);
    expect(err.mock.calls[0]![0]).toMatch(what);
    expect(err.mock.calls[0]![0]).not.toContain("\n");
  };
  await fails([], /give the folder/);
  await fails([join(folder, "none")], /FAILED: there is no folder/);
  await fails([join(a.data, "attachments")], /outside the data folder/);
  await fails([folder], /there is no database/, temp());
  // An image that can't be read (root reads everything: then a folder in its place).
  const c = a.chat("second");
  rmSync(join(a.data, "attachments", c.file));
  mkdirSync(join(a.data, "attachments", c.file));
  await fails([folder], /FAILED: /);
  expect(copies(folder)).toEqual([...before, "db-2026-01-20T000000Z.sqlite.gz"]);
  rmSync(join(folder, "db-2026-01-20T000000Z.sqlite.gz"));
  // A damaged database.
  a.store.close();
  const bad = temp();
  const bytes = readFileSync(join(a.data, "web.sqlite"));
  bytes.fill(0x5a, 4096 * 3, 4096 * 9);
  writeFileSync(join(bad, "web.sqlite"), bytes);
  await fails([folder], /FAILED: /, bad);
  expect(copies(folder)).toEqual(before);
  expect(readdirSync(folder).filter((f) => f.startsWith(".part"))).toEqual([]);
  chmodSync(folder, 0o700);
});

test("the copy opens with nothing next to it", async () => {
  const a = app();
  const folder = temp();
  expect(await backup(a.data, [folder])).toBe(0);
  const file = join(temp(), "x.sqlite");
  writeFileSync(file, unpack(folder));
  const db = new Database(file, { readonly: true });
  expect(db.query<{ journal_mode: string }, []>("PRAGMA journal_mode").get()!.journal_mode).toBe("delete");
  db.close();
  a.store.close();
});
