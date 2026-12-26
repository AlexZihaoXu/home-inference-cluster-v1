import { expect, test } from "bun:test";
import { Waiting, without } from "../hic-core/src/waiting.ts";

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

test("what is sent again is taken out of the input on pi's screen, and nothing else", () => {
  expect(without("one\n\ntwo\n\ntyped by hand", [{ text: "one" }, { text: "two" }])).toBe("typed by hand");
  expect(without("one\n\nfrom the terminal\n\ntwo", [{ text: "one" }, { text: "two" }])).toBe("from the terminal");
  expect(without("one", [{ text: "one" }])).toBe("");
  expect(without("a\n\nb\n\nsame", [{ text: "a\n\nb" }])).toBe("same");
  const skill = '<skill name="tidy" location="/x">\nDo it.\n</skill>';
  expect(without(`${skill}\n\nthis folder\n\ntyped by hand`, [{ text: "/skill:tidy this folder", skill: "tidy" }])).toBe("typed by hand");
  expect(without(skill, [{ text: "/skill:tidy", skill: "tidy" }])).toBe("");
  expect(without("typed by hand", [{ text: "/skill:tidy", skill: "tidy" }])).toBe("typed by hand");
  // Only once for each, and never a part of something else.
  expect(without("go\n\ngo", [{ text: "go" }])).toBe("go");
  expect(without("let it go on\n\ngo", [{ text: "go" }])).toBe("let it go on");
  expect(without("let it go on", [{ text: "go" }, { text: "" }])).toBe("let it go on");
});
