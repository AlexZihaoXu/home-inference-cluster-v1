import { afterEach, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { clearLogs, lines } from "../hic-core/src/programs.ts";
import { groupAlive, Programs, sleep, type Order, type Program } from "../hic-background-tasks/src/programs.ts";

const shell = { shell: "/bin/bash", args: ["-c"] };
const open: Programs[] = [];
afterEach(async () => { for (const p of open.splice(0)) await p.stopAll("closed", 300); });
function make() { const p = new Programs(); open.push(p); return p; }
const order = (command: string, more: Partial<Order> = {}): Order => ({ command, run: command, cwd: tmpdir(), env: process.env, shell, ...more });
const until = async (f: () => unknown, ms = 5000) => { for (const end = Date.now() + ms; Date.now() < end; await sleep(10)) if (f()) return; throw new Error("timed out"); };
const text = (p: Program) => readFileSync(p.log, "utf8");

test("one that is waited for gives its output and code, as quick as before", async () => {
  const all = make(), got: string[] = [], t = performance.now();
  const p = all.start(order("echo one; echo two >&2; exit 3", { data: (b) => got.push(b.toString()) }));
  expect(await all.wait(p)).toEqual({ left: false });
  expect([p.code, p.why, got.join("").split("\n").sort().join("")]).toEqual([3, "exit", "onetwo"]);
  expect(performance.now() - t).toBeLessThan(400);
  expect([all.list(), all.waited()]).toEqual([[], []]);
});

test("in the background it has a log that only the user can read, and says when its text comes and when it ends", async () => {
  const all = make(), said: string[] = [];
  all.on = { seen: (p) => said.push(`seen ${p.seen}`), ended: (p) => said.push(`ended ${p.code}`) };
  const p = all.start(order("echo begin; sleep 0.2; printf 'Rea'; sleep 0.1; printf '\\033[32mdy in 5 ms\\n'; sleep 0.2; exit 7", { watch: "nothing|ready in" }));
  all.background(p, "asked");
  expect([p.id, all.running().length]).toEqual(["bg-1", 1]);
  await until(() => p.ended);
  expect(said).toEqual(["seen Ready in 5 ms", "ended 7"]);
  expect(text(p)).toBe("begin\nRea\x1b[32mdy in 5 ms\n");
  expect(all.last(p, 5)).toEqual(["begin", "Ready in 5 ms"]);
  expect([statSync(p.log).mode & 0o777, statSync(join(p.log, "..")).mode & 0o777]).toEqual([0o600, 0o700]);
});

test("moved later, its log has what it wrote before", async () => {
  const all = make();
  const p = all.start(order("echo before; sleep 0.3; echo after"));
  void all.wait(p);
  await sleep(120);
  expect(all.waited()).toEqual([p]);
  all.background(p, "late");
  await until(() => p.ended);
  expect(text(p)).toBe("before\nafter\n");
});

test("stopping ends all that it started, also what made a group of its own or doesn't listen", async () => {
  const all = make();
  const p = all.start(order("sleep 300 & (set -m; sleep 301 & echo $!; wait) & trap '' TERM; echo $$; while true; do sleep 0.1; done"));
  all.background(p, "asked");
  await until(() => all.last(p, 5).length >= 2);
  const pids = all.last(p, 5).map(Number);
  expect(pids.every((n) => existsSync(`/proc/${n}`) || process.platform !== "linux")).toBe(true);
  expect(await all.stop(p, "stopped", false, 300)).toBe(true);
  expect([p.why, all.running().length, groupAlive(p.child.pid!)]).toEqual(["stopped", 0, false]);
  for (const n of pids) expect(() => process.kill(n, 0)).toThrow();
});

test("its time is up; one that ends by itself is told by its code, one that can't start by its error", async () => {
  const all = make();
  const p = all.start(order("sleep 30", { limit: 0.2 }));
  await all.wait(p);
  expect(p.why).toBe("time");
  const none = all.start(order("x", { shell: { shell: "/no/such/shell", args: [] } }));
  expect(all.wait(none)).rejects.toThrow("ENOENT");
  expect(() => all.start(order("x", { cwd: "/no/such/folder" }))).toThrow();
});

test("what a command leaves behind is kept in the list, and can be stopped", async () => {
  const all = make(), got: string[] = [];
  for (const command of ["(while true; do echo tick; sleep 0.05; done) & echo done", "sleep 300 >/dev/null 2>&1 & echo done"]) {
    const p = all.start(order(command, { data: (b) => got.push(b.toString()) }));
    expect(await all.wait(p)).toEqual({ left: true });
    expect([p.how, p.ended, all.running().length]).toEqual(["left", undefined, 1]);
    expect(await all.stop(p, "stopped")).toBe(true);
    expect(all.running()).toEqual([]);
  }
  expect(got.join("")).toContain("done\n");
  // Something short after the shell isn't left behind.
  const p = all.start(order("(sleep 0.15; echo late) & echo done", { data: (b) => got.push(b.toString()) }));
  expect(await all.wait(p)).toEqual({ left: false });
  expect(got.join("")).toContain("late\n");
});

test("over /reload it goes on, nothing it writes is lost, and an end in between is noticed", async () => {
  const one = make(), two = make(), said: string[] = [];
  const p = one.start(order("for i in 1 2 3 4 5 6; do echo $i; sleep 0.15; done")), q = one.start(order("sleep 0.6; exit 4")), left = one.start(order("sleep 300 &"));
  for (const x of [p, q]) one.background(x, "asked");
  await one.wait(left);
  const handed = one.hand();
  expect(handed.programs.filter((x) => x.p.ended).length).toBe(0);
  await sleep(350);
  two.on = { ended: (x) => said.push(`${x.id} ${x.code}`) };
  two.take(handed);
  await until(() => p.ended && q.ended);
  expect(text(p)).toBe("1\n2\n3\n4\n5\n6\n");
  expect(said.sort()).toEqual(["bg-1 0", "bg-2 4"]);
  expect(two.running()).toEqual([left]);
  expect(await two.stopAll("closed")).toBe(true);
});

test("a log doesn't grow without end", async () => {
  const all = make();
  const p = all.start(order("head -c 45000000 /dev/zero | tr '\\0' x; echo; echo end"));
  all.background(p, "asked");
  await until(() => p.ended, 15_000);
  expect(statSync(p.log).size + statSync(p.log.replace(".log", ".before.log")).size).toBeLessThan(41 * 1024 * 1024);
  expect(all.last(p, 1)).toEqual(["end"]);
  expect(all.read(p).endsWith("x\nend\n")).toBe(true);
}, 20_000);

test("old logs go, other things in that folder stay", () => {
  const root = mkdtempSync(join(tmpdir(), "hic-test-")), dir = (n: string, file: string) => { mkdirSync(join(root, n)); writeFileSync(join(root, n, file), ""); for (const f of [join(root, n, file), join(root, n)]) utimesSync(f, 1, 1); };
  dir("hic-bg-Ab12Cd", "bg-1.log"); for (const f of ["bg-2.matches.log", "bg-2.matches.before.log"]) writeFileSync(join(root, "hic-bg-Ab12Cd", f), ""); for (const f of [...readdirSync(join(root, "hic-bg-Ab12Cd")), ""]) utimesSync(join(root, "hic-bg-Ab12Cd", f), 1, 1); dir("hic-bg-Ab12Ce", "mine.txt"); dir("hic-bg-other", "bg-1.log"); mkdirSync(join(root, "hic-bg-Fresh1"));
  clearLogs(1000, root);
  expect(["hic-bg-Ab12Cd", "hic-bg-Ab12Ce", "hic-bg-other", "hic-bg-Fresh1"].map((n) => existsSync(join(root, n)))).toEqual([false, true, true, true]);
  rmSync(root, { recursive: true });
});

test("what is looked for: seen without a line's end, and in the last words; one that takes too long is given up", async () => {
  const all = make(), said: string[] = [];
  all.on = { seen: (p) => said.push(`${p.command.slice(-3)}: ${p.seen}`), slow: (p) => said.push(`slow ${p.watch}`) };
  const go = (command: string, watch: string) => { const p = all.start(order(command, { watch })); all.background(p, "asked"); return p; };
  go("printf 'a\\r\\033[1mPort: \\033[0m80 ok'; sleep 9 #1", "port: \\d+");
  const last = go("printf 'the end' #2", "^the (end|beginning)$"), bad = go(`printf 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa!'; sleep 1; echo; sleep 9 #3`, "(a+)+$");
  await until(() => said.length === 3 && last.ended);
  expect(said.sort()).toEqual([" #1: Port: 80 ok", " #2: the end", "slow (a+)+$"]);
  expect([bad.slow, bad.ended]).toEqual([true, undefined]);
  await all.stopAll("closed");
});

test("last lines as they'd be read", () => {
  expect(lines("a\r\n10%\r50%\r100%\n\x1b[31mred\x1b[0m\n\n", 3)).toEqual(["a", "100%", "red"]);
  expect(lines("x".repeat(300), 1, 20)).toEqual([`${"x".repeat(19)}…`]);
});
