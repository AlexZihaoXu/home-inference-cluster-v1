import { afterAll, beforeEach, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { gunzipSync, zstdDecompressSync } from "node:zlib";
import { lighter, namesOf, newMemory, split, Threads } from "../hic-core/src/threads.ts";

const cases = JSON.parse(readFileSync(join(import.meta.dir, "../../../web/server/test/thread-cases.json"), "utf8")) as { cases: { about: string; messages: string; names: string[] }[] };

test("a request is taken apart without changing a byte: the server's own examples", () => {
  for (const c of cases.cases) {
    const body = `{"model":"m","messages":${c.messages},"tools":[{"a":"]}\\""}],"n":1}`, p = split(body)!;
    expect([c.about, namesOf(p.messages).slice(1)]).toEqual([c.about, c.names]);
    expect(p.head.replace(/\s/g, "")).toBe('{"model":"m","messages":[');
    expect(p.tail.replace(/\s/g, "")).toBe('],"tools":[{"a":"]}\\""}],"n":1}');
  }
  for (const odd of ["", "[]", "{", '{"messages":[{}]', '{"messages":[{},]}', '{"messages":[1]}', '{"messages":"x"}', '{"a":1}', '{"messages":[{}],"thread":{}}', '{"messages":[{}],"messages":[{}]}', '{"messages":[{}]} x', '{"messages":[{"a":"b]}'])
    expect([odd, split(odd)]).toEqual([odd, undefined]);
});

test("8 MB with pictures are taken apart and named in no time", () => {
  const picture = "iVBORw0KGgo".repeat(90_000), messages = Array.from({ length: 8 }, (_, i) => ({ role: "user", content: [{ type: "text", text: `a "quoted" \\ ${i}` }, { type: "image_url", image_url: { url: `data:image/png;base64,${picture}` } }] }));
  const body = JSON.stringify({ messages }), t = performance.now(), p = split(body)!;
  expect(p.messages.length).toBe(8);
  namesOf(p.messages);
  expect(performance.now() - t).toBeLessThan(150);
});

const MiB = 1024 * 1024;
const photo = (n: number, mib = 3) => ({ type: "image_url", image_url: { url: `data:image/jpeg;base64,${String(n % 10).repeat(Math.round(mib * MiB))}` } });
const album = (n: number, mib = 3) => Array.from({ length: n }, (_, i) => ({ role: "user", content: [{ type: "text", text: `photo ${i}` }, photo(i, mib)] }));
const shown = (body: string) => (JSON.parse(body).messages as { content: { type: string }[] }[]).map((m) => m.content[1]!.type === "image_url");

test("too many pictures: the oldest are left out, with a word, and the same ones the next time", () => {
  const few = JSON.stringify({ model: "m", messages: album(7) });
  expect(lighter(few)).toBe(few);
  const nine = lighter(JSON.stringify({ model: "m", messages: album(9), tools: [1] }));
  expect(nine.length).toBeLessThan(24 * MiB);
  expect(shown(nine)).toEqual([false, false, false, false, false, true, true, true, true]);
  expect(JSON.parse(nine)).toMatchObject({ model: "m", tools: [1], messages: [{ content: [{ text: "photo 0" }, { type: "text", text: expect.stringContaining("left out") }] }, {}, {}, {}, {}, {}, {}, {}, {}] });
  // More of them: what stands before stays as it is, so the server goes on with what it has.
  for (const n of [10, 11, 12]) expect(split(lighter(JSON.stringify({ model: "m", messages: album(n) })))!.messages.slice(0, 9)).toEqual(split(nine)!.messages);
  expect(shown(lighter(JSON.stringify({ model: "m", messages: album(40) }))).filter(Boolean).length).toBeLessThan(9);
  // One alone that is too large is for the server to refuse, and text is never touched.
  const one = JSON.stringify({ model: "m", messages: album(1, 30) }), text = JSON.stringify({ model: "m", messages: [{ role: "user", content: "x".repeat(30 * MiB) }] });
  expect([lighter(one) === one, lighter(text) === text]).toEqual([true, true]);
});

/** A server that does what docs/api.md section 10 says, and can be broken in the ways servers and lines are. */
const has = new Map<string, string[]>();
const got: { bytes: number; base?: string; thread: boolean; how: string; whole: string[]; path: string }[] = [];
let how = { old: false, encodings: "gzip, zstd", late: false, status: 0, body: "", forget: false, wrongName: false, slow: false };
let left = 0;
const server = Bun.serve({
  port: 0,
  async fetch(req) {
    const path = new URL(req.url).pathname, headers: Record<string, string> = how.encodings ? { "accept-encoding": how.encodings } : {};
    if (path === "/v1/models") { got.push({ bytes: 0, thread: false, how: "", whole: [], path }); return Response.json({}, { headers }); }
    const raw = Buffer.from(await req.arrayBuffer()), enc = req.headers.get("content-encoding") ?? "";
    const o = JSON.parse(enc === "gzip" ? gunzipSync(raw).toString() : enc === "zstd" ? zstdDecompressSync(raw).toString() : raw.toString());
    const base = o.thread?.base as string | undefined, sent = (o.messages as unknown[]).map((m) => JSON.stringify(m));
    const entry = { bytes: raw.length, ...(base ? { base } : {}), thread: o.thread !== undefined, how: enc, whole: [] as string[], path };
    got.push(entry);
    if (how.status && (entry.thread || enc)) return new Response(how.body, { status: how.status, headers });
    if (how.forget) { has.clear(); how.forget = false; }
    if (base && !has.has(base)) {
      const error = JSON.stringify({ error: { code: "thread_unknown", message: "x" } });
      if (!how.late) return new Response(error, { status: 409, headers });
      return new Response(new ReadableStream({ async start(c) { const e = new TextEncoder(); c.enqueue(e.encode(": waiting\n\n")); await Bun.sleep(5); const t = `data: ${error}\n\n`; c.enqueue(e.encode(t.slice(0, 9))); await Bun.sleep(5); c.enqueue(e.encode(t.slice(9))); c.close(); } }), { headers: { ...headers, "content-type": "text/event-stream" } });
    }
    entry.whole = [...(base ? has.get(base)! : []), ...sent];
    const names = namesOf(entry.whole);
    if (!how.old && entry.thread) { names.forEach((n, i) => { if (i) has.set(n, entry.whole.slice(0, i)); }); headers["x-thread"] = how.wrongName ? "0".repeat(64) : names.at(-1)!; }
    if (how.slow) return new Response(new ReadableStream({ async start(c) { for (let i = 0; i < 200 && !req.signal.aborted; i++) { c.enqueue(new TextEncoder().encode(`data: {"n":${i}}\n\n`)); await Bun.sleep(5); } }, cancel() { left++; } }), { headers: { ...headers, "content-type": "text/event-stream" } });
    return new Response(`: hi\n\ndata: {"answer":${entry.whole.length}}\n\ndata: [DONE]\n\n`, { headers: { ...headers, "content-type": "text/event-stream" } });
  },
});
afterAll(() => server.stop(true));
const origin = `http://127.0.0.1:${server.port}`, url = `${origin}/v1/chat/completions`;
beforeEach(() => { has.clear(); got.length = 0; how = { old: false, encodings: "gzip, zstd", late: false, status: 0, body: "", forget: false, wrongName: false, slow: false }; });

const long = "some words that are said again and again ".repeat(200), say = (n: number) => ({ role: n % 2 ? "assistant" : "user", content: `${n} ${long}` });
const talk = (n: number) => Array.from({ length: n }, (_, i) => say(i));
const setup = (on = () => true) => { const memory = newMemory(), t = new Threads(origin, memory, on), f = t.over(fetch as never); return { t, memory, f, ask: async (messages: object[], init: RequestInit = {}) => { const r = await f(url, { method: "POST", headers: { authorization: "Bearer k" }, body: JSON.stringify({ model: "m", messages }), ...init }); return { status: r.status, text: await r.text() }; } }; };
const right = (n: number) => ({ status: 200, text: `: hi\n\ndata: {"answer":${n}}\n\ndata: [DONE]\n\n` });

test("only what's new goes out, and the server always has it all", async () => {
  const { ask } = setup();
  for (const n of [5, 7, 9]) { expect(await ask(talk(n))).toEqual(right(n)); expect(got.at(-1)!.whole).toEqual(talk(n).map((m) => JSON.stringify(m))); }
  expect(got.map((g) => [g.thread, !!g.base, g.how])).toEqual([[true, false, ""], [true, true, "zstd"], [true, true, "zstd"]]);
  expect(got[2]!.bytes).toBeLessThan(1500);
  // A branch from an earlier place goes on from there, and another beginning is another conversation.
  expect(await ask([...talk(3), { role: "user", content: "else" }])).toEqual(right(4));
  expect(got.at(-1)!.base).toBe(namesOf(talk(3).map((m) => JSON.stringify(m))).at(-1));
  expect(await ask([{ role: "user", content: "new" }, ...talk(4)])).toEqual(right(5));
  expect(got.at(-1)!.base).toBeUndefined();
});

test("forgotten: everything once more, and nobody notices, also when it's said in the stream", async () => {
  for (const late of [false, true]) {
    how.late = late;
    const { ask } = setup();
    await ask(talk(5));
    how.forget = true;
    got.length = 0;
    const r = await ask(talk(7));
    expect(r.status).toBe(200);
    expect(r.text.replace(": waiting\n\n", "")).toBe(right(7).text);
    expect(got.map((g) => !!g.base)).toEqual([true, false]);
    got.length = 0;
    await ask(talk(9));
    expect(got.map((g) => !!g.base)).toEqual([true]);
  }
});

test("a server that doesn't know it gets what pi wrote, from the second request on", async () => {
  how.old = true;
  how.encodings = "";
  const { ask, t } = setup();
  await ask(talk(5));
  await ask(talk(7));
  expect(got.map((g) => g.thread)).toEqual([true, false]);
  how.old = false;
  t.begin();
  await ask(talk(7));
  expect(got.at(-1)!.thread).toBe(true);
});

test("names that don't agree: it stops", async () => {
  how.wrongName = true;
  const { ask } = setup();
  await ask(talk(5));
  await ask(talk(7));
  expect(got.map((g) => g.thread)).toEqual([true, false]);
});

test("refused for what was done to it: the same again as pi wrote it; a real error stays one and isn't sent twice", async () => {
  const { ask } = setup();
  await ask(talk(5));
  Object.assign(how, { status: 400, body: JSON.stringify({ error: { code: "context_length_exceeded", message: "too long" } }) });
  got.length = 0;
  expect((await ask(talk(7))).status).toBe(400);
  expect(got.length).toBe(1);
  Object.assign(how, { status: 502, body: JSON.stringify({ error: { code: "engine_error" } }) });
  for (let i = 0; i < 4; i++) await ask(talk(7));
  expect(got.every((g) => g.base)).toBe(true);
  Object.assign(how, { status: 415, body: "<html>no</html>" });
  got.length = 0;
  expect(await ask(talk(7))).toEqual(right(7));
  expect(got.map((g) => [g.thread, g.how])).toEqual([[true, "zstd"], [false, ""]]);
  await ask(talk(9));
  expect(got.at(-1)!.thread).toBe(false);
});

test("a broken line: pi's next try goes as pi wrote it, then it goes on; after three it's left alone", async () => {
  const memory = newMemory(), t = new Threads(origin, memory);
  let broken = 1;
  const f = t.over((async (u: string, i: RequestInit) => { if (broken-- > 0) throw new TypeError("fetch failed"); return fetch(u, i); }) as never);
  const ask = (n: number) => f(url, { method: "POST", body: JSON.stringify({ messages: talk(n) }) }).then((r) => r.text());
  await expect(ask(5)).rejects.toThrow("fetch failed");
  await ask(5);
  await ask(5);
  expect(got.map((g) => g.thread)).toEqual([false, true]);
  for (let i = 0; i < 3; i++) { broken = 1; await expect(ask(5)).rejects.toThrow(); await ask(5); }
  got.length = 0;
  await ask(5);
  expect(got[0]!.thread).toBe(false);
});

test("stopping stops it, and doesn't count as a failure", async () => {
  const { ask, t } = setup();
  await ask(talk(5));
  const a = new AbortController();
  a.abort();
  for (let i = 0; i < 4; i++) await expect(ask(talk(7), { signal: a.signal })).rejects.toThrow();
  expect(t.off).toBe(false);
});

test("stopping in the middle of an answer reaches the server, also below the look at its first event", async () => {
  const { ask, f, t } = setup();
  await ask(talk(5));
  how.slow = true;
  const a = new AbortController(), r = await f(url, { method: "POST", body: JSON.stringify({ messages: talk(7) }), signal: a.signal }), reader = r.body!.getReader();
  expect(got.at(-1)!.base).toBeDefined();
  expect(new TextDecoder().decode((await reader.read()).value)).toContain('"n":0');
  a.abort();
  await expect((async () => { while (!(await reader.read()).done); })()).rejects.toThrow();
  // Or whoever reads it just goes.
  const s = await f(url, { method: "POST", body: JSON.stringify({ messages: talk(7) }) });
  const again = s.body!.getReader();
  await again.read();
  await again.cancel();
  await Bun.sleep(60);
  expect(left).toBe(2);
  expect(t.off).toBe(false);
});

test("a big first request asks how it may be packed; gzip where there's nothing better", async () => {
  how.encodings = "gzip";
  const { ask } = setup();
  await ask(talk(60));
  expect(got.map((g) => [g.path, g.how])).toEqual([["/v1/models", ""], ["/v1/chat/completions", "gzip"]]);
  expect(got[1]!.whole.length).toBe(60);
});

test("only for HIC, and only its conversations; everything else goes as it is, and so does all of it when it's off", async () => {
  const seen: [string, unknown][] = [], raw = (async (u: string, i?: RequestInit) => { seen.push([String(u), i?.body]); return new Response("{}"); }) as never;
  const body = JSON.stringify({ messages: talk(5) });
  for (const [t, u, b] of [[new Threads(origin, newMemory()), "https://other.example/v1/chat/completions", body], [new Threads(origin, newMemory()), `${origin}/v1/models`, body], [new Threads(origin, newMemory()), url, new Uint8Array(3)], [new Threads(origin, newMemory()), url, "{ nope"], [new Threads(origin, newMemory(), () => false), url, body], [new Threads(origin, newMemory(), () => { throw new Error("x"); }), url, body]] as const) {
    await t.over(raw)(u, { method: "POST", body: b });
    expect(seen.at(-1)).toEqual([u, b]);
  }
});

test("several at once don't mix, and only names are kept", async () => {
  const { ask, memory } = setup();
  const one = (who: string, n: number) => ask(talk(n).map((m) => ({ ...m, content: `${who} ${m.content}` })));
  for (const n of [3, 5, 7]) expect((await Promise.all(["a", "b", "c", "d"].map((w) => one(w, n)))).map((r) => r.text)).toEqual(Array(4).fill(right(n).text));
  expect(got.slice(4).every((g) => g.base)).toBe(true);
  expect([...memory.names].every((n) => /^[0-9a-f]{64}$/.test(n))).toBe(true);
  expect(JSON.stringify(memory)).not.toContain("words");
});

test("a conversation with too many pictures arrives, also when nothing else is changed", async () => {
  const { t, ask } = setup();
  expect((await ask(album(12))).status).toBe(200);
  expect(got.at(-1)!.whole.join("").length).toBeLessThan(24 * MiB);
  t.off = true;
  expect((await ask(album(12))).status).toBe(200);
  expect(got.at(-1)).toMatchObject({ thread: false });
  expect(got.at(-1)!.whole.join("").length).toBeLessThan(24 * MiB);
});

test("HIC was away: what failed then says nothing about the way there", async () => {
  const t = new Threads(origin, newMemory());
  let broken = false;
  const f = t.over((async (u: string, i: RequestInit) => { if (broken) throw new TypeError("fetch failed"); return fetch(u, i); }) as never);
  const ask = (n: number) => f(url, { method: "POST", body: JSON.stringify({ messages: talk(n) }) }).then((r) => r.text());
  await ask(5);
  for (let i = 0; i < 3; i++) { broken = false; await ask(5); broken = true; await expect(ask(5)).rejects.toThrow(); }
  expect(t.off).toBe(true);
  t.sure();
  broken = false;
  got.length = 0;
  await ask(5);
  expect([t.off, got.map((g) => g.thread)]).toEqual([false, [true]]);
});
