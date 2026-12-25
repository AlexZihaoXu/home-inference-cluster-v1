// Only what's new goes to a node (INF-15): names of conversations, what the node is sent for the web chat and for programs, and
// what happens when it has forgotten one. The mock node keeps conversations like the real one; the real one's tests read the
// same thread-cases.json.

import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import type { Subprocess } from "bun";
import OpenAI from "openai";
import { createApp, type App } from "../src/app.ts";
import { parseConfig } from "../src/config.ts";
import { Known, next, scopeOf, START, Talk } from "../src/nodes/threads.ts";
import { readBody } from "../src/outside/body.ts";
import { ApiError } from "../src/outside/errors.ts";
import { MAX_BODY } from "../src/outside/limits.ts";
import { elementsOf } from "../src/outside/slices.ts";
import { drawPng } from "../src/photos/stub.ts";
import { fetchAs } from "./helpers.ts";
import { namesOf, onlyWhatsNew } from "./thread-client.ts";

type Json = Record<string, any>;
const NODE_KEY = "test-key-0123456789abcdef";
const MODEL = "mock-nemochonk_mxfp4";
const root = mkdtempSync(join(tmpdir(), "web-threads-"));
const cases = (await Bun.file(join(import.meta.dir, "thread-cases.json")).json()) as { start: string; cases: Array<{ about: string; messages: string; names: string[] }> };
const until = async (what: () => unknown | Promise<unknown>, ms = 8000) => {
  for (const end = Date.now() + ms; Date.now() < end; await Bun.sleep(5)) if (await what()) return;
  throw new Error("timed out");
};

describe("names", () => {
  test("the same as the node's, from the bytes of a request", () => {
    expect(START.toString("hex")).toBe(cases.start);
    for (const c of cases.cases) {
      const list = elementsOf(Buffer.from(`{"a":{"messages":[1]}, "model" : "x\\"", "messages": ${c.messages} ,"b":[{}]}`), "messages")!;
      let name: Buffer = START;
      expect([c.about, list.map((m) => (name = next(name, m)).toString("hex"))]).toEqual([c.about, c.names]);
    }
  });
  test("the example client's: what JSON.stringify writes is what the server reads", () => {
    for (const c of cases.cases) {
      const written = (JSON.parse(c.messages) as Json[]).map((m) => JSON.stringify(m));
      const list = elementsOf(Buffer.from(`{"messages":[${written.join(",")}]}`), "messages")!;
      let name: Buffer = START;
      expect(namesOf(written).slice(1)).toEqual(list.map((m) => (name = next(name, m)).toString("hex")));
    }
    expect(namesOf((JSON.parse(cases.cases[1]!.messages) as Json[]).map((m) => JSON.stringify(m))).slice(1)).toEqual(cases.cases[1]!.names);
  });
  test("taking a request apart: whatever JSON there is", () => {
    const text = (n: number) => Array.from({ length: n }, () => ['"', "\\", "{", "}", "[", "]", ",", ":", " ", "é", "😀", "\n", "a", "messages"][Math.floor(Math.random() * 14)]).join("");
    const any = (deep: number): unknown => {
      const k = Math.floor(Math.random() * (deep > 0 ? 7 : 5));
      if (k === 5) return Array.from({ length: 3 }, () => any(deep - 1));
      return k === 6 ? { [text(3)]: any(deep - 1), messages: any(deep - 1) } : [text(6), 1.5e-7, true, null, ""][k];
    };
    for (let i = 0; i < 2000; i++) {
      const o = { [text(4)]: any(3), messages: Array.from({ length: i % 5 }, () => any(3)), [text(2)]: any(2) };
      const json = JSON.stringify(o, null, i % 3);
      const [parsed, got] = [(JSON.parse(json) as Json).messages, elementsOf(Buffer.from(json), "messages")];
      if (Array.isArray(parsed)) expect(got!.map((b) => JSON.parse(b.toString()))).toEqual(parsed);
    }
    for (const [json, n] of [["{}", null], ["[]", null], ['{"messages":3}', null], ['{"messages":[]}', 0], ['{"messages":[1],"messages":[1,2]}', 2], ['{"mess\\u0061ges":[1]}', 1], ['{"messages":[1],"messages":null}', null]] as const) expect(elementsOf(Buffer.from(json), "messages")?.length ?? null).toBe(n);
    // Very many, and very long: not in the square of it.
    const many = Buffer.from(`{"messages":[${'{"role":"user","content":"\\\\\\""},'.repeat(300_000)}0]}`);
    const at = performance.now();
    expect(elementsOf(many, "messages")).toHaveLength(300_001);
    expect(elementsOf(Buffer.from(`{"messages":["${"\\\\".repeat(5e6)}"]}`), "messages")).toHaveLength(1);
    expect(performance.now() - at).toBeLessThan(3000);
  });
  test("a node's memory as the server sees it: for a while, and only so many", () => {
    let now = 0;
    const k = new Known(() => now);
    const [size, name] = [{ messages: 1, bytes: 1, chars: 1, images: 0, node: START }, (i: number) => next(START, String(i))];
    k.put("a", name(0), size);
    expect(k.get("a", name(0))).toBeNull(); // the node hasn't said for how long
    k.ttlMs = 600_000;
    k.put("a", name(0), size);
    expect([k.get("a", name(0))?.node, k.get("b", name(0)), k.get("a", name(1))]).toEqual([START, null, null]);
    now = 595_000;
    expect(k.get("a", name(0))).toBeNull();
    for (let i = 0; i < 12_000; i++) k.put("a", name(i), size);
    expect([k.size, k.get("a", name(1)), !!k.get("a", name(11_999))]).toEqual([10_000, null, true]);
  });
});

describe("packed bodies", () => {
  const request = (body: Uint8Array<ArrayBuffer> | ReadableStream, how: string) => new Request("http://x/", { method: "POST", body, headers: how ? { "content-encoding": how } : {} });
  const read = (body: Uint8Array<ArrayBuffer>, how: string, max = 1024 * 1024) => {
    let taken = 0;
    return readBody(request(body, how), max, (n) => (taken += n)).then((b) => [b.toString(), taken], (e: ApiError) => [e.status, e.code, taken]);
  };
  const text = "Hello, hello, hello! é😀".repeat(1000);
  const bytes = Buffer.byteLength(text);
  test("gzip, zstd or as it is", async () => {
    expect(await read(Bun.gzipSync(text), "gzip")).toEqual([text, bytes]);
    expect(await read(Bun.gzipSync(text), " GZIP ")).toEqual([text, bytes]);
    expect(await read(Buffer.from(Bun.zstdCompressSync(text)), "zstd")).toEqual([text, bytes]);
    expect(await read(Buffer.from(text), "")).toEqual([text, bytes]);
    expect(await read(Buffer.from(text), "identity")).toEqual([text, bytes]);
  });
  test("broken, unknown, or a bomb: refused, without unpacking more than the limit", async () => {
    for (const how of ["gzip", "zstd"]) {
      const pack = (s: Uint8Array<ArrayBuffer>) => (how === "gzip" ? Bun.gzipSync(s) : Buffer.from(Bun.zstdCompressSync(s)));
      expect(await read(Buffer.from(text), how)).toEqual([400, "invalid_encoding", 0]);
      const whole = Buffer.from(pack(Buffer.from(text)));
      // Cut short: an error, or (zstd in Bun 1.4) what there was of it, which is no JSON then.
      for (const part of [whole.subarray(0, whole.length - 5), Buffer.alloc(0)]) {
        const [got, code] = await read(part, how);
        if (how === "gzip" || typeof got === "number") expect([got, code]).toEqual([400, "invalid_encoding"]);
        else expect(text.startsWith(got as string) && got !== text).toBe(true);
      }
      const bomb = pack(Buffer.alloc(500 * 1024 * 1024));
      const [before, at] = [process.memoryUsage().rss, performance.now()];
      const [status, code, taken] = await read(Buffer.from(bomb), how);
      expect([status, code]).toEqual([413, "payload_too_large"]);
      expect(taken).toBeLessThanOrEqual(1024 * 1024);
      expect(process.memoryUsage().rss - before).toBeLessThan(100 * 1024 * 1024);
      expect(performance.now() - at).toBeLessThan(1000);
    }
    // In many pieces, of which most are never read.
    let pulled = 0;
    const endless = new ReadableStream({ pull: (c) => void (pulled++, c.enqueue(pulled === 1 ? Bun.gzipSync(Buffer.alloc(20 * 1024 * 1024)).subarray(0, -8) : new Uint8Array(1000))) });
    expect(await readBody(request(endless, "gzip"), 1024 * 1024, () => {}).catch((e: ApiError) => e.code)).toBe("payload_too_large");
    await Bun.sleep(20);
    expect(pulled).toBeLessThan(100);
    for (const how of ["br", "deflate", "gzip, gzip", "x"]) expect(await read(Buffer.from(text), how)).toEqual([415, "unsupported_encoding", 0]);
    expect(await read(Buffer.from(text), "", 10)).toEqual([413, "payload_too_large", 0]);
  });
});

const mocks: Subprocess[] = [];
const open = new Set<Site>();
async function startMock(env: Record<string, string> = {}): Promise<string> {
  const p = Bun.spawn(["bun", resolve(import.meta.dir, "../../dev/mock-node.ts"), "--port", "0"], { env: { ...process.env, MOCK_NODE_KEY: NODE_KEY, MOCK_TOKENS_PER_S: "5000", MOCK_THINK_SCALE: "0.2", ...env }, stdout: "pipe", stderr: "inherit" });
  mocks.push(p);
  const reader = (p.stdout as ReadableStream<Uint8Array>).getReader();
  const url = /listening on (http:\/\/\S+)/.exec(new TextDecoder().decode((await reader.read()).value))![1]!;
  reader.releaseLock();
  return url;
}
let [one, old] = ["", ""];
beforeAll(async () => {
  writeFileSync(join(root, "key"), NODE_KEY, { mode: 0o600 });
  [one, old] = await Promise.all([startMock(), startMock({ MOCK_THREADS: "0" })]);
});
afterEach(async () => {
  for (const s of [...open]) await s.stop();
});
afterAll(() => {
  mocks.forEach((m) => m.kill());
  rmSync(root, { recursive: true, force: true });
});

/** The app with a node behind a relay that keeps what the node was sent, whole. */
class Site {
  static n = 0;
  readonly app: App;
  readonly sent: Array<{ body: Json; size: number; status: number }> = [];
  readonly base: string;
  private readonly relay: ReturnType<typeof Bun.serve>;
  private readonly server: ReturnType<typeof Bun.serve>;
  constructor(readonly node = one) {
    const dir = join(root, `s${Site.n++}`);
    this.relay = Bun.serve({
      hostname: "127.0.0.1", port: 0, idleTimeout: 0, maxRequestBodySize: 64 * 1024 * 1024,
      fetch: async (q) => {
        const bytes = q.method === "POST" ? Buffer.from(await q.arrayBuffer()) : undefined;
        const packed = q.headers.get("content-encoding");
        const headers = { authorization: q.headers.get("authorization") ?? "", "content-type": "application/json", ...(packed ? { "content-encoding": packed } : {}) };
        const r = await fetch(node + new URL(q.url).pathname, { method: q.method, headers, body: bytes, signal: q.signal });
        if (bytes) this.sent.push({ body: JSON.parse(Buffer.from(packed ? Bun.gunzipSync(bytes) : bytes).toString()) as Json, size: bytes.length, status: r.status });
        return r;
      },
    });
    this.app = createApp(parseConfig({ node: { url: `http://127.0.0.1:${this.relay.port}`, key_file: join(root, "key"), model: MODEL }, data_dir: dir, ui_dir: dir, web_tools: "off" }, (p) => readFileSync(p, "utf8")), { flushMs: 20, keepMs: 20 });
    this.server = Bun.serve({ hostname: "127.0.0.1", port: 0, maxRequestBodySize: MAX_BODY + 1024 * 1024, fetch: (q, s) => this.app.fetch(q, s) });
    this.base = `http://127.0.0.1:${this.server.port}`;
    open.add(this);
  }
  async stop() {
    if (!open.delete(this)) return;
    this.server.stop(true);
    await this.app.shutdown();
    this.relay.stop(true);
  }
  mock = async (set?: object) => (await fetch(`${this.node}/mock`, { method: set ? "POST" : "GET", headers: { authorization: `Bearer ${NODE_KEY}` }, ...(set ? { body: JSON.stringify(set) } : {}) })).json() as Promise<Json>;
  person(name = "Ada") {
    const f = fetchAs(this.app, name);
    const id = this.app.store.db.query<{ id: string }, [string]>("SELECT id FROM users WHERE name = ? ORDER BY rowid DESC").get(name)!.id;
    const ask = async (method: string, path: string, body?: unknown) => {
      const r = await f(this.base + path, { method, ...(body === undefined ? {} : body instanceof FormData ? { body } : { headers: { "content-type": "application/json" }, body: JSON.stringify(body) }) });
      if (!r.ok) throw new Error(`${path}: ${r.status} ${await r.text()}`);
      return (await r.json()) as Json;
    };
    return { id, ask, key: async (name = "Laptop") => (await ask("POST", "/api/keys", { name })).secret as string };
  }
  post = (secret: string, body: Json | string | Uint8Array<ArrayBuffer>, headers: Record<string, string> = {}) =>
    fetch(`${this.base}/v1/chat/completions`, { method: "POST", headers: { authorization: `Bearer ${secret}`, "content-type": "application/json", ...headers }, body: typeof body === "string" || body instanceof Uint8Array ? body : JSON.stringify({ model: MODEL, ...body }) });
  /** The messages of each request to the node (not of the slices after the first), with how it went. */
  get messages() {
    return this.sent.filter((s) => s.body.messages).map((s) => s.body.messages.length as number);
  }
  rows = () => this.app.store.db.query<Json, []>("SELECT outcome, error, input FROM usage ORDER BY id").all();
}
const user = (text: string) => ({ role: "user", content: text });
const assistant = (text: string) => ({ role: "assistant", content: text });

describe("programs that know nothing of it", () => {
  test("the node only gets what's new: going on, writing the last one anew, another branch, once more", async () => {
    const s = new Site();
    const ada = s.person();
    const secret = await ada.key();
    const ask = async (...messages: Json[]) => {
      const r = await s.post(secret, { messages });
      expect([r.status, r.headers.get("x-thread")]).toEqual([200, null]);
      return (await r.json()) as Json;
    };
    const start = [{ role: "system", content: "Be brief." }, user("/table one")];
    const a = assistant((await ask(...start)).choices[0].message.content);
    const second = await ask(...start, a, user("/table two"));
    await ask(...start, a, user("/table two, written anew"));
    await ask(...start, a, user("/table two, written anew")); // the same again
    await ask(...start.slice(0, 1), user("/table quite another"));
    expect(s.messages).toEqual([2, 2, 1, 0, 1]);
    expect(s.sent[1]!.body.thread).toEqual({ scope: scopeOf(ada.id), base: namesOf(start.map((m) => JSON.stringify(m))).at(-1) });
    expect(s.sent[1]!.body.messages).toEqual([a, user("/table two")]);
    // The model had all of it before it: what was used counts whole.
    expect(second.usage.prompt_tokens).toBeGreaterThan(30);
    expect(s.rows().map((r) => r.outcome)).toEqual(["done", "done", "done", "done", "done"]);
    expect(s.sent.every((x) => x.status === 200)).toBe(true);
  });

  test("the node forgets: everything goes there once, and nobody notices", async () => {
    const s = new Site();
    const secret = await s.person().key();
    const messages: Json[] = [user("/table one")];
    for (let i = 0; i < 3; i++) {
      if (i === 2) await s.mock({ forgetThreads: true });
      const r = await s.post(secret, { messages, stream: i % 2 === 0 });
      expect(r.status).toBe(200);
      await r.text();
      messages.push(assistant("ok"), user("/table more"));
    }
    await (await s.post(secret, { messages })).text();
    expect(s.sent.filter((x) => x.body.messages).map((x) => [x.body.messages.length, x.status])).toEqual([[1, 200], [2, 200], [2, 409], [5, 200], [2, 200]]);
    expect(s.rows().map((r) => r.outcome)).toEqual(["done", "done", "done", "done"]);
  });

  test("people don't share anything, whatever they send", async () => {
    const s = new Site();
    const [ada, bob] = [s.person("Ada"), s.person("Bob")];
    const messages = [user("/table the same for both")];
    for (const secret of [await ada.key(), await bob.key()]) await (await s.post(secret, { messages })).text();
    expect(s.messages).toEqual([1, 1]);
    expect(s.sent.map((x) => x.body.thread)).toEqual([{ scope: scopeOf(ada.id) }, { scope: scopeOf(bob.id) }]);
    expect(JSON.stringify(s.sent)).not.toContain(ada.id);
  });

  test("a node that can't remember gets everything each time, unpacked", async () => {
    const s = new Site(old);
    const secret = await s.person().key();
    for (const messages of [[user("/table 1")], [user("/table 1"), assistant("ok"), user("/table 2 ".repeat(400))]]) {
      const r = await s.post(secret, { messages, thread: {} });
      expect([r.status, r.headers.get("x-thread")]).toEqual([200, null]);
      await r.text();
    }
    expect(s.messages).toEqual([1, 3]);
    expect(s.sent.some((x) => x.body.thread)).toBe(false);
  });

  test("two at once in one conversation", async () => {
    const s = new Site();
    const secret = await s.person().key();
    const start = [user("/table begin")];
    await (await s.post(secret, { messages: start })).text();
    const all = await Promise.all([1, 2, 3, 4].map(async (i) => (await s.post(secret, { messages: [...start, assistant("ok"), user(`/table ${i}`)] })).status));
    expect(all).toEqual([200, 200, 200, 200]);
    // Those who had to wait for a slot may find that the node has the answer by now, too.
    expect(s.messages.slice(0, 3)).toEqual([1, 2, 2]);
    expect(s.messages.slice(3).every((n) => n === 1 || n === 2)).toBe(true);
  });

  test("a full node is asked again without sending it all again", async () => {
    const s = new Site();
    const secret = await s.person().key();
    await s.mock({ busy: 1 });
    const r = await s.post(secret, { messages: [user("/table"), assistant("x"), user("/table again")] });
    await r.text();
    expect(s.sent.map((x) => [x.body.messages.length, x.status])).toEqual([[3, 429], [0, 200]]);
  }, 15_000);
});

describe("programs that send only what's new", () => {
  test("the official client with the example's fetch: streams, tools, pictures, a node that forgets", async () => {
    const s = new Site();
    const secret = await s.person().key();
    const got: Array<{ status: number; messages: number; packed: boolean }> = [];
    const ai = new OpenAI({ apiKey: secret, baseURL: `${s.base}/v1`, maxRetries: 0, fetch: onlyWhatsNew(async (url, init) => {
      const r = await fetch(url as string, init);
      const packed = typeof init!.body !== "string";
      got.push({ status: r.status, packed, messages: (JSON.parse(packed ? Buffer.from(Bun.gunzipSync(init!.body as Uint8Array<ArrayBuffer>)).toString() : (init!.body as string)) as Json).messages.length });
      return r;
    }) as typeof fetch });
    const url = `data:image/png;base64,${Buffer.from(drawPng(40, 30)).toString("base64")}`;
    const messages: OpenAI.ChatCompletionMessageParam[] = [{ role: "system", content: "Be brief.\n<é>" }, { role: "user", content: [{ type: "text", text: "/table" }, { type: "image_url", image_url: { url, detail: "low" } }] }];
    const turn = async (text: string, stream: boolean) => {
      messages.push({ role: "user", content: text });
      const ask = { model: MODEL, messages };
      const m = stream ? (await ai.chat.completions.stream(ask).finalChatCompletion()).choices[0]!.message : (await ai.chat.completions.create(ask)).choices[0]!.message;
      expect(m.content).toContain("|");
      messages.push(m);
    };
    await turn("/table 1", true);
    await turn("/table 2", false);
    await turn("/table 3", true);
    expect(got).toEqual([{ status: 200, messages: 3, packed: false }, { status: 200, messages: 2, packed: true }, { status: 200, messages: 2, packed: true }]);
    expect(s.messages).toEqual([3, 2, 2]);
    // The node restarts: it says so, the server passes it on, the client sends everything, once.
    await s.mock({ forgetThreads: true });
    await turn("/table 4", true);
    expect(got.slice(3).map((g) => [g.status, g.messages])).toEqual([[409, 2], [200, 9]]);
    await turn("/table 5", false);
    // The last one written anew.
    messages.splice(-2);
    await turn("/table 5b", true);
    expect(got.slice(5).map((g) => [g.status, g.messages])).toEqual([[200, 2], [200, 2]]);
    // What the server didn't know itself wasn't sent anywhere.
    expect(s.rows().filter((r) => r.outcome === "done")).toHaveLength(6);
  }, 20_000);

  test("what comes back, and what is refused", async () => {
    const s = new Site();
    const [ada, bob] = [s.person("Ada"), s.person("Bob")];
    const [secret, other, theirs] = [await ada.key(), await ada.key("Another"), await bob.key()];
    const raw = ['{ "role":"user",  "content":"/table \\u00e9", "name": "x" }', '{"content":"ok","role":"assistant"}', '{"role":"user","content":"/table 2"}'];
    const names = namesOf(raw);
    const ask = async (who: string, thread: unknown, list: string[] | null, more: Json = {}) => {
      const r = await s.post(who, `${JSON.stringify({ model: MODEL, thread, ...more }).slice(0, -1)}${list ? `,"messages":[ ${list.join(" , ")} ]` : ""}}`);
      const text = await r.text();
      return [r.status, r.headers.get("x-thread") ?? (r.status === 200 ? null : (JSON.parse(text) as Json).error.code)];
    };
    expect(await ask(secret, {}, raw.slice(0, 1))).toEqual([200, names[1]!]);
    expect(await ask(secret, { base: names[1] }, raw.slice(1))).toEqual([200, names[3]!]);
    expect(s.sent[1]!.body.messages).toEqual([assistant("ok"), user("/table 2")]);
    expect(await ask(other, { base: names[3] }, null)).toEqual([200, names[3]!]); // the same person, another key, nothing new
    expect(await ask(secret, { base: null }, raw, { stream: true })).toEqual([200, names[3]!]);
    const before = s.sent.length;
    expect(await ask(theirs, { base: names[1] }, raw.slice(1))).toEqual([409, "thread_unknown"]);
    expect(await ask(secret, { base: "0".repeat(64) }, raw)).toEqual([409, "thread_unknown"]);
    expect(await ask(secret, { base: cases.start }, raw)).toEqual([409, "thread_unknown"]);
    for (const thread of ["x", 1, [], { base: 1 }, { base: names[1]!.toUpperCase() }, { base: "abc" }]) expect(await ask(secret, thread, raw)).toEqual([400, "invalid_value"]);
    expect(await ask(secret, {}, null)).toEqual([400, "missing_required_parameter"]);
    expect(await ask(secret, {}, [])).toEqual([400, "invalid_value"]);
    expect(await ask(secret, { base: names[1] }, ['{"role":"x"}'])).toEqual([400, "invalid_value"]);
    expect([s.sent.length, s.rows().length]).toEqual([before, before]); // nobody was asked, and nothing stands in the list of requests
    const e = ((await (await s.post(secret, { thread: { base: "0".repeat(64) }, messages: [] })).json()) as Json).error;
    expect(e).toEqual({ message: "This conversation isn't remembered (any more). Send all of its messages.", type: "invalid_request_error", param: "thread.base", code: "thread_unknown" });
    // A program can't choose whose it is.
    await ask(secret, { base: names[1], scope: scopeOf(bob.id) }, raw.slice(1));
    expect(s.sent.at(-1)!.body.thread.scope).toBe(scopeOf(ada.id));
    expect(s.app.outside.limits.idle).toBe(true);
  });

  test("the limits are on the whole conversation", async () => {
    const s = new Site();
    const secret = await s.person().key();
    const ask = async (thread: object, messages: Json[]) => {
      const r = await s.post(secret, { thread, messages });
      const body = (await r.json()) as Json;
      return { status: r.status, code: body.error?.code, name: r.headers.get("x-thread")! };
    };
    const many = await ask({}, Array.from({ length: 4999 }, (_, i) => user(String(i))).concat(user("/table")));
    expect(many.status).toBe(200);
    expect(await ask({ base: many.name }, [user("one more")])).toMatchObject({ status: 400, code: "too_many_messages" });
    const large = await ask({}, [user(`/table ${"x".repeat(20 * 1024 * 1024)}`)]);
    expect(large.status).toBe(200);
    expect(await ask({ base: large.name }, [user("y".repeat(13 * 1024 * 1024))])).toMatchObject({ status: 413, code: "payload_too_large" });
    expect((await ask({ base: large.name }, [assistant("ok"), user("/table")])).status).toBe(200);
  }, 20_000);

  test("while it waits for a turn the node forgets: the stream says so first, and the example sends everything", async () => {
    const node = await startMock({ MOCK_SLOTS: "1", MOCK_TOKENS_PER_S: "400" });
    const s = new Site(node);
    const [secret, busy] = [await s.person("Ada").key(), await s.person("Bob").key()];
    const statuses: number[] = [];
    const f = onlyWhatsNew(async (u, i) => {
      const r = await fetch(u as string, i);
      statuses.push(r.status);
      return r;
    });
    const send = (messages: Json[]) => f(`${s.base}/v1/chat/completions`, { method: "POST", headers: { authorization: `Bearer ${secret}`, "content-type": "application/json" }, body: JSON.stringify({ model: MODEL, stream: true, messages }) });
    expect(await (await send([user("/table one")])).text()).toContain("[DONE]");
    const other = s.post(busy, { stream: true, messages: [user("/code")] }).then((r) => r.text());
    await until(async () => (await s.mock()).writing === 1);
    const waits = send([user("/table one"), assistant("ok"), user("/table two")]);
    await waits; // it has begun: the status is out
    await s.mock({ forgetThreads: true });
    const text = await (await waits).text();
    expect(text).toContain("[DONE]");
    expect(text).not.toContain("thread_unknown");
    expect(statuses).toEqual([200, 200, 200]);
    expect(await other).toContain("[DONE]");
    // The one that came to nothing doesn't count as anything used.
    expect(s.rows().filter((r) => r.error === "thread_unknown").map((r) => r.input)).toEqual([0]);
  }, 40_000);

  test("packed requests, and the way to know that they work", async () => {
    const s = new Site();
    const secret = await s.person().key();
    const body = JSON.stringify({ model: MODEL, thread: {}, messages: [user("/table é")] });
    const name = namesOf([JSON.stringify(user("/table é"))])[1]!;
    for (const [how, data] of [["gzip", Bun.gzipSync(body)], ["zstd", Bun.zstdCompressSync(body)]] as const) {
      const r = await s.post(secret, new Uint8Array(data), { "content-encoding": how });
      expect([r.status, r.headers.get("x-thread"), r.headers.get("accept-encoding")]).toEqual([200, name, "gzip, zstd"]);
      await r.text();
    }
    const no = await s.post(secret, body, { "content-encoding": "br" });
    expect([no.status, no.headers.get("accept-encoding")]).toEqual([415, "gzip, zstd"]);
    const bomb = await s.post(secret, new Uint8Array(Bun.gzipSync(Buffer.alloc(200 * 1024 * 1024))), { "content-encoding": "gzip" });
    expect(bomb.status).toBe(413);
    expect(s.app.outside.limits.idle).toBe(true);
  });
});

describe("the web chat", () => {
  const png = (n: number) => Buffer.concat([drawPng(40, 30), Buffer.alloc(200_000, n)]);
  async function chatOf(s: Site) {
    const ada = s.person();
    const { chat } = await ada.ask("POST", "/api/chats", {});
    let parentId: string | null = null;
    const image = async (n: number) => {
      const fd = new FormData();
      fd.append("file", new Blob([png(n)]), "x.png");
      return (await ada.ask("POST", "/api/attachments", fd)).id as string;
    };
    const say = async (text: string, o: { attachments?: string[]; parentId?: string | null } = {}) => {
      const before = o.parentId !== undefined ? o.parentId : parentId;
      const r = await ada.ask("POST", `/api/chats/${chat.id}/messages`, { text, ...(o.attachments ? { attachments: o.attachments } : {}), parentId: before, ...(o.parentId !== undefined ? { edit: true } : {}) });
      await until(() => !s.app.runs.isBusy(chat.id));
      const m = ((await ada.ask("GET", `/api/chats/${chat.id}`)).messages as Json[]).at(-1)!;
      expect([m.status, m.content.length > 0]).toEqual(["done", true]);
      parentId = r.messageId;
      return { ...r, content: m.content as string } as Json;
    };
    /** What went to the node in requests of the chat (titles have no thread). */
    const sent = () => s.sent.filter((x) => x.body.messages && (x.body.thread || !JSON.stringify(x.body.messages).includes("short title")));
    return { ada, chat, image, say, sent };
  }

  test("pictures go to the node once, and are read from the disk once", async () => {
    const s = new Site();
    const c = await chatOf(s);
    const first = await c.say("look /table", { attachments: [await c.image(1), await c.image(2)] });
    expect(first.content).toContain("2 image(s) received");
    const file = Bun.file;
    let reads = 0;
    Bun.file = ((p: string, o?: BlobPropertyBag) => {
      const f = file(p, o);
      if (!String(p).includes("attachments")) return f;
      const read = f.arrayBuffer.bind(f);
      f.arrayBuffer = () => (reads++, read());
      return f;
    }) as typeof Bun.file;
    try {
      const two = await c.say("and now /table");
      await c.say("written anew /table", { parentId: first.messageId });
      expect(two.content).toContain("|");
      expect(reads).toBe(0);
      // The node restarted: they're needed again.
      await s.mock({ forgetThreads: true });
      await c.say("still there? /table");
      expect(reads).toBe(2);
    } finally {
      Bun.file = file;
    }
    const sent = c.sent();
    expect(sent.map((x) => [x.body.messages.length, x.status])).toEqual([[2, 200], [2, 200], [1, 200], [2, 409], [6, 200]]);
    const url = `data:image/png;base64,${png(1).toString("base64")}`;
    expect(sent[0]!.body.messages[1].content[1]).toEqual({ type: "image_url", image_url: { url } });
    expect(sent.at(-1)!.body.messages[1].content[1]).toEqual({ type: "image_url", image_url: { url } });
    expect(sent[1]!.size).toBeLessThan(5000);
    expect(JSON.stringify(sent)).not.toContain("picture:");
  }, 20_000);

  test("what looks like a picture's id in a text, or from a program, stays what it is", async () => {
    const s = new Site();
    const c = await chatOf(s);
    const id = await c.image(1);
    const text = `data:image/png;base64,picture:${id} /table`;
    await c.say(text);
    expect(c.sent()[0]!.body.messages[1].content).toEndWith(`</system-note>\n\n${text}`);
    const url = `data:image/png;base64,picture:${id}`;
    await (await s.post(await c.ada.key(), { messages: [{ role: "user", content: [{ type: "image_url", image_url: { url } }] }] })).text();
    expect(s.sent.at(-1)!.body.messages[0].content[0].image_url.url).toBe(url);
  });

  test("an old node: as ever", async () => {
    const s = new Site(old);
    const c = await chatOf(s);
    await c.say("look /table", { attachments: [await c.image(1)] });
    await c.say("and now /table");
    expect(c.sent().map((x) => x.body.messages.length)).toEqual([2, 4]);
    expect(c.sent()[1]!.body.messages[1].content[1].image_url.url).toHaveLength(png(1).toString("base64").length + 22);
  });
});

test("another node gets everything; a program that brought only what's new is told", async () => {
  const s = new Site();
  const two = await startMock({ MOCK_NAME: "two" });
  const ada = s.person();
  const secret = await ada.key();
  const first = (await (await s.post(secret, { thread: {}, messages: [user("/table one")] })).text(), namesOf([JSON.stringify(user("/table one"))])[1]!);
  const { nodes } = s.app;
  const a = nodes.all()[0]!;
  const b = nodes.add({ name: "two", address: two, keys: { inference: NODE_KEY }, web: false } as Parameters<typeof nodes.add>[0]);
  await b.look(0);
  nodes.change(a, { paused: true });
  const r = await s.post(secret, { thread: { base: first }, messages: [assistant("ok"), user("/table two")] });
  expect(r.status).toBe(409);
  const whole = await s.post(secret, { messages: [user("/table one"), assistant("ok"), user("/table two")] });
  expect(whole.status).toBe(200);
  await whole.text();
  const mock = (await (await fetch(`${two}/mock`, { headers: { authorization: `Bearer ${NODE_KEY}` } })).json()) as Json;
  expect([mock.messages, mock.remembered]).toEqual([3, 3]);
});

test("a talk keeps nothing it doesn't need", async () => {
  const known = new Known();
  known.ttlMs = 600_000;
  const messages = [user("a"), assistant("b"), user("c")];
  const talk = new Talk({ model: "m", messages }, { person: "p" });
  const never = new AbortController().signal;
  const load = (await talk.load(known, false, never))!;
  expect([load.from, load.json]).toEqual([null, messages.map((m) => JSON.stringify(m)).join(",")]);
  load.keep(known);
  // The end, and before each message of the person's: where someone may go on from.
  expect(known.size).toBe(2);
  const again = new Talk({ model: "m", messages: [...messages.slice(0, 2), user("other")] }, { person: "p" });
  expect((await again.load(known, false, never))!.json).toBe(JSON.stringify(user("other")));
  expect((await again.load(known, true, never))!.from).toBeNull();
  expect((await new Talk({ messages }, { person: "q" }).load(known, false, never))!.from).toBeNull();
  talk.free();
  expect(JSON.stringify(talk)).not.toContain('content');
});
