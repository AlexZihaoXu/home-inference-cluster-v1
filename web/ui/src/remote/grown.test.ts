import { expect, test } from "bun:test";
import { goesOn } from "./grown";

const lines = (from: number, to: number) => Array.from({ length: to - from }, (_, i) => `line ${from + i} of the file\n`).join("");

test("a text goes on, also when only its end comes", () => {
  expect(goesOn("ab", "abc")).toBe("abc");
  expect(goesOn("", "abc")).toBe("abc");
  expect(goesOn(lines(0, 200), lines(100, 220))).toBe(lines(0, 220));
  expect(goesOn(lines(0, 200), lines(190, 210))).toBe(lines(0, 210));
  // The same lines again and again: as much as fits.
  expect(goesOn("}\n".repeat(300), "}\n".repeat(200) + "x")).toBe("}\n".repeat(300) + "x");
});

test("another text begins anew", () => {
  expect(goesOn(lines(0, 200), lines(300, 320))).toBeNull();
  expect(goesOn("abc", "")).toBeNull();
  expect(goesOn(lines(0, 20), lines(0, 10))).toBeNull();
});
