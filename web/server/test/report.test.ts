// The usage pages' API (INF-9): sums, comparisons, prices, who may see what; the models' cards and the server's settings.

import { Database } from "bun:sqlite";
import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import type { Subprocess } from "bun";
import { createApp, type App } from "../src/app.ts";
import { parseConfig } from "../src/config.ts";
import { type Count, type Use } from "../src/usage/ledger.ts";
import { Ledger } from "../src/usage/ledger.ts";
import { addUser, fetchAs } from "./helpers.ts";

const KEY = "test-key-0123456789abcdef";
const MODEL = "mock-nemochonk_mxfp4";
const SMALL = "mock-mini_q8";
let mock: Subprocess;
let nodeUrl = "";
const root = mkdtempSync(join(tmpdir(), "web-report-"));
const open = new Set<Site>();

beforeAll(async () => {
  mock = Bun.spawn(["bun", resolve(import.meta.dir, "../../dev/mock-node.ts"), "--port", "0"], {
    env: { ...process.env, MOCK_NODE_KEY: KEY, MOCK_TOKENS_PER_S: "1500", MOCK_SLOTS: "1" }, stdout: "pipe", stderr: "inherit",
  });
  const reader = (mock.stdout as ReadableStream<Uint8Array>).getReader();
  nodeUrl = /listening on (http:\/\/\S+)/.exec(new TextDecoder().decode((await reader.read()).value))![1]!;
  reader.releaseLock();
  writeFileSync(join(root, "key"), KEY, { mode: 0o600 });
});
afterEach(async () => {
  for (const s of [...open]) await s.stop();
});
afterAll(() => {
  mock?.kill();
  rmSync(root, { recursive: true, force: true });
});

class Site {
  static n = 0;
  now = Date.parse("2026-12-22T19:30:00Z"); // 14:30 in Toronto
  readonly app: App;
  readonly server: ReturnType<typeof Bun.serve>;
  constructor(raw: object = {}, readonly dir = join(root, `s${Site.n++}`)) {
    const config = parseConfig({ node: { url: nodeUrl, key_file: join(root, "key"), model: MODEL }, data_dir: dir, web_tools: "off", ...raw }, (p) => readFileSync(p, "utf8"));
    this.app = createApp(config, { flushMs: 20, keepMs: 20, now: () => this.now });
    this.server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: (q, s) => this.app.fetch(q, s) });
    open.add(this);
  }
  async stop() {
    if (!open.delete(this)) return;
    this.server.stop(true);
    await this.app.shutdown();
  }
  as(name: string, role: "admin" | "user" = "user") {
    const f = fetchAs(this.app, name, role);
    const id = this.app.store.db.query<{ id: string }, [string]>("SELECT id FROM users WHERE name = ?").get(name)!.id;
    const ask = async (method: string, path: string, body?: unknown) => {
      const r = await f(`http://127.0.0.1:${this.server.port}${path}`, { method, ...(body === undefined ? {} : { headers: { "content-type": "application/json" }, body: JSON.stringify(body) }) });
      return { status: r.status, body: (await r.json()) as any };
    };
    return { id, get: (p: string) => ask("GET", p), patch: (p: string, b: unknown) => ask("PATCH", p, b), post: (p: string, b: unknown) => ask("POST", p, b) };
  }
  /** Something used at a time. */
  use(at: string, use: Partial<Use>, c: Partial<Count> = {}) {
    new Ledger(this.app.store.db, () => Date.parse(at)).open({ category: "chat", model: MODEL, ...use })({ input: 100, cached: 0, output: 10, thinking: null, estimated: false, ...c });
  }
}
const until = async (what: () => unknown | Promise<unknown>, ms = 8000) => {
  for (const end = Date.now() + ms; Date.now() < end; await Bun.sleep(5)) if (await what()) return;
  throw new Error("timed out");
};
const TZ = "tz=America/Toronto";

describe("one's own use", () => {
  test("sums, by category and by hour or day, in the viewer's time zone", async () => {
    const s = new Site();
    const [ada, bo] = [s.as("Ada"), s.as("Bo")];
    s.use("2026-12-22T04:59:00Z", { person: ada.id }); // 23:59 the day before in Toronto
    s.use("2026-12-22T05:00:00Z", { person: ada.id }, { input: 1000, cached: 400, disk: 150, output: 50 }); // 0:00
    s.use("2026-12-22T19:00:00Z", { person: ada.id, category: "title" }, { input: 30, output: 5, estimated: true }); // 14:00
    s.use("2026-12-22T19:00:00Z", { person: bo.id }, { input: 7777 });
    const { body: day } = await ada.get(`/api/usage?period=today&${TZ}`);
    expect(day).toMatchObject({ from: "2026-12-22", to: "2026-12-22", unit: "hour", tz: "America/Toronto", everUsed: true, anyPrices: false });
    expect(day.total).toEqual({ tokens: 1085, requests: 2, input: 1030, cached: 400, disk: 150, output: 55, estimated: 1, first: null, value: { usd: null, unpriced: 1085 } });
    expect(day.categories.map((c: any) => [c.id, c.tokens, c.requests])).toEqual([["chat", 1050, 1], ["title", 35, 1]]);
    expect(day.series).toHaveLength(24);
    expect(day.series.map((x: any, i: number) => [i, x.tokens]).filter((x: any) => Object.keys(x[1]).length)).toEqual([[0, { chat: 1050 }], [14, { title: 35 }]]);
    // The same moment is another day elsewhere.
    expect((await ada.get("/api/usage?period=today&tz=UTC")).body.total.tokens).toBe(1195);
    const { body: week } = await ada.get(`/api/usage?period=7d&${TZ}`);
    expect(week.series.map((x: any) => x.tokens)).toEqual([{}, {}, {}, {}, {}, { chat: 110 }, { chat: 1050, title: 35 }]);
    expect(week.total.tokens).toBe(1195);
    expect(JSON.stringify(week)).not.toMatch(/7777|Bo/);
  });

  test("the day the clock is set back has 25 hours, and nothing gets lost or counted twice", async () => {
    const s = new Site();
    const ada = s.as("Ada");
    for (let h = 0; h < 48; h++) s.use(new Date(Date.parse("2026-10-31T16:00:00Z") + h * 3_600_000).toISOString(), { person: ada.id });
    const get = async (q: string) => (await ada.get(`/api/usage?period=custom&${q}&${TZ}`)).body;
    const day = await get("from=2026-11-01&to=2026-11-01");
    expect(day.series).toHaveLength(25);
    expect(day.total.requests).toBe(25);
    expect((await get("from=2026-10-31&to=2026-11-02")).series.map((x: any) => x.tokens.chat)).toEqual([12 * 110, 25 * 110, 11 * 110]);
  });

  test("against the period before, only where that is fair", async () => {
    const s = new Site();
    const ada = s.as("Ada");
    const before = async (p: string) => (await ada.get(`/api/usage?period=${p}&${TZ}`)).body.before;
    expect((await ada.get("/api/usage")).body).toMatchObject({ everUsed: false, before: null, total: { tokens: 0, requests: 0 }, categories: [] });
    s.use("2026-12-21T19:00:00Z", { person: ada.id });
    s.use("2026-12-22T15:00:00Z", { person: ada.id });
    expect(await before("today")).toBeNull(); // she only began yesterday
    s.use("2026-12-01T15:00:00Z", { person: ada.id }, { input: 90, output: 10 });
    s.use("2026-12-21T19:45:00Z", { person: ada.id }); // later than now yesterday: not compared
    expect(await before("today")).toBe(110);
    expect(await before("7d")).toBeNull(); // nothing used then
    expect(await before("all")).toBeNull();
  });

  test("API keys are listed one by one, by their name", async () => {
    const s = new Site();
    const ada = s.as("Ada");
    s.use("2026-12-22T15:00:00Z", { person: ada.id, category: "key", key: { id: "k1", name: "Laptop" } });
    s.use("2026-12-22T15:00:00Z", { person: ada.id, category: "key", key: { id: "k2", name: "Server" } }, { input: 500 });
    const { body } = await ada.get(`/api/usage?period=today&${TZ}`);
    expect(body.categories.map((c: any) => [c.id, c.kind, c.name, c.tokens])).toEqual([["key:k2", "key", "Server", 510], ["key:k1", "key", "Laptop", 110]]);
    expect(body.series[10].tokens).toEqual({ "key:k1": 110, "key:k2": 510 });
  });

  test("a wrong period or zone is refused", async () => {
    const ada = new Site().as("Ada");
    for (const q of ["period=x", "period=custom", "period=custom&from=2026-02-30&to=2026-03-01", "period=custom&from=2026-03-02&to=2026-03-01", "period=custom&from=2000-01-01&to=2026-01-01", "tz=Nowhere", `tz=${"x".repeat(500)}`]) {
      expect([q, (await ada.get(`/api/usage?${q}`)).status]).toEqual([q, 400]);
    }
  });
});

describe("what it would have cost", () => {
  test("cached input at its own price, today's prices for the past too, models without one named", async () => {
    const s = new Site();
    const [boss, ada] = [s.as("Boss", "admin"), s.as("Ada")];
    await boss.get("/api/admin/models"); // the node is asked for its models
    s.use("2026-06-01T15:00:00Z", { person: ada.id }, { input: 1_000_000, cached: 600_000, output: 100_000 });
    s.use("2026-12-01T15:00:00Z", { person: ada.id, model: SMALL }, { input: 1000, output: 0 });
    const value = async () => (await ada.get("/api/usage?period=all")).body.total.value;
    expect(await value()).toEqual({ usd: null, unpriced: 1_101_000 });
    expect((await boss.patch("/api/admin/models", { id: MODEL, prices: { input: 2, cached: 0.5, output: 10 } })).status).toBe(200);
    expect(await value()).toEqual({ usd: expect.closeTo(0.8 + 0.3 + 1, 9), unpriced: 1000 });
    await boss.patch("/api/admin/models", { id: MODEL, prices: { input: 4, cached: 0.5, output: 10 } });
    expect((await value()).usd).toBeCloseTo(1.6 + 0.3 + 1, 9);
    // The stretches of the chart add up to it.
    const all = (await ada.get("/api/usage?period=all")).body;
    expect(all.series.reduce((n: number, x: any) => n + (x.usd ?? 0), 0)).toBeCloseTo(all.total.value.usd, 9);
    await boss.patch("/api/admin/models", { id: MODEL, prices: null });
    expect((await value()).usd).toBeNull();
  });
});

describe("the average time to the first token", () => {
  test("of chats and API keys that say it: not of titles, old rows or what was refused", async () => {
    const s = new Site();
    const [boss, ada, bo] = [s.as("Boss", "admin"), s.as("Ada"), s.as("Bo")];
    const went = (person: string, category: Use["category"], first: number | null, counts = true) =>
      new Ledger(s.app.store.db, () => Date.parse("2026-12-22T15:00:00Z")).open({ category, model: MODEL, person, ...(category === "key" ? { key: { id: "k1", name: "Laptop" } } : {}) })(
        { input: 100, cached: 0, output: 10, thinking: null, estimated: false }, { counts, outcome: counts ? "done" : "failed", waited: 0, first, paused: 0, wrote: 1, took: 9 });
    s.use("2026-12-22T15:00:00Z", { person: ada.id }); // from before times were kept
    expect((await ada.get("/api/usage?period=today")).body.total.first).toBeNull();
    went(ada.id, "chat", 1000);
    went(ada.id, "key", 2001);
    went(ada.id, "title", 5);
    went(ada.id, "chat", null, false);
    went(bo.id, "chat", 9000);
    expect((await ada.get("/api/usage?period=today")).body.total).toMatchObject({ requests: 4, first: { ms: 1501, n: 2 } });
    const { body } = await boss.get("/api/admin/usage?period=today");
    expect(body.total.first).toEqual({ ms: 4000, n: 3 });
    expect(Object.fromEntries(body.people.map((p: any) => [p.name, p.first]))).toEqual({ Boss: null, Ada: { ms: 1501, n: 2 }, Bo: { ms: 9000, n: 1 } });
    expect((await boss.get("/api/admin/usage?period=custom&from=2026-12-01&to=2026-12-02")).body.total.first).toBeNull();
  });
});

describe("everyone's use, for admins", () => {
  test("the ranking, people without use, removed accounts, and one person's page", async () => {
    const s = new Site();
    const [boss, ada, bo, cleo] = [s.as("Boss", "admin"), s.as("Ada"), s.as("Bo"), s.as("Cleo")];
    s.use("2026-12-20T15:00:00Z", { person: ada.id }, { input: 500 });
    s.use("2026-12-20T15:00:00Z", { person: bo.id }, { input: 900 });
    s.use("2026-12-21T15:00:00Z", { person: bo.id, category: "key", key: { id: "k1", name: "Laptop" } });
    s.use("2026-12-21T15:00:00Z", { person: bo.id, category: "key", key: { id: "k2", name: "Server" } });
    s.use("2026-01-21T15:00:00Z", { person: cleo.id });
    s.use("2026-12-19T15:00:00Z", { person: cleo.id }, { input: 50 });
    s.app.accounts.remove(cleo.id);
    const dee = s.as("Dee");
    const { body } = await boss.get(`/api/admin/usage?period=7d&${TZ}`);
    expect(body.total.tokens).toBe(510 + 910 + 220 + 60);
    expect(body.categories.map((c: any) => [c.id, c.name, c.tokens])).toEqual([["chat", null, 1480], ["key", null, 220]]); // keys together
    expect(Object.fromEntries(body.people.map((p: any) => [p.name, [p.tokens, p.lastUse]]))).toEqual({
      Boss: [0, null], Ada: [510, Date.parse("2026-12-20T15:00:00Z")], Bo: [1130, Date.parse("2026-12-21T15:00:00Z")], Dee: [0, null],
    });
    expect(body.removed).toMatchObject({ tokens: 60, requests: 1 });
    expect(body.people.reduce((n: number, p: any) => n + p.tokens, 0) + body.removed.tokens).toBe(body.total.tokens);

    const one = (await boss.get(`/api/admin/usage/${bo.id}?period=7d&${TZ}`)).body;
    expect(one.person).toMatchObject({ id: bo.id, name: "Bo", role: "user" });
    const own = (await bo.get(`/api/usage?period=7d&${TZ}`)).body;
    expect({ ...one, person: undefined }).toEqual({ ...own, person: undefined }); // the same as their own page
    expect(own.categories.map((c: any) => c.id)).toEqual(["chat", "key:k1", "key:k2"]);
    expect((await boss.get(`/api/admin/usage/removed?period=all&${TZ}`)).body).toMatchObject({ person: null, total: { tokens: 170 } });
    expect((await boss.get(`/api/admin/usage/${dee.id}`)).body).toMatchObject({ everUsed: false, total: { tokens: 0 } });
    expect((await boss.get(`/api/admin/usage/${cleo.id}`)).status).toBe(404);
  });

  test("not for others, not even about themselves", async () => {
    const s = new Site();
    const [ada, bo] = [s.as("Ada"), s.as("Bo")];
    s.use("2026-12-20T15:00:00Z", { person: bo.id });
    for (const p of ["", `/${bo.id}`, `/${ada.id}`, "/removed"]) expect((await ada.get(`/api/admin/usage${p}`)).status).toBe(403);
    expect((await ada.get(`/api/usage?period=all&person=${bo.id}&id=${bo.id}`)).body.total.tokens).toBe(0);
  });

  test("a chat in the app shows up, numbers only", async () => {
    const s = new Site();
    const [boss, ada] = [s.as("Boss", "admin"), s.as("Ada")];
    s.now = Date.now();
    const { chat } = (await ada.post("/api/chats", { incognito: true })).body;
    await ada.post(`/api/chats/${chat.id}/messages`, { text: "my secret /short" });
    await until(async () => !(await ada.get(`/api/chats/${chat.id}`)).body.run);
    const { body } = await boss.get(`/api/admin/usage/${ada.id}?period=today&${TZ}`);
    expect(body.categories.map((c: any) => [c.id, c.requests])).toEqual([["chat", 1], ["title", 1]]);
    expect(JSON.stringify(body)).not.toMatch(/secret|incognito/);
    expect(JSON.stringify(body)).not.toContain(chat.id);
  });
});

describe("the models' cards", () => {
  test("what the node says, and what the admin adds; kept when the node is off", async () => {
    const s = new Site();
    const [boss, ada] = [s.as("Boss", "admin"), s.as("Ada")];
    s.use("2026-12-20T15:00:00Z", { model: MODEL }, { input: 290 });
    s.use("2026-12-20T15:00:00Z", { model: "gone" }, { input: 90 });
    const { body } = await boss.get("/api/admin/models");
    expect(body.shareDays).toBe(30);
    expect(body.models).toHaveLength(2);
    expect(body.models[0]).toEqual({ id: MODEL, name: null, publicId: MODEL, maxContext: 204800, images: true, tools: true, thinking: ["Instant", "Low", "High", "Max"], prices: null, state: "online", nodes: ["mock-node"], tokens: 300, share: 0.75 });
    expect(body).toMatchObject({ chosen: MODEL, current: MODEL });
    expect(body.models[1]).toMatchObject({ id: SMALL, images: false, tools: true, thinking: [], state: "offline", tokens: 0, share: 0 });

    const r = await boss.patch("/api/admin/models", { id: MODEL, name: "  Big  one ", prices: { input: 0.3, cached: 0.03, output: 1.2 } });
    expect(r.body.models[0]).toMatchObject({ name: "Big one", publicId: "big-one", prices: { input: 0.3, cached: 0.03, output: 1.2 }, state: "online" });
    expect((await ada.get("/api/bootstrap")).body.node).toMatchObject({ model: MODEL, modelName: "Big one" }); // everyone sees the name
    expect(JSON.stringify((await ada.get("/api/bootstrap")).body)).not.toContain("prices");
    await boss.patch("/api/admin/models", { id: MODEL, prices: { input: 0.4, cached: 0.03, output: 1.2 } });
    expect((await boss.patch("/api/admin/models", { id: MODEL, name: "" })).body.models[0]).toMatchObject({ name: null, prices: { input: 0.4 } });
    await boss.patch("/api/admin/models", { id: MODEL, name: "Big one" });
    await s.stop();

    // The config's node only counted the first time.
    const db = new Database(join(s.dir, "web.sqlite"));
    db.exec("UPDATE nodes SET address = 'http://127.0.0.1:1', place = '127.0.0.1:1'");
    db.close();
    const off = new Site({}, s.dir);
    const again = (await off.as("Other", "admin").get("/api/admin/models")).body.models;
    expect(again.map((m: any) => [m.name, m.state, m.prices?.input])).toEqual([["Big one", "offline", 0.4], [null, "offline", undefined]]);
  });

  test("wrong names and prices are refused, with the field, and change nothing", async () => {
    const boss = new Site().as("Boss", "admin");
    await boss.get("/api/admin/models");
    const bad = async (c: object) => { const r = await boss.patch("/api/admin/models", { id: MODEL, ...c }); return [r.status, r.body.error.field]; };
    const p = { input: 1, cached: 0.1, output: 2 };
    for (const v of [-1, "1", NaN, Infinity, 10_001, {}, true]) expect(await bad({ prices: { ...p, output: v } })).toEqual([400, "output"]);
    expect(await bad({ prices: { ...p, cached: null } })).toEqual([400, "cached"]);
    expect(await bad({ prices: { ...p, cached: 1.5 } })).toEqual([400, "cached"]);
    expect(await bad({ prices: 5 })).toEqual([400, "input"]);
    expect(await bad({ name: "x".repeat(61), prices: p })).toEqual([400, "name"]);
    expect((await boss.patch("/api/admin/models", { id: "nothing", name: "x" })).status).toBe(404);
    expect((await boss.get("/api/admin/models")).body.models[0]).toMatchObject({ name: null, prices: null });
  });
});

describe("the server's settings", () => {
  test("the app's name: for installing it and for signing in, kept over a restart", async () => {
    const ui = mkdtempSync(join(root, "ui-"));
    writeFileSync(join(ui, "index.html"), '<!doctype html><meta name="apple-mobile-web-app-title" content="HIC" /><title>t</title>');
    writeFileSync(join(ui, "app.webmanifest"), JSON.stringify({ name: "HIC", short_name: "HIC", display: "standalone" }));
    const s = new Site({ ui_dir: ui });
    const boss = s.as("Boss", "admin");
    const set = async (v: unknown) => { const r = await boss.patch("/api/admin/settings", { appName: v }); return r.status === 200 ? r.body.settings.appName.value : r.body.error.field; };
    // (As somebody who isn't signed in: the browser asks for the manifest without a cookie.)
    const seen = async (x: Site) => {
      const get = (p: string) => fetch(`http://127.0.0.1:${x.server.port}${p}`);
      const m = await get("/app.webmanifest"), page = await (await get("/c/abc")).text();
      return [((await m.json()) as any).name, /title" content="([^"]*)"/.exec(page)![1], ((await (await get("/api/session")).json()) as any).product, m.headers.get("content-type")];
    };
    const type = "application/manifest+json";
    expect(await seen(s)).toEqual(["HIC", "HIC", "HIC", type]);
    for (const v of ["", "  ", "\u200b", 5, true, "x".repeat(41)]) expect(await set(v)).toBe("appName");
    expect(await set(" chat.\n example.com ")).toBe("chat. example.com");
    expect(await set("chat.example.com")).toBe("chat.example.com");
    expect(await seen(s)).toEqual(["chat.example.com", "chat.example.com", "chat.example.com", type]);
    await s.stop();
    const again = new Site({ ui_dir: ui }, s.dir);
    expect((await seen(again))[0]).toBe("chat.example.com");
    const other = again.as("Other", "admin");
    expect((await other.patch("/api/admin/settings", { appName: '"><script>$&' })).status).toBe(200);
    expect((await seen(again)).slice(0, 2)).toEqual(['"><script>$&', "&quot;&gt;&lt;script&gt;$&amp;"]);
    expect((await other.patch("/api/admin/settings", { appName: null })).body.settings.appName).toEqual({ value: "HIC", first: "HIC", max: 40 });
  });

  test("the slice length: from the config until an admin sets it, kept over a restart", async () => {
    const s = new Site();
    const boss = s.as("Boss", "admin");
    expect((await boss.get("/api/admin/settings")).body).toMatchObject({ settings: { sliceTokens: { value: 2048, first: 2048, min: 64, max: 65536 } }, tokensPerS: null });
    const set = async (v: unknown) => { const r = await boss.patch("/api/admin/settings", { sliceTokens: v }); return r.status === 200 ? r.body.settings.sliceTokens.value : r.body.error.field; };
    for (const v of [63, 65537, 1000.5, "512", -1, true]) expect(await set(v)).toBe("sliceTokens");
    expect((await boss.patch("/api/admin/settings", { other: 1 })).status).toBe(400);
    expect((await boss.patch("/api/admin/settings", { sliceTokens: 512, toString: 1 })).status).toBe(400);
    expect((await boss.patch("/api/admin/settings", {})).status).toBe(400);
    expect((await boss.get("/api/admin/settings")).body.settings.sliceTokens.value).toBe(2048);
    expect(await set(512)).toBe(512);
    await s.stop();
    const again = new Site({ slice_tokens: 8192 }, s.dir); // the config no longer decides
    const other = again.as("Other", "admin");
    expect((await other.get("/api/admin/settings")).body.settings.sliceTokens).toMatchObject({ value: 512, first: 8192 });
    expect((await other.patch("/api/admin/settings", { sliceTokens: null })).body.settings.sliceTokens.value).toBe(8192);
  });

  test("changed in the middle of a long reply, it's used from the next slice on", async () => {
    const s = new Site({ slice_tokens: 65536 });
    const [boss, ada, bo] = [s.as("Boss", "admin"), s.as("Ada"), s.as("Bo")];
    const say = async (p: typeof ada, text: string, effort: string) => {
      const { chat } = (await p.post("/api/chats", {})).body;
      await p.post(`/api/chats/${chat.id}/messages`, { text, effort });
      return async () => (await p.get(`/api/chats/${chat.id}`)).body;
    };
    await boss.get("/api/admin/models");
    await boss.patch("/api/admin/settings", { sliceTokens: 700 });
    const long = await say(ada, "tell me /long", "xhigh");
    const other = await say(bo, "tell me /long", "xhigh"); // takes turns with it from now on
    await until(async () => (await long()).run?.waiting); // the first slice is over
    await boss.patch("/api/admin/settings", { sliceTokens: 256 });
    const slices: number[] = [];
    let [before, waited] = [0, true];
    await until(async () => {
      const v = await long();
      if (!v.run) return true;
      const n = (v.run.thinking.length + v.run.text.length) / 4;
      if (v.run.waiting && !waited) slices.push(n - before);
      if (v.run.waiting) before = n;
      waited = v.run.waiting;
      return false;
    }, 20_000);
    await until(async () => !(await other()).run, 20_000);
    expect(slices.length).toBeGreaterThan(1);
    for (const n of slices) expect(n).toBeLessThan(520); // about 256 tokens of text, far below 700
    expect((await long()).messages.at(-1).status).toBe("done");
    expect((await boss.get("/api/admin/settings")).body.tokensPerS).toBeGreaterThan(500);
  }, 45_000);
});
