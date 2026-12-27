import { describe, expect, test } from "bun:test";
import { TOOL_LIMIT_TEXT } from "../src/steps.ts";
import { MAX_TOOL_CALLS, ToolBudget } from "../src/tool-budget.ts";

describe("how long a reply may use tools", () => {
  test("a long piece of work goes through, a model going round in circles is stopped", () => {
    const b = new ToolBudget(400_000);
    for (let i = 0; i < MAX_TOOL_CALLS; i++) {
      expect(b.refuse()).toBeNull();
      b.result(1000);
      expect(b.turn(20_000 + i * 400)).toBe(false);
    }
    const no = b.refuse()!;
    expect(no).toStartWith(TOOL_LIMIT_TEXT); // so the step is shown as skipped
    expect(no).toContain(`${MAX_TOOL_CALLS} calls`);
    // It gets a few turns to answer in; then it's over.
    expect([1, 2, 3, 4].map(() => (b.refuse(), b.turn(100_000)))).toEqual([false, false, false, true]);
  });

  test("it ends when the room gets short, also within one turn", () => {
    const b = new ToolBudget(60_000);
    expect(b.refuse()).toBeNull(); // nothing known yet
    b.turn(30_000);
    expect(b.refuse()).toBeNull();
    b.result(20_000);
    expect(b.refuse()).toBeNull();
    b.result(40_000); // 30,000 tokens and some 20,000 more
    expect(b.refuse()).toContain("little room left");
  });

  test("a node that doesn't count tokens doesn't undo what is known", () => {
    const b = new ToolBudget(60_000);
    b.turn(50_000);
    b.turn(0);
    expect(b.refuse()).toContain("little room left");
  });
});
