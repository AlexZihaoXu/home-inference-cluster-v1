// Helpers by themselves: whose turn it is, how each ends, and what is known of it.

import { afterEach, expect, test } from "bun:test";
import { AT_ONCE } from "../hic-core/src/computer.ts";
import { drafts, Helpers, isOver, Pace, tokensOf, writesNow, type Helper, type Session } from "../hic-subagents/src/helpers.ts";
import { Memory, Pretend, type Json } from "./pi.ts";

afterEach(() => { Pretend.all = []; }); // for the files after this one
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
function make(model: (s: Pretend, task: string) => Promise<void>) {
  const helpers = new Helpers(), ended: string[] = [], states: string[] = [], sessions: Pretend[] = [];
  helpers.on = { ended: (h) => ended.push(h.id), changed: (h, s) => { if (s) states.push(`${h.id} ${h.state}`); } };
  const session = async (h: Helper) => { const memory = (h.memory ??= new Memory()), s = new Pretend({ sessionManager: memory, customTools: [{ name: "read", execute: async () => ({ content: [{ type: "text", text: "a file" }] }) }, { name: "bash", execute: async () => { throw new Error("blocked"); } }] }); s.model = model; sessions.push(s); return s as unknown as Session; };
  let n = 0;
  const start = (prompt: string, background = false) => helpers.start({ prompt, call: `c${++n}`, background, make: session });
  return { helpers, ended, states, sessions, session, start };
}

test("so many at once, the rest in order; each gives its answer", async () => {
  const go = new Map<string, () => void>();
  const t = make(async (s, task) => { await new Promise<void>((r) => go.set(task, r)); s.says(`did ${task}`); });
  const all = ["1", "2", "3", "4", "5"].map((x) => t.start(x));
  await sleep(5);
  expect(all.map((h) => h.state)).toEqual(["running", "running", "running", "waiting", "waiting"]);
  expect(AT_ONCE).toBe(3);
  go.get("2")!();
  await t.helpers.wait(all[1]!);
  await sleep(5);
  expect(all.map((h) => h.state)).toEqual(["running", "done", "running", "running", "waiting"]);
  for (const x of ["1", "3", "4"]) go.get(x)!();
  await sleep(5);
  go.get("5")!();
  await t.helpers.wait(all[4]!);
  expect(all.map((h) => h.answer)).toEqual(["did 1", "did 2", "did 3", "did 4", "did 5"]);
  expect(t.sessions.every((s) => s.disposed)).toBe(true);
  expect(t.ended).toEqual([]); // each was waited for
});

test("what it does: steps, the one it's at, tokens, and what its model used", async () => {
  let seen: Json = {};
  const t = make(async (s) => { await s.calls("read", { path: "a.ts" }); s.tell({ type: "tool_execution_start", toolCallId: "x", toolName: "bash", args: { command: "ls" } }); seen = { ...h.now, items: t.helpers.items(h) }; s.tell({ type: "tool_execution_end", toolCallId: "x", toolName: "bash", isError: true }); s.says("the answer"); });
  const h = t.start("look", true);
  await t.helpers.wait(h);
  expect(seen).toMatchObject({ name: "bash", what: "ls", items: [{ kind: "user", text: "look" }, { kind: "tool", state: "ok" }] });
  expect([h.steps, h.now, tokensOf(h), h.usage?.totalTokens, h.usage?.cost.total]).toEqual([2, undefined, 1000, 1500, 4]);
  expect(h.trail).toEqual([{ name: "read", what: "a.ts" }, { name: "bash", what: "ls", failed: true }]);
  expect(t.helpers.items(h).map((i) => i.kind)).toEqual(["user", "tool", "text"]);
  expect(t.ended).toEqual(["a1"]);
});

test("an error anywhere is its result, and nothing else ends with it", async () => {
  const t = make(async (s, task) => {
    if (task === "throws") throw new Error("the wire broke");
    if (task === "provider") s.says("", { stopReason: "error", errorMessage: "400 bad" });
    if (task === "long") s.says("a part", { stopReason: "length" });
  });
  const [a, b, c, d] = ["throws", "provider", "nothing", "long"].map((x) => t.start(x));
  await Promise.all([a, b, c, d].map((h) => t.helpers.wait(h!)));
  expect([a, b, c].map((h) => [h!.state, h!.error])).toEqual([["failed", "the wire broke"], ["failed", "400 bad"], ["failed", "it ended without an answer"]]);
  expect([d!.state, d!.answer]).toEqual(["done", "a part\n[Its answer ends here, as it was longer than its model can write]"]);
  const broken = t.helpers.start({ prompt: "x", call: "c", make: async () => { throw new Error("no session"); } });
  await t.helpers.wait(broken);
  expect(broken).toMatchObject({ state: "failed", error: "no session" });
  // Whoever is told of it may throw too.
  t.helpers.on = { ended: () => { throw new Error("x"); }, changed: () => { throw new Error("y"); } };
  const h = t.start("long", true);
  await t.helpers.wait(h);
  expect(h.state).toBe("done");
});

test("stopped: one at work, one that waits, one that doesn't listen; and asked again it goes on", async () => {
  let deaf = false;
  const t = make(async (s, task) => { if (deaf) await new Promise(() => {}); else if (task === "more") s.says("the rest"); else await s.waits(); });
  const all = ["1", "2", "3", "4"].map((x) => t.start(x, true));
  await sleep(5);
  await t.helpers.stop(all[3]!, "model");
  expect([all[3]!.state, all[3]!.started, t.sessions.length]).toEqual(["stopped", undefined, 3]);
  await t.helpers.stop(all[0]!, "user");
  expect(all[0]).toMatchObject({ state: "stopped", answer: "half of it", by: "user" });
  const memory = all[0]!.memory;
  t.helpers.again(all[0]!, { prompt: "more", call: "c9", make: t.session });
  await t.helpers.wait(all[0]!);
  expect([all[0]!.state, all[0]!.answer, all[0]!.call, all[0]!.memory === memory, t.helpers.list().at(-1)!.id]).toEqual(["done", "the rest", "c9", true, "a1"]);
  expect(t.helpers.items(all[0]!).filter((i) => i.kind === "user")).toHaveLength(2);
  deaf = true;
  const h = t.start("deaf"), at = Date.now();
  await sleep(5);
  await t.helpers.stop(h, "user");
  expect(h.state).toBe("stopped");
  expect(Date.now() - at).toBeGreaterThan(2900);
  await t.helpers.stopAll("closed");
  expect(t.helpers.running()).toEqual([]);
});

test("all of them end at once, those that wait don't begin first; the oldest are let go of; numbers go on", async () => {
  const t = make(async (s, task) => { if (task === "w") await s.waits(); else s.says("ok"); });
  t.helpers.countFrom(7);
  for (let i = 0; i < 20; i++) t.start("w");
  expect(t.helpers.full).toBe(true);
  await sleep(5);
  await t.helpers.stopAll("closed");
  expect(t.sessions).toHaveLength(3);
  for (let i = 0; i < 5; i++) await t.helpers.wait(t.start("x"));
  expect([t.helpers.list().length, t.helpers.list().at(-1)!.id, t.helpers.list().every(isOver)]).toEqual([20, "a32", true]);
  const next = new Helpers();
  next.take(t.helpers.hand());
  expect([next.list().length, next.get(" A-32 ")!.id, next.get("bg-1")]).toEqual([20, "a32", undefined]);
  expect(next.start({ prompt: "p", call: "c", make: t.session }).id).toBe("a33");
});

test("stopped, it keeps what it never read; and each message has a time of its own", async () => {
  const t = make((s) => s.waits()), h = t.start("p");
  await sleep(5);
  for (const x of ["a", "b", "c"]) t.helpers.tell(h, x, "hic");
  expect(new Set(t.sessions[0]!.told.map((x) => x.at)).size).toBe(3);
  await t.helpers.stop(h, "user");
  expect(t.helpers.items(h).flatMap((i) => (i.kind === "user" ? [[i.text, i.waits]] : []))).toEqual([["p", undefined], ["a", true], ["b", true], ["c", true]]);
});

test("told something on the way: shown as not read until it is, read before its turn, and never lost at the end", async () => {
  let step!: () => void;
  const t = make(async (s, task) => {
    if (task !== "look") return s.says(`then ${task}`);
    await new Promise<void>((r) => { step = r; });
    s.reads();
    await new Promise<void>((r) => { step = r; });
    s.says("the answer");
  });
  const h = t.start("look"), last = () => t.helpers.items(h).filter((i) => i.kind === "user").map((i) => [i.text, i.from, i.waits]);
  await sleep(5);
  expect(t.helpers.tell(h, "only src", "hic")).toBeUndefined();
  expect(last()).toEqual([["look", "pi", undefined], ["only src", "hic", true]]);
  step();
  await sleep(5);
  expect(last()).toEqual([["look", "pi", undefined], ["only src", "hic", undefined]]);
  // Just as it finishes: it goes on with it.
  t.helpers.tell(h, "one more", "pi");
  t.helpers.tell(h, "and this", "model");
  step();
  await t.helpers.wait(h);
  expect(h).toMatchObject({ state: "done", answer: "then one more\n\nand this" });
  expect(t.sessions[0]!.told).toEqual([]);
  expect(h.told!.map((x) => x.from)).toEqual(["hic", "pi", "model"]);
  expect(t.helpers.tell(h, "x", "pi")).toBe("over");
  const w = t.start("look");
  for (let i = 0; i < 10; i++) expect(t.helpers.tell(w, `${i}`, "pi")).toBeUndefined();
  expect(t.helpers.tell(w, "x", "pi")).toBe("many");
  const over = t.helpers.stop(w, "user");
  expect(t.helpers.tell(w, "x", "pi")).toBe("over");
  step();
  await over;
  expect([w.state, t.helpers.items(w).some((i) => i.kind === "user" && i.waits), w.unread!.length]).toEqual(["stopped", true, 10]);
  t.helpers.again(w, { prompt: "more", call: "c9", make: t.session });
  await t.helpers.wait(w);
  expect([w.answer, w.unread, w.told]).toEqual(["then more", undefined, undefined]);
});

test("what it writes: thoughts, text, or a call that isn't whole yet; beside a step, that step", () => {
  const w = (...content: Json[]) => writesNow({ role: "assistant", content } as never), think = { type: "thinking", thinking: "Hm" }, call = (name: string, a: Json) => ({ type: "toolCall", id: "c", name, arguments: a });
  expect([w(), w(think), w(think, { type: "text", text: "\n" }), w(think, { type: "text", text: "It is" }), w({ type: "text", text: "x" }, think)]).toEqual(["thoughts", "thoughts", "thoughts", "text", "thoughts"]);
  expect([w(think, call("read", { path: "src/a" })), w(call("read", {})), w(call("bash", { command: "curl -H 'key" }))]).toEqual([{ name: "read", tool: "read", what: "src/a" }, { name: "read", tool: "read", what: "" }, { name: "bash", tool: "run", what: "" }]);
  const d = (more: Json) => drafts({ state: "running", ...more } as never), step = { name: "read", tool: "read", what: "x" };
  expect([d({}), d({ writes: "thoughts" }), d({ writes: "text" }), d({ writes: step }), d({ writes: "text", now: step }), d({ writes: "text", state: "stopping" })]).toEqual([undefined, undefined, true, step as never, undefined, undefined]);
});

test("how fast it writes: from the first piece to the last, the wait before it doesn't count", () => {
  const p = new Pace(), m = (n: number) => ({ role: "assistant", content: [{ type: "thinking", thinking: "x".repeat(n) }, { type: "toolCall", arguments: { a: "x".repeat(n) } }] }) as never;
  expect([p.piece(m(0), 10_000), p.piece(m(100), 10_400), p.piece(m(200), 10_600)]).toEqual([undefined, undefined, undefined]); // less than a second says little
  expect(p.piece(m(400), 12_000)).toBe(101); // 808 characters are about 202 tokens
  expect(p.end(m(400), 120, 12_000)).toBe(60);
  // The next one after a long wait; one that comes all at once changes nothing.
  p.piece(m(0), 60_000);
  expect(p.end(m(400), 240, 62_000)).toBe(90);
  p.piece(m(0), 70_000);
  expect(p.end(m(9000), 5000, 70_010)).toBe(90);
  // While it writes, by what the ones before came to.
  p.piece(m(0), 80_000);
  expect(p.piece(m(400), 82_000)).toBe(Math.round((360 + 808 / (1616 / 360)) / 6));
  expect(new Pace().end(m(400), 100, 1)).toBeUndefined();
  // HIC was away for 30 s in the middle, and the answer was written anew.
  const q = new Pace();
  q.piece(m(10), 0);
  q.piece(m(100), 1000);
  q.anew();
  q.piece(m(1), 31_000);
  expect(q.end(m(400), 100, 33_000)).toBe(50);
});
