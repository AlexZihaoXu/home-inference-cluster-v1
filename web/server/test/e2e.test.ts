// End-to-end: the web server against the mock node (web/dev/mock-node.ts), over real HTTP and SSE.

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import type { Subprocess } from "bun";
import { createApp, type App } from "../src/app.ts";
import { parseConfig } from "../src/config.ts";
import { fetchAs } from "./helpers.ts";

const KEY = "test-key-0123456789abcdef";
/** Signed in (set once the app runs). */
let fetch = globalThis.fetch;
let mock: Subprocess;
let app: App;
let server: ReturnType<typeof Bun.serve>;
let base = "";
let dir = "";

async function startMock(): Promise<string> {
  const script = resolve(import.meta.dir, "../../dev/mock-node.ts");
  mock = Bun.spawn(["bun", script, "--host", "127.0.0.1", "--port", "0"], {
    env: { ...process.env, MOCK_NODE_KEY: KEY, MOCK_TOKENS_PER_S: "3000" },
    stdout: "pipe",
    stderr: "inherit",
  });
  const reader = (mock.stdout as ReadableStream<Uint8Array>).getReader();
  let out = "";
  while (!/listening on (http:\/\/\S+)/.test(out)) {
    const { value, done } = await reader.read();
    if (done) throw new Error("mock node exited");
    out += new TextDecoder().decode(value);
  }
  reader.releaseLock();
  return /listening on (http:\/\/\S+)/.exec(out)![1]!;
}

beforeAll(async () => {
  const nodeUrl = await startMock();
  dir = mkdtempSync(join(tmpdir(), "web-e2e-"));
  writeFileSync(join(dir, "key"), KEY, { mode: 0o600 });
  const uiDir = join(dir, "ui");
  mkdirSync(uiDir, { recursive: true });
  writeFileSync(join(uiDir, "index.html"), "<!doctype html><title>t</title><div id=root></div>");
  const config = parseConfig(
    { node: { url: nodeUrl, key_file: join(dir, "key") }, data_dir: join(dir, "data"), ui_dir: uiDir, incognito_ttl_s: 1, web_tools: "stub" },
    (p) => readFileSync(p, "utf8"),
  );
  app = createApp(config, { flushMs: 50, keepMs: 500 });
  server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: (req, srv) => app.fetch(req, srv) });
  base = `http://127.0.0.1:${server.port}`;
  fetch = fetchAs(app);
});

afterAll(() => {
  server?.stop(true);
  app?.shutdown();
  mock?.kill();
  if (dir) rmSync(dir, { recursive: true, force: true });
});

async function api<T = any>(path: string, init: RequestInit & { json?: unknown } = {}): Promise<T> {
  const headers = new Headers(init.headers);
  let body = init.body;
  if (init.json !== undefined) {
    headers.set("content-type", "application/json");
    body = JSON.stringify(init.json);
  }
  const res = await fetch(base + path, { ...init, headers, body });
  const data = await res.json();
  if (!res.ok) throw new Error(`${res.status} ${JSON.stringify(data)}`);
  return data as T;
}

type Ev = { id: string | null; event: string; data: any };

/** Read SSE events until `stopWhen` says so (or the stream closes). */
async function readEvents(path: string, opts: { lastEventId?: string; stopWhen?: (e: Ev, all: Ev[]) => boolean } = {}): Promise<Ev[]> {
  const ctl = new AbortController();
  const res = await fetch(base + path, {
    headers: opts.lastEventId ? { "Last-Event-ID": opts.lastEventId } : {},
    signal: ctl.signal,
  });
  expect(res.headers.get("content-type")).toContain("text/event-stream");
  const reader = res.body!.getReader();
  const dec = new TextDecoder();
  let buf = "";
  const out: Ev[] = [];
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      buf += dec.decode(value, { stream: true });
      let i: number;
      while ((i = buf.indexOf("\n\n")) >= 0) {
        const block = buf.slice(0, i);
        buf = buf.slice(i + 2);
        let id: string | null = null;
        let event = "message";
        let data = "";
        for (const line of block.split("\n")) {
          if (line.startsWith("id: ")) id = line.slice(4);
          else if (line.startsWith("event: ")) event = line.slice(7);
          else if (line.startsWith("data: ")) data += line.slice(6);
        }
        if (!data) continue;
        const e = { id, event, data: JSON.parse(data) };
        out.push(e);
        if (opts.stopWhen?.(e, out)) {
          ctl.abort();
          return out;
        }
      }
    }
  } catch (err) {
    if (!ctl.signal.aborted) throw err;
  }
  return out;
}

const textOf = (evs: Ev[]) => evs.filter((e) => e.event === "text").map((e) => e.data.d).join("");

async function waitIdle(chatId: string) {
  for (let i = 0; i < 400; i++) {
    const v = await api(`/api/chats/${chatId}`);
    if (!v.run) return v;
    await Bun.sleep(25);
  }
  throw new Error("run did not finish");
}

describe("web server against the mock node", () => {
  test("bootstrap shows the effort stops (default Low) and the model", async () => {
    const b = await api("/api/bootstrap");
    expect(b.node.effort.levels.map((l: any) => l.id)).toEqual(["none", "low", "high", "xhigh"]);
    expect(b.node.effort.levels.map((l: any) => l.label)).toEqual(["Instant", "Low", "High", "Max"]);
    expect(b.node.effort.default).toBe("low");
    expect(b.node.model).toBe("mock-nemochonk_mxfp4");
  });

  test("send, stream thinking then text, survive a reconnect, get a title", async () => {
    const { chat } = await api("/api/chats", { method: "POST", json: {} });
    const sent = await api(`/api/chats/${chat.id}/messages`, { method: "POST", json: { text: "Explain RISC-V on STM32 /classic", effort: "high" } });
    expect(sent.runId).toBeTruthy();

    // First connection: drop after a few text events.
    const first = await readEvents(`/api/chats/${chat.id}/stream`, {
      stopWhen: (_e, all) => all.filter((x) => x.event === "text").length >= 5,
    });
    expect(first[0]!.event).toBe("snapshot");
    const lastId = first[first.length - 1]!.id!;

    // Reconnect with Last-Event-ID: no snapshot, the rest of the events, nothing twice.
    const second = await readEvents(`/api/chats/${chat.id}/stream`, { lastEventId: lastId });
    expect(second[0]!.event).not.toBe("snapshot");
    const seqs = [...first.slice(1), ...second].map((e) => Number(e.id!.split(":")[1]));
    for (let i = 1; i < seqs.length; i++) expect(seqs[i]).toBe(seqs[i - 1]! + 1);
    expect(second.some((e) => e.event === "end" && e.data.status === "done")).toBe(true);
    expect(second.some((e) => e.event === "title")).toBe(true);
    expect(second[second.length - 1]!.event).toBe("closed");

    const snapText = first[0]!.data.text as string;
    const full = snapText + textOf(first) + textOf(second);
    expect(full).toContain("mock");
    expect(full).toContain("| Family |");

    const view = await waitIdle(chat.id);
    expect(view.chat.title).toBeTruthy();
    expect(view.messages.map((m: any) => m.role)).toEqual(["user", "assistant"]);
    const reply = view.messages[1];
    expect(reply.status).toBe("done");
    expect(reply.content).toBe(full);
    expect(reply.thinking.length).toBeGreaterThan(0);
    expect(reply.thinkingMs).toBeGreaterThanOrEqual(0);
    expect(reply.effort).toBe("high");
    // Stats: the node's usage and timings, plus time to first token measured by the web server.
    const st = reply.stats;
    expect(st.outputTokens).toBeGreaterThan(10);
    expect(st.promptTokens).toBeGreaterThan(0);
    expect(st.cachedTokens).toBeGreaterThanOrEqual(0);
    expect(st.generationSource).toBe("engine");
    expect(st.generationTps).toBeGreaterThan(0);
    expect(st.promptTps).toBeGreaterThan(0);
    expect(st.ttftMs).toBeGreaterThanOrEqual(0);
    expect(st.totalMs).toBeGreaterThanOrEqual(st.ttftMs);
    expect(st.effort).toBe("high");
    expect(view.messages[0].stats).toBeNull();

    const list = await api("/api/chats");
    expect(list.chats.some((c: any) => c.id === chat.id)).toBe(true);
  });

  test("retry and edit make versions; switching follows the chosen branch; branch copies the path", async () => {
    const { chat } = await api("/api/chats", { method: "POST", json: {} });
    const s1 = await api(`/api/chats/${chat.id}/messages`, { method: "POST", json: { text: "first question /short" } });
    await waitIdle(chat.id);
    const s2 = await api(`/api/chats/${chat.id}/messages`, { method: "POST", json: { text: "second question /short", parentId: s1.messageId } });
    await waitIdle(chat.id);

    // Retry the second answer → 2 versions of it.
    const r = await api(`/api/chats/${chat.id}/retry`, { method: "POST", json: { messageId: s2.messageId, effort: "none" } });
    let v = await waitIdle(chat.id);
    expect(v.messages.length).toBe(4);
    expect(v.messages[3].id).toBe(r.messageId);
    expect(v.messages[3].versions).toEqual({ index: 1, ids: [s2.messageId, r.messageId] });
    expect(v.messages[3].thinking).toBe(""); // effort none: no thinking

    // Edit the first message → a new root version; the path follows it.
    const e = await api(`/api/chats/${chat.id}/messages`, { method: "POST", json: { text: "edited first /short", parentId: null, edit: true } });
    v = await waitIdle(chat.id);
    expect(v.messages.length).toBe(2);
    expect(v.messages[0].content).toBe("edited first /short");
    expect(v.messages[0].versions.ids).toEqual([s1.userMessageId, e.userMessageId]);

    // Switch back to version 1 of the first message: the old branch comes back, with the retried answer.
    v = await api(`/api/chats/${chat.id}/switch`, { method: "POST", json: { messageId: s1.userMessageId } });
    expect(v.messages.map((m: any) => m.id)).toEqual([s1.userMessageId, s1.messageId, s2.userMessageId, r.messageId]);

    // Branch in new chat at the first answer.
    const b = await api(`/api/chats/${chat.id}/branch`, { method: "POST", json: { messageId: s1.messageId } });
    const bv = await api(`/api/chats/${b.chat.id}`);
    expect(bv.messages.map((m: any) => m.content)).toEqual(v.messages.slice(0, 2).map((m: any) => m.content));
    expect(bv.chat.title).toBe(v.chat.title);
    expect(bv.messages[1].stats).toEqual(v.messages[1].stats);
    // The second turn reuses the first exchange from the (mock) node's prefix cache.
    expect(v.messages[3].stats.cachedTokens).toBeGreaterThan(0);
    expect(v.messages[3].stats.cachedTokens).toBeLessThan(v.messages[3].stats.promptTokens);
  });

  test("stop keeps the partial; a refresh while running shows a snapshot", async () => {
    const { chat } = await api("/api/chats", { method: "POST", json: {} });
    await api(`/api/chats/${chat.id}/messages`, { method: "POST", json: { text: "a long one please /long", effort: "xhigh" } });
    await Bun.sleep(150);
    const mid = await api(`/api/chats/${chat.id}`);
    expect(mid.run).not.toBeNull();
    expect(mid.run.phase === "thinking" || mid.run.phase === "answering" || mid.run.phase === "waiting").toBe(true);
    const stopped = await api(`/api/chats/${chat.id}/stop`, { method: "POST", json: {} });
    expect(stopped.stopped).toBe(true);
    const v = await waitIdle(chat.id);
    expect(v.messages[1].status).toBe("stopped");
    // Stopped: the node sends no usage, so no token counts; our own timings remain.
    expect(v.messages[1].stats.outputTokens).toBeNull();
    expect(v.messages[1].stats.generationTps).toBeNull();
    expect(v.messages[1].stats.totalMs).toBeGreaterThan(0);
    // A second send right after works (the run is closed).
    await api(`/api/chats/${chat.id}/messages`, { method: "POST", json: { text: "again /short", parentId: v.messages[1].id } });
    await waitIdle(chat.id);
  });

  test("images upload (sniffed, not trusted), attach and reach the node", async () => {
    const png = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0x0d, 0x49, 0x48, 0x44, 0x52]);
    const fd = new FormData();
    fd.append("file", new Blob([png], { type: "text/html" }), "x.png");
    const up = await api("/api/attachments", { method: "POST", body: fd });
    expect(up.mime).toBe("image/png");

    const bad = new FormData();
    bad.append("file", new Blob(["<script>alert(1)</script>"], { type: "image/png" }), "x.png");
    const res = await fetch(`${base}/api/attachments`, { method: "POST", body: bad });
    expect(res.status).toBe(415);

    // WebP is refused by the node, so the server refuses it too (the page converts it first).
    const webp = new FormData();
    webp.append("file", new Blob([new TextEncoder().encode("RIFF\u0000\u0000\u0000\u0000WEBPVP8 ")], { type: "image/webp" }), "x.webp");
    expect((await fetch(`${base}/api/attachments`, { method: "POST", body: webp })).status).toBe(415);

    const { chat } = await api("/api/chats", { method: "POST", json: {} });
    await api(`/api/chats/${chat.id}/messages`, { method: "POST", json: { text: "what is in this image /short", attachments: [up.id] } });
    const v = await waitIdle(chat.id);
    expect(v.messages[0].attachments.length).toBe(1);
    expect(v.messages[1].content).toContain("1 image(s) received");
    const img = await fetch(base + v.messages[0].attachments[0].url);
    expect(img.headers.get("content-type")).toBe("image/png");
    expect(img.headers.get("x-content-type-options")).toBe("nosniff");
  });

  test("a message's images keep the order they were sent in, not the upload order, also in a branch", async () => {
    const png = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0x0d, 0x49, 0x48, 0x44, 0x52]);
    const sizes = [16, 17, 18, 19];
    const ids: string[] = [];
    for (const n of sizes) {
      const fd = new FormData();
      fd.append("file", new Blob([png, new Uint8Array(n - 16)]), "x.png");
      ids.push((await api("/api/attachments", { method: "POST", body: fd })).id);
      await Bun.sleep(3);
    }
    const sent = [ids[2]!, ids[0]!, ids[3]!, ids[1]!];
    const { chat } = await api("/api/chats", { method: "POST", json: {} });
    await api(`/api/chats/${chat.id}/messages`, { method: "POST", json: { text: "images /short", attachments: sent } });
    const v = await waitIdle(chat.id);
    expect(v.messages[0].attachments.map((a: any) => a.id)).toEqual(sent);
    const edited = await api(`/api/chats/${chat.id}/messages`, { method: "POST", json: { text: "again /short", parentId: null, edit: true, copyAttachmentsFrom: v.messages[0].id } });
    expect(edited.userMessageId).toBeDefined();
    const w = await waitIdle(chat.id);
    const lengths = await Promise.all(w.messages[0].attachments.map(async (a: any) => (await (await fetch(base + a.url)).arrayBuffer()).byteLength));
    expect(lengths).toEqual([18, 16, 19, 17]);
  });

  test("search finds titles and message text", async () => {
    const { chat } = await api("/api/chats", { method: "POST", json: {} });
    await api(`/api/chats/${chat.id}/messages`, { method: "POST", json: { text: "zebra crossing rules /short" } });
    await waitIdle(chat.id);
    const r = await api(`/api/chats/search?q=${encodeURIComponent("zebra")}`);
    expect(r.results.map((x: any) => x.id)).toContain(chat.id);
    expect(r.results.find((x: any) => x.id === chat.id).snippet).toContain("zebra");
    const none = await api(`/api/chats/search?q=${encodeURIComponent("100%_")}`);
    expect(none.results.length).toBe(0);
  });

  test("pin, rename and delete", async () => {
    const { chat } = await api("/api/chats", { method: "POST", json: {} });
    await api(`/api/chats/${chat.id}/messages`, { method: "POST", json: { text: "pin me /short" } });
    await waitIdle(chat.id);
    await api(`/api/chats/${chat.id}`, { method: "PATCH", json: { pinned: true, title: "Renamed" } });
    const list = await api("/api/chats");
    expect(list.chats[0].id).toBe(chat.id);
    expect(list.chats[0].pinned).toBe(true);
    expect(list.chats[0].title).toBe("Renamed");
    await api(`/api/chats/${chat.id}`, { method: "DELETE" });
    const res = await fetch(`${base}/api/chats/${chat.id}`);
    expect(res.status).toBe(404);
  });

  test("incognito chats stay out of the list and are gone after the idle timeout", async () => {
    const { chat } = await api("/api/chats", { method: "POST", json: { incognito: true } });
    await api(`/api/chats/${chat.id}/messages`, { method: "POST", json: { text: "secret /short" } });
    await waitIdle(chat.id);
    expect((await api("/api/chats")).chats.some((c: any) => c.id === chat.id)).toBe(false);
    expect((await api(`/api/chats/${chat.id}`)).chat.incognito).toBe(true);
    await Bun.sleep(1200); // ttl is 1 s in this test
    app.sweep();
    expect((await fetch(`${base}/api/chats/${chat.id}`)).status).toBe(404);
  });

  test("cross-site writes are refused; the SPA is served for app paths", async () => {
    const res = await fetch(`${base}/api/chats`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: "https://evil.example" },
      body: "{}",
    });
    expect(res.status).toBe(403);
    const plain = await fetch(`${base}/api/chats`, { method: "POST", headers: { "content-type": "text/plain" }, body: "{}" });
    expect(plain.status).toBe(415);
    const page = await fetch(`${base}/c/abc`);
    expect(page.status).toBe(200);
    expect(page.headers.get("content-security-policy")).toContain("default-src 'self'");
    expect(await page.text()).toContain('<div id=root>');
    const trav = await fetch(`${base}/..%2f..%2fetc/passwd`);
    expect(await trav.text()).toContain("<div id=root>");
  });

  test("node errors end the reply with an error, not a hang", async () => {
    const { chat } = await api("/api/chats", { method: "POST", json: {} });
    await api(`/api/chats/${chat.id}/messages`, { method: "POST", json: { text: "please fail [mock-error]" } });
    const v = await waitIdle(chat.id);
    expect(v.messages[1].status).toBe("error");
    expect(v.messages[1].error).toBeTruthy();
  });

  test("a node error mid-stream keeps the partial answer and ends with an error", async () => {
    const { chat } = await api("/api/chats", { method: "POST", json: {} });
    await api(`/api/chats/${chat.id}/messages`, { method: "POST", json: { text: "/error", effort: "low" } });
    const v = await waitIdle(chat.id);
    expect(v.messages[1].status).toBe("error");
    expect(v.messages[1].content).toContain("going to fail part way through");
    expect(v.messages[1].error).toBeTruthy();
  });

  test("running out of tokens while thinking is reported as stopReason length", async () => {
    const { chat } = await api("/api/chats", { method: "POST", json: {} });
    await api(`/api/chats/${chat.id}/messages`, { method: "POST", json: { text: "/truncated", effort: "low" } });
    const v = await waitIdle(chat.id);
    expect(v.messages[1].status).toBe("done");
    expect(v.messages[1].content).toBe("");
    expect(v.messages[1].thinking.length).toBeGreaterThan(0);
    expect(v.messages[1].stopReason).toBe("length");
  });

  test("web tools: search, open a page, answer; steps, sources and stats; follow-up, retry and branch keep them", async () => {
    const { chat } = await api("/api/chats", { method: "POST", json: {} });
    const sent = await api(`/api/chats/${chat.id}/messages`, { method: "POST", json: { text: "What's new with RISC-V? /read" } });
    // From the first event on: without that, what happened before this connects comes as a snapshot.
    const evs = await readEvents(`/api/chats/${chat.id}/stream?last=${sent.runId}:0`);
    const starts = evs.filter((e) => e.event === "tool_start");
    const ends = evs.filter((e) => e.event === "tool_end");
    expect(starts.map((e) => e.data.name)).toEqual(["web_search", "open_page"]);
    expect(starts[0]!.data.args.query).toContain("RISC-V");
    expect(ends.map((e) => e.data.isError)).toEqual([false, false]);
    expect(ends[0]!.data.view.kind).toBe("search");
    expect(ends[1]!.data.view).toMatchObject({ kind: "page", finalUrl: "https://en.wikipedia.org/wiki/Special:Search" });
    expect(evs.some((e) => e.event === "end" && e.data.status === "done")).toBe(true);

    let view = await waitIdle(chat.id);
    const reply = view.messages[1];
    expect(reply.id).toBe(sent.messageId);
    expect(reply.status).toBe("done");
    expect(reply.content).toContain("Here is what I found");
    expect(reply.steps.map((s: any) => [s.name, s.status])).toEqual([["web_search", "done"], ["open_page", "done"]]);
    expect(reply.sources.map((s: any) => s.url)).toContain("https://en.wikipedia.org/wiki/Special:Search");
    expect(reply.stats.modelTurns).toBe(3);
    expect(reply.stats.toolMs).toBeGreaterThanOrEqual(0);
    expect(reply.stats.outputTokens).toBeGreaterThan(10);
    expect(reply.stats.generationSource).toBe("engine");

    // A follow-up sends the tool turns back to the node (it must accept them) and answers normally.
    const f = await api(`/api/chats/${chat.id}/messages`, { method: "POST", json: { text: "thanks /short", parentId: reply.id } });
    view = await waitIdle(chat.id);
    expect(view.messages[3].id).toBe(f.messageId);
    expect(view.messages[3].status).toBe("done");
    expect(view.messages[3].steps).toEqual([]);
    expect(view.messages[1].steps).toHaveLength(2);

    // Retry of the tool reply runs the tools again; branch copies the steps.
    await api(`/api/chats/${chat.id}/retry`, { method: "POST", json: { messageId: reply.id } });
    view = await waitIdle(chat.id);
    expect(view.messages[1].versions.ids).toHaveLength(2);
    expect(view.messages[1].steps).toHaveLength(2);
    const b = await api(`/api/chats/${chat.id}/branch`, { method: "POST", json: { messageId: view.messages[1].id } });
    const copy = await api(`/api/chats/${b.chat.id}`);
    expect(copy.messages[1].steps.map((s: any) => s.name)).toEqual(["web_search", "open_page"]);
    expect(copy.messages[1].sources).toEqual(view.messages[1].sources);
  }, 30_000);

  test("files: written live, followed after a reconnect, kept only when finished, edited later", async () => {
    const { chat } = await api("/api/chats", { method: "POST", json: {} });
    await api(`/api/chats/${chat.id}/messages`, { method: "POST", json: { text: "/longfile" } });
    const isFile = (e: Ev) => e.event === "file";
    const a = await readEvents(`/api/chats/${chat.id}/stream`, { stopWhen: (_e, all) => all.filter(isFile).length >= 3 });
    const shown = (evs: Ev[], from = "") => evs.filter(isFile).reduce((t, e) => t.slice(0, e.data.from) + e.data.d, from);
    expect(a.filter(isFile).at(-1)!.id).toBe(null); // not part of what is replayed
    expect(a.filter(isFile).at(-1)!.data).toMatchObject({ name: "write", path: "long.md" });
    expect(shown(a)).toStartWith("# Long table of days");
    // A page load: the snapshot has the text so far. A dropped connection: it's sent whole after the replay.
    const mid = await api(`/api/chats/${chat.id}`);
    expect(mid.run.phase).toBe("tool");
    expect(mid.run.drafts[0].text.length).toBeGreaterThanOrEqual(shown(a).length);
    expect(mid.files).toEqual([]);
    const b = await readEvents(`/api/chats/${chat.id}/stream`, { lastEventId: a.filter((e) => e.id).at(-1)!.id! });
    expect(b.find(isFile)!.data.from).toBe(0);
    const v = await waitIdle(chat.id);
    const text = (await api(`/api/chats/${chat.id}/files?id=${v.files[0].id}`)).content;
    expect(shown(b)).toBe(text);
    expect(v.messages[1].steps.map((s: any) => [s.name, s.status])).toEqual([["write", "done"], ["read", "done"], ["read", "done"], ["ls", "done"]]);
    expect(JSON.stringify(b.filter((e) => !isFile(e)))).not.toContain("- Day 2:");
    expect(app.store.db.query<{ n: number }, []>("SELECT COUNT(*) AS n FROM run_events WHERE data LIKE '%- Day 2:%'").get()!.n).toBe(0);

    // Stop in the middle of the next write.
    await api(`/api/chats/${chat.id}/messages`, { method: "POST", json: { text: "/file", parentId: v.messages[1].id } });
    await waitIdle(chat.id);
    let w = await api(`/api/chats/${chat.id}`);
    await api(`/api/chats/${chat.id}/messages`, { method: "POST", json: { text: "again /longfile", parentId: w.messages.at(-1).id } });
    await readEvents(`/api/chats/${chat.id}/stream`, { stopWhen: (_e, all) => all.filter(isFile).length >= 2 });
    await api(`/api/chats/${chat.id}/stop`, { method: "POST", json: {} });
    w = await waitIdle(chat.id);
    expect(w.messages.at(-1).status).toBe("stopped");
    expect(w.messages.at(-1).files).toEqual([]);
    expect(w.messages.at(-1).steps).toMatchObject([{ name: "write", status: "error", args: { path: "long.md" } }]);
    expect(w.files.find((f: any) => f.path === "long.md").history).toHaveLength(1);
    // The chat goes on after the cut-off call.
    await api(`/api/chats/${chat.id}/messages`, { method: "POST", json: { text: "/faster", parentId: w.messages.at(-1).id } });
    w = await waitIdle(chat.id);
    expect(w.messages.at(-1)).toMatchObject({ status: "done", files: [{ path: "snake.html", action: "edited", v: 2 }] });
  }, 30_000);

  test("an empty answer after thinking ends cleanly; /help lists the keywords", async () => {
    const { chat } = await api("/api/chats", { method: "POST", json: {} });
    const s1 = await api(`/api/chats/${chat.id}/messages`, { method: "POST", json: { text: "/empty", effort: "low" } });
    let v = await waitIdle(chat.id);
    expect(v.messages[1].status).toBe("done");
    expect(v.messages[1].content).toBe("");
    expect(v.messages[1].stopReason).toBe("stop");
    await api(`/api/chats/${chat.id}/messages`, { method: "POST", json: { text: "/help", effort: "none", parentId: s1.messageId } });
    v = await waitIdle(chat.id);
    expect(v.messages[3].content).toContain("`/table`");
    expect(v.messages[3].thinking).toBe("");
  });

  test("pictures: chosen while the reply is written, served from here", async () => {
    const { chat } = await api("/api/chats", { method: "POST", json: {} });
    const sent = await api(`/api/chats/${chat.id}/messages`, { method: "POST", json: { text: "/photos", effort: "low" } });
    const v = await waitIdle(chat.id);
    const query = "red panda in a tree";
    const { items } = await api(`/api/chats/${chat.id}/photos?${new URLSearchParams({ message: sent.messageId, query })}`);
    expect(items).toHaveLength(2);
    expect(v.messages[1].content).toContain(`<photos query="${query}"`);
    expect((await api(`/api/chats/${chat.id}`)).messages[1].photos).toEqual([{ query, items }]);
    const r = await fetch(base + items[0].src);
    expect([r.status, r.headers.get("content-type")]).toEqual([200, "image/png"]);
  });
});
