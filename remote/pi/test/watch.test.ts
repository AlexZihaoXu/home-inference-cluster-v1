// What pages are shown of a command in the background, with real programs.

import { afterEach, expect, test } from "bun:test";
import { tmpdir } from "node:os";
import { Monitors, type Monitor } from "../hic-background-tasks/src/monitor.ts";
import { Programs, sleep, type Program } from "../hic-background-tasks/src/programs.ts";
import type { Said } from "../hic-core/src/protocol.ts";
import { Hider } from "../hic-core/src/secrets.ts";
import { Cleaner, Watch } from "../hic-background-tasks/src/watch.ts";

const until = async (f: () => unknown, ms = 6000) => { for (const end = Date.now() + ms; Date.now() < end; await sleep(10)) if (f()) return; throw new Error("timed out"); };
const all: Programs[] = [];
afterEach(async () => { for (const p of all.splice(0)) await p.stopAll("closed"); });

function make(open = true) {
  const programs = new Programs(), said: Said[] = [];
  all.push(programs);
  const watch = new Watch({ programs, say: (m) => said.push(m), open: () => open, secrets: () => ["the-very-secret-key"], stop: (p) => programs.stop(p, "stopped") });
  programs.on = { changed: () => watch.changed() };
  const run = (command: string): Program => { const p = programs.start({ command, run: command, cwd: tmpdir(), env: process.env, shell: { shell: "/bin/bash", args: ["-c"] } }); programs.background(p, "asked"); return p; };
  /** What a page has after all that was said to it. */
  const page = (to: string) => said.reduce((t, m) => (m.t !== "out" || m.to !== to || m.gone ? t : m.fresh ? String(m.text) : t + String(m.text)), "");
  return { programs, watch, said, run, page, outs: () => said.filter((m) => m.t === "out") };
}

test("the output from before, then what comes, then its end; nothing for a page that has left", async () => {
  const t = make(), p = t.run("echo one; sleep 0.5; printf 'tw'; sleep 0.4; echo o; sleep 0.4; echo three; sleep 0.4; echo four");
  await until(() => p.wrote);
  expect(t.outs()).toEqual([]);
  t.watch.look("a", "bg-1");
  t.watch.look("b", "bg-1");
  expect(t.outs()).toEqual(["a", "b"].map((to) => ({ t: "out", to, text: "one\n", fresh: true })));
  await until(() => t.page("a").includes("three"));
  t.watch.unlook("b");
  await until(() => t.page("a").includes("four"));
  expect([t.page("a"), t.page("b")]).toEqual(["one\ntwo\nthree\nfour\n", "one\ntwo\nthree\n"]);
  t.watch.look("late", "bg-1");
  expect(t.page("late")).toBe("one\ntwo\nthree\nfour\n");
  t.watch.look("none", "bg-7");
  expect(t.said.at(-1)).toEqual({ t: "out", to: "none", gone: true });
});

test("one that waits for an answer shows its question, though the line has no end", async () => {
  const t = make();
  t.run("printf 'Overwrite? (y/n)'; sleep 20");
  await sleep(100);
  t.watch.look("a", "bg-1");
  await until(() => t.page("a") === "Overwrite? (y/n)");
});

test("one that never stops writing: little is sent, always its end, and pi isn't held up", async () => {
  const t = make();
  t.run("yes 'a line that is written again and again'");
  t.watch.look("a", "bg-1");
  let late = 0;
  for (let i = 0, was = performance.now(); i < 100; i++) { await sleep(20); const now = performance.now(); late = Math.max(late, now - was - 20); was = now; }
  const bytes = t.outs().reduce((n, m) => n + String(m.text).length, 0);
  expect(t.outs().length).toBeLessThan(14);
  expect(bytes).toBeLessThan(400_000);
  expect(t.outs().at(-1)).toMatchObject({ fresh: true, cut: true });
  expect(String(t.outs().at(-1)!.text)).toStartWith("a line that is");
  expect(late).toBeLessThan(700); // also on a slow computer that has other things to do
  t.watch.close();
  const n = t.outs().length;
  await sleep(600);
  expect(t.outs().length).toBe(n);
});

test("secrets stay on the computer, also in pieces, at a cut and in the command", async () => {
  const t = make();
  t.run("printf 'key the-very-'; sleep 0.4; echo secret-key; echo 'password=hunter2horse'; printf 'PASSWORD=corr'; sleep 0.3; echo 'ecthorse9'; sleep 0.3; echo end");
  t.watch.look("a", "bg-1");
  await until(() => t.page("a").includes("end"));
  expect(t.page("a")).toBe("key [hidden]\npassword=[hidden]\nPASSWORD=[hidden]\nend\n");
  expect(JSON.stringify(t.outs())).not.toMatch(/hunter2|corr|very-/);
  expect(JSON.stringify(t.said)).not.toContain("hunter2");
  // The beginning of a key block is cut off.
  const p = t.run("echo '-----BEGIN RSA PRIVATE KEY-----'; for i in $(seq 1500); do echo MIIEowIBAAKCAQEAx0x0x0x0x0x0x0x0x0x0x0x0x0x0x0x0x0x0x0x0x0x0x0; done; echo '-----END RSA PRIVATE KEY-----'; echo after");
  await until(() => p.ended);
  t.watch.look("k", "bg-2");
  expect(t.page("k")).toBe("[hidden]\n-----END RSA PRIVATE KEY-----\nafter\n");
});

test("the list: how each is or went, and not who has no page open", async () => {
  const t = make(), closed = make(false);
  closed.run("true");
  const fine = t.run("true"), bad = t.run("exit 3"), long = t.run(`sleep 30 # ${"x".repeat(5000)}`);
  await until(() => fine.ended && bad.ended);
  t.watch.tell();
  const list = t.said.at(-1)!.list as Record<string, unknown>[];
  expect(list.map((p) => [p.id, p.state, p.code])).toEqual([["bg-1", "done", undefined], ["bg-2", "failed", 3], ["bg-3", "running", undefined]]);
  expect(String(list[2]!.command).length).toBe(2001);
  expect(await t.watch.end("bg-3")).toBeUndefined();
  expect([long.why, (t.said.findLast((m) => m.t === "programs")!.list as { state: string }[])[2]!.state]).toEqual(["stopped", "stopped"]);
  expect(t.said.some((m) => m.t === "programs" && (m.list as { state: string }[])[2]?.state === "stopping")).toBe(true);
  expect(closed.said).toEqual([]);
});

test("a monitor on a command is in the list too: what one sees is how its looks went, without secrets; Stop ends it, and the command goes on", async () => {
  const programs = new Programs(), said: Said[] = [], monitors = new Monitors({ line: () => {}, slow: () => {}, expired: () => {} });
  all.push(programs);
  const watch = new Watch({ programs, say: (m) => said.push(m), open: () => true, secrets: () => ["the-very-secret-key"], stop: (p) => programs.stop(p, "stopped"), monitors: () => monitors.list(), stopMonitor: async (m) => { monitors.drop(m); return true; } });
  const p = programs.start({ command: "sleep 30", run: "sleep 30", cwd: tmpdir(), env: process.env, shell: { shell: "/bin/bash", args: ["-c"] } });
  programs.background(p, "asked");
  const m: Monitor = monitors.add({ id: "bg-2", p, own: false, pattern: "error", minutes: 30, look: { where: "branch", prompt: "Not the-very-secret-key" } });
  watch.tell();
  expect(said.at(-1)!.list).toEqual([expect.objectContaining({ id: "bg-1", watched: true }), { id: "bg-2", command: 'monitor "error": sleep 30', monitor: true, state: "running", ms: expect.any(Number) }]);
  watch.look("a", "bg-2");
  expect(said.at(-1)).toEqual({ t: "out", to: "a", fresh: true, text: "Watches bg-1: sleep 30\nFor: error\n\nA branch of the conversation looks at new lines first\n\nWhat counts: Not [hidden]" });
  Object.assign(m, { looks: 1, looked: { at: Date.now(), end: "nothing", line: "nothing new" }, note: "redis is known" });
  watch.changed();
  expect(String(said.at(-1)!.text)).toMatch(/1 look so far\n[^]*Last look \d\d:\d\d: nothing new\n\nNote for the next look: redis is known$/);
  expect(await watch.end("bg-2")).toBeUndefined();
  watch.changed();
  expect([said.at(-1), monitors.list(), p.ended, await watch.end("bg-2")]).toEqual([{ t: "out", to: "a", gone: true }, [], undefined, "unknown"]);
});

test("a terminal's own signs are taken out, wherever a piece ends, and a line that is written over is sent once", () => {
  const whole = "\u001b[32mgreen\u001b[0m\r\n\u001b]0;title\u0007 10%\r 50%\r100%\ndone \u202e\u0007x\n\u001b]8;;http://a\u001b\\link\u001b]8;;\u001b\\\n", want = "green\n100%\ndone x\nlink\n";
  const page = (s: string) => s.replace(/[^\n]*\r(?=[^\n])/g, "").replace(/\r/g, "");
  expect(page(new Cleaner().push(whole))).toBe(want);
  for (let size = 1; size < 20; size++) { const c = new Cleaner(); let out = ""; for (let i = 0; i < whole.length; i += size) out += c.push(whole.slice(i, i + size)); expect(page(out)).toBe(want); }
  const c = new Cleaner();
  c.push("at 0%");
  expect(c.push(Array.from({ length: 1000 }, (_, i) => `\rat ${i}`).join(""))).toBe("\rat 999");
});

test("a line that is shown before its end: what comes of a secret after that is still hidden", () => {
  const h = new Hider();
  expect([h.push("a password=hun"), h.settle(), h.push("ter2horse b\n")]).toEqual(["a ", "password=hun", "[hidden] b\n"]);
  const k = new Hider();
  expect([k.push("-----BEGIN RSA PRIV"), k.settle()]).toEqual(["", ""]);
});
