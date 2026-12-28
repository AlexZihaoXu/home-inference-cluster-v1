import { expect, test } from "bun:test";
import { rangeOf, saveAs } from "../src/range.ts";

test("which bytes a browser asks for", () => {
  expect(["bytes=0-", "bytes=0-1", "bytes=90-200", "bytes=-10", "bytes=-500"].map((h) => rangeOf(h, 100))).toEqual([{ from: 0, to: 99 }, { from: 0, to: 1 }, { from: 90, to: 99 }, { from: 90, to: 99 }, { from: 0, to: 99 }]);
  // Nothing is there: 416. What isn't understood is as if nothing was asked.
  expect([rangeOf("bytes=100-", 100), rangeOf("bytes=-0", 100), rangeOf("bytes=0-", 0)]).toEqual(["none", "none", "none"]);
  expect([null, "", "bytes=-", "bytes=5-2", "bytes=0-1,4-5", "lines=0-1"].map((h) => rangeOf(h, 100))).toEqual(["all", "all", "all", "all", "all", "all"]);
});

test("the name of a saved file", () => {
  expect(saveAs(`it's (1) "é".mp4`)).toBe("attachment; filename*=UTF-8''it%27s%20%281%29%20%22%C3%A9%22.mp4");
});
