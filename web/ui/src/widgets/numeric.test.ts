import { describe, expect, test } from "bun:test";
import { NONE, parseExpr, Run, toValue, type Scope } from "./expr";
import { compile, parseMath, power, valueOf } from "./mathexpr";
import { contour, extrema, integral, meet, multiples, piText, region, roots, short, slopeAt, stepFor, thin, tickText, traceFn, traceParam, trendOf, type Pt } from "./numeric";

const scope = (vars: Record<string, unknown> = {}): Scope => ({ get: (n) => (Object.hasOwn(vars, n) ? toValue(vars[n]) : NONE) });
const at = (src: string, x: number, vars: Record<string, unknown> = {}) => compile(parseMath(src), ["x"], scope(vars), new Run())(x);

describe("math notation", () => {
  const cases: Array<[string, number, number, Record<string, unknown>?]> = [
    ["x^2", 3, 9], ["-x^2", 3, -9], ["2x", 3, 6], ["2x^2", 3, 18], ["2(x + 1)", 3, 8], ["2(x+1)^2", 3, 32], ["(x-1)(x+2)", 3, 10], ["x(x-1)", 3, 6], ["3x^2 - 2x + 1", 2, 9],
    ["a(x-h)^2 + k", 3, 5, { a: 2, h: 2, k: 3 }], ["a*x^2 + b*x + c", 2, 11, { a: 2, b: 1, c: 1 }], ["ax^2 + bx + c", 2, 11, { a: 2, b: 1, c: 1 }], ["ax", 4, 8, { a: 2 }], ["a(x-1)(x+2)^2", 2, 48, { a: 3 }],
    ["sin(x)^2 + cos(x)^2", 0.7, 1], ["sin^2(x) + cos^2 x", 0.7, 1], ["sin x", 0.5, Math.sin(0.5)], ["sin 2x", 0.5, Math.sin(1)], ["2 sin(3x) + 1", 0.5, 2 * Math.sin(1.5) + 1], ["sin x cos x", 0.5, Math.sin(0.5) * Math.cos(0.5)], ["sin^-1(x)", 0.5, Math.asin(0.5)],
    ["e^x", 1, Math.E], ["e^(-x^2/2)", 1, Math.exp(-0.5)], ["100 e^(-0.5x)", 2, 100 * Math.exp(-1)], ["ln(x)", Math.E, 1], ["log(x)", 1000, 3], ["log(x, 2)", 8, 3], ["log2(x)", 8, 3], ["sqrt(x)", 16, 4], ["√(x)", 16, 4], ["|x - 2|", -1, 3], ["2|x|", -3, 6], ["||x| - 1|", 3, 2],
    ["x < 0 ? -x : x^2", 3, 9], ["x < 0 ? -x : x^2", -3, 3], ["{x < 0: -x, x^2}", -3, 3], ["{x < 0: 1, x < 2: 2, x >= 2: 3}", 5, 3], ["0 <= x <= 3", 2, 1], ["0 <= x <= 3", 4, 0], ["x < -1 or x > 1", 0, 0], ["x > 0 and x < 2", 1, 1],
    ["x²", 3, 9], ["2πx", 1, 2 * Math.PI], ["2pi*x", 1, 2 * Math.PI], ["x/2pi", 1, Math.PI / 2], ["\\frac{x}{2} + \\sqrt{x}", 4, 4], ["x^{3}", 2, 8], ["2 \\cdot x", 3, 6], ["sin(30°)", 0, 0.5], ["x!", 5, 120], ["1/x", 4, 0.25], ["x^(1/3)", -8, -2], ["x^(2/3)", -8, 4], ["min(x, 2)", 5, 2], ["normal(x, 0, 1)", 0, 0.3989422804014327], ["Math.sin(x)", 1, Math.sin(1)], ["Math.log(x)", Math.E, 1], ["x**2", 3, 9], ["2x · 3", 1, 6], ["P.x + x", 1, 3, { P: { x: 2, y: 1 } }], ["P.x*x", 2, 4, { P: { x: 2, y: 1 } }],
    ["sum(range(1, 3).map(k => x^k))", 2, 14], ["x mod 3", 1, NaN],
  ];
  for (const [src, x, want, vars] of cases) {
    if (Number.isNaN(want)) test(`${src} can't be read`, () => expect(() => at(src, x, vars)).toThrow());
    else test(`${src} at ${x}`, () => expect(at(src, x, vars)).toBeCloseTo(want, 10));
  }
  test("^ is a power in every expression", () => {
    expect(valueOf(parseExpr("2 ^ 3 ^ 2 - 1"), scope(), new Run())).toBe(511);
    expect(power(-8, 1 / 3)).toBeCloseTo(-2, 12);
    expect(power(-8, 0.5)).toBeNaN();
  });
  test("nothing gets out, nothing runs away", () => {
    for (const src of ["constructor(x)", "x.constructor", "window", "f(x)", "x +* 2", "(x", "|x", "__proto__", "hasOwnProperty(x)", "toString()"]) expect(() => at(src, 1)).toThrow();
    let s = "x";
    for (let i = 0; i < 40; i++) s = `sin(${s})+sin(${s})`.slice(0, 15_000);
    expect(() => at(s, 1)).toThrow();
  });
});

const run = (f: (x: number) => number, a = -5, b = 5, lo = -5, hi = 5) => traceFn(f, a, b, 700, lo, hi);

describe("following a curve", () => {
  test("1/x and tan x break at their poles, and reach out of sight there", () => {
    const t = run((x) => 1 / x);
    expect(t.runs.length).toBe(2);
    expect(t.runs[0]!.at(-1)![1]).toBeLessThan(-1e3);
    expect(t.runs[1]![0]![1]).toBeGreaterThan(1e3);
    expect(t.jumps).toEqual([]);
    expect(run(Math.tan, -6, 6).runs.length).toBe(5); // poles at ±π/2 and ±3π/2
    // Up on both sides: whole or in two, but never back in sight.
    for (const p of run((x) => 1 / (x - 1) ** 2).runs.flat()) expect(Math.abs(p[1] * (p[0] - 1) ** 2 - 1)).toBeLessThan(1e-6);
    expect(run((x) => 1 / ((x - 1) * (x + 2))).runs.length).toBe(3);
    for (const { runs } of [run(Math.tan, -6, 6), run((x) => 1 / x)]) for (const r of runs) for (let i = 1; i < r.length; i++) expect(r[i]![0]).toBeGreaterThanOrEqual(r[i - 1]![0]);
  });
  test("jumps end where they are, with both values", () => {
    const t = run(Math.floor, -2.5, 2.5);
    expect(t.runs.length).toBe(6);
    expect(t.jumps.map((j) => Math.round(j.at * 1e9) / 1e9 + 0)).toEqual([-2, -1, 0, 1, 2]);
    expect(t.jumps[2]).toMatchObject({ left: -1, right: 0 });
    expect(run((x) => (x < 1 ? x : x + 0.5)).jumps.length).toBe(1);
  });
  test("steep but unbroken curves stay whole", () => {
    for (const f of [(x: number) => 1000 * x, (x: number) => x ** 9, Math.exp, Math.cbrt, (x: number) => Math.atan(500 * x), (x: number) => Math.tanh(1e4 * (x - 0.123)), Math.abs, (x: number) => Math.sqrt(Math.abs(x))]) expect(run(f).runs.length).toBe(1);
  });
  test("narrow peaks keep their height", () => {
    for (const w of [1e-2, 1e-3, 2e-4]) {
      const t = run((x) => 4 / (1 + ((x - 0.3217) / w) ** 2));
      expect(Math.max(...t.runs.flat().map((p) => p[1]))).toBeGreaterThan(3.99);
      expect(t.runs.length).toBe(1);
    }
    const g = run((x) => 3 * Math.exp(-(((x - 1.2345) / 0.01) ** 2)));
    expect(Math.max(...g.runs.flat().map((p) => p[1]))).toBeCloseTo(3, 6);
  });
  test("limited and empty domains", () => {
    const s = run(Math.sqrt).runs;
    expect(s.length).toBe(1);
    expect(s[0]![0]![0]).toBeCloseTo(0, 9);
    expect(run((x) => Math.sqrt(4 - x * x)).runs[0]!.map((p) => p[0]).filter((x) => Math.abs(x) > 1.9999999).length).toBeGreaterThanOrEqual(2);
    expect(run((x) => Math.sqrt(-1 - x * x)).runs).toEqual([]);
    expect(run(() => NaN).runs).toEqual([]);
    expect(run(Math.log).runs[0]![0]![1]).toBeLessThan(-15); // follows the pole down
    expect(run((x) => Math.sin(x) / x).runs.flat().every((p) => p[1] <= 1.0000001)).toBe(true);
  });
  test("wild ones end, in time", () => {
    const t0 = performance.now();
    for (const f of [(x: number) => Math.sin(1 / x), (x: number) => Math.sin(1000 * x), (x: number) => Math.tan(100 * x), (x: number) => (Math.floor(x * 1e4) % 2 ? 1 : -1), (x: number) => x ** 200, () => Math.random()]) run(f);
    expect(performance.now() - t0).toBeLessThan(400);
  });
  test("a parametric circle closes; tan breaks", () => {
    const c = traceParam((t) => [100 * Math.cos(t), 100 * Math.sin(t)], 0, 2 * Math.PI);
    expect(c.length).toBe(1);
    expect(Math.hypot(c[0]![0]![0] - c[0]!.at(-1)![0], c[0]![0]![1] - c[0]!.at(-1)![1])).toBeLessThan(1e-9);
    expect(traceParam((t) => [30 * t, Math.floor(t) * 50], 0.5, 3.5).length).toBe(4);
  });
  test("thin() keeps the shape", () => {
    const line: Pt[] = Array.from({ length: 500 }, (_, i) => [i, 2 * i]);
    expect(thin(line).length).toBe(2);
    const wave: Pt[] = Array.from({ length: 1400 }, (_, i) => [i / 2, 100 * Math.sin(i / 60)]);
    const t = thin(wave);
    expect(t.length).toBeLessThan(300);
    for (const [x, y] of wave) {
      const k = Math.max(1, t.findIndex((p) => p[0] >= x));
      const [a, b] = [t[k - 1]!, t[k]!];
      expect(Math.abs(a[1] + ((b[1] - a[1]) * (x - a[0])) / (b[0] - a[0]) - y)).toBeLessThan(0.5);
    }
  });
});

describe("equations in x and y", () => {
  const g = { x0: -5, y0: -5, dx: 0.1, dy: 0.1, nx: 100, ny: 100 };
  test("a circle is one closed line on the circle", () => {
    const c = contour((x, y) => x * x + y * y - 9, g);
    expect(c.length).toBe(1);
    expect(c[0]![0]).toEqual(c[0]!.at(-1)!);
    for (const [x, y] of c[0]!) expect(Math.abs(Math.hypot(x, y) - 3)).toBeLessThan(1e-3);
  });
  test("a hyperbola has two lines, a pole none", () => {
    expect(contour((x, y) => x * y - 1, g).length).toBe(2);
    expect(contour((x, y) => 1 / (x - 0.03) + 0 * y, g).length).toBe(0);
    expect(contour((x) => x, g).length).toBe(1); // through the grid's corners
  });
  test("a region has the right area", () => {
    const area = (ps: Pt[][]) => ps.reduce((s, p) => s + Math.abs(p.reduce((a, q, i) => a + q[0] * p[(i + 1) % p.length]![1] - p[(i + 1) % p.length]![0] * q[1], 0) / 2), 0);
    expect(area(region((x, y) => 9 - x * x - y * y, g))).toBeCloseTo(9 * Math.PI, 1);
    expect(area(region((x, y) => y - x, g))).toBeCloseTo(50, 6);
    expect(region(() => NaN, g)).toEqual([]);
  });
  test("where two of them meet", () => {
    const p = meet((x, y) => x * x + y * y - 25, (x, y) => y - x - 1, 3.1, 3.9, 0.1, 0.1)!;
    expect(p[0]).toBeCloseTo(3, 10);
    expect(p[1]).toBeCloseTo(4, 10);
  });
});

describe("computed values", () => {
  const near = (a: number, b: number, d = 9) => expect(a).toBeCloseTo(b, d);
  test("integrals", () => {
    near(integral((x) => x * x, 0, 3), 9);
    near(integral(Math.sin, 0, Math.PI), 2);
    near(integral((x) => Math.exp(-x * x), -10, 10), Math.sqrt(Math.PI));
    near(integral((x) => 1 / x, 1, Math.E), 1);
    near(integral((x) => 1 / Math.sqrt(x), 0, 1), 2, 5);
    near(integral((x) => Math.sqrt(1 - x * x), -1, 1), Math.PI / 2, 7);
    near(integral(Math.abs, -1, 2), 2.5);
    near(integral(Math.floor, 0, 3.5), 4.5, 6);
    near(integral((x) => x, 2, 0), -2);
    near(integral((x) => Math.exp(-(((x - 0.7) / 1e-3) ** 2)), 0, 10), 1e-3 * Math.sqrt(Math.PI));
    near(integral((x) => Math.exp(-x), 0, Infinity), 1);
    near(integral((x) => 1 / (1 + x * x), -Infinity, Infinity), Math.PI, 7);
    expect(integral((x) => 1 / x, -1, 1.5)).toBeNaN();
    expect(integral((x) => 1 / x ** 2, -1, 1)).toBeNaN();
    expect(integral(Math.log, -2, -1)).toBeNaN();
  });
  test("slopes", () => {
    near(slopeAt((x) => x * x, 1.5), 3); near(slopeAt(Math.sin, 0), 1); near(slopeAt(Math.exp, 2), Math.exp(2), 8); near(slopeAt((x) => 1 / x, 0.5), -4, 8); near(slopeAt((x) => x ** 3 - x, 0), -1);
    near(slopeAt(Math.sqrt, 1e-2), 5, 4);
    expect(slopeAt(Math.abs, 0)).toBeNaN();
    expect(slopeAt(Math.cbrt, 0)).toBe(Infinity);
    expect(slopeAt(Math.floor, 1)).toBeNaN();
    expect(slopeAt((x) => 1 / x, 0)).toBeNaN();
    near(slopeAt((x) => (x < 0 ? NaN : x * x + x), 0), 1, 6);
  });
  test("roots and turning points", () => {
    expect(roots((x) => x * x - 4, -10, 10)).toEqual([-2, 2]);
    expect(roots((x) => x * x, -5, 5)).toEqual([0]);
    expect(roots((x) => (x - 1.3) ** 2, -5, 5)).toEqual([1.3]);
    expect(roots((x) => 1 / x, -5, 5.1)).toEqual([]);
    expect(roots(Math.tan, -4, 4).map((x) => x.toFixed(6))).toEqual(["-3.141593", "0.000000", "3.141593"]);
    expect(roots((x) => x * x + 1, -5, 5)).toEqual([]);
    expect(roots((x) => (x < 1 ? -1 : 1), -5, 5)).toEqual([]);
    expect(roots(() => 0, -5, 5)).toEqual([]);
    expect(roots((x) => x ** 3 - x, -3, 3)).toEqual([-1, 0, 1]);
    expect(extrema((x) => x ** 3 - 3 * x, -4, 4)).toEqual([{ x: -1, y: 2, max: true }, { x: 1, y: -2, max: false }]);
    expect(extrema((x) => (x - 2) ** 2 - 1, -5, 5)).toEqual([{ x: 2, y: -1, max: false }]);
    expect(extrema((x) => 1 / x ** 2, -5, 5.1)).toEqual([]);
    expect(extrema(Math.tan, -5, 5)).toEqual([]);
  });
  test("a trend line", () => {
    expect(trendOf([[1, 3], [2, 5], [3, 7]])).toEqual({ slope: 2, from: 1, r2: 1 });
    const t = trendOf([[1, 2], [2, 4], [3, 5], [4, 4], [5, 5]])!; // the textbook one
    near(t.slope, 0.6); near(t.from, 2.2); near(t.r2, 0.6);
    expect(trendOf([[1, 2], [1, 3]])).toBeNull();
  });
});

describe("axes", () => {
  test("steps are 1, 2, 5 or parts of π", () => {
    expect(stepFor(10, 10).step).toBe(1);
    expect(stepFor(10, 6).step).toBe(2);
    expect(stepFor(0.03, 6).step).toBeCloseTo(0.005, 12);
    expect(stepFor(4 * Math.PI, 8, true).step).toBeCloseTo(Math.PI / 2, 12);
    expect(multiples(-2.5, 2.5, 1)).toEqual([-2, -1, 0, 1, 2]);
    expect(multiples(0, 0.3, 0.1)).toEqual([0, 0.1, 0.2, 0.3]);
  });
  test("their labels", () => {
    expect([-2, -1.5, -0.5, 0, 1 / 3, 0.75, 1, 2].map((k) => piText(k * Math.PI))).toEqual(["−2π", "−3π/2", "−π/2", "0", "π/3", "3π/4", "π", "2π"]);
    expect(piText(1)).toBeNull();
    expect(tickText(-0.5, stepFor(3, 6))).toBe("−0.5");
    expect(tickText(20000, stepFor(1e5, 5))).toBe("20,000");
    expect(tickText(2e6, stepFor(1e7, 5))).toBe("2·10⁶");
    expect([1 / 3, 2, 0.1 + 0.2, 1234.5678, -0.00001, 1e-14, 123456, Infinity].map((v) => short(v))).toEqual(["0.3333", "2", "0.3", "1235", "−1·10⁻⁵", "0", "123,456", "∞"]);
  });
});
