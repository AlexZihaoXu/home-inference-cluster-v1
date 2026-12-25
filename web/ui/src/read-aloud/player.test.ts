// The player with a stand-in for the browser's audio, whose clock runs 20 times as fast.

import { afterAll, afterEach, beforeEach, expect, test } from "bun:test";

const FAST = 20;
interface Played { at: number; length: number; stopped: number | null }
let ctx: FakeAudio;
class FakeAudio {
  state = "suspended";
  allowed = true;
  from = performance.now();
  played: Played[] = [];
  suspends = 0;
  destination = {};
  constructor() {
    ctx = this;
  }
  get currentTime() {
    return ((performance.now() - this.from) / 1000) * FAST;
  }
  resume() {
    if (!this.allowed) return new Promise<void>(() => {});
    this.state = "running";
    return Promise.resolve();
  }
  suspend() {
    this.suspends++;
    this.state = "suspended";
    return Promise.resolve();
  }
  createAnalyser = () => ({ connect() {}, fftSize: 0, getByteTimeDomainData: (a: Uint8Array) => a.fill(128) });
  createGain = () => ({ connect() {}, disconnect() {}, gain: { setTargetAtTime() {} } });
  createBuffer = (_c: number, n: number, rate: number) => ({ duration: n / rate, copyToChannel() {} });
  createBufferSource() {
    const p: Played = { at: -1, length: 0, stopped: null };
    return {
      buffer: { duration: 0 }, onended: null, connect() {},
      start: (at: number) => {
        p.at = at;
        p.length = this.last;
        this.played.push(p);
      },
      stop: (at: number) => (p.stopped = at),
    };
  }
  last = 1;
}
const W = globalThis as any;
const before = { window: W.window, document: W.document, AudioContext: W.AudioContext };
W.window = { setTimeout: (f: () => void, ms = 0) => setTimeout(f, ms / FAST), clearTimeout };
W.document = { visibilityState: "visible", addEventListener() {}, removeEventListener() {} };
W.AudioContext = FakeAudio;
const { read, stop } = await import("./player");
afterAll(() => void Object.assign(W, before));

type Reply = { seconds: number } | { status: number; message: string } | "never";
let asked: Array<{ text: string; aborted: () => boolean }> = [];
let reply: (text: string) => Reply;
const realFetch = globalThis.fetch;
beforeEach(() => {
  asked = [];
  reply = () => ({ seconds: 1 });
  W.fetch = (_url: string, init: RequestInit) => {
    const { text } = JSON.parse(init.body as string);
    asked.push({ text, aborted: () => init.signal!.aborted });
    const r = reply(text);
    return new Promise((done, no) => {
      init.signal!.addEventListener("abort", () => no(new DOMException("aborted", "AbortError")));
      if (r === "never") return;
      done("status" in r ? Response.json({ error: { message: r.message } }, { status: r.status }) : new Response(new Int16Array(r.seconds * 24_000)));
    });
  };
});
afterEach(() => {
  stop();
  W.fetch = realFetch;
});
const pieces = (...t: string[]) => () => t.map((text) => ({ text, pause: 0.5 }));
const until = async (what: () => unknown) => {
  for (const end = Date.now() + 3000; Date.now() < end; await Bun.sleep(2)) if (what()) return;
  throw new Error("timed out");
};

test("pieces stand one behind the other on the audio's clock, with exactly their pause between them", async () => {
  read("a", pieces("one", "two", "three"), "v", () => {});
  await until(() => ctx.played.length === 3);
  const [a, b, c] = ctx.played as [Played, Played, Played];
  expect(b.at - a.at).toBeCloseTo(1.5, 6);
  expect(c.at - b.at).toBeCloseTo(1.5, 6);
  expect(asked.map((x) => x.text)).toEqual(["one", "two", "three"]);
  const before = ctx.suspends;
  await until(() => ctx.suspends === before + 1); // over: the audio rests
});
test("only so much is made ahead", async () => {
  reply = () => ({ seconds: 20 });
  const n = ctx.played.length;
  read("a", pieces("1", "2", "3", "4", "5"), "v", () => {});
  await until(() => ctx.played.length === n + 2);
  await Bun.sleep(30);
  expect(asked.length).toBe(2);
  await until(() => asked.length === 3);
});
test("stop: what plays ends, what is being made is called off, and nothing is said", async () => {
  const said: string[] = [];
  reply = (t) => (t === "two" ? "never" : { seconds: 5 });
  const n = ctx.played.length;
  read("a", pieces("one", "two"), "v", (m) => said.push(m));
  await until(() => asked.length === 2);
  stop();
  expect(asked[1]!.aborted()).toBe(true);
  expect(ctx.played[n]!.stopped! - ctx.currentTime).toBeLessThan(0.1);
  await Bun.sleep(20);
  expect(said).toEqual([]);
});
test("another text stops the first", async () => {
  reply = (t) => (t === "one" ? "never" : { seconds: 1 });
  read("a", pieces("one"), "v", () => {});
  await until(() => asked.length === 1);
  read("b", pieces("two"), "v", () => {});
  expect(asked[0]!.aborted()).toBe(true);
  await until(() => asked.length === 2);
});
test("a failure is said in the server's words, after what is there has been heard", async () => {
  reply = (t) => (t === "two" ? { status: 503, message: "Not now." } : { seconds: 2 });
  const n = ctx.played.length;
  let said = "";
  read("a", pieces("one", "two"), "v", (m) => (said = m));
  await until(() => said);
  expect(said).toBe("Not now.");
  expect(ctx.currentTime).toBeGreaterThan(ctx.played[n]!.at + 1.9); // a timer can end a moment early
  // And what can't be read at all.
  read("a", () => { throw new Error("Only English."); }, "v", (m) => (said = m));
  await until(() => said === "Only English.");
});
test("a browser that doesn't let the page play: it says so", async () => {
  await Bun.sleep(400); // the audio rests
  ctx.allowed = false;
  let said = "";
  read("a", pieces("one"), "v", (m) => (said = m));
  await until(() => said).catch(() => {});
  await Bun.sleep(200);
  ctx.allowed = true;
  expect(said).toContain("didn't let this page play sound");
});
