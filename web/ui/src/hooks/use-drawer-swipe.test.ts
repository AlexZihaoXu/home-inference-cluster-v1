import { expect, test } from "bun:test";

(globalThis as { document?: unknown }).document ??= { documentElement: { dataset: {} } };
const { pulled, stays } = await import("./use-drawer-swipe");

test("the drawer goes with the finger, and no further than its edges", () => {
  expect([pulled(0, 80, 320), pulled(0, -20, 320), pulled(0, 500, 320), pulled(1, -80, 320), pulled(1, 40, 320)]).toEqual([0.25, 0, 1, 0.75, 1]);
});
test("let go, it stays from the middle on, and a flick decides anywhere", () => {
  expect([stays(0.5, 0), stays(0.49, 0.1), stays(0.1, 0.5), stays(0.9, -0.5)]).toEqual([true, false, true, false]);
});
