import { expect, test } from "bun:test";
import { atWork, ended, kindOf, place, rests, written, several } from "./running.ts";
import { EMPTY, follow } from "./session.ts";
import type { Placed, Program } from "./types.ts";
import { programWords } from "./words.ts";

const p = (id: string, state: Program["state"] = "running", more: Partial<Placed> = {}): Placed => ({ id, command: id, state, ms: 1000, began: 0, ...more });

test("when one began is counted here, and doesn't move with each message", () => {
  const one = place([p("a", "running", { ms: 60_000 })], null, 100_000);
  expect(one[0]!.began).toBe(40_000);
  expect(place([p("a", "running", { ms: 70_400 })], one, 110_000)[0]!.began).toBe(40_000);
  expect(place([p("a", "running", { ms: 1000 })], one, 110_000)[0]!.began).toBe(109_000); // another one with this name
});

test("how those went that have ended", () => {
  expect(ended([p("a", "done"), p("b", "failed"), p("c", "done"), p("d", "time"), p("e", "stopped")])).toEqual([{ words: "2 finished" }, { words: "2 failed", bad: true }, { words: "1 stopped" }]);
  expect(ended([p("a", "done")])).toEqual([{ words: "1 finished" }]);
});

test("output grows, begins again, and keeps its end from the start of a line", () => {
  const a = written(null, { text: "a\n", fresh: true });
  expect(written(a, { text: "b\n" })).toEqual({ text: "a\nb\n", cut: false });
  expect(written(a, { text: "z\n", fresh: true, cut: true })).toEqual({ text: "z\n", cut: true });
  const long = written(a, { text: Array.from({ length: 20_000 }, (_, i) => `line ${i}\n`).join("") });
  expect([long.cut, long.text.length < 60_001, /^line \d+\n/.test(long.text), long.text.endsWith("line 19999\n")]).toEqual([true, true, true, true]);
});

test("a session has them once pi tells, and none from a package that doesn't", () => {
  const l = follow(EMPTY, [{ t: "state", state: "idle", running: 1 }, { t: "programs", list: [p("a")] }]);
  expect(l.programs!.map((x) => x.id)).toEqual(["a"]);
  expect(follow(l, [{ t: "gone", why: "lost" }, { t: "state", state: "working", running: 0 }]).programs!.length).toBe(1); // until it's told again
  expect(follow(l, [{ t: "state", state: "idle" }]).programs).toBeNull();
});

test("words", () => {
  const w = (x: Partial<Placed>, now = 200_000) => programWords(p("a", "running", x), now);
  expect([w({ began: 188_000 }), w({ began: 50_000 }), w({ began: 0 }, 7_500_000), w({ began: 0, left: true })]).toEqual(["Running for 12 s", "Running for 2 min", "Running for 2 h 5 min", "Running for 3 min, left behind by another command"]);
  expect(w({ began: 188_000, watched: true })).toBe("Running for 12 s, pi watches it");
  expect([w({ state: "stopping" }), w({ state: "done", ms: 400 }), w({ state: "failed", ms: 19_000, code: 1 }), w({ state: "failed" }), w({ state: "time", ms: 60_000 }), w({ state: "stopped", ms: 3_600_000 })])
    .toEqual(["Stopping…", "Finished after 1 s", "Failed after 19 s, exit code 1", "Couldn't be started", "Ended after 1 min, its time was up", "Stopped after 1 h"]);
});

test("several are counted while one runs, and then it says how they went", () => {
  const list = (...states: string[]) => states.map((state, i) => ({ id: `bg-${i}`, command: "x", state, ms: 1, began: 0 })) as unknown as Placed[];
  expect(several(list("running", "done", "stopping"))).toBe("2 commands running");
  expect(several(list("done", "done", "failed"))).toBe("2 finished, 1 failed");
});

test("monitors are none of the commands, and those of a package that doesn't say so are", () => {
  const [m, n, c, old] = [p("a", "running", { monitor: true }), p("b", "running", { monitor: true, watched: true }), p("c"), p("d", "running", { command: 'monitor "x": y' })];
  expect([m, c, old].map(kindOf)).toEqual(["monitor", "command", "command"]);
  expect([atWork(m), atWork(c), atWork({ ...m, state: "stopping" })]).toEqual(["Watching", "Running", "Stopping"]);
  expect([several([m, n]), several([m, c]), several([m, c, old])]).toEqual(["2 monitors watching", "1 command, 1 monitor", "2 commands, 1 monitor"]);
  expect([programWords({ ...n, began: 0 }, 300_000), programWords({ ...n, state: "done", ms: 60_000 })]).toEqual(["Watching for 5 min", "Finished after 1 min"]);
});

test("pi rests when it has stopped and no subagent works for it", () => {
  const h = (...states: string[]) => states.map((state) => ({ state })) as never;
  expect([rests("idle", null), rests("idle", h("done", "failed")), rests("idle", h("done", "running")), rests("idle", h("waiting")), rests("working", null), rests("question", null)]).toEqual([true, true, false, false, false, false]);
});
