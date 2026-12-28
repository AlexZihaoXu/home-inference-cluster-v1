// The base and its parts: how they find each other, what each does without the others, and that together they're what one package was.

import { afterEach, expect, test } from "bun:test";
import { readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { Pretend, type Json } from "./pi.ts";
import { ALL, installed, PARTS, Whole } from "./whole.ts";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const until = async (f: () => unknown, ms = 5000) => { for (const end = Date.now() + ms; Date.now() < end; await sleep(10)) if (f()) return; throw new Error("timed out"); };
const all: Whole[] = [], dirs: string[] = [];
afterEach(async () => {
  for (const w of all.splice(0)) await w.close();
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
  for (const p of PARTS) delete (globalThis as Json)[Symbol.for(`${p}.told`)];
});
const folder = (names: readonly string[], old: readonly string[] = []) => { const d = installed(names, old); dirs.push(d); return d; };
async function pi(names: readonly string[], o: { old?: string[]; mode?: string } = {}) {
  const w = await new Whole(o.mode).packages(folder(names, o.old), names);
  all.push(w);
  await w.begin();
  if (names.includes("hic-core") && names.includes("hic-subagents") && !o.old && (o.mode ?? "rpc") === "rpc") await until(() => w.tools.has("workflow"));
  return w;
}
const added = (w: Whole) => w.active.slice(4);
const about = (w: Whole, name: string): string => w.commands.get(name)!.description;
const OFF = (n: string) => `${n} is off: it needs the package hic-core in the same version. Try /reload, or run HIC's setup command again`;

// (tools.json was made by 1.21.3, the last version that was one package, and has the three for runs beside the conversation since. A tool or a word that changes on purpose changes it there too.)
test("all of them together: the tools of the one package, word for word and in its order, and its commands", async () => {
  const w = await pi(ALL), was = JSON.parse(readFileSync(join(import.meta.dir, "tools.json"), "utf8")) as Json;
  // As text: a branch helper repeats the tools as they were sent, so also the order of what is in them counts.
  expect(w.said().map((t) => JSON.stringify(t))).toEqual(was.tools.map((t: Json) => JSON.stringify(t)));
  expect(Object.fromEntries([...w.commands].map(([n, c]) => [n, c.description]))).toEqual(was.commands);
  expect(w.commands.get("hic")!.getArgumentCompletions("").map((x: Json) => x.value)).toEqual(["subagents", "remove"]);
  expect([w.notes, w.wrong]).toEqual([[], []]);
});

test("they find each other whichever comes first", async () => {
  const names = ["hic-core", "hic-subagents", "hic-background-tasks"], orders = names.flatMap((a) => names.filter((b) => b !== a).map((b) => [a, b, names.find((c) => c !== a && c !== b)!]));
  for (const order of [...orders, [...PARTS, "hic-core"], [...PARTS.slice(0, 2), "hic-core", ...PARTS.slice(2)].reverse()]) {
    const w = await pi(order), jobs = order.includes("hic-cron") ? ["schedule"] : [], ends = ["agent", "message", "task_stop", "run_context", "run_decide", "monitor", ...jobs, "workflow"];
    expect([order, added(w).slice(-ends.length), w.notes, w.wrong]).toEqual([order, ends, [], []]);
    expect(about(w, "ps")).toBe(`Commands in the background, subagents${jobs.length > 0 ? ", workflows and scheduled jobs" : " and workflows"}: see what they do, write to a subagent, stop them`);
  }
});

test("the base alone: no tools, no /ps, nothing of the parts in /hic, and nothing goes wrong", async () => {
  const w = await pi(["hic-core"]);
  expect([added(w), [...w.commands.keys()], w.notes, about(w, "hic")]).toEqual([[], ["remote-control", "remote-control-off", "hic"], [], "HIC on this computer: remote control, remove"]);
  expect(w.commands.get("hic")!.getArgumentCompletions("").map((x: Json) => x.value)).toEqual(["remove"]);
  for (const e of ["input", "agent_start", "turn_end", "session_compact", "session_tree", "agent_settled"]) await w.emit(e, { source: "interactive", streamingBehavior: "steer", message: {} });
  await w.emit("before_agent_start", {});
  await w.emit("tool_call", { toolCallId: "1" });
  await w.emit("agent_before_settle", {});
  expect(w.wrong).toEqual([]);
});

test("each part alone with the base: its tools, task_stop by what there is, and /ps if there's something to see", async () => {
  const stop = (w: Whole) => { const t = w.tools.get("task_stop"); return t && [t.description, t.parameters.properties.id.description]; };
  const back = await pi(["hic-core", "hic-background-tasks"]), agents = await pi(["hic-core", "hic-subagents"]);
  expect(added(back)).toEqual(["task_stop", "monitor"]);
  expect(back.tools.get("bash")!.parameters.properties).toHaveProperty("run_in_background");
  expect(stop(back)).toEqual(["Stop a command that runs in the background, with everything it started. Also ends a monitor.", 'The id of the background command or the monitor, for example "bg-1"']);
  expect(about(back, "ps")).toBe("Commands in the background: see what they write, stop them");
  expect(added(agents)).toEqual(["agent", "message", "task_stop", "workflow"]);
  expect([agents.tools.has("bash"), stop(agents), about(agents, "hic")]).toEqual([false, ["Stop a subagent or a workflow.", 'The id of what to stop, for example "a1" or "w1"'], "HIC on this computer: remote control, how many subagents work at once, remove"]);
  expect(about(agents, "ps")).toBe("Subagents and workflows: see what they do, write to a subagent, stop them");
  expect(agents.call("task_stop", { id: "bg-1" })).rejects.toThrow('There is no subagent or workflow "bg-1".');
  for (const [part, tools] of [["hic-todos", ["todo_write"]], ["hic-artifacts", ["artifact"]], ["hic-notify", ["notify", "notification_settings"]]] as const) {
    const w = await pi(["hic-core", part]);
    expect([added(w), w.commands.has("ps"), w.notes, w.wrong]).toEqual([[...tools], false, [], []]);
  }
});

test("news and task_stop work with subagents alone, and with commands alone", async () => {
  const agents = await pi(["hic-core", "hic-subagents"]);
  expect(await agents.call("agent", { prompt: "Look", run_in_background: true })).toContain("Subagent a1 works in the background.");
  await until(() => agents.sent.length === 1);
  expect(agents.sent[0]!.m).toMatchObject({ customType: "hic-background", content: expect.stringMatching(/^\[This comes from your subagents, not from the user\]\n\nSubagent a1/) });
  expect(await agents.call("task_stop", { id: "a1" })).toStartWith("Subagent a1 isn't at work any more");
  const back = await pi(["hic-core", "hic-background-tasks"]);
  await back.call("bash", { command: "sleep 1.7", run_in_background: true });
  expect(back.status.get("hic-background")).toBe("1 running (/ps)");
  await until(() => back.sent.length === 1);
  expect([back.sent[0]!.m.content.split("\n")[0], back.status.get("hic-background")]).toEqual(["[This comes from background commands, not from the user]", undefined]);
});

test("a subagent asks the main agent while that waits for it: pi's own turns carry the question, the reminder before the to-do list's, and the end", async () => {
  const w = await pi(["hic-core", "hic-subagents", "hic-todos"]), was = Pretend.model;
  let turn = 0;
  Pretend.model = async (s, text) => { if (++turn % 2 === 1) { await s.calls("message", { to: "main", text: "Which port?", needs_reply: true }); s.says("..."); } else s.says(`went on: ${text.split("\n")[0]}`); };
  try {
    await w.emit("agent_start");
    await w.call("todo_write", { todos: [{ content: "Look", activeForm: "Looking", status: "in_progress" }] });
    await w.emit("turn_end", { message: { role: "assistant" }, toolResults: [{ toolName: "read" }], outcome: "completed" });
    expect(await w.call("agent", { prompt: "Look" })).toStartWith("This call ends early, so that you can answer a question of subagent a1.");
    expect(w.sent).toEqual([]);
    await w.emit("turn_end", { message: { role: "assistant" }, toolResults: [{ toolName: "agent" }], outcome: "completed" });
    expect(w.sent.at(-1)!.m.content).toStartWith("[This comes from your subagents, not from the user]\n\nSubagent a1 (task: Look) asks you something. Question q1 needs your reply:\n> Which port?");
    const settles = async () => (await w.emit("agent_before_settle", { outcome: "completed", entries: [] })).find(Boolean) as Json | undefined;
    expect((await settles())!.entries.map((e: Json) => [e.customType, e.content.includes("Question q1 from subagent a1")])).toEqual([["hic-message", true]]);
    expect((await settles())?.entries[0].customType).not.toBe("hic-message");
    await w.emit("agent_settled", { aborted: false });
    await until(() => w.sent.length === 2);
    expect(w.sent[1]!.m.content).toContain("went on: No reply comes to your question q1: the main agent ended its turn without one.");
    expect([w.notes, w.wrong]).toEqual([[], []]);
  } finally { Pretend.model = was; }
});

test("without the base, or with one of another version, a part has no tools and says so once", async () => {
  for (const p of PARTS) {
    const alone = await pi([p]), base = await pi([p, "hic-core"], { old: ["hic-core"] });
    expect([added(alone), alone.commands.size, alone.notes, alone.wrong]).toEqual([[], 0, [OFF(p)], []]);
    // (It was said in this process.)
    expect([added(base), base.commands.has("ps"), base.notes, base.wrong]).toEqual([[], false, [], []]);
  }
  const w = await pi(["hic-core", ...PARTS], { old: ["hic-todos"] });
  expect([w.tools.has("todo_write"), w.tools.has("agent"), w.notes]).toEqual([false, true, []]); // said above
  delete (globalThis as Json)[Symbol.for("hic-todos.told")];
  expect((await pi(["hic-core", "hic-todos"], { old: ["hic-todos"] })).notes).toEqual([OFF("hic-todos")]);
});

test("scheduled jobs need subagents: with them their three tools, before that of workflows, and without them one line that says so", async () => {
  const w = await pi(["hic-core", "hic-cron", "hic-subagents"]), alone = await pi(["hic-core", "hic-cron"]);
  expect([added(w), w.notes, w.wrong]).toEqual([["agent", "message", "task_stop", "run_context", "run_decide", "schedule", "workflow"], [], []]);
  expect([added(alone), alone.commands.has("ps"), alone.notes, alone.wrong]).toEqual([[], false, ["hic-cron is off: it needs the package hic-subagents in the same version. Run HIC's setup command again and choose Subagents too"], []]);
  expect((await pi(["hic-core", "hic-cron", "hic-subagents"], { old: ["hic-subagents"] })).tools.has("schedule")).toBe(false);
});

test("in print mode nothing runs beside the conversation, and what needs only the key is there", async () => {
  const w = await pi(ALL, { mode: "print" }), none = await pi(["hic-subagents"], { mode: "print" });
  expect(added(w)).toEqual(["todo_write", "artifact", "notify", "notification_settings"]);
  expect([w.wrong, none.notes]).toEqual([[], []]);
});

test("over /reload a command goes on and news aren't lost, also those of the other part", async () => {
  const w = await pi(ALL), dir = folder(ALL);
  await w.call("bash", { command: "sleep 2.5; echo done", run_in_background: true });
  // It ends while pi works, so nobody has been told when the packages are loaded again.
  await w.emit("agent_start");
  await w.call("agent", { prompt: "Look", run_in_background: true });
  await sleep(300);
  expect(w.sent).toEqual([]);
  await w.reload(dir, [...ALL].reverse());
  expect(w.status.get("hic-background")).toBe("1 running (/ps)");
  await until(() => w.sent.length === 2);
  expect(w.sent.map((s) => s.m.details.ids)).toEqual([["a1"], ["bg-1"]]);
  expect([w.notes, w.wrong]).toEqual([[], []]);
});

test("after /reload the tools come in the same order, or the server would read the conversation again; old steps are drawn before they're there, also with the names from 1.23", async () => {
  const w = await pi(ALL), dir = folder(ALL), names = () => [...w.tools.keys()];
  await until(() => w.tools.has("workflow"));
  // The first time that a computer has this version of pi, `workflow` is tried first and comes last. Not later.
  const rest = () => names().filter((n) => n !== "workflow"), first = rest();
  await w.reload(dir, ALL);
  await until(() => w.tools.has("workflow"));
  expect(rest()).toEqual(first);
  const before = names();
  await w.reload(dir, ALL);
  expect(names()).toEqual(before);
  expect(before.slice(-9)).toEqual(["agent", "message", "task_stop", "workflow", "bash", "run_context", "run_decide", "monitor", "schedule"]);
  expect([w.early!.tools.includes("agent"), w.early!.tools.includes("workflow"), w.early!.drawn]).toEqual([false, false, ["agent", "message", "workflow", "run_decide", "job_context", "job_decide"]]);
  expect(w.wrong).toEqual([]);
});

test("two sessions, one after the other, in the same process", async () => {
  const dir = folder(ALL), one = await new Whole().packages(dir, ALL);
  await one.begin();
  await one.call("bash", { command: "sleep 99", run_in_background: true });
  await one.close("new");
  expect(one.entries.map((e) => e.customType)).toEqual(["hic-background-closed"]);
  const two = await new Whole().packages(dir, ALL);
  all.push(two);
  await two.begin("new");
  await until(() => two.tools.has("workflow"));
  expect([two.status.get("hic-background"), two.said().length, two.notes, two.wrong]).toEqual([undefined, 13, [], []]);
});
