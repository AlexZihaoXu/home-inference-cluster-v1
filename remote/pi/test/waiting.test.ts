import { expect, test } from "bun:test";
import { Waiting } from "../src/waiting.ts";

test("what waited is given to pi only if replies are still allowed, asked again for each", () => {
  const got: string[] = [];
  let allowed = true;
  const w = new Waiting((t) => { got.push(t); if (t === "two") allowed = false; }, () => allowed, 3);
  for (const t of ["one", "two", "three"]) expect(w.add(t)).toBe(true);
  expect(w.add("four")).toBe(false);
  w.release();
  expect(got).toEqual(["one", "two"]);
  allowed = true;
  w.release();
  expect(got).toEqual(["one", "two"]);
  w.add("five");
  w.drop();
  w.release();
  expect(got).toEqual(["one", "two"]);
});
