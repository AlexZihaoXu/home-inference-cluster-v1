import { describe, expect, test } from "bun:test";
import { literalStars } from "./literal-stars";

const fix = (s: string) => literalStars(s).text;
describe("stars that multiply", () => {
  test("get a backslash", () => {
    expect(fix("U=0.5*k*x*x, K=0.5*m*v*v.")).toBe("U=0.5\\*k\\*x\\*x, K=0.5\\*m\\*v\\*v.");
    expect(fix("x=80+(end-80)*i/24 and 2*(a+b)*-3*.5")).toBe("x=80+(end-80)\\*i/24 and 2\\*(a+b)\\*-3\\*.5");
  });
  test("emphasis, bold, lists and lone stars stay", () => {
    for (const s of ["*word* and **bold**, (*so*) *a b*.", "* item\n* another", "a * b", "***both***", "**0.5**x", "5* and *6", "*one*, *two*"]) expect(fix(s)).toBe(s);
  });
  test("not in code or formulas", () => {
    for (const s of ["`a*b*c` ok", "```js\na*b\n```", "$a*b$ and \\(c*d\\)"]) expect(fix(s)).toBe(s);
    expect(fix("`a*b` then a*b")).toBe("`a*b` then a\\*b");
  });
  test("says where it added something", () => {
    const { text, inserted } = literalStars("a*b*c");
    expect(inserted.map((i) => text[i])).toEqual(["\\", "\\"]);
    expect([...text].filter((_, i) => !inserted.includes(i)).join("")).toBe("a*b*c");
  });
});
