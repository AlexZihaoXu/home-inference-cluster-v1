import { expect, test } from "bun:test";
import { behind, catchUp } from "./behind.ts";

test("a page is behind for a moment after a connection is back, and a short wait doesn't end a longer one", async () => {
  expect(behind()).toBe(false);
  catchUp(80);
  catchUp(10);
  await Bun.sleep(30);
  expect(behind()).toBe(true);
  await Bun.sleep(80);
  expect(behind()).toBe(false);
});
