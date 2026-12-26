// What is counted as use (INF-9), end to end: the web server with one slot at the mock node and small slices.

import { Pace } from "../src/pace.ts";
import { Database } from "bun:sqlite";
import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import type { Subprocess } from "bun";
import { createApp, type App } from "../src/app.ts";
import { parseConfig } from "../src/config.ts";
import { NodeQueue } from "../src/node-queue.ts";
import { type Count, Ledger } from "../src/usage/ledger.ts";
import { addUser, fetchAs } from "./helpers.ts";

const KEY = "test-key-0123456789abcdef";
const MODEL = "mock-nemochonk_mxfp4";
let fetch = globalThis.fetch;
let mock: Subprocess;
let nodeUrl = "";
let dir = "";
let app: App;
let server: ReturnType<typeof Bun.serve>;

const until = async (what: () => unknown | Promise<unknown>, ms = 8000) => {
  for (const end = Date.now() + ms; Date.now() < end; await Bun.sleep(5)) if (await what()) return;
  throw new Error("timed out");
};
const config = () => parseConfig(
  { node: { url: nodeUrl, key_file: join(dir, "key") }, data_dir: join(dir, "data"), web_tools: "stub", slice_tokens: 60 },
  (p) => readFileSync(p, "utf8"),
);
const start = async () => {
  app = createApp(config(), { flushMs: 50, keepMs: 50 });
  server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: (req, srv) => app.fetch(req, srv) });
  await app.node.refresh();
};

beforeAll(async () => {
  mock = Bun.spawn(["bun", resolve(import.meta.dir, "../../dev/mock-node.ts"), "--port", "0"], {
    env: { ...process.env, MOCK_NODE_KEY: KEY, MOCK_TOKENS_PER_S: "1500", MOCK_SLOTS: "1" }, stdout: "pipe", stderr: "inherit",
  });
  const reader = (mock.stdout as ReadableStream<Uint8Array>).getReader();
  nodeUrl = /listening on (http:\/\/\S+)/.exec(new TextDecoder().decode((await reader.read()).value))![1]!;
  reader.releaseLock();
  dir = mkdtempSync(join(tmpdir(), "web-usage-"));
  writeFileSync(join(dir, "key"), KEY, { mode: 0o600 });
  await start();
});
afterAll(async () => {
  server?.stop(true);
  await app?.shutdown();
  mock?.kill();
  if (dir) rmSync(dir, { recursive: true, force: true });
});
beforeEach(() => {
  fetch = fetchAs(app); // someone new, with nothing used
});

interface Row { id: number; user_id: string | null; category: string; key_id: string | null; key_name: string | null; model: string; at: number; input: number; cached: number; disk: number | null; output: number; thinking: number | null; estimated: number; counts: number }
const allRows = (db = app.store.db) => db.query<Row, []>("SELECT u.*, l.user_id, l.category, l.key_id, l.key_name, l.model, l.counts FROM usage u JOIN usage_lines l ON l.id = u.line ORDER BY u.id").all();
const lastUser = () => app.store.db.query<{ id: string }, []>("SELECT id FROM users ORDER BY rowid DESC LIMIT 1").get()!.id;
/** What this test's person has used, without what doesn't count as use; `category`: only that. */
const rows = (category?: string) => allRows().filter((r) => r.counts && r.user_id === lastUser() && (!category || r.category === category));

const headers = { Authorization: `Bearer ${KEY}`, "Content-Type": "application/json" };
const node = (set: object) => globalThis.fetch(`${nodeUrl}/mock`, { method: "POST", headers, body: JSON.stringify(set) });
async function api(path: string, json?: unknown, method = json === undefined ? "GET" : "POST"): Promise<any> {
  const res = await fetch(`http://127.0.0.1:${server.port}${path}`, { method, ...(json === undefined ? {} : { headers: { "content-type": "application/json" }, body: JSON.stringify(json) }) });
  if (!res.ok) throw new Error(`${res.status} ${await res.text()}`);
  return res.json();
}
async function say(text: string, o: { effort?: string; incognito?: boolean; chat?: string; parentId?: string } = {}) {
  const id = o.chat ?? (await api("/api/chats", { incognito: o.incognito === true })).chat.id;
  await api(`/api/chats/${id}/messages`, { text, effort: o.effort ?? "low", parentId: o.parentId ?? null });
  return id as string;
}
const view = (id: string) => api(`/api/chats/${id}`);
/** The reply, once the title is there too (or there will be none). */
const reply = async (id: string) => {
  await until(async () => !(await view(id)).run);
  return (await view(id)).messages.at(-1);
};
async function direct(text: string, effort = "low") {
  const res = await globalThis.fetch(`${nodeUrl}/v1/chat/completions`, { method: "POST", headers, body: JSON.stringify({ model: MODEL, messages: [{ role: "user", content: text }], reasoning_effort: effort }) });
  const u = ((await res.json()) as any).usage;
  return u.completion_tokens as number;
}

describe("what is counted", () => {
  test("a reply and its title: one row each, with the node's numbers", async () => {
    const t0 = Date.now();
    const m = await reply(await say("hello /short"));
    expect(rows().map((r) => r.category)).toEqual(["chat", "title"]);
    const [chat, title] = rows();
    expect(chat).toMatchObject({ model: MODEL, input: m.stats.promptTokens, cached: m.stats.cachedTokens, output: m.stats.outputTokens, thinking: null, estimated: 0, key_id: null });
    expect(chat!.output).toBe(await direct("hello /short"));
    expect(chat!.at).toBeGreaterThanOrEqual(t0);
    expect(title!.output).toBeGreaterThan(0);
    expect(title!.output).toBeLessThan(20);
    expect(title!.estimated).toBe(0);
  });

  test("a reply in many slices, waiting in between: every token once, the input once", async () => {
    const want = await direct("tell me /long", "high");
    expect(want).toBeGreaterThan(60 * 8);
    const [a, b] = [await say("tell me /long", { effort: "high" }), await say("tell me /long", { effort: "high" })];
    const m = await reply(a);
    await reply(b);
    expect(m.stats.waitMs).toBeGreaterThan(0);
    const chat = rows("chat");
    expect(chat.map((r) => [r.output, r.estimated])).toEqual([[want, 0], [want, 0]]);
    expect(chat[0]!.input).toBe(m.stats.promptTokens); // the first part's; later ones read all that was written again
  }, 30_000);

  test("the next message: what the node still knew is counted as cached", async () => {
    const id = await say("hello /short");
    const first = await reply(id);
    await say("and /table", { chat: id, parentId: first.id });
    const m = await reply(id);
    const [one, two] = rows("chat");
    expect(two!.input).toBeGreaterThan(one!.input);
    expect(two!.cached).toBeGreaterThan(0);
    expect([two!.input, two!.cached]).toEqual([m.stats.promptTokens, m.stats.cachedTokens]);
  });

  test("tools: each model turn is a request of its own, and together they're the reply", async () => {
    const m = await reply(await say("news /read"));
    expect(m.stats.modelTurns).toBe(3);
    const chat = rows("chat");
    expect(chat).toHaveLength(3);
    expect(chat.reduce((n, r) => n + r.output, 0)).toBe(m.stats.outputTokens);
    expect(chat.at(-1)!.input).toBe(m.stats.promptTokens);
    expect(chat.every((r) => r.estimated === 0)).toBe(true);
  }, 20_000);

  test("stopped in the middle of a slice: what was written, as an estimate", async () => {
    const id = await say("tell me /long", { effort: "high" });
    await until(async () => (await view(id)).run?.thinking.length > 900);
    await api(`/api/chats/${id}/stop`, {});
    const m = await reply(id);
    expect(m.status).toBe("stopped");
    const [r, ...more] = rows();
    expect(more).toEqual([]);
    const about = (m.thinking.length + m.content.length) / 4;
    expect(r!.output).toBeGreaterThan(about * 0.7);
    expect(r!.output).toBeLessThan(about * 1.6);
    expect(r!.estimated).toBe(1);
    expect(r!.input).toBeGreaterThan(0);
  });

  test("stopped before the first token: the node has read the prompt", async () => {
    const id = await say(`stay /slow ${"word ".repeat(400)}`, { effort: "none" });
    await until(async () => (await view(id)).run);
    await until(() => rows().length > 0 || app.runs.active(id)?.text);
    await api(`/api/chats/${id}/stop`, {});
    await reply(id);
    expect(rows()).toHaveLength(1);
    expect(rows()[0]!.input).toBeGreaterThan(500);
    expect(rows()[0]!.output).toBeLessThan(40);
  });

  test("stopped while it waits for its first turn: it never reached the node", async () => {
    const a = await say("tell me /long", { effort: "high" });
    const b = await say("hello /short");
    await until(async () => (await view(b)).run?.waiting);
    await api(`/api/chats/${b}/stop`, {});
    await reply(a);
    expect((await reply(b)).status).toBe("stopped");
    expect(rows("chat")).toHaveLength(1);
  }, 20_000);

  test("an error in the middle counts what came, a refusal counts nothing", async () => {
    const m = await reply(await say("please /error"));
    expect(m.status).toBe("error");
    const got = rows();
    expect(got).toHaveLength(1);
    expect(got[0]).toMatchObject({ category: "chat", estimated: 1 });
    expect(got[0]!.output).toBeGreaterThan(0);
    expect((await reply(await say("no [mock-error]"))).status).toBe("error");
    expect(rows()).toHaveLength(1);
  });

  test("cut off because the node lost it: the parts it had written, no more", async () => {
    const [a, b] = [await say("tell me /long", { effort: "none" }), await say("tell me /long", { effort: "none" })];
    await until(async () => (await view(a)).run?.waiting && (await view(a)).run.text.length > 50);
    await node({ forget: true });
    const m = await reply(a);
    await reply(b);
    expect(m.status).toBe("error");
    const [cut] = rows("chat");
    expect(cut).toMatchObject({ output: m.stats.outputTokens, estimated: 0 });
  }, 20_000);

  test("a node that's full and is asked again: still one row", async () => {
    // (The queue asks again after 5 s.)
    await node({ busy: 1 });
    await reply(await say("hello /short", { effort: "none" }));
    expect(rows("chat")).toHaveLength(1);
  }, 15_000);

  test("Retry is new use; Branch copies messages, not use; deleting the chat changes nothing", async () => {
    const id = await say("hello /short", { effort: "none" });
    const m = await reply(id);
    const n = rows().length;
    const { chat } = await api(`/api/chats/${id}/branch`, { messageId: m.id });
    expect(rows()).toHaveLength(n);
    await api(`/api/chats/${id}/retry`, { messageId: m.id, effort: "none" });
    await reply(id);
    expect(rows("chat")).toHaveLength(2);
    expect(rows("chat")[1]!.output).toBe(rows("chat")[0]!.output);
    const before = rows();
    await api(`/api/chats/${id}`, undefined, "DELETE");
    await api(`/api/chats/${chat.id}`, undefined, "DELETE");
    expect(rows()).toEqual(before);
  });

  test("incognito counts too, and nothing says what it was", async () => {
    const id = await say("a secret plan /short", { incognito: true });
    await reply(id);
    expect(rows("chat")).toHaveLength(1);
    expect(rows("chat")[0]!.output).toBeGreaterThan(0);
    const kept = JSON.stringify([allRows(), app.store.db.query("SELECT * FROM usage_lines").all()]);
    expect(kept).not.toContain(id);
    expect(kept).not.toMatch(/secret|incognito/);
    expect(app.store.db.query<{ name: string }, []>("SELECT name FROM pragma_table_info('usage') UNION SELECT name FROM pragma_table_info('usage_lines') ORDER BY 1").all().map((c) => c.name))
      .toEqual(["added", "at", "cached", "category", "counts", "disk", "error", "estimated", "first", "id", "input", "key_id", "key_name", "line", "model", "node_id", "outcome", "output", "paused", "thinking", "took", "user_id", "waited", "wrote"]);
  });
});

describe("written once", () => {
  test("while a reply runs its row is there already, for a server that is killed", async () => {
    const id = await say("tell me /long", { effort: "xhigh" });
    await until(() => (rows()[0]?.output ?? 0) > 100);
    const other = new Database(join(dir, "data/web.sqlite"), { readonly: true });
    const seen = other.query<{ n: number; o: number }, []>("SELECT COUNT(*) AS n, MAX(output) AS o FROM usage").get()!;
    expect(seen.o).toBeGreaterThan(100);
    other.close();
    await api(`/api/chats/${id}/stop`, {});
    await reply(id);
    expect(rows()).toHaveLength(1);
  }, 15_000);

  test("the server stops in the middle and starts again: one row, with what was written until then", async () => {
    await say("tell me /long", { effort: "xhigh" });
    const who = lastUser();
    await until(() => (rows()[0]?.output ?? 0) > 20);
    const n = allRows().length;
    const run = [...(app.runs as unknown as { runs: Map<string, { thinking: string }> }).runs.values()].at(-1)!;
    server.stop(true);
    const wrote = run.thinking.length / 4;
    await app.shutdown();
    await start();
    expect(allRows()).toHaveLength(n);
    const mine = allRows().filter((r) => r.user_id === who);
    expect(mine).toHaveLength(1);
    expect(mine[0]!.output).toBeGreaterThan(wrote * 0.7);
  }, 15_000);
});

describe("the ledger", () => {
  const count = (o: Partial<Count> = {}): Count => ({ input: 10, cached: 4, output: 5, thinking: null, estimated: false, ...o });

  test("API keys are lines of their own and carry their newest name", () => {
    const ledger = new Ledger(app.store.db, () => 5);
    const u = addUser(app.store);
    const use = (id: string, name: string) => ledger.open({ person: u.id, category: "key", key: { id, name }, model: "m" })(count());
    use("k1", "Laptop");
    use("k2", "Server");
    use("k1", "Old laptop");
    expect(rows().map((r) => [r.key_id, r.key_name, r.at])).toEqual([["k1", "Old laptop", 5], ["k2", "Server", 5], ["k1", "Old laptop", 5]]);
    expect(app.store.db.query("SELECT 1 FROM usage_lines WHERE user_id = ?").all(u.id)).toHaveLength(2);
  });

  test("nonsense from a node doesn't become use", () => {
    const u = addUser(app.store);
    new Ledger(app.store.db).open({ person: u.id, category: "chat", model: "m" })(count({ input: 10, cached: 50, output: -3, thinking: NaN }));
    expect(rows()[0]).toMatchObject({ input: 10, cached: 10, disk: null, output: 0, thinking: 0 });
    new Ledger(app.store.db).open({ person: u.id, category: "chat", model: "m" })(count({ input: 10, cached: 6, disk: 9 }));
    expect(rows()[1]).toMatchObject({ cached: 6, disk: 6 }); // never more than was cached
  });

  test("a removed account: its rows stay without the person, also one that is still being written", () => {
    const ledger = new Ledger(app.store.db);
    const [u, v] = [addUser(app.store), addUser(app.store)];
    const before = allRows().length;
    for (const x of [u, v]) ledger.open({ person: x.id, category: "chat", model: "m" })(count());
    const running = ledger.open({ person: u.id, category: "key", key: { id: "k9", name: "Ada's laptop" }, model: "m" });
    running(count());
    addUser(app.store, "Admin", "admin");
    app.accounts.remove(u.id);
    app.accounts.remove(v.id);
    running(count({ output: 50 }));
    ledger.open({ person: u.id, category: "title", model: "m" })(count()); // its title comes even later
    const mine = allRows().slice(before);
    expect(mine.map((r) => [r.user_id, r.category, r.key_id, r.key_name, r.output])).toEqual([[null, "chat", null, null, 5], [null, "chat", null, null, 5], [null, "key", null, null, 50], [null, "title", null, null, 5]]);
    expect(app.store.db.query("PRAGMA foreign_key_check").all()).toEqual([]);
  });

  test("thinking tokens over all parts, when the node reports them", async () => {
    const part = (n: number, last: boolean) => [
      { id: "x", choices: [{ delta: { role: "assistant", content: "" } }] },
      { id: "x", choices: [{ delta: { reasoning_content: "hmm" } }] },
      { id: "x", choices: [{ delta: {}, finish_reason: last ? "stop" : "paused", ...(last ? {} : { resume_id: "r" }) }] },
      { id: "x", choices: [], usage: { prompt_tokens: 100 + n, completion_tokens: 7, prompt_tokens_details: { cached_tokens: n, disk_tokens: n / 4, new_tokens: n * 5 }, completion_tokens_details: { reasoning_tokens: 6 } }, timings: { predicted_n: 700, predicted_ms: 7000 } },
    ].map((e) => `data: ${JSON.stringify(e)}\n\n`).join("") + "data: [DONE]\n\n";
    const parts = [part(20, false), part(0, true)];
    const counts: Count[] = [];
    const q = new NodeQueue(7, { fetch: async () => new Response(parts.shift()), count: (use) => (expect(use).toMatchObject({ person: "p", category: "chat", key: undefined, model: "m" }), (c) => void counts.push(c)) });
    expect(q.tokensPerS).toBeNull();
    const r = await q.caller({ chat: "c", person: "p" })("http://n/v1/chat/completions", { method: "POST", body: JSON.stringify({ model: "m", messages: [] }) });
    await r.text();
    expect(counts.at(-1)).toEqual({ input: 120, cached: 20, disk: 5, added: 100, output: 14, thinking: 12, estimated: false });
    expect(q.tokensPerS).toBeCloseTo(100);
  });

  test("the speed now: the last 3 s of all replies, by what the node counted, and 0 soon after the last one", () => {
    let at = 0;
    const p = new Pace(() => at);
    expect(p.perS).toBe(0);
    // Two replies at once, each a piece of 8 characters every 40 ms: 2 tokens at first, so 50 a second.
    const write = (ms: number, chars = 8) => { for (const end = at + ms; at < end;) { at += 40; p.wrote(chars, 40); p.wrote(chars, 40); } };
    write(1000);
    expect(p.perS).toBeCloseTo(50);
    write(1000, 16);
    expect(p.perS).toBeCloseTo(75);
    write(3000, 16);
    expect(p.perS).toBeCloseTo(100); // the slow beginning is forgotten
    for (let i = 0; i < 5; i++) p.learn(4000, 32_000);
    expect(p.perS).toBeCloseTo(50, 0); // a token has 8 characters here
    at += 2000;
    expect(p.perS).toBeCloseTo(50, 0); // a short pause between two steps
    at += 1000;
    expect(p.perS).toBe(0);
  });

  test("the speed now is measured while a reply is written, and learns from the node's count", async () => {
    const say = (e: object) => new TextEncoder().encode(`data: ${JSON.stringify({ id: "x", ...e })}\n\n`);
    const body = new ReadableStream<Uint8Array>({
      async start(c) {
        for (let i = 0; i < 20; i++) (c.enqueue(say({ choices: [{ delta: { content: "12345678" } }] })), await Bun.sleep(10));
        c.enqueue(say({ choices: [{ delta: {}, finish_reason: "stop" }] }));
        c.enqueue(say({ choices: [], usage: { prompt_tokens: 1, completion_tokens: 2000 } }));
        c.close();
      },
    });
    const q = new NodeQueue(7, { fetch: async () => new Response(body) });
    const r = await q.caller({ chat: "c" })("http://n/v1/chat/completions", { method: "POST", body: JSON.stringify({ model: "m", messages: [] }) });
    const reader = r.body!.getReader();
    for (let i = 0; i < 10; i++) await reader.read();
    const during = q.pace.perS; // 2 tokens in 10 ms or a little more
    expect([during > 40, during < 260]).toEqual([true, true]);
    while (!(await reader.read()).done);
    expect(q.pace.perS).toBeGreaterThan(during * 5); // each piece was 100 tokens, says the node
  });

  test("a count that can't be saved doesn't stop the reply", async () => {
    const err = console.error;
    const said: string[] = [];
    console.error = (...x) => void said.push(x.join(" "));
    const q = new NodeQueue(7, {
      fetch: async () => new Response(`data: ${JSON.stringify({ choices: [{ delta: { content: "hi" }, finish_reason: "stop" }] })}\n\ndata: [DONE]\n\n`),
      count: () => () => { throw new Error("disk full"); },
    });
    const r = await q.caller({ chat: "c" })("http://n/v1/chat/completions", { method: "POST", body: JSON.stringify({ model: "m", messages: [] }) });
    expect(await r.text()).toContain('"hi"');
    console.error = err;
    expect(said[0]).toBe("usage: not saved: disk full");
  });
});
