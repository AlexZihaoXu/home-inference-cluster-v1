// The client for the container that runs Python (web/python), against a stand-in: what it makes of good answers, and of
// everything a runner could send that has been taken over. The runner has tests of its own (web/python/test).

import { afterEach, describe, expect, test } from "bun:test";
import { type Ended, MAX_CODE, MAX_FILE_BYTES, Python, type PythonFailed, type PythonFile, type Stage } from "../src/python/client.ts";

type Job = { code: string; files: Array<{ name: string; size: number; bytes: Uint8Array }> };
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
    expect({ ...r, pictures: r.pictures.length }).toEqual({ ended: "done", output: "a\nb\n", value: "3", pictures: 1, files: [], ms: 1, notes: [] });
    expect(stages).toEqual([["starting"], ["running"], ["done", "done"]]);
    expect(job!.code).toBe("print('a')");
    expect(job!.files.map((f) => [f.name, [...f.bytes]])).toEqual([["ä.csv", [...new TextEncoder().encode("x\n1é")]], ["b", [0, 10, 255]]]);
    expect(await p.ready()).toBe(true);
  });
  test("an error of the code is a result, and the run is done", async () => {
    const stages: unknown[] = [];
    const r = await runner((_, say) => (start(say), say({ k: "error", s: "ZeroDivisionError: x" }), end(say, "error"))).run("u", "1/0", [], { onStage: (...s) => stages.push(s) });
    expect([r.ended, r.error, r.notes]).toEqual(["error", "ZeroDivisionError: x", []]);
    expect(stages.at(-1)).toEqual(["done", "error"]);
  });
  for (const [why, said] of [["time", /15 s/], ["memory", /350 MB/], ["output", /printed far too much/], ["broken", /broke down/]] as const) {
    test(`ended for ${why}: what was printed, and why, in words`, async () => {
      const stages: unknown[] = [];
      const r = await runner((_, say) => (start(say), say({ k: "out", s: "so far" }), end(say, why))).run("u", "x", [], { onStage: (...s) => stages.push(s) });
      expect([r.ended, r.output]).toEqual([why, "so far"]);
      expect(r.notes.join()).toMatch(said);
      expect(stages.at(-1)).toEqual(["stopped", why]);
    });
  }
});

describe("while it runs", () => {
  const watch = async (reply: Reply) => {
    const told: Array<{ at: number; text: string }> = [];
    const r = await runner(reply).run("u", "x", [], { onOutput: (text) => told.push({ at: performance.now(), text }) });
    return { r, told, texts: told.map((t) => t.text) };
  };
  test("what is printed is told as it comes, and the result is the same as without", async () => {
    const reply: Reply = async (_, say) => {
      start(say);
      for (const s of ["one\n", "two\n", "thr"]) (say({ k: s === "two\n" ? "err" : "out", s }), await Bun.sleep(150));
      say({ k: "out", s: "ee\n" });
      say({ k: "value", s: "3" });
      end(say, "done", { chars: 14, lines: 3 });
    };
    const { r, texts } = await watch(reply);
    expect(texts.slice(0, 3)).toEqual(["one\n", "one\ntwo\n", "one\ntwo\nthr"]);
    expect(r).toEqual(await runner(reply).run("u", "x"));
    expect(r.output).toBe("one\ntwo\nthree\n");
  });
  test("a program that prints without end: at most ten times a second, and never more than the result has", async () => {
    const from = performance.now();
    const { r, told } = await watch(async (_, say) => {
      start(say);
      for (let i = 0; i < 400; i++) (say({ k: "out", s: `${i} ${"x".repeat(1000)}\n`.repeat(3) }), await Bun.sleep(1));
      end(say, "output", { chars: 1_200_000, lines: 1200 });
    });
    expect(r.ended).toBe("output");
    expect(told.length).toBeGreaterThan(1);
    expect(told.length).toBeLessThanOrEqual(2 + (performance.now() - from) / 100);
    for (const t of told) expect(r.output.startsWith(t.text)).toBe(true);
    expect(Buffer.byteLength(told.at(-1)!.text)).toBeLessThanOrEqual(50 * 1024);
    // Once it's cut nothing more is told, though it goes on printing.
    expect(new Set(told.map((t) => t.text)).size).toBe(told.length);
  });
  test("it's checked like the result", async () => {
    const { r, texts } = await watch(async (_, say) => (start(say), say('{"k":"out","s":"a\\u0000b\\u001b[31m\\ud800"}\n'), say({ k: "out", s: { a: 1 } }), await Bun.sleep(30), end(say)));
    expect(texts).toEqual([r.output]);
    expect(r.output).toBe("a\ufffdb\ufffd[31m\ufffd");
  });
  test("nothing is told after the end", async () => {
    const { told } = await watch((_, say) => (start(say), say({ k: "out", s: "a" }), say({ k: "out", s: "b" }), end(say)));
    const n = told.length;
    await Bun.sleep(150);
    expect(told.length).toBe(n);
  });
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
      for (let i = 0; i < 70; i++) (say({ k: "out", s: "x".repeat(1024 * 1024) }), await Bun.sleep(1));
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
    expect((await failure(p.run("u", "x", Array.from({ length: 101 }, (_, i) => ({ name: `${i}`, content: "" }))))).reason).toBe("too_large");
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


describe("files that a run saves", () => {
  const b64 = (n: number, c = 65) => Buffer.alloc(n, c).toString("base64");
  const files = async (reply: Reply) => {
    const r = await runner((q, say) => (start(say), reply(q, say, new Request("http://x")))).run("u", "x");
    return { ...r, files: r.files.map((f) => [f.name, f.bytes.length]) };
  };

  test("in pieces, one after the other; an empty one, too", async () => {
    const r = await runner((_, say) => {
      start(say);
      say({ k: "file", s: "a.xlsx", n: 5 }), say({ k: "part", s: b64(3) }), say({ k: "part", s: b64(2, 66) });
      say({ k: "file", s: "../b", n: 0 });
      end(say);
    }).run("u", "x");
    expect(r.files.map((f) => [f.name, Buffer.from(f.bytes).toString()])).toEqual([["a.xlsx", "AAABB"], ["../b", ""]]);
    expect(r.notes).toEqual([]);
  });

  test("one that isn't what it said is left out: too short, too long, no base64, no name, and pieces of nothing", async () => {
    const r = await files((_, say) => {
      say({ k: "part", s: b64(3) });
      say({ k: "file", s: "short", n: 5 }), say({ k: "part", s: b64(3) });
      say({ k: "file", s: "long", n: 5 }), say({ k: "part", s: b64(6) }), say({ k: "part", s: b64(5) });
      say({ k: "file", s: "odd", n: 3 }), say({ k: "part", s: "a b!" });
      say({ k: "file", n: 3 }), say({ k: "part", s: b64(3) });
      say({ k: "file", s: "x".repeat(1001), n: 3 }), say({ k: "part", s: b64(3) });
      say({ k: "file", s: "fine", n: 3 }), say({ k: "part", s: b64(3) });
      end(say);
    });
    expect(r.files).toEqual([["fine", 3]]);
    expect(r.notes).toEqual(["5 files in out/ were left out: a run gives at most 10, 30 MB together."]);
  });

  test("not more than ten, not more than 30 MB, whatever the runner says", async () => {
    const many = await files((_, say) => {
      for (let i = 0; i < 12; i++) say({ k: "file", s: `f${i}`, n: 3 }), say({ k: "part", s: b64(3) });
      say({ k: "over", n: 3 }), end(say);
    });
    expect([many.files.length, many.notes[0]]).toEqual([10, "5 files in out/ were left out: a run gives at most 10, 30 MB together."]);
    const large = await files((_, say) => {
      say({ k: "file", s: "huge", n: 31 * 1024 * 1024 }), say({ k: "part", s: b64(3) });
      say({ k: "file", s: "never", n: 2 ** 60 }), say({ k: "part", s: b64(3) });
      end(say);
    });
    expect([large.files, large.notes.length]).toEqual([[], 1]);
  });

  test("none of a run that failed or was stopped", async () => {
    for (const why of ["error", "time", "memory"]) expect((await files((_, say) => (say({ k: "file", s: "a", n: 3 }), say({ k: "part", s: b64(3) }), end(say, why)))).files).toEqual([]);
  });
});
