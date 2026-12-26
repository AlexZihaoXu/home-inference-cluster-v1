// The tool run_python in a chat (python/tool.ts): the real server and the mock node, with a stand-in for the container.

import { Database } from "bun:sqlite";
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
type Job = { code: string; files: Array<{ name: string; size: number; as?: string; content: string }> };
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
    case "loud":
      for (let i = 1; i <= 4; i++) (say({ k: i === 3 ? "err" : "out", s: `line ${i}\n` }), await Bun.sleep(150));
      return say({ k: "value", s: "42" }), end();
    case "endless":
      for (let i = 0; i < 300; i++) (say({ k: "out", s: `${i} ${"y".repeat(500)}\n`.repeat(4) }), await Bun.sleep(1));
      return end("output");
    // save [["name", "content in base64"], …]
    case "save":
      for (const [name, data] of JSON.parse(job.code.slice(5)) as string[][]) say({ k: "file", s: name, n: Buffer.from(data!, "base64").length }), data && say({ k: "part", s: data });
      return end();
    default: return say({ k: "out", s: job.files.map((f) => `${f.name}${f.as ? ` as ${f.as}` : ""}: ${f.content}`).join("|") }), say({ k: "value", s: "42" }), end();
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
    expect(m.content).toContain("uploads/t.csv as text: café|uploads/t.csv as file: caf\ufffd|uploads/s.xlsx!One as text: a\tb\n1\t2|uploads/s.xlsx!Two as text: c\n3|uploads/s.xlsx as file: PK");
    expect(m.steps[0].view.files).toEqual(["uploads/t.csv", "uploads/s.xlsx"]);
    // One sheet named, or the name as plain text: models do that.
    m = await say(id, { code: "x", files: "uploads/s.xlsx!Two" });
    expect(m.steps[0].view.files).toEqual(["uploads/s.xlsx"]);
    // Not named, but plain from the code.
    m = await say(id, { code: `x files["t.csv"] files.get('uploads/s.xlsx!One') files["no.csv"]` });
    expect(m.steps[0].view.files).toEqual(["uploads/t.csv", "uploads/s.xlsx"]);
    m = await say(id, { code: `x open("uploads/t.csv")` });
    expect(m.steps[0].view.files).toEqual(["uploads/t.csv"]);
    const before = jobs.length;
    m = await say(id, { code: "x", files: ["sales.csv"] });
    expect(m.content).toContain("File not found: sales.csv. Files in this chat: uploads/s.xlsx, uploads/t.csv.");
    expect(m.steps[0]).toMatchObject({ status: "error", view: { ended: "not run" } });
    m = await say(id, { code: "x", files: ["uploads/big.txt", "uploads/big2.txt"] }, [await upload("big.txt", "x".repeat(17 * 1024 * 1024)), await upload("big2.txt", "y".repeat(17 * 1024 * 1024))]);
    expect(m.content).toContain("These files are together over 32.0MB");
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

  describe("files that the code saves", () => {
    const b64 = (s: string | Uint8Array) => Buffer.from(s as string).toString("base64");
    const save = (...files: Array<[string, string | Uint8Array]>) => ({ code: `save ${JSON.stringify(files.map(([n, d]) => [n, b64(d)]))}` });
    const XLSX = "PK\x03\x04\0\0";
    const files = async (id: string) => (await api(`/api/chats/${id}`)).files as any[];

    test("a workbook and a text: files of the chat with cards, and versions when they come again", async () => {
      const before = onDisk();
      const id = await newChat();
      let m = await say(id, save(["budget.xlsx", XLSX], ["notes/a.md", "# Hi\n"]));
      expect(m.content).toContain("[budget.xlsx (Excel workbook, 6B, 2 sheets: One (2 rows, 2 columns), Two (2 rows, 1 columns)) is a new file of this chat now.]");
      expect(m.content).toContain("[The user has a card for each to open and download them.]");
      expect(m.steps[0].view.made).toMatchObject([{ path: "budget.xlsx", created: true, v: 1, label: "Excel workbook", upload: expect.any(String) }, { path: "notes/a.md", created: true, lines: 1 }]);
      expect(m.files).toMatchObject([{ path: "budget.xlsx", action: "created" }, { path: "notes/a.md", action: "created" }]);
      expect(m.attachments).toEqual([]);
      m = await say(id, save(["budget.xlsx", `${XLSX}2`], ["notes/a.md", "# Hi\n"]));
      expect(m.content).toContain("is changed: version 2.]");
      expect(m.content).toContain("[notes/a.md is the same as before.]");
      expect(m.files).toMatchObject([{ path: "budget.xlsx", action: "edited", v: 2 }]);
      const [x, a] = await files(id);
      expect([x.path, x.versions, x.v, x.size, x.upload.label, x.history.map((h: any) => [h.size, h.upload.way])]).toEqual(["budget.xlsx", true, 2, 7, "Excel workbook", [[6, "document"], [7, "document"]]]);
      expect([a.path, a.upload, a.history.length]).toEqual(["notes/a.md", undefined, 1]);
      // To be saved, never to be opened here.
      const r = await me(`${base}/api/attachments/${x.upload.id}`);
      expect([r.headers.get("content-type"), r.headers.get("content-disposition"), r.headers.get("x-content-type-options"), await r.text()]).toEqual(["application/octet-stream", "attachment; filename*=UTF-8''budget.xlsx", "nosniff", `${XLSX}2`]);
      // The first version back, and what the next run gets then.
      const v = await api(`/api/chats/${id}/files`, { messageId: m.id, action: "restore", path: "budget.xlsx", id: x.history[0].id });
      expect(v.files[0]).toMatchObject({ v: 3, size: 6, upload: { id: x.history[0].upload.id }, history: [{}, {}, { restored: 1 }] });
      await say(id, { code: "x budget", files: ["budget.xlsx"] });
      expect(jobs.at(-1)!.files.at(-1)).toMatchObject({ name: "budget.xlsx", size: 6, as: "file" });
      // It goes along to a branch, and stays there when this chat is gone.
      const copy = (await api(`/api/chats/${id}/branch`, { messageId: m.id })).chat.id;
      const [there] = await files(copy);
      expect([there.v, there.size, there.upload.id === x.upload.id]).toEqual([3, 6, false]);
      expect(app.store.messagesOf(copy).at(-1)!.steps).not.toContain(x.upload.id);
      await me(`${base}/api/chats/${id}`, { method: "DELETE" });
      expect((await me(`${base}/api/attachments/${there.upload.id}`)).status).toBe(200);
      await me(`${base}/api/chats/${copy}`, { method: "DELETE" });
      expect(onDisk()).toBe(before);
    });

    test("odd names: a plain path inside the chat, never in uploads/, never over what the user has there", async () => {
      const id = await newChat();
      const up = await upload("a.xlsx", XLSX);
      const m = await say(id, save(["uploads/a.xlsx", `${XLSX}!`], ["../../etc/passwd", "x"], ["/abs/b.bin", "\0"], ["c\u202e\n\u0000gpj.exe", "MZ\0"], ["uploads", "y"], ["a/b/c/d/e/f/g/h.txt", "deep"], ["C:\\x\\d.txt", "w"]), [up]);
      expect(m.files.map((f: any) => f.path)).toEqual(["a.xlsx", "passwd", "abs/b.bin", "cgpj.exe", "file", "h.txt", "d.txt"]);
      const all = await files(id);
      expect(all.find((f) => f.path === "uploads/a.xlsx")).toMatchObject({ size: 6, versions: false });
      expect(readdirSync(join(dir, "attachments")).every((f) => /^[A-Za-z0-9]{16}\.(bin|png|jpg)$/.test(f))).toBe(true);
    });

    test("what isn't what its name says, a huge picture, an empty workbook, two of the same name, a folder in the way", async () => {
      const huge = new Uint8Array(PNG);
      huge.set([0, 0, 0xff, 0xff, 0, 0, 0xff, 0xff], 16);
      const id = await newChat();
      const m = await say(id, save(["p.png", PNG], ["huge.png", huge], ["page.html", "<script>1</script>"], ["not.png", "<html>"], ["empty.xlsx", ""], ["é.txt", "1"], ["e\u0301.txt", "2"], ["d/x.txt", "1"], ["d", "2"]));
      const ways = Object.fromEntries((await files(id)).map((f) => [f.path, f.upload?.way ?? "text of ours"]));
      expect(ways).toEqual({ "p.png": "picture", "huge.png": "binary", "page.html": "text of ours", "not.png": "text", "é.txt": "text of ours", "é (2).txt": "text of ours", "d/x.txt": "text of ours" });
      expect(m.content).toContain("empty.xlsx couldn't be kept: it is empty");
      expect(m.content).toContain("d can't be made: there is a folder with that name.");
      const of = async (path: string) => me(`${base}/api/attachments/${(await files(id)).find((f) => f.path === path).upload.id}`);
      expect((await of("p.png")).headers.get("content-disposition")).toBe("inline");
      for (const p of ["huge.png", "not.png"]) expect((await of(p)).headers.get("content-disposition")).toStartWith("attachment");
    });

    test("when the user's space is full, it says so and nothing is left on the disk", async () => {
      const id = await newChat();
      const before = onDisk();
      const real = app.store.attachmentUse.bind(app.store);
      app.store.attachmentUse = (u) => ({ ...real(u), bytes: 1024 ** 3 });
      try {
        const m = await say(id, save(["b.xlsx", XLSX]));
        expect(m.content).toContain("b.xlsx couldn't be kept: the user's files take up all the space they have");
        expect([m.files, onDisk()]).toEqual([[], before]);
      } finally {
        app.store.attachmentUse = real;
      }
    });

    test("edit can't change one, and says what can", async () => {
      const id = await newChat();
      await say(id, save(["b.xlsx", XLSX]));
      await api(`/api/chats/${id}/messages`, { text: `/call edit ${JSON.stringify({ path: "b.xlsx", edits: [{ oldText: "a", newText: "b" }] })}`, parentId: (await api(`/api/chats/${id}`)).messages.at(-1).id });
      expect((await idle(id)).messages.at(-1).content).toContain("With run_python, if you have it, you can");
    });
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

  describe("the page sees the code grow and what it prints", () => {
    type Live = { event: string; data: any };
    const events = (text: string): Live[] => [...text.matchAll(/event: (\S+)\ndata: (.*)/g)].map((x) => ({ event: x[1]!, data: JSON.parse(x[2]!) }));
    const grown = (all: Live[], part: string) => all.filter((e) => e.event === "live" && e.data.part === part).reduce((s, e) => s.slice(0, e.data.from) + e.data.d, "");
    test("live, in order, for the page that was there and for one that joins; the end is as ever", async () => {
      const id = await newChat();
      const code = `loud ${"# a longer comment\n".repeat(120)}`;
      await send(id, { code });
      const first = me(`${base}/api/chats/${id}/stream`).then((r) => r.text());
      while (!jobs.some((j) => j.code === code)) await Bun.sleep(5);
      await Bun.sleep(200);
      const late = events(await (await me(`${base}/api/chats/${id}/stream`)).text());
      const all = events(await first);
      expect(code.startsWith(grown(all, "code"))).toBe(true);
      expect(grown(all, "code").length).toBeGreaterThan(0);
      const [begins, ends] = [all.findIndex((e) => e.event === "tool_start"), all.findIndex((e) => e.event === "tool_end")];
      const at = all.flatMap((e, i) => (e.event === "live" && e.data.part === "output" ? [i] : []));
      expect(at.length).toBeGreaterThanOrEqual(3);
      expect(at[0]).toBeGreaterThan(begins);
      expect(at.at(-1)).toBeLessThan(ends);
      expect(grown(all, "output")).toBe("line 1\nline 2\nline 3\nline 4\n");
      // It joined in the middle: the step has the code, and what was printed so far comes at once.
      expect(late[0]).toMatchObject({ event: "snapshot", data: { steps: [{ status: "running", args: { code } }] } });
      expect(late[1]).toMatchObject({ event: "live", data: { part: "output", from: 0 } });
      expect(late[1]!.data.d).toStartWith("line 1\nline 2\n");
      expect(grown(late, "output")).toBe("line 1\nline 2\nline 3\nline 4\n");
      const m = (await idle(id)).messages.at(-1);
      expect(m.steps[0]).toMatchObject({ status: "done", args: { code }, view: { kind: "python", ended: "done", output: "line 1\nline 2\nline 3\nline 4\n", value: "42" } });
      expect(m.steps[0].live).toBeUndefined();
      expect(m.content).toBe("The tool said: line 1\nline 2\nline 3\nline 4\n42");
    });

    test("printing without end: few events, no more than the result, and none of it stored as events", async () => {
      const id = await newChat();
      const from = performance.now();
      await send(id, { code: "endless" });
      const all = events(await (await me(`${base}/api/chats/${id}/stream`)).text());
      const out = all.filter((e) => e.event === "live" && e.data.part === "output");
      expect(out.length).toBeLessThanOrEqual(2 + (performance.now() - from) / 100);
      expect(out.reduce((n, e) => n + e.data.d.length, 0)).toBeLessThan(110_000);
      const m = (await idle(id)).messages.at(-1);
      expect(m.steps[0].view.ended).toBe("output");
      expect(m.steps[0].view.output.startsWith(grown(all, "output"))).toBe(true);
      const db = new Database(join(dir, "web.sqlite"), { readonly: true });
      const types = (db.query("SELECT DISTINCT type FROM run_events").all() as Array<{ type: string }>).map((r) => r.type);
      db.close();
      expect(types).toContain("tool_end");
      expect(types).not.toContain("live");
    });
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
