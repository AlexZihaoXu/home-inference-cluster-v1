// What pages are told of helpers, and what one does while somebody has it open.

import { afterEach, expect, test } from "bun:test";
import { Follow } from "../hic-subagents/src/follow.ts";
import { Helpers, type Helper, type Session } from "../hic-subagents/src/helpers.ts";
import { Runs } from "../hic-core/src/runs.ts";
import { Programs } from "../hic-background-tasks/src/programs.ts";
import { PART_BYTES, sizeOf, type Said } from "../hic-core/src/protocol.ts";
import { Watch } from "../hic-background-tasks/src/watch.ts";
import { Memory, Pretend, type Json } from "./pi.ts";

afterEach(() => { Pretend.all = []; }); // for the files after this one
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
function make() {
  const helpers = new Helpers(), said: Json[] = [], all: Pretend[] = [], page = { open: true };
  const say = (m: Said) => { said.push(m as Json); };
  const follow = new Follow({ helpers, say, open: () => page.open, secrets: () => ["the-very-secret-key"], itemOf: (c) => (c === "c1" ? "m5.0" : undefined), stop: (h) => helpers.stop(h, "user"), write: (h, text, cut) => { const no = text === undefined ? undefined : helpers.tell(h, text, "hic"); if (cut) helpers.interrupt(h); return no; } });
  const runs = new Runs({} as never, { background: { page: new Watch({ programs: new Programs(), say, open: () => page.open, secrets: () => [], stop: async () => true }) }, agents: { on: true, page: follow } } as never, say);
  helpers.on = { changed: (h, s) => follow.changed(h, s) };
  const make = async (h: Helper) => { const s = new Pretend({ sessionManager: (h.memory ??= new Memory()), customTools: ["read", "bash"].map((name) => ({ name, execute: async () => ({ content: [{ type: "text", text: "with the-very-secret-key in it" }] }) })) }); s.model = (s) => s.waits(); all.push(s); return s as unknown as Session; };
  let n = 0;
  const start = (prompt: string) => helpers.start({ prompt, call: `c${++n}`, make });
  return { helpers, follow, runs, said, all, page, start, lists: () => said.filter((m) => m.t === "agents"), steps: (to: string) => said.filter((m) => m.t === "agent" && m.to === to) };
}

test("the list: at once when one begins or ends, else once a second; to a page that comes, also when it's empty", async () => {
  const t = make();
  t.runs.tell();
  expect(t.said).toEqual([{ t: "programs", list: [] }, { t: "agents", list: [] }]);
  const h = t.start(`Look for\nthe-very-secret-key ${"x".repeat(300)}`);
  await sleep(200);
  expect(t.lists().at(-1)!.list).toMatchObject([{ id: "a1", state: "running", steps: 0, tokens: 0, call: "m5.0" }]);
  const { task } = t.lists().at(-1)!.list[0];
  expect([task.length <= 200, task.includes("\n"), task.includes("very-secret")]).toEqual([true, false, false]);
  const before = t.lists().length;
  for (let i = 0; i < 10; i++) await t.all[0]!.calls("read", { path: `f${i} the-very-secret-key` });
  t.all[0]!.tell({ type: "tool_execution_start", toolCallId: "z", toolName: "read", args: { path: "the-very-secret-key" } });
  expect(t.lists()).toHaveLength(before);
  await sleep(1100);
  expect(t.lists()).toHaveLength(before + 1);
  expect(t.lists().at(-1)!.list[0]).toMatchObject({ steps: 11, tokens: 500, now: { tool: "read" } });
  expect(JSON.stringify(t.said)).not.toContain("very-secret");
  expect(t.runs.running).toBe(1);
  expect(await t.runs.end("a1")).toBeUndefined();
  await sleep(200);
  expect(t.lists().at(-1)!.list[0]).toMatchObject({ state: "stopped" });
  expect([await t.runs.end("a7"), t.runs.running]).toEqual(["unknown", 0]);
  expect(h.by).toBe("user");
  t.page.open = false;
  const so = t.said.length;
  t.start("y");
  await sleep(5);
  expect(t.said).toHaveLength(so);
  await t.helpers.stopAll("closed");
  t.runs.close();
});

test("its steps: the whole list each time, only when it's different, until the page leaves", async () => {
  const t = make();
  t.start("Look");
  await sleep(5);
  t.runs.look("L1", "a1");
  t.runs.look("L2", "a1");
  t.runs.look("L3", "a9");
  expect(t.steps("L1")).toMatchObject([{ id: "a1", items: [{ kind: "user", text: "Look" }] }]);
  expect(t.steps("L3")).toEqual([{ t: "agent", to: "L3", gone: true }]);
  await t.all[0]!.calls("bash", { command: "cat a.ts" });
  t.runs.unlook("L2");
  await sleep(1100);
  expect(t.steps("L1").at(-1)!.items).toMatchObject([{ kind: "user" }, { kind: "tool", name: "bash", state: "ok", out: expect.not.stringContaining("very-secret") }]);
  expect(t.steps("L2")).toHaveLength(1);
  t.follow.changed(t.helpers.get("a1")!, false);
  await sleep(1100);
  expect(t.steps("L1")).toHaveLength(2);
  t.runs.again();
  expect(t.steps("L1")).toHaveLength(3);
  // Never more than fits, and it says that there was more.
  for (let i = 0; i < 120; i++) await t.all[0]!.calls("read", { path: `${i}` });
  t.runs.look("L4", "a1");
  expect(t.steps("L4")[0]).toMatchObject({ cut: true });
  expect(t.steps("L4")[0]!.items).toHaveLength(100);
  for (let i = 0; i < 20; i++) t.all[0]!.says("y".repeat(20_000));
  t.runs.look("L5", "a1");
  expect(sizeOf(t.steps("L5")[0]!.items)).toBeLessThan(PART_BYTES + 500);
  expect(t.steps("L5")[0]!.items.length).toBeGreaterThan(2);
  t.runs.close();
  const n = t.said.length;
  await t.helpers.stopAll("closed");
  await sleep(1100);
  expect(t.said.slice(n).filter((m) => m.t === "agent")).toEqual([]);
});

test("written to from a page: seen there at once, with secrets hidden; not one that is over, a command or one that isn't there", async () => {
  const t = make(), h = t.start("look");
  await sleep(5);
  t.runs.look("L", "a1");
  expect(t.runs.write("a1", "use the-very-secret-key")).toBeUndefined();
  const { items } = t.steps("L").at(-1)!;
  expect(items.at(-1)).toMatchObject({ kind: "user", from: "hic", waits: true, text: expect.not.stringContaining("the-very-secret-key") });
  expect([t.runs.write("a9", "x"), t.runs.write("w1", "x"), t.runs.write("bg-1", "x"), t.runs.write({}, "x")]).toEqual(["unknown", "unknown", "unknown", "unknown"]);
  await t.helpers.stop(h, "user");
  expect(t.runs.write("a1", "x")).toBe("over");
  t.runs.close();
});

test("one that is ready is done, with a word more; which can be written to is said of each, and a message can cut a step off", async () => {
  const t = make(), h = t.helpers.start({ prompt: "Look", call: "c", keep: true, make: async (h) => { const s = new Pretend({ sessionManager: (h.memory ??= new Memory()), customTools: [] }); s.model = async (s, p) => { if (p === "Look") await s.waits(); else s.says("Here"); }; return s as unknown as Session; } });
  const aside = t.helpers.start({ prompt: "Job", call: "c", aside: true, make: async () => new Promise(() => {}) }), last = () => t.lists().at(-1)!.list as Json[];
  await sleep(200);
  expect(last().map((x) => [x.id, x.state, x.ready, x.tells])).toEqual([["a1", "running", undefined, true], ["a2", "running", undefined, undefined]]);
  t.runs.look("L", "a1");
  expect(t.runs.can).toContain("ready");
  expect([t.runs.write("a1", "And b.ts"), t.runs.write("a1", undefined, true), t.runs.write("a7", undefined, true)]).toEqual([undefined, undefined, "unknown"]);
  await t.helpers.wait(h);
  await sleep(200);
  expect(last()[0]).toMatchObject({ id: "a1", state: "done", ready: true, tells: true });
  t.runs.again();
  expect(t.steps("L").at(-1)!.items.filter((i: Json) => i.kind === "user").map((i: Json) => [i.text, i.by, i.from, i.waits])).toEqual([["Look", "agent", "pi", undefined], ["And b.ts", undefined, "hic", undefined]]);
  void t.helpers.stop(aside, "closed");
  t.runs.close();
});
