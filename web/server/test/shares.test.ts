// Shared files (INF-6): who can open a link and who can't, turning it off, and what goes with what.

import { Database } from "bun:sqlite";
import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AccountRole, UserRow } from "../src/accounts/store.ts";
import { type App, createApp } from "../src/app.ts";
import { parseConfig } from "../src/config.ts";
import { migrate, MIGRATIONS } from "../src/db.ts";
import type { NodeClient } from "../src/llm.ts";
import { Artifacts } from "../src/artifacts/store.ts";
import { RateLimit } from "../src/shares/limit.ts";
import { isLink, withoutToken } from "../src/shares/routes.ts";
import { addUser } from "./helpers.ts";

const EVIL = `<script>fetch("/api/chats")</script><h1>Hi</h1>`;
const open: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const stop of open.splice(0)) await stop();
});

type Got = { status: number; headers: Headers; body: any; text: string };
/** Someone with their session (or a visitor without one). */
class Client {
  constructor(readonly base: string, readonly cookie: string, readonly user: UserRow | null) {}
  async ask(method: string, path: string, body?: unknown): Promise<Got> {
    const r = await fetch(this.base + path, { method, headers: { ...(this.cookie && { cookie: this.cookie }), ...(body !== undefined && { "content-type": "application/json" }) }, body: body === undefined ? undefined : JSON.stringify(body) });
    const text = await r.text();
    let json: unknown = null;
    try {
      json = JSON.parse(text);
    } catch {
      // a download, or the page
    }
    return { status: r.status, headers: r.headers, body: json, text };
  }
  get = (path: string) => this.ask("GET", path);
}

function site() {
  const dir = mkdtempSync(join(tmpdir(), "web-shares-"));
  writeFileSync(join(dir, "index.html"), "<title>page</title>");
  const time = { clock: 1000 };
  const node = { refresh: async () => {}, status: () => ({}) } as unknown as NodeClient;
  const app: App = createApp(
    parseConfig({ node: { url: "http://127.0.0.1:1", key_file: "k" }, data_dir: dir, ui_dir: dir, web_tools: "off" }, () => "test-key-0123456789"),
    { node, clock: () => time.clock },
  );
  const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: (r, s) => app.fetch(r, s) });
  const base = `http://127.0.0.1:${server.port}`;
  open.push(async () => {
    server.stop(true);
    await app.shutdown();
    rmSync(dir, { recursive: true, force: true });
  });
  const person = (name: string, role: AccountRole = "user") => {
    const user = addUser(app.store, name, role);
    return new Client(base, `chat-session=${app.accounts.startSession(user.id)}`, user);
  };
  const visitor = new Client(base, "", null);
  /** A chat with one reply that made a file. */
  const chat = (who: Client, o: { path?: string; content?: string; incognito?: boolean; title?: string | null } = {}) => {
    const { store } = app;
    const c = store.createChat(who.user!.id, o.incognito === true, 600);
    const add = (role: "user" | "assistant", parent_id: string | null) => {
      const m = store.insertMessage({ chat_id: c.id, parent_id, role, content: "private words", thinking: "", thinking_ms: null, status: "done", error: null, effort: null, usage: null });
      store.setCurrentLeaf(c.id, m.id);
      return m.id;
    };
    const reply = add("assistant", add("user", null));
    const write = (content: string, message = reply, path = o.path ?? "docs/page.html", title: string | null = o.title ?? null) =>
      store.addFileRow(c.id, message, { path, op: "write", content, size: content.length, lines: 1, versions: true, title, ref: null }).id;
    return { id: c.id, reply, file: write(o.content ?? EVIL), write, next: () => add("assistant", add("user", store.getChat(c.id, who.user!.id)!.current_leaf_id)) };
  };
  const share = async (who: Client, c: { id: string; file: string }, access: "people" | "anyone") => {
    const r = await who.ask("POST", `/api/chats/${c.id}/shares`, { file: c.file, access });
    expect(r.status).toBe(201);
    return r.body.share as { id: string; token: string; people: Array<{ id: string; email: string }>; file: string };
  };
  const count = (table: string) => app.store.db.query<{ n: number }, []>(`SELECT COUNT(*) AS n FROM ${table}`).get()!.n;
  return { app, base, time, person, visitor, chat, share, count };
}
const at = (s: { token: string }) => `/api/shared/${s.token}`;

/** A refused link says the same, whatever the reason. */
async function closed(who: Client, s: { token: string }) {
  const [got, never] = [await who.get(at(s)), await who.get(`/api/shared/${"A".repeat(32)}`)];
  expect([got.status, got.text]).toEqual([404, never.text]);
  expect([...got.headers].filter(([k]) => k !== "date")).toEqual([...never.headers].filter(([k]) => k !== "date"));
  expect((await who.get(`${at(s)}/download`)).text).toBe(never.text);
}
async function opens(who: Client, s: { token: string }, content = EVIL) {
  const r = await who.get(at(s));
  expect([r.status, r.body?.content]).toEqual([200, content]);
}

describe("who can open a link", () => {
  test("anyone: without signing in, and only the file is in the answer", async () => {
    const s = site();
    const ada = s.person("Ada");
    const c = s.chat(ada, { title: "My page" });
    const link = await s.share(ada, c, "anyone");
    const r = await s.visitor.get(at(link));
    expect(r.body).toEqual({ name: "page.html", title: "My page", content: EVIL }); // not even its folder
    for (const who of [ada, s.person("Bo")]) await opens(who, link);
  });

  test("chosen people: them and the owner, nobody else", async () => {
    const s = site();
    const [ada, bo, cleo, admin] = [s.person("Ada"), s.person("Bo"), s.person("Cleo"), s.person("Root", "admin")];
    const link = await s.share(ada, s.chat(ada), "people");
    for (const who of [bo, cleo, admin, s.visitor]) await closed(who, link);
    await opens(ada, link);
    const r = await ada.ask("POST", `/api/shares/${link.id}/people`, { email: ` ${bo.user!.email!.toUpperCase()} ` });
    expect(r.body.share.people).toHaveLength(1);
    await opens(bo, link);
    for (const who of [cleo, admin, s.visitor]) await closed(who, link);
    // Off the list: at once.
    await ada.ask("DELETE", `/api/shares/${link.id}/people/${r.body.share.people[0].id}`);
    await closed(bo, link);
  });

  test("for 24 hours: then it's as if it had been turned off, also for the owner", async () => {
    const s = site();
    const ada = s.person("Ada");
    const [c, other] = [s.chat(ada), s.chat(ada)];
    const [link, stays] = [await s.share(ada, c, "anyone"), await s.share(ada, other, "anyone")];
    const from = Date.now();
    const r = await ada.ask("PATCH", `/api/shares/${link.id}`, { hours: 24 });
    expect(r.body.share.until - from).toBeWithin(24 * 3600_000 - 1, 24 * 3600_000 + 5_000);
    for (const hours of [0, 1, "24", 1e9]) expect((await ada.ask("PATCH", `/api/shares/${link.id}`, { hours })).status).toBe(400);
    // Nobody else's to change, and it can be taken back.
    expect((await s.person("Bo").ask("PATCH", `/api/shares/${link.id}`, { hours: null })).status).toBe(404);
    expect((await ada.ask("PATCH", `/api/shares/${link.id}`, { hours: null })).body.share.until).toBe(null);
    await ada.ask("PATCH", `/api/shares/${link.id}`, { hours: 24 });
    await opens(s.visitor, link);
    s.app.store.db.query("UPDATE shares SET expires_at = ? WHERE id = ?").run(Date.now() - 1, link.id);
    for (const who of [s.visitor, ada]) await closed(who, link);
    expect(s.count("shares")).toBe(1);
    expect((await ada.get("/api/shares")).body.shares.map((x: { id: string }) => x.id)).toEqual([stays.id]);
    expect((await ada.get(`/api/chats/${c.id}/shares`)).body.shares).toEqual([]);
    // The file can be shared anew, with another link.
    expect((await s.share(ada, c, "anyone")).token).not.toBe(link.token);
  });

  test("the answer says whether the visitor is signed in, not whether the link exists", async () => {
    const s = site();
    const [ada, bo] = [s.person("Ada"), s.person("Bo")];
    const link = await s.share(ada, s.chat(ada), "people");
    expect((await s.visitor.get(at(link))).body).toEqual({ error: { message: "This isn't available" }, signedIn: false });
    expect((await bo.get(at(link))).body.signedIn).toBe(true);
    expect((await bo.get("/api/shared/none")).body.signedIn).toBe(true);
    // Still with a temporary password: like nobody.
    await ada.ask("POST", `/api/shares/${link.id}/people`, { email: bo.user!.email });
    s.app.store.db.query("UPDATE users SET must_change_password = 1 WHERE id = ?").run(bo.user!.id);
    expect((await bo.get(at(link))).body.signedIn).toBe(false);
  });

  test("whether an address has an account can't be found out", async () => {
    const s = site();
    const [ada, bo] = [s.person("Ada"), s.person("Bo")];
    const link = await s.share(ada, s.chat(ada), "people");
    const add = (email: unknown) => ada.ask("POST", `/api/shares/${link.id}/people`, { email });
    const [real, made] = [await add(bo.user!.email), await add("nobody@example.com")];
    expect([real.status, made.status]).toEqual([200, 200]);
    for (const p of made.body.share.people) expect(Object.keys(p).sort()).toEqual(["email", "id"]);
    expect((await add("NOBODY@example.com")).body.error).toEqual({ message: "Already on the list.", field: "email" });
    for (const bad of ["", "bo", 5, null, "a b@example.com"]) expect((await add(bad)).body.error.field).toBe("email");
    expect((await add(ada.user!.email)).body.error.message).toContain("That's you");
  });

  test("only the owner can make, see, change and end shares", async () => {
    const s = site();
    const [ada, bo, admin] = [s.person("Ada"), s.person("Bo"), s.person("Root", "admin")];
    const c = s.chat(ada);
    const link = await s.share(ada, c, "people");
    const { people } = (await ada.ask("POST", `/api/shares/${link.id}/people`, { email: bo.user!.email })).body.share;
    const tries: Array<[string, string, unknown?]> = [
      ["GET", `/api/chats/${c.id}/shares`], ["POST", `/api/chats/${c.id}/shares`, { file: c.file, access: "anyone" }], ["PATCH", `/api/shares/${link.id}`, { access: "anyone" }],
      ["POST", `/api/shares/${link.id}/people`, { email: "x@example.com" }], ["DELETE", `/api/shares/${link.id}/people/${people[0].id}`], ["DELETE", `/api/shares/${link.id}`],
    ];
    const before = JSON.stringify(s.app.store.db.query("SELECT * FROM shares, share_people").all());
    for (const [m, p, b] of tries) for (const [who, status] of [[bo, 404], [admin, 404], [s.visitor, 401]] as const) expect([m, p, (await who.ask(m, p, b)).status]).toEqual([m, p, status]);
    for (const who of [bo, admin]) expect((await who.get("/api/shares")).body.shares).toEqual([]);
    expect((await s.visitor.get("/api/shares")).status).toBe(401);
    // Bo's own share can't be pointed at Ada's file, nor a share of Bo's chat made with it.
    const mine = s.chat(bo);
    const own = await s.share(bo, mine, "people");
    expect((await bo.ask("PATCH", `/api/shares/${own.id}`, { file: c.file })).status).toBe(404);
    expect((await bo.ask("POST", `/api/chats/${mine.id}/shares`, { file: c.file, access: "anyone" })).status).toBe(404);
    await bo.ask("DELETE", `/api/shares/${own.id}`);
    expect(JSON.stringify(s.app.store.db.query("SELECT * FROM shares, share_people").all())).toBe(before);
  });
});

describe("what it shows", () => {
  test("the file as it was, until the owner updates it", async () => {
    const s = site();
    const ada = s.person("Ada");
    const c = s.chat(ada, { content: "one", title: "First" });
    const link = await s.share(ada, c, "anyone");
    const list = async () => (await ada.get(`/api/chats/${c.id}/shares`)).body.shares[0];
    expect(await list()).toMatchObject({ file: c.file, now: c.file });
    const two = c.write("two", c.next(), undefined, "Second");
    await opens(s.visitor, link, "one");
    expect(await list()).toMatchObject({ file: c.file, now: two, title: "First" });
    const r = await ada.ask("PATCH", `/api/shares/${link.id}`, { file: two });
    expect(r.body.share).toMatchObject({ token: link.token, file: two, title: "Second" });
    await opens(s.visitor, link, "two");
    // Back to the first version, with the title it had.
    expect((await ada.ask("PATCH", `/api/shares/${link.id}`, { file: c.file })).body.share.title).toBe("First");
    // Not another file of the chat.
    expect((await ada.ask("PATCH", `/api/shares/${link.id}`, { file: c.write("x", c.reply, "secret.txt") })).status).toBe(400);
    await opens(s.visitor, link, "one");
  });

  test("never as a page: JSON, or a download that no browser runs", async () => {
    const s = site();
    const ada = s.person("Ada");
    const link = await s.share(ada, s.chat(ada, { path: `a/Zoë's "plan" (1).html` }), "anyone");
    const j = await s.visitor.get(at(link));
    expect(j.headers.get("content-type")).toBe("application/json; charset=utf-8");
    const d = await s.visitor.get(`${at(link)}/download`);
    expect(d.text).toBe(EVIL);
    expect(d.headers.get("content-type")).toBe("application/octet-stream");
    expect(d.headers.get("content-disposition")).toBe(`attachment; filename="Zo__s__plan___1_.html"; filename*=UTF-8''Zo%C3%AB%27s%20%22plan%22%20%281%29.html`);
    expect(d.headers.get("content-security-policy")).toBe("default-src 'none'; sandbox");
    expect(d.headers.get("cross-origin-resource-policy")).toBe("same-origin");
    const page = await s.visitor.get(`/s/${link.token}`);
    expect(page.text).toBe("<title>page</title>"); // the app's own, the same for every link
    expect((await s.visitor.get(`/s/${"A".repeat(32)}`)).text).toBe(page.text);
    expect(page.headers.get("content-security-policy")).toContain("script-src 'self'");
    for (const r of [j, d, page, await s.visitor.get("/api/shared/none")]) {
      expect(r.headers.get("cache-control")).toBe("no-store");
      expect(r.headers.get("x-robots-tag")).toBe("noindex, nofollow, noarchive");
      expect(r.headers.get("referrer-policy")).toBe("no-referrer");
      expect(r.headers.get("x-content-type-options")).toBe("nosniff");
      expect(r.headers.get("x-frame-options")).toBe("DENY");
      expect(r.headers.get("access-control-allow-origin")).toBeNull();
      expect(r.headers.get("set-cookie")).toBeNull();
    }
    // Everything else stays as it was.
    expect((await s.visitor.get("/")).headers.get("x-robots-tag")).toBeNull();
    expect((await s.visitor.get("/")).headers.get("cache-control")).toBe("no-cache");
  });

  test("not from an incognito chat, not a deleted file, not twice", async () => {
    const s = site();
    const ada = s.person("Ada");
    const hidden = s.chat(ada, { incognito: true });
    expect((await ada.ask("POST", `/api/chats/${hidden.id}/shares`, { file: hidden.file, access: "people" })).status).toBe(409);
    const c = s.chat(ada);
    for (const body of [{ file: c.file }, { file: c.file, access: "everyone" }]) expect((await ada.ask("POST", `/api/chats/${c.id}/shares`, body)).status).toBe(400);
    for (const file of ["nothing", null, {}, hidden.file]) expect((await ada.ask("POST", `/api/chats/${c.id}/shares`, { file, access: "anyone" })).status).toBe(404);
    await s.share(ada, c, "people");
    expect((await ada.ask("POST", `/api/chats/${c.id}/shares`, { file: c.file, access: "anyone" })).status).toBe(409);
    expect(s.count("shares")).toBe(1);
  });
});

describe("turning off", () => {
  test("ends the link for good; sharing again makes a new one", async () => {
    const s = site();
    const [ada, bo] = [s.person("Ada"), s.person("Bo")];
    const c = s.chat(ada);
    const one = await s.share(ada, c, "anyone");
    await ada.ask("POST", `/api/shares/${one.id}/people`, { email: bo.user!.email });
    expect((await ada.ask("DELETE", `/api/shares/${one.id}`)).status).toBe(200);
    expect([s.count("shares"), s.count("share_people")]).toEqual([0, 0]);
    const two = await s.share(ada, c, "anyone");
    expect(two.token).not.toBe(one.token);
    expect(two.people).toEqual([]);
    for (const who of [ada, bo, s.visitor]) {
      await closed(who, one);
      await opens(who, two);
    }
    // From anyone to chosen people: visitors are out at once.
    await ada.ask("PATCH", `/api/shares/${two.id}`, { access: "people" });
    await closed(s.visitor, two);
    await closed(bo, two);
  });

  test("tokens: long, random, not made of ids", async () => {
    const s = site();
    const ada = s.person("Ada");
    const all = [];
    for (let i = 0; i < 20; i++) all.push(await s.share(ada, s.chat(ada), "anyone"));
    expect(new Set(all.map((x) => x.token)).size).toBe(20);
    for (const x of all) {
      expect(x.token).toMatch(/^[A-Za-z0-9]{32}$/); // 190 bits
      expect(x.token).not.toContain(x.id);
      for (const t of [x.token.slice(0, 31), x.token.toLowerCase(), x.id]) if (t !== x.token) expect((await s.visitor.get(`/api/shared/${t}`)).status).toBe(404);
    }
    for (const t of ["%", "_".repeat(32), `${all[0]!.token}%20`, `${all[0]!.token}/`]) expect((await s.visitor.get(`/api/shared/${t}`)).status).toBe(404);
  });

  test("the admin's setting closes all public links at once, not the others, and the owner's own view stays", async () => {
    const s = site();
    const [ada, bo, root] = [s.person("Ada"), s.person("Bo"), s.person("Root", "admin")];
    const [c, d] = [s.chat(ada), s.chat(ada)];
    const open = await s.share(ada, c, "anyone");
    const few = await s.share(ada, d, "people");
    await ada.ask("POST", `/api/shares/${few.id}/people`, { email: bo.user!.email });
    await ada.ask("POST", `/api/shares/${open.id}/people`, { email: bo.user!.email });
    const set = (publicLinks: unknown, who = root) => who.ask("PATCH", "/api/admin/settings", { publicLinks });
    expect((await set(0, bo)).status).toBe(403);
    for (const v of [2, -1, "0", true]) expect((await set(v)).status).toBe(400);
    expect((await set(0)).status).toBe(200);
    for (const who of [s.visitor, bo, root]) await closed(who, open);
    await opens(ada, open);
    await opens(bo, few);
    expect((await ada.get("/api/shares")).body.publicLinks).toBe(false);
    expect((await ada.ask("POST", `/api/chats/${s.chat(ada).id}/shares`, { file: c.file, access: "anyone" })).status).toBe(403);
    expect((await ada.ask("PATCH", `/api/shares/${few.id}`, { access: "anyone" })).status).toBe(403);
    await set(1);
    await opens(s.visitor, open);
  });

  test("with its file, and bringing the file back doesn't bring the link back", async () => {
    const s = site();
    const ada = s.person("Ada");
    const c = s.chat(ada);
    const other = await s.share(ada, { id: c.id, file: c.write("other", c.reply, "other.md") }, "anyone");
    const link = await s.share(ada, c, "anyone");
    const ask = s.app.store.addFileRow(c.id, c.reply, { path: "docs/page.html", op: "ask", content: null, size: 0, lines: 0, versions: null, ref: null }).id;
    await opens(s.visitor, link);
    const act = (action: string, id: string) => ada.ask("POST", `/api/chats/${c.id}/files`, { action, path: "docs/page.html", id, messageId: c.reply });
    expect((await act("delete", ask)).status).toBe(200);
    await closed(s.visitor, link);
    await closed(ada, link);
    await opens(s.visitor, other, "other");
    expect((await ada.ask("POST", `/api/chats/${c.id}/shares`, { file: c.file, access: "anyone" })).body.error.message).toContain("deleted");
    expect((await act("restore", c.file)).status).toBe(200);
    await closed(s.visitor, link);
  });

  test("with its chat", async () => {
    const s = site();
    const ada = s.person("Ada");
    const c = s.chat(ada);
    const link = await s.share(ada, c, "anyone");
    await ada.ask("POST", `/api/shares/${link.id}/people`, { email: "x@example.com" });
    await ada.ask("DELETE", `/api/chats/${c.id}`);
    await closed(s.visitor, link);
    expect([s.count("shares"), s.count("share_people")]).toEqual([0, 0]);
  });

  test("while the owner's account is disabled, and for a chosen person whose account is", async () => {
    const s = site();
    const [ada, bo, root] = [s.person("Ada"), s.person("Bo"), s.person("Root", "admin")];
    const open = await s.share(ada, s.chat(ada), "anyone");
    const few = await s.share(ada, s.chat(ada), "people");
    await ada.ask("POST", `/api/shares/${few.id}/people`, { email: bo.user!.email });
    await root.ask("PATCH", `/api/admin/people/${ada.user!.id}`, { disabled: true });
    for (const who of [s.visitor, bo]) for (const l of [open, few]) await closed(who, l);
    await root.ask("PATCH", `/api/admin/people/${ada.user!.id}`, { disabled: false });
    await opens(s.visitor, open);
    await opens(bo, few);
    await root.ask("PATCH", `/api/admin/people/${bo.user!.id}`, { disabled: true });
    await closed(bo, few);
  });

  test("removing an account leaves nothing: its shares, and its address on the lists of others", async () => {
    const s = site();
    const [ada, bo, root] = [s.person("Ada"), s.person("Bo"), s.person("Root", "admin")];
    const mine = await s.share(ada, s.chat(ada), "anyone");
    const bos = await s.share(bo, s.chat(bo), "people");
    for (const email of [ada.user!.email, "x@example.com"]) await bo.ask("POST", `/api/shares/${bos.id}/people`, { email });
    await opens(ada, bos);
    expect((await root.ask("DELETE", `/api/admin/people/${ada.user!.id}`)).status).toBe(200);
    await closed(s.visitor, mine);
    expect((await bo.get("/api/shares")).body.shares[0].people.map((p: { email: string }) => p.email)).toEqual(["x@example.com"]);
    const { db } = s.app.store;
    const tables = db.query<{ name: string }, []>("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'").all();
    const all = JSON.stringify(tables.map((t) => db.query(`SELECT * FROM "${t.name}"`).all()));
    for (const left of [ada.user!.id, ada.user!.email!, mine.token]) expect(all).not.toContain(left);
  });

  test("a copy of the chat (Branch) isn't shared", async () => {
    const s = site();
    const ada = s.person("Ada");
    const c = s.chat(ada);
    await s.share(ada, c, "anyone");
    const r = await ada.ask("POST", `/api/chats/${c.id}/branch`, { messageId: c.reply });
    expect((await ada.get(`/api/chats/${r.body.chat.id}/shares`)).body.shares).toEqual([]);
    expect(s.count("shares")).toBe(1);
  });
});

describe("limits", () => {
  test("one address can't keep the server busy; everyone else goes on", async () => {
    const s = site();
    const ada = s.person("Ada");
    const link = await s.share(ada, s.chat(ada), "anyone");
    const all = await Promise.all(Array.from({ length: 130 }, (_, i) => s.visitor.get(i % 2 ? at(link) : `/api/shared/none/download`)));
    expect(all.filter((r) => r.status === 429)).toHaveLength(10);
    const no = await s.visitor.get(at(link));
    expect([no.status, no.headers.get("retry-after"), no.headers.get("cache-control")]).toEqual([429, "1", "no-store"]);
    expect((await ada.get("/api/shares")).status).toBe(200); // the owner can still turn it off
    s.time.clock += 1000;
    expect((await s.visitor.get(at(link))).status).toBe(200);
  });

  test("the count itself", () => {
    let now = 0;
    const l = new RateLimit(3, 0.5, () => now);
    expect([1, 2, 3, 4].map(() => l.take("a"))).toEqual([0, 0, 0, 2]);
    expect(l.take("b")).toBe(0);
    now = 1000;
    expect(l.take("a")).toBe(1);
    now = 2000;
    expect([l.take("a"), l.take("a")]).toEqual([0, 2]);
    now = 1e9; // never more than at the start
    expect([1, 2, 3, 4].map(() => l.take("a"))).toEqual([0, 0, 0, 2]);
  });
});

test("no token goes into the log, also when something breaks", async () => {
  expect(withoutToken("/api/shared/abc/download")).toBe("/api/shared/…/download");
  expect(withoutToken("/s/abc")).toBe("/s/…");
  expect(withoutToken("/api/shares/abc")).toBe("/api/shares/abc"); // an id: useless to others
  expect([isLink("/s/"), isLink("/settings/shared"), isLink("/api/shares")]).toEqual([true, false, false]);
  const lines: string[] = [];
  const spies = (["log", "warn", "error"] as const).map((k) => spyOn(console, k).mockImplementation((...x) => void lines.push(x.join(" "))));
  const s = site();
  const ada = s.person("Ada");
  const link = await s.share(ada, s.chat(ada), "anyone");
  await opens(s.visitor, link);
  s.app.store.db.exec("DROP TABLE share_people; DROP TABLE shares");
  for (const p of [at(link), `${at(link)}/download`]) expect((await s.visitor.get(p)).status).toBe(500);
  spies.forEach((x) => x.mockRestore());
  const all = lines.join("\n");
  expect(all).toContain("request failed: GET /api/shared/…/download");
  expect(all).not.toContain(link.token);
});

test("migration 15 works on a database without 13 and 14 as well", () => {
  const old = new Database(":memory:", { strict: true });
  migrate(old, 12);
  MIGRATIONS[14]!(old);
  const full = new Database(":memory:", { strict: true });
  migrate(full, 23); // 24 makes the table anew
  const sql = (db: Database) => db.query("SELECT name, sql FROM sqlite_master WHERE name LIKE 'share%' ORDER BY name").all();
  expect(sql(old)).toEqual(sql(full));
  expect(sql(old).length).toBeGreaterThan(4);
  MIGRATIONS[14]!(old); // again: nothing happens
});

describe("artifacts", () => {
  /** Someone's artifact with `n` versions: "1", "2" and so on. */
  const artifact = async (s: ReturnType<typeof site>, who: Client, n = 1, name = "plan.md") => {
    const secret = (await who.ask("POST", "/api/keys", { name: `Private laptop ${s.count("api_keys")}` })).body.secret as string;
    const v1 = async (path: string, body: object) => (await fetch(`${s.base}/v1/artifacts${path}`, { method: "POST", headers: { authorization: `Bearer ${secret}`, "content-type": "application/json" }, body: JSON.stringify(body) })).json() as Promise<any>;
    const session = { id: "secret-session", name: "Secret session", folder: "~/secret", device: { id: "d1", name: "Secret computer" } };
    const { id } = await v1("", { name, content: "1", title: "My plan", note: "secret note", session });
    let version = 1;
    const update = async (content = String(version + 1), more: object = {}) => {
      const r = await v1(`/${id}`, { content, base_version: version, note: "secret note", session, ...more });
      version = r.version;
      return version;
    };
    while (version < n) await update();
    return { id: id as string, update };
  };
  const shareIt = async (who: Client, id: string, access: "people" | "anyone" = "anyone") => {
    const r = await who.ask("POST", `/api/artifacts/${id}/share`, { access });
    expect(r.status).toBe(201);
    return r.body.share as { id: string; token: string };
  };

  test("the link shows the newest version, whoever makes it, and nothing but title, name and text", async () => {
    const s = site();
    const [ada, bo] = [s.person("Ada"), s.person("Bo")];
    const a = await artifact(s, ada, 2);
    expect((await ada.get(`/api/artifacts/${a.id}/share`)).body).toEqual({ share: null, publicLinks: true });
    const link = await shareIt(ada, a.id);
    expect(link).toEqual({ id: expect.any(String), token: expect.stringMatching(/^[A-Za-z0-9]{32}$/), access: "anyone", people: [], createdAt: expect.any(Number), until: null, artifact: { id: a.id, title: "My plan", name: "plan.md", version: 2 }, version: null, title: "My plan" } as never);
    const r = await s.visitor.get(at(link));
    expect(r.body).toEqual({ name: "plan.md", title: "My plan", content: "2" });
    // Another kind of text by now: the name says so.
    await a.update("<h1>3", { name: "plan.html", title: "My page" });
    expect((await s.visitor.get(at(link))).body).toEqual({ name: "plan.html", title: "My page", content: "<h1>3" });
    const file = await bo.get(`${at(link)}/download`);
    expect([file.text, file.headers.get("content-disposition")]).toEqual(["<h1>3", `attachment; filename="plan.html"; filename*=UTF-8''plan.html`]);
    expect(file.headers.get("content-security-policy")).toContain("sandbox");
    await ada.ask("POST", `/api/artifacts/${a.id}/restore`, { version: 1 });
    expect((await s.visitor.get(at(link))).body).toEqual({ name: "plan.md", title: "My page", content: "1" });
    expect((await ada.ask("PATCH", `/api/artifacts/${a.id}`, { title: "plan.md" })).status).toBe(200);
    expect((await s.visitor.get(at(link))).body.title).toBeNull(); // not the same twice
  });

  test("it can stay on one version, with the title of then, and go on again", async () => {
    const s = site();
    const ada = s.person("Ada");
    const a = await artifact(s, ada, 3);
    const link = await shareIt(ada, a.id);
    const set = (body: object) => ada.ask("PATCH", `/api/shares/${link.id}`, body);
    expect((await set({ version: 3 })).body.share).toMatchObject({ token: link.token, version: 3, title: "My plan" });
    await a.update("4", { title: "Not for everyone" });
    expect((await s.visitor.get(at(link))).body).toEqual({ name: "plan.md", title: "My plan", content: "3" });
    expect((await ada.get(`/api/artifacts/${a.id}/share`)).body.share).toMatchObject({ version: 3, title: "My plan", artifact: { version: 4, title: "Not for everyone" } });
    for (const version of [9, 0, 1.5, "3", true]) expect((await set({ version })).status).toBeGreaterThanOrEqual(400);
    for (const body of [{}, { file: "x" }, { file: "x", version: null }]) expect((await set(body)).status).toBe(400);
    expect((await s.visitor.get(at(link))).body.content).toBe("3");
    expect((await set({ version: 4 })).body.share).toMatchObject({ version: 4, title: "Not for everyone" });
    expect((await set({ version: null, access: "people" })).body.share).toMatchObject({ version: null, access: "people" });
    await closed(s.visitor, link);
    await a.update("5");
    await opens(ada, link, "5");
  });

  test("the version that a link stays on isn't cleaned up with the old ones", async () => {
    const s = site();
    const ada = s.person("Ada");
    const a = await artifact(s, ada, 2);
    const link = await shareIt(ada, a.id);
    await ada.ask("PATCH", `/api/shares/${link.id}`, { version: 2 });
    const { db } = s.app.store;
    // As if 300 more had come.
    db.query("UPDATE artifact_versions SET n = 300 WHERE artifact_id = ? AND n = 1").run(a.id);
    db.query("UPDATE artifacts SET version = 300 WHERE id = ?").run(a.id);
    const store = new Artifacts(db);
    const key = { kind: "key", key: null as unknown as string } as const;
    const kept = () => store.versions(ada.user!.id, a.id).map((v) => v.n);
    store.update(ada.user!.id, a.id, 300, { content: "301", source: key });
    expect(kept()).toEqual([301, 300, 2]);
    await opens(s.visitor, link, "2");
    await ada.ask("PATCH", `/api/shares/${link.id}`, { version: null });
    store.update(ada.user!.id, a.id, 301, { content: "302", source: key });
    expect(kept()).toEqual([302, 301, 300]);
    expect((await ada.ask("PATCH", `/api/shares/${link.id}`, { version: 2 })).status).toBe(404);
  });

  test("only the owner, and only on the page", async () => {
    const s = site();
    const [ada, bo, admin] = [s.person("Ada"), s.person("Bo"), s.person("Root", "admin")];
    const a = await artifact(s, ada);
    for (const who of [bo, admin, s.visitor]) {
      const status = who === s.visitor ? 401 : 404;
      expect((await who.get(`/api/artifacts/${a.id}/share`)).status).toBe(status);
      expect((await who.ask("POST", `/api/artifacts/${a.id}/share`, { access: "anyone" })).status).toBe(status);
    }
    expect(s.count("shares")).toBe(0);
    for (const access of ["off", null, 1]) expect((await ada.ask("POST", `/api/artifacts/${a.id}/share`, { access })).status).toBe(400);
    const link = await shareIt(ada, a.id, "people");
    expect((await ada.ask("POST", `/api/artifacts/${a.id}/share`, { access: "anyone" })).body.error.message).toBe("This artifact is shared already.");
    for (const body of [{ access: "anyone" }, { version: 1 }]) expect((await bo.ask("PATCH", `/api/shares/${link.id}`, body)).status).toBe(404);
    for (const who of [bo, admin, s.visitor]) await closed(who, link);
    await ada.ask("POST", `/api/shares/${link.id}/people`, { email: bo.user!.email });
    await opens(bo, link, "1");
    for (const who of [admin, s.visitor]) await closed(who, link);
    // Programs with a key hear nothing of it.
    const secret = (await ada.ask("POST", "/api/keys", { name: "k" })).body.secret as string;
    const v1 = (method: string, path: string) => fetch(`${s.base}/v1/artifacts${path}`, { method, headers: { authorization: `Bearer ${secret}` } });
    expect((await (await v1("GET", `/${a.id}`)).text())).not.toContain(link.token);
    for (const [m, p] of [["GET", `/${a.id}/share`], ["POST", `/${a.id}/share`]] as const) expect((await v1(m, p)).status).toBe(404);
  });

  test("in the list of links beside files; a file's link has no versions to choose", async () => {
    const s = site();
    const ada = s.person("Ada");
    const [a, c] = [await artifact(s, ada), s.chat(ada)];
    const [file, link] = [await s.share(ada, c, "anyone"), await shareIt(ada, a.id)];
    const { shares } = (await ada.get("/api/shares")).body;
    expect(shares).toHaveLength(2);
    expect(shares.find((x: { id: string }) => x.id === link.id)).toMatchObject({ artifact: { id: a.id, name: "plan.md" }, version: null });
    expect(shares.find((x: { id: string }) => x.id === file.id)).toEqual({ id: file.id, token: file.token, chatId: c.id, path: "docs/page.html", title: null, file: c.file, access: "anyone", people: [], createdAt: expect.any(Number), until: null, chat: null });
    expect((await ada.ask("PATCH", `/api/shares/${file.id}`, { version: 1 })).status).toBe(400);
    expect((await ada.ask("DELETE", `/api/shares/${link.id}`)).status).toBe(200);
    await closed(s.visitor, link);
    expect((await shareIt(ada, a.id)).token).not.toBe(link.token);
  });

  test("public links off, a disabled account, a removed account", async () => {
    const s = site();
    const [ada, bo] = [s.person("Ada"), s.person("Bo")];
    const [a, his] = [await artifact(s, ada), await artifact(s, bo)];
    const [link, other] = [await shareIt(ada, a.id), await shareIt(bo, his.id)];
    const root = s.person("Root", "admin");
    expect((await root.ask("PATCH", "/api/admin/settings", { publicLinks: 0 })).status).toBe(200);
    await closed(s.visitor, link);
    await opens(ada, link, "1");
    expect((await ada.ask("POST", `/api/artifacts/${(await artifact(s, ada)).id}/share`, { access: "anyone" })).status).toBe(403);
    expect((await root.ask("PATCH", "/api/admin/settings", { publicLinks: 1 })).status).toBe(200);
    await opens(s.visitor, link, "1");
    s.app.store.db.query("UPDATE users SET disabled = 1 WHERE id = ?").run(ada.user!.id);
    await closed(s.visitor, link);
    s.app.store.db.query("DELETE FROM users WHERE id = ?").run(ada.user!.id);
    expect(s.app.store.db.query("SELECT token FROM shares").all()).toEqual([{ token: other.token }]);
  });

  test("ends with the artifact, not with the chat it began in", async () => {
    const s = site();
    const ada = s.person("Ada");
    const c = s.chat(ada, { path: "a.md", content: "text" });
    const save = async (from: { id: string; file: string }) => (await ada.ask("POST", `/api/chats/${from.id}/artifacts`, { file: from.file })).body.artifact.id as string;
    const id = await save(c);
    const [link, file] = [await shareIt(ada, id, "people"), await s.share(ada, c, "anyone")];
    await ada.ask("POST", `/api/shares/${link.id}/people`, { email: "bo@example.com" });
    await ada.ask("DELETE", `/api/chats/${c.id}`);
    await closed(s.visitor, file);
    await opens(ada, link, "text");
    expect((await ada.ask("DELETE", `/api/artifacts/${id}`)).status).toBe(200);
    await closed(ada, link);
    expect([s.count("shares"), s.count("share_people")]).toEqual([0, 0]);
    expect((await ada.get("/api/shares")).body.shares).toEqual([]);
    // With the chat, if that is wanted.
    const d = s.chat(ada, { path: "b.md", content: "more" });
    const second = await shareIt(ada, await save(d));
    await ada.ask("DELETE", `/api/chats/${d.id}?artifacts=1`);
    await closed(s.visitor, second);
  });
});

test("migration 24: links from before stay as they are, with their people", () => {
  const db = new Database(":memory:", { strict: true });
  db.exec("PRAGMA foreign_keys = ON");
  migrate(db, 23);
  db.exec(`
    INSERT INTO users (id, name, created_at) VALUES ('u', 'U', 1);
    INSERT INTO chats (id, user_id, created_at, updated_at) VALUES ('c', 'u', 1, 1);
    INSERT INTO messages (id, chat_id, role, created_at, updated_at) VALUES ('m', 'c', 'assistant', 1, 1);
    INSERT INTO files (id, chat_id, message_id, seq, path, op, content, size, lines, versions, created_at) VALUES ('f', 'c', 'm', 1, 'a.md', 'write', 'A', 1, 1, 1, 5), ('g', 'c', 'm', 2, 'b.md', 'write', 'B', 1, 1, 1, 5);
    INSERT INTO shares (id, token, user_id, chat_id, path, title, file_id, access, created_at) VALUES ('s2', 't2', 'u', 'c', 'b.md', 'B', 'g', 'anyone', 7), ('s1', 't1', 'u', 'c', 'a.md', NULL, 'f', 'people', 7);
    INSERT INTO share_people (id, share_id, email, email_key, created_at) VALUES ('p1', 's1', 'Bo@example.com', 'bo@example.com', 8), ('p2', 's1', 'cy@example.com', 'cy@example.com', 9);
  `);
  const all = () => [db.query("SELECT rowid, id, token, user_id, chat_id, path, title, file_id, access, created_at FROM shares ORDER BY rowid").all(), db.query("SELECT * FROM share_people ORDER BY id").all()];
  const before = all();
  expect(migrate(db)).toBe(MIGRATIONS.length);
  expect(all()).toEqual(before);
  expect(db.query("SELECT DISTINCT artifact_id, version FROM shares").all()).toEqual([{ artifact_id: null, version: null }]);
  expect([db.query("PRAGMA foreign_key_check").all(), db.query("PRAGMA foreign_keys").get()]).toEqual([[], { foreign_keys: 1 }]);
  MIGRATIONS[23]!(db); // again: nothing happens
  expect(all()).toEqual(before);

  // One thing for each share, and each thing once.
  db.exec("INSERT INTO artifacts (id, user_id, title, name, version, created_at, updated_at) VALUES ('art', 'u', 'A', 'a.md', 1, 1, 1)");
  const add = (columns: string, values: string) => () => db.exec(`INSERT INTO shares (id, token, user_id, access, created_at, ${columns}) VALUES (hex(randomblob(4)), hex(randomblob(4)), 'u', 'anyone', 1, ${values})`);
  for (const [c, v] of [["artifact_id", "NULL"], ["chat_id", "'c'"], ["chat_id, path", "'c', 'x'"], ["artifact_id, chat_id, path, file_id", "'art', 'c', 'x', 'f'"], ["artifact_id, path", "'art', 'x'"], ["artifact_id, version", "'art', 1"], ["artifact_id, title", "'art', 'A'"], ["chat_id, path, file_id, version", "'c', 'x', 'f', 1"]] as const) expect(add(c, v)).toThrow("CHECK");
  add("artifact_id", "'art'")();
  expect(add("artifact_id", "'art'")).toThrow("UNIQUE");
  expect(add("chat_id, path, file_id", "'c', 'a.md', 'g'")).toThrow("UNIQUE");
  // The people still hang on their share, the shares on what they show.
  db.exec("DELETE FROM shares WHERE id = 's1'");
  expect(db.query("SELECT * FROM share_people").all()).toEqual([]);
  db.exec("DELETE FROM artifacts; DELETE FROM chats");
  expect(db.query("SELECT * FROM shares").all()).toEqual([]);
});
