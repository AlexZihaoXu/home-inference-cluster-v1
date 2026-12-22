import { describe, expect, test } from "bun:test";
import { NONE, Run, toValue } from "./expr";
import { formulaTex } from "./formula";
import { nextCard, raised, readCards, readQuiz, rightOption } from "./quiz";
import { binsOf } from "./resolve";

const tex = (src: string, vars: Record<string, unknown> = {}) => formulaTex(src, { get: (n) => (Object.hasOwn(vars, n) ? toValue(vars[n]) : NONE) }, new Run());

test("values in a formula read well, whatever they are", () => {
  const quad = "y = ${a}x^2 + ${b}x + ${c}";
  expect(tex(quad, { a: 2, b: 3, c: 1 })).toBe("y = 2x^2 + 3x + 1");
  expect(tex(quad, { a: 1, b: -3, c: -1.5 })).toBe("y = x^2 - 3x - 1.5");
  expect(tex(quad, { a: -1, b: 1, c: 0 })).toBe("y = -x^2 + x + 0");
  expect(tex("(x - ${h})^2 + ${k}", { h: -2, k: 1 })).toBe("(x + 2)^2 + 1");
  expect(tex("\\frac{${V}}{${R}} = ${num(V / R, 2)}\\,\\text{A}", { V: 12, R: 5 })).toBe("\\frac{12}{5} = 2.40\\,\\text{A}");
  expect(tex("\\frac{{{V}}}{2}", { V: 3 })).toBe("\\frac{3}{2}");
  expect(tex("{{V}} + 1", { V: 3 })).toBe("3 + 1");
  expect(tex("${b}^2 - 4 \\cdot ${a} \\cdot ${c}", { a: -1, b: -3, c: 2 })).toBe("(-3)^2 - 4 \\cdot (-1) \\cdot 2");
  expect(tex("4${a}${c}", { a: 3, c: 2 })).toBe("4 \\cdot 3 \\cdot 2");
  expect(tex("${n}", { n: 1234567 })).toBe("1{,}234{,}567");
  expect(tex("P = ${money(p)}", { p: 1500 })).toBe("P = \\$1{,}500");
  expect(tex("$$x = ${a}$$", { a: 5 })).toBe("x = 5");
  expect(tex("y = 3(P.x)^2 x - 2P.y", { P: { x: 2, y: -1 } })).toBe("y = 3(2)^2 x - 2(-1)");
  expect(tex("PV = nRT")).toBe("PV = nRT");
  expect(tex("${nope}")).toBe("\\text{–}");
  expect(tex("${t}", { t: "\\href{javascript:1}{x}" })).toBe("hrefjavascript:1x");
  expect(tex("a &= 1 \\\\ b &= 2")).toContain("\\begin{aligned}");
});

describe("practice", () => {
  const options = ["Rome", "Paris", "3"].map((l) => ({ label: l, value: l }));
  test("the right option", () => {
    expect(rightOption(options, "Paris")).toBe(1);
    expect(rightOption(options, " paris ")).toBe(1);
    expect(rightOption(options, "B")).toBe(1);
    expect(rightOption(options, "1")).toBe(1);
    expect(rightOption(options, "3")).toBe(2);
    expect(rightOption(options, "London")).toBe(-1);
    expect(rightOption(["A) x", "B) y"].map((l) => ({ label: l, value: l })), "y")).toBe(1);
  });
  test("exponents are raised, LaTeX and code stay", () => {
    expect(["3x^2", "e^(2x)", "(x - 1)^2", "x^-1", "x^(n-1)", "2^10 bytes", "$x^2$", "`a^b`", "x^y", "^_^"].map(raised)).toEqual(["3x²", "e²ˣ", "(x - 1)²", "x⁻¹", "xⁿ⁻¹", "2¹⁰ bytes", "$x^2$", "`a^b`", "x^y", "^_^"]);
  });
  test("saved answers are checked", () => {
    expect(readQuiz({ at: 1, picks: [2, null, 9, "x"] }, [3, 2, 4, 2])).toEqual({ at: 1, picks: [2, null, null, null] });
    for (const bad of [undefined, null, 5, "x", [], { at: -1 }, { at: 99, picks: 3 }]) expect(readQuiz(bad as never, [2])).toEqual({ at: 0, picks: [null] });
  });
  test("cards come back until they're known", () => {
    let s = readCards(undefined, 3);
    expect(s.queue).toEqual([0, 1, 2]);
    s = nextCard(s, false);
    s = nextCard(s, true);
    s = nextCard(s, true);
    expect(s).toEqual({ queue: [0], known: [1, 2], again: [0] });
    s = readCards(JSON.parse(JSON.stringify(nextCard(s, true))) as never, 3);
    expect(s).toEqual({ queue: [], known: [1, 2, 0], again: [0] });
    expect(readCards({ queue: [7, 1, 1, "x"], known: [1] } as never, 3).queue).toEqual([0, 2]);
  });
});

test("a histogram's ranges are round and lose nothing", () => {
  const v = [158, 162, 165, 170, 171, 172, 180, 190];
  const b = binsOf(v);
  expect(b.reduce((s, x) => s + x.n, 0)).toBe(v.length);
  expect(b[0]).toMatchObject({ from: 150 });
  expect(binsOf([1, 1, 1])).toEqual([{ from: 0.5, to: 1.5, n: 3 }]);
  expect(binsOf([0, 10], 5).map((x) => x.n)).toEqual([1, 0, 0, 0, 1]);
  expect(binsOf([])).toEqual([]);
});
