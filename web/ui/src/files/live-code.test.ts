import { expect, test } from "bun:test";
import { styleAt, wholeCut, words } from "./LiveCode";

test("a character of two units is shown whole or not yet", () => {
  const t = "a🙂b";
  expect([0, 0.9, 1, 2, 2.9, 3, 4, 9].map((x) => t.slice(0, wholeCut(t, x)))).toEqual(["", "", "a", "a", "a", "a🙂", t, t]);
  expect(wholeCut("", 5)).toBe(0);
});

test("a line in words, as far as it's shown and known", () => {
  const row = [{ content: "const", htmlStyle: { color: "#a" } }, { content: " " }, { content: "x", htmlStyle: { color: "#b" } }];
  const plain = (n: number, line = "const x = 1\n") => words(row, line, n).map((t) => `${t.content}|${t.htmlStyle?.color ?? ""}`);
  expect(plain(3)).toEqual(["con|#a"]);
  expect(plain(7)).toEqual(["const|#a", " |", "x|#b"]);
  expect(plain(12)).toEqual(["const|#a", " |", "x|#b", " = 1\n|"]);
  expect(plain(5, "consX")).toEqual(["consX|"]); // colours of another text aren't used
  expect(words(undefined, "ab", 2)).toEqual([{ content: "ab" }]);
  expect([0, 4, 5, 6, 7].map((c) => styleAt(row, c)?.color)).toEqual(["#a", "#a", undefined, "#b", undefined]);
});
