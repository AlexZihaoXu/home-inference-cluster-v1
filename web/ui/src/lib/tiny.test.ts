import { expect, test } from "bun:test";
import { isTiny, times } from "./tiny";

test("very small pictures are enlarged by a whole number, others stay", () => {
  expect([isTiny(16, 16), isTiny(64, 64), isTiny(65, 10), isTiny(0, 0)]).toEqual([true, true, false, false]);
  expect([times(16, 16, 128), times(24, 32, 128), times(48, 48, 128), times(64, 8, 128)]).toEqual([8, 4, 2, 2]);
  expect([times(16, 16, 512, 300), times(16, 16, 10)]).toEqual([18, 1]);
});
