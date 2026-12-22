// Answer stats: reading the node's chunks, deriving the shown numbers, and the messages.stats migration.

import { Database } from "bun:sqlite";
import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MIGRATIONS, Store } from "../src/db.ts";
import { Run } from "../src/runs.ts";
import { deriveStats, parseStats, readNodeChunk, type NodeFinal, type StoredStats } from "../src/stats.ts";

// What the real node sends at the end of a stream (docs/node-api.md §4).
const FINISH_CHUNK = { id: "c1", object: "chat.completion.chunk", choices: [{ index: 0, delta: {}, finish_reason: "stop" }] };
const USAGE_CHUNK = {
  id: "c1", object: "chat.completion.chunk", choices: [],
  usage: { prompt_tokens: 1200, completion_tokens: 340, total_tokens: 1540, prompt_tokens_details: { cached_tokens: 1100 } },
  timings: { queue_ms: 250, prompt_n: 100, prompt_ms: 512.3, predicted_n: 339, predicted_ms: 9100.4 },
  reasoning_effort: "high",
};

function readAll(chunks: unknown[]): NodeFinal | null {
  return chunks.reduce<NodeFinal | null>((acc, c) => readNodeChunk(acc, c), null);
}

describe("reading the node's stream", () => {
  test("usage, timings, effort and finish reason come from the last chunks", () => {
    const n = readAll([
      { choices: [{ index: 0, delta: { role: "assistant", content: "" }, finish_reason: null }], reasoning_effort: "high" },
      { choices: [{ index: 0, delta: { content: "hi" }, finish_reason: null }] },
      FINISH_CHUNK,
      USAGE_CHUNK,
    ]);
    expect(n).toEqual({
      promptTokens: 1200, cachedTokens: 1100, completionTokens: 340, queueMs: 250,
      promptN: 100, promptMs: 512.3, predictedN: 339, predictedMs: 9100.4, effort: "high", finishReason: "stop",
    });
  });

  test("ordinary deltas and junk leave nothing behind", () => {
    expect(readAll([{ choices: [{ delta: { content: "x" }, finish_reason: null }] }, null, "x", 3, { usage: "no" }])).toBeNull();
  });

  test("bad numbers are dropped, not guessed", () => {
    const n = readAll([{ choices: [], usage: { prompt_tokens: -1, completion_tokens: "12" }, timings: { predicted_ms: Number.NaN } }]);
    expect(n!.promptTokens).toBeNull();
    expect(n!.completionTokens).toBeNull();
    expect(n!.predictedMs).toBeNull();
  });
});

const stored = (node: NodeFinal | null, t: Partial<StoredStats> = {}): StoredStats => ({
  v: 1, node, firstTokenMs: 1900, lastTokenMs: 11_000, totalMs: 11_050, ...t,
});

describe("derived stats", () => {
  test("engine timings win: speed = predicted_n / predicted_ms, prompt speed = prompt_n / prompt_ms", () => {
    const s = deriveStats(stored(readAll([FINISH_CHUNK, USAGE_CHUNK])))!;
    expect(s.outputTokens).toBe(340);
    expect(s.promptTokens).toBe(1200);
    expect(s.cachedTokens).toBe(1100);
    expect(s.generationTps).toBeCloseTo(339 / 9.1004, 6);
    expect(s.generationSource).toBe("engine");
    expect(s.promptTps).toBeCloseTo(100 / 0.5123, 6);
    expect(s.ttftMs).toBe(1900);
    expect(s.queueMs).toBe(250);
    expect(s.totalMs).toBe(11_050);
    expect(s.effort).toBe("high");
  });

  test("without engine timings, speed is measured after the first token: (n - 1) / (last - first)", () => {
    const node = readAll([{ choices: [], usage: { prompt_tokens: 50, completion_tokens: 101 } }]);
    const s = deriveStats(stored(node, { firstTokenMs: 1000, lastTokenMs: 3000 }))!;
    expect(s.generationTps).toBeCloseTo(50, 9); // 100 intervals over 2 s
    expect(s.generationSource).toBe("measured");
    expect(s.promptTps).toBeNull();
    expect(s.cachedTokens).toBeNull();
  });

  test("a stopped reply (no usage from the node) keeps the measured times and shows no token numbers", () => {
    const s = deriveStats(stored(null, { firstTokenMs: 800, lastTokenMs: 2000, totalMs: 2100 }))!;
    expect(s.outputTokens).toBeNull();
    expect(s.generationTps).toBeNull();
    expect(s.generationSource).toBeNull();
    expect(s.ttftMs).toBe(800);
    expect(s.totalMs).toBe(2100);
  });

  test("a reply that never got a token has no time to first token and no speed", () => {
    const s = deriveStats(stored(null, { firstTokenMs: null, lastTokenMs: null, totalMs: 500 }))!;
    expect(s.ttftMs).toBeNull();
    expect(s.generationTps).toBeNull();
  });

  test("one token: no speed from our own timing (no interval to measure)", () => {
    const node = readAll([{ choices: [], usage: { prompt_tokens: 5, completion_tokens: 1 } }]);
    expect(deriveStats(stored(node, { firstTokenMs: 100, lastTokenMs: 100 }))!.generationTps).toBeNull();
  });

  test("older answers (no stats) and unreadable JSON give null", () => {
    expect(deriveStats(parseStats(null))).toBeNull();
    expect(deriveStats(parseStats("{oops"))).toBeNull();
    expect(deriveStats(parseStats(JSON.stringify({ v: 2 })))).toBeNull();
  });
});

describe("tokens in and the size of the chat", () => {
  const node = (prompt: number, cached: number, added: number | undefined, out: number) =>
    readAll([{ choices: [], usage: { prompt_tokens: prompt, completion_tokens: out, prompt_tokens_details: { cached_tokens: cached, new_tokens: added } } }]);

  test("only what the turn added counts, also when all of the chat had to be read again", () => {
    for (const cached of [13016, 0]) {
      const s = deriveStats(stored(node(13031, cached, 15, 143)))!;
      expect([s.newTokens, s.contextTokens]).toEqual([15, 13174]);
    }
  });
  test("with tools: the message and the results; the chat's size is the last turn's", () => {
    const s = deriveStats({ ...stored(node(5277, 0, 1924, 135)), turns: [node(3197, 0, 20, 156), node(5277, 0, 1924, 135)] })!;
    expect([s.newTokens, s.contextTokens, s.outputTokens]).toEqual([1944, 5412, 291]);
  });
  test("a node that doesn't say it: unknown, not a guess", () => {
    expect(deriveStats(stored(node(13031, 13016, undefined, 143)))!.newTokens).toBeNull();
  });
  test("while it's written", () => {
    const run = new Run("r1", "c1", "m1", "low");
    expect([run.progress().input, run.progress().context]).toEqual([null, null]);
    run.onPrompt(3197, 20);
    run.onToken();
    run.onToken();
    expect([run.progress().input, run.progress().context]).toEqual([20, 3199]);
    run.onPrompt(5277, 1924);
    run.onToken();
    expect([run.progress().input, run.progress().context]).toEqual([1944, 5278]);
    run.finish({ status: "stopped" });
  });
});

describe("run timing", () => {
  test("first and last token and the end are measured from the run's start", async () => {
    const run = new Run("r1", "c1", "m1", "low");
    await Bun.sleep(30);
    run.onThinking("a");
    await Bun.sleep(30);
    run.onText("b");
    run.finish({ status: "done", nodeTurns: [readAll([USAGE_CHUNK])] });
    const s = run.stats();
    expect(s.firstTokenMs!).toBeGreaterThanOrEqual(25);
    expect(s.lastTokenMs!).toBeGreaterThanOrEqual(s.firstTokenMs! + 25);
    expect(s.totalMs!).toBeGreaterThanOrEqual(s.lastTokenMs!);
    expect(s.node!.completionTokens).toBe(340);
  });
});

describe("migration: messages.stats", () => {
  const dir = mkdtempSync(join(tmpdir(), "web-migrate-"));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  test("a database from before stats opens, keeps its chats, and old answers read as no stats", () => {
    const path = join(dir, "old.sqlite");
    // The first version's tables (messages without `stats`), with one finished exchange.
    const old = new Database(path, { create: true });
    old.exec(`
      CREATE TABLE users (id TEXT PRIMARY KEY, name TEXT NOT NULL, created_at INTEGER NOT NULL);
      CREATE TABLE chats (id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, title TEXT,
        incognito INTEGER NOT NULL DEFAULT 0, expires_at INTEGER, current_leaf_id TEXT, pinned_at INTEGER,
        created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);
      CREATE TABLE messages (id TEXT PRIMARY KEY, chat_id TEXT NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
        parent_id TEXT REFERENCES messages(id) ON DELETE CASCADE, selected_child_id TEXT,
        role TEXT NOT NULL CHECK (role IN ('user', 'assistant')), content TEXT NOT NULL DEFAULT '',
        thinking TEXT NOT NULL DEFAULT '', thinking_ms INTEGER, status TEXT NOT NULL DEFAULT 'done', error TEXT,
        effort TEXT, usage TEXT, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);
      INSERT INTO users VALUES ('u1', 'Default User', 1);
      INSERT INTO chats VALUES ('c1', 'u1', 'Old chat', 0, NULL, 'a1', NULL, 1, 2);
      INSERT INTO messages VALUES ('q1', 'c1', NULL, 'a1', 'user', 'hello', '', NULL, 'done', NULL, NULL, NULL, 1, 1);
      INSERT INTO messages VALUES ('a1', 'c1', 'q1', NULL, 'assistant', 'hi there', 'hmm', 1200, 'done', NULL, 'low',
        '{"input":5,"output":9,"cacheRead":0,"stopReason":"stop"}', 2, 2);
    `);
    expect(old.query<{ user_version: number }, []>("PRAGMA user_version").get()!.user_version).toBe(0);
    old.close();

    const store = new Store(path);
    expect(store.db.query<{ user_version: number }, []>("PRAGMA user_version").get()!.user_version).toBe(MIGRATIONS.length);
    const cols = store.db.query<{ name: string }, []>("PRAGMA table_info(messages)").all().map((c) => c.name);
    expect(cols).toContain("stats");
    expect(cols).toContain("steps");
    expect(store.db.query("SELECT id, email, role, disabled FROM users").all()).toEqual([{ id: "u1", email: null, role: "user", disabled: 0 }]);
    const msgs = store.messagesOf("c1");
    expect(msgs.map((m) => m.content)).toEqual(["hello", "hi there"]);
    expect(msgs[1]!.stats).toBeNull();
    expect(msgs[1]!.usage).toContain("stopReason");
    expect(deriveStats(parseStats(msgs[1]!.stats))).toBeNull();

    // New answers in the old chat store their stats.
    const a = store.insertMessage({
      chat_id: "c1", parent_id: "q1", role: "assistant", content: "", thinking: "", thinking_ms: null,
      status: "streaming", error: null, effort: "low", usage: null,
    });
    store.finishMessage(a.id, { content: "again", thinking: "", thinkingMs: null, status: "done", error: null, usage: null, stats: stored(null) });
    expect(parseStats(store.getMessage(a.id)!.stats)).toEqual(stored(null));
    store.close();

    // Opening it again runs nothing twice.
    const again = new Store(path);
    expect(again.db.query<{ user_version: number }, []>("PRAGMA user_version").get()!.user_version).toBe(MIGRATIONS.length);
    expect(again.messagesOf("c1").length).toBe(3);
    again.close();
  });

  test("a new database gets the column too", () => {
    const store = new Store(join(dir, "new.sqlite"));
    const cols = store.db.query<{ name: string }, []>("PRAGMA table_info(messages)").all().map((c) => c.name);
    expect(cols).toContain("stats");
    expect(cols).toContain("steps");
    store.close();
  });
});
