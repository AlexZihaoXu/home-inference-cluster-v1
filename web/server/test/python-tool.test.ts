// The tool run_python in a chat (python/tool.ts): the real server and the mock node, with a stand-in for the container.

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import type { Subprocess } from "bun";
import { type App, createApp } from "../src/app.ts";
import { parseConfig } from "../src/config.ts";
import type { NodeClient } from "../src/llm.ts";
import { Python } from "../src/python/client.ts";
import { makePythonTool, PYTHON_TOOL } from "../src/python/tool.ts";
import type { Documents } from "../src/uploads/documents.ts";
import { fetchAs } from "./helpers.ts";

const KEY = "test-key-0123456789abcdef";
type Job = { code: string; files: Array<{ name: string; size: number; content: string }> };
let [mock, dir, base] = [null as unknown as Subprocess, "", ""];
let app: App;
let server: ReturnType<typeof Bun.serve>;
let runner: ReturnType<typeof Bun.serve>;
let me = globalThis.fetch;
const jobs: Job[] = [];

const PNG = new Uint8Array(100);
PNG.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52, 0, 0, 0, 40, 0, 0, 0, 30]);
const picture = { k: "picture", s: Buffer.from(PNG).toString("base64") };

/** What the container would say, by the first word of the code. */
async function answer(job: Job, say: (f: object) => void) {
  const end = (why = "done") => say({ k: "end", why, ms: 1, chars: 0, lines: 0 });
  switch (job.code.split(" ")[0]) {
    case "plot": return say({ k: "out", s: "drawn\n" }), say(picture), say(picture), end();
    case "fail": return say(picture), say({ k: "error", s: "Traceback (most recent call last):\nKeyError: 'b'" }), end("error");
    case "slow": return await Bun.sleep(300), end();
    case "nothing": return end();
    default: return say({ k: "out", s: job.files.map((f) => `${f.name}: ${f.content}`).join("|") }), say({ k: "value", s: "42" }), end();
  }
}

beforeAll(async () => {
  mock = Bun.spawn(["bun", resolve(import.meta.dir, "../../dev/mock-node.ts"), "--host", "127.0.0.1", "--port", "0"], { env: { ...process.env, MOCK_NODE_KEY: KEY, MOCK_TOKENS_PER_S: "3000" }, stdout: "pipe", stderr: "inherit" });
  let out = "";
  for await (const part of mock.stdout as ReadableStream<Uint8Array>) if (/listening on http/.test((out += new TextDecoder().decode(part)))) break;
  runner = Bun.serve({
    hostname: "127.0.0.1", port: 0, idleTimeout: 0,
    async fetch(req) {
      const b = Buffer.from(await req.arrayBuffer());
      const nl = b.indexOf(10);
      const job = JSON.parse(b.subarray(0, nl).toString()) as Job;
      let at = nl + 1;
      for (const f of job.files) f.content = b.subarray(at, (at += f.size)).toString();
      jobs.push(job);
      return new Response(new ReadableStream({
        async start(to) {
          const say = (f: object) => to.enqueue(new TextEncoder().encode(`${JSON.stringify(f)}\n`));
          say({ k: "stage", s: "starting" });
          if (job.code.startsWith("cold")) await Bun.sleep(600);
          say({ k: "stage", s: "running" });
          await answer(job, say);
          try { to.close(); } catch { /* gone */ }
        },
      }));
    },
  });
  dir = mkdtempSync(join(tmpdir(), "web-python-"));
  const documents: Documents = {
    read: async (s) => (s.label === "Excel workbook" || s.name.endsWith(".xlsx") ? { unit: "sheet", parts: [{ name: "One", text: "a\tb\n1\t2" }, { name: "Two", text: "c\n3" }], looks: null, how: "test", notes: [] } : null),
    pictures: async () => [],
  };
  const config = parseConfig({ node: { url: /listening on (http:\/\/\S+)/.exec(out)![1]!, key_file: "k" }, data_dir: dir, ui_dir: dir, web_tools: "off" }, () => KEY);
  app = createApp(config, { flushMs: 20, keepMs: 20, documents, python: new Python(`http://127.0.0.1:${runner.port}`) });
  server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: (r, s) => app.fetch(r, s) });
  base = `http://127.0.0.1:${server.port}`;
  me = fetchAs(app);
});
afterAll(() => {
  server?.stop(true);
  runner?.stop(true);
  app?.shutdown();
  mock?.kill();
  rmSync(dir, { recursive: true, force: true });
});

const api = async (path: string, body?: unknown) => {
  const r = await me(base + path, body === undefined ? {} : { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const j = (await r.json()) as any;
  if (!r.ok) throw new Error(`${r.status} ${JSON.stringify(j)}`);
  return j;
};
const upload = async (name: string, data: string | Uint8Array<ArrayBuffer>) => (await (await me(`${base}/api/uploads?name=${name}`, { method: "POST", body: data })).json() as any).id as string;
const newChat = async () => (await api("/api/chats", {})).chat.id as string;
const send = async (id: string, args: object, attachments: string[] = []) => {
  const last = (await api(`/api/chats/${id}`)).messages.at(-1)?.id ?? null;
  await api(`/api/chats/${id}/messages`, { text: `/call ${PYTHON_TOOL} ${JSON.stringify(args)}`, attachments, parentId: last });
};
const idle = async (id: string) => {
  for (;;) {
    const v = await api(`/api/chats/${id}`);
    if (!v.run) return v;
    await Bun.sleep(10);
  }
};
const say = async (id: string, args: object, attachments: string[] = []) => (await send(id, args, attachments), (await idle(id)).messages.at(-1));
const onDisk = () => readdirSync(join(dir, "attachments")).length;

describe("run_python", () => {
  test("code goes in, output comes back to the model and the page", async () => {
    const m = await say(await newChat(), { code: "1 + 1" });
    expect(m.content).toBe("The tool said: 42");
    expect(m.steps).toMatchObject([{ name: "run_python", status: "done", args: { code: "1 + 1" }, view: { kind: "python", ended: "done", value: "42", how: "Python 3.14 in WebAssembly" } }]);
    expect((await say(await newChat(), { code: "nothing" })).content).toBe("The tool said: (Nothing was printed.)");
  });

  test("the chat's files: a text in UTF-8, a spreadsheet by its sheets, a name that isn't there", async () => {
    const id = await newChat();
    const ups = [await upload("t.csv", new Uint8Array([0x63, 0x61, 0x66, 0xe9])), await upload("s.xlsx", "PK\x03\x04\0\0")];
    let m = await say(id, { code: "x", files: ["uploads/t.csv", "uploads/s.xlsx"] }, ups);
    expect(m.content).toContain("uploads/t.csv: café|uploads/s.xlsx!One: a\tb\n1\t2|uploads/s.xlsx!Two: c\n3");
    expect(m.steps[0].view.files).toEqual(["uploads/t.csv", "uploads/s.xlsx"]);
    // One sheet named, or the name as plain text: models do that.
    m = await say(id, { code: "x", files: "uploads/s.xlsx!Two" });
    expect(m.steps[0].view.files).toEqual(["uploads/s.xlsx"]);
    // Not named, but plain from the code.
    m = await say(id, { code: `x files["t.csv"] files.get('uploads/s.xlsx!One') files["no.csv"]` });
    expect(m.steps[0].view.files).toEqual(["uploads/t.csv", "uploads/s.xlsx"]);
    const before = jobs.length;
    m = await say(id, { code: "x", files: ["sales.csv"] });
    expect(m.content).toContain("File not found: sales.csv. Files in this chat: uploads/s.xlsx, uploads/t.csv.");
    expect(m.steps[0]).toMatchObject({ status: "error", view: { ended: "not run" } });
    m = await say(id, { code: "x", files: ["uploads/big.txt"] }, [await upload("big.txt", "x".repeat(21 * 1024 * 1024))]);
    expect(m.content).toContain("uploads/big.txt is over 20.0MB");
    m = await say(id, { code: " " });
    expect(m.steps[0].status).toBe("error");
    expect(jobs.length).toBe(before); // none of these ran
  });

  test("pictures: kept with the reply, sent to the model, copied with a branch, gone with the chat", async () => {
    const before = onDisk();
    const id = await newChat();
    const m = await say(id, { code: "plot" });
    expect(m.content).toContain("drawn\n[2 pictures. The user sees them above your answer and can download them there, so don't link to a file.]");
    const [a, b] = m.steps[0].view.pictures;
    expect(a).toEqual({ id: a.id, width: 40, height: 30 });
    const shown = await me(`${base}/api/attachments/${a.id}`);
    expect([shown.headers.get("content-type"), shown.headers.get("content-disposition"), new Uint8Array(await shown.arrayBuffer())]).toEqual(["image/png", "inline", PNG]);
    expect((await me(`${base}/api/attachments/${b.id}?save`)).headers.get("content-disposition")).toBe("attachment; filename*=UTF-8''picture.png");
    expect((await fetchAs(app)(`${base}/api/attachments/${a.id}`)).status).toBe(404);
    expect(onDisk()).toBe(before + 2);

    const copy = (await api(`/api/chats/${id}/branch`, { messageId: m.id })).chat;
    const there = (await api(`/api/chats/${copy.id}`)).messages.at(-1).steps[0].view.pictures;
    expect(there).toHaveLength(2);
    expect(there.map((p: { id: string }) => p.id)).not.toContain(a.id);
    // What the model gets again later is the branch's own, too.
    expect(app.store.messagesOf(copy.id).at(-1)!.steps).not.toContain(a.id);
    await me(`${base}/api/chats/${id}`, { method: "DELETE" });
    expect((await me(`${base}/api/attachments/${there[0].id}`)).status).toBe(200);
    expect(onDisk()).toBe(before + 2);
    // The next message there sends them along.
    expect((await say(copy.id, { code: "1" })).content).toBe("The tool said: 42");
    await me(`${base}/api/chats/${copy.id}`, { method: "DELETE" });
    expect(onDisk()).toBe(before);
  });

  test("a run that fails: the traceback, and no half drawn pictures", async () => {
    const before = onDisk();
    const m = await say(await newChat(), { code: "fail" });
    expect(m.content).toContain("KeyError: 'b'");
    expect(m.steps[0]).toMatchObject({ status: "error", view: { ended: "error", error: expect.stringContaining("KeyError") } });
    expect(m.steps[0].view.pictures).toBeUndefined();
    expect(onDisk()).toBe(before);
  });

  test("the page hears of the stages, and doesn't of a start that takes no time", async () => {
    const stages = async (code: string) => {
      const id = await newChat();
      await send(id, { code });
      const res = await me(`${base}/api/chats/${id}/stream`);
      const text = await res.text();
      return [...text.matchAll(/event: (stage|tool_start|tool_end)\ndata: (.*)/g)].map((x) => (x[1] === "stage" ? JSON.parse(x[2]!).stage : x[1]));
    };
    // (That it's being written is over before the page listens, on a busy machine.)
    const all = async (code: string) => {
      let got: string[] = [];
      for (let i = 0; i < 20 && !got.includes("writing"); i++) got = await stages(code);
      return got;
    };
    expect(await all("1")).toEqual(["writing", "tool_start", "tool_end"]);
    expect(await all("cold")).toEqual(["writing", "tool_start", "starting", "running", "tool_end"]);
  });

  test("stopping the reply stops the run, and nothing is left running", async () => {
    const id = await newChat();
    await send(id, { code: "slow" });
    while (!jobs.some((j) => j.code === "slow")) await Bun.sleep(5);
    await api(`/api/chats/${id}/stop`, {});
    const m = (await idle(id)).messages.at(-1);
    expect([m.status, m.steps[0].status]).toEqual(["stopped", "error"]);
  });
});

test("without the container's address there is no such tool", async () => {
  const d = mkdtempSync(join(tmpdir(), "web-python-"));
  const names: string[][] = [];
  const node = { refresh: async () => {}, status: () => ({ images: false }), pickEffort: () => "low", title: async () => null, generate: async (o: { tools: Array<{ name: string }> }) => (names.push(o.tools.map((t) => t.name)), { status: "done" }) } as unknown as NodeClient;
  for (const python of [undefined, new Python("http://127.0.0.1:1")]) {
    const a = createApp(parseConfig({ data_dir: join(d, python ? "a" : "b"), ui_dir: d, web_tools: "off" }, () => KEY), { node, keepMs: 1, ...(python ? { python } : {}) });
    const s = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: (r, x) => a.fetch(r, x) });
    const as = fetchAs(a);
    const post = async (path: string, body: object) => (await (await as(`http://127.0.0.1:${s.port}${path}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) })).json()) as any;
    const id = (await post("/api/chats", {})).chat.id;
    await post(`/api/chats/${id}/messages`, { text: "x", parentId: null });
    await Bun.sleep(20);
    s.stop(true);
    await a.shutdown();
  }
  expect(names.map((n) => n.includes(PYTHON_TOOL))).toEqual([false, true]);
  rmSync(d, { recursive: true, force: true });
  expect(existsSync(d)).toBe(false);
});

test("what the tool costs in every request stays small", () => {
  const t = makePythonTool({} as never);
  expect(JSON.stringify({ name: t.name, description: t.description, parameters: t.parameters }).length).toBeLessThan(1250);
});
