import { expect, test } from "bun:test";

(globalThis as { document?: unknown }).document ??= { documentElement: { dataset: {} } };
const { pulled, stays } = await import("./use-drawer-swipe");

test("the drawer goes with the finger, and no further than its edges", () => {
  expect([pulled(0, 80, 320), pulled(0, -20, 320), pulled(0, 500, 320), pulled(1, -80, 320), pulled(1, 40, 320)]).toEqual([0.25, 0, 1, 0.75, 1]);
});
test("let go, a quarter of the way is enough, either way, and a flick decides anywhere", () => {
  expect([stays(0, 0.26, 0), stays(0, 0.2, 0.1), stays(1, 0.8, 0), stays(1, 0.74, 0)]).toEqual([true, false, true, false]);
  expect([stays(0, 0.1, 0.5), stays(1, 0.9, -0.5)]).toEqual([true, false]);
});
