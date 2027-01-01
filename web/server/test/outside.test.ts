// API keys and /v1 (INF-11): who gets in, what reaches the node, what comes back, and that ordinary clients work with it.
// Against the mock node, through a small relay that keeps what the node was sent.

import { afterAll, afterEach, beforeAll, describe, expect, spyOn, test } from "bun:test";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import type { Subprocess } from "bun";
import OpenAI from "openai";
import { createApp, type App } from "../src/app.ts";
import { parseConfig } from "../src/config.ts";
import { KEY_PREFIX, Keys, MAX_KEYS } from "../src/keys/store.ts";
import { chunkFor, type Piece } from "../src/outside/answer.ts";
import { Talk } from "../src/nodes/threads.ts";
import { ApiError } from "../src/outside/errors.ts";
import { evenly } from "../src/outside/even.ts";
import { AT_ONCE, Limits, MAX_BODY, PERSON_AT_ONCE } from "../src/outside/limits.ts";
import { bodyForNode } from "../src/outside/request.ts";
import { drawPng } from "../src/photos/stub.ts";
import { fetchAs } from "./helpers.ts";

const NODE_KEY = "test-key-0123456789abcdef";
const MODEL = "mock-nemochonk_mxfp4";
const ARTICLE = { name: "web_search", description: "Finds pages", parameters: { type: "object", properties: { query: { type: "string" } }, required: ["query"] } };
const TOOLS = [{ type: "function" as const, function: ARTICLE }];
type Json = Record<string, any>;

const root = mkdtempSync(join(tmpdir(), "web-outside-"));
const open = new Set<Site>();
const mocks: Subprocess[] = [];
let fast = "";
let slow = "";

async function startMock(env: Record<string, string>): Promise<string> {
  const p = Bun.spawn(["bun", resolve(import.meta.dir, "../../dev/mock-node.ts"), "--port", "0"], { env: { ...process.env, MOCK_NODE_KEY: NODE_KEY, ...env }, stdout: "pipe", stderr: "inherit" });
  mocks.push(p);
  const reader = (p.stdout as ReadableStream<Uint8Array>).getReader();
  const url = /listening on (http:\/\/\S+)/.exec(new TextDecoder().decode((await reader.read()).value))![1]!;
  reader.releaseLock();
  return url;
}
beforeAll(async () => {
  [fast, slow] = await Promise.all([startMock({ MOCK_TOKENS_PER_S: "3000", MOCK_SLOTS: "2" }), startMock({ MOCK_TOKENS_PER_S: "100", MOCK_SLOTS: "1", MOCK_THINK_SCALE: "0.2", MOCK_STALL_S: "10" })]);
  writeFileSync(join(root, "key"), NODE_KEY, { mode: 0o600 });
});
afterEach(async () => {
  for (const s of [...open]) await s.stop();
});
afterAll(() => {
  mocks.forEach((m) => m.kill());
  rmSync(root, { recursive: true, force: true });
});

const until = async (what: () => unknown | Promise<unknown>, ms = 8000) => {
  for (const end = Date.now() + ms; Date.now() < end; await Bun.sleep(5)) if (await what()) return;
  throw new Error("timed out");
};

class Site {
  static n = 0;
  readonly app: App;
  /** What the node was sent, one for each slice. */
  readonly sent: Json[] = [];
  readonly time = { clock: 1000 };
  private readonly relay: ReturnType<typeof Bun.serve>;
  private readonly server: ReturnType<typeof Bun.serve>;
  readonly base: string;
  readonly dir = join(root, `s${Site.n++}`);
  constructor(readonly node = fast, raw: object = {}, idleTimeout = 30, quiet?: { afterMs: number; everyMs: number }) {
    this.relay = Bun.serve({
      hostname: "127.0.0.1", port: 0, idleTimeout: 0,
      fetch: async (q) => {
        const body = q.method === "POST" ? Buffer.from(await q.arrayBuffer()) : undefined;
        const packed = q.headers.get("content-encoding");
        if (body && q.url.endsWith("/v1/chat/completions")) this.sent.push(JSON.parse(Buffer.from(packed ? Bun.gunzipSync(body) : body).toString()));
        return fetch(node + new URL(q.url).pathname + new URL(q.url).search, { method: q.method, headers: { authorization: q.headers.get("authorization") ?? "", "content-type": "application/json", ...(packed ? { "content-encoding": packed } : {}) }, body, signal: q.signal })
          .catch(() => Response.json({ error: { code: "engine_error" } }, { status: 502 })); // it broke off before its answer began
      },
    });
    this.app = createApp(parseConfig({ node: { url: `http://127.0.0.1:${this.relay.port}`, key_file: join(root, "key"), model: MODEL }, data_dir: this.dir, ui_dir: this.dir, web_tools: "off", ...raw }, (p) => readFileSync(p, "utf8")), { flushMs: 20, keepMs: 20, clock: () => this.time.clock, quiet });
    this.server = Bun.serve({ hostname: "127.0.0.1", port: 0, idleTimeout, maxRequestBodySize: MAX_BODY + 1024 * 1024, fetch: (q, s) => this.app.fetch(q, s) });
    this.base = `http://127.0.0.1:${this.server.port}`;
    open.add(this);
  }
  async stop() {
    if (!open.delete(this)) return;
    this.server.stop(true);
    await this.app.shutdown();
    this.relay.stop(true);
  }
  person(name = "Ada", role: "admin" | "user" = "user") {
    const f = fetchAs(this.app, name, role);
    const id = this.app.store.db.query<{ id: string }, [string]>("SELECT id FROM users WHERE name = ? ORDER BY rowid DESC").get(name)!.id;
    const ask = async (method: string, path: string, body?: unknown, headers: Record<string, string> = {}) => {
      const r = await f(this.base + path, { method, headers: { ...(body === undefined ? {} : { "content-type": "application/json" }), ...headers }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
      return { status: r.status, body: (await r.json()) as Json };
    };
    return { id, ask, key: async (name = "Laptop") => { const r = await ask("POST", "/api/keys", { name }); expect(r.status).toBe(201); return { id: r.body.key.id as string, secret: r.body.secret as string }; } };
  }
  /** Asks /v1 as a program would. */
  async ask(secret: string | null, path: string, body?: unknown, init: RequestInit = {}) {
    return fetch(`${this.base}/v1${path}`, {
      method: body === undefined ? "GET" : "POST", ...init,
      headers: { ...(secret === null ? {} : { authorization: `Bearer ${secret}` }), ...(body === undefined ? {} : { "content-type": "application/json" }), ...(init.headers as object) },
      ...(body === undefined ? {} : { body: typeof body === "string" ? body : JSON.stringify(body) }),
    });
  }
  chat = (secret: string, body: Json = {}, init: RequestInit = {}) => this.ask(secret, "/chat/completions", { model: MODEL, messages: [{ role: "user", content: "/table" }], ...body }, init);
  client = (secret: string) => new OpenAI({ apiKey: secret, baseURL: `${this.base}/v1`, maxRetries: 0 });
  rows = () => this.app.store.db.query<Json, []>("SELECT u.*, l.category, l.key_id, l.key_name, l.user_id, l.counts FROM usage u JOIN usage_lines l ON l.id = u.line ORDER BY u.id").all();
  mock = async (set?: object) => (await fetch(`${this.node}/mock`, { method: set ? "POST" : "GET", headers: { authorization: `Bearer ${NODE_KEY}` }, ...(set ? { body: JSON.stringify(set) } : {}) })).json() as Promise<Json>;
}

const errorOf = async (r: Response) => [r.status, ((await r.json()) as Json).error.code] as const;
const events = (text: string) => text.split("\n\n").filter((l) => l.startsWith("data: ")).map((l) => (l === "data: [DONE]" ? "done" : (JSON.parse(l.slice(6)) as Json)));
const textOf = (list: Array<Json | string>, field = "content") => list.map((e) => (typeof e === "string" ? "" : (e.choices?.[0]?.delta?.[field] ?? ""))).join("");

describe("an even pace for programs", () => {
  const text = (content: string): Piece => ({ chunk: { choices: [{ delta: { content } }] } });
  /** Reads it, with when each piece came. */
  const read = async (from: AsyncGenerator<Piece>) => {
    const out: { p: Piece; at: number }[] = [];
    const t0 = performance.now();
    for await (const p of from) out.push({ p, at: performance.now() - t0 });
    return out;
  };
  const bursts = async function* (n: number, tail: Piece[]): AsyncGenerator<Piece> {
    for (let i = 0; i < n; i++) {
      for (let k = 0; k < 20; k++) {
        yield text(`${i}.${k} `);
        await Bun.sleep(10);
      }
      if (i < n - 1) for (let k = 0; k < 4; k++) {
        yield "alive";
        await Bun.sleep(50);
      }
    }
    yield* tail;
  };
  const most = (got: { p: Piece; at: number }[]) => Math.max(...got.filter((g) => g.p !== "alive").map((g, i, all) => (i ? g.at - all[i - 1]!.at : 0)));

  test("the same pieces in the same order, without the pauses; nobody waits: at once", async () => {
    const tail: Piece[] = [{ chunk: { choices: [{ delta: {}, finish_reason: "stop" }] } }, "done"];
    const round = { ms: 420, share: 0.5 };
    const [even, plain] = await Promise.all([read(evenly(bursts(5, tail), () => round)), read(evenly(bursts(5, tail), () => null))]);
    const said = (got: typeof even) => got.map((g) => g.p).filter((p) => p !== "alive");
    expect(said(even)).toEqual(said(plain));
    expect(most(plain)).toBeGreaterThan(180);
    expect(most(even)).toBeLessThan(150);
    // The end isn't later.
    expect(even.at(-1)!.at - plain.at(-1)!.at).toBeLessThan(120);
  });

  test("a tool call goes out at once with the text before it, and so does an error", async () => {
    const call: Piece = { chunk: { choices: [{ delta: { tool_calls: [{ index: 0, id: "c", function: { name: "f", arguments: "{" } }] } }] } };
    let called = 0;
    const from = async function* (): AsyncGenerator<Piece> {
      for (let k = 0; k < 60; k++) {
        yield text("some text ");
        await Bun.sleep(5);
      }
      called = performance.now();
      yield call;
      await Bun.sleep(300);
      yield text("more");
      throw new Error("broke off");
    };
    const got: Piece[] = [];
    let heard = 0;
    const run = (async () => {
      for await (const p of evenly(from(), () => ({ ms: 5000, share: 0.5 }))) {
        got.push(p);
        if (p === call) heard = performance.now();
      }
    })();
    expect(await run.catch((e: Error) => e.message)).toBe("broke off");
    expect(heard - called).toBeLessThan(50);
    expect([got.indexOf(call), got.length]).toEqual([60, 62]);
  });

  test("a client that goes away or reads slowly: the source is left, and what waits has an end", async () => {
    let made = 0;
    let left = false;
    const endless = async function* (): AsyncGenerator<Piece> {
      try {
        for (;;) {
          made++;
          yield text("x");
          if (made % 100 === 0) await Bun.sleep(0);
        }
      } finally {
        left = true;
      }
    };
    const it = evenly(endless(), () => null);
    await it.next();
    await Bun.sleep(100);
    const was = made;
    await Bun.sleep(50);
    expect([made - was, made < 5000]).toEqual([0, true]);
    await it.return(undefined);
    await until(() => left);
  });

  test("it's a setting of the account, on at first, and only one's own", async () => {
    const s = new Site();
    const [ada, bo] = [s.person("Ada"), s.person("Bo")];
    const kept = (p: typeof ada) => new Keys(s.app.store.db).evenFor(p.id);
    const mine = async (p: typeof ada) => (await p.ask("GET", "/api/session")).body.user.evenApi;
    expect([await mine(ada), kept(ada)]).toEqual([true, true]);
    expect((await ada.ask("PATCH", "/api/account", { evenApi: false })).body.user).toMatchObject({ name: "Ada", evenApi: false });
    expect([await mine(ada), await mine(bo), kept(ada), kept(bo)]).toEqual([false, true, false, true]);
    for (const evenApi of ["yes", 1, null]) expect((await ada.ask("PATCH", "/api/account", { evenApi })).status).toBe(400);
    expect((await ada.ask("PATCH", "/api/account", { name: "Ada L" })).body.user).toMatchObject({ name: "Ada L", evenApi: false });
  });

  test("two programs on one slot: with it the pauses are gone, and the answer is the same", async () => {
    const s = new Site(slow, { slice_tokens: 60 });
    const [ada, bo] = [s.person("Ada"), s.person("Bo")];
    await bo.ask("PATCH", "/api/account", { evenApi: false });
    const gaps = async (secret: string) => {
      const r = await s.chat(secret, { stream: true, messages: [{ role: "user", content: "/long" }] });
      const dec = new TextDecoder();
      let [all, last, longest, seen] = ["", 0, 0, 0];
      for await (const b of r.body as unknown as AsyncIterable<Uint8Array>) {
        const t = dec.decode(b, { stream: true });
        all += t;
        if (!t.includes('"content":"') || ++seen < 80) continue;
        if (last) longest = Math.max(longest, performance.now() - last);
        last = performance.now();
        if (seen > 330) break; // enough of it; the rest isn't written
      }
      return { longest, text: textOf(events(all.slice(0, all.lastIndexOf("\n\n") + 2))) };
    };
    const [a, b] = await Promise.all([ada.key().then((k) => gaps(k.secret)), bo.key().then((k) => gaps(k.secret))]);
    const same = Math.min(a.text.length, b.text.length);
    expect(same).toBeGreaterThan(500);
    expect(a.text.slice(0, same)).toBe(b.text.slice(0, same));
    expect(b.longest).toBeGreaterThan(400);
    expect(a.longest).toBeLessThan(b.longest * 0.6);
  }, 60_000);
});

describe("setting up a coding agent", () => {
  test("with a key: the models as lines, and each agent's settings with the address it was asked at", async () => {
    const s = new Site();
    const { secret } = await s.person().key();
    const lines = await s.ask(secret, "/setup/models");
    expect(lines.headers.get("content-type")).toBe("text/plain; charset=utf-8");
    expect((await lines.text()).split("\n")).toContain(`${MODEL}\t${MODEL}`);
    expect((await (await s.ask(secret, "/setup/models?details=1")).text()).split("\n")).toContain(`${MODEL}\t${MODEL}\t204800\t51200\tpictures`);
    const pi = (await (await s.ask(secret, "/setup/pi")).json()) as Json;
    expect(pi.providers["inference-v1"].baseUrl).toBe(`${s.base}/v1`);
    expect(pi.providers["inference-v1"].models.map((m: Json) => m.id)).toContain(MODEL);
    const at = `?default=${encodeURIComponent(MODEL)}`;
    expect(await (await s.ask(secret, `/setup/pi/default${at}`)).json()).toEqual({ defaultProvider: "inference-v1", defaultModel: MODEL });
    expect(((await (await s.ask(secret, `/setup/opencode${at}`)).json()) as Json).model).toBe(`inference-v1/${MODEL}`);
    // With the scripts of now, the provider has this host's name.
    expect(Object.keys(((await (await s.ask(secret, "/setup/pi?provider=host")).json()) as Json).providers)).toEqual(["127.0.0.1"]);
    expect(await (await s.ask(secret, `/setup/pi/default${at}&provider=host`)).json()).toEqual({ defaultProvider: "127.0.0.1", defaultModel: MODEL });
    expect(((await (await s.ask(secret, `/setup/opencode${at}&provider=host`)).json()) as Json).model).toBe(`127.0.0.1/${MODEL}`);
    const plain = await (await s.ask(secret, "/setup/opencode")).text();
    expect(JSON.parse(plain).model).toBeUndefined();
    expect(plain).not.toContain(secret.slice(0, 12));
    expect(plain.endsWith("}\n")).toBe(true); // a file as it is
  });

  test("a model with a name and prices: programs see an id made from the name, and every id it had keeps working", async () => {
    const s = new Site();
    const boss = s.person("Boss", "admin"), { secret } = await boss.key();
    const NEW = "example-nano-95b";
    const json = async (path: string, body?: Json) => (await (await s.ask(secret, path, body)).json()) as Json;
    const change = async (c: Json) => { const r = await boss.ask("PATCH", "/api/admin/models", { id: MODEL, ...c }); expect(r.status).toBe(200); return r.body.models.find((m: Json) => m.id === MODEL) as Json; };
    await json("/models"); // the nodes have been asked
    expect((await change({ name: "First name" })).publicId).toBe("first-name");
    expect((await change({ name: "Example Nano 95B", prices: { input: 0.25, cached: 0.025, output: 1 } })).publicId).toBe(NEW);

    const ids = ((await json("/models")).data as Json[]).map((m) => m.id);
    expect([ids.includes(NEW), ids.includes(MODEL)]).toEqual([true, false]);
    for (const id of [NEW, MODEL, "first-name"]) {
      expect(await json(`/models/${id}`)).toMatchObject({ id, name: "Example Nano 95B", available: true });
      expect((await json("/chat/completions", { model: id, messages: [{ role: "user", content: "/table" }] })).model).toBe(id);
      const chunks = events(await (await s.chat(secret, { model: id, stream: true, stream_options: { include_usage: true } })).text()).filter((c) => typeof c !== "string") as Json[];
      expect([...new Set(chunks.map((c) => c.model))]).toEqual([id]);
      // An agent's settings only have the one of now.
      expect(await json(`/setup/pi/default?default=${id}`)).toEqual({ defaultProvider: "inference-v1", defaultModel: NEW });
      // Who still has an earlier one in the settings can have that too.
      const also = (await json(`/setup/pi?also=${id}&also=${id}&also=nothing&also=default`)).providers["inference-v1"].models as Json[], it = also.find((m) => m.id === NEW)!;
      expect(also.slice(ids.length)).toEqual(id === NEW ? [] : [{ ...it, id }]);
      expect((await json(`/setup/opencode?default=${id}`)).model).toBe(`inference-v1/${NEW}`);
    }
    // To the node and in the ledger it's the node's.
    expect(new Set(s.sent.map((b) => b.model))).toEqual(new Set([MODEL]));
    expect(s.app.store.db.query("SELECT DISTINCT model FROM usage_lines").all()).toEqual([{ model: MODEL }]);

    const mine = (list: Json[]) => list.find((m) => m.id === NEW)!;
    expect(mine((await json("/setup/pi")).providers["inference-v1"].models)).toMatchObject({ name: "Example Nano 95B", cost: { input: 0.25, output: 1, cacheRead: 0.025, cacheWrite: 0 } });
    expect((await json("/setup/opencode")).provider["inference-v1"].models[NEW].cost).toEqual({ input: 0.25, output: 1, cache_read: 0.025 });
    const line = `${NEW}\tExample Nano 95B\t204800\t51200\tpictures`;
    expect((await (await s.ask(secret, "/setup/models?details=1")).text()).split("\n")).toContain(line);
    expect((await (await s.ask(secret, "/setup/models?details=1&ids=1")).text()).split("\n")).toContain(`${line}\t${MODEL}\tfirst-name`);
    expect((await boss.ask("GET", "/api/keys")).body.models).toContainEqual({ id: NEW, name: "Example Nano 95B", context: 204_800, answer: 51_200, images: true });
    // An error says it as it was asked.
    s.app.nodes.all()[0]!.row.paused = true;
    expect(await errorOf(await s.chat(secret, { model: NEW }))).toEqual([503, "model_unavailable"]);
  });

  test("default: whichever model replies use at that moment, for programs and for agents", async () => {
    const s = new Site();
    const boss = s.person("Boss", "admin"), { secret } = await boss.key();
    const json = async (path: string, body?: Json) => (await (await s.ask(secret, path, body)).json()) as Json;
    const all = (await json("/models")).data as Json[], real = all.slice(1).map((m) => m.id as string);
    expect([all[0]!.id, all[0]!.name]).toEqual(["default", "Default model"]);
    expect(real).not.toContain("default");
    const ask = async () => { const r = await json("/chat/completions", { model: "default", messages: [{ role: "user", content: "/table" }] }); return r.model ?? r.error.code; };
    for (const id of real) {
      expect((await boss.ask("POST", "/api/admin/models/default", { id })).status).toBe(200);
      const { id: _, name: __, stands_for, ...now } = await json("/models/default"), { id: ___, name: ____, ...its } = all.find((m) => m.id === id)!;
      expect([stands_for, now]).toEqual([id, its]);
      // The answer names it as it was asked for; the node and the ledger have the real one.
      // One that is offline isn't swapped for another, as in the chats.
      expect(await ask()).toBe(its.available ? "default" : "model_unavailable");
      if (its.available) expect(s.sent.at(-1)!.model).toBe(id);
    }
    expect(new Set(s.sent.map((b) => b.model)).size).toBe(1);
    expect(s.app.store.db.query("SELECT count(*) AS n FROM usage_lines WHERE model = 'default'").get()).toEqual({ n: 0 });

    const lines = (await (await s.ask(secret, "/setup/models?details=1&ids=1")).text()).split("\n");
    expect(lines[0]).toStartWith("default\tDefault model\t");
    expect((await json("/setup/pi")).providers["inference-v1"].models[0]).toMatchObject({ id: "default", name: "Default model" });
    expect(await json("/setup/pi/default?default=default")).toEqual({ defaultProvider: "inference-v1", defaultModel: "default" });
    expect((await json("/setup/opencode?default=default")).model).toBe("inference-v1/default");
    // A model asked for by its own id stays that one, also while default stands for it.
    expect(await json(`/setup/pi/default?default=${encodeURIComponent(real.at(-1)!)}`)).toEqual({ defaultProvider: "inference-v1", defaultModel: real.at(-1)! });

    s.app.nodes.all()[0]!.row.paused = true;
    expect(await errorOf(await s.chat(secret, { model: "default" }))).toEqual([503, "model_unavailable"]);
    const none = new Site(undefined, { node: undefined });
    expect(await errorOf(await none.chat((await none.person().key()).secret, { model: "default" }))).toEqual([503, "model_unavailable"]);
  });

  test("without a key, with a model there isn't, without any model", async () => {
    const s = new Site();
    const { secret } = await s.person().key();
    for (const path of ["/setup/models", "/setup/pi", "/setup/pi/default", "/setup/opencode"]) expect(await errorOf(await s.ask(null, path))).toEqual([401, "missing_api_key"]);
    expect(await errorOf(await s.ask(secret, "/setup/opencode?default=nothing"))).toEqual([404, "model_not_found"]);
    expect(await errorOf(await s.ask(secret, "/setup/pi/default"))).toEqual([400, "missing_required_parameter"]);
    const none = new Site(undefined, { node: undefined });
    const other = await none.person().key();
    expect(await errorOf(await none.ask(other.secret, "/setup/models"))).toEqual([503, "model_unavailable"]);
  });
});

describe("keys", () => {
  test("made with a name, shown once, listed without the key; only its hash is stored", async () => {
    const s = new Site();
    const ada = s.person();
    const made = await ada.ask("POST", "/api/keys", { name: "  My \u202e laptop " });
    expect(made.status).toBe(201);
    const { secret, key } = made.body;
    expect(secret).toMatch(/^sk-inf-[0-9A-Za-z]{43}$/);
    expect(key).toEqual({ id: expect.any(String), name: "My laptop", tail: secret.slice(-4), off: false, createdAt: expect.any(Number), lastUsedAt: null });
    const list = await ada.ask("GET", "/api/keys");
    expect(list.body).toEqual({ keys: [key], max: MAX_KEYS, models: expect.any(Array) });
    await until(async () => (await ada.ask("GET", "/api/keys")).body.models.length); // known once the node was asked
    expect((await ada.ask("GET", "/api/keys")).body.models).toContainEqual({ id: MODEL, name: MODEL, context: 204_800, answer: 51_200, images: true });
    expect((await s.chat(secret)).status).toBe(200);
    expect((await ada.ask("GET", "/api/keys")).body.keys[0].lastUsedAt).toBeGreaterThan(0);
    expect(JSON.stringify(s.app.store.db.query("SELECT * FROM api_keys").all())).not.toContain(secret.slice(0, 20));
    expect(62 ** 43).toBeGreaterThan(2 ** 256);
  });

  test("names: needed, not too long, each once for a person; a new one counts everywhere at once", async () => {
    const s = new Site();
    const [ada, boss] = [s.person(), s.person("Boss", "admin")];
    for (const name of [undefined, "", "  ", 5, "x".repeat(61)]) expect((await ada.ask("POST", "/api/keys", { name })).body.error.field).toBe("name");
    const a = await ada.key("Laptop");
    await ada.key("Phone");
    expect((await ada.ask("POST", "/api/keys", { name: "LAPTOP" })).body.error.message).toBe("You already have a key with this name.");
    expect((await ada.ask("PATCH", `/api/keys/${a.id}`, { name: "Phone" })).status).toBe(400);
    expect((await ada.ask("PATCH", `/api/keys/${a.id}`, { name: "laptop" })).body.key.name).toBe("laptop"); // its own name, written differently
    await boss.key("Laptop"); // someone else's doesn't matter
    await (await s.chat(a.secret)).json();
    await ada.ask("PATCH", `/api/keys/${a.id}`, { name: "Old laptop" });
    expect((await ada.ask("GET", "/api/usage")).body.categories.map((c: Json) => [c.id, c.name, c.deleted])).toEqual([[`key:${a.id}`, "Old laptop", false]]);
    expect((await boss.ask("GET", "/api/admin/requests")).body.requests.map((r: Json) => [r.category, r.key, r.keyDeleted, r.person.name, r.outcome])).toEqual([["key", "Old laptop", false, "Ada", "done"]]);
    // Deleted: what it has used stays, under its last name.
    await ada.ask("DELETE", `/api/keys/${a.id}`);
    expect((await ada.ask("GET", "/api/usage")).body.categories[0]).toMatchObject({ name: "Old laptop", deleted: true });
    const list = (await boss.ask("GET", `/api/admin/requests?via=key:${a.id}`)).body;
    expect(list.requests.map((r: Json) => [r.key, r.keyDeleted])).toEqual([["Old laptop", true]]);
    expect(list.choices.keys).toEqual([{ id: a.id, name: "Old laptop", person: ada.id, deleted: true }]);
    expect((await ada.ask("DELETE", `/api/keys/${a.id}`)).status).toBe(404);
  });

  test("renamed or deleted while a request runs", async () => {
    const s = new Site(slow);
    const ada = s.person();
    const [a, b] = [await ada.key("One"), await ada.key("Two")];
    const run = s.chat(a.secret);
    await until(() => s.rows().length === 1);
    await ada.ask("PATCH", `/api/keys/${a.id}`, { name: "First" });
    expect((await run).status).toBe(200);
    expect(new Set(s.rows().map((r) => r.key_name))).toEqual(new Set(["First"]));
    const gone = s.chat(b.secret);
    await until(() => s.rows().length === 2);
    await ada.ask("DELETE", `/api/keys/${b.id}`);
    expect(await errorOf(await gone)).toEqual([401, "invalid_api_key"]);
    await until(() => s.rows()[1]!.outcome === "stopped");
    expect(s.rows()[1]).toMatchObject({ key_name: "Two" });
  }, 20_000);

  test("a request that is ended before a node has it counts as stopped, whatever the reason", async () => {
    const s = new Site();
    const ada = s.person();
    const reply = s.app.nodes.open({ chat: "key:k", person: ada.id, category: "key", key: { id: "k", name: "One" } });
    const talk = new Talk({ model: MODEL, stream: true, messages: [{ role: "user", content: "hi" }] }, { person: ada.id });
    const why = new Error("the key was deleted");
    expect(await reply.send(talk, { method: "POST", signal: AbortSignal.abort(why) }).catch((e) => e)).toBe(why);
    reply.end();
    expect(s.rows()).toMatchObject([{ outcome: "stopped", error: null }]);
  });

  test("a sensible number of them", async () => {
    const s = new Site();
    const ada = s.person();
    for (let i = 0; i < MAX_KEYS; i++) await ada.key(`Key ${i}`);
    const r = await ada.ask("POST", "/api/keys", { name: "One more" });
    expect([r.status, r.body.error.message]).toEqual([409, "You can have at most 20 keys. Delete one you no longer use first."]);
  });

  test("admins see everyone's without the key, and switch them off and on; the owner can't undo that", async () => {
    const s = new Site();
    const [ada, boss] = [s.person(), s.person("Boss", "admin")];
    const k = await ada.key();
    const path = `/api/admin/people/${ada.id}/keys`;
    const seen = await boss.ask("GET", path);
    expect(seen.body.keys).toHaveLength(1);
    expect(JSON.stringify(seen.body)).not.toContain(k.secret);
    expect((await boss.ask("PATCH", `${path}/${k.id}`, { off: true })).body.key.off).toBe(true);
    const refused = await s.chat(k.secret);
    expect([refused.status, ((await refused.json()) as Json).error.message]).toEqual([401, "This API key was switched off by an admin."]);
    expect((await ada.ask("GET", "/api/keys")).body.keys[0].off).toBe(true);
    await ada.ask("PATCH", `/api/keys/${k.id}`, { name: "Again", off: false });
    expect((await s.ask(k.secret, "/models")).status).toBe(401);
    await boss.ask("PATCH", `${path}/${k.id}`, { off: false });
    expect((await s.ask(k.secret, "/models")).status).toBe(200);
    for (const [p, body] of [[`${path}/${k.id}`, { off: "yes" }], [`${path}/nothing`, { off: true }], [`/api/admin/people/${boss.id}/keys/${k.id}`, { off: true }]] as const) expect((await boss.ask("PATCH", p, body)).status).toBeGreaterThanOrEqual(400);
    expect((await boss.ask("GET", "/api/admin/people/nobody/keys")).status).toBe(404);
  });
});

describe("who gets in", () => {
  const PATHS = [["GET", "/models"], ["GET", `/models/${MODEL}`], ["POST", "/chat/completions"]] as const;

  test("only a key that works: not without one, not with a wrong one, not with a session", async () => {
    const s = new Site();
    const ada = s.person();
    const { secret } = await ada.key();
    const session = `chat-session=${s.app.accounts.startSession(ada.id)}`;
    const wrong: Array<Record<string, string>> = [
      {}, { authorization: "" }, { authorization: secret }, { authorization: "Bearer" }, { authorization: `Basic ${secret}` }, { cookie: session }, { "x-api-key": secret }, { "api-key": secret },
      { authorization: `Bearer ${secret}x` }, { authorization: `Bearer ${secret.slice(0, -1)}` }, { authorization: `Bearer ${KEY_PREFIX}${"A".repeat(43)}` }, { authorization: `Bearer ${session.split("=")[1]}` },
      { authorization: `Bearer ${NODE_KEY}` }, { authorization: `Bearer ${"x".repeat(5000)}` }, { cookie: `chat-session=${secret}` },
    ];
    for (const [method, path] of PATHS) {
      for (const headers of wrong) {
        s.time.clock += 3600_000; // wrong ones are slowed down
        const r = await fetch(`${s.base}/v1${path}?api_key=${secret}`, { method, headers: { "content-type": "application/json", ...headers }, ...(method === "POST" ? { body: "{}" } : {}) });
        expect([path, headers, r.status, r.headers.get("www-authenticate")]).toEqual([path, headers, 401, "Bearer"]);
        const { error } = (await r.json()) as Json;
        expect(error).toEqual({ message: expect.any(String), type: "invalid_request_error", param: null, code: expect.stringMatching(/^(missing|invalid)_api_key$/) });
        expect(error.message).not.toContain(secret.slice(0, 12));
      }
    }
    for (const auth of [`Bearer ${secret}`, `bearer ${secret}`, `Bearer  ${secret} `]) expect((await fetch(`${s.base}/v1/models`, { headers: { authorization: auth } })).status).toBe(200);
    expect(s.sent).toEqual([]);
  });

  test("a key opens nothing but /v1", async () => {
    const s = new Site();
    const boss = s.person("Boss", "admin"); // not even an admin's
    const { secret, id } = await boss.key();
    for (const r of s.app.routes) {
      if (r.rule === "anyone") continue;
      expect(r.rule === "api-key").toBe(r.path.startsWith("/v1/"));
      if (r.rule === "api-key") continue;
      for (const headers of [{ authorization: `Bearer ${secret}` }, { cookie: `chat-session=${secret}` }] as Array<Record<string, string>>) {
        const got = await fetch(s.base + r.path.replace(/:\w+/g, id), { method: r.method, headers: { "content-type": "application/json", ...headers }, ...(r.method === "GET" ? {} : { body: "{}" }) });
        expect([r.method, r.path, got.status]).toEqual([r.method, r.path, 401]);
        await got.arrayBuffer();
      }
    }
    expect((await boss.ask("GET", "/api/keys")).body.keys).toHaveLength(1);
  });

  test("it stops at once when it's deleted or the account is disabled, removed or gets a temporary password; what runs ends", async () => {
    const s = new Site(slow, { slice_tokens: 20 });
    const boss = s.person("Boss", "admin");
    const ends: Record<string, (id: string, key: string, me: ReturnType<Site["person"]>) => Promise<unknown>> = {
      delete: (_id, key, me) => me.ask("DELETE", `/api/keys/${key}`),
      off: (id, key) => boss.ask("PATCH", `/api/admin/people/${id}/keys/${key}`, { off: true }),
      disable: (id) => boss.ask("PATCH", `/api/admin/people/${id}`, { disabled: true }),
      password: (id) => boss.ask("POST", `/api/admin/people/${id}/password`, {}),
      remove: (id) => boss.ask("DELETE", `/api/admin/people/${id}`),
    };
    for (const [what, end] of Object.entries(ends)) {
      const me = s.person(`Who ${what}`);
      const k = await me.key();
      const stream = await s.chat(k.secret, { stream: true });
      const waits = s.chat(k.secret); // the node has one slot
      const text = stream.text();
      await Bun.sleep(150);
      await end(me.id, k.id, me);
      const last = events(await text).at(-1) as Json;
      expect([what, last.error?.code]).toEqual([what, "invalid_api_key"]);
      expect([what, ...(await errorOf(await waits))]).toEqual([what, 401, "invalid_api_key"]);
      expect([what, (await s.ask(k.secret, "/models")).status]).toEqual([what, 401]);
      await until(async () => (await s.mock()).writing === 0);
      expect(s.app.outside.limits.idle).toBe(true);
    }
  }, 20_000);

  test("wrong keys are slowed down, and nobody else behind the same address notices", async () => {
    const s = new Site();
    const { secret } = await s.person().key();
    const bad = (n: number) => `${KEY_PREFIX}${String(n).padStart(43, "0")}`;
    const tries = async (key: string, n: number) => {
      const out: number[] = [];
      for (let i = 0; i < n; i++) out.push((await s.ask(key, "/models")).status);
      return out;
    };
    expect(await tries(bad(1), 7)).toEqual([401, 401, 401, 401, 401, 429, 429]);
    const r = await s.ask(bad(1), "/models");
    expect([r.headers.get("retry-after"), ((await r.json()) as Json).error.type]).toEqual(["2", "rate_limit_error"]);
    expect(await tries(bad(2), 1)).toEqual([401]); // another wrong one still hears what's wrong
    for (let i = 3; i < 40; i++) await tries(bad(i), 1);
    expect(await tries(bad(99), 1)).toEqual([429]);
    expect(await tries(secret, 3)).toEqual([200, 200, 200]);
    s.time.clock += 3600_000;
    expect(await tries(bad(1), 1)).toEqual([401]);
  });

  test("other sites and hosts: an unknown host is refused; an Origin doesn't matter, and no page is told it may read this", async () => {
    const s = new Site(fast, { allowed_hosts: ["chat.example"] });
    const { secret } = await (async () => {
      const id = s.person().id;
      const { Keys } = await import("../src/keys/store.ts");
      return { secret: new Keys(s.app.store.db).create(id, "x").key };
    })();
    const from = (headers: Record<string, string>, method = "GET") => fetch(`${s.base}/v1/models`, { method, headers: { authorization: `Bearer ${secret}`, ...headers } });
    expect(await errorOf(await from({ host: "evil.example" }))).toEqual([421, "unknown_host"]);
    const r = await from({ host: "chat.example", origin: "app://notes" });
    expect(r.status).toBe(200);
    const pre = await from({ host: "chat.example", origin: "https://evil.example", "access-control-request-method": "GET" }, "OPTIONS");
    expect(pre.status).toBe(405);
    for (const x of [r, pre]) expect([...x.headers.keys()].filter((h) => h.startsWith("access-control"))).toEqual([]);
  });
});

describe("the official client", () => {
  test("lists the models and gets one", async () => {
    const s = new Site();
    const ai = s.client((await s.person().key()).secret);
    const all = await ai.models.list();
    expect(all.data.map((m) => m.id)).toContain(MODEL);
    const m = await ai.models.retrieve(MODEL);
    expect(m).toMatchObject({ id: MODEL, object: "model", created: 1766300000, owned_by: "inference", available: true, context_length: 204800, images: true, tools: true, reasoning_efforts: ["none", "low", "high", "xhigh"], default_reasoning_effort: "low" });
    const err = await ai.models.retrieve("gpt/x y").catch((e) => e);
    expect(err).toBeInstanceOf(OpenAI.NotFoundError);
    expect([err.code, err.param]).toEqual(["model_not_found", "model"]);
  });

  test("an answer in one piece and as a stream, the same text; usage when asked for", async () => {
    const s = new Site();
    const ai = s.client((await s.person().key()).secret);
    const ask = { model: MODEL, messages: [{ role: "user" as const, content: "/table please" }] };
    const one = await ai.chat.completions.create(ask);
    expect(one.object).toBe("chat.completion");
    expect(one.choices).toHaveLength(1);
    const { message, finish_reason } = one.choices[0]!;
    expect([message.role, finish_reason, message.refusal, message.tool_calls]).toEqual(["assistant", "stop", null, undefined]);
    expect(message.content).toContain("|");
    expect((message as Json).reasoning_content.length).toBeGreaterThan(10);
    expect(one.usage!.total_tokens).toBe(one.usage!.prompt_tokens + one.usage!.completion_tokens);

    let [text, usages, ends] = ["", 0, 0];
    for await (const c of await ai.chat.completions.create({ ...ask, stream: true })) {
      expect(c.choices).toHaveLength(1);
      text += c.choices[0]!.delta.content ?? "";
      if (c.usage !== undefined) usages++;
      if (c.choices[0]!.finish_reason) ends++;
    }
    expect([text === message.content, usages, ends]).toEqual([true, 0, 1]);

    const last: unknown[] = [];
    for await (const c of await ai.chat.completions.create({ ...ask, stream: true, stream_options: { include_usage: true } })) last.push([c.choices.length, c.usage === null ? null : typeof c.usage]);
    expect(last.at(-1)).toEqual([0, "object"]);
    expect(new Set(last.slice(0, -1).map((x) => JSON.stringify(x)))).toEqual(new Set(["[1,null]"]));

    // The client's own helper puts a stream together, and is strict about it.
    const whole = await ai.chat.completions.stream(ask).finalChatCompletion();
    expect(whole.choices[0]!.message.content).toBe(message.content);
  });

  test("tools: a call, its result, the answer; also through the client's own loop", async () => {
    const s = new Site();
    const ai = s.client((await s.person().key()).secret);
    const messages: OpenAI.ChatCompletionMessageParam[] = [{ role: "system", content: "Be brief." }, { role: "user", content: "RISC-V news /search" }];
    const one = await ai.chat.completions.create({ model: MODEL, messages, tools: TOOLS, tool_choice: "auto" });
    const m = one.choices[0]!.message;
    expect([one.choices[0]!.finish_reason, m.content]).toEqual(["tool_calls", null]);
    const call = m.tool_calls![0] as OpenAI.ChatCompletionMessageFunctionToolCall;
    expect([call.type, call.function.name, JSON.parse(call.function.arguments)]).toEqual(["function", "web_search", { query: "RISC-V news" }]);
    const result = "[S1] A page\n   URL: https://example.org/a";
    const next = await ai.chat.completions.create({ model: MODEL, tools: TOOLS, messages: [...messages, m, { role: "tool", tool_call_id: call.id, content: result }] });
    expect(next.choices[0]!.message.content).toContain("Here is what I found");
    // What the client sends back of our answer reaches the node as a proper message.
    expect(s.sent.at(-1)!.messages.map((m: Json) => m.role)).toEqual(["assistant", "tool"]); // the node has the rest
    const back = s.sent.at(-1)!.messages[0];
    expect(Object.keys(back).sort()).toEqual(["content", "reasoning_content", "role", "tool_calls"]);

    const asked: unknown[] = [];
    const runner = ai.chat.completions.runTools({ model: MODEL, stream: true, messages, tools: [{ type: "function", function: { ...ARTICLE, parse: JSON.parse, function: (a: unknown) => (asked.push(a), result) } }] });
    expect(await runner.finalContent()).toContain("Here is what I found");
    expect(asked).toEqual([{ query: "RISC-V news" }]);
  });

  test("a picture", async () => {
    const s = new Site();
    const ai = s.client((await s.person().key()).secret);
    const url = `data:image/png;base64,${Buffer.from(drawPng(40, 30)).toString("base64")}`;
    const r = await ai.chat.completions.create({ model: MODEL, messages: [{ role: "user", content: [{ type: "text", text: "/table" }, { type: "image_url", image_url: { url, detail: "low" } }] }] });
    expect(r.choices[0]!.message.content).toContain("1 image(s) received");
    expect(s.sent[0]!.messages[0].content).toEqual([{ type: "text", text: "/table" }, { type: "image_url", image_url: { url } }]);
  });

  test("its errors: what is wrong, where, and whether to try again", async () => {
    const s = new Site();
    const { secret } = await s.person().key();
    const ai = s.client(secret);
    const ask = (more: object, c = ai) => c.chat.completions.create({ model: MODEL, messages: [{ role: "user", content: "hi" }], ...more }).then(() => null, (e) => e);
    expect(await ask({}, s.client(`${KEY_PREFIX}${"B".repeat(43)}`))).toBeInstanceOf(OpenAI.AuthenticationError);
    const wrong = await ask({ temperature: 3 });
    expect(wrong).toBeInstanceOf(OpenAI.BadRequestError);
    expect([wrong.param, wrong.message]).toEqual(["temperature", "400 temperature must be a number from 0 to 2."]);
    expect(wrong.requestID).toMatch(/^req_[0-9a-f]{24}$/);
    // The node breaks off in the middle: an error, in a stream too.
    await s.mock({ dieAfter: 30 });
    expect(await ask({})).toMatchObject({ status: 502, code: "cut_off" });
    await s.mock({ dieAfter: 30 });
    let got = "";
    const broken = await (async () => {
      for await (const c of await ai.chat.completions.create({ model: MODEL, stream: true, messages: [{ role: "user", content: "/long" }] })) got += c.choices[0]?.delta.content ?? (c.choices[0]?.delta as Json).reasoning_content ?? "";
    })().catch((e) => e);
    expect(broken).toBeInstanceOf(OpenAI.APIError);
    expect(broken.code).toBe("cut_off");
    expect(got.length).toBeGreaterThan(5);
    // What the node says about its own trouble stays here; the request's own fault is passed on.
    await s.mock({ refuse: "engine_error" });
    expect((await ask({})).message).toBe("502 The model's engine reported an error.");
    await s.mock({ refuse: "context_length_exceeded" });
    const long = await ask({});
    expect(long).toMatchObject({ status: 400, code: "context_length_exceeded" });
    expect(long.message).toMatch(/exceeds the context window/); // pi summarizes the chat and goes on when it reads this (its overflow.ts)
  });
});

describe("what reaches the node", () => {
  const model = { id: "m", max_context: 1000, capabilities: { tools: true, images: true, thinking: true } };
  const read = (more: Json) => bodyForNode({ messages: [{ role: "user", content: "x" }], ...more }, model, 5000);
  const refusal = (more: Json, m = model) => {
    try {
      bodyForNode({ messages: [{ role: "user", content: "x" }], ...more }, m, 5000);
    } catch (e) {
      return [(e as ApiError).status, (e as ApiError).param, (e as ApiError).code];
    }
    return null;
  };

  test("only what is allowed, however it's wrapped", async () => {
    const s = new Site();
    const { secret } = await s.person().key();
    const r = await s.chat(secret, {
      pause_after: 3, resume_id: "rsm_x", user: "me", metadata: { a: 1 }, store: true, "__proto__x": 1, stream_options: { include_usage: false, pause_after: 2 }, priority: 9, parallel_tool_calls: false, frequency_penalty: 1,
      messages: [
        { role: "developer", content: "d", name: "n", resume_id: "x" },
        { role: "user", content: [{ type: "text", text: "/table", cache_control: { type: "ephemeral" } }] },
        { role: "assistant", content: "a", refusal: null, annotations: [], tool_calls: [{ id: "c1", index: 0, type: "function", extra: 1, function: { name: "f", arguments: "{}", more: 2 } }], pause_after: 1 },
        { role: "tool", tool_call_id: "c1", content: "r", name: "f" },
        { role: "user", content: "/table" },
      ],
      tools: [{ type: "function", extra: 1, function: { name: "f", description: "d", strict: true, parameters: { type: "object" }, pause_after: 1 } }],
      tool_choice: { type: "function", function: { name: "f", x: 1 }, y: 2 },
      temperature: 0.5, top_p: 0.9, min_p: 0, top_k: 40, seed: 7, max_tokens: 9000, stop: "END", reasoning_effort: "medium", reasoning: { effort: "high", summary: "auto" }, chat_template_kwargs: { enable_thinking: true, evil: "{{x}}" },
    });
    expect(r.status).toBe(200);
    expect(s.sent).toEqual([{
      thread: { scope: expect.stringMatching(/^[0-9a-f]{32}$/) },
      keep: { id: expect.stringMatching(/^[0-9a-f]{32}$/) },
      model: MODEL, stream: true, stream_options: { include_usage: true }, pause_after: 2048, // the queue's own
      messages: [
        { role: "developer", content: "d" },
        { role: "user", content: [{ type: "text", text: "/table" }] },
        { role: "assistant", content: "a", tool_calls: [{ id: "c1", type: "function", function: { name: "f", arguments: "{}" } }] },
        { role: "tool", tool_call_id: "c1", content: "r" },
        { role: "user", content: "/table" },
      ],
      tools: [{ type: "function", function: { name: "f", description: "d", parameters: { type: "object" } } }],
      tool_choice: { type: "function", function: { name: "f" } },
      temperature: 0.5, top_p: 0.9, min_p: 0, top_k: 40, seed: 7, max_completion_tokens: 9000, stop: ["END"], reasoning_effort: "medium", reasoning: { effort: "high" }, chat_template_kwargs: { enable_thinking: true },
    }]);
  });

  test("tokens: the newer name first; without any as many as a chat reply may have; null is as good as nothing", () => {
    expect(read({}).max_completion_tokens).toBe(1000);
    expect(bodyForNode({ messages: [{ role: "user", content: "x" }] }, model, 300).max_completion_tokens).toBe(300);
    expect(read({ max_tokens: 5, max_completion_tokens: 6 })).toEqual({ model: "m", messages: [{ role: "user", content: "x" }], max_completion_tokens: 6 });
    expect(read({ max_tokens: 5, max_completion_tokens: null, temperature: null, stop: null, tools: null, tool_choice: null, n: null, response_format: null, reasoning_effort: null, reasoning: null, functions: null, logprobs: false, top_logprobs: null })).toEqual({ model: "m", messages: [{ role: "user", content: "x" }], max_completion_tokens: 5 });
    expect(read({ tools: [], tool_choice: "auto", stop: [], n: 1, response_format: { type: "text" } })).toEqual({ model: "m", messages: [{ role: "user", content: "x" }], max_completion_tokens: 1000 });
  });

  test("what is refused, and which field it is", () => {
    const table: Array<[Json, string, string?]> = [
      [{ messages: undefined }, "messages", "missing_required_parameter"], [{ messages: [] }, "messages"], [{ messages: "hi" }, "messages"], [{ messages: [null] }, "messages[0]"], [{ messages: [{ role: "function", content: "x" }] }, "messages[0].role"],
      [{ messages: Array(5001).fill({ role: "user", content: "x" }) }, "messages", "too_many_messages"],
      [{ messages: [{ role: "user" }] }, "messages[0].content"], [{ messages: [{ role: "user", content: 5 }] }, "messages[0].content"], [{ messages: [{ role: "tool", content: "x" }] }, "messages[0].tool_call_id", "missing_required_parameter"],
      [{ messages: [{ role: "assistant", content: null, tool_calls: [{ id: "a", function: { name: "f", arguments: {} } }] }] }, "messages[0].tool_calls[0]"],
      [{ messages: [{ role: "user", content: [{ type: "input_audio" }] }] }, "messages[0].content[0]", "unsupported_content"],
      [{ messages: [{ role: "user", content: [{ type: "image_url", image_url: { url: "https://example.org/a.png" } }] }] }, "messages[0].content[0]", "remote_image_not_allowed"],
      [{ messages: [{ role: "system", content: [{ type: "image_url", image_url: { url: "data:image/png;base64,AA" } }] }] }, "messages[0].content[0]", "image_role_not_allowed"],
      [{ temperature: "1" }, "temperature"], [{ temperature: -0.1 }, "temperature"], [{ top_p: 0 }, "top_p"], [{ min_p: 2 }, "min_p"], [{ top_k: 1.5 }, "top_k"], [{ seed: -1 }, "seed"], [{ seed: 1e300 }, "seed"],
      [{ max_tokens: 0 }, "max_tokens"], [{ max_completion_tokens: 1001 }, "max_completion_tokens"], [{ stop: ["a", "b", "c", "d", "e"] }, "stop"], [{ stop: "" }, "stop"], [{ stop: "é".repeat(129) }, "stop"],
      [{ n: 2 }, "n", "unsupported_parameter"], [{ logprobs: true }, "logprobs", "unsupported_parameter"], [{ top_logprobs: 3 }, "logprobs", "unsupported_parameter"], [{ modalities: ["text", "audio"] }, "modalities", "unsupported_parameter"],
      [{ functions: [] }, "functions", "unsupported_parameter"], [{ web_search_options: {} }, "web_search_options", "unsupported_parameter"], [{ response_format: "json" }, "response_format"],
      [{ tools: {} }, "tools"], [{ tools: [{ type: "custom", custom: {} }] }, "tools[0]"], [{ tools: [{ type: "function", function: {} }] }, "tools[0].function.name"], [{ tools: [{ type: "function", function: { name: "f", parameters: [] } }] }, "tools[0].function.parameters"],
      [{ tool_choice: "required" }, "tool_choice"], [{ tools: TOOLS, tool_choice: { type: "function", function: { name: "other" } } }, "tool_choice"], [{ tools: TOOLS, tool_choice: "always" }, "tool_choice"],
      [{ reasoning_effort: "very" }, "reasoning_effort"], [{ reasoning: { effort: 3 } }, "reasoning.effort"], [{ reasoning: "high" }, "reasoning"], [{ chat_template_kwargs: { enable_thinking: "no" } }, "chat_template_kwargs.enable_thinking"], [{ enable_thinking: 1 }, "enable_thinking"],
    ];
    for (const [more, param, code] of table) expect([Object.keys(more), refusal(more)]).toEqual([Object.keys(more), [400, param, code ?? "invalid_value"]]);
    const plain = { ...model, capabilities: { tools: false, images: false, thinking: false } };
    expect(refusal({ tools: TOOLS }, plain)).toEqual([400, "tools", "unsupported_parameter"]);
    expect(refusal({ messages: [{ role: "user", content: [{ type: "image_url", image_url: { url: "data:image/png;base64,AA" } }] }] }, plain)).toEqual([400, "messages[0].content[0]", "images_not_supported"]);
  });

  test("bodies and addresses that aren't right", async () => {
    const s = new Site();
    const { secret } = await s.person().key();
    const post = (body: string, headers = {}) => s.ask(secret, "/chat/completions", body, { headers });
    for (const b of ["", "{", "[]", "null", "5", "[".repeat(200_000)]) expect(await errorOf(await post(b))).toEqual([400, "invalid_json"]);
    expect(await errorOf(await post("{}", { "content-type": "text/plain" }))).toEqual([415, "unsupported_media_type"]);
    expect(await errorOf(await post("{}"))).toEqual([400, "missing_required_parameter"]);
    expect(await errorOf(await post(JSON.stringify({ model: MODEL, stream: "yes", messages: [] })))).toEqual([400, "invalid_value"]);
    expect(await errorOf(await post(JSON.stringify({ model: "gpt-9", messages: [] })))).toEqual([404, "model_not_found"]);
    expect(await errorOf(await post(`{"model":"${"x".repeat(MAX_BODY)}"}`))).toEqual([413, "payload_too_large"]);
    for (const [method, path, want] of [["POST", "/embeddings", 404], ["GET", "", 404], ["GET", "/", 404], ["GET", "/chat/completions", 405], ["DELETE", `/models/${MODEL}`, 405]] as const) {
      const r = await fetch(`${s.base}/v1${path}`, { method, headers: { authorization: `Bearer ${secret}` } });
      expect([path, r.status, r.headers.get("content-type")?.split(";")[0]]).toEqual([path, want, "application/json"]);
    }
    expect(s.app.outside.limits.idle).toBe(true);
    expect(s.rows()).toEqual([]); // none of them was a request to a model
  });
});

describe("turns", () => {
  test("written in slices, between others: one strict stream, the same text, and one row", async () => {
    const s = new Site(slow, { slice_tokens: 15 });
    const [ada, bo] = [s.person(), s.person("Bo")];
    const [a, b] = [await ada.key(), await bo.key("Script")];
    const ask = { reasoning_effort: "none", messages: [{ role: "user", content: "/table" }] };
    const [stream, other] = await Promise.all([s.chat(a.secret, { ...ask, stream: true, stream_options: { include_usage: true } }), s.chat(b.secret, ask)]);
    const raw = await stream.text();
    const alone = (await other.json()) as Json;
    const list = events(raw);
    expect(s.sent.filter((x) => x.resume_id).length).toBeGreaterThan(3);
    expect(textOf(list)).toBe(alone.choices[0].message.content);
    expect(raw).not.toMatch(/paused|resume_id|"prompt"|timings|queue_ms|reasoning_effort|warnings/);
    const chunks = list.slice(0, -1) as Json[];
    expect(list.at(-1)).toBe("done");
    for (const c of chunks) {
      expect(Object.keys(c).filter((k) => k !== "system_fingerprint").sort()).toEqual(["choices", "created", "id", "model", "object", "usage"]);
      expect(c.object).toBe("chat.completion.chunk");
      for (const x of c.choices) expect(Object.keys(x).sort()).toEqual(["delta", "finish_reason", "index", "logprobs"]);
    }
    expect(new Set(chunks.map((c) => c.id)).size).toBe(1);
    expect(chunks.filter((c) => c.choices[0]?.delta.role)).toHaveLength(1);
    expect(chunks.map((c) => c.choices[0]?.finish_reason).filter(Boolean)).toEqual(["stop"]);
    const rows = s.rows();
    expect(rows.map((r) => [r.category, r.key_name, r.user_id, r.outcome, r.counts, r.estimated]).sort()).toEqual([["key", "Laptop", ada.id, "done", 1, 0], ["key", "Script", bo.id, "done", 1, 0]].sort());
    expect(chunks.at(-1)!.usage.completion_tokens).toBe(rows.find((r) => r.key_name === "Laptop")!.output);
    expect(alone.usage.completion_tokens).toBe(rows.find((r) => r.key_name === "Script")!.output);
    expect(alone.usage.prompt_tokens).toBe(rows.find((r) => r.key_name === "Script")!.input);
  }, 30_000);

  test("while it waits a stream has begun and says so; the owner's chats and others go first", async () => {
    const s = new Site(slow);
    const ada = s.person();
    const { secret } = await ada.key();
    const first = s.chat(secret, { messages: [{ role: "user", content: "/long" }] }, { signal: AbortSignal.timeout(7000) }).then((r) => r.text(), () => "");
    await until(async () => (await s.mock()).writing === 1);
    const at = performance.now();
    const waits = await s.chat(secret, { stream: true });
    expect(waits.status).toBe(200);
    expect(performance.now() - at).toBeLessThan(3000);
    const reader = waits.body!.getReader();
    let quiet = "";
    while (quiet.length < 28) quiet += new TextDecoder().decode((await reader.read()).value);
    expect(quiet).toBe(": keep-alive\n\n: keep-alive\n\n"); // at once, and after 5 s
    expect(performance.now() - at).toBeGreaterThan(4000);
    await reader.cancel();
    await first;
    await until(() => s.app.outside.limits.idle);
  }, 15_000);

  test("the caller goes away: the writing stops, waiting or not, stream or not", async () => {
    const s = new Site(slow);
    await until(async () => (await s.mock()).writing === 0); // of the test before
    const { secret } = await s.person().key();
    const ask = (stream: boolean) => {
      const gone = new AbortController();
      const r = s.chat(secret, { stream, messages: [{ role: "user", content: "/long" }] }, { signal: gone.signal });
      r.catch(() => {});
      return { r, gone };
    };
    for (const stream of [true, false]) {
      const one = ask(stream);
      await until(async () => (await s.mock()).writing === 1);
      const two = ask(stream); // waits
      await until(() => s.app.nodes.all()[0]!.queue.turns.count.waiting === 1);
      if (stream) await (await one.r).body!.getReader().read();
      two.gone.abort();
      await until(() => s.rows().filter((r) => r.outcome === "stopped").length % 2 === 1);
      expect((await s.mock()).writing).toBe(1);
      one.gone.abort();
      await until(async () => (await s.mock()).writing === 0);
      await until(() => s.app.outside.limits.idle && !s.app.outside.busy);
    }
    await until(() => s.rows().every((r) => r.outcome === "stopped"));
    expect(s.rows()).toHaveLength(4);
  }, 20_000);

  test("a long silence doesn't end an answer in one piece", async () => {
    const s = new Site(slow, {}, 2); // seconds without a byte until Bun ends a connection
    const { secret } = await s.person().key();
    const at = performance.now();
    const r = await s.chat(secret, { reasoning_effort: "none", messages: [{ role: "user", content: "/stall" }] });
    expect([r.status, ((await r.json()) as Json).choices[0].finish_reason]).toEqual([200, "stop"]);
    expect(performance.now() - at).toBeGreaterThan(9000);
  }, 30_000);

  describe("an answer in one piece that takes long", () => {
    const quiet = { afterMs: 300, everyMs: 100 };
    /** Over a connection of its own: what comes, when, and how it ends. */
    async function raw(site: Site, secret: string, text: string, leaveAfterMs?: number) {
      const got: Array<{ at: number; text: string }> = [];
      const at = performance.now();
      const body = JSON.stringify({ model: MODEL, messages: [{ role: "user", content: text }] });
      await new Promise<void>((end, fail) => {
        void Bun.connect({ hostname: "127.0.0.1", port: Number(new URL(site.base).port), socket: {
          open: (s) => {
            s.write(`POST /v1/chat/completions HTTP/1.1\r\nHost: x\r\nAuthorization: Bearer ${secret}\r\nContent-Type: application/json\r\nContent-Length: ${body.length}\r\n\r\n${body}`);
            if (leaveAfterMs) setTimeout(() => s.terminate(), leaveAfterMs);
          },
          data: (s, d) => {
            got.push({ at: performance.now() - at, text: d.toString() });
            if (got.map((g) => g.text).join("").endsWith("\r\n0\r\n\r\n")) s.end();
          },
          close: () => end(), error: (_s, e) => fail(e), connectError: (_s, e) => fail(e),
        } });
      });
      const all = got.map((g) => g.text).join("");
      return { got, all, head: all.slice(0, all.indexOf("\r\n\r\n")), whole: all.endsWith("\r\n0\r\n\r\n") };
    }

    test("begins with newlines, and is JSON all the same", async () => {
      const site = new Site(slow, {}, 30, quiet);
      const { secret } = await site.person().key();
      const r = await raw(site, secret, "/table");
      expect(r.head).toMatch(/^HTTP\/1.1 200/);
      expect(r.head).toMatch(/content-type: application\/json/i);
      expect(r.got[0]!.at).toBeGreaterThan(280);
      expect(r.got[0]!.at).toBeLessThan(700);
      const gaps = r.got.slice(1).map((g, i) => g.at - r.got[i]!.at);
      expect(gaps.length).toBeGreaterThan(3);
      expect(Math.max(...gaps)).toBeLessThan(400);
      expect(r.whole).toBe(true);
      const res = await site.chat(secret);
      const text = await res.text();
      expect(text).toStartWith("\n\n");
      expect(JSON.parse(text).choices[0].message.content).toContain("|");
      expect((await site.client(secret).chat.completions.create({ model: MODEL, messages: [{ role: "user", content: "/table" }] })).choices[0]!.finish_reason).toBe("stop");
      expect(site.app.outside.limits.idle).toBe(true);
    }, 20_000);

    test("fails after that: the connection breaks off, and the client sees an error; before: the proper status", async () => {
      const site = new Site(slow, {}, 30, quiet);
      const who = site.person();
      const key = await who.key();
      const [r, theirs] = await Promise.all([
        raw(site, key.secret, "/stall hello"),
        site.client(key.secret).chat.completions.create({ model: MODEL, messages: [{ role: "user", content: "/stall hello" }] }).then(() => "an answer", (e: Error) => e.constructor.name),
        until(() => site.app.outside.busy).then(() => Bun.sleep(600)).then(() => who.ask("DELETE", `/api/keys/${key.id}`)),
      ]);
      expect(r.head).toMatch(/^HTTP\/1.1 200/);
      expect(r.whole).toBe(false);
      expect(r.all.slice(r.head.length)).not.toContain("{");
      expect(theirs).not.toBe("an answer");
      await until(() => site.app.outside.limits.idle);
      const again = await who.key("Other");
      const early = site.chat(again.secret, { messages: [{ role: "user", content: "/stall hello" }] });
      await until(() => site.app.outside.busy);
      await who.ask("DELETE", `/api/keys/${again.id}`);
      expect((await early).status).toBe(401);
    }, 20_000);

    test("the caller leaves: the work stops", async () => {
      const site = new Site(slow, {}, 30, quiet);
      const { secret } = await site.person().key();
      await raw(site, secret, "/stall hello", 600);
      await until(() => site.app.outside.limits.idle && !site.app.outside.busy, 2000);
      await until(async () => (await site.mock()).writing === 0);
    }, 20_000);
  });

  test("no node can take it", async () => {
    const s = new Site();
    const { secret } = await s.person().key();
    const n = s.app.nodes.all()[0]!;
    await s.app.nodes.look(0);
    s.app.nodes.change(n, { paused: true });
    const r = await s.chat(secret);
    expect(r.headers.get("retry-after")).toBe("30");
    expect(((await r.json()) as Json).error).toEqual({ message: "The model is paused right now. Try again later.", type: "server_error", param: null, code: "model_unavailable" });
    expect(((await (await s.ask(secret, "/models")).json()) as Json).data).toEqual([]);
    s.app.nodes.change(n, { paused: false });
    expect((await s.chat(secret)).status).toBe(200);
    // Full with others' requests: it's asked again, and the caller only waits.
    await s.mock({ allow: false });
    await s.app.nodes.look(0);
    expect(await errorOf(await s.chat(secret))).toEqual([503, "model_unavailable"]);
    // pi asks now and then whether it's back: its node is asked anew for that.
    const card = async () => { const r = await s.ask(secret, `/models/${encodeURIComponent(n.models[0]!.id)}`); return [r.status, ((await r.json()) as Json).available]; };
    expect(await card()).toEqual([200, false]);
    await s.mock({ allow: true });
    expect(await card()).toEqual([200, false]);
    (n as unknown as { askedAt: number }).askedAt = -Infinity;
    expect(await card()).toEqual([200, true]);
  }, 20_000);
});

describe("limits", () => {
  test("requests at the same time with one key", async () => {
    const s = new Site(slow);
    const ada = s.person();
    const [a, b] = [await ada.key("A"), await ada.key("B")];
    const gone = new AbortController();
    const all = Array.from({ length: AT_ONCE }, () => s.chat(a.secret, { stream: true, messages: [{ role: "user", content: "/long" }] }, { signal: gone.signal }).catch(() => null));
    await until(() => s.rows().length === AT_ONCE);
    const r = await s.chat(a.secret);
    expect(r.headers.get("retry-after")).toBe("5");
    expect(await errorOf(r)).toEqual([429, "too_many_requests"]);
    expect((await s.ask(a.secret, "/models")).status).toBe(200);
    const other = await s.chat(b.secret, { stream: true }, { signal: gone.signal });
    expect(other.status).toBe(200);
    gone.abort();
    await Promise.all(all);
    await until(() => s.app.outside.limits.idle);
  }, 20_000);

  test("requests at the same time over all of one person's keys; others don't notice", () => {
    const l = new Limits();
    const seats = [...Array(PERSON_AT_ONCE)].map((_, i) => l.enter(`k${i % 3}`, "ada"));
    expect(() => l.enter("k3", "ada")).toThrow(/over all your keys/);
    seats.push(l.enter("k4", "bob"));
    seats[0]!.leave();
    seats[0]!.leave();
    seats.push(l.enter("k3", "ada"));
    expect(() => l.enter("k3", "ada")).toThrow(/over all your keys/);
    seats.forEach((s) => s.leave());
    expect(l.idle).toBe(true);
  });

  test("bytes held for one person and for all; all of it given back", () => {
    const l = new Limits();
    const code = (f: () => void) => {
      try {
        f();
      } catch (e) {
        return [(e as ApiError).status, (e as ApiError).code];
      }
      return null;
    };
    const mib = 1024 * 1024;
    const [a, b, c, d] = [l.enter("k1", "ada"), l.enter("k2", "ada"), l.enter("k3", "bo"), l.enter("k4", "cy")];
    a.take(32 * mib);
    b.take(32 * mib);
    expect(code(() => b.take(1))).toEqual([429, "too_much_at_once"]);
    c.take(32 * mib);
    expect(code(() => d.take(1))).toEqual([503, "busy"]);
    a.leave();
    a.leave();
    a.take(5); // too late to count
    d.take(32 * mib);
    for (const x of [b, c, d]) x.leave();
    expect(l.idle).toBe(true);
  });
});

test("neither prompts nor answers nor keys are stored or logged", async () => {
  const said: string[] = [];
  const spies = (["log", "warn", "error", "info"] as const).map((k) => spyOn(console, k).mockImplementation((...a: unknown[]) => void said.push(a.map(String).join(" "))));
  try {
    const s = new Site();
    const { secret } = await s.person().key();
    const mark = "zebra-crossing-4711";
    const messages = [{ role: "system", content: mark }, { role: "user", content: `${mark} /table` }];
    const r = (await (await s.chat(secret, { messages })).json()) as Json;
    await (await s.chat(secret, { messages, stream: true })).text();
    await s.ask(secret, "/chat/completions", `{"model": ${mark}`);
    await s.chat(secret, { messages, temperature: mark });
    await s.mock({ refuse: "engine_error" });
    await s.chat(secret, { messages });
    await s.mock({ dieAfter: 5 });
    await s.chat(secret, { messages });
    s.app.store.db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
    const stored = readdirSync(s.dir).filter((f) => f.startsWith("web.sqlite")).map((f) => readFileSync(join(s.dir, f), "latin1")).join("");
    const answer = String(r.choices[0].message.content).slice(0, 40);
    for (const x of [mark, secret, secret.slice(0, 20), answer]) expect([x.slice(0, 5), stored.includes(x), said.join("\n").includes(x)]).toEqual([x.slice(0, 5), false, false]);
  } finally {
    spies.forEach((x) => x.mockRestore());
  }
});

test("a chunk with things nobody asked for is cleaned; one with nothing for the client is dropped", () => {
  const head = { id: "x", created: 1, model: "m" };
  expect(chunkFor({ ...head, choices: [], prompt: { tokens: 5 } }, { model: "asked", usage: true })).toBeNull();
  expect(chunkFor({ ...head, choices: [], usage: { prompt_tokens: 1, completion_tokens: 2 } }, { model: "asked", usage: false })).toBeNull();
  expect(chunkFor({ ...head, choices: [], usage: { prompt_tokens: 1, completion_tokens: 2, x: 1, prompt_tokens_details: { cached_tokens: 1, disk_tokens: 1 } }, timings: {} }, { model: "asked", usage: true })).toEqual({ ...head, model: "asked", object: "chat.completion.chunk", choices: [], usage: { prompt_tokens: 1, completion_tokens: 2, total_tokens: 3, prompt_tokens_details: { cached_tokens: 1 } } });
  expect(chunkFor({ ...head, warnings: [], choices: [{ index: 0, delta: { content: "a", z: 1 }, finish_reason: "other", truncated_in_thinking: true }] }, { model: "asked", usage: false })).toEqual({ ...head, model: "asked", object: "chat.completion.chunk", choices: [{ index: 0, delta: { content: "a" }, logprobs: null, finish_reason: "stop" }] });
});
