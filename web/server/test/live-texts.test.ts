// Code while the model writes it and output while it runs: what goes to the page, how often, and that it stays nowhere.

import { describe, expect, test } from "bun:test";
import { parseStreamingJson } from "@earendil-works/pi-ai";
import { shared } from "../src/live-texts.ts";
import { Run, type WireEvent } from "../src/runs.ts";

const lives = (run: Run) => {
  const got: WireEvent[] = [];
  run.attach(0, (e) => e.type === "live" && got.push(e));
  return got;
};
/** What a page has after these events. */
const shownBy = (events: readonly WireEvent[], part: string) => events.filter((e) => e.data.part === part).reduce((s, e) => s.slice(0, e.data.from as number) + String(e.data.d), "");
const call = (code: string) => [{ id: "1", name: "run_python", args: { code } }];
const done = { id: "1", name: "run_python", isError: false, content: "3", view: null, ms: 1 };

test("half a call gives half the code: always its beginning, whatever the arguments break off in", () => {
  const code = 'print("a\\tb \\\\ é 🙂")\n# {"code": "x"} \\u00e9 \'\u2028\r\nx = r"C:\\new"\n';
  for (const args of [{ code }, { files: ["uploads/ä \"1\".csv"], code }, { code, files: ["a"] }]) {
    for (const json of [JSON.stringify(args), JSON.stringify(args, null, 1), JSON.stringify(args).replace(/[^\0-\x7f]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`)]) {
      let longest = 0;
      for (let i = 0; i <= json.length; i++) {
        const got = (parseStreamingJson(json.slice(0, i)) as { code?: unknown }).code;
        if (got === undefined) continue;
        expect(typeof got).toBe("string");
        // At most a character that isn't whole yet differs at the end.
        expect(String(got).length - shared(String(got), code)).toBeLessThanOrEqual(1);
        longest = Math.max(longest, shared(String(got), code));
      }
      expect(longest).toBe(code.length);
    }
  }
});

test("what two texts share", () => {
  expect([["", "a"], ["ab", "abc"], ["abc", "ab"], ["abc", "abd"], ["x", "y"], ["a", "a"]].map(([a, b]) => shared(a!, b!))).toEqual([0, 2, 2, 2, 0, 1]);
});

describe("a call of Python", () => {
  test("its code arrives in pieces, a few a second, whole when the turn ends", async () => {
    const run = new Run("r", "c", "m", "low");
    const got = lives(run);
    run.onTurnStart();
    const code = "print(1)\n".repeat(200);
    const from = performance.now();
    for (let i = 1; i <= code.length; i += 7) {
      run.onToolCode("1", code.slice(0, i));
      if (i % 70 === 1) await Bun.sleep(1);
    }
    expect(got.length).toBeLessThanOrEqual(2 + (performance.now() - from) / 120);
    run.onToolCode("1", code);
    run.onToolCode("1", ""); // broken off: what is there stays
    // A page that joins gets all of it, and goes on from there.
    expect(run.liveEvents()).toEqual([{ seq: 0, type: "live", data: { id: "1", part: "code", from: 0, d: code } }]);
    run.onTurnEnd(call(code));
    expect(shownBy(got, "code")).toBe(code);
    run.onToolStart("1");
    expect(run.liveEvents()).toEqual([]); // the step has it
    run.finish({ status: "done" });
  });

  test("its output arrives while it runs, is gone when it's done, and is stored nowhere", () => {
    const run = new Run("r", "c", "m", "low");
    const got = lives(run);
    run.onTurnStart();
    run.onToolCode("1", "secret code");
    run.onTurnEnd(call("x"));
    run.onToolStart("1");
    run.onToolOutput("1", "secret one\n");
    run.onToolOutput("1", "secret one\nsecret two");
    run.onToolOutput("1", "secret one\n"); // cut
    expect(got.filter((e) => e.data.part === "output").map((e) => [e.data.from, e.data.d])).toEqual([[0, "secret one\n"], [11, "secret two"], [11, ""]]);
    expect(run.liveEvents().map((e) => e.data)).toEqual([{ id: "1", part: "output", from: 0, d: "secret one\n" }]);
    run.onToolEnd(done);
    run.onToolOutput("1", "secret, and too late");
    expect(run.liveEvents()).toEqual([]);
    expect(got.length).toBe(4);
    const kept = JSON.stringify([run.events, run.takeUnsaved(), run.snapshot(), run.storedSteps()]);
    expect(kept).not.toContain("secret");
    run.finish({ status: "done" });
  });

  test("a reply that is stopped forgets both", async () => {
    const run = new Run("r", "c", "m", "low");
    const got = lives(run);
    run.onTurnStart();
    run.onToolCode("1", "a");
    run.onToolCode("1", "ab");
    run.finish({ status: "stopped" });
    expect(run.liveEvents()).toEqual([]);
    await Bun.sleep(150);
    expect(got.length).toBe(1);
  });
});
