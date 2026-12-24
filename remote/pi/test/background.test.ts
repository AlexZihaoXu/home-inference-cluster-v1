// The pi side of commands in the background, with real programs and a pretend pi: its bash tool does here what pi's does with the
// way it's given to run a command (the real one is tried in containers).

import { afterEach, expect, mock, test } from "bun:test";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Computer } from "../src/computer.ts";
import { Mapping } from "../src/items.ts";
import { sleep } from "../src/programs.ts";
import * as tell from "../src/tell.ts";

type Json = Record<string, any>;
mock.module("@earendil-works/pi-tui", () => ({ visibleWidth: (s: string) => s.length, wrapTextWithAnsi: (s: string) => [s], truncateToWidth: (s: string, n: number) => s.slice(0, n) }));
mock.module("@earendil-works/pi-coding-agent", () => ({
  getShellConfig: (path?: string) => ({ shell: path ?? "/bin/bash", args: ["-c"] }),
  createBashToolDefinition: (cwd: string, o: Json = {}) => ({
    name: "bash", label: "bash", description: "Execute a bash command.", promptSnippet: "Execute bash commands",
    parameters: { type: "object", required: ["command"], properties: { command: { type: "string" }, timeout: { type: "number" } } },
    async execute(_id: string, a: Json, signal: AbortSignal | undefined, update?: (r: Json) => void) {
      if (!o.operations) return { content: [{ type: "text", text: "pi's own" }] };
      let out = "";
      try {
        const r = await o.operations.exec(`${o.commandPrefix ? `${o.commandPrefix}\n` : ""}${a.command}`, cwd, { signal, timeout: a.timeout, env: process.env, onData: (b: Buffer) => { out += b; update?.({ content: [{ type: "text", text: out }] }); } });
        if (r.exitCode === null) throw new Error("Command terminated without an exit code");
        return { content: [{ type: "text", text: `${out || "(no output)"}${r.exitCode ? `\n\nCommand exited with code ${r.exitCode}` : ""}` }], ...(r.exitCode ? { isError: true } : {}) };
      } catch (e) {
        const m = (e as Error).message;
        throw new Error(m === "aborted" ? `${out}\n\nCommand aborted` : m.startsWith("timeout:") ? `${out}\n\nCommand timed out after ${m.slice(8)} seconds` : m);
      }
    },
  }),
}));
const { Background, NEWS } = await import("../src/background.ts");

const all: { close: () => Promise<void> }[] = [];
afterEach(async () => { for (const x of all.splice(0)) await x.close(); });

function make(o: { after?: number | undefined; mode?: string; bash?: string; active?: string[]; branch?: Json[]; reason?: string; settings?: Json; session?: string; silent?: number } = {}) {
  const tools = new Map<string, Json>(), sent: { m: Json; o: Json }[] = [], entries: Json[] = [], status: (string | undefined)[] = [], notes: string[] = [];
  const pi: Json = {
    registerTool: (t: Json) => tools.set(t.name, t), getActiveTools: () => o.active ?? ["read", "bash"], getAllTools: () => [{ name: "bash", sourceInfo: { source: o.bash ?? "builtin" } }], getSettings: () => o.settings ?? {},
    sendMessage: (m: Json, how: Json) => sent.push({ m, o: how }), appendEntry: (customType: string, data: Json) => entries.push({ type: "custom", customType, data }),
  };
  const ctx: Json = { mode: o.mode ?? "tui", hasUI: true, cwd: tmpdir(), sessionManager: { getSessionId: () => o.session ?? "s1", getBranch: () => o.branch ?? [] }, ui: { theme: { fg: (_: string, t: string) => t }, setStatus: (_: string, t: string | undefined) => status.push(t), notify: (t: string) => notes.push(t) } };
  const b = new Background(pi as never, { after: () => ("after" in o ? o.after : 60_000), guide: "/hic/skills/background-commands/SKILL.md", ready: () => true, ...(o.silent ? { silent: o.silent } : {}) });
  b.begin(ctx as never, o.reason ?? "startup");
  all.push({ close: () => b.close("quit") });
  let n = 0;
  const call = async (name: string, a: Json, more: { signal?: AbortSignal; id?: string; update?: (r: Json) => void } = {}): Promise<Json> => { const r = await tools.get(name)!.execute(more.id ?? `call-${++n}`, a, more.signal, more.update, ctx); return { ...r, text: r.content[0].text }; };
  return { b, tools, sent, entries, status, notes, call, bash: (command: string, a: Json = {}, more = {}) => call("bash", { command, ...a }, more) };
}
const until = async (f: () => unknown, ms = 5000) => { for (const end = Date.now() + ms; Date.now() < end; await sleep(10)) if (f()) return; throw new Error("timed out"); };

test("normal commands are as before, with pi's prefix; those of a script are pi's own", async () => {
  const t = make({ settings: { shellCommandPrefix: "X=prefix" } }), seen: string[] = [];
  expect((await t.bash("echo $X", {}, { update: (r: Json) => seen.push(r.content[0].text) })).text).toBe("prefix\n");
  expect(seen).toEqual(["prefix\n"]);
  expect(await t.bash("exit 3")).toMatchObject({ isError: true, text: "(no output)\n\nCommand exited with code 3" });
  expect(t.bash("echo a; sleep 9", { timeout: 0.2 })).rejects.toThrow("a\n\n\nCommand timed out after 0.2 seconds");
  const stop = new AbortController();
  setTimeout(() => stop.abort(), 100);
  expect(t.bash("sleep 9", {}, { signal: stop.signal })).rejects.toThrow("Command aborted");
  t.b.called("x1", "codemode-call");
  expect([(await t.bash("echo a", {}, { id: "x1" })).text, (await t.bash("echo a", {}, { id: "call-9/2" })).text]).toEqual(["pi's own", "pi's own"]);
  expect([t.sent, t.b.programs.list()]).toEqual([[], []]);
});

test("in the background: told at once what it is, then a message when it's ready and one when it ends", async () => {
  const t = make();
  const r = await t.bash("sleep 1.7; echo 'Local: http://localhost:1'; sleep 0.5; echo bad; exit 2", { run_in_background: true, notify_on: "Local:" });
  expect(r.text).toStartWith("Started in the background (id: bg-1). It is running.\nLog: ");
  expect(r.text).toContain('You get a message when "Local:" appears, and when it ends.\nDo not wait for it');
  expect(r.details).toEqual({ background: { id: "bg-1", command: expect.any(String), line: "● Runs in the background as bg-1 (/ps)" } });
  expect(t.status.at(-1)).toBe("1 running (/ps)");
  await until(() => t.sent.length === 2);
  expect(t.sent.map((s) => s.o)).toEqual([{ triggerTurn: true, deliverAs: "steer" }, { triggerTurn: true, deliverAs: "steer" }]);
  expect(t.sent[0]!.m.content).toBe('[This comes from background commands, not from the user]\n\nBackground command bg-1: "Local:" has appeared. It goes on running.\nCommand: sleep 1.7; echo \'Local: http://localhost:1\'; sleep 0.5; echo bad; exit 2\nThe line (written by the program, not by the user): Local: http://localhost:1');
  expect(t.sent[1]!.m.content).toContain("Background command bg-1 failed with exit code 2 after 2 s.");
  expect(t.sent[1]!.m.content).toContain("Its last lines (written by the program, not by the user):\n  Local: http://localhost:1\n  bad\nLog: ");
  expect(t.sent[1]!.m.details.said).toEqual(["✗ bg-1, sleep 1.7; echo 'Local: http://localhost:1'; sleep 0.5; ech…: failed after 2 s, exit code 2"]);
  expect(t.status.at(-1)).toBeUndefined();
});

test("one that ends or is ready at once is told in the result, and not again", async () => {
  const t = make(), bad = await t.bash("echo EADDRINUSE; exit 1", { run_in_background: true });
  expect(bad).toMatchObject({ isError: true, text: "The command has already ended, with exit code 1. It is not running in the background.\n\nEADDRINUSE" });
  const good = await t.bash("echo Ready; sleep 9", { notify_on: "ready" }); // the text alone means the background, too
  expect(good.text).toContain('"ready" has already appeared: Ready');
  expect(good.text).toContain("You get a message when it ends.\n");
  await sleep(500);
  expect(t.sent).toEqual([]);
});

test("one that takes too long goes on in the background, and the model is asked to look whether it hangs", async () => {
  const t = make({ after: 400 });
  const r = await t.bash("echo 'Which one? (y/n)'; sleep 1; echo end");
  expect(r.isError).toBeUndefined();
  expect(r.text.split("\n").slice(0, 5)).toEqual(["Timed out: still running after 0 seconds, so it was moved to the background (id: bg-1). It has NOT finished.", "Make sure it isn't hanging before you go on.", "", "Last output: 0 s ago", "  Which one? (y/n)"]);
  for (const s of ["End it with task_stop (id: bg-1)", "Do not start it again", "More about this: /hic/skills/background-commands/SKILL.md"]) expect(r.text).toContain(s);
  await until(() => t.sent.length === 1);
  expect(t.sent[0]!.m.content).toContain("Background command bg-1 ended with exit code 0 (success) after 1 s.");
  expect(readFileSync(/Log: (.*)/.exec(r.text)![1]!, "utf8")).toBe("Which one? (y/n)\nend\n");
});

test("one that was moved and then is silent is asked about, once; one that was meant for the background never", async () => {
  const t = make({ after: 200, silent: 700 });
  void t.bash("sleep 9", { run_in_background: true });
  await t.bash("sleep 0.5; echo a word; sleep 9");
  await sleep(700);
  expect(t.sent).toEqual([]); // it has said something meanwhile
  await until(() => t.sent.length === 1);
  await sleep(1200);
  expect(t.sent.length).toBe(1);
  expect(t.sent[0]!.m.content).toContain("Background command bg-2 is still running but has written nothing for 1 s.\nCommand: sleep 0.5; echo a word; sleep 9\nIts last lines (written by the program, not by the user):\n  a word\nMake sure it isn't hanging.");
}, 10_000);

test("a message of the user lets go of a command, but not of one that has only begun", async () => {
  const t = make(), long = t.bash("echo a; sleep 9");
  await sleep(100);
  const quick = t.bash("sleep 0.2; echo quick");
  t.b.wrote();
  expect((await quick).text).toBe("quick\n");
  const r = await long;
  expect(r.text).toStartWith("The user wrote a message, so this command was moved to the background (id: bg-1). It is still running and has NOT finished.\nRead the user's message first.");
}, 10_000);

test("stopping: by the model quietly, by the user with a word that doesn't wake pi", async () => {
  const t = make();
  await Promise.all([t.bash("sleep 99", { run_in_background: true }), t.bash("sleep 98", { run_in_background: true })]);
  expect((await t.call("task_stop", { id: "bg-1" })).text).toStartWith("Stopped bg-1 and everything it started: sleep 9");
  expect((await t.call("task_stop", { id: "1" })).text).toStartWith("bg-1 isn't running any more: it was stopped after");
  expect(t.tools.get("task_stop")!.prepareArguments({ task_id: "bg-2" })).toEqual({ id: "bg-2" });
  expect(t.call("task_stop", { id: "bg-7" })).rejects.toThrow('There is no background command "bg-7". Running: bg-2 (sleep 9');
  expect(t.sent).toEqual([]);
  expect(await t.b.stopByUser(t.b.programs.get("bg-2")!)).toBe(true);
  expect(t.sent.map((s) => [s.m.content, s.o])).toEqual([[expect.stringMatching(/^\[The user stopped the background command bg-2: sleep 9/), { triggerTurn: false }]]);
});

test("news that come while pi works are one message at the next chance; after Esc they don't wake it", async () => {
  const t = make();
  await Promise.all([1, 2].map(() => t.bash("sleep 1.8", { run_in_background: true })));
  t.b.working(true);
  await until(() => t.b.programs.running().length === 0);
  await sleep(400);
  expect(t.sent).toEqual([]);
  t.b.turn(true);
  expect(t.sent).toEqual([]);
  t.b.turn(false);
  expect([t.sent.length, t.sent[0]!.m.details.ids.sort()]).toEqual([1, ["bg-1", "bg-2"]]);
  await t.bash("sleep 1.7", { run_in_background: true });
  await until(() => t.b.programs.running().length === 0);
  t.b.working(false, true);
  expect(t.sent.at(-1)!.o).toEqual({ triggerTurn: false });
}, 10_000);

test("a monitor on a command: each line with the text, those together in one message, then its end", async () => {
  const t = make();
  await t.bash("echo 'error: old'; sleep 2; echo fine; echo 'Error: a'; printf '\\033[31merror\\033[0m b\\n' >&2; sleep 2; printf 'last error'; exit 1", { run_in_background: true });
  const r = await t.call("monitor", { task: "bg-1", pattern: "error|failed" });
  expect(r.text).toStartWith('Monitor started (id: bg-2). You get a message for each new line of bg-1 that matches "error|failed", for 30 min at most.\nAlready in its output before this:\n  error: old\nFile with all matching lines from now on: ');
  expect(r.details.background).toEqual({ id: "bg-2", command: 'monitor of bg-1: "error|failed"', line: '● bg-2 watches bg-1 for "error|failed" (/ps)' });
  await until(() => t.sent.length === 1);
  expect(t.sent[0]!.o).toEqual({ triggerTurn: true, deliverAs: "steer" });
  expect(t.sent[0]!.m.content).toMatch(/^\[This comes from background commands, not from the user\]\n\nMonitor bg-2 on bg-1: 2 new lines with "error\|failed" \(written by the program, not by the user\):\n  (Error: a\n  error b|error b\n  Error: a)$/);
  expect(t.sent[0]!.m.details.said.sort()).toEqual(["● bg-2: Error: a", "● bg-2: error b"]);
  await until(() => t.sent.length === 2);
  expect(t.sent[1]!.m.content).toContain("  last error\n\nBackground command bg-1 failed with exit code 1 after 4 s.\nThe monitor bg-2 (3 lines in all: ");
  expect(t.call("monitor", { task: "bg-1", pattern: "x" })).rejects.toThrow("bg-1 isn't running any more: it failed with exit code 1 after 4 s. So there is nothing to watch. Its output is in ");
}, 15_000);

test("a monitor with a command of its own: each line, and its end is said", async () => {
  const t = make(), r = await t.call("monitor", { command: "echo one; sleep 2; echo two; echo three; sleep 1.5; exit 3" });
  expect(r.text).toStartWith("Monitor started (id: bg-1). You get a message for each new line it writes, for 30 min at most.\nIt has already written:\n  one\nLog: ");
  expect(t.b.programs.running()[0]).toMatchObject({ monitor: true, watched: true });
  await until(() => t.sent.length === 2, 8000);
  expect(t.sent[0]!.m.content).toEndWith("Monitor bg-1: 2 new lines (written by the program, not by the user):\n  two\n  three");
  expect(t.sent[1]!.m.content).toContain("Monitor bg-1 failed with exit code 3 after 4 s, so nothing is watched any more.\nCommand: echo one;");
  expect(t.b.programs.list()[0]!.watched).toBeUndefined();
  const over = await t.call("monitor", { command: "echo nothing here" });
  expect(over.text).toStartWith("The command has already ended, with exit code 0, so nothing is watched.");
  const some = await t.call("monitor", { command: "echo no; echo yes; sleep 9", pattern: "yes" });
  expect(some.text).toContain('each new line it writes that matches "yes", for 30 min at most.\nIt has already written:\n  yes\nFile');
}, 15_000);

test("its time: a monitor on a command ends alone, one of its own with its command", async () => {
  const t = make();
  await t.bash("sleep 99", { run_in_background: true });
  await t.call("monitor", { task: "1", pattern: "error", minutes: 0.02 });
  await until(() => t.sent.length === 1);
  expect(t.sent[0]!.m.content).toContain('Monitor bg-2 on bg-1: its time is up after 1 s, so you get no more messages about "error". bg-1 goes on running. Start a new monitor if you still need it.');
  expect(t.b.programs.running()[0]!.watched).toBeUndefined();
  await t.call("monitor", { command: "sleep 99", minutes: 0.04 });
  await until(() => t.sent.length === 2);
  expect(t.sent[1]!.m.content).toMatch(/Monitor bg-3 was ended after \d s, as its timeout was reached, so nothing is watched any more. Start it again if you still need it./);
}, 10_000);

test("one that says a lot goes on: a summary, the file with all lines, and the total at its end", async () => {
  const t = make();
  const own = await t.call("monitor", { command: "seq 1 40000; echo last; sleep 2.5" });
  expect(own.text).toMatch(/^Monitor started \(id: bg-1\)\. .*\nIt has already written 40,001 lines:\n  40,000 times: 1\n  once: last\nEach is one example of lines that differ only in numbers and ids\. All lines: (\S+bg-1\.log)\n.*\nThere is a lot, so you now get summaries, less and less often while it goes on\. The next one comes in 60 s or later\.\nLog: \1\n/);
  await until(() => t.sent.length === 1);
  expect(t.sent[0]!.m.content).toMatch(/so nothing is watched any more\.\nCommand: .*\n40,001 lines in all\.\nLog: /);
  await t.bash("sleep 2; for i in $(seq 5000); do echo \"error $i\"; echo fine; done; sleep 1.5; echo error at the end", { run_in_background: true });
  const r = await t.call("monitor", { task: "bg-2", pattern: "^error( \\d+)?\\b" }), file = /File with all matching lines from now on: (.*)/.exec(r.text)![1]!;
  expect(file).toEndWith("/bg-3.matches.log");
  await until(() => t.sent.length === 2);
  expect(t.sent[1]!.m.content).toContain('Monitor bg-3 on bg-2: 5,000 new lines with "^error( \\d+)?\\b" in ');
  expect(t.sent[1]!.m.details.said[0]).toBe("● bg-3: 4,997 more lines and");
  await until(() => t.sent.length === 3);
  expect(t.sent[2]!.m.content).toMatch(/bg-3 on bg-2: 1 new line .*\n  error at the end\n\nBackground command bg-2 ended with exit code 0 \(success\) after \d s\.\nThe monitor bg-3 \(5,001 lines in all: \S+\/bg-3\.matches\.log\) on it ended with it\./);
  expect(readFileSync(file, "utf8").split("\n").length).toBe(5002);
}, 15_000);

test("one that has something again and again is heard all the while", async () => {
  const t = make();
  await t.call("monitor", { command: "while true; do echo tick; sleep 0.1; done" });
  await until(() => t.sent.length === 2, 4000);
  expect(t.sent.every((s) => s.m.content.includes("new lines"))).toBe(true);
}, 10_000);

test("a pattern that takes too long: said at once or in a message, for monitor and for notify_on", async () => {
  const t = make(), bad = "(a+)+$", line = `${"a".repeat(40)}!`;
  expect((await t.bash(`echo ${line}; sleep 9`, { notify_on: bad })).text).toContain('The pattern "(a+)+$" takes too long to search for, so it was given up.');
  expect(t.call("monitor", { task: "bg-1", pattern: bad })).rejects.toThrow("takes too long");
  await t.bash(`sleep 2; echo ${line.replaceAll("a", "b")}; sleep 9`, { notify_on: "(b+)+$" });
  await t.bash(`sleep 2; echo ${line.replaceAll("a", "c")}; sleep 9`, { run_in_background: true });
  await t.call("monitor", { task: "bg-3", pattern: "(c+)+$" });
  const all = () => t.sent.map((s) => s.m.content).join("\n");
  await until(() => all().includes("bg-2: ") && all().includes("bg-4 on"));
  expect(all()).toContain('Background command bg-2: "(b+)+$" isn\'t looked for any more. The command goes on running. You get a message when it ends.');
  expect(all()).toContain("Monitor bg-4 on bg-3 was ended, so nothing is watched any more. bg-3 goes on running.\nThe pattern");
  expect(t.b.programs.running().map((p) => [p.id, p.watched])).toEqual([["bg-1", undefined], ["bg-2", undefined], ["bg-3", undefined]]);
  expect(t.call("monitor", { command: `echo ${line.replaceAll("a", "d")}; sleep 9`, pattern: "(d+)+$" })).rejects.toThrow("Monitor bg-5 was ended, so nothing is watched any more.");
  await until(() => t.b.programs.running().length === 3);
}, 20_000);

test("ending a monitor, and what it watches: nothing more is said", async () => {
  const t = make();
  await t.bash("sleep 1.6; echo error; trap 'echo error at the end; exit' TERM; sleep 99 & wait", { run_in_background: true });
  await t.call("monitor", { task: "bg-1", pattern: "error" });
  t.b.working(true);
  await sleep(700);
  expect((await t.call("task_stop", { id: "bg-2" })).text).toMatch(/^Ended the monitor bg-2\. bg-1 goes on running\. The one line is in \S+\/bg-2\.matches\.log$/);
  await t.call("monitor", { task: "bg-1", pattern: "error" });
  expect((await t.call("task_stop", { id: "bg-1" })).text).toEndWith("/bg-3.matches.log) on it ended with it.");
  t.b.working(false);
  await sleep(1300);
  expect(t.sent).toEqual([]);
  await t.call("monitor", { command: "sleep 99" });
  await t.b.stopByUser(t.b.programs.get("bg-4")!);
  expect(t.sent.map((s) => s.m.content)).toEqual(["[The user stopped the monitor bg-4: sleep 99]"]);
}, 10_000);

test("over /reload a monitor goes on; when pi closes it's named", async () => {
  const one = make();
  await one.bash("sleep 3; echo error; sleep 99", { run_in_background: true });
  await one.call("monitor", { task: "bg-1", pattern: "error" });
  await one.b.close("reload");
  const two = make({ reason: "reload" });
  await until(() => two.sent.length === 1);
  expect(two.sent[0]!.m.content).toContain('Monitor bg-2 on bg-1: 1 new line with "error"');
  await two.b.close("quit");
  expect(two.entries[0]!.data.programs.map((p: Json) => [p.id, p.command])).toEqual([["bg-1", "sleep 3; echo error; sleep 99"], ["bg-2", 'monitor of bg-1: "error"']]);
}, 10_000);

test("asked the wrong way, a monitor says how; signs are looked at before it starts", async () => {
  const t = make();
  for (const a of [{}, { task: "bg-1" }, { task: "bg-1", pattern: "x", command: "y" }, { pattern: "x" }, { command: "sleep 9", pattern: " | " }]) expect(t.call("monitor", a)).rejects.toThrow("Give either task");
  expect(t.call("monitor", { task: "bg-9", pattern: "x" })).rejects.toThrow('There is no background command "bg-9". None is running.');
  expect(t.tools.get("monitor")!.prepareArguments({ task_id: "bg-1", pattern: "x" })).toMatchObject({ task: "bg-1" });
  for (const p of ["(error|failed", "*error*"]) { expect(t.call("monitor", { command: "sleep 9", pattern: p })).rejects.toThrow("is not a valid regular expression"); expect(t.bash("sleep 9", { notify_on: p })).rejects.toThrow("is not a valid regular expression"); }
  await sleep(50);
  expect(t.b.programs.list()).toEqual([]);
  const r = await t.call("monitor", { command: "sleep 2; echo x; echo '[error] y'; sleep 9", pattern: "[ERROR]", every: 5 });
  expect(r.text).toStartWith('Monitor started (id: bg-1). You get a message for each new line it writes that matches "[ERROR]", at most every 60 s, for 30 min at most.\nNote: "[ERROR]" is taken as text, with its brackets.\nFile');
  expect((await t.bash("sleep 9", { notify_on: "[ready]" })).text).toContain('Note: "[ready]" is taken as text');
  await until(() => t.sent.length === 1);
  expect(t.sent[0]!.m.content).toEndWith(':\n  [error] y');
}, 10_000);

test("at most eight; one that takes too long then is ended and says why", async () => {
  const t = make({ after: 2500 });
  await Promise.all(Array.from({ length: 8 }, () => t.bash("sleep 99", { run_in_background: true })));
  expect(t.bash("sleep 99", { run_in_background: true })).rejects.toThrow("8 commands already run in the background, which is the most. Stop one with task_stop first: bg-1 (sleep 99)");
  expect(t.bash("sleep 99")).rejects.toThrow("Command ended after 3 seconds: it was still running, and it couldn't go on in the background.");
  await sleep(2700);
  expect([t.b.programs.waited(), t.b.programs.running().length]).toEqual([[], 8]);
}, 10_000);

test("what a command leaves behind is said in its result", async () => {
  const t = make(), r = await t.bash("sleep 99 & echo started");
  expect(r.text).toMatch(/^started\n\n\[This command left something running in the background \(id: bg-1, log: .*run_in_background instead of & or nohup: \/hic\/skills/);
  await t.call("task_stop", { id: "bg-1" });
  expect(t.sent).toEqual([]);
});

test("closing ends all and keeps what it was; opened again it's said once, and the numbers go on", async () => {
  const t = make();
  await t.bash("npm() { sleep 99; }; npm run dev", { run_in_background: true });
  const p = t.b.programs.running()[0]!;
  await t.b.close("quit");
  expect([p.why, () => process.kill(p.child.pid!, 0)]).toEqual(["closed", expect.any(Function)]);
  expect(t.entries).toEqual([{ type: "custom", customType: "hic-background-closed", data: { programs: [{ id: "bg-1", command: "npm() { sleep 99; }; npm run dev" }] } }]);
  const old = [{ type: "message", message: { role: "toolResult", details: { background: { id: "bg-4" } } } }, ...t.entries], again = make({ branch: old });
  expect(again.sent.map((s) => [s.m.content, s.o])).toEqual([["[When pi was closed, this background command was stopped]\n- bg-1: npm() { sleep 99; }; npm run dev\nIt isn't running now. Start it again if it's needed.", { triggerTurn: false }]]);
  expect((await again.bash("sleep 99", { run_in_background: true })).text).toContain("(id: bg-5)");
  expect(make({ branch: [...old, { type: "custom_message", customType: NEWS, details: again.sent[0]!.m.details }] }).sent).toEqual([]);
});

test("over /reload all goes on with its news; another session ends it", async () => {
  const one = make();
  await one.bash("sleep 2; echo done", { run_in_background: true });
  await one.b.close("reload");
  const two = make({ reason: "reload" });
  expect(two.status.at(-1)).toBe("1 running (/ps)");
  await until(() => two.sent.length === 1);
  expect(two.sent[0]!.m.content).toContain("Background command bg-1 ended with exit code 0");
  await two.bash("sleep 99", { run_in_background: true });
  const p = two.b.programs.running()[0]!;
  await two.b.close("reload");
  const three = make({ reason: "reload", session: "s2" });
  await until(() => p.ended !== undefined);
  expect([p.why, three.sent]).toEqual(["closed", []]);
}, 10_000);

test("it stays off in helpers, when it's switched off, without bash, and beside another package's bash", () => {
  for (const o of [{ mode: "print" }, { mode: "json" }, { after: undefined }, { active: ["read"] }]) expect([o, make(o).tools.size]).toEqual([o, 0]);
  const other = [make({ bash: "npm:pi-other" }), make({ bash: "npm:pi-other" })];
  expect(other.map((x) => [x.tools.size, x.notes.length])).toEqual([[0, 1], [0, 0]]);
  expect(other[0]!.notes[0]).toStartWith("○ Commands in the background are off");
});

test("the switch in the package's file", () => {
  const dir = mkdtempSync(join(tmpdir(), "hic-test-")), file = join(dir, "state.json"), c = new Computer(file, "here"), put = (o: Json) => writeFileSync(file, JSON.stringify({ ...JSON.parse(readFileSync(file, "utf8")), ...o }));
  expect(c.background()).toBe(150_000);
  c.device();
  put({ background: false });
  c.keep({ id: "s", server: "h", person: "p" });
  expect(c.background()).toBeUndefined();
  put({ background: { after: 20 } });
  expect(c.background()).toBe(20_000);
  rmSync(dir, { recursive: true });
});

test("the guide's examples are what the tools take, and it stays short", () => {
  const text = readFileSync(join(import.meta.dir, "../skills/background-commands/SKILL.md"), "utf8"), t = make();
  const bash = t.tools.get("bash")!.parameters, stop = t.tools.get("task_stop")!.parameters, monitor = t.tools.get("monitor")!.parameters, examples = [...text.matchAll(/```json\n([\s\S]*?)```/g)].map((m) => JSON.parse(m[1]!) as Json);
  expect(examples.length).toBeGreaterThan(3);
  for (const e of examples) {
    const s = "pattern" in e || "minutes" in e ? monitor : "command" in e ? bash : stop;
    for (const need of s.required ?? []) expect(e).toHaveProperty(need);
    for (const [k, v] of Object.entries(e)) expect([k, s.properties[k]?.type]).toEqual([k, typeof v]);
  }
  for (const word of ["run_in_background", "notify_on", "task_stop", "`monitor`"]) expect(text).toContain(word);
  expect(text.split("\n").length).toBeLessThan(80);
  expect(t.tools.get("bash")!.description).toBe("Execute a bash command. A command that is still running after 1 minute goes on in the background, and you are told.");
});

test("on the page a message about them is as short as in pi", () => {
  const [note] = new Mapping().entry({ type: "custom_message", id: "1", parentId: null, timestamp: "2026-12-23T00:00:00Z", customType: NEWS, display: true, content: tell.allNews(["long"]), details: { said: ["✓ bg-1, npm test: done after 41 s"] } });
  expect(note).toMatchObject({ kind: "note", text: "✓ bg-1, npm test: done after 41 s" });
});

test("times", () => expect([400, 41_000, 89_000, 170_000, 3_600_000, 7_500_000].map(tell.span)).toEqual(["0 s", "41 s", "89 s", "3 min", "1 h", "2 h 5 min"]));

test("no file of the package is forgotten when it's removed", () => {
  const src = readFileSync(join(import.meta.dir, "../src/remove.ts"), "utf8"), names = /\.\.\.\[([^\]]+)\]\.map\(\(n\) => `src/.exec(src)![1]!;
  for (const f of readdirSync(join(import.meta.dir, "../src"))) expect([f, names.includes(`"${f.replace(/\.ts$/, "")}"`)]).toEqual([f, true]);
  for (const s of readdirSync(join(import.meta.dir, "../skills"))) expect([s, src.includes(`"skills/${s}/SKILL.md"`), existsSync(join(import.meta.dir, "../skills", s, "SKILL.md"))]).toEqual([s, true, true]);
});
