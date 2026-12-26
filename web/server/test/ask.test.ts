// The model asks the person a question or where they are (src/ask, INF-38): the question ends the reply, the answer is the next
// message, and where someone is stands in that message only.

import { afterAll, afterEach, beforeAll, describe, expect, spyOn, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { gunzipSync } from "node:zlib";
import type { Subprocess } from "bun";
import { type App, createApp } from "../src/app.ts";
import { placeText, readAnswer } from "../src/ask/answers.ts";
import { makeAskTools } from "../src/ask/tools.ts";
import { parseConfig } from "../src/config.ts";
import type { MessageRow } from "../src/db.ts";
import { systemPrompt } from "../src/llm.ts";
import { addUser, fetchAs } from "./helpers.ts";

const KEY = "test-key-0123456789abcdef";
let [mock, url] = [null as unknown as Subprocess, ""];
const dirs: string[] = [];
const ends: Array<() => unknown> = [];
const REYKJAVIK = { lat: 64.146582, lon: -21.942639, accuracy: 12.3 };
const ROUNDED = "My location: near Reykjavík, Capital Region, Iceland. Coordinates: 64.15, -21.94 (rounded, accurate to about 1 km).";

beforeAll(async () => {
  mock = Bun.spawn(["bun", resolve(import.meta.dir, "../../dev/mock-node.ts"), "--host", "127.0.0.1", "--port", "0"], { env: { ...process.env, MOCK_NODE_KEY: KEY, MOCK_TOKENS_PER_S: "3000" }, stdout: "pipe", stderr: "inherit" });
  let out = "";
  for await (const part of mock.stdout as ReadableStream<Uint8Array>) if (/listening on http/.test((out += new TextDecoder().decode(part)))) break;
  url = /(http:\/\/\S+)/.exec(out)![1]!;
});
afterEach(async () => { for (const end of ends.splice(0)) await end(); });
afterAll(() => {
  mock.kill();
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});

function site() {
  const dir = mkdtempSync(join(tmpdir(), "web-ask-"));
  dirs.push(dir);
  /** The bodies that went to the node. */
  const asked: any[] = [];
  const node = Bun.serve({ hostname: "127.0.0.1", port: 0, idleTimeout: 0, async fetch(r) {
    const at = new URL(r.url);
    const body = r.method === "POST" ? Buffer.from(await r.arrayBuffer()) : undefined;
    if (at.pathname.endsWith("/chat/completions")) asked.push(JSON.parse(String(r.headers.has("content-encoding") ? gunzipSync(body!) : body)));
    return fetch(url + at.pathname + at.search, { method: r.method, headers: r.headers, body });
  } });
  const app: App = createApp(parseConfig({ node: { url: `http://127.0.0.1:${node.port}`, key_file: "k" }, data_dir: dir, ui_dir: dir, web_tools: "stub" }, () => KEY), { flushMs: 20, keepMs: 20 });
  const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: (r, s) => app.fetch(r, s) });
  ends.push(async () => { server.stop(true); await app.shutdown(); node.stop(true); });
  const base = `http://127.0.0.1:${server.port}`;
  const person = () => {
    const f = fetchAs(app);
    const ask = async (method: string, path: string, body?: unknown) => {
      const r = await f(base + path, { method, ...(body === undefined ? {} : { headers: { "content-type": "application/json" }, body: JSON.stringify(body) }) });
      return { status: r.status, body: (await r.json()) as any };
    };
    const view = async (chat: string) => (await ask("GET", `/api/chats/${chat}`)).body;
    const idle = async (chat: string) => {
      for (;;) {
        const v = await view(chat);
        if (!v.run) return v;
        await Bun.sleep(10);
      }
    };
    const post = async (chat: string, body: object, parentId?: string | null) =>
      ask("POST", `/api/chats/${chat}/messages`, { parentId: parentId === undefined ? ((await view(chat)).messages.at(-1)?.id ?? null) : parentId, ...body });
    /** A new chat in which the model has just asked. */
    const chat = async (text: string, incognito = false) => {
      const id = (await ask("POST", "/api/chats", { incognito })).body.chat.id as string;
      await post(id, { text });
      const v = await idle(id);
      const step = v.messages.at(-1).steps.findLast((s: any) => s.view?.kind === "ask")?.id as string;
      if (!step) throw new Error(`no question: ${JSON.stringify(v.messages.at(-1))}`);
      return { id, v, step };
    };
    return { ask, view, idle, post, chat };
  };
  return { app, base, asked, person };
}

describe("the tools", () => {
  const run = async (name: string, params: object) => {
    const r = (await makeAskTools().find((t) => t.name === name)!.execute("1", params as never)) as any;
    return r.isError ? r.content[0].text : r.details.view;
  };
  test("what a question may be", async () => {
    expect(await run("ask_user", { question: " Which\none? ", choices: ["A ", "B", "A"] })).toEqual({ kind: "ask", about: "choice", question: "Which one?", choices: ["A", "B"] });
    for (const choices of [undefined, "A", [], ["A"], ["A", "A"], ["1", "2", "3", "4", "5"]]) expect(await run("ask_user", { question: "q", choices })).toContain("2 to 4 different ones");
    expect(await run("ask_user", { choices: ["A", "B"] })).toBe("question is required.");
    expect(await run("ask_user", { question: "q".repeat(301), choices: ["A", "B"] })).toContain("too long");
    expect(await run("ask_user", { question: "q", choices: ["A", "b".repeat(81)] })).toContain("too long");
    expect(await run("ask_location", { reason: "To find a bakery" })).toEqual({ kind: "ask", about: "location", reason: "To find a bakery" });
    expect(await run("ask_location", {})).toContain("reason is required");
    expect(await run("ask_location", { reason: "r".repeat(121) })).toContain("too long");
  });
  test("the prompt speaks of them only when they are there", () => {
    expect(systemPrompt(true, false, false, ["ask_user", "ask_location"])).toContain("ask_user");
    expect(systemPrompt(true, false, false, ["web_search"])).not.toContain("ask_");
  });
});

describe("a question", () => {
  test("ends the reply with one request, and what else was called isn't run", async () => {
    const s = site();
    const a = s.person();
    const { v } = await a.chat("/asktwice");
    const m = v.messages.at(-1);
    expect(s.asked.filter((b) => b.tools?.length)).toHaveLength(1);
    expect([m.status, m.error, m.content]).toEqual(["done", null, ""]);
    expect(m.steps.map((x: any) => [x.name, x.status])).toEqual([["ask_user", "done"], ["ask_user", "error"], ["web_search", "error"]]);
    expect(m.steps[0].view).toEqual({ kind: "ask", about: "choice", question: "Tea or coffee?", choices: ["Tea", "Coffee"] });
    expect(s.app.store.db.query("SELECT count(*) n FROM messages WHERE status = 'streaming'").get()).toEqual({ n: 0 });
  });
  test("a wrong call is told what's wrong, and the model asks again", async () => {
    const s = site();
    const m = (await s.person().chat("/askbad")).v.messages.at(-1);
    expect(m.steps.map((x: any) => x.status)).toEqual(["error", "done"]);
    expect(m.steps[1].view.question).toBe("Which size?");
  });
  test("a choice is the next message, and the model gets it right after its question", async () => {
    const s = site();
    const a = s.person();
    const { id, step } = await a.chat("/ask");
    expect((await a.post(id, { answer: { step, choice: 1 } })).status).toBe(202);
    const v = await a.idle(id);
    expect(v.messages.at(-2)).toMatchObject({ role: "user", content: "3 or 4", answer: { step, kind: "choice", choice: 1 } });
    expect(v.messages.at(-1).content).toContain("**3 or 4** it is");
    const sent = s.asked.findLast((b) => b.tools?.length).messages;
    expect(sent.slice(-3).map((m: any) => m.role)).toEqual(["assistant", "tool", "user"]);
    expect(JSON.stringify(sent)).not.toContain("(no reply)");
  });
  test("own words, another version of an answer, and something else entirely", async () => {
    const s = site();
    const a = s.person();
    const { id, step, v } = await a.chat("/ask");
    const at = v.messages.at(-1).id;
    await a.post(id, { text: "Nobody yet", answer: { step } });
    expect((await a.idle(id)).messages.at(-2)).toMatchObject({ content: "Nobody yet", answer: { kind: "words" } });
    // Another page still shows the question.
    expect((await a.post(id, { answer: { step, choice: 0 } }, at)).status).toBe(409);
    expect((await a.post(id, { answer: { step, choice: 0 }, edit: true }, at)).status).toBe(202);
    const w = await a.idle(id);
    expect(w.messages.at(-2)).toMatchObject({ content: "2", answer: { kind: "choice", choice: 0 } });
    const other = await a.chat("/ask");
    await a.post(other.id, { text: "Forget it. How are you?" });
    expect((await a.idle(other.id)).messages.at(-2).answer).toBeNull();
  });
  test("what isn't an answer to it is refused, and nothing is stored", async () => {
    const s = site();
    const a = s.person();
    const { id, step, v } = await a.chat("/ask");
    expect((await a.post(id, { answer: { step: "x", choice: 0 } })).status).toBe(409);
    for (const answer of [{ step, choice: 7 }, { step, choice: "0x" }, { step, choice: "length" }, { step }]) expect((await a.post(id, { answer })).status).toBe(400);
    expect((await s.person().post(id, { answer: { step, choice: 0 } }, v.messages.at(-1).id)).status).toBe(404);
    expect((await a.view(id)).messages).toHaveLength(2);
  });
  test("a copy of the chat keeps the answered question", async () => {
    const s = site();
    const a = s.person();
    const { id, step } = await a.chat("/ask");
    await a.post(id, { answer: { step, choice: 2 } });
    const v = await a.idle(id);
    const copy = (await a.ask("POST", `/api/chats/${id}/branch`, { messageId: v.messages.at(-1).id })).body.chat;
    expect((await a.view(copy.id)).messages.at(-2)).toMatchObject({ content: "More than 4", answer: { step, kind: "choice", choice: 2 } });
  });
});

describe("the location", () => {
  test("the text: how near, how exact, and what isn't near anything", () => {
    expect(placeText(REYKJAVIK, false)).toEqual({ near: "near Reykjavík", text: ROUNDED });
    expect(placeText(REYKJAVIK, true).text).toBe("My location: near Reykjavík, Capital Region, Iceland. Coordinates: 64.14658, -21.94264 (accurate to about 10 m).");
    expect(placeText({ ...REYKJAVIK, accuracy: 25_400 }, false).text).toContain("(rounded, accurate to about 25 km)");
    expect(placeText({ lat: -48.9, lon: -123.4, accuracy: 5 }, false).near).toMatch(/^\d+ km from /);
  });
  test("once: rounded on the server too, and in the message only", async () => {
    const s = site();
    const lines: string[] = [];
    const spies = (["log", "info", "warn", "error"] as const).map((k) => spyOn(console, k).mockImplementation((...x) => void lines.push(x.join(" "))));
    ends.push(() => spies.forEach((x) => x.mockRestore()));
    const a = s.person();
    const { id, step, v } = await a.chat("/location");
    expect(v.messages.at(-1).steps.at(-1).view).toEqual({ kind: "ask", about: "location", reason: "To find pharmacies near you" });
    // A wrong one is refused without repeating it.
    const bad = await a.post(id, { answer: { step, location: { lat: 64.146582, lon: 721.942635, accuracy: 1 } } });
    expect([bad.status, JSON.stringify(bad.body).includes("64.1")]).toEqual([400, false]);
    await a.post(id, { answer: { step, location: REYKJAVIK, by: "once" } });
    const w = await a.idle(id);
    expect(w.messages.at(-2)).toMatchObject({ content: ROUNDED, answer: { step, kind: "place", near: "near Reykjavík" } });
    expect(w.messages.at(-2).answer.always).toBeUndefined();
    expect(w.chat.locationAllowed).toBeNull();
    const db = s.app.store.db;
    const holds = (word: string) => db.query<{ name: string }, []>("SELECT name FROM sqlite_master WHERE type = 'table'").all().map((t) => t.name).filter((t) => JSON.stringify(db.query(`SELECT * FROM "${t}"`).all()).includes(word));
    expect(holds("64.1")).toEqual(["messages"]);
    expect(holds("64.146")).toEqual([]);
    expect(holds("21.94")).toEqual(["messages"]);
    expect(lines.join("\n")).not.toMatch(/64\.1|21\.94|Reykjav/);
    expect((await a.ask("DELETE", `/api/chats/${id}`)).status).toBe(200);
    expect([...holds("64.1"), ...holds("Reykjav")]).toEqual([]);
  });
  test("exact, no, and a town instead", async () => {
    const s = site();
    const a = s.person();
    for (const [body, content, answer] of [
      [{ answer: { location: { ...REYKJAVIK, exact: true }, by: "once" } }, "64.14658, -21.94264", { kind: "place", exact: true }],
      [{ answer: { no: true } }, "I don't want to share my location.", { kind: "no" }],
      [{ text: "Bergen, Norway", answer: {} }, "Bergen, Norway", { kind: "town" }],
    ] as Array<[any, string, object]>) {
      const { id, step } = await a.chat("/location");
      expect((await a.post(id, { ...body, answer: { step, ...body.answer } })).status).toBe(202);
      const m = (await a.idle(id)).messages.at(-2);
      expect(m.content).toContain(content);
      expect(m.answer).toMatchObject(answer);
    }
  });
  test("always in this chat: only then without a tap, only as exact as allowed, not in a copy, and taken back", async () => {
    const s = site();
    const a = s.person();
    const { id, step } = await a.chat("/location");
    const by = (step: string, how: string, exact = false) => ({ answer: { step, location: { ...REYKJAVIK, ...(exact ? { exact } : {}) }, by: how } });
    expect((await a.post(id, by(step, "chat"))).status).toBe(409);
    await a.post(id, by(step, "always"));
    let v = await a.idle(id);
    expect([v.chat.locationAllowed, v.messages.at(-2).answer.always]).toEqual(["near", true]);
    const again = async (chat: string) => { await a.post(chat, { text: "/location" }); return (await a.idle(chat)).messages.at(-1).steps.at(-1).id as string; };
    await a.post(id, by(await again(id), "chat", true));
    v = await a.idle(id);
    expect(v.messages.at(-2)).toMatchObject({ content: ROUNDED, answer: { kind: "place", always: true } });
    const copy = (await a.ask("POST", `/api/chats/${id}/branch`, { messageId: v.messages.at(-1).id })).body.chat;
    expect(copy.locationAllowed).toBeNull();
    expect((await s.person().ask("DELETE", `/api/chats/${id}/location`)).status).toBe(404);
    const next = await again(id);
    expect((await a.ask("DELETE", `/api/chats/${id}/location`)).status).toBe(200);
    expect((await a.view(id)).chat.locationAllowed).toBeNull();
    expect((await a.post(id, by(next, "chat"))).status).toBe(409);
    // Not through the door for titles either.
    await a.ask("PATCH", `/api/chats/${id}`, { locationAllowed: "exact", location_allowed: "exact" });
    expect((await a.view(id)).chat.locationAllowed).toBeNull();
    await a.post(id, by(next, "always", true));
    expect((await a.idle(id)).chat.locationAllowed).toBe("exact");
    // Who says No means it for the next time too.
    await a.post(id, { answer: { step: await again(id), no: true } });
    expect((await a.idle(id)).chat.locationAllowed).toBeNull();
  });
  test("the title never comes from a message that says where someone is", async () => {
    const s = site();
    const a = s.person();
    const { id, step } = await a.chat("/location");
    await a.post(id, { answer: { step, location: REYKJAVIK, by: "once" } });
    const v = await a.idle(id);
    await Bun.sleep(100);
    expect((await a.view(id)).chat.title).not.toMatch(/Reykjav|64/);
    // The requests without tools are those for titles.
    expect(s.asked.filter((b) => !b.tools?.length).some((b) => JSON.stringify(b).includes("Reykjav"))).toBe(false);
    expect(v.messages).toHaveLength(4);
  });
  test("an old row without the step is no question", () => {
    expect(() => readAnswer({ step: "1", no: true }, "", { role: "assistant", steps: null } as MessageRow, null)).toThrow("isn't open any more");
    expect(() => readAnswer({ step: "1", no: true }, "", null, null)).toThrow("isn't open any more");
  });
});

test("only the app's own page may ask the browser where someone is", async () => {
  const s = site();
  await Bun.write(join(dirs.at(-1)!, "index.html"), "<!doctype html><title>t</title>");
  const policy = async (path: string) => (await fetch(s.base + path)).headers.get("permissions-policy");
  expect(await policy("/")).toBe("geolocation=(self)");
  expect(await policy("/api/me")).toBe("geolocation=()");
  expect(await policy("/widget-frame")).toContain("geolocation=()");
  expect(await policy("/s/abcdefghijklmnop")).toBe("geolocation=()");
});

test("not in the outside API", async () => {
  const s = site();
  addUser(s.app.store);
  const src = await Bun.file(resolve(import.meta.dir, "../src/app.ts")).text();
  expect(src.split("makeAskTools()").length - 1).toBe(1); // the chat's replies only
});
