import { expect, test } from "bun:test";
import { describeEffort } from "./effort";

test("effort descriptions", () => {
  expect(describeEffort("low", true)).toBe("Thinks briefly. Default.");
  expect(describeEffort("none", false)).toBe("Answers right away.");
  expect(describeEffort("minimal", false)).toBe("Thinks for a moment at most.");
  expect(describeEffort("something-new", true)).toBe("Default.");
  expect(describeEffort("something-new", false)).toBe("");
});
