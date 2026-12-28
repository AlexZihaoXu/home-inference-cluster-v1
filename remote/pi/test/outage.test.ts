import { afterAll, beforeEach, expect, mock, test } from "bun:test";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { away } from "../hic-core/src/look.ts";
import { ASKS_AGAIN, gaveUp, Outage, patient, type Away, type OutageOptions, type Run } from "../hic-core/src/outage.ts";
import { installed, Whole } from "./whole.ts";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
type Json = Record<string, any>;
const GONE = gaveUp("unreachable");

// ---- a server that comes and goes ----

let server: ReturnType<typeof Bun.serve> | undefined, port = 0, looks = 0, asked = 0;
/** What it does with a request for an answer; one for each, the last one stays. */
let acts: ((signal: AbortSignal) => Response | Promise<Response>)[] = [];
let health: () => Response = () => Response.json({ status: "up" });
/** What it says of the model, and what it was asked with. */
let model: () => Response = () => Response.json({ available: true }), askedWith: (string | null)[] = [];
const event = (o: Json) => `data: ${JSON.stringify(o)}\n\n`, text = (t: string) => event({ choices: [{ delta: { content: t } }] }), DONE = "data: [DONE]\n\n";
const sse = (...parts: string[]) => new Response(parts.join(""), { headers: { "content-type": "text/event-stream; charset=utf-8" } });
const whole = () => sse(text("All "), text("of it"), DONE);
const refused = (status: number, code?: string) => () => (code ? Response.json({ error: { message: "no", type: "x", code } }, { status }) : new Response("<html>nobody here</html>", { status }));
/** Some of it, and then the socket is gone, as with kill -9. */
const cut = (...parts: string[]) => () => new Response(new ReadableStream({ async start(c) { for (const p of parts) { c.enqueue(new TextEncoder().encode(p)); await sleep(5); } await sleep(10); down(); try { c.close(); } catch { /* gone */ } } }), { headers: { "content-type": "text/event-stream" } });
function up(): void {
  server = Bun.serve({ port, fetch: (req) => {
    if (new URL(req.url).pathname === "/healthz") { looks++; return health(); }
    if (req.method === "GET") { askedWith.push(`${new URL(req.url).pathname} ${req.headers.get("authorization")}`); return model(); }
    const act = acts[Math.min(asked++, acts.length - 1)]!;
    return act(req.signal);
  } });
  port = server.port!;
}
const down = () => { void server?.stop(true); server = undefined; };
afterAll(down);

// ---- a pi that asks it ----

/** What pi's own code does with an answer, as far as this needs it: events with the message so far, and errors as the last event. */
const run: Run = (_model, _context, options) => (async function* () {
  const m: Json = { role: "assistant", content: [], stopReason: "pending", timestamp: Date.now() };
  yield { type: "start", partial: m };
  try {
    const r = await options!.fetch!(`http://127.0.0.1:${port}/v1/chat/completions`, { method: "POST", headers: { Authorization: "Bearer k" }, body: "{}", ...(options?.signal ? { signal: options.signal } : {}) });
    if (!r.ok) throw new Error(`${r.status} ${(await r.text()).slice(0, 100)}`);
    let rest = "", step = false, end = false;
    for await (const b of r.body!) {
      rest += Buffer.from(b).toString();
      const lines = rest.split("\n\n");
      rest = lines.pop()!;
      for (const l of lines) {
        const d = l.slice(6);
        if (d === "[DONE]") { end = true; continue; }
        const e = JSON.parse(d) as Json;
        if (e.error) throw new Error(e.error.message);
        const { content, tool } = e.choices[0].delta;
        if (tool) { m.content.push({ type: "toolCall", id: tool, name: "bash", arguments: {} }); step = true; yield { type: "toolcall_start", contentIndex: m.content.length - 1, partial: m }; continue; }
        if (!step && m.content.length === 0) { m.content.push({ type: "text", text: "" }); yield { type: "text_start", contentIndex: 0, partial: m }; }
        m.content[0].text += content;
        yield { type: "text_delta", contentIndex: 0, delta: content, partial: m };
      }
    }
    if (!end) throw new Error("Stream ended without finish_reason");
    m.stopReason = "stop";
    yield { type: "done", reason: "stop", message: m };
  } catch (e) {
    m.stopReason = options?.signal?.aborted ? "aborted" : "error";
    m.errorMessage = (e as Error).message;
    yield { type: "error", reason: m.stopReason, error: m };
  }
})();

let said: Away[] = [], late: Away[] = [], outage: Outage, sure = 0;
const fresh = (o: Partial<OutageOptions> = {}) => (outage = new Outage({ address: `http://127.0.0.1:${port}`, changed: (a) => said.push({ ...a }), late: (a) => late.push(a), limited: () => true, pauses: [20, 30], every: 30, slow: 40, ...o }));
/** What pi hears of one request, until it's over. */
async function ask(signal?: AbortSignal, r: Run = run): Promise<{ events: Json[]; last: Json }> {
  const events: Json[] = [];
  let over!: () => void;
  const done = new Promise<void>((x) => { over = x; });
  patient(r, { outage, out: () => ({ push: (e) => { events.push({ ...(e as Json), at: Date.now() }); }, end: () => over() }), over: (f) => f, back: () => { sure++; } })({ id: "some/model" } as never, {} as never, signal ? { signal } : {});
  await done;
  return { events, last: events.at(-1)! };
}
const states = () => said.map((a) => `${a.why} ${a.state}`);
beforeEach(() => { outage?.close(); down(); up(); looks = asked = sure = 0; acts = [whole]; health = () => Response.json({ status: "up" }); said = []; late = []; askedWith = []; model = () => Response.json({ available: true }); fresh(); });

test("while HIC is there nothing is asked, said or waited for", async () => {
  const { events, last } = await ask();
  expect(events.map((e) => e.type)).toEqual(["start", "text_start", "text_delta", "text_delta", "done"]);
  expect([last.message.content[0].text, asked, looks, said.length]).toEqual(["All of it", 1, 0, 0]);
});

test("HIC says that it restarts: pi waits, asks again, and all of it is one answer without an error", async () => {
  health = () => Response.json({ status: "restarting" }, { status: 503 });
  acts = [refused(503, "server_restarting"), whole];
  setTimeout(() => { health = () => Response.json({ status: "up" }); }, 90);
  const { events, last } = await ask();
  expect(events.map((e) => e.type)).toEqual(["start", "text_start", "text_delta", "text_delta", "done"]);
  expect(last.message.timestamp).toBe(events[0]!.partial.timestamp);
  expect([asked, sure, states()]).toEqual([2, 1, ["restarting waiting", "restarting back"]]);
  expect(said[1]!.since).toBe(said[0]!.since);
  expect(said[1]!.ms).toBeGreaterThan(80);
});

test("it's gone without a word: the same, and what was written of the answer is written anew", async () => {
  acts = [cut(text("Half ")), whole];
  setTimeout(up, 120);
  const { events, last } = await ask();
  expect(events.map((e) => e.type)).toEqual(["start", "text_start", "text_delta", "text_start", "text_delta", "text_delta", "done"]);
  expect([last.message.content[0].text, last.message.timestamp === events[0]!.partial.timestamp, asked]).toEqual(["All of it", true, 2]);
  expect(states()).toEqual(["unreachable waiting", "unreachable back"]);
});

test("nobody answers at first, or only the proxy before it", async () => {
  down();
  setTimeout(up, 100);
  expect((await ask()).last.type).toBe("done");
  expect(states()).toEqual(["unreachable waiting", "unreachable back"]);
  said = []; asked = 0; acts = [refused(502), whole];
  health = refused(502);
  setTimeout(() => { health = () => Response.json({ status: "up" }); }, 60);
  expect((await ask()).last.type).toBe("done");
  expect([asked, ...states()]).toEqual([2, "unreachable waiting", "unreachable back"]);
});

test("while it leaves, an answer ends with its word for it", async () => {
  health = () => Response.json({ status: "restarting" }, { status: 503 });
  acts = [() => sse(text("Half"), event({ error: { message: "The server is restarting.", code: "server_restarting" } })), whole];
  setTimeout(() => { health = () => Response.json({ status: "up" }); }, 60);
  expect((await ask()).last.message.content[0].text).toBe("All of it");
  expect(states()).toEqual(["restarting waiting", "restarting back"]);
});

test("a step had begun to be written: pi has shown it, so that answer ends, and pi asks again itself", async () => {
  acts = [cut(text("I'll look."), event({ choices: [{ delta: { tool: "c1" } }] }))];
  let backAt = 0;
  setTimeout(() => { up(); backAt = Date.now(); }, 120);
  const { last } = await ask();
  expect([last.type, last.error.stopReason, last.error.errorMessage, asked]).toEqual(["error", "error", ASKS_AGAIN, 1]);
  expect(last.at).toBeGreaterThanOrEqual(backAt);
  expect(states()).toEqual(["unreachable waiting", "unreachable back"]);
});

test("only this connection was lost: asked again without a word, but not for ever", async () => {
  const lost = () => sse(text("Half "));
  acts = [lost, whole];
  expect((await ask()).last.type).toBe("done");
  expect([asked, looks, said.length, sure]).toEqual([2, 1, 0, 0]);
  asked = 0; acts = [lost];
  const { last } = await ask();
  expect([asked, last.type, last.error.errorMessage]).toEqual([3, "error", "Stream ended without finish_reason"]);
});

test("all other errors stay as they are, at once", async () => {
  for (const [status, code] of [[400, "context_length_exceeded"], [401, undefined], [404, undefined], [429, "limit"], [500, undefined], [502, "engine_error"], [503, "busy"], [504, "timeout"]] as const) {
    asked = 0; acts = [refused(status, code)];
    const { last } = await ask();
    expect([status, last.type, last.error.errorMessage.slice(0, 3), asked]).toEqual([status, "error", String(status), 1]);
  }
  acts = [() => sse(text("Half"), event({ error: { message: "The engine stopped", code: "engine_error" } }))];
  expect((await ask()).last.error.errorMessage).toBe("The engine stopped");
  expect([looks, said.length]).toEqual([0, 0]);
});

test("Stop ends the wait at once", async () => {
  down();
  const stop = new AbortController(), t = Date.now();
  setTimeout(() => stop.abort(), 80);
  const { last } = await ask(stop.signal);
  expect(Date.now() - t).toBeLessThan(200);
  expect([last.type, last.reason, last.error.stopReason]).toEqual(["error", "aborted", "aborted"]);
  expect(states()).toEqual(["unreachable waiting", "unreachable left"]);
  // Nobody looks any more.
  up();
  await sleep(100);
  expect(looks).toBe(0);
});

test("several at once: one line, one that looks, and stopping one leaves the others waiting", async () => {
  down();
  fresh({ pauses: [], every: 50 });
  const stop = new AbortController(), all = [ask(), ask(), ask(stop.signal), ask()];
  setTimeout(() => stop.abort(), 40);
  setTimeout(() => { health = () => Response.json({ status: "restarting" }, { status: 503 }); up(); }, 60);
  setTimeout(() => { health = () => Response.json({ status: "up" }); }, 230);
  const r = await Promise.all(all);
  expect(r.map((x) => x.last.type)).toEqual(["done", "done", "error", "done"]);
  expect(looks).toBeLessThan(8);
  // It learned meanwhile that it's a restart.
  expect(states()).toEqual(["unreachable waiting", "restarting waiting", "restarting back"]);
});

test("too long: pi stops waiting and says so, and hears of it when HIC is back", async () => {
  down();
  fresh({ most: 90, same: 60 });
  const { last } = await ask();
  expect([last.type, last.error.stopReason, last.error.errorMessage]).toEqual(["error", "error", GONE]);
  expect(states()).toEqual(["unreachable waiting", "unreachable over"]);
  // One that asks right after it doesn't wait so long once more.
  const t = Date.now();
  expect((await ask()).last.error.errorMessage).toBe(GONE);
  expect(Date.now() - t).toBeLessThan(40);
  // Later it does, and it's still the same time that HIC was away.
  await sleep(80);
  expect((await ask()).last.error.errorMessage).toBe(GONE);
  expect(states()).toEqual(["unreachable waiting", "unreachable over", "unreachable waiting", "unreachable over"]);
  up();
  await sleep(120);
  expect([late.length, late[0]!.state, new Set(said.map((a) => a.since)).size]).toEqual([1, "back", 1]);
  expect((await ask()).last.type).toBe("done");
});

test("with somebody there pi waits for as long as it takes, and hears of it when it was long", async () => {
  down();
  fresh({ most: 60, limited: () => false });
  const one = ask(), two = ask();
  await sleep(300);
  expect([states(), late.length]).toEqual([["unreachable waiting"], 0]);
  up();
  expect([(await one).last.type, (await two).last.type, late.length, states().at(-1)]).toEqual(["done", "done", 1, "unreachable back"]);
});

test("only the model is offline: the same, and HIC is asked for that model with the same key", async () => {
  fresh({ most: 60, limited: () => false });
  model = () => Response.json({ available: false });
  acts = [() => sse(text("Half "), event({ error: { message: "The answer broke off", code: "cut_off" } })), refused(503, "model_unavailable"), whole];
  const one = ask();
  await sleep(150);
  // One that comes later isn't even sent.
  acts = [whole]; asked = 0;
  const two = ask();
  await sleep(100);
  expect([states(), asked, looks]).toEqual([["offline waiting"], 0, 0]);
  model = refused(503, "model_loading");
  await sleep(60);
  model = () => Response.json({ available: true });
  const r = await Promise.all([one, two]);
  expect(r.map((x) => x.last.message?.content[0].text)).toEqual(["All of it", "All of it"]);
  expect([states(), late.length]).toEqual([["offline waiting", "offline back"], 1]);
  expect(new Set(askedWith)).toEqual(new Set(["/v1/models/some%2Fmodel Bearer k"]));
});

test("another model isn't held up, and one that comes and goes is one line", async () => {
  model = () => Response.json({ available: false });
  acts = [refused(503, "model_unavailable"), whole];
  const one = ask();
  await sleep(60);
  expect([outage.away, outage.of("some/model").away, outage.of("other").away]).toEqual([false, true, false]);
  acts = [refused(503, "model_unavailable"), refused(503, "model_unavailable"), whole]; asked = 0;
  model = () => Response.json({ available: true });
  expect((await one).last.type).toBe("done");
  expect([asked, new Set(said.map((a) => a.since)).size]).toEqual([3, 1]);
});

test("the model was removed or the key doesn't work any more: the request itself says so", async () => {
  model = refused(404, "model_not_found");
  acts = [refused(503, "model_unavailable"), refused(404, "model_not_found")];
  expect((await ask()).last.error.errorMessage).toStartWith("404");
});

test("the link says goodbye: the next request waits before it's sent, and goes on once the link is back", async () => {
  fresh({ pauses: [5000] });
  outage.goodbye();
  await sleep(30);
  // Nobody waited yet, so there's nothing to say.
  expect(said).toEqual([]);
  const t = Date.now(), one = ask();
  await sleep(60);
  expect([asked, states()]).toEqual([0, ["restarting waiting"]]);
  outage.linked();
  expect((await one).last.type).toBe("done");
  expect(Date.now() - t).toBeLessThan(300);
  expect([asked, said.at(-1)!.state]).toEqual([1, "back"]);
  said = [];
  await ask();
  expect([asked, said.length]).toEqual([2, 0]);
});

test("the goodbye comes while pi waits already", async () => {
  down();
  const one = ask();
  await sleep(40);
  outage.goodbye();
  up();
  await one;
  expect(states()).toEqual(["unreachable waiting", "restarting waiting", "restarting back"]);
});

test("the session is over: nobody waits any more", async () => {
  down();
  const one = ask();
  await sleep(40);
  outage.close();
  expect((await one).last.reason).toBe("aborted");
  expect(states()).toEqual(["unreachable waiting", "unreachable left"]);
});

test("a hotel's network isn't HIC, and something that is wrong with us is said", async () => {
  down();
  health = () => new Response("<html>Log in</html>");
  setTimeout(up, 30);
  setTimeout(() => { health = () => Response.json({ status: "up" }); }, 150);
  const t = Date.now();
  await ask();
  expect(Date.now() - t).toBeGreaterThan(140);
  const { last } = await ask(undefined, () => { throw new Error("odd"); });
  expect([last.type, last.error.errorMessage]).toEqual(["error", "odd"]);
});

test("the words", () => {
  const w = (why: Away["why"], state: Away["state"], ms?: number) => away({ why, state, ...(ms === undefined ? {} : { ms }) });
  expect([w("restarting", "waiting"), w("unreachable", "waiting"), w("restarting", "back", 14_200), w("unreachable", "back", 100), w("unreachable", "over"), w("restarting", "left")])
    .toEqual(["HIC is restarting, waiting…", "HIC can't be reached, waiting…", "HIC was back after 14 s", "HIC was back after 1 s", "HIC can't be reached", "HIC was restarting"]);
  expect([w("offline", "waiting"), w("offline", "back", 2_160_000), w("offline", "over"), w("offline", "left"), gaveUp("offline")])
    .toEqual(["The model is offline, waiting…", "The model was back after 36 min", "The model is offline", "The model was offline", "The model was offline for 10 minutes, so pi stopped waiting."]);
  // pi asks again after the first and not after the second (its utils/retry.js).
  const again = /connection.?lost|retry your request|server.?error|50[234]|52[0-9]|timed? ?out|terminated|fetch failed|overloaded/i;
  expect([again.test(ASKS_AGAIN), again.test(GONE)]).toEqual([true, false]);
});

// ---- in the packages as pi loads them ----

mock.module("@earendil-works/pi-ai/compat", () => ({
  createProvider: (p: Json) => p, openAICompletionsApi: () => ({ stream: run, streamSimple: run }),
  createAssistantMessageEventStream: () => { const all: Json[] = []; let over!: () => void; const done = new Promise<void>((r) => { over = r; }); return { all, done, push: (e: Json) => { all.push(e); }, end: () => over() }; },
}));
async function pi(mode: string, branch: Json[] = [], names = ["hic-core"], change = (t: string) => t): Promise<Whole> {
  const dir = installed(names), file = join(dir, "hic-core/src/outage.ts");
  writeFileSync(file, change(readFileSync(file, "utf8")));
  writeFileSync(join(dir, "hic-core/hic.json"), JSON.stringify({ provider: "chat.example.com", address: `http://127.0.0.1:${port}` }));
  const w = await new Whole(mode, branch).packages(dir, names);
  await w.begin();
  return w;
}
const request = async (w: Whole): Promise<Json> => { const s = w.provider!.api["openai-completions"].streamSimple({}, {}, {}); await s.done; return s.all.at(-1); };
const marks = (w: Whole) => w.entries.filter((e) => e.data?.what === "away").map((e) => e.data.away.state);
const drawn = (w: Whole, e: Json): string | undefined => { const c = w.drawEntry(e, {}, { fg: (_: string, t: string) => t, bg: (_: string, t: string) => t, bold: (t: string) => t }); return c?.render(80).join("").trim(); };

test("in pi: one line, that changes, and nothing for the model", async () => {
  const w = await pi("tui");
  acts = [refused(503, "server_restarting"), whole];
  health = () => Response.json({ status: "restarting" }, { status: 503 });
  const one = request(w);
  await sleep(150);
  expect([marks(w), drawn(w, w.entries[0]!)]).toEqual([["waiting"], "HIC is restarting, waiting…"]);
  expect(w.status.has("hic-away")).toBe(true);
  health = () => Response.json({ status: "up" });
  expect((await one).type).toBe("done");
  expect([marks(w), drawn(w, w.entries[0]!), drawn(w, w.entries[1]!)]).toEqual([["waiting", "back"], "HIC was back after 1 s", undefined]);
  expect(w.entries.every((e) => e.type === "custom")).toBe(true);
  expect([w.sent, w.wrong]).toEqual([[], []]);
  // The session is opened again: it's still said.
  const again = await pi("tui", w.entries);
  expect(drawn(again, w.entries[0]!)).toBe("HIC was back after 1 s");
  expect(again.entries).toEqual([]);
  await again.close();
  await w.close();
});

test("in pi: it ended in the middle of a wait, and the line doesn't wait for ever", async () => {
  const e = { type: "custom", customType: "hic", data: { from: "hic", what: "away", away: { since: 5, why: "unreachable", state: "waiting" } } }, w = await pi("tui", [e]);
  expect([marks(w), drawn(w, e)]).toEqual([["left"], "HIC couldn't be reached"]);
  await w.close();
});

test("in pi without a terminal: it's said where such things are said", async () => {
  const rpc = await pi("rpc");
  acts = [refused(503, "server_restarting"), whole];
  expect((await request(rpc)).type).toBe("done");
  expect(rpc.notes).toEqual(["HIC is restarting, waiting…", "HIC was back after 1 s"]);
  await rpc.close();
  const lines: string[] = [], write = process.stderr.write;
  const print = await pi("print");
  asked = 0;
  process.stderr.write = ((t: string) => { lines.push(t); return true; }) as never;
  try { expect((await request(print)).type).toBe("done"); } finally { process.stderr.write = write; }
  expect([lines.join(""), print.entries]).toEqual(["HIC is restarting, waiting…\nHIC was back after 1 s\n", []]);
  await print.close();
});

test("in pi: it was long, and pi goes on: a notification, if that package is there", async () => {
  const w = await pi("rpc", [], ["hic-core", "hic-notify"], (t) => t.replace("const MOST = 600_000", "const MOST = 1").replace("const SLOW = 30_000", "const SLOW = 100"));
  w.ctx.modelRegistry.getProvider = () => ({ baseUrl: `http://127.0.0.1:${port}/v1` });
  down();
  const one = request(w);
  await sleep(1300);
  const told: Json[] = [];
  server = Bun.serve({ port, fetch: async (req) => {
    const { pathname } = new URL(req.url);
    if (pathname === "/healthz") return Response.json({ status: "up" });
    if (pathname.endsWith("/chat/completions")) return whole();
    if (req.method === "POST") told.push({ pathname, ...((await req.json()) as Json) });
    return Response.json({ sent: true, devices: 1 });
  } });
  expect((await one).type).toBe("done");
  for (const end = Date.now() + 3000; !told.length && Date.now() < end; await sleep(20));
  expect(told).toMatchObject([{ pathname: "/v1/notifications", message: expect.stringMatching(/^HIC is back after \d s, and pi goes on/), session: { id: "s1" } }]);
  expect(marks(w)).toEqual(["waiting", "back"]);
  await w.close();
});

test("in pi with -p: nobody is there, so it ends after a while", async () => {
  const w = await pi("print", [], ["hic-core"], (t) => t.replace("const MOST = 600_000", "const MOST = 1")), write = process.stderr.write;
  down();
  process.stderr.write = (() => true) as never;
  try { expect((await request(w)).error.errorMessage).toBe(GONE); } finally { process.stderr.write = write; }
  await w.close();
});
