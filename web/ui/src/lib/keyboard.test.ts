import { expect, test } from "bun:test";
import { covered } from "./keyboard";

test("what the keyboard covers", () => {
  expect(covered(793, { height: 464, offsetTop: 0, scale: 1 })).toEqual({ above: 0, below: 329 });
  expect(covered(793, { height: 464, offsetTop: 200, scale: 1 })).toEqual({ above: 200, below: 129 });
});
test("no keyboard, a bar of the browser, and somebody who zoomed in", () => {
  expect([covered(793, { height: 793, offsetTop: 0, scale: 1 }), covered(793, { height: 740, offsetTop: 0, scale: 1 }), covered(793, { height: 396, offsetTop: 90, scale: 2 })]).toEqual([null, null, null]);
});
