// The tool `workflow` in a pretend pi: its helpers, what the model and the user are told, and how it ends. Its sandbox: sandbox.test.ts.

import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { baseOf, SCREEN } from "./base.ts";
import { codemode, Pretend, type Json } from "./pi.ts";
import { Computer } from "../hic-core/src/computer.ts";
import * as look from "../hic-subagents/src/look.ts";
const { NEWS } = await import("../hic-core/src/mailbox.ts"), { Background } = await import("../hic-background-tasks/src/background.ts");
const { AgentTool } = await import("../hic-subagents/src/agent.ts");
const { Follow } = await import("../hic-subagents/src/follow.ts");
const { psView } = await import("../hic-core/src/ps.ts"), { flowShown } = await import("../hic-subagents/src/part.ts");
const { WorkflowTool } = await import("../hic-subagents/src/workflow.ts"), { isFlow, treeOf } = await import("../hic-subagents/src/flows.ts"), { shortTree, wholeTree } = await import("../hic-subagents/src/treeview.ts");

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const until = async (f: () => unknown, ms = 5000) => { for (const end = Date.now() + ms; Date.now() < end; await sleep(10)) if (f()) return; throw new Error("timed out"); };
const all: { close: (reason: string) => Promise<void> }[] = [];
afterEach(async () => { for (const x of all.splice(0)) await x.close("quit"); Pretend.model = async (s, t) => s.says(`did: ${t}`); Pretend.all = []; codemode.broken = false; delete (globalThis as Json)[Symbol.for("hic.workflow.told")]; });
const MODEL = { provider: "hic", id: "ours", name: "Ours", contextWindow: 300_000 };

function make(o: { dir?: string; branch?: Json[]; reason?: string; other?: boolean; mode?: string; model?: Json } = {}) {
  const dir = o.dir ?? mkdtempSync(join(tmpdir(), "hic-flow-")), tools = new Map<string, Json>(), sent: { m: Json; o: Json }[] = [], entries: Json[] = [], notes: string[] = [], said: Json[] = [], states: string[] = [];
  const active = ["read", "bash"];
  tools.set("read", { name: "read", description: "r", parameters: { type: "object", properties: {} }, execute: async () => ({ content: [{ type: "text", text: "file" }] }) });
  if (o.other) tools.set("workflow", { name: "workflow", description: "theirs", theirs: true });
  const pi: Json = {
    registerTool: (t: Json) => { tools.set(t.name, t); if (!active.includes(t.name)) active.push(t.name); }, getActiveTools: () => active, getAllTools: () => [{ name: "bash", sourceInfo: { source: "builtin" } }, ...[...tools.values()].filter((t) => t.name !== "bash")], getSettings: () => ({}),
    sendMessage: (m: Json, how: Json) => sent.push({ m, o: how }), appendEntry: (customType: string, data: Json) => entries.push({ type: "custom", customType, data }), appendUsage: () => {},
  };
  const ctx: Json = {
    mode: o.mode ?? "tui", hasUI: true, cwd: dir, isIdle: () => true, isProjectTrusted: () => true, model: o.model ?? MODEL, thinkingLevel: "low", modelRegistry: { runtime: { streamSimple: () => {} }, find: () => MODEL, getAvailable: () => [MODEL] },
    sessionManager: { getSessionId: () => "s1", getBranch: () => o.branch ?? [], getHeader: () => ({ type: "session", version: 3 }) }, getContextUsage: () => undefined, ui: { theme: { fg: (_: string, t: string) => t }, setStatus: () => {}, notify: (t: string) => notes.push(t) },
  };
  const computer = new Computer(join(dir, "hic", "state.json"));
  let flows!: InstanceType<typeof WorkflowTool>, follow!: InstanceType<typeof Follow>;
  const base = baseOf(pi, { background: { count: () => 0, stop: (id: string) => b.stop(id) }, agents: { count: () => 0, stop: (id: string) => flows.stopById(id) ?? agents.stopById(id) } }), { mail, runs } = base;
  const agents = new AgentTool(pi as never, { computer, agentDir: dir, ours: () => "hic", post: (p) => mail.post(p), there: () => runs.offerStop(), changed: (h, s) => { follow.changed(h, s); if (h.workflow) flows.helperChanged(h, s); } });
  flows = new WorkflowTool(pi as never, { computer, agents, post: (p) => mail.post(p), changed: (f, s) => { if (s) states.push(look.flowNow(f).replace(/, [^,]*$/, "")); follow.changed(f, s); } });
  const b = new Background(pi as never, { computer: { background: () => 60_000 } as never, mail, guide: "g", there: () => runs.offerStop(), changed: () => runs.count() });
  follow = new Follow({ helpers: agents.helpers, say: (m) => said.push(m), open: () => true, secrets: () => [], itemOf: (c) => `t.${c}`, stop: (h) => agents.stopByUser(h), flows: () => flows.list(), stopFlow: (f) => flows.stopByUser(f), kept: (id) => flows.steps(id) });
  base.begin(ctx, o.reason ?? "startup");
  for (const x of [b, agents, flows]) x.begin(ctx as never, o.reason ?? "startup");
  agents.prompted({});
  const close = async (reason: string) => { await flows.close(reason); await agents.close(reason); await b.close(reason); base.close(reason); follow.close(); };
  all.push({ close });
  const caller = { ...ctx, tools: [tools.get("read")!], executeTool: async (name: string, a: Json) => ({ isError: false, result: await tools.get(name)!.execute("x", a) }) };
  let n = 0;
  const call = async (a: Json, name = "workflow"): Promise<Json> => { const r = await tools.get(name)!.execute(`call-${++n}`, a, undefined, undefined, caller); return { ...r, text: r.content[0].text }; };
  return { dir, tools, sent, entries, notes, said, states, agents, flows, follow, computer, close, call, ready: () => until(() => flows.on), news: async (i = 0) => { await until(() => sent.length > i); return sent[i]!; } };
}
/** A helper that ends when the test says so, or when it's stopped. */
const slow = () => { const free: (() => void)[] = []; Pretend.model = async (s, t) => { await new Promise<void>((r) => { free.push(r); s.over.signal.addEventListener("abort", () => r(), { once: true }); }); s.says(s.over.signal.aborted ? "half" : `did: ${t}`, s.over.signal.aborted ? { stopReason: "aborted" } : {}); }; return free; };

test("steps in the background: 3 at a time, an object back, one message at the end that wakes pi", async () => {
  const t = make();
  await t.ready();
  let now = 0, most = 0;
  Pretend.model = async (s, p) => { most = Math.max(most, ++now); await sleep(30); if (p.startsWith("Check")) await s.calls("answer", { real: !p.includes("a2") }); else s.says(`found ${p}`); now--; };
  const r = await t.call({ args: ["a1", "a2", "a3", "a4", "a5"], script: '// Look for bugs\nphase("Find"); log("begins");\nreturn await pipeline(args, (f) => agent("Find " + f, { label: f }), async (r, f) => { phase("Check"); return { f, r, ...await agent("Check " + f, { schema: { type: "object", properties: { real: { type: "boolean" } } } }) }; });' });
  expect(r.text).toStartWith("Workflow w1 runs in the background. At most 3 of its subagents work at once, the rest wait for their turn. That is the user's setting (/hic subagents). If they asked for more in parallel, stop it with task_stop now and run it again with at_once, up to 8.\nYou get a message with its result.");
  expect(r.details.workflow).toEqual({ id: "w1", title: "Look for bugs", line: "● Works in the background as w1 (/ps)" });
  const { m, o } = await t.news();
  expect(o).toEqual({ triggerTurn: true, deliverAs: "steer" });
  expect(m.customType).toBe(NEWS);
  expect(m.content).toStartWith("[This comes from your subagents, not from the user]\n\nWorkflow w1 is done (10 subagents, ");
  expect(JSON.parse(m.content.split("\n").at(-1)!)).toEqual(["a1", "a2", "a3", "a4", "a5"].map((f) => ({ f, r: `found Find ${f}`, real: f !== "a2" })));
  expect(m.details.said[0]).toMatch(/^✓ w1, Look for bugs: done: 10 subagents, \d+ s, \d+k tokens$/);
  expect(most).toBe(3);
  expect(t.states).toContain("Find: 3 running, 2 waiting");
  expect(t.sent).toHaveLength(1);
  // A helper has neither `workflow` nor `agent`; the one that is asked for an object has a tool for it.
  expect(Pretend.all.map((p) => p.o.tools.join())).toEqual(expect.arrayContaining(["read,message", "read,message,answer"]));
  expect(Pretend.all.every((p) => !p.o.tools.includes("workflow") && !p.o.tools.includes("agent"))).toBe(true);
  // Those of a workflow don't push out what the user can still ask.
  expect(t.agents.helpers.list().every((h) => h.workflow === "w1")).toBe(true);
});

test("an answer in a form: asked three times, checked for its size, and any form of schema", async () => {
  const t = make(), S = '{ schema: { type: "object", properties: { n: { type: "number" } } } }';
  await t.ready();
  Pretend.model = async (s, p) => { if (/without calling/.test(p) && Pretend.all.at(-1)!.o.sessionManager.entries.length > 3) await s.calls("answer", { n: 7 }); else s.says("seven"); };
  expect((await t.call({ script: `return (await agent("late", ${S})).n` })).text).toContain("runs in the background");
  expect((await t.news()).m.content).toEndWith("not by the user):\n7");
  expect(Pretend.all[0]!.o.sessionManager.entries.filter((e: Json) => e.message.role === "user").map((e: Json) => e.message.content[0].text.split("\n").slice(1).join("\n").slice(0, 40))).toEqual(["late\n\nWhen you're done, give your result by", "You ended without calling the tool `answe", "You ended without calling the tool `answe"].map((x) => x.slice(0, 40)));
  Pretend.model = async (s) => s.says("never");
  await t.call({ script: `return await agent("never", ${S})` });
  expect((await t.news(1)).m.content).toContain("Workflow w2 failed after 1 subagent, 0 s, 1k tokens: Error: it gave no answer in the form of the schema");
  expect(Pretend.all).toHaveLength(2);
  Pretend.model = async (s) => { const r = await s.calls("answer", { answer: ["x".repeat(70_000)] }); expect(r.content[0].text).toStartWith("That is too long: 70"); await s.calls("answer", { answer: ["x"] }); };
  await t.call({ script: 'return await agent("list", { schema: { type: "array", items: { type: "string" } } })' });
  expect((await t.news(2)).m.content).toEndWith('\n["x"]');
  expect(t.agents.helpers.list().at(-1)).toMatchObject({ state: "done", answer: '["x"]' });
  await t.call({ script: 'return await agent("odd", { schema: "text" })' });
  expect((await t.news(3)).m.content).toContain("schema must be a JSON Schema");
});

test("what went wrong is said: mistakes at once, null with its reason, calls that nobody waited for, a long result in a file", async () => {
  const t = make();
  await t.ready();
  const bad = await t.call({ script: "const a = 1;\nreturn a.b.c;" });
  expect([bad.isError, bad.text.split("\n")[0]]).toEqual([true, expect.stringMatching(/^Workflow w1 failed after 0 subagents, 0 s: TypeError: .* \(line \d+ of the script\)$/)]);
  expect((await t.call({ script: "return 1" })).text).toEndWith("not by the user):\n1");
  expect(t.call({ script: " " })).rejects.toThrow("script is empty");
  expect(t.call({ script: "return 1", args: "x".repeat(300_000) })).rejects.toThrow("too long");
  Pretend.model = async (s, p) => { if (p === "bad") throw new Error("no model"); s.says("x".repeat(p === "long" ? 20_000 : 3)); };
  await t.call({ script: 'agent("lost"); await agent("first"); return parallel([() => agent("bad"), () => agent("long"), () => null.x])' });
  const { content, details } = (await t.news()).m;
  expect(content).toContain("Not all of it worked (null in the result):\n- parallel, 3: ");
  expect(content).toContain("- parallel, 1: no model");
  const file = /\[Cut here: [\d,]+ more characters\. All of it: (.+)\]$/.exec(content)![1]!;
  expect(JSON.parse(readFileSync(file, "utf8"))).toEqual([null, "x".repeat(20_000), null]);
  expect(details.said[0]).toContain("2 without a result");
  expect(t.sent).toHaveLength(1);
});

test("one at a time, and ended by the model, by the user, or a single subagent of it", async () => {
  const t = make(), free = slow();
  await t.ready();
  const script = 'phase("All"); return await parallel([1, 2, 3, 4, 5].map((n) => () => agent("n" + n)))';
  await t.call({ script });
  await until(() => free.length === 3);
  expect(t.call({ script })).rejects.toThrow(/^Workflow w1 \(All\) still runs: 3 running, 2 waiting\. Only one can run at a time\./);
  expect((await t.call({ id: "w1" }, "task_stop")).text).toStartWith("Stopped workflow w1 and all its subagents after 5 subagents, ");
  expect(t.agents.helpers.running()).toEqual([]);
  expect(Pretend.all).toHaveLength(3);
  expect((await t.call({ id: "w1" }, "task_stop")).text).toBe("Workflow w1 doesn't run any more: it was stopped.");
  expect(t.call({ id: "w9" }, "task_stop")).rejects.toThrow('There is no workflow "w9"');
  await t.call({ script });
  await until(() => free.length === 6);
  // Only this one is null then.
  await t.agents.stopByUser(t.agents.helpers.running()[0]!);
  await until(() => free.length === 7);
  expect(look.flowNow(t.flows.running!)).toStartWith("All: 1 failed, 3 running, 1 waiting");
  expect(await t.follow.end("w2")).toBeUndefined();
  await sleep(400);
  expect(t.sent.map((s) => [s.m.content, s.o.triggerTurn])).toEqual([["[The user stopped workflow w2 and all its subagents. Its task is not done: All]", false]]);
  expect(t.flows.running).toBeUndefined();
  // Another one can begin at once.
  expect((await t.call({ script: "return 2" })).text).toEndWith("\n2");
});

test("it ends with the session, and the next one says so; after /reload it's said as news", async () => {
  const t = make(), free = slow();
  await t.ready();
  await t.call({ script: '// Long work\nawait parallel([1, 2].map((n) => () => agent("n" + n)))' });
  await until(() => free.length === 2);
  await t.close("new");
  expect(t.agents.helpers.running()).toEqual([]);
  expect(t.entries).toEqual([{ type: "custom", customType: "hic-workflow", data: { id: "w1", title: "Long work", call: "call-1", state: "running", at: expect.any(Number), ms: expect.any(Number), tokens: expect.any(Number), closed: true, count: { total: 2, done: 0, failed: 0, running: 2, waiting: 0 }, tree: expect.any(Array) } }]);
  expect(t.entries[0]!.data.tree.map((n: Json) => n.id)).toEqual(["g1", "g1.1", "h1", "g1.2", "h2"]);
  const again = make({ dir: t.dir, branch: t.entries, reason: "resume" });
  expect(again.flows.on).toBe(true); // this pi is known by now
  expect(again.sent.map((s) => [s.m.content.split("\n")[1], s.m.details.said, s.o.triggerTurn])).toEqual([["- w1: Long work (0 of 2 subagents were done)", ["○ w1, Long work: stopped when pi closed, 0 of 2 subagents were done"], false]]);
  // What is left of it is in the list again, with its tree.
  expect(again.flows.list().map((f) => [f.id, f.state])).toEqual([["w1", "stopped"]]);
  again.follow.tell();
  expect(again.said.at(-1)!.list).toEqual([{ id: "w1", task: "Long work", state: "stopped", ms: expect.any(Number), steps: 2, tokens: expect.any(Number), background: true, call: "t.call-1", flow: { total: 2, done: 0, failed: 2, running: 0, waiting: 0 } }]);
  again.follow.look("L", "w1");
  expect(again.said.at(-1)).toMatchObject({ id: "w1", tree: [{ kind: "parallel", state: "stopped" }, { kind: "item", state: "stopped" }, { kind: "helper", title: "n1", state: "stopped" }, { kind: "item" }, { kind: "helper" }] });
  expect(make({ dir: t.dir, branch: [...t.entries, { type: "custom_message", customType: NEWS, details: { workflows: true } }] }).sent).toEqual([]);
  await again.call({ script: 'await agent("n")' });
  await until(() => free.length === 3);
  expect(again.flows.running!.id).toBe("w2");
  await again.close("reload");
  const after = make({ dir: t.dir, reason: "reload" });
  expect((await after.news()).m.content).toContain("Workflow w2 was stopped after 1 subagent, 0 s, 1k tokens, as pi loaded its packages again (/reload). 0 of 1 subagents were done, and their answers are gone.");
  expect(after.flows.list().map((f) => [f.id, f.state])).toEqual([["w1", "stopped"], ["w2", "stopped"]]);
});

test("not there: with a pi in which scripts don't work, beside another package's, without subagents, or turned off", async () => {
  codemode.broken = true;
  const t = make();
  await until(() => t.notes.length > 0);
  expect([t.flows.on, t.tools.has("workflow"), t.notes]).toEqual([false, false, ["○ Workflows are off: they don't work with this version of pi. All else of HIC does"]]);
  expect(t.computer.tried("1.0.0-test")).toBe(false);
  codemode.broken = false;
  const other = make({ other: true });
  await sleep(50);
  expect([other.flows.on, other.tools.get("workflow")!.theirs]).toEqual([false, true]);
  for (const off of ["helpers", "workflows"]) {
    const dir = mkdtempSync(join(tmpdir(), "hic-flow-"));
    await Bun.write(join(dir, "hic", "state.json"), JSON.stringify({ [off]: false }));
    const x = make({ dir });
    await sleep(50);
    expect([x.flows.on, x.tools.has("workflow")]).toEqual([false, false]);
  }
  expect(make({ mode: "print" }).tools.has("workflow")).toBe(false);
});

test("on the page: an entry with its phase, its subagents under it, its steps; in /ps two rows", async () => {
  const t = make(), free = slow();
  await t.ready();
  await t.call({ script: '// Try it\nphase("Find"); log("a line"); await agent("one", { label: "first" }); phase("Check"); return await parallel([1, 2, 3, 4].map((n) => () => agent("n" + n)))' });
  await until(() => free.length === 1);
  free[0]!();
  await until(() => free.length === 4);
  await sleep(200);
  const list = t.said.filter((m) => m.t === "agents").at(-1)!.list;
  expect(list[0]).toEqual({ id: "w1", task: "Try it", state: "running", ms: expect.any(Number), steps: 1, tokens: 1000, background: true, call: "t.call-1", flow: { phase: "Check", total: 5, done: 1, failed: 0, running: 3, waiting: 1 } });
  expect(list.slice(1).map((h: Json) => [h.id, h.task, h.workflow])).toEqual([["a1", "first", "w1"], ["a2", "n1", "w1"], ["a3", "n2", "w1"], ["a4", "n3", "w1"]]);
  expect(t.follow.running).toBe(1);
  t.follow.look("L", "w1");
  expect(t.said.at(-1)).toMatchObject({ t: "agent", to: "L", id: "w1", items: [{ kind: "user", text: "Try it" }, { kind: "note", text: "Find" }, { kind: "note", text: "a line" }, { kind: "tool", name: "agent", what: "first", state: "ok" }, { kind: "note", text: "Check" }, { kind: "tool", state: "running" }, { kind: "tool" }, { kind: "tool" }] });
  const f = t.flows.running!, text = look.flowText(f);
  expect(isFlow(f)).toBe(true);
  expect(text).toBe("Find\n- a line\n✓ first, Ours: 0 steps, 0 s\n\nCheck\n● n1, Ours: thinking (0 steps, 0 s)\n● n2, Ours: thinking (0 steps, 0 s)\n● n3, Ours: thinking (0 steps, 0 s)\n○ n4, Ours");
  const view = psView({ ...SCREEN, rows: () => 40, list: () => [flowShown(f, t.agents, t.flows)], done: () => {} });
  expect(view.render(100).join("\n")).toMatch(/→ ● w1 {4}Try it\n {11}Check: 1 done, 3 running, 1 waiting, 0 s/);
  expect(look.flowStatus(f).map((p) => p.text).join("")).toBe("workflow Check: 1 done, 3 running, 1 waiting, 0 s (/ps)");
  for (const x of free) x();
  await until(() => free.length === 5);
  free[4]!();
  await t.news();
  expect(look.flowText(f)).toEndWith('\n\nResult:\n["did: n1","did: n2","did: n3","did: n4"]');
  expect(JSON.stringify([text, look.flowSaid(f), look.flowStatus(f)])).not.toMatch(/[·!]/);
});

/** Each node as "kind title" under its parent's, with where in a pipeline it is. */
const drawnTree = (t: ReturnType<typeof make>): string[] => { const { tree } = treeOf(t.flows.list().at(-1)!), at = new Map<string, number>(); return tree.map((n) => { const d = n.parent === undefined ? 0 : at.get(n.parent)! + 1; at.set(n.id, d); return `${"  ".repeat(d)}${n.kind} ${n.title}${n.step ? ` @${n.step}` : ""} ${n.state}`.replace("  ", "  "); }); };

test("the tree: groups inside of steps, two pipelines at once, and a call after an await, which is never in a wrong place", async () => {
  const t = make();
  await t.ready();
  await t.call({ script: `phase("Look");
    const one = pipeline(["a", "b"], (x) => agent("read " + x), (r, x) => parallel([() => agent("p " + x), () => agent("q " + x)]));
    const two = pipeline([{ file: "c.ts" }], (x) => agent("other"), async (r) => { await null; return agent("late"); });
    await Promise.all([one, two]);
    phase("End"); await agent("last");
    return await parallel([async () => { const r = await agent("in part"); return agent("after"); }, () => 5])` });
  await t.news();
  expect(drawnTree(t)).toEqual([
    "phase Look done",
    "  pipeline  done",
    "    item a @2 done", "      helper read a @1 done", "      parallel  @2 done", "        item p a done", "          helper p a done", "        item q a done", "          helper q a done",
    "    item b @2 done", "      helper read b @1 done", "      parallel  @2 done", "        item p b done", "          helper p b done", "        item q b done", "          helper q b done",
    "  pipeline  done",
    "    item c.ts @1 done", "      helper other @1 done",
    // Nobody can know whose these are: they're in their phase.
    "  helper late done",
    "phase End done", "  helper last done", "  parallel  done", "    item in part done", "      helper in part done", "  helper after done",
  ].map((l) => l));
  const { tree } = treeOf(t.flows.list()[0]!);
  expect(tree.find((n) => n.kind === "pipeline")).toMatchObject({ n: 2, steps: 2, count: { total: 6, done: 6 } });
  expect(new Set(tree.map((n) => n.id)).size).toBe(tree.length);
  expect(wholeTree(tree).map((l) => l.parts.map((p) => p.text).join("")).slice(0, 7).map((l) => l.replace(/ \d+ s$/, " 0 s"))).toEqual(["├ ✓ Look: 8 subagents", "│ ├ ✓ pipeline, 2 items, 2 steps: 6 subagents", "│ │ ├ ✓ a: 3 subagents", "│ │ │ ├ ✓ read a, Ours: 0 steps, 0 s", "│ │ │ └ ✓ parallel, 2 parts: 2 subagents", "│ │ │   ├ ✓ p a, Ours: 0 steps, 0 s", "│ │ │   └ ✓ q a, Ours: 0 steps, 0 s"]);
});

test("ending one subagent of it, at work or waiting: null in its place, and the rest goes on; its steps can be opened later", async () => {
  const t = make(), free = slow();
  await t.ready();
  await t.call({ script: 'return await parallel([1, 2, 3, 4, 5].map((n) => () => agent("n" + n)))' });
  await until(() => free.length === 3);
  const f = t.flows.running!;
  expect(await t.flows.stopPart(f, "h5")).toBe(true);
  expect(await t.flows.stopPart(f, "h1")).toBe(true);
  await until(() => free.length === 4);
  expect(treeOf(f).tree.filter((n) => n.kind !== "helper").map((n) => n.state)).toEqual(["running", "stopped", "running", "running", "running", "stopped"]);
  expect(treeOf(f).tree.find((n) => n.id === "g1.5")!.error).toBe("the user stopped this subagent");
  for (const x of free) x();
  const { content } = (await t.news()).m;
  expect(content).toEndWith('\n[null,"did: n2","did: n3","did: n4",null]');
  expect(content).toContain("- parallel, 5: the user stopped this subagent");
  expect(t.flows.steps("a2")!.items).toMatchObject([{ kind: "user" }, { kind: "text", text: "did: n2" }]);
  // Also on the page, when the list no longer has it.
  (t.agents.helpers as Json).list = () => [];
  t.follow.look("L", "a2");
  expect(t.said.at(-1)).toMatchObject({ t: "agent", to: "L", id: "a2", items: [{ kind: "user" }, { kind: "text" }] });
  t.follow.look("M", "a99");
  expect(t.said.at(-1)).toEqual({ t: "agent", to: "M", gone: true });
});

test("200 subagents: a few lines in short, all of them opened, and what a page gets fits in one message", async () => {
  const t = make();
  await t.ready();
  Pretend.model = async (s) => s.says("x".repeat(3000));
  await t.call({ script: 'phase("Many"); const r = await parallel(Array.from({ length: 199 }, (_, i) => () => agent("n".repeat(300) + i, { label: "name " + i + "é".repeat(70) }))); phase("Then"); await agent("one"); return r.length' });
  await until(() => t.sent.length > 0, 20_000);
  const f = t.flows.list()[0]!, { tree } = treeOf(f), text = (ls: Json[]) => ls.map((l) => l.parts.map((p: Json) => p.text).join(""));
  expect(tree).toHaveLength(402);
  expect(text(shortTree(tree))).toEqual(["├ ✓ Many: 199 subagents", "└ ✓ Then: 1 subagent"]);
  expect(wholeTree(tree)).toHaveLength(203);
  // As it was in the middle: two phases of the past, a hundred parts, three at work.
  const mid = tree.map((n) => (["h100", "h101", "h102", "g1.100", "g1.101", "g1.102", "g1", "p1"].includes(n.id) ? { ...n, state: "running" as const } : n));
  expect(text(shortTree(mid)).length).toBeLessThanOrEqual(11);
  expect(text(shortTree(mid)).filter((l) => l.includes("name 10") || l.includes("name 99"))).toHaveLength(3);
  t.follow.look("L", "w1");
  const m = t.said.at(-1)!;
  expect(Buffer.byteLength(JSON.stringify(m))).toBeLessThan(240_000);
  expect(m.treeCut).toBeUndefined();
  expect(m.tree).toHaveLength(402);
  const cut = treeOf(f, (s) => s, 300, 40_000);
  expect(cut.cut).toBe(true);
  expect(cut.tree.length).toBeLessThanOrEqual(300);
  expect(cut.tree.every((n) => n.parent === undefined || cut.tree.some((x) => x.id === n.parent))).toBe(true);
  // (All of the last phase is still there.)
  expect(cut.tree.map((n) => n.id)).toContain("h200");
  expect(Buffer.byteLength(JSON.stringify(t.entries.at(-1)))).toBeLessThan(60_000);
}, 30_000);

test("/ps: the tree, a subagent of it with its steps, back again, and x for the one that is marked", async () => {
  const t = make(), free = slow();
  await t.ready();
  await t.call({ script: '// Try it\nphase("Find"); return await parallel([1, 2, 3, 4].map((n) => () => agent("n" + n)))' });
  await until(() => free.length === 3);
  const f = t.flows.running!, stopped: string[] = [];
  for (const width of [60, 100]) {
    const flows = { stopByUser: async (x: { id: string }) => { stopped.push(x.id); return true; }, stopPart: async (_: unknown, n: string) => { stopped.push(n); return true; }, steps: () => undefined };
    const view = psView({ ...SCREEN, rows: () => 24, list: () => [flowShown(f, t.agents, flows as never)], done: () => {} });
    const shown = () => { const all = view.render(width); expect(all.length).toBeLessThanOrEqual(24); expect(all.every((l) => Bun.stringWidth(l) <= width)).toBe(true); return all.join("\n"); };
    expect(shown()).toContain("confirm tree");
    view.handleInput("confirm");
    expect(shown()).toMatch(/→ ● w1 {4}Try it\n.*Find: 3 running, 1 waiting[^]*└ ● Find: 3 running, 1 waiting\n {5}└ ● parallel, 4 parts\n[^]*├ ● n1, Ours: thinking[^]*└ ○ n4, Ours\n/);
    for (let i = 0; i < 2; i++) view.handleInput("down");
    expect(shown()).toMatch(/→ {5}├ ● n2/);
    view.handleInput("confirm");
    expect(shown()).toMatch(/● a2 {2}n2\n {3}Works: 0 steps[^]*Task: n2/);
    view.handleInput("cancel");
    view.handleInput("x"); view.handleInput("x");
    for (let i = 0; i < 9; i++) view.handleInput("down");
    view.handleInput("confirm");
    expect(shown()).toMatch(/Waits for its turn[^]*It has done nothing yet/);
    view.handleInput("cancel");
    for (let i = 0; i < 9; i++) view.handleInput("up");
    view.handleInput("x"); view.handleInput("x");
    expect(stopped.splice(0)).toEqual(["h2", "w1"]);
    view.handleInput("confirm");
    expect(shown()).toContain("● n3, Ours: thinking");
    view.handleInput("cancel"); view.handleInput("cancel");
    expect(shown()).toContain("Subagents and commands in the background");
  }
});

test("more at once if the user wants it, up to 8; another subagent isn't let in for that", async () => {
  for (const [asked, runs] of [[6, 6], [50, 8], [1, 1], ["x", 3]] as const) {
    const t = make();
    await t.ready();
    const free = slow();
    await t.call({ at_once: asked, script: 'return await parallel(Array.from({ length: 9 }, (_, i) => () => agent("p" + i, { label: "p" + i })))' });
    await until(() => free.length === runs);
    await sleep(30);
    expect(t.agents.helpers.list().filter((h) => h.state === "running").length).toBe(runs);
    if (asked === 6) {
      const other = await t.agents.start({ prompt: "alone", call: "c" }, { modelRegistry: { getAvailable: () => [MODEL] }, model: MODEL, cwd: t.dir, isProjectTrusted: () => true, tools: [] } as never);
      expect(other.state).toBe("waiting");
    }
    await t.flows.stopByUser(t.flows.running!);
  }
});

test("the user's number: kept on this computer, counts at once also for a workflow that runs, unless that has one of its own", async () => {
  const t = make(), script = 'return await parallel(Array.from({ length: 9 }, (_, i) => () => agent("p" + i)))', works = () => t.agents.helpers.list().filter((h) => h.state === "running").length;
  await t.ready();
  expect(t.computer.atOnce()).toBe(3);
  const free = slow(), set = (n: number) => { t.computer.setAtOnce(n); t.agents.helpers.next(); t.flows.more(); };
  await t.call({ script });
  await until(() => works() === 3);
  set(6);
  await until(() => works() === 6);
  // With fewer nobody is stopped; they only end one after the other.
  set(2);
  await sleep(20);
  expect(works()).toBe(6);
  for (const go of free.splice(0, 4)) go();
  await sleep(50);
  expect(works()).toBe(2);
  await t.flows.stopByUser(t.flows.running!);
  await t.call({ script, at_once: 5 });
  await until(() => works() === 5);
  await t.flows.stopByUser(t.flows.running!);
  expect(new Computer(t.computer.file).atOnce()).toBe(2);
  expect(t.computer.helpers()).toBe(true);
  for (const [kept, is] of [["{\"at_once\":50}", 8], ["{\"at_once\":0}", 1], ["{\"at_once\":\"6\"}", 3], ["true", 3], ["{}", 3]] as const) { writeFileSync(t.computer.file, `{"helpers":${kept}}`); expect([kept, t.computer.atOnce(), t.computer.helpers()]).toEqual([kept, is, true]); }
});

test("what thinks in each subagent is in the tree from the beginning, by the name of our model and as much as it can think; also after pi was opened again", async () => {
  const t = make({ model: { ...MODEL, reasoning: true } });
  await t.ready();
  const free = slow();
  await t.call({ script: 'return await parallel([() => agent("a", { label: "a" }), () => agent("b", { label: "b" }), () => agent("c", { label: "c" }), () => agent("d", { label: "d", agent: "reviewer" })])' });
  await until(() => free.length === 3);
  const f = t.flows.running!, minds = () => treeOf(f).tree.filter((n) => n.kind === "helper").map((n) => [n.state, n.model, n.level]);
  expect(minds()).toEqual([...Array(3).fill(["running", "Ours", "low"]), ["waiting", "Ours", "high"]]);
  expect(wholeTree(treeOf(f).tree).at(-1)!.parts.map((p) => p.text).join("")).toEndWith("○ d, Ours (high)");
  Object.assign(t.agents.helpers.list()[0]!, { speed: 61, writes: "thoughts" });
  expect(shortTree(treeOf(f).tree).map((l) => l.parts.map((p) => p.text).join("")).find((l) => l.includes(" a,"))).toMatch(/● a, Ours \(low\): thinking \(0 steps, \d s, 61 tok\/s\)$/);
  t.follow.tell();
  expect(t.said.findLast((m) => m.t === "agents")!.list.find((h: Json) => h.id === "a1")).toMatchObject({ model: "Ours", level: "low", speed: 61 });
  // Not while it writes nothing.
  delete t.agents.helpers.list()[0]!.writes;
  expect(shortTree(treeOf(f).tree).map((l) => l.parts.map((p) => p.text).join("")).find((l) => l.includes(" a,"))).toMatch(/● a, Ours \(low\): thinking \(0 steps, \d s\)$/);
  await until(() => { for (const go of free.splice(0)) go(); return t.entries.length > 0; });
  expect(t.entries[0]!.data.tree.filter((n: Json) => n.kind === "helper").map((n: Json) => [n.model, n.level])).toEqual([["Ours", "low"], ["Ours", "low"], ["Ours", "low"], ["Ours", "high"]]);
});

test("the guide: its examples are what the tools take, and both tools tell to read it first", async () => {
  const text = readFileSync(join(import.meta.dir, "../hic-subagents/skills/subagents/SKILL.md"), "utf8"), t = make();
  await t.ready();
  const all = [...text.matchAll(/```json\n([\s\S]*?)```/g), ...text.matchAll(/`(\{"[^`]*\})`/g)].map((m) => JSON.parse(m[1]!) as Json);
  // Those for `message` stand within the lines, and have no prompt.
  for (const [name, count] of [["agent", 4], ["message", 2]] as const) {
    const { properties, required = [] } = t.tools.get(name)!.parameters, examples = all.filter((e) => ("prompt" in e) === (name === "agent"));
    expect([name, examples.length]).toEqual([name, count]);
    for (const e of examples) { for (const need of required) expect(e).toHaveProperty(need); for (const [k, v] of Object.entries(e)) expect([k, properties[k]?.type]).toEqual([k, typeof v]); }
  }
  await t.call({ script: /```js\n([\s\S]*?)```/.exec(text)![1]!, args: { matter: "the parser" } });
  const { m } = await t.news();
  expect(m.content).toContain("Workflow w1 is done (4 subagents");
  expect(m.content).toContain("against a rewrite:\ndid: The matter: the parser");
  for (const name of ["agent", "workflow"]) expect(t.tools.get(name)!.description).toContain("read the skill `subagents`");
  expect(text.split("\n").length).toBeLessThan(130);
});

test("in a workflow: roles with a system prompt, and branches that share the conversation as it was, also with a schema", async () => {
  const branch: Json[] = [{ type: "message", id: "m1", message: { role: "user", content: [{ type: "text", text: "We want blue." }] } }, { type: "message", id: "m2", message: { role: "assistant", content: [{ type: "toolCall", id: "call-1", name: "workflow", arguments: {} }], stopReason: "toolUse" } }];
  const t = make({ branch }), all: Json[] = [];
  await t.ready();
  Pretend.all = [];
  let n = 0;
  Pretend.model = async (s, p) => {
    all.push([p.split("\n")[0], s.o.resourceLoader.o.systemPromptOverride(), s.o.sessionManager.entries.map((e: Json) => e.id ?? "")]);
    // The conversation goes on meanwhile.
    branch.push({ type: "message", id: `later${branch.length}`, message: { role: "user", content: [] } });
    if (p.startsWith("Is it")) { s.says("Yes, I think"); return; }
    if (p.startsWith("Your last message")) { s.says(++n === 1 ? '```json\n{"real": "yes"}\n```' : '{"real": true}'); return; }
    s.says(`did: ${p}`);
  };
  await t.call({ script: 'const a = await agent("Judge it", { system: "You are a judge." }); const [b, c] = await parallel([() => agent("Go on", { fork: true }), () => agent("Is it", { fork: true, schema: { type: "object", properties: { real: { type: "boolean" } }, required: ["real"] } })]); let no; try { await agent("x", { fork: true, system: "y" }); } catch (e) { no = e.message; } return { a, b, c, no };' });
  const { m } = await t.news();
  expect(m.content).toContain(JSON.stringify({ a: "did: Judge it", b: "did: Go on", c: { real: true }, no: "A branch (fork) keeps your own system prompt and tools. Leave out `system` and `agent`, or leave out `fork` for a fresh subagent." }));
  expect(all[0]!.slice(0, 2)).toEqual(["Judge it", "You are a judge."]);
  for (const x of all.slice(1)) { expect(x[1]).toBeUndefined(); expect(x[2].slice(0, 2)).toEqual(["m1", "e2"]); expect(x[2].join()).not.toContain("later"); }
  // No tool that the conversation didn't have.
  expect(Pretend.all.at(-1)!.o.tools).not.toContain("answer");
});
