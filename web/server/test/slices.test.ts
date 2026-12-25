// Replies in turns, end to end: the web server with one slot at the mock node and very small slices.

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import type { Subprocess } from "bun";
import { createApp, type App } from "../src/app.ts";
import { parseConfig } from "../src/config.ts";
import { CUT_OFF } from "../src/node-queue.ts";
import { Run } from "../src/runs.ts";
import { deriveStats, type NodeFinal } from "../src/stats.ts";
import { fetchAs } from "./helpers.ts";

const KEY = "test-key-0123456789abcdef";
/** Signed in (set once the app runs). */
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

beforeAll(async () => {
  mock = Bun.spawn(["bun", resolve(import.meta.dir, "../../dev/mock-node.ts"), "--port", "0"], {
    env: { ...process.env, MOCK_NODE_KEY: KEY, MOCK_TOKENS_PER_S: "1500", MOCK_SLOTS: "1" }, stdout: "pipe", stderr: "inherit",
  });
  const reader = (mock.stdout as ReadableStream<Uint8Array>).getReader();
  nodeUrl = /listening on (http:\/\/\S+)/.exec(new TextDecoder().decode((await reader.read()).value))![1]!;
  reader.releaseLock();
  dir = mkdtempSync(join(tmpdir(), "web-slices-"));
  writeFileSync(join(dir, "key"), KEY, { mode: 0o600 });
  const config = parseConfig(
    { node: { url: nodeUrl, key_file: join(dir, "key") }, data_dir: join(dir, "data"), web_tools: "off", slice_tokens: 60 },
    (p) => readFileSync(p, "utf8"),
  );
  app = createApp(config, { flushMs: 50, keepMs: 200 });
  server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: (req, srv) => app.fetch(req, srv) });
  await app.node.refresh();
  fetch = fetchAs(app);
});

afterAll(async () => {
  server?.stop(true);
  await app?.shutdown();
  mock?.kill();
  if (dir) rmSync(dir, { recursive: true, force: true });
});

const headers = { Authorization: `Bearer ${KEY}`, "Content-Type": "application/json" };
const node = async (set?: object) =>
  (await (await fetch(`${nodeUrl}/mock`, { headers, ...(set ? { method: "POST", body: JSON.stringify(set) } : {}) })).json()) as { writing: number; most: number; paused: number };

async function api(path: string, json?: unknown): Promise<any> {
  const res = await fetch(`http://127.0.0.1:${server.port}${path}`, json === undefined ? {} : { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(json) });
  if (!res.ok) throw new Error(`${res.status} ${await res.text()}`);
  return res.json();
}
async function say(text: string, effort = "low") {
  const { chat } = await api("/api/chats", {});
  await api(`/api/chats/${chat.id}/messages`, { text, effort });
  return chat.id as string;
}
const view = (id: string) => api(`/api/chats/${id}`);
const reply = async (id: string) => {
  await until(async () => !(await view(id)).run);
  return (await view(id)).messages.at(-1);
};
const waits = async (id: string) => (await view(id)).run?.waiting === true;

/** The same request, straight from the node in one go. */
async function direct(text: string, effort = "low") {
  const res = await fetch(`${nodeUrl}/v1/chat/completions`, { method: "POST", headers, body: JSON.stringify({ model: "mock-nemochonk_mxfp4", messages: [{ role: "user", content: text }], reasoning_effort: effort }) });
  const j = (await res.json()) as any;
  return { text: j.choices[0].message.content as string, thinking: j.choices[0].message.reasoning_content as string, n: j.usage.completion_tokens as number };
}

describe("replies in turns", () => {
  test("three long replies at once: each is whole, one writes at a time, everyone gets on", async () => {
    const want = await direct("tell me /long", "high");
    await node({});
    const ids = await Promise.all([1, 2, 3].map(() => say("tell me /long", "high")));
    await until(async () => (await Promise.all(ids.map(view))).filter((v) => v.run?.waiting).length === 2);
    for (const id of ids) {
      const m = await reply(id);
      expect(m.status).toBe("done");
      expect(m.content).toBe(want.text);
      expect(m.thinking).toBe(want.thinking);
      expect(m.stats.outputTokens).toBe(want.n);
      expect(m.stats.waitMs).toBeGreaterThan(100);
      // the speed is the writing's, the waiting isn't in it
      expect(m.stats.generationTps).toBeGreaterThan(700);
      expect(m.thinkingMs).toBeLessThan(m.stats.totalMs - m.stats.waitMs / 2);
    }
    expect((await node()).most).toBe(1);
    expect((await node()).paused).toBe(0);
  }, 30_000);

  test("a file written in slices is the same file", async () => {
    const other = await say("tell me /long", "high");
    const m = await reply(await say("write it down /doc"));
    const alone = await reply(await say("write it down /doc"));
    expect(m.status).toBe("done");
    expect(m.files.length).toBeGreaterThan(0);
    expect(m.files.map((f: any) => [f.path, f.lines])).toEqual(alone.files.map((f: any) => [f.path, f.lines]));
    expect(m.content).toBe(alone.content);
    expect((await reply(other)).status).toBe("done");
  }, 30_000);

  test("Stop while waiting ends it at once and frees the node", async () => {
    const [a, b] = [await say("tell me /long", "high"), await say("tell me /long", "high")];
    await until(async () => (await waits(a)) && (await view(a)).run.thinking.length > 50);
    const t0 = Date.now();
    await api(`/api/chats/${a}/stop`, {});
    await until(async () => (await view(a)).messages.at(-1).status === "stopped");
    expect(Date.now() - t0).toBeLessThan(150);
    expect((await view(a)).messages.at(-1).thinking.length).toBeGreaterThan(50);
    expect((await reply(b)).status).toBe("done");
    await until(async () => (await node()).paused === 0);
  }, 30_000);

  test("the node restarts while a reply waits: what was written stays, with a note", async () => {
    const want = await direct("tell me /long", "none");
    const [a, b] = [await say("tell me /long", "none"), await say("tell me /long", "none")];
    await until(async () => (await waits(a)) && (await view(a)).run.text.length > 50);
    await node({ forget: true });
    const m = await reply(a);
    expect([m.status, m.error]).toEqual(["error", CUT_OFF]);
    expect(m.content.length).toBeGreaterThan(50);
    expect(want.text.startsWith(m.content)).toBe(true);
    expect(m.stats.outputTokens).toBeGreaterThan(0);
    await reply(b);
  }, 30_000);

  test("a title that waits for its turn doesn't hold up the next message", async () => {
    const b = await say("hello /short", "none");
    const a = await say("tell me /long", "high"); // takes the slot after the first reply
    await until(async () => (await view(b)).messages.at(-1).status === "done");
    const last = (await view(b)).messages.at(-1).id;
    await api(`/api/chats/${b}/messages`, { text: "and now /short", parentId: last, effort: "none" });
    expect((await reply(b)).status).toBe("done");
    expect((await view(b)).messages.length).toBe(4);
    await until(async () => (await view(b)).chat.title);
    await reply(a);
  }, 30_000);

  test("a node that can't pause: replies come one after the other, whole", async () => {
    await node({ pause: false });
    const want = await direct("tell me /long");
    const ids = [await say("tell me /long"), await say("tell me /long")];
    for (const id of ids) expect((await reply(id)).content).toBe(want.text);
    expect((await node()).most).toBe(1);
    await node({ pause: true });
  }, 30_000);
});

describe("waiting isn't writing", () => {
  test("a wait in the middle of a thought isn't thinking time", async () => {
    const run = new Run("r", "c", "m", "low");
    run.onTurnStart();
    run.onWaiting(true);
    expect(run.snapshot().waiting).toBe(true);
    run.onWaiting(true); // said once
    run.onWaiting(false);
    run.onThinking("a");
    run.onWaiting(true);
    await Bun.sleep(120);
    run.onWaiting(false);
    run.onThinking("b");
    run.onWaiting(true);
    await Bun.sleep(60);
    run.finish({ status: "stopped" }); // stopped while waiting
    expect(run.thinkingMs!).toBeLessThan(100); // less than the first wait alone
    expect(run.snapshot().waiting).toBe(false);
    expect(run.events.filter((e) => e.type === "wait").map((e) => e.data.on)).toEqual([true, false, true, false, true, false]);
  });

  test("stats: speed without the waiting, and how long it waited", () => {
    const nf = (o: Partial<NodeFinal>): NodeFinal => ({
      promptTokens: 10, cachedTokens: 0, completionTokens: 101, queueMs: 0, promptN: 10, promptMs: 10, predictedN: 100, predictedMs: 1000, effort: "low", finishReason: "stop", ...o,
    });
    const base = { v: 1 as const, firstTokenMs: 500, lastTokenMs: 6500, totalMs: 6600 };
    const one = deriveStats({ ...base, node: nf({ queueMs: 400, pausedMs: 5000 }) })!;
    expect([one.generationTps, one.queueMs, one.waitMs]).toEqual([100, 400, 5000]);
    const measured = deriveStats({ ...base, node: nf({ pausedMs: 5000, predictedN: null, predictedMs: null }) })!;
    expect(measured.generationTps).toBeCloseTo(100, 6);
    const turns = [nf({ queueMs: 400, pausedMs: 50 }), nf({ queueMs: 300 }), nf({ queueMs: null })];
    const many = deriveStats({ ...base, node: turns[2]!, turns })!;
    expect([many.queueMs, many.waitMs]).toEqual([400, 350]);
    expect(deriveStats({ ...base, node: null })!.waitMs).toBeNull();
  });
});
