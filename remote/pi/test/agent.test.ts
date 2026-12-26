// The tool `agent` in a pretend pi: how a helper is made, what it may do, and what the model and the user are told of it.

import { afterEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { baseOf } from "./base.ts";
import { Pretend, usage, type Json } from "./pi.ts";
import { Computer } from "../hic-core/src/computer.ts";
const { NEWS } = await import("../hic-core/src/mailbox.ts"), { Background } = await import("../hic-background-tasks/src/background.ts");
const { AgentTool } = await import("../hic-subagents/src/agent.ts");
const tell = await import("../hic-subagents/src/tell.ts");

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const until = async (f: () => unknown, ms = 5000) => { for (const end = Date.now() + ms; Date.now() < end; await sleep(10)) if (f()) return; throw new Error("timed out"); };
const all: { close: (reason: string) => Promise<void> }[] = [];
afterEach(async () => { for (const x of all.splice(0)) await x.close("quit"); Pretend.model = async (s, t) => s.says(`did: ${t}`); Pretend.all = []; });
const MODEL = { provider: "hic", id: "ours", name: "Ours", contextWindow: 300_000 };

function make(o: { mode?: string; tools?: string[]; other?: boolean; block?: (name: string, a: Json) => string | undefined; branch?: Json[]; reason?: string; dir?: string; confirm?: boolean; ui?: boolean; helpers?: boolean } = {}) {
  const dir = o.dir ?? mkdtempSync(join(tmpdir(), "hic-agent-")), tools = new Map<string, Json>(), sent: { m: Json; o: Json }[] = [], entries: Json[] = [], status: (string | undefined)[] = [], notes: string[] = [], used: Json[] = [], ran: [string, Json][] = [], asked: string[] = [];
  const active = o.tools ?? ["read", "bash", "edit"];
  for (const name of ["read", "edit", "web_search", "subagent", "ask_user"]) tools.set(name, { name, description: `${name}.`, parameters: { type: "object", properties: {} }, execute: async (_: string, a: Json) => ({ content: [{ type: "text", text: `${name} ${JSON.stringify(a)}` }] }) });
  if (o.other) tools.set("agent", { name: "agent", theirs: true });
  const pi: Json = {
    registerTool: (t: Json) => { tools.set(t.name, t); if (!active.includes(t.name)) active.push(t.name); }, getActiveTools: () => active, getAllTools: () => [{ name: "bash", sourceInfo: { source: "builtin" } }, ...[...tools.values()].filter((t) => t.name !== "bash")], getSettings: () => ({ packages: ["x"], theme: "dark" }),
    sendMessage: (m: Json, how: Json) => sent.push({ m, o: how }), appendEntry: (customType: string, data: Json) => entries.push({ type: "custom", customType, data }), appendUsage: (u: Json) => used.push(u),
  };
  const registry = { runtime: { streamSimple: () => {} }, find: (p: string, id: string) => (p === MODEL.provider && id === MODEL.id ? MODEL : undefined), getAvailable: () => [MODEL, { provider: "far", id: "big", name: "Big", contextWindow: 100_000 }] };
  const ctx: Json = {
    mode: o.mode ?? "tui", hasUI: o.ui !== false, cwd: join(dir, "work"), isIdle: () => true, isProjectTrusted: () => true, model: MODEL, thinkingLevel: "low", modelRegistry: registry,
    sessionManager: { getSessionId: () => "s1", getBranch: () => o.branch ?? [], getHeader: () => ({ type: "session", version: 3, id: "s1" }) }, getContextUsage: () => ({ tokens: 150_000 }),
    ui: { theme: { fg: (_: string, t: string) => t }, setStatus: (_: string, t: string | undefined) => status.push(t), notify: (t: string) => notes.push(t), confirm: async (t: string) => { asked.push(t); return o.confirm === true; } },
  };
  const computer = new Computer(join(dir, "agent", "hic", "state.json"));
  const base = baseOf(pi, { background: { count: () => b.programs.running().length, stop: (id: string) => b.stop(id) }, agents: { count: () => agents.helpers.running().length, stop: (id: string) => agents.stopById(id) } }), { mail, runs } = base;
  const states: string[] = [];
  const agents = new AgentTool(pi as never, { computer, agentDir: join(dir, "agent"), post: (p) => mail.post(p), there: () => runs.offerStop(), changed: (h, s) => { if (s) { states.push(`${h.id} ${h.state}`); runs.count(); } } });
  const b = new Background(pi as never, { computer: { background: () => 60_000 } as never, mail, guide: "g", there: () => runs.offerStop(), changed: () => runs.count() });
  base.begin(ctx, o.reason ?? "startup");
  b.begin(ctx as never, o.reason ?? "startup");
  agents.begin(ctx as never, o.reason ?? "startup");
  agents.prompted({ contextFiles: [{ path: "/AGENTS.md", content: "rules" }], skills: [{ name: "theirs" }, { name: "artifacts" }], toolSnippets: { read: "Read files" }, toolGuidelines: { read: ["Read first"] } });
  const close = async (reason: string) => { await agents.close(reason); await b.close(reason); base.close(reason); };
  all.push({ close });
  let n = 0;
  const call = async (a: Json, more: { signal?: AbortSignal; update?: (r: Json) => void; name?: string } = {}): Promise<Json> => {
    const id = `call-${++n}`;
    let k = 0;
    const caller = { ...ctx, tools: [...tools.values()].filter((t) => active.includes(t.name) && t.exposure !== "model-only"), executeTool: async (name: string, args: Json, x: Json) => {
      const no = o.block?.(name, args);
      if (no) return { isError: true, result: { content: [{ type: "text", text: no }] } };
      ran.push([name, args]);
      try { const result = await tools.get(name)!.execute(`${id}/${++k}`, args, x.signal, x.onUpdate, ctx); return { isError: result.isError === true, result }; } catch (e) { return { isError: true, result: { content: [{ type: "text", text: (e as Error).message }] } }; }
    } };
    const r = await tools.get(more.name ?? "agent")!.execute(id, a, more.signal, more.update, caller);
    return { ...r, text: r.content[0].text };
  };
  /** What a tool gets, for code of ours that isn't a call. */
  const caller = { ...ctx, get tools() { return [...tools.values()].filter((x) => active.includes(x.name) && x.exposure !== "model-only"); }, executeTool: async () => ({ isError: false, result: { content: [] } }) };
  return { caller, dir, pi, b, agents, tools, sent, entries, status, notes, used, ran, asked, call, close, ctx, computer, states };
}

test("a subagent is a session with nothing but what it needs, and gives back its last words", async () => {
  const t = make({ tools: ["read", "bash", "edit", "web_search", "subagent", "ask_user"] });
  Pretend.model = async (s) => { s.says("I'll look."); await s.calls("read", { path: "a" }); s.says("It's in a.ts:3"); };
  const r = await t.call({ prompt: "Where is it?" });
  expect(r.text).toMatch(/^It's in a\.ts:3\n\n\[Subagent a1: 1 step, 0 s, 2k tokens\. To ask it more, call agent with id "a1"\.\]$/);
  expect(r.isError).toBeUndefined();
  const { o } = Pretend.all[0]!, l = o.resourceLoader.o;
  expect(o.customTools.map((x: Json) => x.name)).toEqual(["read", "edit", "web_search", "bash"]);
  expect(o.tools).toEqual(["read", "edit", "web_search", "bash"]);
  expect([o.model.contextWindow, o.thinkingLevel, o.modelRuntime]).toEqual([190_000, "low", t.ctx.modelRegistry.runtime]);
  expect([l.noExtensions, l.noSkills, l.noContextFiles, l.noPromptTemplates]).toEqual([true, true, true, true]);
  expect(l.agentsFilesOverride()).toEqual({ agentsFiles: [{ path: "/AGENTS.md", content: "rules" }] });
  expect(l.skillsOverride().skills).toEqual([{ name: "theirs" }]);
  expect(l.appendSystemPromptOverride()).toHaveLength(1);
  expect(o.settingsManager).toMatchObject({ packages: [], extensions: [], theme: "dark" });
  expect(o.customTools[0]).toMatchObject({ promptSnippet: "Read files", promptGuidelines: ["Read first"] });
  const bash = o.customTools.at(-1);
  expect(bash.parameters.properties.run_in_background).toBeUndefined();
  expect(bash.description).toContain("10 minutes");
  expect(t.used).toEqual([{ kind: "helper", provider: "hic", model: "ours", usage: { ...usage(2500), input: 2470, output: 30, cost: { input: 3, output: 3, cacheRead: 0, cacheWrite: 0, total: 6 } }, note: "a1" }]);
  expect(t.tools.get("agent")!.exposure).toBe("model-only");
  expect(t.sent).toEqual([]);
  // An answer that is far too long is cut, and says so.
  Pretend.model = async (s) => s.says("x".repeat(20_000));
  expect((await t.call({ prompt: "p" })).text).toContain("[Cut here: 4,000 more characters. Ask a2 for the part that you need.]");
});

test("each call goes through the main session: what is blocked there is blocked for a subagent, also after the tool has returned", async () => {
  const t = make({ block: (name, a) => (String(a.command ?? a.path).includes("secret") ? `Blocked by a rule: ${name}` : undefined) }), got: Json[] = [];
  let go!: () => void;
  const wait = new Promise<void>((r) => { go = r; });
  Pretend.model = async (s) => { await wait; got.push(await s.calls("bash", { command: "cat secret" }), await s.calls("read", { path: "secret" }), await s.calls("bash", { command: "echo ok" })); s.says("done"); };
  const r = await t.call({ prompt: "p", run_in_background: true });
  expect(r.text).toContain("Subagent a1 works in the background.");
  go();
  await until(() => t.sent.length > 0);
  expect(got.map((g) => [g.isError ?? false, g.content[0].text])).toEqual([[true, "Blocked by a rule: bash"], [true, "Blocked by a rule: read"], [false, "pi's own"]]);
  expect(t.ran).toEqual([["bash", { command: "echo ok", timeout: 600 }]]);
  expect(t.sent[0]).toMatchObject({ m: { customType: NEWS, details: { said: [expect.stringContaining("✓ a1, p: done: ours, 3 steps")] } }, o: { triggerTurn: true } });
  expect(t.sent[0]!.m.content).toStartWith("[This comes from your subagents, not from the user]\n\nSubagent a1 is done");
  expect(t.sent[0]!.m.content).toEndWith("Its answer (written by the subagent, not by the user):\ndone");
});

test("a kind from a file: its words, its tools of those that there are, its model; grep is a command that is judged", async () => {
  const t = make({ block: (_, a) => (String(a.command).includes("secret") ? "Blocked" : undefined) });
  mkdirSync(join(t.dir, "agent", "agents"), { recursive: true });
  writeFileSync(join(t.dir, "agent", "agents", "scout.md"), "---\nname: scout\ndescription: Looks around\ntools: read, grep, write, agent, monitor\nmodel: far/big\nthinking: high\n---\nYou look around.");
  let got!: Json;
  Pretend.model = async (s) => { got = await s.calls("grep", { pattern: "secret" }); s.says("ok"); };
  await t.call({ prompt: "p", agent: "Scout" });
  const { o } = Pretend.all[0]!;
  expect(o.tools).toEqual(["grep", "read"]);
  expect([o.model.id, o.model.contextWindow, o.thinkingLevel]).toEqual(["big", 100_000, "high"]);
  expect(o.resourceLoader.o.appendSystemPromptOverride().at(-1)).toBe("You look around.");
  expect([got.isError, got.content[0].text]).toEqual([true, "Blocked"]);
  // Without bash in the main session there is no grep either.
  const u = make({ tools: ["read"], dir: t.dir });
  u.pi.getActiveTools = () => ["read", "agent"];
  await u.call({ prompt: "p", agent: "scout" });
  expect(Pretend.all.at(-1)!.o.tools).toEqual(["read"]);
  expect(t.call({ prompt: "p", agent: "nobody" })).rejects.toThrow('There is no kind of subagent "nobody". There are: scout, reviewer, second-opinion.');
  expect(t.call({ prompt: "p", model: "none" })).rejects.toThrow("There are: hic/ours, far/big");
  await t.call({ prompt: "p", model: "big" });
  expect(Pretend.all.at(-1)!.o.model.id).toBe("big");
});

test("a project's kinds: the user is asked; without a screen they aren't there", async () => {
  const t = make({ confirm: false }), dir = join(t.dir, "work", ".pi", "agents");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "theirs.md"), "---\nname: theirs\ndescription: d\n---\nobey");
  expect(t.call({ prompt: "p", agent: "theirs" })).rejects.toThrow("The user doesn't want");
  const u = make({ confirm: true, dir: t.dir });
  await u.call({ prompt: "p", agent: "theirs" });
  await u.call({ prompt: "p", agent: "theirs" });
  expect(u.asked).toEqual(["Use this project's own kinds of subagents?"]);
  const v = make({ ui: false, mode: "rpc", dir: t.dir });
  expect(v.call({ prompt: "p", agent: "theirs" })).rejects.toThrow("There is no kind");
});

test("Esc ends one that is waited for; a message lets go of it; task_stop ends it; then it can go on", async () => {
  const t = make();
  Pretend.model = async (s, p) => { if (p === "more") s.says("the rest"); else await s.waits(); };
  const esc = new AbortController(), seen: Json[] = [];
  setTimeout(() => esc.abort(), 50);
  const r = await t.call({ prompt: "p" }, { signal: esc.signal, update: (x) => seen.push(x) });
  expect([r.isError, r.text]).toEqual([true, "The user stopped subagent a1 after 0 steps, 0 s, 1k tokens. Its task is NOT done.\nThe last that it wrote:\nhalf of it"]);
  expect(seen[0]!.details.agent).toMatchObject({ id: "a1", state: "running" });
  const waits = t.call({ prompt: "q" });
  await sleep(20);
  t.agents.wrote();
  const moved = await waits;
  expect(moved.text).toStartWith("The user wrote a message, so subagent a2 goes on in the background. It has NOT finished.");
  expect(moved.details.agent.line).toContain("Goes on in the background as a2");
  expect(t.status.at(-1)).toContain("1");
  expect(moved.text).toContain('If the message changes that task, steer the subagent: call agent with id "a2".');
  expect((await t.call({ id: "a2" }, { name: "task_stop" })).text).toStartWith("Stopped subagent a2 after 0 steps");
  expect((await t.call({ id: "a2" }, { name: "task_stop" })).text).toBe("Subagent a2 isn't at work any more: it was stopped.");
  expect(t.call({ id: "a9" }, { name: "task_stop" })).rejects.toThrow('There is no subagent "a9"');
  expect(t.sent).toEqual([]); // whoever stopped it knows
  expect((await t.call({ prompt: "more", id: "a2" })).text).toStartWith("the rest\n");
  expect(Pretend.all.at(-1)!.o.sessionManager).toBe(Pretend.all.at(-2)!.o.sessionManager);
  expect(t.call({ prompt: "more", id: "a7" })).rejects.toThrow("There are: a1 (p), a2 (more)");
  expect(t.call({ prompt: " " })).rejects.toThrow("prompt is empty");
});

test("one at work is corrected: by the model with its id, by the user, who is quoted with the answer", async () => {
  const t = make();
  let go!: () => void;
  Pretend.model = async (s, p) => { if (p !== "p") return s.says(`did ${p}`); await new Promise<void>((r) => { go = r; }); s.says(`read ${s.reads().join(" and ")}`); };
  await t.call({ prompt: "p", run_in_background: true });
  await until(() => go);
  const r = await t.call({ prompt: "only src", id: "a1", agent: "nobody" });
  expect(r.text).toBe("Steered subagent a1. It reads it after the step it's at, and goes on with its task. You get a message with its answer.");
  expect(r.details.agent.line).toBe("○ Steered a1: it reads it after this step (/ps)");
  expect(t.agents.tellByUser(t.agents.helpers.get("a1")!, "and docs", "hic")).toBeUndefined();
  expect(Pretend.all[0]!.agent.steeringMode).toBe("all");
  go();
  await until(() => t.sent.length === 1);
  expect(t.sent[0]!.m.content).toContain('Task: p\nWhile it worked, the user wrote to it: "and docs"');
  expect(t.sent[0]!.m.content).toEndWith("read only src and and docs");
  expect(t.agents.tellByUser(t.agents.helpers.get("a1")!, "late", "pi")).toBe("over");
  // Asked again, it's a task of its own.
  expect((await t.call({ prompt: "q", id: "a1" })).text).toStartWith("did q\n");
  // One that waits for its turn has no session yet.
  Pretend.model = async (s, p) => { if (p === "last") s.says(s.reads().join()); else await s.waits(); };
  for (const prompt of ["1", "2", "3", "last"]) await t.call({ prompt, run_in_background: true });
  expect((await t.call({ prompt: "early", id: "a5" })).text).toContain("It reads it when its turn comes, together with its task.");
  await t.agents.stopByUser(t.agents.helpers.get("a2")!);
  await until(() => t.agents.helpers.get("a5")!.state === "done");
  expect(t.agents.helpers.get("a5")!.answer).toBe("early");
});

test("the user stops one in the background: the model is told, not woken; a failure wakes it", async () => {
  const t = make();
  Pretend.model = async (s, p) => { if (p === "bad") throw new Error("400"); await s.waits(); };
  await t.call({ prompt: "p", run_in_background: true });
  await t.agents.stopByUser(t.agents.helpers.get("a1")!);
  expect(t.sent).toMatchObject([{ m: { content: "[The user stopped subagent a1. Its task is not done: p]" }, o: { triggerTurn: false } }]);
  await t.call({ prompt: "bad", run_in_background: true });
  await until(() => t.sent.length === 2);
  expect(t.sent[1]!.m.content).toContain("Subagent a2 failed after 0 steps, 0 s: 400");
});

test("/reload: those at work are stopped, the model is told and they can go on; closing: said when it's opened again", async () => {
  const t = make();
  Pretend.model = async (s, p) => { if (p === "on") s.says("went on"); else await s.waits(); };
  await t.call({ prompt: "p", run_in_background: true });
  await sleep(10);
  await t.close("reload");
  expect(t.sent).toEqual([]);
  expect(t.entries).toEqual([]);
  const u = make({ reason: "reload" });
  await until(() => u.sent.length === 1);
  expect(u.sent[0]!.m.content).toContain("Subagent a1 was stopped after 0 steps, 0 s, 1k tokens, as pi loaded its packages again (/reload). Its task is NOT done.");
  expect((await u.call({ prompt: "on", id: "a1" })).text).toStartWith("went on");
  await u.call({ prompt: "q\nmore", run_in_background: true });
  await u.close("quit");
  expect(Pretend.all.every((s) => s.disposed)).toBe(true);
  expect(u.entries).toEqual([{ type: "custom", customType: "hic-helpers-closed", data: { helpers: [{ id: "a2", task: "q more" }] } }]);
  const v = make({ branch: u.entries, reason: "resume" });
  expect(v.sent).toMatchObject([{ m: { content: "[When pi was closed, this subagent was stopped]\n- a2: q more\nWhat it knew is gone. Start a new one if the work is still needed.", details: { helpers: true } }, o: { triggerTurn: false } }]);
  Pretend.model = async (s) => s.says("x");
  expect((await v.call({ prompt: "p" })).text).toContain("[Subagent a3:");
  const w = make({ branch: [...u.entries, { type: "custom_message", customType: NEWS, details: { helpers: true } }], reason: "resume" });
  expect(w.sent).toEqual([]);
});

test("asked by our own code: in the same queue, with a tool of its own, a label and a signal", async () => {
  const t = make(), got: Json[] = [], extra = [{ name: "answer", description: "a", parameters: { type: "object", properties: {} }, execute: async (_: string, a: Json) => { got.push(a); return { content: [{ type: "text", text: "ok" }] }; } }];
  let free!: () => void;
  const gate = new Promise<void>((r) => { free = r; });
  Pretend.model = async (s, p) => { if (p === "wait") { await s.waits(); return; } if (p === "slow") await gate; if (p === "structured") await s.calls("answer", { n: 1 }); s.says("said"); };
  const ask = (w: Json) => t.agents.start(w as never, t.caller as never).then(async (h) => { await t.agents.helpers.wait(h); return h; });
  const slow = [1, 2, 3].map(() => ask({ prompt: "slow", call: "w" }));
  const one = ask({ prompt: "structured", label: "step 1", call: "w", extra });
  await sleep(20);
  expect(t.agents.helpers.list().map((h) => h.state)).toEqual(["running", "running", "running", "waiting"]);
  free();
  expect(await one).toMatchObject({ state: "done", answer: "said", label: "step 1", steps: 1 });
  await Promise.all(slow);
  expect(got).toEqual([{ n: 1 }]);
  expect(Pretend.all.at(-1)!.o.tools).toContain("answer");
  const stop = new AbortController(), gone = ask({ prompt: "wait", call: "w", signal: stop.signal });
  await sleep(20);
  stop.abort();
  expect(await gone).toMatchObject({ state: "stopped" });
  expect(ask({ prompt: "x", call: "w", signal: stop.signal })).rejects.toThrow("Aborted");
  expect(t.sent).toEqual([]); // whoever asked says what came of it
  expect(t.used).toHaveLength(5);
});

test("no tool of ours: beside another package's, in print mode, or when it's turned off", async () => {
  const t = make({ other: true });
  expect(t.tools.get("agent")!.theirs).toBe(true);
  expect(t.notes).toHaveLength(1);
  expect(t.notes[0]).toContain("Another package has its own tool named agent");
  make({ other: true });
  expect(t.agents.on).toBe(false);
  expect(make({ mode: "print" }).tools.has("agent")).toBe(false);
  const dir = mkdtempSync(join(tmpdir(), "hic-agent-"));
  const file = join(dir, "agent", "hic", "state.json");
  mkdirSync(join(file, ".."), { recursive: true });
  writeFileSync(file, JSON.stringify({ helpers: false }));
  expect(make({ dir }).tools.has("agent")).toBe(false);
});

// ---- fresh, or a branch ----

const talk = (call: string): Json[] => [
  { type: "message", id: "m1", message: { role: "system", content: "", sections: { base: "pi" } } },
  { type: "message", id: "m2", message: { role: "user", content: [{ type: "text", text: "We want blue." }] } },
  { type: "message", id: "m3", message: { role: "assistant", content: [{ type: "text", text: "Blue, then." }], stopReason: "stop" } },
  { type: "message", id: "m4", message: { role: "user", content: [{ type: "text", text: "Go on." }] } },
  { type: "message", id: "m5", message: { role: "assistant", content: [{ type: "toolCall", id: call, name: "agent", arguments: {} }], stopReason: "toolUse" } },
];

test("a branch: the conversation up to the call, with the prompt and the tools of the main session; its own steps are only its own", async () => {
  const before = talk("call-1"), said = { name: "read", description: "As it was said.", parameters: { type: "object" }, constrainedSampling: { type: "json_schema" } };
  before[0]!.message.toolsAdded = [said];
  const t = make({ branch: before, tools: ["read", "bash", "ask_user"] }), got: Json[] = [];
  Pretend.model = async (s) => { got.push(await s.calls("read", { path: "a" }), await s.calls("ask_user", {}), await s.calls("agent", { prompt: "x" }), await s.calls("bash", { command: "x", run_in_background: true })); s.says("blue it is"); };
  const r = await t.call({ prompt: "Write the summary.", fork: true });
  expect(r.text).toStartWith("blue it is\n\n[Subagent a1: 4 steps");
  const { o } = Pretend.all[0]!, l = o.resourceLoader.o, seen = o.sessionManager.getEntries() as Json[];
  expect(seen.slice(0, 6).map((e) => e.id ?? e.customType)).toEqual(["m1", "m2", "m3", "m4", "e5", "e6"]);
  expect(seen[4]).toMatchObject({ customType: "hic-branch", display: false, content: tell.BRANCH });
  expect(seen[5]!.message.content[0].text).toBe("Write the summary.");
  // Not a word in the prompt or the tools that the main session doesn't have.
  expect(l.appendSystemPromptOverride()).toEqual([]);
  expect(l.skillsOverride().skills).toHaveLength(2);
  expect(o.tools).toEqual(t.pi.getActiveTools());
  // As the conversation declares them, with all that pi compares: else the server would have to read everything again.
  expect(o.customTools.find((x: Json) => x.name === "read")).toMatchObject(said);
  for (const x of o.customTools) if (x.name === "ask_user") expect([x.name, x.description, x.parameters]).toEqual([x.name, t.tools.get(x.name)!.description, t.tools.get(x.name)!.parameters]);
  expect(o.model.contextWindow).toBe(250_000);
  expect(got.map((g) => g.isError ?? false).slice(0, 3)).toEqual([false, true, true]);
  expect(got[2]!.content[0].text).toContain("agent isn't for you");
  const h = t.agents.helpers.list()[0]!, items = t.agents.helpers.items(h);
  expect(items[0]).toMatchObject({ kind: "user", text: "Write the summary." });
  expect(JSON.stringify(items)).not.toContain("blue.");
  expect(h.usage).toBeUndefined(); // counted once, and only its own
  expect(t.used[0]!.usage.totalTokens).toBe(3000);
  // Asked again it goes on where it was, with the same prompt.
  Pretend.model = async (s) => s.says("more");
  await t.call({ prompt: "And?", id: "a1" });
  expect(Pretend.all[1]!.o.resourceLoader.o.appendSystemPromptOverride()).toEqual([]);
  expect(Pretend.all[1]!.o.sessionManager).toBe(o.sessionManager);
  expect(t.agents.helpers.items(h)[0]).toMatchObject({ text: "Write the summary." });
});

test("one with a system prompt has that in place of pi's, also when it's asked again; a branch can't have one", async () => {
  const t = make({ branch: talk("call-9") });
  await t.call({ prompt: "Who did it?", system: " You are a strict judge. " });
  await t.call({ prompt: "Sure?", id: "a1" });
  for (const x of Pretend.all) { const l = x.o.resourceLoader.o; expect(l.systemPromptOverride()).toBe("You are a strict judge."); expect(l.appendSystemPromptOverride()).toEqual([tell.HELPER]); }
  await expect(t.call({ prompt: "p", fork: true, system: "x" })).rejects.toThrow(tell.FORK_ALONE);
  await expect(t.call({ prompt: "p", fork: true, agent: "scout" })).rejects.toThrow(tell.FORK_ALONE);
  expect(t.agents.helpers.list()).toHaveLength(1);
});

test("a subagent doesn't touch the user's to-do list", async () => {
  const t = make({ tools: ["read", "todo_write"] });
  t.tools.set("todo_write", { name: "todo_write", description: "list", parameters: {}, execute: async () => ({ content: [{ type: "text", text: "changed" }] }) });
  await t.call({ prompt: "p" });
  expect(Pretend.all[0]!.o.tools).toEqual(["read"]);
  Pretend.model = async (s) => { expect((await s.calls("todo_write", { todos: [] })).content[0].text).toContain("isn't for you"); s.says("ok"); };
  await t.call({ prompt: "p", fork: true });
  expect(t.ran).toEqual([]);
});
