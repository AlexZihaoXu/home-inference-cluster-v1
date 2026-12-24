// Reading aloud: the route and the client for the container that has the voice (web/voice), against a stand-in. The container has
// tests of its own (web/voice/test).

import { afterEach, beforeEach, describe, expect, type Mock, spyOn, test } from "bun:test";
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createApp } from "../src/app.ts";
import { parseConfig } from "../src/config.ts";
import { MOST, Voice, VOICES } from "../src/read-aloud/voice.ts";
import { fetchAs } from "./helpers.ts";

const SECRET = "zanzibar-lighthouse";
const open: Array<() => void | Promise<void>> = [];
let logs: Array<Mock<(...a: any[]) => void>> = [];
beforeEach(() => void (logs = (["log", "warn", "error", "info"] as const).map((k) => spyOn(console, k).mockImplementation(() => {}))));
afterEach(async () => {
  for (const f of open.splice(0).reverse()) await f();
  logs.forEach((l) => l.mockRestore());
});
const said = () => logs.flatMap((l) => l.mock.calls.map((c) => c.join(" "))).join("\n");
const until = async (what: () => unknown) => {
  for (const end = Date.now() + 3000; Date.now() < end; await Bun.sleep(5)) if (what()) return;
  throw new Error("timed out");
};

type Job = { text: string; voice: string };
/** A container that does what `reply` says. */
function container(reply: (job: Job, req: Request) => Response | Promise<Response>) {
  const jobs: Job[] = [];
  const s = Bun.serve({
    hostname: "127.0.0.1", port: 0,
    async fetch(req) {
      if (new URL(req.url).pathname === "/health") return Response.json({ ready: true });
      const job = (await req.json()) as Job;
      jobs.push(job);
      return reply(job, req);
    },
  });
  open.push(() => s.stop(true));
  return { url: `http://127.0.0.1:${s.port}`, jobs, stop: () => s.stop(true) };
}
const samples = () => new Response(new Uint8Array([1, 0, 255, 127]));

function site(voice?: Voice) {
  const dir = mkdtempSync(join(tmpdir(), "web-voice-"));
  const app = createApp(parseConfig({ data_dir: dir, ui_dir: dir, web_tools: "off", allowed_hosts: ["hic.test"] }, () => ""), { voice });
  const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: (r, s) => app.fetch(r, s) });
  open.push(async () => {
    server.stop(true);
    await app.shutdown();
    rmSync(dir, { recursive: true, force: true });
  });
  const base = `http://127.0.0.1:${server.port}`;
  const person = (name: string) => {
    const f = fetchAs(app, name);
    const ask = (body: unknown, headers: Record<string, string> = {}, signal?: AbortSignal) =>
      f(`${base}/api/read-aloud`, { method: "POST", headers: { host: "hic.test", "content-type": "application/json", ...headers }, body: JSON.stringify(body), signal });
    return { ask, voices: async () => ((await (await f(`${base}/api/bootstrap`, { headers: { host: "hic.test" } })).json()) as { voices: unknown[] }).voices };
  };
  return { dir, base, person };
}
const job = (text = "Hello.") => ({ text, voice: "af_heart" });
const message = async (r: Response) => ((await r.json()) as { error: { message: string } }).error.message;

describe("reading aloud", () => {
  test("text goes in, samples come out, and nobody keeps them", async () => {
    const c = container(samples);
    const s = site(new Voice(c.url));
    const r = await s.person("Ada").ask(job(`The ${SECRET} is lit.`));
    expect(r.status).toBe(200);
    expect(r.headers.get("cache-control")).toBe("no-store");
    expect([...new Uint8Array(await r.arrayBuffer())]).toEqual([1, 0, 255, 127]);
    expect(c.jobs).toEqual([{ text: `The ${SECRET} is lit.`, voice: "af_heart" }]);
    // Not in the log, the database or anywhere else in the data.
    expect(said()).not.toContain(SECRET);
    for (const f of readdirSync(s.dir, { recursive: true }) as string[]) if (statSync(join(s.dir, f)).isFile()) expect(readFileSync(join(s.dir, f)).includes(SECRET), f).toBe(false);
  });
  test("only signed in, only from our own page, only what it takes", async () => {
    const c = container(samples);
    const s = site(new Voice(c.url));
    const post = (headers: Record<string, string>) => fetch(`${s.base}/api/read-aloud`, { method: "POST", headers: { host: "hic.test", "content-type": "application/json", ...headers }, body: JSON.stringify(job()) });
    expect((await post({})).status).toBe(401);
    const ada = s.person("Ada");
    expect((await ada.ask(job(), { origin: "https://elsewhere.example" })).status).toBe(403);
    for (const [body, status] of [[{ voice: "af_heart" }, 400], [job("  "), 400], [{ text: 5, voice: "af_heart" }, 400], [{ text: "Hi.", voice: "../x" }, 400], [{ text: "Hi." }, 400], [job("a".repeat(MOST + 1)), 413]] as const) expect((await ada.ask(body)).status, JSON.stringify(body).slice(0, 40)).toBe(status);
    expect(c.jobs).toEqual([]);
    expect((await ada.ask(job("a".repeat(MOST)))).status).toBe(200);
  });
  test("nothing to say: no samples, and no error", async () => {
    const r = await site(new Voice(container(() => new Response(null, { status: 204 })).url)).person("Ada").ask(job("…"));
    expect([r.status, (await r.arrayBuffer()).byteLength]).toEqual([200, 0]);
  });
  test("the page knows the voices while the container is there", async () => {
    const c = container(samples);
    const voice = new Voice(c.url, { keepMs: 0 });
    const ada = site(voice).person("Ada");
    expect(await ada.voices()).toEqual([...VOICES]);
    c.stop();
    expect(await ada.voices()).toEqual([]);
    const r = await ada.ask(job(`The ${SECRET}.`));
    expect([r.status, await message(r)]).toEqual([503, "Reading aloud isn't available right now. Try again in a moment."]);
    expect(said()).toContain("voice:");
    expect(said()).not.toContain(SECRET);
    // One that was never set up.
    const without = site().person("Ada");
    expect(await without.voices()).toEqual([]);
    expect((await without.ask(job())).status).toBe(503);
  });
  test("a container that is gone without a word is noticed soon", async () => {
    let there = true;
    const s = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: (r) => (new URL(r.url).pathname === "/health" && there ? Response.json({ ready: true }) : new Promise<Response>(() => {})) });
    open.push(() => s.stop(true));
    const ada = site(new Voice(`http://127.0.0.1:${s.port}`, { healthMs: 50, lookMs: 50 })).person("Ada");
    const asked = ada.ask(job());
    expect(await Promise.race([asked, Bun.sleep(400)])).toBeUndefined(); // it's there, and at work
    there = false;
    expect((await asked).status).toBe(503);
  });
  test("a page that goes away ends it in the container too, and the next one begins", async () => {
    let ended = 0;
    const c = container((j, req) => (j.text === "Long." ? new Promise((done) => req.signal.addEventListener("abort", () => (ended++, done(samples())))) : samples()));
    const ada = site(new Voice(c.url)).person("Ada");
    const leaves = new AbortController();
    const gone = ada.ask(job("Long."), {}, leaves.signal).catch(() => "gone");
    await until(() => c.jobs.length === 1);
    leaves.abort();
    expect(await gone).toBe("gone");
    await until(() => ended === 1);
    expect((await ada.ask(job("Next."))).status).toBe(200);
    expect(said()).not.toContain("voice:");
  });
  test("one at a time, in turns: many requests of one person don't hold up another", async () => {
    let now = 0, most = 0;
    const c = container(async () => {
      most = Math.max(most, ++now);
      await Bun.sleep(30);
      now--;
      return samples();
    });
    const s = site(new Voice(c.url));
    const [ada, bo] = [s.person("Ada"), s.person("Bo")];
    const a = [ada.ask(job("a1")), ada.ask(job("a2")), ada.ask(job("a3")), ada.ask(job("a4"))].map((p) => p.then((r) => r.status));
    await until(() => c.jobs.length === 1);
    const b = bo.ask(job("b1")).then((r) => r.status);
    // One is read, two wait, and that's all for one person.
    expect((await Promise.all(a)).sort()).toEqual([200, 200, 200, 503]);
    expect(await b).toBe(200);
    expect(most).toBe(1);
  });
  test("those who wait too long are told so, and one who leaves the queue is forgotten", async () => {
    let go = () => {};
    const c = container(() => new Promise((done) => (go = () => done(samples()))));
    const s = site(new Voice(c.url, { waitMs: 60 }));
    const first = s.person("Ada").ask(job("first"));
    await until(() => c.jobs.length === 1);
    const leaves = new AbortController();
    const left = s.person("Cy").ask(job("left"), {}, leaves.signal).catch(() => "gone");
    const late = await s.person("Bo").ask(job("late"));
    leaves.abort();
    expect([late.status, await message(late)]).toEqual([503, "Several people are listening right now. Try again in a moment."]);
    go();
    expect((await first).status).toBe(200);
    await left;
    expect(c.jobs.map((j) => j.text)).toEqual(["first"]);
  });
  test("whatever a container sends that has been taken over: samples of a certain size, or an error in our words", async () => {
    const page = (reply: () => Response, times = {}) => site(new Voice(container(reply).url, times)).person("Ada").ask(job());
    const odd = await page(() => new Response(new Uint8Array([1, 2, 3]), { headers: { "content-type": "text/html", "set-cookie": "a=b" } }));
    expect([odd.status, odd.headers.get("content-type"), odd.headers.get("set-cookie"), (await odd.arrayBuffer()).byteLength]).toEqual([200, "application/octet-stream", null, 2]);
    expect((await page(() => new Response(new Uint8Array(6_000_000)))).status).toBe(503);
    const failed = await page(() => new Response("<b>my own words</b>", { status: 500 }));
    expect(await failed.text()).not.toContain("own words");
    expect((await page(() => Response.redirect("http://127.0.0.1:1/"))).status).toBe(503);
    const slow = await page(() => new Response(new ReadableStream({ start() {} })), { readMs: 50 });
    expect(slow.status).toBe(503);
    expect((await page(() => new Response(null, { status: 413 }))).status).toBe(413);
  });
});
