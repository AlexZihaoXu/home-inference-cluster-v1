// Links to download a file of a chat (downloads/): the store with a clock of its own, and the routes with two people.

import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createApp, type App } from "../src/app.ts";
import { parseConfig } from "../src/config.ts";
import { DAY_MS } from "../src/downloads/store.ts";
import { makeLinkTool } from "../src/downloads/tool.ts";
import { Downloads } from "../src/downloads/store.ts";
import { Files } from "../src/files/state.ts";
import { type FileLog, FileSpace } from "../src/files/tools.ts";
import type { NodeClient } from "../src/llm.ts";
import { withoutToken } from "../src/shares/routes.ts";
import { uploadOf } from "../src/uploads/uploads.ts";
import { fetchAs } from "./helpers.ts";

const node = { refresh: async () => {}, status: () => ({ images: false }), pickEffort: () => "low", title: async () => null } as unknown as NodeClient;
let left: Array<() => unknown> = [];
afterEach(async () => {
  for (const f of left.reverse()) await f();
  left = [];
});

function start() {
  const dir = mkdtempSync(join(tmpdir(), "web-downloads-"));
  let now = 1_800_000_000_000;
  const app: App = createApp(parseConfig({ data_dir: join(dir, "d"), ui_dir: dir, web_tools: "off" }, () => "test-key-0123456789abcdef"), { node, now: () => now });
  left.push(() => rmSync(dir, { recursive: true, force: true }), () => app.shutdown());
  const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: (r, s) => app.fetch(r, s) });
  left.push(() => server.stop(true));
  return { app, base: `http://127.0.0.1:${server.port}`, server, dir, pass: (ms: number) => (now += ms), at: () => now };
}

/** A person's chat with a text and a workbook, and links to both. */
async function chatOf(s: ReturnType<typeof start>, as: typeof fetch) {
  const db = s.app.store;
  const { chat: { id } } = (await (await as(`${s.base}/api/chats`, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" })).json()) as any;
  const user = db.chatOfAnyone(id)!.user_id;
  const m = db.insertMessage({ chat_id: id, parent_id: null, role: "assistant", content: "", thinking: "", thinking_ms: null, status: "done", error: null, effort: null, usage: null });
  db.setCurrentLeaf(id, m.id);
  await Bun.write(join(s.dir, "d", "attachments", "abcdefgh12345678.bin"), "PK\x03\x04");
  db.insertAttachment({ id: `up-${id}`, user_id: user, chat_id: id, message_id: m.id, mime: "application/octet-stream", size: 4, file: "abcdefgh12345678.bin", created_at: 1, position: 0, name: "b.xlsx", info: JSON.stringify({ way: "binary", label: "Excel workbook" }), part: "made" });
  db.addFileRow(id, m.id, { path: "docs/<b>.html", op: "write", content: "<script>1</script>", versions: true, size: 18, lines: 1 });
  db.addFileRow(id, m.id, { path: "b.xlsx", op: "write", content: null, versions: true, blob_id: `up-${id}`, size: 4, lines: 0 });
  const links = new Downloads(db.db, s.at);
  const tool = () => makeLinkTool({ downloads: links, space: new FileSpace(new Files(db.fileRows(id), [m.id], db.attachmentsOf(id).map(uploadOf)), {} as FileLog), person: user, chat: id, address: "https://hic.example" });
  const link = async (path: string) => {
    const r = await tool().execute("1", { path } as never) as any;
    return { ...r, token: /^https:\/\/hic\.example\/d\/([A-Za-z0-9]{22})\n/.exec(r.content[0].text)?.[1] as string };
  };
  const act = (body: object) => as(`${s.base}/api/chats/${id}/files`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ messageId: m.id, ...body }) });
  return { id, user, link, act, rows: () => db.db.query<{ n: number }, []>("SELECT count(*) AS n FROM downloads").get()!.n };
}

describe("a link to download", () => {
  test("gives the file as a download to its owner, and nothing to anyone else", async () => {
    const s = start();
    const [me, other] = [fetchAs(s.app), fetchAs(s.app)];
    const c = await chatOf(s, me);
    const [page, book] = [await c.link("docs/<b>.html"), await c.link("b.xlsx")];
    expect((await c.link("out/b.xlsx")).token).toBe(book.token); // as Python saved it
    expect((await c.link("out/other.xlsx")).isError).toBe(true);
    expect(await (await me(`${s.base}/api/downloads/${book.token}`)).json()).toEqual({ name: "b.xlsx", size: 4, until: s.at() + DAY_MS });
    const r = await me(`${s.base}/api/downloads/${page.token}/file`);
    expect(await r.text()).toBe("<script>1</script>");
    const h = (n: string) => r.headers.get(n);
    expect([h("content-type"), h("content-disposition"), h("content-security-policy"), h("x-content-type-options"), h("cache-control"), h("x-robots-tag")]).toEqual(["application/octet-stream", `attachment; filename="_b_.html"; filename*=UTF-8''%3Cb%3E.html`, "default-src 'none'; sandbox", "nosniff", "no-store", "noindex, nofollow, noarchive"]);
    expect(await (await me(`${s.base}/api/downloads/${book.token}/file`)).text()).toBe("PK\x03\x04");
    // Another account, a link that never was, and one that isn't signed in.
    const none = await (await me(`${s.base}/api/downloads/${"x".repeat(22)}`)).text();
    for (const path of ["", "/file"]) {
      const no = await other(`${s.base}/api/downloads/${book.token}${path}`);
      expect([no.status, await no.text()]).toEqual([404, none]);
      expect((await fetch(`${s.base}/api/downloads/${book.token}${path}`)).status).toBe(401);
    }
    expect((await me(`${s.base}/api/downloads/${book.token}'`)).status).toBe(404);
  });

  test("ends after 24 hours; asked for again it's the same one, with a new day", async () => {
    const s = start();
    const me = fetchAs(s.app);
    const c = await chatOf(s, me);
    const a = await c.link("b.xlsx");
    s.pass(DAY_MS - 1000);
    expect((await me(`${s.base}/api/downloads/${a.token}`)).status).toBe(200);
    expect((await c.link("b.xlsx")).token).toBe(a.token);
    s.pass(DAY_MS - 1);
    expect((await me(`${s.base}/api/downloads/${a.token}/file`)).status).toBe(200);
    s.pass(1);
    expect((await me(`${s.base}/api/downloads/${a.token}/file`)).status).toBe(404);
    expect(c.rows()).toBe(0);
  });

  test("goes with the file, its folder, the chat and the account; a new name doesn't end it", async () => {
    const s = start();
    const me = fetchAs(s.app);
    const c = await chatOf(s, me);
    const [page, book] = [await c.link("docs/<b>.html"), await c.link("b.xlsx")];
    expect((await c.link("out/b.xlsx")).token).toBe(book.token); // as Python saved it
    expect((await c.link("out/other.xlsx")).isError).toBe(true);
    expect((await c.act({ action: "move", path: "b.xlsx", to: "c.xlsx" })).status).toBe(200);
    expect(await (await me(`${s.base}/api/downloads/${book.token}`)).json()).toMatchObject({ name: "c.xlsx" });
    expect((await c.act({ action: "remove", path: "docs" })).status).toBe(200);
    expect((await me(`${s.base}/api/downloads/${page.token}`)).status).toBe(404);
    expect(c.rows()).toBe(1);
    await me(`${s.base}/api/chats/${c.id}`, { method: "DELETE" });
    expect(c.rows()).toBe(0);
    const d = await chatOf(s, me);
    await d.link("b.xlsx");
    s.app.store.db.query("DELETE FROM users WHERE id = ?").run(d.user);
    expect(d.rows()).toBe(0);
  });

  test("of a file that isn't there: a word for the model; the token stays out of the log", async () => {
    const s = start();
    const c = await chatOf(s, fetchAs(s.app));
    const r = await c.link("nope.pdf");
    expect([r.isError, r.content[0].text, r.details.view]).toEqual([true, "File not found: nope.pdf. Files in this chat: b.xlsx, docs/<b>.html.", { kind: "file", op: "link", path: "nope.pdf", error: "File not found: nope.pdf. Files in this chat: b.xlsx, docs/<b>.html." }]);
    expect([withoutToken("/d/abc"), withoutToken("/api/downloads/abc/file"), withoutToken("/docs/abc")]).toEqual(["/d/…", "/api/downloads/…/file", "/docs/abc"]);
  });
});
