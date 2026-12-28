import { expect, test } from "bun:test";

// Only while it's read: what other tests load would take it for a real page.
const W = globalThis as { document?: unknown }, real = W.document;
W.document ??= { documentElement: { dataset: {} } };
const { lands, pulled, reach, stays } = await import("./use-drawer-swipe");
if (real === undefined) delete W.document;

test("the page goes with the finger, and no further than its places", () => {
  expect([pulled(0, 1, 80, 320), pulled(0, 1, -20, 320), pulled(0, 1, 500, 320), pulled(1, 1, -80, 320), pulled(1, 1, 40, 320)]).toEqual([0.25, 0, 1, 0.75, 1]);
  expect([pulled(0, -1, -100, 400), pulled(0, -1, 20, 400), pulled(0, -1, -500, 400), pulled(-1, -1, 100, 400), pulled(-1, -1, -40, 400)]).toEqual([-0.25, 0, -1, -0.75, -1]);
});
test("let go, a quarter of the way is enough, either way, and a flick decides anywhere", () => {
  expect([stays(0, 1, 0.26, 0), stays(0, 1, 0.2, 0.1), stays(1, 1, 0.8, 0), stays(1, 1, 0.74, 0)]).toEqual([true, false, true, false]);
  expect([stays(0, -1, -0.26, 0), stays(0, -1, -0.2, -0.1), stays(-1, -1, -0.8, 0), stays(-1, -1, -0.74, 0)]).toEqual([true, false, true, false]);
  expect([stays(0, 1, 0.1, 0.5), stays(1, 1, 0.9, -0.5), stays(0, -1, -0.1, -0.5), stays(-1, -1, -0.9, 0.5)]).toEqual([true, false, true, false]);
});

test("pages over one another: a finger moves the upper one, and reaches one that is still on its way out", () => {
  expect([reach(2, 2), reach(0, 0), reach(1, 2), reach(0, 3)]).toEqual([[1, 2], [0, 0], [0, 2], [0, 1]]);
});
test("let go, a quarter of the way takes the upper page away, and each flick counts, also while the one before it is still going", () => {
  // From rest, slowly: too short, far enough. A flick back in the middle of it leaves it there.
  expect([lands(2, 2, 2, 1.8, 0), lands(2, 2, 2, 1.7, 0), lands(2, 2, 2, 1.95, 0.5), lands(2, 2, 2, 1.4, -0.5)]).toEqual([2, 1, 1, 2]);
  // Page 2 is on its way out: again to the right goes on to 0, to the left brings it back.
  expect([lands(1, 2, 1.6, 1.3, 0.5), lands(1, 2, 1.6, 1.5, 0), lands(1, 2, 1.4, 1.7, -0.5), lands(1, 2, 1.4, 1.6, 0), lands(1, 2, 1.1, 1.2, 0)]).toEqual([0, 1, 2, 2, 1]);
  // It comes in, and is caught. There is nothing before the first, or after the last.
  expect([lands(2, 2, 1.3, 1.1, 0.5), lands(2, 2, 1.3, 1.6, -0.5), lands(0, 0, 0, 0, 0.5)]).toEqual([1, 2, 0]);
});
