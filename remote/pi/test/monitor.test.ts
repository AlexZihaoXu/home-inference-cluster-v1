// Monitors without a program, and with a clock of their own: what goes into the file, and when pi is told.

import { afterEach, beforeEach, expect, jest, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { kindOf, Monitors, type Monitor, type Told } from "../hic-background-tasks/src/monitor.ts";
import type { Program } from "../hic-background-tasks/src/programs.ts";
import * as tell from "../hic-background-tasks/src/tell.ts";

let dir = "", told: { at: number; t: Told; text: string }[] = [], slow: Monitor[] = [], all: Monitors;
const T0 = Date.parse("2026-12-24T10:00:00Z");
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "hic-test-"));
  told = []; slow = [];
  jest.useFakeTimers({ now: T0 });
  // As background.ts does it: a second later, for what else comes.
  let soon: ReturnType<typeof setTimeout> | undefined;
  all = new Monitors({ expired: () => {}, slow: (m) => slow.push(m), line: (m) => { soon ??= setTimeout(() => { soon = undefined; const t = all.told(m, true); if (t.n > 0) told.push({ at: Date.now() - T0, t, text: tell.monitorNews("lines", m, t) }); }, 1000); } });
});
afterEach(() => { all.hand(); jest.useRealTimers(); rmSync(dir, { recursive: true }); });
const begin = (o: { pattern?: string; every?: number; own?: boolean } = {}) => { const p = { id: "bg-1", log: join(dir, "bg-1.log") } as Program; return { p, m: all.add({ id: "bg-2", p, own: false, pattern: "error", minutes: 24 * 60, ...o }), say: (s: string, which: 0 | 1 = 0) => all.wrote(p, Buffer.from(s), which) }; };
const pass = (ms: number, step = ms, f?: () => void) => { for (let t = 0; t < ms; t += step) { f?.(); jest.advanceTimersByTime(step); } };
const minutes = () => told.map((x) => Math.round(x.at / 60_000));

test("few lines come one by one; the file has them whole, with the time", () => {
  const { m, say } = begin();
  expect([statSync(m.file).size, statSync(m.file).mode & 0o777, m.file]).toEqual([0, 0o600, join(dir, "bg-2.matches.log")]);
  const long = `error ${"x".repeat(3000)}`;
  say(`fine\n  \x1b[31mError\x1b[0m: a\r\n10%\r50% error\r99% good\n${long}\nerror wi`); say("thout an end"); say("error on the other\n", 1);
  pass(2000);
  expect(told.map((x) => x.t.lines)).toEqual([["Error: a", `${long.slice(0, 499)}…`, "error on the other"]]);
  const lines = readFileSync(m.file, "utf8").split("\n");
  expect(lines.map((l) => l.slice(20))).toEqual(["  Error: a", long, "error on the other", ""]);
  expect(lines[0]).toMatch(/^2026-12-2\d \d\d:\d\d:\d\d   Error: a$/);
  pass(60_000);
  say(" at last\n");
  pass(2000);
  expect(told[1]!.text).toBe('Monitor bg-2 on bg-1: 1 new line with "error" (written by the program, not by the user):\n  error without an end at last');
});

test("a flood: pi is told at once, then less and less often, with the kinds of lines, and in the end one by one again", () => {
  const { m, say } = begin();
  let i = 0;
  const flood = () => { let s = ""; for (let k = 0; k < 500; k++) s += `12:00:${i % 60} error: request ${i++} failed after 0.${i % 7} s\n`; say(s); };
  pass(20 * 60_000, 1000, flood);
  expect(minutes()).toEqual([0, 1, 3, 8, 18]);
  expect(told[0]!.text).toMatch(/^Monitor bg-2 on bg-1: \d+ new lines with "error" in \d s \(written by the program, not by the user\):\n  \d+ times: 12:00:0 error: request 0 failed after 0\.1 s\nEach is one example of lines that differ only in numbers and ids\. All lines: \S+\/bg-2\.matches\.log\nLook into it as you like, for example: grep -n -i "WORD" "\S+\/bg-2\.matches\.log" \| tail -n 20\nThere is a lot, so you now get summaries, less and less often while it goes on\. The next one comes in 60 s or later\.$/);
  // One new kind among 450,000 lines comes first.
  say("error: disk is full\n");
  pass(14 * 60_000, 1000, flood);
  const [, second] = told.at(-1)!.text.split("\n");
  expect([told.length, second]).toEqual([6, "  NEW, once: error: disk is full"]);
  expect([m.total, readFileSync(m.file, "utf8").split("\n").length - 1]).toEqual([i + 1, expect.any(Number)]);
  // It goes on every 15 minutes. Then nothing, and then one more.
  pass(60 * 60_000, 1000, flood);
  expect(told.length).toBe(10);
  pass(16 * 60_000);
  const n = told.length;
  pass(20 * 60_000);
  expect(told.length).toBe(n);
  say("error: one more\n");
  pass(1100);
  expect(told.at(-1)!.text).toBe('Monitor bg-2 on bg-1: 1 new line with "error" (written by the program, not by the user):\n  error: one more\nIt is calm again: from now on you get each line at once.');
  say("error: and more\n");
  pass(1100);
  expect(told.at(-1)!.text).toEndWith("\n  error: and more");
}, 30_000);

test("few lines, but all the time: they're collected too, and none is lost", () => {
  const { say } = begin();
  let i = 0;
  pass(3 * 3600_000, 20_000, () => say(`error ${i++}\n`));
  pass(20 * 60_000);
  expect(told.reduce((n, x) => n + x.t.n, 0)).toBe(i);
  expect(told.length).toBeLessThan(45); // of 540
  expect(told.find((x) => x.t.wait)!.text).toContain("There is a lot, so you now get summaries");
});

test("in a day: about 100 messages while it goes on, and about 20 an hour at most, however it comes", () => {
  const day = begin();
  pass(24 * 3600_000, 30_000, () => day.say("error a\n".repeat(200)));
  expect([told.length > 95, told.length < 105]).toEqual([true, true]);
  // In bursts that try to look calm in between.
  for (const [lines, gap] of [[1, 5], [1, 60], [1, 180], [101, 61], [101, 301], [101, 901], [25, 180]] as const) {
    told = [];
    const x = begin();
    pass(12 * 3600_000, gap * 1000, () => x.say("error b\n".repeat(lines)));
    all.drop(x.m);
    expect([lines, gap, told.length > 40, told.length < 12 * 22]).toEqual([lines, gap, true, true]);
  }
}, 60_000);

test("`every`: at most one message in that time, also in a flood", () => {
  const { say } = begin({ every: 300_000 });
  pass(3600_000, 5000, () => say("error a\nerror b\n"));
  expect(minutes()).toEqual([0, 5, 10, 15, 20, 25, 30, 35, 40, 45, 50, 55]);
  expect(told[5]!.text).not.toContain("summaries");
});

test("what is kept in memory has an end, whatever is written", () => {
  const { m, say } = begin({ pattern: "." });
  const word = () => Array.from({ length: 12 }, () => String.fromCharCode(103 + Math.floor(Math.random() * 20))).join("");
  for (let r = 0; r < 30; r++) { let s = ""; for (let k = 0; k < 2000; k++) s += `${word()} ${word()}\n`; say(s); pass(1000); }
  expect(m.kinds.size).toBeLessThanOrEqual(200);
  for (let r = 0; r < 100; r++) say("x".repeat(60_000));
  pass(16 * 60_000);
  expect([m.open[0].length <= 128 * 1024, m.known.size <= 1000, m.lines.length <= 20]).toEqual([true, true, true]);
  expect(told.find((x) => x.t.rest > 0)!.text).toMatch(/\n  and [\d,]+ more\n/);
});

test("100,000 lines and more: quick, all counted, and the file is rolled over like a log", () => {
  const { m, say } = begin(), line = (i: number) => `error ${i} ${"y".repeat(200)}\n`;
  let i = 0;
  const t = performance.now();
  for (let r = 0; r < 800; r++) { let s = ""; for (let k = 0; k < 300; k++) s += line(i++); say(s); }
  pass(100);
  expect(performance.now() - t).toBeLessThan(8000);
  expect(m.total).toBe(240_000);
  const before = m.file.replace(".log", ".before.log");
  expect(statSync(m.file).size + statSync(before).size).toBeLessThan(41 * 1024 * 1024);
  expect([statSync(before).mode & 0o777, readFileSync(m.file, "utf8").startsWith("[What came before is in the file .before.log")]).toEqual([0o600, true]);
  expect(readFileSync(m.file, "utf8")).toEndWith(` ${line(i - 1)}`);
}, 20_000);

test("kinds: lines that differ only in numbers, times and ids", () => {
  const same = [["GET /items/17 200 in 3.2 ms", "GET /items/9 404 in 12 ms"], ["2026-12-24T10:00:01.123Z error x", "2026-12-25T11:00:01Z error x"], ["job 3f2a9c1e-77aa-4bcd-8e21-000000000001 died", "job aaaaaaaa-77aa-4bcd-8e21-0000000000ff died"], ["commit deadbeef", "commit 0a1b2c3d4"], ["at 0x7ffe12", "at 0x12"], ["[1, 2, 3] bad", "[4] bad"]];
  for (const [a, b] of same) expect([a, kindOf(a!)]).toEqual([a, kindOf(b!)]);
  expect(kindOf("error: disk full")).not.toBe(kindOf("error: disk gone"));
});

test("a pattern that takes too long ends the monitor, and nothing of it is left", async () => {
  jest.useRealTimers();
  const { m, p, say } = begin({ pattern: "(a+)+$" });
  say(`${"a".repeat(40)}!\n`);
  await new Promise((r) => setTimeout(r, 200));
  expect([slow, all.list(), p.watched]).toEqual([[m], [], undefined]);
  expect(tell.monitorNews("slow", m, all.told(m, false))).toStartWith('Monitor bg-2 on bg-1 was ended, so nothing is watched any more. bg-1 goes on running.\nThe pattern "(a+)+$" takes too long');
});

test("over /reload: what wasn't told stays, and a monitor of an older version goes on", () => {
  const { m, p, say } = begin();
  say("error a\n".repeat(150)); pass(1100);
  say("error b\nerror c");
  const handed = all.hand();
  pass(5000);
  all.again(handed);
  say(" d\n");
  pass(70_000);
  expect(told.map((x) => [x.t.n, x.t.wait])).toEqual([[150, 60_000], [2, undefined]]);
  expect(told[1]!.t.lines).toEqual(["error b", "error c d"]);
  all.drop(m);
  // As 1.10.0 had them.
  const old = { id: "bg-3", p, own: false, pattern: "C++|error", minutes: 30, until: Date.now() + 60_000, lines: ["error x"], more: 2, minute: { from: 0, n: 3 }, said: [1], open: ["err", ""], decode: m.decode };
  all.again([old as unknown as Monitor]);
  say("or y\n");
  pass(3000);
  expect([told.at(-1)!.t.n, told.at(-1)!.t.lines]).toEqual([4, ["error x", "error y"]]);
  expect(readFileSync(join(dir, "bg-3.matches.log"), "utf8")).toEndWith(" error y\n");
  pass(60_000);
  expect(all.list()).toEqual([]);
});

test("on Windows the file is beside the log, with the same kind of path", () => { // (there is no such folder here, so nothing is written)
  for (const log of ["C:/Users/A B/AppData/Local/Temp/hic-bg-Ab12Cd/bg-1.log", "C:/Temp\\hic-bg-Ab12Cd\\bg-1.log"]) {
    const m = all.add({ id: "bg-2", p: { id: "bg-1", log } as Program, own: false, pattern: "x", minutes: 1 });
    expect(m.file).toBe(log.replace("bg-1.log", "bg-2.matches.log"));
    all.drop(m);
  }
});
