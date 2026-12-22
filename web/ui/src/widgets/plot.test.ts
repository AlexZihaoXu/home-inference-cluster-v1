import { describe, expect, test } from "bun:test";
import { WIDGET_SAMPLES } from "../../../dev/widget-samples.ts";
import { HELPERS, NONE, Run, toValue, type Scope } from "./expr";
import { parseAnswer } from "./parse";
import { describeSet, toMarkdown } from "./resolve";
import { WidgetState } from "./state";
import { chooseView, definedBy, definedValue, describePlot, dragPlace, fitView, looksLikePlot, parsePlot, prettyText, readRange, readStrips, resolvePlot, spanText, type Shape, type ShapeOf } from "./plot";

/** The names of a plot on top of some sliders, as WScope does it. */
function scopeOf(src: string, vars: Record<string, unknown> = {}, saved: Record<string, unknown> = {}): Scope {
  const defs = definedBy(parsePlot(src));
  const busy = new Set<string>();
  const s: Scope = {
    get(n, run) {
      if (Object.hasOwn(vars, n)) return toValue(vars[n]);
      const d = defs.get(n);
      if (!d || busy.has(n)) return HELPERS.has(n) ? NONE : NONE;
      busy.add(n);
      try {
        return definedValue(d, s, run, saved[n]);
      } finally {
        busy.delete(n);
      }
    },
  };
  return s;
}
const plot = (src: string, vars?: Record<string, unknown>, saved: Record<string, unknown> = {}) => resolvePlot(parsePlot(src), scopeOf(src, vars, saved), (n) => saved[n]);
const kinds = (src: string, vars?: Record<string, unknown>) => {
  const p = plot(src, vars);
  return p.errors.length ? p.errors.map((e) => `! ${e.why}`) : p.shapes.map((s) => s.k);
};
const of = <K extends Shape["k"]>(src: string, k: K, vars?: Record<string, unknown>, saved?: Record<string, unknown>) => plot(src, vars, saved).shapes.filter((s): s is ShapeOf<K> => s.k === k);
const legend = (s: Shape) => (s.legend ? ("text" in s.legend ? s.legend.text : s.legend.formula) : null);

describe("reading lines", () => {
  const cases: Array<[string, string[], Record<string, unknown>?]> = [
    ["y = x^2", ["fn"]], ["f(x) = a*x^2 + b", ["fn"], { a: 1, b: 2 }], ["f(t) = 3t", ["fn"]], ["x^2", ["fn"]], ["x = y^2", ["fn"]], ["x = 2", ["fn"]], ["y = 3", ["fn"]], ["g = x^2", ["fn"]], ["m = 3 / 2\ny = m*x", ["fn"]],
    ["x^2 + y^2 = 9", ["implicit"]], ["x^2/9 + y^2/4 = 1", ["implicit"]], ["2x + 3y = 6", ["implicit"]], ["x^2 + y^2 = r^2", ["implicit"], { r: 2 }],
    ["r = 2cos(3theta)", ["param"]], ["r = 2 cos(3θ)", ["param"]], ["r = 1 + sin(t)", ["param"]], ["r(theta) = 2", ["param"]], ["(cos(t), sin(t))", ["param"]], ["(cos(t), sin(t)) for 0 <= t <= pi", ["param"]], ["(x, y) = (t^2, t) for t in [-2, 2]", ["param"]], ["(cos(t), sin(t)) for 0 <= t <= pi", ["param"], { t: 1 }], ["(cos(t), sin(t))", ["point"], { t: 1 }],
    ["y > 2x + 1", ["region"]], ["y &lt; 2x", ["region"]], ["x >= 0", ["region"]], ["x + y <= 4", ["zone"]], ["x^2 + y^2 < 4", ["zone"]], ["0 <= y <= 4 - x^2", ["zone"]], ["x > 0 and y > 0", ["zone"]],
    ["y = x^2 for 0 <= x <= 3", ["fn"]], ["y = x^2 {0 <= x <= 3}", ["fn"]], ["y = x^2, x > 0", ["fn"]], ["y = x^2 for x in [0, 3]", ["fn"]], ["y = x^2 from 0 to 3", ["fn"]], ["y = x < 0 ? -x : x^2", ["fn"]], ["y = {x < 0: -x, x^2}", ["fn"]],
    ["A = (1, 2)", ["point"]], ["A(1, 2)", ["point"]], ["(1, 2)", ["point"]], ["point (1, 2) \"A\"", ["point"]], ["point(1, 2)", ["point"]], ["point A = (1, 2)", ["point"]], ["point A(1, 2)", ["point"]], ["points (1, 2) (2, 3), (3, 5)", ["points"]], ["points [(1, 2), (2, 3)]", ["points"]], ["points [[1, 2], [2, 3]]", ["points"]], ["points data", ["points"], { data: [[1, 2], [2, 4]] }], ["points (1, 2) (2, 3) (3, 5)\ntrend", ["points", "fn"]],
    ["drag P = (1, 2)", ["point"]], ["drag P = (1, 1) on y = x^2", ["point"]], ["f(x) = x^2\ndrag P = (1, f(1)) on f", ["fn", "point"]], ["drag P = (1, 0) on x^2 + y^2 = 1", ["point"]],
    ["segment (0, 0) (3, 4) \"5\"", ["line"]], ["segment((0, 0), (3, 4))", ["line"]], ["segment from (0,0) to (3,4)", ["line"]], ["line (0, 0) (1, 1)", ["line"]], ["line y = 2x", ["fn"]], ["vector (3, 2)", ["line"]], ["vector (0, 0) -> (3, 2) \"v\"", ["line"]], ["ray (0, 0) (1, 1)", ["line"]],
    ["polygon (0, 0) (4, 0) (0, 3)", ["polygon"]], ["triangle A(0, 0) B(4, 0) C(0, 3)", ["polygon", "point", "point", "point"]], ["A = (0, 0)\nB = (4, 0)\nC = (0, 3)\npolygon A B C\nangle B A C\nsegment B C \"5\"", ["point", "point", "point", "polygon", "angle", "line"]], ["polygon(A, B, C)\nA = (0,0)\nB = (1,0)\nC = (0,1)", ["polygon", "point", "point", "point"]], ["rectangle (0, 0) (4, 3)", ["polygon"]],
    ["circle (0, 0) 2", ["circle"]], ["circle((0, 0), 2)", ["circle"]], ["circle (1, 2) radius a + 1", ["circle"], { a: 1 }], ["circle (0, 0) r = 3", ["circle"]], ["circle x^2 + y^2 = 4", ["implicit"]], ["circle (0, 0) through (3, 4)", ["circle"]], ["ellipse (0, 0) 3 2", ["param"]], ["arc (0, 0) 1 from 0 to pi/2 \"θ\"", ["param"]],
    ["f(x) = x^2\ntangent f at 1", ["fn", "fn", "point"]], ["y = x^2\ntangent y at x = 1", ["fn", "fn", "point"]], ["tangent x^2 at a", ["fn", "point"], { a: 1 }], ["f(x) = x^2\ntangent to f(x) at 1", ["fn", "fn", "point"]],
    ["f(x) = x^2\narea f from 0 to 2", ["fn", "area"]], ["area x^2 from 0 to 2", ["area"]], ["f(x) = x\ng(x) = x^2\narea between f and g from 0 to 1", ["fn", "fn", "area"]], ["f(x) = x\ng(x) = x^2\narea f, g from 0 to 1", ["fn", "fn", "area"]], ["f(x) = x\ng(x) = x^2\narea f g from 0 to 1", ["fn", "fn", "area"]],
    ["y = x^2 - 4\nroots", ["fn", "point", "point"]], ["roots\ny = x^2 - 4", ["fn", "point", "point"]], ["y = x + 1\ny = 3 - x\nintersections", ["fn", "fn", "point"]], ["f(x) = x^2 - 2x\nextrema f", ["fn", "point"]], ["x^2 + y^2 = 25\ny = x + 1\nintersections", ["implicit", "fn", "point", "point"]],
    ["asymptote x = 1", ["fn"]], ["field (y, -x)", ["field"]], ["text (1, 2) \"here\"", ["text"]], ["y = f'(x)\nf(x) = x^3", ["fn", "fn"]], ["y = normal(x, 100, 15)", ["fn"]], ["f(x) = sin(x) dashed \"wave\"", ["fn"]], ["y = x color=red", ["fn"]], ["// a note\n\ny = x # and one more", ["fn"]], ["y = 2x // twice", ["fn"]],
  ];
  for (const [src, want, vars] of cases) test(src.replace(/\n/g, " ⏎ "), () => expect(kinds(src, vars)).toEqual(want));
  test("what can't be read is reported, the rest stays", () => {
    const p = plot("y = x +* 2\ny = x\ny = q*x\ncircle (0, 0)\nangle A B\nnonsense here now\ny = \npoint (1)\nf(x) = f(x) + 1\narea y from 0");
    expect(p.shapes.map((s) => s.k)).toEqual(["fn"]);
    expect(p.errors.length).toBe(9);
    expect(p.errors.map((e) => e.src)).toContain("y = q*x");
  });
  test("every beginning of a long one, and random damage, never throw", () => {
    const src = 'f(x) = a*x^2 - 2\nx^2 + y^2 <= 9 "disk"\ndrag P = (1, f(1)) on f\ntangent f at P.x\narea f from 0 to 2 "A = {num(1.5, 1)}"\npolygon A(0, 0) B(4, 0) C(0, 3)\nangle B A C\n(cos(t), sin(t)) for 0 <= t <= 2pi\nr = 2cos(3theta)\nintersections\npoints (1,2) (3, 4)\ntrend';
    for (let i = 0; i <= src.length; i++) plot(src.slice(0, i), { a: 1 });
    let seed = 7;
    const next = (n: number) => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) % n;
    for (let k = 0; k < 400; k++) {
      let t = src;
      for (let j = 0; j < 3; j++) {
        const i = next(t.length);
        t = t.slice(0, i) + ["(", ")", "=", "^", "{", "}", '"', "|", ",", "<", "x", "\n", "'"][next(13)] + t.slice(i + next(3));
      }
      plot(t, { a: 1 });
    }
  });
  test("the last line waits until it's complete", () => {
    expect(parsePlot("y = x\ny = x^2 + 1", false).length).toBe(1);
    expect(parsePlot("y = x\ny = x^2 + 1", true).length).toBe(2);
  });
  test("equations in <graph> are a plot, flowcharts aren't", () => {
    for (const s of ["y = x^2\n", "\nf(x) = 2x", "y > x"]) expect(looksLikePlot(s)).toBe(true);
    for (const s of ["A[Start] --> B{x > 0?}", "a --> b", "x = 0[a] --> b"]) expect(looksLikePlot(s)).toBe(false);
  });
});

describe("worked out", () => {
  test("tangent, area, integral, trend", () => {
    expect(legend(of("tangent x^2 at 1.5", "fn")[0]!)).toBe("Tangent at x = 1.5: slope 3");
    expect(legend(of("tangent |x| at 0", "points")[0]!)).toBe("No tangent at x = 0");
    expect(legend(of("tangent cbrt(x) at 0", "fn")[0]!)).toBe("Tangent at x = 0: vertical");
    expect(legend(of("area x^2 from 0 to 2", "area")[0]!)).toBe("Area from 0 to 2: 2.667");
    expect(legend(of("area sin(x) from 0 to 2pi", "area")[0]!)).toBe("Integral from 0 to 6.283: 0 (area 4)");
    expect(legend(of("area x, x^2 from 0 to 1", "area")[0]!)).toBe("Area from 0 to 1: 0.1667");
    expect(legend(of("area 1/x from -1 to 1", "area")[0]!)).toBe("Area from −1 to 1: not defined");
    expect(legend(of('area normal(x, 100, 15) from 85 to 115 "Within one σ"', "area")[0]!)).toBe("Within one σ: 0.6827");
    expect(legend(of("points (1,2) (2,4) (3,5) (4,4) (5,5)\ntrend", "fn")[0]!)).toBe("Trend: y = 0.6x + 2.2, r² = 0.6");
  });
  test("roots, turning points, intersections", () => {
    const at = (src: string, vars?: Record<string, unknown>) => of(src, "point", vars).map((p) => p.label);
    expect(at("y = x^2 - 4\nroots")).toEqual(["(−2, 0)", "(2, 0)"]);
    expect(at("y = x^2 - 2x - 3\nextrema")).toEqual(["(1, −4)"]);
    expect(at("y = 2x + 1\ny = -x + 4\nintersections")).toEqual(["(1, 3)"]);
    expect(at("2x + y = 7\nx - y = 2\nintersections")).toEqual(["(3, 1)"]);
    expect(at("x^2 + y^2 = 25\ny = x + 1\nintersections").sort()).toEqual(["(3, 4)", "(−4, −3)"]);
    expect(at("x^2 + y^2 = 25\ny = 5\nintersections")).toEqual(["(0, 5)"]);
    expect(at("y = x\ny = x + 1\nintersections")).toEqual([]);
  });
  test("angles, and lengths through points", () => {
    expect(of("angle (4, 0) (0, 0) (0, 3)", "angle")[0]).toMatchObject({ value: 90, label: null });
    expect(of("angle (0, 0) (4, 0) (0, 3)", "angle")[0]!.label).toBe("36.9°");
    expect(of("circle (0, 0) through (3, 4)", "circle")[0]!.r).toBe(5);
  });
  test("a closed polar curve goes round as often as it needs", () => {
    expect(of("r = 2cos(3theta)", "param")[0]!.to).toBeCloseTo(2 * Math.PI, 12);
    expect(of("r = cos(theta/2)", "param")[0]!.to).toBeCloseTo(4 * Math.PI, 12);
  });
  test("draggable points: start, saved place, their curve, their use elsewhere", () => {
    const src = "f(x) = a*x^2\ndrag P = (1, f(1)) on f\ntangent f at P.x";
    expect(of(src, "point", { a: 1 })[0]!.at).toEqual([1, 1]);
    expect(of(src, "point", { a: 1 }, { P: [2, 9] })[0]!.at).toEqual([2, 4]);
    expect(legend(of(src, "fn", { a: 1 }, { P: [2, 4] })[1]!)).toBe("Tangent at x = 2: slope 4");
    const [p] = of("drag P = (1, 0) on x^2 + y^2 = 1", "point", {}, { P: [3, 4] });
    expect(p!.at[0]).toBeCloseTo(0.6, 9);
    expect(p!.at[1]).toBeCloseTo(0.8, 9);
    const l = parsePlot("drag Q = (1, 2)")[0] as Extract<ReturnType<typeof parsePlot>[number], { op: "drag" }>;
    for (const bad of [null, "x", [1], [NaN, 2], ["1", 2], { x: 1 }]) expect(dragPlace(l, scopeOf(""), new Run(), bad)).toMatchObject({ at: [1, 2], moved: false });
  });
  test("a cycle of names ends as an error", () => {
    expect(plot("f(x) = g(x)\ng(x) = f(x)").errors.length).toBe(2);
    expect(plot("A = (B.x, 1)\nB = (A.x, 2)").errors.length).toBe(2);
  });
  test("a formula that's too much is refused, quickly", () => {
    const t0 = performance.now();
    const src = Array.from({ length: 30 }, (_, i) => `f${i}(x) = ${i ? `f${i - 1}(x) + f${i - 1}(x + 1)` : "x"}`).join("\n");
    expect(plot(src).errors.length).toBeGreaterThan(15);
    expect(performance.now() - t0).toBeLessThan(1500);
  });
});

describe("the part of the plane", () => {
  const view = (src: string, given = {}, vars?: Record<string, unknown>) => chooseView(plot(src, vars).shapes, given);
  const has = (v: ReturnType<typeof view>, x: number, y: number) => v.x0 <= x && x <= v.x1 && v.y0 <= y && y <= v.y1;
  test("what matters is in it", () => {
    const p = view("y = x^2 - 4");
    for (const [x, y] of [[-2, 0], [2, 0], [0, -4]] as const) expect(has(p, x, y)).toBe(true);
    expect(p.x1 - p.x0).toBeLessThan(12);
    expect(view("y = sin(x)")).toMatchObject({ x0: -2 * Math.PI, x1: 2 * Math.PI });
    const b = view("y = normal(x, 100, 15)");
    expect(b.x0).toBeGreaterThan(20);
    expect(b.x0).toBeLessThan(65);
    expect(b.x1).toBeGreaterThan(135);
    expect(b.y1).toBeLessThan(0.04);
    const pole = view("y = 1/x");
    expect(pole.y1).toBeLessThan(20);
    expect(has(view("polygon (0, 0) (4, 0) (0, 3)"), 4, 3)).toBe(true);
    expect(has(view("x^2 + y^2 = 9"), 3, 3)).toBe(true);
    expect(view("x^2/2500 + y^2/400 = 1").x1).toBeGreaterThan(50);
    expect(view("y = x^2", { x: [0, 3], y: [0, 9] })).toEqual({ x0: 0, x1: 3, y0: 0, y1: 9 });
    for (const src of ["", "y = 0", "y = NaN", "x = 3", "(1, 1)", "y = 1e9", "y = ln(-1)"]) {
      const v = view(src);
      expect(v.x1 > v.x0 && v.y1 > v.y0 && Object.values(v).every(Number.isFinite)).toBe(true);
    }
  });
  test("equal scales show more, never less", () => {
    expect(fitView({ x0: -1, x1: 1, y0: -1, y1: 1 }, 600, 300, true)).toEqual({ x0: -2, x1: 2, y0: -1, y1: 1 });
  });
  test("ranges as the model writes them", () => {
    const r = (v: unknown) => readRange(toValue(v), scopeOf(""), new Run());
    expect(r([-5, 5])).toEqual([-5, 5]);
    expect(r("-5..5")).toEqual([-5, 5]);
    expect(r("-5 to 5")).toEqual([-5, 5]);
    expect(r("[-2pi, 2pi]")).toEqual([-2 * Math.PI, 2 * Math.PI]);
    expect(r(4)).toEqual([-4, 4]);
    for (const v of ["", "5", [5, -5], [1], "a..b", [0, Infinity]]) expect(r(v)).toBeUndefined();
  });
});

test("formulas in words", () => {
  const cases = [["y = a*x^2 + b*x + c", "y = ax² + bx + c"], ["y = 2*x - 1", "y = 2x − 1"], ["y = e^(-x/2)", "y = e^(−x/2)"], ["x^2 + y^2 <= 9", "x² + y² ≤ 9"], ["y = sqrt(x)", "y = √x"], ["y = 1/sqrt(2*pi)", "y = 1/√(2π)"], ["r = 2cos(3theta)", "r = 2cos(3θ)"], ["y = sin(pi*x)", "y = sin(πx)"], ["y = 3 * 4", "y = 3·4"], ["f(x) = a*sin(b*x)", "f(x) = a sin(bx)"], ["f(x) = 2*sin(b*x)", "f(x) = 2sin(bx)"]];
  for (const [a, b] of cases) expect(prettyText(a!)).toBe(b!);
  expect(describePlot(plot("y = x^2\npoint (1, 1) \"A\"\nsegment (0,0) (3,4) \"5\"\nangle (1,0) (0,0) (0,1)").shapes)).toEqual(["y = x²", "point A (1, 1)", "segment (0, 0) to (3, 4), 5", "right angle at (0, 0)"]);
});

describe("number lines", () => {
  const s = (src: string, vars?: Record<string, unknown>) => {
    const r = readStrips(src, scopeOf("", vars), new Run());
    return r.errors.length ? "!" : r.strips.map((x) => x.spans.map(spanText).join(" "));
  };
  test("sets of numbers", () => {
    expect(s("x > 2")).toEqual(["(2, ∞)"]);
    expect(s("-1 <= x < 3")).toEqual(["[−1, 3)"]);
    expect(s("x < -1 or x >= 4")).toEqual(["(−∞, −1) [4, ∞)"]);
    expect(s("x &lt; 2")).toEqual(["(−∞, 2)"]);
    expect(s("[1, 3)")).toEqual(["[1, 3)"]);
    expect(s("(-inf, 2]")).toEqual(["(−∞, 2]"]);
    expect(s("x = 3")).toEqual(["3"]);
    expect(s("point 3")).toEqual(["3"]);
    expect(s("x != 0")).toEqual(["(−∞, 0) (0, ∞)"]);
    expect(s("|x - 2| < 3")).toEqual(["(−1, 5)"]);
    expect(s("x^2 >= 4")).toEqual(["(−∞, −2] [2, ∞)"]);
    expect(s("x > a", { a: 1.5 })).toEqual(["(1.5, ∞)"]);
    expect(s("2x + 1 > 7")).toEqual(["(3, ∞)"]);
    expect(s("x >")).toBe("!");
  });
});

test("where several inequalities hold together is marked, if there is such a place", () => {
  expect(kinds("y > x\ny < 4\nx > 0")).toEqual(["region", "region", "region", "zone"]);
  expect(kinds("x < 1\nx > 3")).toEqual(["region", "region"]);
  expect(kinds("point (T, 50) \"half\"\nsegment(A, B)\nA = (0, T)\nB = (1, 1)", { T: 3 })).toEqual(["point", "line", "point", "point"]);
});

test("points as the real model wrote them", () => {
  expect(of('point ((d - c) / 2, (d + c) / 2) "Equilibrium"', "point", { d: 10, c: 2 })[0]).toMatchObject({ at: [4, 6], label: "Equilibrium" });
  expect(of('points (-4, -3) "A" (3, 4) "B"', "point").map((p) => p.label)).toEqual(["A", "B"]);
  expect(of('vector A B (0, 0) (3, 1) "v"', "line")[0]).toMatchObject({ a: [0, 0], b: [3, 1], label: "v" });
  expect(of('point (0, 0) "O"\npoint (2, 1) "A"\nvector O A', "line")[0]).toMatchObject({ a: [0, 0], b: [2, 1] });
  expect(of("vector from (1, 1) to (3, 1)", "line")[0]).toMatchObject({ a: [1, 1], b: [3, 1] });
  expect(of('y = x\nsegment ((1 + 1), 2) (3, 4)', "line")[0]!.a).toEqual([2, 2]);
});

test("several things on one line, between semicolons", () => {
  expect(kinds('y = x; y = 2x "a; b"; (1, 2)')).toEqual(["fn", "fn", "point"]);
  expect(parsePlot("a; b &lt; 2").length).toBeGreaterThan(0);
});

describe("in an answer", () => {
  const text = (key: string) => WIDGET_SAMPLES.find((s) => s.key === key)!.answer;
  const segs = (t: string) => parseAnswer(t, true);
  test("a dragged point is a variable everywhere, saved, and sent along", () => {
    const st = new WidgetState("m", null);
    const s = segs(text("/calculus"));
    expect(describeSet(s, st)).toEqual([]);
    expect(toMarkdown(s, st)).toContain("Slope at P: 1.25");
    st.set("P", [2, 99]);
    const [v] = describeSet(s, st);
    expect(v).toMatchObject({ widget: "Slope at a point", changed: true, set: [["Point P", "(2, 1.67)"]] });
    expect(v!.shows).toContainEqual(["Tangent at x = 2", "slope 3"]);
    expect(toMarkdown(s, st)).toContain("Slope at P: 3.00");
    for (const bad of ["x", [1], { x: 1 }, 5]) {
      st.set("P", bad as never);
      expect(toMarkdown(s, st)).toContain("Slope at P: 1.25");
    }
  });
  test("copied: graphs, formulas, number lines, quizzes and cards as text", () => {
    const st = new WidgetState("m", null);
    expect(toMarkdown(segs(text("/plot")), st)).toContain("$$\ny = x^2 - 2x - 3\n$$\n\n- f(x) = ax² + bx + c\n- point (−1, 0)");
    expect(toMarkdown(segs(text("/numberline")), st)).toContain("- x > 2, that is (2, ∞)");
    const q = toMarkdown(segs(text("/quiz")), st);
    expect(q).toContain("1. Where in the cell does photosynthesis happen?\n   - In the mitochondria");
    expect(q).toContain("Answer: In the chloroplasts. Chloroplasts hold");
    expect(q).toContain("| la manzana | the apple |");
    for (const s of WIDGET_SAMPLES) expect(toMarkdown(segs(s.answer), st)).not.toMatch(/<\/?(plot|geometry|formula|quiz|question|card|flashcard)\b/);
  });
  test("what the reader answered goes along", () => {
    const st = new WidgetState("m", null);
    st.set("#0.0", { at: 1, picks: [0, 2, null, null] });
    const v = describeSet(segs(text("/quiz")), st);
    expect(v[0]!.set[0]).toEqual(["Quiz", "1 of 2 answered right, 4 questions; wrong: Where in the cell does photosynthesis happen? (picked In the mitochondria)"]);
  });
  test("a slider's graph follows, without the tag around it too", () => {
    const s = segs("<plot x={[-5, 5]}>\ny = x^2\n</plot>\n\nDone.");
    expect(s.map((x) => x.kind)).toEqual(["widget", "md"]);
    const g = segs("<widget>\n<graph>\ny = 2x\n</graph>\n<graph>\nA --> B\n</graph>\n</widget>")[0]!;
    expect(g.kind === "widget" && g.el.kids.map((k) => (k.k === "el" ? k.tag : ""))).toEqual(["plot", "graph"]);
  });
});
