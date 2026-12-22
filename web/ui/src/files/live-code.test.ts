import { expect, test } from "bun:test";
import { wholeCut } from "./LiveCode";

test("a character of two units is shown whole or not yet", () => {
  const t = "a🙂b";
  expect([0, 0.9, 1, 2, 2.9, 3, 4, 9].map((x) => t.slice(0, wholeCut(t, x)))).toEqual(["", "", "a", "a", "a", "a🙂", t, t]);
  expect(wholeCut("", 5)).toBe(0);
});
