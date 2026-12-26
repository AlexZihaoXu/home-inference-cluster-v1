// Scheduled jobs in a pretend pi, with a clock that the test moves: when a run begins, how it ends, and what comes of it for the main agent and the user.

import { afterEach, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { baseOf } from "./base.ts";
import { Pretend, usage, type Json } from "./pi.ts";
import { Computer } from "../hic-core/src/computer.ts";
const agentsPart = await import("../hic-subagents/src/part.ts"), cronPart = await import("../hic-cron/src/part.ts"), tell = { ...(await import("../hic-subagents/src/tell.ts")), ...(await import("../hic-cron/src/tell.ts")) };

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const until = async (f: () => unknown, ms = 5000) => { for (const end = Date.now() + ms; Date.now() < end; await sleep(5)) if (f()) return; throw new Error("timed out"); };
const S = 1000, M = 60 * S, H = 60 * M, NOON = new Date(2026, 11, 25, 12, 0).getTime(); // a Friday
class Time {
  t = NOON; private n = 0; readonly timers = new Map<number, { f: () => void; at: number }>();
  now() { return this.t; }
  set(f: () => void, ms: number) { this.timers.set(++this.n, { f, at: this.t + ms }); return this.n; }
  clear(id: unknown) { this.timers.delete(id as number); }
  /** Every timer in its turn, and what comes of each before the next. */
  async on(ms: number) {
    for (const end = this.t + ms; ; ) {
      const next = [...this.timers].filter(([, x]) => x.at <= end).sort((a, b) => a[1].at - b[1].at)[0];
      if (!next) { this.t = end; await sleep(4); return; }
      this.timers.delete(next[0]);
      this.t = Math.max(this.t, next[1].at);
      next[1].f();
      await sleep(4);
    }
  }
  /** The computer slept, or somebody set its clock: the timers know nothing of it. */
  jump(ms: number) { this.t += ms; for (const x of this.timers.values()) x.at += ms; }
}
const open: { close: (reason: string) => Promise<void> }[] = [];
afterEach(async () => { for (const x of open.splice(0)) await x.close("quit"); Pretend.model = async (s, t) => s.says(`did: ${t}`); Pretend.all = []; });
const MODEL = { provider: "hic", id: "ours", name: "Ours", contextWindow: 200_000 };
const ANSWER = { role: "assistant", content: [{ type: "text", text: "Hello." }], usage: usage(5000), stopReason: "stop", timestamp: NOON - S };

function make(o: { time?: Time; entries?: Json[]; reason?: string; tokens?: number; bash?: (command: string) => Json; busy?: boolean } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "hic-cron-")), time = o.time ?? new Time(), tools = new Map<string, Json>(), active: string[] = ["bash"], sent: { m: Json; o: Json }[] = [], notes: string[] = [], said: Json[] = [], status = new Map<string, string | undefined>(), ran: string[] = [];
  const entries: Json[] = o.entries ?? [{ type: "message", id: "m1", parentId: null, timestamp: new Date(NOON - 2000).toISOString(), message: { role: "user", content: "hi" } }, { type: "message", id: "m2", parentId: "m1", timestamp: new Date(NOON - 1000).toISOString(), message: ANSWER }], state = { tokens: o.tokens ?? 5000 };
  tools.set("bash", { name: "bash", description: "bash.", parameters: { type: "object", properties: {} }, execute: async (_: string, a: Json) => { ran.push(a.command); return o.bash?.(a.command) ?? { content: [{ type: "text", text: "(no output)" }] }; } });
  const ctx: Json = {
    mode: "tui", hasUI: true, cwd: dir, isIdle: () => true, isProjectTrusted: () => true, model: MODEL, thinkingLevel: "low", getContextUsage: () => ({ tokens: state.tokens, contextWindow: 200_000 }),
    modelRegistry: { runtime: { streamSimple: () => {} }, find: () => MODEL, getAvailable: () => [MODEL] },
    sessionManager: { getSessionId: () => "s1", getEntries: () => entries, getBranch: () => entries, getHeader: () => ({ type: "session", version: 3, id: "s1" }) },
    ui: { theme: { fg: (_: string, t: string) => t }, setStatus: (k: string, t?: string) => status.set(k, t), setWidget: () => {}, notify: (t: string) => notes.push(t) },
  };
  /** What pi gives to a tool of its own. */
  const caller = (id: string): Json => ({ ...ctx, get tools() { return [...tools.values()].filter((t) => active.includes(t.name) && t.exposure !== "model-only"); }, executeTool: async (name: string, a: Json, x: Json) => { try { const result = await tools.get(name)!.execute(`${id}/1`, a, x.signal, x.onUpdate, ctx); return { isError: result.isError === true, result }; } catch (e) { return { isError: true, result: { content: [{ type: "text", text: (e as Error).message }] } }; } } });
  const pi: Json = {
    registerTool: (t: Json) => { tools.set(t.name, t); if (!active.includes(t.name)) active.push(t.name); t.prepareLoadout?.({ registered: [...tools.values()].map((x) => ({ name: x.name, execute: (id: string, a: Json, s: unknown) => x.execute(id, a, s, undefined, caller(id)) })) }); },
    getActiveTools: () => active, getAllTools: () => [...tools.values()].map(({ prepareLoadout: _, execute: __, ...t }) => t), getSettings: () => ({}), appendUsage: () => {}, on: () => {},
    sendMessage: (m: Json, how: Json) => { sent.push({ m, o: how }); entries.push({ type: "custom_message", id: `m${entries.length + 1}`, parentId: entries.at(-1)?.id ?? null, timestamp: new Date(time.t).toISOString(), ...m }); },
    appendEntry: (customType: string, data: Json) => entries.push({ type: "custom", id: `m${entries.length + 1}`, parentId: entries.at(-1)?.id ?? null, customType, data: structuredClone(data) }),
  };
  const parts: Json = {}, { mail, runs, ...rest } = baseOf(pi, parts), computer = new Computer(join(dir, "agent", "state.json"));
  const base: Json = { v: "1", parts, computer, agentDir: join(dir, "agent"), mail, runs, ours: () => "hic", secrets: () => [], say: (m: Json) => said.push(m), open: () => true, itemOf: () => undefined, ran: () => runs.count(), listed: () => {}, joined: () => {}, prompt: async () => {} };
  parts.agents = agentsPart.make(pi as never, base as never);
  parts.cron = cronPart.make(pi as never, base as never, time);
  rest.begin(ctx, o.reason ?? "startup");
  if (o.busy) mail.working(true);
  parts.agents.begin(ctx, o.reason ?? "startup");
  parts.agents.prompted({ toolSnippets: {} });
  parts.cron.begin(ctx, o.reason ?? "startup");
  const close = async (reason: string) => { const at = open.findIndex((x) => x.close === close); if (at >= 0) open.splice(at, 1); await parts.cron.close(reason); await parts.agents.close(reason); rest.close(reason); };
  open.push({ close });
  const call = async (name: string, a: Json = {}): Promise<string> => { const t = tools.get(name)!; return (await t.execute("c1", t.prepareArguments?.(a) ?? a, undefined, undefined, caller("c1"))).content[0].text; };
  const jobs = (): Json[] => said.findLast((m) => m.t === "jobs")?.list ?? [];
  return { time, call, sent, notes, said, status, entries, ran, close, parts, mail, runs, tools, state, jobs, set: (a: Json) => call("schedule", { action: "create", name: "CI", prompt: "Look at the CI", repeat: "forever", ...a }) };
}
/** A run that looks, then decides. */
const decides = (a: Json, ...before: [string, Json][]) => async (s: Pretend) => { for (const [n, x] of before) await s.calls(n, x); await s.calls("run_context", {}); await s.calls("run_decide", a); };
const texts = (s: Pretend) => s.o.sessionManager.entries.filter((e: Json) => e.message?.role === "toolResult").map((e: Json) => e.message.content[0].text as string);
const works = (n: number) => () => Pretend.all.length === n && Pretend.all.at(-1)!.o.sessionManager.entries.some((e: Json) => e.message?.toolName === "run_decide" && !e.message.isError);

test("a job is made, and the answer says when it runs; the list, a change, the end", async () => {
  const p = make();
  expect(await p.call("schedule", { action: "list" })).toBe("There are no scheduled jobs in this session.");
  const said = await p.set({ every: "10m", repeat: 2, where: "fresh", note: "none yet" });
  expect(said.split("\n")).toEqual(['Job j1 "CI" is set: every 10 minutes, 2 times, by a new agent.', "Next: Fri 25 Dec 12:10, Fri 25 Dec 12:20. (Now it's Fri 25 Dec 12:00.) If the user meant other times, change it now.", "Tell the user in one or two sentences what it looks at, when, how often, and that /ps stops it. It only runs while pi is open."]);
  expect(await p.call("schedule", { action: "list" })).toBe('j1 "CI": next Fri 25 Dec 12:10. every 10 minutes, by a new agent, 0 of 2 runs done. Not run yet.\n  Prompt: Look at the CI\n  Note: none yet');
  expect(p.jobs()).toEqual([{ id: "j1", name: "CI", when: "every 10 minutes", where: "fresh", state: "waiting", next: 10 * M, runs: 0, most: 2 }]);
  expect(await p.call("schedule", { action: "change", id: "j1", at: "8:30 17:00", days: "Monday", repeat: "3" })).toStartWith('Job j1 "CI" is changed: every Mon at 08:30 and 17:00, 3 times, by a new agent.\nNext: Mon 28 Dec 08:30, Mon 28 Dec 17:00, Mon 4 Jan 08:30.');
  expect(await p.call("schedule", { action: "change", id: "j1", days: ["tue"], repeat: "infinite" })).toContain("every Tue at 08:30 and 17:00, with no end");
  expect(await p.call("schedule", { action: "remove", id: "1" }).catch((e) => e.message)).toBe('There is no job "1". There are: j1 "CI".');
  expect(await p.call("schedule", { action: "remove", id: "j1" })).toBe("Job j1 \"CI\" is removed. It won't run again.");
  expect([p.jobs(), Pretend.all.length]).toEqual([[], 0]);
});

test("what is missing or wrong is said with what is right, and too short times in a branch are named", async () => {
  const p = make(), no = (a: Json) => p.call("schedule", a).catch((e) => e.message as string), full = { action: "create", name: "CI", prompt: "Look", every: "10m", repeat: 1 };
  expect(await no({ ...full, repeat: undefined })).toBe(tell.NEEDS_REPEAT);
  for (const repeat of [0, 1.5, "always", -1]) expect(await no({ ...full, repeat })).toBe(tell.NO_REPEAT);
  expect([await no({ ...full, name: " " }), await no({ ...full, prompt: undefined })]).toEqual([expect.stringMatching(/^`name` is missing/), expect.stringMatching(/^`prompt` is missing/)]);
  expect(await no({ ...full, every: "10s" })).toStartWith("`every` must be at least 45 seconds");
  expect(await no({ ...full, where: "main" })).toBe('`where` is "branch" or "fresh".');
  expect(await no({ ...full, prompt: "x".repeat(6001) })).toBe("`prompt` has 6,001 characters, and at most 6,000 are possible. Make it shorter, or put the details into a file and name its path.");
  expect(await no({ ...full, note: "x".repeat(1001) })).toStartWith("`note` has 1,001 characters");
  expect([await no({ action: "remove", id: "j9" }), await no({ action: "change" }), await no({ action: "stop" })]).toEqual(['There is no job "j9". There are none in this session.', 'There is no job "". There are none in this session.', '`action` is "create", "list", "change" or "remove".']);
  expect(await p.set({ every: "45s" })).toContain('Take "where": "fresh"');
  expect(await p.set({ every: "45s", script: "date" })).not.toContain('Take "where": "fresh"');
  expect(await no({ action: "change", id: "j1" })).toBe(tell.NOTHING_TO_CHANGE);
  for (let i = 0; i < 18; i++) await p.set({ every: "10m" });
  expect(await no(full)).toStartWith("There are 20 jobs already");
  // The two others are only for a run.
  for (const t of ["run_context", "run_decide"]) expect(await p.call(t, { end: "nothing" }).catch((e) => e.message)).toBe(tell.NOT_HERE);
});

test("nothing: the main agent hears nothing, the note goes to the next run, and the user has one line that is renewed", async () => {
  const p = make();
  Pretend.model = decides({ end: "nothing", note: "build 412 passed" });
  await p.set({ every: "10m" });
  await p.time.on(10 * M - 1);
  expect(Pretend.all.length).toBe(0);
  await p.time.on(1);
  await until(works(1));
  await until(() => p.jobs()[0]!.runs === 1);
  expect([p.sent, p.status.get("hic-cron")]).toEqual([[], "CI: nothing new at 12:10"]);
  expect(p.jobs()[0]).toMatchObject({ state: "waiting", next: 10 * M, runs: 1, last: { ago: 0, end: "nothing", line: "Nothing new" } });
  await p.time.on(10 * M);
  await until(() => p.jobs()[0]!.runs === 2);
  const asked = Pretend.all.map((s) => s.o.sessionManager.entries.find((e: Json) => e.message?.role === "user" && Array.isArray(e.message.content)).message.content[0].text);
  expect(asked[0]).toContain('[Scheduled job "CI", run 1, Fri 25 Dec 12:10. This is not from the user.]\n\nLook at the CI\n\nThere is no note from a run before.');
  expect(asked[1]).toContain("Note from the run before:\nbuild 412 passed");
  expect([p.sent, p.status.get("hic-cron")]).toEqual([[], "CI: nothing new at 12:20"]);
});

test("a branch knows the conversation and has the same tools in the same words; a new agent has neither, and no merge", async () => {
  const p = make();
  Pretend.model = async (s) => { await s.calls("schedule", { action: "list" }); await s.calls("run_context", {}); await s.calls("run_decide", { end: "merge", report: "x" }); await s.calls("run_context", {}); await s.calls("run_decide", { end: "nothing", done: true }); };
  await p.set({ every: "10m" });
  await p.set({ every: "10m", where: "fresh" });
  await p.time.on(10 * M);
  await until(works(2));
  const [branch, fresh] = Pretend.all as [Pretend, Pretend], names = [...p.tools.values()].map((t) => t.name);
  expect(branch.o.sessionManager.entries.slice(0, 3).map((e: Json) => e.id ?? e.customType)).toEqual(["m1", "m2", "m3"]);
  expect(branch.o.sessionManager.entries.find((e: Json) => e.customType === "hic-branch").content).toBe(tell.asideBranch("job"));
  expect(branch.o.customTools.map((t: Json) => [t.name, t.description])).toEqual(names.map((n) => [n, p.tools.get(n)!.description]));
  expect(texts(branch)[0]).toBe(tell.NOT_IN_RUN);
  expect(fresh.o.sessionManager.entries[0].message.role).toBe("user");
  expect(fresh.o.customTools.map((t: Json) => t.name)).toEqual(["bash", "run_context", "run_decide"]);
  expect(texts(fresh).slice(1, 3)).toEqual([expect.stringContaining("You are a new agent, so merge isn't possible"), tell.NO_MERGE("fresh")]);
  // `done`: both are over.
  await until(() => p.jobs().every((j) => j.state === "over"));
  expect(p.jobs().map((j) => j.next)).toEqual([undefined, undefined]);
});

test("run_decide needs a run_context right before it, by itself", async () => {
  const p = make(), errors: string[] = [], decide = { end: "nothing" };
  Pretend.model = async (s) => {
    const no = async () => { errors.push((await s.calls("run_decide", decide)).content[0].text); };
    await no();
    await s.calls("run_context", {});
    await s.calls("bash", { command: "ls" });
    await no();
    await no();
    // Both at once: it can't have read the first.
    const m = { role: "assistant", content: ["run_context", "run_decide"].map((name, i) => ({ type: "toolCall", id: `both${i}`, name, arguments: decide })), usage: usage(600), stopReason: "toolUse", timestamp: Date.now() };
    s.o.sessionManager.add(m);
    await s.o.customTools.find((t: Json) => t.name === "run_context").execute("both0", {});
    errors.push(await s.o.customTools.find((t: Json) => t.name === "run_decide").execute("both1", decide).then((r: Json) => r.content[0].text, (e: Error) => e.message));
    await s.calls("run_context", {});
    const r = await s.calls("run_decide", { end: "report" });
    errors.push(r.content[0].text);
    await s.calls("run_context", {});
    errors.push((await s.calls("run_decide", decide)).content[0].text);
  };
  await p.set({ every: "10m" });
  await p.time.on(10 * M);
  await until(() => errors.length === 6);
  expect(errors).toEqual([tell.CONTEXT_FIRST, tell.CONTEXT_AGAIN, tell.CONTEXT_AGAIN, tell.CONTEXT_AGAIN, tell.NO_REPORT("report"), tell.DECIDED]);
});

test("report: a few lines wake the main agent, when it's idle and not before", async () => {
  const p = make({ busy: true });
  Pretend.model = decides({ end: "report", report: "Build 413 failed: cart.test.ts:88", note: "413", done: true });
  await p.set({ every: "10m", repeat: 5 });
  await p.time.on(10 * M);
  await until(() => p.jobs()[0]!.state === "over");
  p.mail.turn(false); // between two steps of its work
  await sleep(400);
  expect(p.sent).toEqual([]);
  p.mail.working(false);
  await until(() => p.sent.length === 1);
  expect(p.sent[0]).toEqual({ m: { customType: "hic-background", display: true, details: { said: ["✓ j1, CI: Build 413 failed: cart.test.ts:88"], ids: ["j1"] }, content: '[This comes from a scheduled job, not from the user]\n\nJob j1 "CI", run of 12:10. The job is over now. Its report (written by the run, not by the user):\nBuild 413 failed: cart.test.ts:88' }, o: { triggerTurn: true, deliverAs: "steer" } });
});

test("merge: the steps go along, and are left out if they no longer fit when the main agent has time", async () => {
  const p = make({ busy: true });
  Pretend.model = decides({ end: "merge", report: "I read the log" }, ["bash", { command: "cat log" }]);
  await p.set({ every: "10m" });
  await p.time.on(10 * M);
  await until(() => p.jobs()[0]!.runs === 1);
  expect(texts(Pretend.all[0]!)[1]).toMatch(/^Your own steps: about \d+ tokens\.\nThe main conversation has room for about 179k more\. It hasn't moved on since you began\.\nA merge fits,/);
  p.mail.working(false);
  await until(() => p.sent.length === 1);
  const { merged } = p.sent[0]!.m.details;
  expect(merged.steps.map((m: Json) => m.role)).toEqual(["custom", "user", "assistant", "toolResult", "assistant", "toolResult", "assistant", "toolResult"]);
  expect(merged.after).toStartWith("[The check is over, and you are the main agent again");
  expect(merged.after).toContain("Files may have changed since 12:10");
  expect(p.sent[0]!.m.content).toEndWith("(written by the run, not by the user):\nI read the log");
  // The next branch knows them as its own conversation.
  p.mail.working(true);
  await p.time.on(10 * M);
  await until(() => p.jobs()[0]!.runs === 2);
  expect(Pretend.all[1]!.o.sessionManager.entries.filter((e: Json) => e.message?.toolName === "bash").length).toBe(2);
  p.state.tokens = 180_000;
  p.mail.working(false);
  await until(() => p.sent.length === 2);
  expect([p.sent[1]!.m.details.merged, p.sent[1]!.m.content]).toEqual([undefined, expect.stringContaining("there is no room for them")]);
});

test("a merge that doesn't fit is an error that asks for a report", async () => {
  const p = make({ tokens: 175_000 });
  Pretend.model = async (s) => { await decides({ end: "merge", report: "all of it" })(s); await decides({ end: "report", report: "short" })(s); };
  await p.set({ every: "10m" });
  await p.time.on(10 * M);
  await until(() => p.sent.length === 1);
  expect(texts(Pretend.all[0]!)).toEqual([expect.stringContaining("A merge doesn't fit. nothing or report."), tell.NO_MERGE("size"), expect.any(String), tell.DECIDED]);
  expect(p.sent[0]!.m.content).toEndWith("\nshort");
});

test("without a decision it's reminded once, and then its last answer is the report", async () => {
  const p = make(), asked: string[] = [];
  Pretend.model = async (s, t) => { asked.push(t); s.says(`answer ${asked.length}`); };
  await p.set({ every: "10m" });
  await p.time.on(10 * M);
  await until(() => p.sent.length === 1);
  expect([asked.length, asked[1], p.sent[0]!.m.content.split("\n").at(-1)]).toEqual([2, tell.REMIND, "answer 2"]);
  Pretend.model = async (s, t) => { if (t === tell.REMIND) await decides({ end: "nothing" })(s); else s.says("done"); };
  await p.time.on(10 * M);
  await until(() => p.jobs()[0]!.runs === 2);
  expect(p.sent.length).toBe(1);
});

test("a script that ends with code 1 and says nothing found nothing, as grep does; with a word or another code it failed", async () => {
  let said = "";
  const p = make({ bash: () => ({ isError: true, content: [{ type: "text", text: said }] }) }), ends: Json[] = [];
  await p.set({ every: "10m", script: "grep -i failed status.txt" });
  for (said of ["Command exited with code 1", "(no output)\n\nCommand exited with code 1", "grep: status.txt: No such file\n\nCommand exited with code 1", "(no output)\n\nCommand exited with code 2"]) {
    await p.time.on(10 * M);
    await until(() => p.jobs()[0]!.runs === ends.length + 1);
    ends.push(p.jobs()[0]!.last.end);
  }
  expect([ends, Pretend.all.length]).toEqual([["nothing", "nothing", "failed", "failed"], 0]);
});

test("a script decides whether a model is asked; three failures in a row are told once", async () => {
  let out: Json = { content: [{ type: "text", text: "(no output)" }] };
  const p = make({ bash: () => out });
  Pretend.model = decides({ end: "nothing" });
  await p.set({ every: "10m", script: "./new.sh" });
  await p.time.on(10 * M);
  expect([p.ran, Pretend.all.length, p.jobs()[0]!.runs, p.jobs()[0]!.last]).toEqual([["./new.sh"], 0, 1, { ago: 0, end: "nothing", line: "The script found nothing" }]);
  out = { content: [{ type: "text", text: `${"x".repeat(9000)}2 new comments` }] };
  await p.time.on(10 * M);
  await until(() => p.jobs()[0]!.runs === 2);
  const task = Pretend.all[0]!.o.sessionManager.entries.find((e: Json) => e.message?.role === "user" && Array.isArray(e.message.content)).message.content[0].text as string;
  expect(task).toContain("The job's script wrote:\n[Only the end: 1,014 characters before it are left out]\nxxx");
  expect(task).toContain("x2 new comments\n");
  out = { isError: true, content: [{ type: "text", text: "curl: no route\n\nCommand exited with code 7" }] };
  await p.time.on(20 * M);
  await sleep(350);
  expect([p.jobs()[0]!.last, p.sent.length]).toEqual([{ ago: 0, end: "failed", line: "script: curl: no route" }, 0]);
  await p.time.on(20 * M);
  await until(() => p.sent.length === 1);
  await sleep(350);
  expect([p.jobs()[0]!.runs, p.sent.length, Pretend.all.length]).toEqual([6, 1, 1]);
  expect(p.sent[0]!.m.content).toContain("It failed 3 times in a row: script: curl: no route");
  // A job that ends with a failure is never silent.
  await p.set({ every: "10m", script: "./new.sh", repeat: 1, name: "Once" });
  await p.time.on(10 * M);
  await until(() => p.sent.length === 2);
  expect(p.sent[1]!.m.content).toContain('Job j2 "Once", run of 13:10. The job is over now. It failed: script: curl: no route');
});

test("never twice at once: what is due meanwhile is left out, and other jobs wait for their turn", async () => {
  const p = make();
  let go!: () => void;
  Pretend.model = async (s) => { await new Promise<void>((r) => { go = r; }); await decides({ end: "nothing" })(s); };
  await p.set({ every: "10m", repeat: 2 });
  await p.set({ every: "15m", where: "fresh", name: "Other" });
  await p.time.on(16 * M);
  expect([Pretend.all.length, p.jobs().map((j) => [j.state, j.runs, j.helper])]).toEqual([1, [["running", 0, "a1"], ["waiting", 0, undefined]]]);
  expect(p.status.get("hic-background")).toBe("1 running (/ps)");
  go();
  await until(() => Pretend.all.length === 2);
  expect(p.jobs().map((j) => [j.state, j.runs])).toEqual([["waiting", 1], ["running", 0]]);
  go();
  await until(() => p.jobs()[1]!.runs === 1);
  // One that works for so long that another run is due: that one isn't made up for, and doesn't count.
  await p.call("schedule", { action: "remove", id: "j2" });
  await p.time.on(5 * M);
  await until(() => Pretend.all.length === 3);
  await p.time.on(12 * M);
  expect([Pretend.all.length, p.jobs()[0]!.runs]).toEqual([3, 1]);
  go();
  await until(() => p.jobs()[0]!.state === "over");
  await p.time.on(2 * H);
  expect(Pretend.all.length).toBe(3);
});

test("a run that takes too long is ended, and one that the user stops counts, but isn't a failure to tell of", async () => {
  const p = make();
  Pretend.model = async (s) => { await s.waits(); };
  await p.set({ every: "1h" });
  await p.time.on(H);
  await until(() => p.jobs()[0]!.helper === "a1");
  await p.time.on(20 * M);
  await until(() => p.jobs()[0]!.runs === 1);
  expect(p.jobs()[0]!.last).toMatchObject({ end: "failed", line: "it took longer than 20 minutes" });
  await p.time.on(40 * M);
  await until(() => p.jobs()[0]!.helper === "a2");
  expect(await p.runs.end("a2")).toBeUndefined();
  await until(() => p.jobs()[0]!.runs === 2);
  expect([p.jobs()[0]!.last.line, p.sent]).toEqual(["stopped by the user", []]);
});

test("the computer slept: at most one run, and none for a time of the day that is long gone; its clock was set back", async () => {
  const p = make();
  Pretend.model = decides({ end: "nothing" });
  await p.set({ every: "10m" });
  await p.set({ at: ["13:00"], name: "One" });
  p.time.jump(3 * H);
  await p.time.on(30 * S);
  await until(() => p.jobs()[0]!.runs === 1);
  expect(p.jobs().map((j) => [j.runs, Math.round(j.next / M)])).toEqual([[1, 10], [0, 22 * 60]]);
  p.time.jump(-3 * H);
  await p.time.on(30 * S);
  expect(p.jobs().map((j) => Math.round(j.next / M))).toEqual([10, 59]);
  // A few minutes late still is that time.
  await p.time.on(58 * M);
  p.time.jump(3 * M);
  await p.time.on(30 * S);
  await until(() => p.jobs()[1]!.runs === 1);
});

test("jobs come back with the session; a run that /reload stops begins again at once", async () => {
  const p = make();
  Pretend.model = decides({ end: "nothing", note: "seen 1" });
  await p.set({ every: "10m", repeat: 5, script: "" });
  await p.set({ at: ["18:00"], name: "Evening" });
  await p.set({ every: "10m", name: "Gone" });
  await p.call("schedule", { action: "remove", id: "j3" });
  await p.time.on(10 * M);
  await until(() => p.jobs()[0]!.runs === 1);
  Pretend.model = async (s) => { await s.waits(); };
  await p.time.on(10 * M);
  await until(() => p.jobs()[0]!.state === "running");
  await p.close("reload");
  Pretend.model = decides({ end: "nothing" });
  const q = make({ time: p.time, entries: p.entries, reason: "reload" });
  await until(() => q.jobs()[0]?.runs === 2);
  expect(q.jobs().map((j) => [j.id, j.name, j.runs, Math.round(j.next / M)])).toEqual([["j1", "CI", 2, 10], ["j2", "Evening", 0, 340]]);
  expect(await q.call("schedule", { action: "list" })).toContain("Note: seen 1");
  // The number of one that is gone isn't used again.
  expect(await q.set({ every: "10m" })).toStartWith("Job j4");
  expect([q.notes, q.sent, p.sent]).toEqual([[], [], []]);
  await q.close("quit");
  p.time.jump(26 * H);
  const r = make({ time: p.time, entries: p.entries });
  expect([r.notes, r.jobs().map((j) => Math.round(j.next / M))]).toEqual([["3 scheduled jobs go on in this session (/ps)"], [10, 220, 10]]);
});

test("a job without an end that finds nothing leaves nothing in the session but at its close", async () => {
  const p = make();
  await p.set({ every: "10m", script: "true" });
  const before = p.entries.length;
  await p.time.on(3 * H);
  expect([p.jobs()[0]!.runs, p.entries.length - before]).toEqual([18, 0]);
  await p.close("quit");
  expect(p.entries.at(-1)!.data.set).toMatchObject({ runs: 18 });
});

test("one that is over can run again with a new number; a change while it's at work counts for the next run", async () => {
  const p = make();
  Pretend.model = decides({ end: "nothing" });
  await p.set({ every: "10m", repeat: 1 });
  await p.time.on(10 * M);
  await until(() => p.jobs()[0]!.state === "over");
  expect(await p.call("schedule", { action: "change", id: "j1", every: "20m" }).catch((e) => e.message)).toBe(tell.isOver({ id: "j1", name: "CI" } as never));
  expect(await p.call("schedule", { action: "change", id: "j1", repeat: 2 })).toContain("Next: Fri 25 Dec 12:20, Fri 25 Dec 12:30.");
  expect(p.jobs()[0]).toMatchObject({ state: "waiting", runs: 0, most: 2 });
});

test("in /ps: when it runs and how it went; stopped there or in HIC it's gone, with its run, and the model hears of it", async () => {
  const p = make();
  Pretend.model = async (s) => { await s.waits(); };
  await p.set({ every: "10m", note: "n" });
  const row = () => p.parts.cron.list()[0]!.rows(false, 100, () => 0).map((r: Json[]) => r.map((x) => x.text).join("").trim());
  expect(row()).toEqual(["○ j1    CI", "Next run in 10 min, every 10 minutes"]);
  await p.time.on(10 * M);
  await until(() => p.jobs()[0]!.helper === "a1");
  expect(row()).toEqual(["● j1    CI", "Runs now as a1, every 10 minutes"]);
  expect([p.runs.can, await p.runs.end("j7")]).toEqual([["agents", "steer", "ready", "jobs"], "unknown"]);
  expect(await p.runs.end("j1")).toBeUndefined();
  expect([p.jobs(), p.parts.agents.count(), p.sent.map((s) => [s.m.content, s.o])]).toEqual([[], 0, [["[The user stopped the scheduled job j1 \"CI\". It won't run again.]", { triggerTurn: false }]]]);
  await p.time.on(H);
  expect(Pretend.all.length).toBe(1);
});

const GUIDE = join(import.meta.dir, "../hic-cron/skills/scheduled-jobs/SKILL.md");
test.skipIf(!existsSync(GUIDE))("the guide: its examples are what the tool takes, and the tool tells to read it first", async () => {
  const text = readFileSync(GUIDE, "utf8"), p = make(), examples = [...text.matchAll(/```json\n([\s\S]*?)```/g)].map((m) => JSON.parse(m[1]!) as Json), rows = [...text.matchAll(/^\| [^|]+ \| `("(?:at|every|repeat)".*)` \|$/gm)].map((m) => JSON.parse(`{${m[1]}}`) as Json);
  expect([examples.length, rows.length]).toEqual([3, 5]);
  const { properties } = p.tools.get("schedule")!.parameters;
  for (const [i, e] of [...examples, ...rows].entries()) {
    for (const k of Object.keys(e)) expect(properties).toHaveProperty(k);
    expect(await p.set({ ...(e.at || e.every ? {} : { every: "10m" }), ...e, action: "create", name: `Job ${i}` })).toContain("Next: ");
  }
  expect(p.tools.get("schedule")!.description).toContain("read the skill `scheduled-jobs`");
});

test("two merges at the same time: the second only gets the room that the first one leaves", async () => {
  const p = make({ tokens: 120_000 }), merged = { steps: [], after: "", size: 40_000 };
  for (const id of ["j1", "j2"]) p.mail.post({ id, said: id, text: id, job: true, merged });
  await until(() => p.sent.length === 2);
  expect(p.sent.map((x) => x.m.details.merged !== undefined)).toEqual([true, false]);
});
