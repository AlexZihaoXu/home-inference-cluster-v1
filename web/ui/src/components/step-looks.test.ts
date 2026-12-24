import { describe, expect, test } from "bun:test";
import type { PythonStepView, Step } from "@/lib/api";
import { wordsOf } from "./step-looks";

const step = (more: Partial<Step>, view?: Partial<PythonStepView>): Step => ({ id: "a", name: "run_python", args: { code: "x" }, at: 0, status: "done", view: view ? { kind: "python", ended: "done", how: "Python", ...view } : null, ...more });
const says = (s: Step) => Object.values(wordsOf(s)).filter(Boolean).join(" ");

describe("a run of Python in words", () => {
  test("while it's written, waits, starts and runs", () => {
    expect((["writing", "waiting", "starting", "running", undefined] as const).map((stage) => says(step({ status: "running", stage })))).toEqual(["Writing Python", "Waiting to run Python", "Starting Python", "Running Python", "Running Python"]);
    expect(says(step({ status: "running", args: { code: "x", files: ["uploads/a.csv"] } }))).toBe("Running Python with a.csv");
  });
  test("done, with the files it was given", () => {
    expect(says(step({}, {}))).toBe("Ran Python");
    expect(says(step({}, { files: ["uploads/a.csv", "b.csv"] }))).toBe("Ran Python with 2 files");
  });
  test("how it failed", () => {
    const failed = (ended: PythonStepView["ended"], error?: string) => says(step({ status: "error" }, { ended, error }));
    expect(failed("error", "Traceback (most recent call last):\n  File \"<code>\", line 1\nModuleNotFoundError: No module named 'x'\n(Only Python's own library is here.)")).toBe("Python failed: ModuleNotFoundError: No module named 'x'");
    expect((["time", "memory", "output"] as const).map((e) => failed(e))).toEqual(["Python stopped: it took too long", "Python stopped: out of memory", "Python stopped: it printed too much"]);
    expect((["broken", "not run"] as const).map((e) => failed(e, "busy"))).toEqual(["Couldn't run Python", "Couldn't run Python"]);
    expect(says(step({ status: "error" }))).toBe("Not finished: Python");
    expect(says(step({ status: "error", skipped: true }))).toBe("Skipped Python");
  });
});
