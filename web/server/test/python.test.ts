// The client for the container that runs Python (web/python), against a stand-in: what it makes of good answers, and of
// everything a runner could send that has been taken over. The runner has tests of its own (web/python/test).

import { afterEach, describe, expect, test } from "bun:test";
import { parseConfig } from "../src/config.ts";
import { type Ended, MAX_CODE, MAX_FILE_BYTES, Python, type PythonFailed, type PythonFile, type Stage } from "../src/python/client.ts";

type Job = { code: string; files: Array<{ name: string; size: number; text: boolean; bytes: Uint8Array }> };
type Reply = (job: Job, say: (frame: unknown) => void, req: Request) => Promise<void> | void;

const open: Array<ReturnType<typeof Bun.serve>> = [];
afterEach(() => {
  for (const s of open.splice(0)) s.stop(true);
});
/** A runner that does what `reply` says. */
function runner(reply: Reply, times = {}): Python {
  const s = Bun.serve({
    hostname: "127.0.0.1", port: 0, idleTimeout: 0,
    async fetch(req) {
      if (new URL(req.url).pathname === "/health") return Response.json({ ready: true, running: 0 });
      const body = new Uint8Array(await req.arrayBuffer());
      const nl = body.indexOf(10);
      const job = JSON.parse(new TextDecoder().decode(body.subarray(0, nl))) as Job;
      let at = nl + 1;
      for (const f of job.files) f.bytes = body.subarray(at, at += f.size);
      return new Response(new ReadableStream({
        async start(to) {
          const say = (f: unknown) => to.enqueue(new TextEncoder().encode(typeof f === "string" ? f : `${JSON.stringify(f)}\n`));
          await reply(job, say, req);
          try { to.close(); } catch { /* the client has gone */ }
        },
      }));
    },
  });
  open.push(s);
  return new Python(`http://127.0.0.1:${s.port}`, times);
}
const start = (say: (f: unknown) => void) => (say({ k: "stage", s: "starting" }), say({ k: "stage", s: "running" }));
const end = (say: (f: unknown) => void, why = "done", more = {}) => say({ k: "end", why, ms: 1, chars: 0, lines: 0, ...more });
const failure = (p: Promise<unknown>) => p.then(() => { throw new Error("it ran"); }, (e: PythonFailed) => ({ reason: e.reason, message: e.message }));
function png(w = 10, h = 10, size = 60): Uint8Array {
  const b = new Uint8Array(size);
  b.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52]);
  new DataView(b.buffer).setUint32(16, w);
  new DataView(b.buffer).setUint32(20, h);
  return b;
}
const base64 = (b: Uint8Array) => Buffer.from(b).toString("base64");

describe("a run", () => {
  test("code and files go in; output, value, pictures and the stages come back", async () => {
    let job: Job | undefined;
    const p = runner((j, say) => {
      job = j;
      start(say);
      say({ k: "out", s: "a\n" });
      say({ k: "err", s: "b\n" });
      say({ k: "value", s: "3" });
      say({ k: "picture", s: base64(png()) });
      end(say, "done", { chars: 4, lines: 2 });
    });
    const stages: Array<[Stage, Ended?]> = [];
    const files: PythonFile[] = [{ name: "ä.csv", content: "x\n1é" }, { name: "b", content: new Uint8Array([0, 10, 255]) }];
    const r = await p.run("u1", "print('a')", files, { onStage: (...s) => stages.push(s) });
    expect({ ...r, pictures: r.pictures.length }).toEqual({ ended: "done", output: "a\nb\n", value: "3", pictures: 1, ms: 1, notes: [] });
    expect(stages).toEqual([["starting"], ["running"], ["done", "done"]]);
    expect(job!.code).toBe("print('a')");
    expect(job!.files.map((f) => [f.name, f.text, f.text ? new TextDecoder().decode(f.bytes) : [...f.bytes]])).toEqual([["ä.csv", true, "x\n1é"], ["b", false, [0, 10, 255]]]);
    expect(await p.ready()).toBe(true);
  });
  test("an error of the code is a result, and the run is done", async () => {
    const stages: unknown[] = [];
    const r = await runner((_, say) => (start(say), say({ k: "error", s: "ZeroDivisionError: x" }), end(say, "error"))).run("u", "1/0", [], { onStage: (...s) => stages.push(s) });
    expect([r.ended, r.error, r.notes]).toEqual(["error", "ZeroDivisionError: x", []]);
    expect(stages.at(-1)).toEqual(["done", "error"]);
  });
  for (const [why, said] of [["time", /30 s/], ["memory", /512 MB/], ["output", /printed far too much/], ["broken", /broke down/]] as const) {
    test(`ended for ${why}: what was printed, and why, in words`, async () => {
      const stages: unknown[] = [];
      const r = await runner((_, say) => (start(say), say({ k: "out", s: "so far" }), end(say, why))).run("u", "x", [], { onStage: (...s) => stages.push(s) });
      expect([r.ended, r.output]).toEqual([why, "so far"]);
      expect(r.notes.join()).toMatch(said);
      expect(stages.at(-1)).toEqual(["stopped", why]);
    });
  }
});

describe("a runner that isn't trusted", () => {
  test("lines that aren't what they should be are dropped", async () => {
    const r = await runner((_, say) => {
      start(say);
      for (const f of ["not json\n", "\n", "null\n", "[1]\n", "7\n", { k: "out", s: { a: 1 } }, { k: "out" }, { k: "nonsense", s: "x" }, { s: "x" }, { k: "__proto__", s: "x" }, { k: "left", n: -5 }, { k: "left", n: "many" }]) say(f);
      say({ k: "out", s: "good" });
      say({ k: "end", why: "<b>", ms: "x", chars: 1e99, lines: null });
    }).run("u", "x");
    expect([r.ended, r.output, r.pictures, typeof r.ms, r.notes.length]).toEqual(["broken", "good", [], "number", 1]);
  });
  test("pictures: PNG of a sensible size, at most four", async () => {
    const bad = [new TextEncoder().encode("<svg onload=alert(1)>".repeat(4)), png(100_000, 10), png(0, 10), png(10, 10, 24), new Uint8Array([0xff, 0xd8, 0xff, ...new Uint8Array(60)]), png(10, 10, 4 * 1024 * 1024 + 10)];
    const some = await runner((_, say) => {
      start(say);
      for (const b of bad) say({ k: "picture", s: base64(b) });
      say({ k: "picture", s: "%%%" });
      say({ k: "picture", s: base64(png()) });
      end(say);
    }).run("u", "x");
    expect([some.pictures.length, some.notes]).toEqual([1, ["7 pictures were left out: a run gives at most 4, each up to 4 MB."]]);
    const many = await runner((_, say) => {
      start(say);
      for (let i = 0; i < 6; i++) say({ k: "picture", s: base64(png()) });
      end(say);
    }).run("u", "x");
    expect([many.pictures.length, many.notes.length]).toEqual([4, 1]);
  });
  test("output is cut like read cuts it: 2,000 lines, 50 KB, whole lines", async () => {
    const said = async (s: string, more = {}) => runner((_, say) => (start(say), say({ k: "out", s }), end(say, "done", more))).run("u", "x");
    const lines = await said("é\n".repeat(3000), { chars: 600_000, lines: 300_000 });
    expect([lines.output, lines.notes]).toEqual(["é\n".repeat(2000), ["The output was cut: this is its start of 300000 lines. Print less, or only what matters."]]);
    const bytes = await said(`${"x".repeat(999)}\n`.repeat(100));
    expect([bytes.output.length, bytes.notes.length]).toEqual([51_000, 1]);
    const one = await said("é".repeat(100_000));
    expect(Buffer.byteLength(one.output)).toBeLessThan(51_200);
    expect(one.notes.length).toBe(1);
    const whole = await said("a\nb");
    expect([whole.output, whole.notes]).toEqual(["a\nb", []]);
  });
  test("control characters and broken text", async () => {
    const r = await runner((_, say) => (start(say), say('{"k":"out","s":"a\\u0000b\\u001b[31m\\ud800\\r\\n\\tc"}\n'), say({ k: "value", s: "\0" }), end(say))).run("u", "x");
    expect([r.output, r.value]).toEqual(["a\ufffdb\ufffd[31m\ufffd\n\tc", "\ufffd"]);
  });
  test("a line without end, and an answer without end", async () => {
    const line = await runner(async (_, say) => {
      start(say);
      for (let i = 0; i < 10; i++) (say("x".repeat(1024 * 1024)), await Bun.sleep(1));
    }).run("u", "x");
    expect(line.ended).toBe("output");
    const all = await runner(async (_, say) => {
      start(say);
      for (let i = 0; i < 40; i++) (say({ k: "out", s: "x".repeat(1024 * 1024) }), await Bun.sleep(1));
    }).run("u", "x");
    expect([all.ended, all.output.length < 60_000]).toEqual(["output", true]);
  });
  test("it goes away in the middle: what there was, and that it broke down", async () => {
    const r = await runner((_, say) => (start(say), say({ k: "out", s: "a" }))).run("u", "x");
    expect([r.ended, r.output]).toEqual(["broken", "a"]);
  });
  test("it never ends: the client's own limit", async () => {
    const r = await runner(async (_, say) => (start(say), say({ k: "out", s: "a" }), Bun.sleep(5000)), { runMs: 100 }).run("u", "x");
    expect([r.ended, r.output]).toEqual(["time", "a"]);
  });
  test("a redirect isn't followed", async () => {
    let asked = 0;
    const s = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: (req) => (new URL(req.url).pathname === "/run" ? Response.redirect("/other", 307) : (asked++, new Response())) });
    open.push(s);
    expect((await failure(new Python(`http://127.0.0.1:${s.port}`).run("u", "x"))).reason).toBe("down");
    expect(asked).toBe(0);
  });
});

describe("when it can't run", () => {
  test("down, not starting, busy", async () => {
    const gone = new Python("http://127.0.0.1:1");
    expect(await failure(gone.run("u", "x"))).toEqual({ reason: "down", message: "Python isn't available right now. Go on without it, or try again later." });
    expect(await gone.ready()).toBe(false);
    expect((await failure(runner(async (_, say) => (say({ k: "stage", s: "starting" }), Bun.sleep(5000)), { startMs: 100 }).run("u", "x"))).reason).toBe("down");
    expect((await failure(runner((_, say) => (say({ k: "stage", s: "starting" }), end(say, "broken"))).run("u", "x"))).reason).toBe("down");
    for (const [status, reason] of [[503, "busy"], [413, "too_large"], [500, "down"]] as const) {
      const s = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response("<h1>secret</h1>", { status }) });
      open.push(s);
      const f = await failure(new Python(`http://127.0.0.1:${s.port}`).run("u", "x"));
      expect(f.reason).toBe(reason);
      expect(f.message).not.toContain("secret");
    }
  });
  test("too much goes in: refused here", async () => {
    let asked = 0;
    const p = runner(() => void asked++);
    expect((await failure(p.run("u", "x".repeat(MAX_CODE + 1)))).message).toContain("200001 characters");
    expect((await failure(p.run("u", "x", [{ name: "a", content: new Uint8Array(MAX_FILE_BYTES) }, { name: "b", content: "x" }]))).reason).toBe("too_large");
    expect((await failure(p.run("u", "x", Array.from({ length: 21 }, (_, i) => ({ name: `${i}`, content: "" }))))).reason).toBe("too_large");
    expect(asked).toBe(0);
  });
  test("cancelled: before, while waiting, and while it runs, which the runner notices", async () => {
    let gone = 0, runs = 0;
    const p = runner(async (_, say, req) => {
      runs++;
      start(say);
      req.signal.addEventListener("abort", () => gone++);
      await Bun.sleep(2000);
    });
    expect((await failure(p.run("u", "x", [], { signal: AbortSignal.abort() }))).reason).toBe("cancelled");
    const a = new AbortController(), b = new AbortController();
    const first = failure(p.run("u", "x", [], { signal: a.signal, onStage: (s) => s === "running" && setTimeout(() => b.abort(), 20) }));
    expect((await failure(p.run("u", "y", [], { signal: b.signal }))).reason).toBe("cancelled");
    a.abort();
    expect((await first).reason).toBe("cancelled");
    for (let i = 0; i < 50 && !gone; i++) await Bun.sleep(10);
    expect([gone, runs]).toEqual([1, 1]);
  });
});

describe("whose turn it is", () => {
  test("two at once, one per person, and the next as soon as there's room", async () => {
    const at: string[] = [];
    const free = new Map<string, () => void>();
    const p = runner(async (job, say) => {
      at.push(job.code);
      start(say);
      await new Promise<void>((go) => free.set(job.code, go));
      end(say);
    });
    const waited: string[] = [];
    const run = (person: string, code: string) => p.run(person, code, [], { onStage: (s) => s === "waiting" && waited.push(code) });
    const until = async (n: number) => { for (let i = 0; i < 200 && (at.length < n || !free.has(at[n - 1]!)); i++) await Bun.sleep(5); };
    const all = [run("a", "a1"), run("a", "a2"), run("a", "a3"), run("b", "b1"), run("c", "c1")];
    await until(2);
    expect([at.toSorted(), waited]).toEqual([["a1", "b1"], ["a2", "a3", "c1"]]);
    free.get("b1")!(); // a still runs, so it's c's turn
    await until(3);
    expect(at[2]).toBe("c1");
    free.get("a1")!();
    await until(4);
    expect(at[3]).toBe("a2");
    free.get("a2")!();
    await until(5);
    for (const c of ["a3", "c1"]) free.get(c)!();
    expect((await Promise.all(all)).map((r) => r.ended)).toEqual(Array(5).fill("done"));
  });
  test("too many waiting, and too long", async () => {
    const p = runner(async (_, say) => (start(say), await Bun.sleep(300), end(say)), { waitMs: 100 });
    const runs = Array.from({ length: 6 }, () => p.run("a", "x").then(() => "ran", (e: PythonFailed) => e.reason));
    expect(await Promise.all(runs)).toEqual(["ran", "busy", "busy", "busy", "busy", "busy"]);
    expect((await p.run("a", "x")).ended).toBe("done"); // and nothing is stuck
  });
});

test("config: python_url", () => {
  expect(parseConfig({ python_url: "http://python:8493" }, () => "").pythonUrl).toBe("http://python:8493");
  expect(parseConfig({}, () => "").pythonUrl).toBeUndefined();
  for (const python_url of ["", "python:8493", "https://python:8493", "http://a:1/run", "http://u:p@a:1"]) expect(() => parseConfig({ python_url }, () => "")).toThrow("python_url");
});
