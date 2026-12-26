import { expect, test } from "bun:test";
import type { Step } from "./api";
import { grown } from "./steps";

const step = (id: string, more: Partial<Step> = {}): Step => ({ id, name: "run_python", args: {}, at: 0, status: "running", view: null, ...more });

test("code and output grow, each for its own step", () => {
  let s = [step("a"), step("b")];
  s = grown(s, { id: "a", part: "code", from: 0, d: "print(1)" });
  s = grown(s, { id: "a", part: "code", from: 8, d: "\nprint(2)" });
  s = grown(s, { id: "a", part: "output", from: 0, d: "1\n" });
  expect(s.map((x) => x.live)).toEqual([{ code: "print(1)\nprint(2)", output: "1\n" }, undefined]);
  // After a new connection it begins from nothing; and a text can lose its end.
  s = grown(s, { id: "a", part: "output", from: 0, d: "1\n2\n" });
  s = grown(s, { id: "a", part: "output", from: 2, d: "" });
  expect(s[0]!.live!.output).toBe("1\n");
});

test("what isn't known, or came too late, changes nothing", () => {
  const s = [step("a", { status: "done" })];
  expect(grown(s, { id: "a", part: "output", from: 0, d: "x" })).toEqual(s);
  expect(grown(s, { id: "z", part: "code", from: 0, d: "x" })).toEqual(s);
  expect(grown(s, { id: "a", part: "__proto__", from: 0, d: "x" })).toBe(s);
});
