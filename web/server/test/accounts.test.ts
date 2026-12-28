// Accounts (INF-8), end to end over HTTP with a made-up node and clocks the tests set.

import { Database } from "bun:sqlite";
import { afterAll, afterEach, beforeAll, describe, expect, spyOn, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { resetPassword } from "../src/accounts/reset-password.ts";
import { clientAddress } from "../src/accounts/routes.ts";
import { Busy, Passwords } from "../src/accounts/passwords.ts";
import { emailKey, SESSION_IDLE_MS, SESSION_MAX_MS } from "../src/accounts/store.ts";
import { Throttle } from "../src/accounts/throttle.ts";
import { createApp, type App } from "../src/app.ts";
import { parseConfig } from "../src/config.ts";
import { migrate } from "../src/db.ts";
import type { NodeClient } from "../src/llm.ts";
import { drawPng } from "../src/photos/stub.ts";
import { Artifacts } from "../src/artifacts/store.ts";
import { Downloads } from "../src/downloads/store.ts";
import { NotificationStore } from "../src/notifications/store.ts";
import { RemoteRows } from "../src/remote/rows.ts";

const DAY = 86_400_000;
const PW = "correct horse battery";
const PNG = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0x0d, 0x49, 0x48, 0x44, 0x52]);

const root = mkdtempSync(join(tmpdir(), "web-accounts-"));
const running = new Set<Site>();
afterEach(async () => {
  for (const s of [...running]) await s.stop();
});
afterAll(() => rmSync(root, { recursive: true, force: true }));

type Raw = Partial<Parameters<typeof parseConfig>[0]>;

/** A server with its own data folder and clocks. The node writes "ok"; for a text with "slow" it goes on until it's stopped. */
class Site {
  static n = 0;
  readonly time = { now: Date.UTC(2030, 0, 1), clock: 1000 };
  readonly app: App;
  private readonly server: ReturnType<typeof Bun.serve>;
  readonly base: string;
  constructor(raw: Raw = {}, readonly dir = join(root, `s${Site.n++}`)) {
    const node = {
      refresh: async () => {}, status: () => ({}), pickEffort: () => "low", title: async () => null,
      generate: async (o: { history: Array<{ text: string }>; signal: AbortSignal; sink: { turnStart(): void; text(t: string): void; turnEnd(c: []): void } }) => {
        o.sink.turnStart();
        o.sink.text("ok");
        while (o.history.at(-1)!.text.includes("slow") && !o.signal.aborted) await Bun.sleep(5);
        o.sink.turnEnd([]);
        return { status: "done" };
      },
    } as unknown as NodeClient;
    this.app = createApp(
      parseConfig({ node: { url: "http://127.0.0.1:1", key_file: "k" }, data_dir: this.dir, ui_dir: this.dir, web_tools: "off", ...raw }, () => "test-key-0123456789"),
      { node, flushMs: 5, keepMs: 5, now: () => this.time.now, clock: () => this.time.clock },
    );
    this.server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: (r, s) => this.app.fetch(r, s) });
    this.base = `http://127.0.0.1:${this.server.port}`;
    running.add(this);
  }
  async stop() {
    if (!running.delete(this)) return;
    this.server.stop(true);
    await this.app.shutdown();
  }
  browser() {
    return new Browser(this);
  }
  /** The first admin, signed in. */
  async admin() {
    const b = this.browser();
    const r = await b.post("/api/setup", { name: "Ada", email: "ada@example.com", password: PW });
    expect(r.status).toBe(201);
    return Object.assign(b, { id: r.body.user.id as string });
  }
  /** Someone the admin has made an account for, signed in with a password of their own. */
  async guest(admin: Browser, name: string) {
    const email = `${name.toLowerCase()}@example.com`;
    const { body } = await admin.post("/api/admin/people", { name, email });
    const b = this.browser();
    await b.signIn(email, body.password);
    const r = await b.post("/api/account/first-password", { password: PW });
    expect(r.status).toBe(200);
    return Object.assign(b, { id: r.body.user.id as string });
  }
}

/** Keeps the cookie like a browser. */
class Browser {
  cookie = "";
  constructor(readonly site: Site, readonly more: Record<string, string> = {}) {}
  async raw(method: string, path: string, init: RequestInit = {}): Promise<Response> {
    const headers = { ...this.more, ...(this.cookie ? { cookie: this.cookie } : {}), ...(init.headers as Record<string, string>) };
    const r = await fetch(this.site.base + path, { ...init, method, headers });
    const set = r.headers.get("set-cookie");
    if (set) this.cookie = /Max-Age=0/.test(set) ? "" : set.split(";")[0]!;
    return r;
  }
  async ask(method: string, path: string, body?: unknown, headers: Record<string, string> = {}) {
    const r = await this.raw(method, path, body === undefined ? { headers } : { headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body) });
    const text = await r.text();
    return { status: r.status, headers: r.headers, body: (text ? JSON.parse(text) : null) as any };
  }
  get = (path: string) => this.ask("GET", path);
  post = (path: string, body: unknown, headers?: Record<string, string>) => this.ask("POST", path, body, headers);
  signIn = (email: string, password = PW) => this.post("/api/sign-in", { email, password });
  whoami = async () => (await this.get("/api/session")).body.user?.name ?? null;
  async upload() {
    const fd = new FormData();
    fd.append("file", new Blob([PNG]), "x.png");
    const r = await this.raw("POST", "/api/attachments", { body: fd });
    expect(r.status).toBe(201);
    return ((await r.json()) as { id: string }).id;
  }
  /** A chat with one exchange (and an image). */
  async chat(text = "hello") {
    const { chat } = (await this.post("/api/chats", {})).body;
    const r = await this.post(`/api/chats/${chat.id}/messages`, { text, attachments: [await this.upload()] });
    expect(r.status).toBe(202);
    if (!text.includes("slow")) await until(async () => !(await this.get(`/api/chats/${chat.id}`)).body.run);
    return { id: chat.id as string, ...(r.body as { userMessageId: string; messageId: string }) };
  }
  /** Opens a chat's stream; `ended` resolves when the server closes it. */
  async stream(chat: string) {
    const r = await this.raw("GET", `/api/chats/${chat}/stream`);
    expect(r.status).toBe(200);
    const reader = r.body!.getReader();
    await reader.read();
    let open = true;
    const ended = (async () => {
      while (!(await reader.read()).done);
      open = false;
    })();
    ended.catch(() => {}); // still open when the test stops the server
    return { ended, isOpen: () => open };
  }
}

const until = async (what: () => unknown, ms = 5000) => {
  for (const end = Date.now() + ms; Date.now() < end; await Bun.sleep(5)) if (await what()) return;
  throw new Error("timed out");
};
const count = (s: Site, table: string) => s.app.store.db.query<{ n: number }, []>(`SELECT COUNT(*) AS n FROM ${table}`).get()!.n;
const images = (s: Site) => readdirSync(join(s.dir, "attachments")).length;

describe("the first admin", () => {
  const account = { name: "Ada", email: "ada@example.com", password: PW };

  test("the window: open, open to its last moment, then closed until a restart", async () => {
    const s = new Site();
    const b = s.browser();
    expect((await b.get("/api/session")).body).toEqual({ product: "HIC", user: null, setup: { state: "open", secondsLeft: 300 } });
    s.time.clock += 299_999;
    expect((await b.get("/api/session")).body.setup).toEqual({ state: "open", secondsLeft: 1 });
    s.time.now += 10 * DAY; // the time of day doesn't matter
    expect((await b.get("/api/session")).body.setup.state).toBe("open");
    s.time.clock += 1;
    expect((await b.get("/api/session")).body.setup).toEqual({ state: "closed" });
    const r = await b.post("/api/setup", account);
    expect([r.status, r.body.error.message]).toEqual([409, "Setup is closed. Restart the service to open it again."]);
    expect(count(s, "users")).toBe(0);
    await s.stop();
    const again = new Site({}, s.dir);
    expect((await again.browser().post("/api/setup", account)).status).toBe(201);
    expect((await again.browser().get("/api/session")).body.setup).toEqual({ state: "done" });
  });

  test("it closes also for someone whose password is still being worked out", async () => {
    const s = new Site();
    s.time.clock += 299_990;
    const r = s.browser().post("/api/setup", account);
    await Bun.sleep(15);
    s.time.clock += 100;
    expect((await r).status).toBe(409);
    expect(s.app.accounts.hasAdmin()).toBe(false);
  });

  test("two at once make one admin", async () => {
    const s = new Site();
    const rs = await Promise.all([1, 2, 3, 4].map((i) => s.browser().post("/api/setup", { ...account, email: `a${i}@example.com` })));
    expect(rs.map((r) => r.status).sort()).toEqual([201, 409, 409, 409]);
    expect(s.app.accounts.people().map((u) => u.role)).toEqual(["admin"]);
  });

  test("admin_setup_window_s sets how long; 0 is never", async () => {
    const s = new Site({ admin_setup_window_s: 0 });
    expect((await s.browser().get("/api/session")).body.setup).toEqual({ state: "closed" });
    const t = new Site({ admin_setup_window_s: 20 });
    expect((await t.browser().get("/api/session")).body.setup.secondsLeft).toBe(20);
    expect(() => new Site({ admin_setup_window_s: -1 })).toThrow("admin_setup_window_s");
  });

  test("mistakes are named by field, and nothing is made", async () => {
    const s = new Site();
    const field = async (x: object) => (await s.browser().post("/api/setup", { ...account, ...x })).body.error.field;
    for (const name of ["", "  ", "\u202e", "x".repeat(81), 5]) expect(await field({ name })).toBe("name");
    for (const email of ["", "ada", "ada@", "@example.com", "ada@example", "a da@example.com", "a@b@example.com", "a\n@example.com", `${"x".repeat(250)}@example.com`, null]) expect(await field({ email })).toBe("email");
    for (const password of ["", "123456789", "x".repeat(201), "é".repeat(9), undefined]) expect(await field({ password })).toBe("password");
    expect(count(s, "users")).toBe(0);
    expect((await s.browser().post("/api/setup", { ...account, password: "é".repeat(10) })).status).toBe(201); // characters, not bytes
  });

  test("before it nothing works, and an admin who can't sign in any more doesn't open it again", async () => {
    const s = new Site();
    expect((await s.browser().get("/api/chats")).status).toBe(401);
    const a = await s.admin();
    s.app.store.db.exec("UPDATE users SET disabled = 1");
    expect((await a.get("/api/session")).body.setup).toEqual({ state: "done" });
    expect((await s.browser().post("/api/setup", { ...account, email: "b@example.com" })).status).toBe(409);
  });

  test("a database from before accounts: the old user goes with everything, on disk too", async () => {
    const dir = join(root, "old");
    mkdirSync(join(dir, "attachments"), { recursive: true });
    // Version 5, as the live one is.
    const raw = new Database(join(dir, "web.sqlite"), { strict: true, create: true });
    migrate(raw, 5);
    raw.exec(`PRAGMA foreign_keys = ON;
      INSERT INTO users VALUES ('old', 'Default User', 1);
      INSERT INTO chats VALUES ('c1', 'old', 'Old chat', 0, NULL, 'a1', NULL, 1, 2);
      INSERT INTO messages (id, chat_id, parent_id, role, content, created_at, updated_at) VALUES ('q1', 'c1', NULL, 'user', 'hello', 1, 1), ('a1', 'c1', 'q1', 'assistant', 'hi', 2, 2);
      INSERT INTO attachments VALUES ('i1', 'old', 'c1', 'q1', 'image/png', 16, 'i1.png', 1, 0), ('i2', 'old', NULL, NULL, 'image/png', 16, 'i2.png', ${Date.now()}, 0);
      INSERT INTO runs VALUES ('r1', 'c1', 'a1', 'done', 'low', 1, 2, 1);
      INSERT INTO run_events VALUES ('r1', 1, 1, 'text', '{}');
      INSERT INTO files VALUES ('f1', 'c1', 'a1', 1, 'a.md', 'write', 'x', 1, 1, NULL, NULL, 1);`);
    raw.close();
    for (const f of ["i1.png", "i2.png"]) writeFileSync(join(dir, "attachments", f), PNG);

    const s = new Site({ user_name: "Default User" }, dir); // the field in older config files is still allowed
    // Until there is an admin it stays, and nobody can see it.
    expect(count(s, "chats")).toBe(1);
    expect((await s.browser().get("/api/chats/c1")).status).toBe(401);
    expect(images(s)).toBe(2);
    const log = spyOn(console, "log").mockImplementation(() => {});
    const a = await s.admin();
    const said = log.mock.calls.flat().join("\n");
    log.mockRestore();
    expect(said).toContain("setup: DONE");
    expect(said).not.toMatch(/ada|example\.com/i);
    for (const t of ["chats", "messages", "attachments", "runs", "run_events", "files", "files_to_remove"]) expect([t, count(s, t)]).toEqual([t, 0]);
    expect(images(s)).toBe(0);
    expect(s.app.accounts.people().map((u) => [u.name, u.role])).toEqual([["Ada", "admin"]]);
    expect((await a.get("/api/chats")).body.chats).toEqual([]);
  });

  test("images left behind by a stop in the middle are removed at the next start", async () => {
    const s = new Site();
    await s.admin();
    writeFileSync(join(s.dir, "attachments", "left.png"), PNG);
    s.app.store.db.exec("INSERT INTO files_to_remove VALUES ('left.png'), ('gone-already.png')");
    await s.stop();
    const again = new Site({}, s.dir);
    expect(images(again)).toBe(0);
    expect(count(again, "files_to_remove")).toBe(0);
  });
});

describe("accounts made by the admin", () => {
  const OWN = "a password of my own";

  test("name and email in, a strong temporary password out, once; the first sign-in asks for an own one", async () => {
    const s = new Site();
    const a = await s.admin();
    const r = await a.post("/api/admin/people", { name: " Bo ", email: "Bo@example.com", role: "admin", disabled: true });
    expect(r.status).toBe(201);
    expect(r.body).toEqual({
      person: { id: expect.any(String), name: "Bo", email: "Bo@example.com", role: "user", mustChangePassword: true, disabled: false, createdAt: s.time.now, lastUsedAt: null },
      password: expect.stringMatching(/^([a-z2-9]{4}-){3}[a-z2-9]{4}$/),
    });
    expect(r.headers.get("cache-control")).toBe("no-store");
    const { password } = r.body;
    expect(password).not.toMatch(/[lo01]/);
    expect(JSON.stringify((await a.get("/api/admin/people")).body)).not.toContain(password);
    expect(JSON.stringify(["users", "sign_in_methods", "sessions"].map((t) => s.app.store.db.query(`SELECT * FROM ${t}`).all()))).not.toContain(password);

    const b = s.browser();
    const first = await b.signIn("bo@example.com", password);
    expect(first.body.user).toMatchObject({ name: "Bo", mustChangePassword: true });
    expect((await b.get("/api/session")).body.user.mustChangePassword).toBe(true);
    const choose = (pw: unknown) => b.post("/api/account/first-password", { password: pw });
    expect((await choose("short")).body.error.field).toBe("password");
    expect((await choose(password)).body.error).toEqual({ message: "This is the temporary password. Choose one of your own.", field: "password" });
    const other = s.browser();
    await other.signIn("bo@example.com", password);
    const done = await choose(OWN);
    expect([done.status, done.body.user.mustChangePassword]).toEqual([200, false]);
    expect((await b.get("/api/chats")).status).toBe(200);
    expect((await other.get("/api/chats")).status).toBe(401); // the temporary one's sessions are over
    expect((await s.browser().signIn("bo@example.com", password)).status).toBe(403);
    expect((await s.browser().signIn("bo@example.com", OWN)).status).toBe(200);
    expect((await choose("yet another password")).status).toBe(409); // only once
  });

  test("until then nothing else works, in the API either", async () => {
    const s = new Site();
    const a = await s.admin();
    const { body } = await a.post("/api/admin/people", { name: "Bo", email: "bo@example.com" });
    const b = s.browser();
    await b.signIn("bo@example.com", body.password);
    s.app.store.db.query("UPDATE users SET role = 'admin' WHERE id = ?").run(body.person.id); // not even for an admin
    for (const r of s.app.routes) {
      if (r.rule === "anyone" || r.rule === "api-key" || r.path === "/api/account/first-password") continue;
      const got = await b.ask(r.method, r.path.replace(/:\w+/g, "x"), r.method === "GET" || r.method === "DELETE" ? undefined : {});
      expect([r.path, got.status, got.body.error.message]).toEqual([r.path, 403, "Choose your own password first."]);
    }
    expect((await b.post("/api/sign-out", {})).status).toBe(200);
    expect((await b.post("/api/account/first-password", { password: OWN })).status).toBe(401);
  });

  test("a new temporary password for someone who forgot theirs ends their sessions and streams", async () => {
    const s = new Site();
    const a = await s.admin();
    const b = await s.guest(a, "Bo");
    const st = await b.stream((await b.chat("slow")).id);
    const r = await a.post(`/api/admin/people/${b.id}/password`, {});
    expect([r.status, r.body.person.mustChangePassword]).toEqual([200, true]);
    await st.ended;
    expect((await b.get("/api/chats")).status).toBe(401);
    expect((await b.signIn("bo@example.com")).status).toBe(403); // the old one is gone
    expect((await b.signIn("bo@example.com", r.body.password)).body.user.mustChangePassword).toBe(true);
    await b.post("/api/account/first-password", { password: OWN });
    expect((await b.get("/api/chats")).body.chats).toHaveLength(1);
    expect((await a.post(`/api/admin/people/${a.id}/password`, {})).status).toBe(409); // one's own: in Account
    expect((await a.post("/api/admin/people/nobody/password", {})).status).toBe(404);
  });

  test("the reset command gives a password of one's own", async () => {
    const s = new Site();
    const a = await s.admin();
    await a.post("/api/admin/people", { name: "Bo", email: "bo@example.com" });
    const log = spyOn(console, "log").mockImplementation(() => {});
    expect(await resetPassword(s.dir, ["bo@example.com"], async () => OWN)).toBe(0);
    log.mockRestore();
    expect((await s.browser().signIn("bo@example.com", OWN)).body.user.mustChangePassword).toBe(false);
  });

  test("mistakes are named by field; an email works once, also for two at the same time", async () => {
    const s = new Site();
    const a = await s.admin();
    const make = async (x: object) => (await a.post("/api/admin/people", { name: "B", email: "b@example.com", ...x })).body.error?.field;
    expect(await make({ name: " " })).toBe("name");
    expect(await make({ email: "nothing" })).toBe("email");
    expect(await make({ email: " ADA@Example.com" })).toBe("email");
    const rs = await Promise.all([1, 2, 3].map(() => a.post("/api/admin/people", { name: "B", email: "b@example.com" })));
    expect(rs.map((r) => r.status).sort()).toEqual([201, 400, 400]);
    expect(s.app.accounts.people()).toHaveLength(2);
  });

  test("nobody signs up by themselves: no invites, no way in without the admin", async () => {
    const s = new Site();
    const a = await s.admin();
    for (const p of ["/api/invite/check", "/api/invite/accept", "/api/admin/invites", "/api/sign-up"]) expect((await a.post(p, {})).status).toBe(404);
    expect(s.app.store.db.query("SELECT 1 FROM sqlite_master WHERE name = 'invites'").get()).toBeNull();
    expect(s.app.routes.filter((r) => r.rule === "anyone").map((r) => r.path)).toEqual(["/api/session", "/api/setup", "/api/sign-in", "/api/sign-out", "/api/shared/:token", "/api/shared/:token/download"]);
  });

  test("an admin who stops being one while the password is made doesn't make the account", async () => {
    const s = new Site();
    const a = await s.admin();
    const late = a.post("/api/admin/people", { name: "B", email: "b@example.com" });
    await Bun.sleep(5);
    s.app.store.db.query("UPDATE users SET role = 'user' WHERE id = ?").run(a.id);
    expect((await late).status).toBe(403);
    expect(s.app.accounts.people()).toHaveLength(1);
  });
});

describe("signing in", () => {
  test("the cookie: over HTTP and over HTTPS; only its hash is stored", async () => {
    const s = new Site();
    await s.admin();
    const b = s.browser();
    const r = await b.signIn("  Ada@EXAMPLE.com ");
    expect(r.body).toEqual({ user: { id: expect.any(String), name: "Ada", email: "ada@example.com", role: "admin", mustChangePassword: false, evenApi: true, timeZone: null } });
    expect(r.headers.get("set-cookie")).toMatch(/^chat-session=[A-Za-z0-9_-]{43}; Path=\/; HttpOnly; SameSite=Strict; Max-Age=2592000$/);
    const stored = JSON.stringify(s.app.store.db.query("SELECT * FROM sessions").all());
    expect(stored).not.toContain(b.cookie.split("=")[1]!);
    expect(JSON.stringify(s.app.store.db.query("SELECT * FROM sign_in_methods").all())).toContain("$argon2id$v=19$m=65536,t=2,p=1$");
    const t = new Site({ https: true });
    const over = await t.browser().post("/api/setup", { name: "A", email: "a@example.com", password: PW });
    expect(over.headers.get("set-cookie")).toMatch(/^__Host-chat-session=[^;]+; Path=\/; HttpOnly; SameSite=Strict; Max-Age=2592000; Secure$/);
  });

  test("an unknown email, a wrong password: the same answer in about the same time", async () => {
    const s = new Site();
    await s.admin();
    const time = async (email: string) => {
      const t = performance.now();
      const r = await s.browser().signIn(email, "not the password");
      return { ms: performance.now() - t, answer: [r.status, r.body] };
    };
    await time("warm@example.com");
    const wrong = [], unknown = [];
    for (let i = 0; i < 4; i++) {
      wrong.push(await time("ada@example.com"));
      unknown.push(await time(`nobody${i}@example.com`));
    }
    expect(new Set([...wrong, ...unknown].map((x) => JSON.stringify(x.answer))).size).toBe(1);
    expect(wrong[0]!.answer).toEqual([403, { error: { message: "Wrong email or password.", field: "password" } }]);
    const median = (l: Array<{ ms: number }>) => l.map((x) => x.ms).sort((a, b) => a - b)[2]!;
    expect(median(unknown)).toBeGreaterThan(median(wrong) * 0.5);
    expect(median(unknown)).toBeLessThan(median(wrong) * 2);
    // An account that signs in some other way has no password to match.
    s.app.store.db.exec("UPDATE sign_in_methods SET kind = 'elsewhere', subject = 'x', secret = NULL");
    expect((await time("ada@example.com")).answer).toEqual(wrong[0]!.answer);
  });

  test("the same password typed on another device, and very long ones", async () => {
    const s = new Site();
    await s.browser().post("/api/setup", { name: "A", email: "a@example.com", password: "cafe\u0301 au lait" });
    expect((await s.browser().signIn("a@example.com", "caf\u00e9 au lait")).status).toBe(200);
    expect((await s.browser().signIn("a@example.com", "x".repeat(5000))).status).toBe(403);
    expect((await s.browser().signIn("a@example.com", "x".repeat(20_000))).status).toBe(413);
  });

  test("a session is renewed while it's used, ends without use, and at the latest after half a year", async () => {
    const s = new Site();
    const b = await s.admin();
    expect((await b.get("/api/chats")).headers.get("set-cookie")).toBeNull();
    s.time.now += 2 * DAY;
    const cookie = b.cookie;
    const r = await b.get("/api/chats");
    expect(r.headers.get("set-cookie")).toContain("Max-Age=2592000");
    expect(b.cookie).toBe(cookie);
    expect((await b.get("/api/chats")).headers.get("set-cookie")).toBeNull();
    s.time.now += SESSION_IDLE_MS - 1;
    expect(await b.whoami()).toBe("Ada");
    s.time.now += 1;
    expect(await b.whoami()).toBeNull();
    expect((await b.get("/api/chats")).status).toBe(401);
    s.app.sweep();
    expect(count(s, "sessions")).toBe(0);

    await b.signIn("ada@example.com");
    const start = s.time.now;
    while (s.time.now - start + 20 * DAY < SESSION_MAX_MS) {
      s.time.now += 20 * DAY;
      expect((await b.get("/api/chats")).status).toBe(200);
    }
    s.time.now = start + SESSION_MAX_MS;
    expect((await b.get("/api/chats")).status).toBe(401);
  });

  test("signing in again ends the session this browser had", async () => {
    const s = new Site();
    const b = await s.admin();
    const old = b.cookie;
    await b.signIn("ada@example.com");
    expect(b.cookie).not.toBe(old);
    expect(count(s, "sessions")).toBe(1);
  });
});

describe("the end of a session", () => {
  test("signing out ends this one, with its open streams, and the reply goes on", async () => {
    const s = new Site();
    const a = await s.admin();
    const phone = s.browser();
    await phone.signIn("ada@example.com");
    const c = await a.chat("slow");
    const [mine, other] = [await a.stream(c.id), await phone.stream(c.id)];
    const cookie = a.cookie;
    const r = await a.post("/api/sign-out", {});
    expect(r.headers.get("set-cookie")).toContain("chat-session=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0");
    await mine.ended;
    a.cookie = cookie; // kept by someone
    expect((await a.get("/api/chats")).status).toBe(401);
    expect((await a.get(`/api/chats/${c.id}/stream`)).status).toBe(401);
    expect(other.isOpen()).toBe(true);
    expect((await phone.get(`/api/chats/${c.id}`)).body.run.status).toBe("running");
  });

  test("a new password ends all of them and gives this browser a new one", async () => {
    const s = new Site();
    const a = await s.admin();
    const [phone, thief] = [s.browser(), s.browser()];
    await phone.signIn("ada@example.com");
    thief.cookie = a.cookie;
    const c = await a.chat("slow");
    const streams = [await phone.stream(c.id), await thief.stream(c.id)];
    const change = (current: string, password: string) => a.post("/api/account/password", { current, password });
    expect((await change("", "another password")).body.error.field).toBe("current");
    expect((await change("wrong password", "another password")).body.error.field).toBe("current");
    expect((await change(PW, "short")).body.error.field).toBe("password");
    expect((await phone.get("/api/chats")).status).toBe(200);
    expect((await change(PW, "another password")).status).toBe(200);
    await Promise.all(streams.map((x) => x.ended));
    expect([await a.whoami(), await phone.whoami(), await thief.whoami()]).toEqual(["Ada", null, null]);
    expect((await phone.signIn("ada@example.com")).status).toBe(403);
    expect((await phone.signIn("ada@example.com", "another password")).status).toBe(200);
  });

  test("a sign-in with the old password that was under way when it changed doesn't get in", async () => {
    const s = new Site();
    const a = await s.admin();
    const late = s.browser().signIn("ada@example.com");
    await Bun.sleep(5);
    s.app.accounts.setPassword(a.id, "$argon2id$v=19$m=65536,t=2,p=1$AAAA$AAAA");
    expect((await late).status).toBe(403);
    expect(count(s, "sessions")).toBe(0);
  });

  test("sign out everywhere", async () => {
    const s = new Site();
    const a = await s.admin();
    const phone = s.browser();
    await phone.signIn("ada@example.com");
    await a.post("/api/account/sign-out-everywhere", {});
    expect([await a.whoami(), await phone.whoami()]).toEqual([null, null]);
  });

  test("a request whose body arrives after the session ended does nothing", async () => {
    const s = new Site();
    const a = await s.admin();
    let send!: ReadableStreamDefaultController<Uint8Array>;
    const body = new ReadableStream<Uint8Array>({ start: (c) => void (send = c) });
    const r = fetch(`${s.base}/api/chats`, { method: "POST", headers: { cookie: a.cookie, "content-type": "application/json" }, body });
    send.enqueue(new TextEncoder().encode("{"));
    await Bun.sleep(30);
    s.app.accounts.endSessions(a.id);
    send.enqueue(new TextEncoder().encode("}"));
    send.close();
    expect((await r).status).toBe(401);
    expect(count(s, "chats")).toBe(0);
  });

  test("the reset command, another process: new password, all sessions and streams end", async () => {
    const s = new Site();
    const a = await s.admin();
    const c = await a.chat("slow");
    const st = await a.stream(c.id);
    const errors: string[] = [];
    const [log, err] = [spyOn(console, "log").mockImplementation(() => {}), spyOn(console, "error").mockImplementation((x) => void errors.push(x))];
    const reset = (args: string[], pw: string) => resetPassword(s.dir, args, async () => pw);
    expect(await reset(["nobody@example.com"], "another password")).toBe(1);
    expect(await reset([], "short")).toBe(1);
    expect(await reset(["a", "b"], "another password")).toBe(1);
    expect(await resetPassword(join(root, "nothing"), [], async () => PW)).toBe(1);
    expect(existsSync(join(root, "nothing"))).toBe(false);
    expect(errors).toHaveLength(4);
    expect(await reset([], "another password\n")).toBe(0);
    log.mockRestore();
    err.mockRestore();
    await st.ended; // looked at every 2 s
    expect(await a.whoami()).toBeNull();
    expect((await a.signIn("ada@example.com", "another password")).status).toBe(200);
  });
});

describe("people", () => {
  test("the list; disabling ends sessions, streams and replies; enabling lets them back in", async () => {
    const s = new Site();
    const a = await s.admin();
    const b = await s.guest(a, "Bo");
    const list = (await a.get("/api/admin/people")).body.people;
    expect(list).toEqual([
      { id: a.id, name: "Ada", email: "ada@example.com", role: "admin", mustChangePassword: false, disabled: false, createdAt: s.time.now, lastUsedAt: s.time.now },
      { id: b.id, name: "Bo", email: "bo@example.com", role: "user", mustChangePassword: false, disabled: false, createdAt: s.time.now, lastUsedAt: s.time.now },
    ]);
    const c = await b.chat("slow");
    const st = await b.stream(c.id);
    expect((await a.ask("PATCH", `/api/admin/people/${b.id}`, { disabled: true })).body.person.disabled).toBe(true);
    await st.ended;
    await until(() => s.app.store.getMessage(c.messageId)!.status === "stopped");
    expect((await b.get("/api/chats")).status).toBe(401);
    expect((await b.signIn("bo@example.com")).body.error.message).toBe("This account is disabled. Ask the admin.");
    expect((await b.signIn("bo@example.com", "wrong password")).body.error.message).toBe("Wrong email or password.");
    await a.ask("PATCH", `/api/admin/people/${b.id}`, { disabled: false });
    expect((await b.signIn("bo@example.com")).status).toBe(200);
    expect((await b.get("/api/chats")).body.chats).toHaveLength(1);
  });

  test("removing deletes everything of that person and nothing of others", async () => {
    const s = new Site();
    const a = await s.admin();
    const b = await s.guest(a, "Bo");
    await a.chat();
    const kept = ["chats", "messages", "attachments", "runs"].map((t) => count(s, t));
    await b.chat();
    await b.upload();
    const st = await b.stream((await b.chat("slow")).id);
    expect(images(s)).toBe(4);
    expect((await a.ask("DELETE", `/api/admin/people/${b.id}`)).status).toBe(200);
    await st.ended;
    expect(["chats", "messages", "attachments", "runs"].map((t) => count(s, t))).toEqual(kept);
    expect([images(s), count(s, "users"), count(s, "sessions"), count(s, "sign_in_methods")]).toEqual([1, 1, 1, 1]);
    expect((await b.get("/api/chats")).status).toBe(401);
    expect((await b.signIn("bo@example.com")).body.error.message).toBe("Wrong email or password.");
    expect((await a.ask("DELETE", `/api/admin/people/${b.id}`)).status).toBe(404);
    await s.guest(a, "Bo"); // the email is free again
  });

  test("there is always an admin who can sign in", async () => {
    const s = new Site();
    const a = await s.admin();
    const b = await s.guest(a, "Bo");
    const { accounts } = s.app;
    for (const f of [() => accounts.setDisabled(a.id, true), () => accounts.setRole(a.id, "user"), () => accounts.remove(a.id)]) expect(f).toThrow("only admin");
    for (const change of [{ disabled: true }, { role: "user" }]) expect((await a.ask("PATCH", `/api/admin/people/${a.id}`, change)).status).toBe(409);
    expect((await a.ask("DELETE", `/api/admin/people/${a.id}`)).status).toBe(409);
    // A disabled second admin doesn't count.
    await a.ask("PATCH", `/api/admin/people/${b.id}`, { role: "admin" });
    await a.ask("PATCH", `/api/admin/people/${b.id}`, { disabled: true });
    expect(() => accounts.remove(a.id)).toThrow("only admin");
    await a.ask("PATCH", `/api/admin/people/${b.id}`, { disabled: false });
    await b.signIn("bo@example.com");
    expect((await b.ask("PATCH", `/api/admin/people/${a.id}`, { role: "user" })).body.person.role).toBe("user");
    expect((await a.get("/api/admin/people")).status).toBe(403); // at once, in the same session
    expect((await a.get("/api/chats")).status).toBe(200);
    expect(accounts.hasAdmin()).toBe(true);
  });

  test("one's own name", async () => {
    const s = new Site();
    const a = await s.admin();
    expect((await a.ask("PATCH", "/api/account", { name: "  Ada\u202e  L. ", role: "user", email: "x@example.com" })).body.user).toMatchObject({ name: "Ada L.", role: "admin", email: "ada@example.com" });
    expect((await a.ask("PATCH", "/api/account", { name: " " })).body.error.field).toBe("name");
  });
});

/**
 * Every route, with what may happen without a session, and for a person who is signed in but not the owner. A new route
 * has to be added here. `body`: valid for the owner, so that only the check can refuse it.
 */
const ROUTES: Record<string, { rule: "anyone" } | { rule: "api-key" } | { rule: "admin"; body?: object } | { rule: "own-data"; body?: object } | { rule: "own-thing"; body?: object }> = {
  "GET /api/session": { rule: "anyone" },
  "POST /api/setup": { rule: "anyone" },
  "POST /api/sign-in": { rule: "anyone" },
  "POST /api/sign-out": { rule: "anyone" },
  // Only about whoever asks (tested one by one below, or above).
  "PATCH /api/account": { rule: "own-data", body: { name: "B" } },
  "POST /api/account/first-password": { rule: "own-data", body: { password: "another password" } },
  "POST /api/account/password": { rule: "own-data", body: { current: "wrong password", password: "another password" } },
  "POST /api/account/sign-out-everywhere": { rule: "own-data", body: {} },
  "GET /api/bootstrap": { rule: "own-data" },
  "GET /api/keys": { rule: "own-data" },
  "POST /api/keys": { rule: "own-data", body: { name: "Mine" } },
  "PATCH /api/keys/:id": { rule: "own-thing", body: { name: "Taken" } },
  "DELETE /api/keys/:id": { rule: "own-thing" },
  "GET /api/admin/people/:id/keys": { rule: "admin" },
  "PATCH /api/admin/people/:id/keys/:key": { rule: "admin", body: { off: true } },
  // With an API key and nothing else (outside.test.ts).
  "GET /v1/models": { rule: "api-key" },
  "GET /v1/models/:model": { rule: "api-key" },
  "POST /v1/chat/completions": { rule: "api-key" },
  "GET /v1/setup/models": { rule: "api-key" },
  "GET /v1/setup/pi": { rule: "api-key" },
  "GET /v1/setup/pi/default": { rule: "api-key" },
  "GET /v1/setup/opencode": { rule: "api-key" },
  "GET /v1/remote/load": { rule: "api-key" },
  "DELETE /v1/remote/device": { rule: "api-key" },
  "GET /v1/remote/files/:id": { rule: "api-key" },
  "POST /v1/remote/files/:id": { rule: "api-key" },
  "GET /v1/artifacts": { rule: "api-key" },
  "POST /v1/artifacts": { rule: "api-key" },
  "GET /v1/artifacts/:id": { rule: "api-key" },
  "POST /v1/artifacts/:id": { rule: "api-key" },
  "GET /v1/notifications": { rule: "api-key" },
  "POST /v1/notifications": { rule: "api-key" },
  "GET /api/chats": { rule: "own-data" },
  "GET /api/chats/search": { rule: "own-data" },
  "POST /api/chats": { rule: "own-data", body: {} },
  "GET /api/site-icon": { rule: "own-data" },
  "GET /api/maps": { rule: "own-data" },
  "GET /api/maps/:set/:z/:x/:y": { rule: "own-data" },
  "POST /api/read-aloud": { rule: "own-data", body: { text: "Hello.", voice: "af_heart" } },
  "POST /api/attachments": { rule: "own-data" },
  "POST /api/uploads": { rule: "own-data" },
  // A thing with an id: for others it doesn't exist.
  "GET /api/attachments/:id": { rule: "own-thing" },
  "GET /api/attachments/:id/part": { rule: "own-thing" },
  "GET /api/attachments/:id/looks/:n": { rule: "own-thing" },
  "DELETE /api/attachments/:id": { rule: "own-thing" },
  "GET /api/photos/:id/:n": { rule: "own-thing" },
  "GET /api/downloads/:token": { rule: "own-thing" },
  "GET /api/downloads/:token/file": { rule: "own-thing" },
  "GET /api/chats/:chat": { rule: "own-thing" },
  "PATCH /api/chats/:chat": { rule: "own-thing", body: { title: "taken" } },
  "POST /api/chats/:chat/messages": { rule: "own-thing", body: { text: "hello", parentId: "MESSAGE" } },
  "POST /api/chats/:chat/retry": { rule: "own-thing", body: { messageId: "MESSAGE" } },
  "POST /api/chats/:chat/switch": { rule: "own-thing", body: { messageId: "MESSAGE" } },
  "POST /api/chats/:chat/branch": { rule: "own-thing", body: { messageId: "MESSAGE" } },
  "GET /api/chats/:chat/files": { rule: "own-thing" },
  "GET /api/chats/:chat/photos": { rule: "own-thing" },
  "POST /api/chats/:chat/files": { rule: "own-thing", body: { action: "keep", path: "a.md", id: "x", messageId: "MESSAGE" } },
  "POST /api/chats/:chat/stop": { rule: "own-thing", body: {} },
  "POST /api/chats/:chat/approval": { rule: "own-thing", body: { id: "x", answer: "chat" } },
  "DELETE /api/chats/:chat/approval": { rule: "own-thing" },
  "DELETE /api/chats/:chat/location": { rule: "own-thing" },
  "GET /api/chats/:chat/stream": { rule: "own-thing" },
  "DELETE /api/chats/:chat": { rule: "own-thing" },
  // Artifacts (artifacts.test.ts).
  "GET /api/artifacts": { rule: "own-data" },
  "GET /api/artifacts/stream": { rule: "own-data" },
  "GET /api/artifacts/:id": { rule: "own-thing" },
  "GET /api/artifacts/:id/text": { rule: "own-thing" },
  "PATCH /api/artifacts/:id": { rule: "own-thing", body: { title: "taken" } },
  "POST /api/artifacts/:id/restore": { rule: "own-thing", body: { version: 1 } },
  "DELETE /api/artifacts/:id": { rule: "own-thing" },
  "GET /api/chats/:chat/artifacts": { rule: "own-thing" },
  "POST /api/chats/:chat/artifacts": { rule: "own-thing", body: { file: "FILE" } },
  // Shared files (the visitors' two routes: shares.test.ts).
  "GET /api/shared/:token": { rule: "anyone" },
  "GET /api/shared/:token/download": { rule: "anyone" },
  "GET /api/shares": { rule: "own-data" },
  "GET /api/chats/:chat/shares": { rule: "own-thing" },
  "POST /api/chats/:chat/shares": { rule: "own-thing", body: { file: "FILE", access: "anyone" } },
  "GET /api/artifacts/:id/share": { rule: "own-thing" },
  "POST /api/artifacts/:id/share": { rule: "own-thing", body: { access: "anyone" } },
  "PATCH /api/shares/:id": { rule: "own-thing", body: { access: "anyone" } },
  "POST /api/shares/:id/people": { rule: "own-thing", body: { email: "bo@example.com" } },
  "DELETE /api/shares/:id/people/:person": { rule: "own-thing" },
  "DELETE /api/shares/:id": { rule: "own-thing" },
  // Remote sessions: an offline row here, live ones in remote.test.ts.
  "GET /api/remote": { rule: "own-data" },
  "GET /api/remote/stream": { rule: "own-data" },
  "GET /api/remote/:id/stream": { rule: "own-thing" },
  "GET /api/remote/:id/output": { rule: "own-thing" },
  "GET /api/remote/:id/agent": { rule: "own-thing" },
  "GET /api/remote/:id/file": { rule: "own-thing" },
  "GET /api/remote/:id/tree": { rule: "own-thing" },
  "GET /api/remote/:id/picture": { rule: "own-thing" },
  "GET /api/remote/:id/raw": { rule: "own-thing" },
  "POST /api/remote/:id/tree": { rule: "own-thing", body: { tree: "x", open: ["src"] } },
  "POST /api/remote/:id/find": { rule: "own-thing", body: { words: "x" } },
  "POST /api/remote/:id/send": { rule: "own-thing", body: { text: "hello" } },
  "POST /api/remote/:id/answer": { rule: "own-thing", body: { item: "x", choice: 0 } },
  "POST /api/remote/:id/name": { rule: "own-thing", body: { name: "x" } },
  "POST /api/remote/:id/stop": { rule: "own-thing", body: {} },
  "POST /api/remote/:id/interrupt": { rule: "own-thing", body: {} },
  "POST /api/remote/:id/end": { rule: "own-thing", body: { program: "bg-1" } },
  "POST /api/remote/:id/tell": { rule: "own-thing", body: { agent: "a1", text: "hello" } },
  "POST /api/remote/:id/off": { rule: "own-thing", body: {} },
  "DELETE /api/remote/:id": { rule: "own-thing" },
  "DELETE /api/remote/devices/:id": { rule: "own-thing" },
  // Notifications (notifications.test.ts).
  "GET /api/notifications": { rule: "own-data" },
  "PATCH /api/notifications": { rule: "own-data", body: { names: true } },
  "POST /api/notifications/devices": { rule: "own-data", body: { endpoint: "https://fcm.googleapis.com/x", keys: {}, name: "Phone" } },
  "DELETE /api/notifications/devices/:id": { rule: "own-thing" },
  "POST /api/notifications/devices/:id/test": { rule: "own-thing", body: {} },
  "POST /api/notifications/seen": { rule: "own-data", body: { path: "/", visible: true } },
  "GET /api/admin/people": { rule: "admin" },
  "GET /api/usage": { rule: "own-data" },
  "GET /api/electricity": { rule: "own-data" },
  "GET /api/admin/usage": { rule: "admin" },
  "GET /api/admin/usage/:id": { rule: "admin" },
  "GET /api/admin/requests": { rule: "admin" },
  "GET /api/admin/electricity": { rule: "admin" },
  "GET /api/admin/electricity/:id": { rule: "admin" },
  "GET /api/admin/electricity/plan": { rule: "admin" },
  "PUT /api/admin/electricity/plan": { rule: "admin", body: { currency: "USD", places: [{ id: "first", name: "Home", price: null }] } },
  "GET /api/admin/models": { rule: "admin" },
  "PATCH /api/admin/models": { rule: "admin", body: { id: "a-model", name: "Taken" } },
  "POST /api/admin/models/default": { rule: "admin", body: { id: null } },
  "GET /api/admin/nodes": { rule: "admin" },
  "GET /api/admin/node-changes": { rule: "admin" },
  "POST /api/admin/node-check": { rule: "admin", body: { address: "http://127.0.0.1:1", keys: { inference: "a key that is long enough".replaceAll(" ", "") } } },
  "POST /api/admin/nodes": { rule: "admin", body: { name: "Mine", address: "http://127.0.0.1:1", keys: { inference: "akeythatislongenough" } } },
  "GET /api/admin/nodes/:id": { rule: "admin" },
  "PATCH /api/admin/nodes/:id": { rule: "admin", body: { paused: true } },
  "DELETE /api/admin/nodes/:id": { rule: "admin" },
  "POST /api/admin/nodes/:id/cancel": { rule: "admin", body: {} },
  "POST /api/admin/nodes/:id/engine": { rule: "admin", body: { action: "stop", now: true } },
  "GET /api/admin/nodes/:id/electricity": { rule: "admin" },
  "PUT /api/admin/nodes/:id/electricity": { rule: "admin", body: { machine: { idleW: 1, workingW: 2, efficiency: 100 }, place: "first" } },
  "GET /api/admin/nodes/:id/settings": { rule: "admin" },
  "PATCH /api/admin/nodes/:id/settings": { rule: "admin", body: { version: 1, settings: { slots: 8 } } },
  "GET /api/admin/nodes/:id/logs": { rule: "admin" },
  "GET /api/admin/settings": { rule: "admin" },
  "PATCH /api/admin/settings": { rule: "admin", body: { sliceTokens: 512 } },
  "POST /api/admin/people": { rule: "admin", body: { name: "C", email: "c@example.com" } },
  "POST /api/admin/people/:id/password": { rule: "admin", body: {} },
  "PATCH /api/admin/people/:id": { rule: "admin", body: { disabled: true } },
  "DELETE /api/admin/people/:id": { rule: "admin" },
};

describe("every route", () => {
  let s: Site;
  let a: Browser & { id: string };
  let b: Browser & { id: string };
  let c: { id: string; userMessageId: string; messageId: string };
  let image = "";
  let picture = "";
  let share = { id: "", person: "" };
  let file = "";
  let apiKey = "";
  let artifact = "";
  let remote = { id: "", device_id: "" };
  let device = "";
  let download = "";
  /** The path and body of a route, filled in with Ada's things. */
  const real = (key: string, body?: object) => {
    const [method, path] = key.split(" ") as [string, string];
    const id = path.includes("attachments") ? image : path.includes("/api/photos") ? picture : path.includes("/api/shares") ? share.id : path.includes("/remote/devices") ? remote.device_id : path.includes("/api/remote") ? remote.id : path.includes("/api/notifications") ? device : path.includes("/api/keys") ? apiKey : path.includes("/api/artifacts") ? artifact : path.includes("/nodes/") ? s.app.nodes.all()[0]!.id : a.id;
    const query = path.endsWith("search") ? "?q=secret" : path.endsWith("site-icon") ? "?host=example.com" : path.endsWith("/files") ? "?id=x" : path.endsWith("/output") ? "?program=bg-1" : path.endsWith("/photos") ? `?message=${c.messageId}&query=x` : "";
    return { method, path: path.replace(":set/:z/:x/:y", "s/0/0/0").replace(":chat", c.id).replace(":id", id).replace(":n", "0").replace(":person", share.person).replace(":token", download).replace(":key", apiKey) + query, body: body && JSON.parse(JSON.stringify(body).replace("MESSAGE", c.messageId).replace("FILE", file)) };
  };
  const dump = () => JSON.stringify(["users", "chats", "messages", "attachments", "sign_in_methods", "runs", "files", "photo_sets", "shares", "share_people", "downloads", "remote_sessions", "push_devices", "notification_settings", "api_keys", "artifacts", "artifact_versions", "usage", "usage_lines", "models", "settings", "nodes", "node_changes"].map((t) => s.app.store.db.query(`SELECT * FROM ${t} ORDER BY 1`).all()));
  const setUp = async () => {
    s = new Site();
    a = await s.admin();
    apiKey = (await a.post("/api/keys", { name: "Laptop" })).body.key.id;
    b = await s.guest(a, "Bo");
    c = await a.chat("secret");
    remote = new RemoteRows(s.app.store.db).seenNow(a.id, { id: "d".repeat(32), name: "PC", os: "linux" }, { id: "one", name: "A session", folder: "~" });
    const devices = new NotificationStore(s.app.store.db);
    devices.add(a.id, s.app.accounts.session(a.cookie.split("=")[1]!)!.session, { endpoint: "https://fcm.googleapis.com/x", p256dh: "", auth: "" }, "Phone");
    device = devices.devices(a.id)[0]!.id;
    image = (await a.get(`/api/chats/${c.id}`)).body.messages[0].attachments[0].id;
    const item = { url: "https://example.org/a.png", title: "A", page: "https://example.org/", width: 400, height: 300 };
    picture = s.app.store.addPhotoSet({ chat_id: c.id, message_id: c.messageId, query: "a", items: JSON.stringify([item]) }).id;
    writeFileSync(join(s.dir, "photos", `${picture}-0`), drawPng(400, 300));
    const add = (path: string) => s.app.store.addFileRow(c.id, c.messageId, { path, op: "write", content: "secret text", size: 11, lines: 1, versions: true, ref: null }).id;
    const { body } = await a.post(`/api/chats/${c.id}/shares`, { file: add("a.md"), access: "people" });
    share = { id: body.share.id, person: (await a.post(`/api/shares/${body.share.id}/people`, { email: "cleo@example.com" })).body.share.people[0].id };
    file = add("b.md");
    download = new Downloads(s.app.store.db, () => s.time.now).add({ user_id: a.id, chat_id: c.id, path: "b.md", file_id: file, upload_id: null }).token;
    const own = new Artifacts(s.app.store.db);
    artifact = own.create(a.id, { content: "secret", name: "a.md", source: { kind: "key", key: apiKey } }).id;
    own.update(a.id, artifact, 1, { content: "secret 2", source: { kind: "key", key: apiKey } });
  };

  test("has a rule here, the same as in the code", async () => {
    await setUp();
    const inCode: Record<string, string> = Object.fromEntries(s.app.routes.map((r) => [`${r.method} ${r.path}`, r.rule]));
    const here = Object.fromEntries(Object.entries(ROUTES).map(([k, r]) => [k, r.rule === "own-data" || (r.rule === "own-thing" && !k.includes(":chat")) ? "signed-in" : r.rule === "own-thing" ? "own-chat" : r.rule]));
    expect(inCode).toEqual(here);
  });

  test("without a session, with a made-up or an ended one: 401, and nothing changes", async () => {
    await setUp();
    const ended = s.browser();
    await ended.signIn("bo@example.com");
    const cookie = ended.cookie;
    await ended.post("/api/sign-out", {});
    const before = dump();
    for (const [key, r] of Object.entries(ROUTES)) {
      if (r.rule === "anyone" || r.rule === "api-key") continue;
      for (const k of ["", `chat-session=${"A".repeat(43)}`, cookie, `chat-session=${"x".repeat(9000)}`]) {
        const x = s.browser();
        x.cookie = k;
        const q = real(key, r.body);
        const got = await x.ask(q.method, q.path, q.body);
        expect([key, got.status, got.body]).toEqual([key, 401, { error: { message: "Your session has ended. Sign in to go on." } }]);
      }
    }
    expect(dump()).toBe(before);
  });

  test("with another person's session: 404 for things, 403 for what admins do, and nothing changes", async () => {
    await setUp();
    const before = dump();
    for (const [key, r] of Object.entries(ROUTES)) {
      if (r.rule !== "own-thing" && r.rule !== "admin") continue;
      const q = real(key, r.body);
      const got = await b.ask(q.method, q.path, q.body);
      expect([key, got.status]).toEqual([key, r.rule === "admin" ? 403 : 404]);
      // The same as for something that never was.
      if (r.rule === "own-thing") expect(got.body).toEqual((await b.ask(q.method, q.path.replace(c.id, "nothing").replace(image, "nothing").replace(picture, "nothing").replace(share.id, "nothing").replace(apiKey, "nothing").replace(artifact, "nothing").replace(remote.id, "nothing").replace(remote.device_id, "nothing").replace(device, "nothing").replace(download, "nothing"), q.body)).body);
    }
    expect(dump()).toBe(before);
    // The owner gets all of them.
    for (const [key, r] of Object.entries(ROUTES)) {
      if (r.rule !== "own-thing" || /files|remote|notifications|approval|DELETE/.test(key)) continue; // (no question waits there: 409)
      const q = real(key, r.body);
      const got = await a.raw(q.method, q.path, q.body ? { headers: { "content-type": "application/json" }, body: JSON.stringify(q.body) } : {});
      expect([key, got.ok]).toEqual([key, true]);
      await got.arrayBuffer();
      await until(() => !s.app.runs.isBusy(c.id));
    }
  });

  test("lists, search, images in a message and other ids of someone else", async () => {
    await setUp();
    const files = (id: string) => b.get(id);
    expect((await files("/api/chats")).body.chats).toEqual([]);
    expect((await files("/api/chats/search?q=secret")).body.results).toEqual([]);
    expect((await a.get("/api/chats/search?q=secret")).body.results).toHaveLength(1);
    expect((await b.raw("GET", "/api/site-icon?host=example.com")).status).toBe(204);
    // In Bo's own chat, but pointing at Ada's things.
    const mine = await b.chat("mine");
    const loose = await a.upload();
    const use = (path: string, body: object) => b.post(`/api/chats/${mine.id}/${path}`, body);
    expect((await use("messages", { text: "x", parentId: mine.messageId, attachments: [loose] })).body.error.message).toStartWith("A file isn't here any more");
    expect((await use("messages", { text: "x", parentId: c.messageId })).status).toBe(400);
    for (const p of ["retry", "switch", "branch"]) expect((await use(p, { messageId: c.messageId })).status).toBe(400);
    const r = await use("messages", { text: "x", parentId: null, edit: true, copyAttachmentsFrom: c.userMessageId });
    expect(r.status).toBe(202);
    await until(() => !s.app.runs.isBusy(mine.id));
    expect((await b.get(`/api/chats/${mine.id}`)).body.messages[0].attachments).toEqual([]);
  });

  test("an image is asked for again each time, so the next person on this browser doesn't get it", async () => {
    await setUp();
    const r = await a.raw("GET", `/api/attachments/${image}`);
    expect(r.headers.get("cache-control")).toBe("private, no-cache");
    const again = { headers: { "if-none-match": r.headers.get("etag")! } };
    expect((await a.raw("GET", `/api/attachments/${image}`, again)).status).toBe(304);
    expect((await b.raw("GET", `/api/attachments/${image}`, again)).status).toBe(404);
  });

  test("the page and the frame page are the same for everyone; nothing else is open", async () => {
    await setUp();
    writeFileSync(join(s.dir, "index.html"), "<title>page</title>");
    const x = s.browser();
    for (const p of ["/", "/c/abc", "/settings/people", `/c/${c.id}`]) expect(await (await x.raw("GET", p)).text()).toBe("<title>page</title>");
    expect((await x.raw("GET", "/widget-frame")).status).toBe(200);
    expect((await x.raw("GET", "/api/nothing")).status).toBe(404);
    expect((await x.raw("DELETE", "/api/session")).status).toBe(405);
    for (const p of ["/api//chats", "/api/chats/", "/API/chats", `/api/chats/${c.id}/`, `/api/chats/${c.id}%2f`]) expect((await x.raw("GET", p)).ok && p.startsWith("/api/")).toBe(false);
  });
});

describe("requests from other sites", () => {
  test("a forged Origin is refused on every changing route, signed in or not", async () => {
    const s = new Site();
    const a = await s.admin();
    const host = s.base.slice("http://".length);
    const port = Number(host.split(":")[1]);
    const from = async (headers: Record<string, string>) => (await a.post("/api/chats", {}, headers)).status;
    for (const origin of ["https://evil.example", "null", "", "http://127.0.0.1", `http://127.0.0.1:${port + 1}`, `http://127.0.0.1.evil.example:${port}`, `http://evil.example/${host}`]) expect([origin, await from({ origin })]).toEqual([origin, 403]);
    for (const site of ["cross-site", "same-site"]) expect(await from({ "sec-fetch-site": site })).toBe(403);
    expect(await from({ origin: s.base })).toBe(201);
    expect(await from({ "sec-fetch-site": "same-origin" })).toBe(201);
    for (const r of s.app.routes) {
      if (r.method === "GET" || r.rule === "api-key") continue; // no cookie opens those, so there is nothing to forge
      expect([r.path, (await a.ask(r.method, r.path.replace(/:\w+/, "x"), {}, { origin: "https://evil.example" })).status]).toEqual([r.path, 403]);
    }
    // A form can't send JSON.
    expect((await a.raw("POST", "/api/chats", { headers: { "content-type": "text/plain" }, body: "{}" })).status).toBe(415);
  });

  test("over HTTPS the page's own address is the HTTPS one", async () => {
    const s = new Site({ https: true });
    const host = s.base.slice("http://".length);
    const setup = (origin: string) => s.browser().post("/api/setup", {}, { origin });
    expect((await setup(`http://${host}`)).status).toBe(403);
    expect((await setup(`https://${host}`)).status).toBe(400);
  });
});

describe("guessing", () => {
  test("too many wrong tries on an account from one address: a wait, which a right password then ends", async () => {
    const s = new Site();
    await s.admin();
    s.time.clock += DAY;
    const b = s.browser();
    for (let i = 0; i < 5; i++) expect((await b.signIn("ada@example.com", "wrong password")).status).toBe(403);
    const r = await b.signIn("ada@example.com");
    expect([r.status, r.body.error.message, r.headers.get("retry-after")]).toEqual([429, "Too many wrong tries. Try again in 2 seconds.", "2"]);
    s.time.clock += 2000;
    expect((await b.signIn("ada@example.com")).status).toBe(200);
    expect((await b.signIn("ada@example.com", "wrong password")).status).toBe(403);
  });

  test("many at once count too, and for an account that doesn't exist it's the same", async () => {
    const s = new Site();
    await s.admin();
    for (const email of ["ada@example.com", "nobody@example.com"]) {
      const rs = await Promise.all(Array.from({ length: 12 }, () => s.browser().signIn(email, "wrong password")));
      expect(rs.map((r) => r.status).sort()).toEqual([...Array(5).fill(403), ...Array(7).fill(429)]);
    }
  });

  test("the current password can't be guessed either", async () => {
    const s = new Site();
    const a = await s.admin();
    const guess = () => a.post("/api/account/password", { current: "wrong password", password: "another password" });
    for (let i = 0; i < 5; i++) expect((await guess()).status).toBe(403);
    expect((await guess()).status).toBe(429);
  });

  test("the three counts", () => {
    let now = 0;
    const t = new Throttle(() => now);
    const fail = (account: string, address: string) => t.begin(account, address).waitMs;
    const pass = (account: string, address: string) => {
      const r = t.begin(account, address);
      if (!("passed" in r)) throw new Error("has to wait");
      r.passed();
    };
    // One address on one account: doubles, up to 15 minutes.
    pass("ada", "home");
    const waits: number[] = [];
    for (let i = 0; i < 16; i++) {
      while (fail("ada", "attacker") > 0) now += 500; // as soon as it's possible
      waits.push(fail("ada", "attacker"));
    }
    expect(waits.slice(0, 5)).toEqual([0, 0, 2000, 4000, 8000]); // two tries in each of the first rounds
    expect(Math.max(...waits)).toBe(15 * 60_000);
    // From everywhere: 30 s at most, and never for an address she has signed in from.
    for (let i = 0; i < 300; i++) fail("ada", `bot${i}`);
    const w = fail("ada", "somewhere new");
    expect(w).toBeGreaterThan(0);
    expect(w).toBeLessThanOrEqual(30_000);
    pass("ada", "home");
    // One address on many accounts.
    let k = 0;
    while (fail(`u${k}`, "spray") === 0) k++;
    expect(k).toBe(30);
    // An hour later it's forgotten.
    now += 60 * 60_000;
    expect(fail("ada", "attacker")).toBe(0);
  });

  test("a server that is too busy doesn't count against anyone, and only two hashes run at once", async () => {
    const p = new Passwords();
    const rs = await Promise.allSettled(Array.from({ length: 40 }, () => p.hash("x")));
    expect(rs.filter((r) => r.status === "fulfilled").length).toBeLessThanOrEqual(18);
    expect(rs.filter((r) => r.status === "rejected").every((r) => (r as PromiseRejectedResult).reason instanceof Busy)).toBe(true);
    expect(await p.matches("x", await p.hash("x"))).toBe(true); // and it goes on afterwards
  }, 20_000);

  test("whose address: the connection's, or the proxy's header if the config names it", async () => {
    const req = (h: Record<string, string>) => new Request("http://x/", { headers: h });
    const h = { "x-forwarded-for": "9.9.9.9, 1.2.3.4" };
    expect(clientAddress(req(h), "10.0.0.1", undefined)).toBe("10.0.0.1");
    expect(clientAddress(req(h), "10.0.0.1", "X-Forwarded-For")).toBe("1.2.3.4"); // the last: the proxy added it
    expect(clientAddress(req({}), "::ffff:10.0.0.1", "X-Forwarded-For")).toBe("10.0.0.1");
    expect(clientAddress(req({}), "2001:db8:1:2:3::4", undefined)).toBe(clientAddress(req({}), "2001:db8:1:2:ffff::1", undefined));
    expect(clientAddress(req({}), "2001:db8:1:2::4", undefined)).not.toBe(clientAddress(req({}), "2001:db8:1:3::4", undefined));
    expect(clientAddress(req({ "cf-connecting-ip": "junk; drop" }), "10.0.0.1", "CF-Connecting-IP")).toBe("unknown");
    // A forged header doesn't give more tries.
    const s = new Site();
    await s.admin();
    const status = [];
    for (let i = 0; i < 6; i++) status.push((await s.browser().post("/api/sign-in", { email: "ada@example.com", password: "wrong password" }, { "x-forwarded-for": `1.1.1.${i}` })).status);
    expect(status.at(-1)).toBe(429);
  });
});

test("emails: the same without case, spaces around them and look-alike letters", () => {
  expect(emailKey(" Ada@Example.COM ")).toBe("ada@example.com");
  expect(emailKey("ａｄａ@example.com")).toBe("ada@example.com");
  expect(emailKey("ada+x@example.com")).not.toBe(emailKey("ada@example.com"));
});

test("nothing secret or personal goes into the log", async () => {
  const lines: string[] = [];
  const spies = (["log", "warn", "error"] as const).map((k) => spyOn(console, k).mockImplementation((...x) => void lines.push(x.join(" "))));
  const s = new Site();
  const a = await s.admin();
  const b = await s.guest(a, "Bo");
  const { password } = (await a.post("/api/admin/people", { name: "Cleo", email: "cleo@example.com" })).body;
  await b.signIn("bo@example.com", "wrong password");
  await s.browser().signIn("cleo@example.com", password);
  await a.ask("DELETE", `/api/admin/people/${b.id}`);
  // Also when something breaks.
  s.app.store.db.exec("DROP TABLE sign_in_methods");
  expect((await s.browser().signIn("cleo@example.com", password)).status).toBe(500);
  spies.forEach((x) => x.mockRestore());
  const all = lines.join("\n");
  expect(all).toContain("setup: OPEN for 300 s");
  expect(all).toContain("request failed: POST /api/sign-in");
  expect(all).not.toMatch(/example\.com|Ada|Bo\b|Cleo|password|chat-session/);
  expect(all).not.toContain(password);
  expect(all).not.toContain(a.cookie.split("=")[1]!);
});
