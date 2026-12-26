import { expect, test } from "bun:test";
import { cleanName, firstWords, remoteName } from "../hic-core/src/named.ts";

const ID = "01234567-89ab-7cde-8f01-23456789abcd", none = () => "";

test("a shared session has the mark in its name once, with its own id; everywhere else it's shown without", () => {
  const name = remoteName("Shop", ID, none)!;
  expect(name).toBe("Shop (remote 01234567-89ab)");
  expect(ID.startsWith(/remote (.*)\)$/.exec(name)![1]!)).toBe(true);
  expect(remoteName(name, ID, none)).toBe(name);
  // A copy of it that is shared too has an id of its own.
  expect(remoteName(name, `09${ID.slice(2)}`, none)).toBe("Shop (remote 09234567-89ab)");
  expect([name, "Shop", undefined, "Shop (remote)", "Look at (remote 12)"].map(cleanName)).toEqual(["Shop", "Shop", "", "Shop (remote)", "Look at (remote 12)"]);
});

test("one without a name has its first words in pi's list, and is still without a name for HIC", () => {
  const long = "x".repeat(200);
  expect(remoteName(undefined, ID, none)).toBeUndefined();
  expect(remoteName("", ID, () => "look at\nthe tests")).toBe("look at the tests\u2026 (remote 01234567-89ab)");
  expect(remoteName("", ID, () => long)!.length).toBeLessThan(90);
  for (const w of ["hi", long]) { const n = remoteName("", ID, () => w)!; expect([cleanName(n), remoteName(n, ID, () => w)]).toEqual(["", n]); }
  // A name that was cut is a name.
  const cut = `${"n".repeat(99)}\u2026`;
  expect(cleanName(remoteName(cut, ID, none))).toBe(cut);
  expect(firstWords([{ type: "model_change" }, { message: { role: "user", content: [{ type: "image" }, { type: "text", text: "see this" }] } }, { message: { role: "user", content: "later" } }])).toBe(" see this");
});
