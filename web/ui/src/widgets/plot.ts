// Graphs on an x/y plane, figures and number lines (INF-5): their notation, one thing per line,
//
//   f(x) = a*x^2 - 2
//   y >= 2x + 1
//   drag P = (1, f(1)) on f
//   tangent f at P.x
//   area f from 0 to 2 "distance"
//
// read into Lines, and with the current values worked out into Shapes to draw (PlotView.tsx). A line that
// can't be read or worked out is reported with its text; the others stay.

import { CITE } from "./catalog";
import { evaluate, ExprError, Fn, matchBrace, NONE, parseExpr, Run, toNumber, toText, type Node, type Scope, type Value } from "./expr";
import { asPoint, compile, freeNames, mathFn, parseMath, valueOf } from "./mathexpr";
import { contour, extrema, integral, meet, roots, short, slopeAt, tidy, trendOf, type F1, type F2, type Pt } from "./numeric";

// ---------------------------------------------------------------------------------------------------
// Lines

/** A point as written: a pair, or a name that stands for one. */
export type Spot = { x: Node; y: Node; name?: string } | { of: Node };

type Body =
  | { op: "def"; name: string; params: string[]; body: Node }
  | { op: "const"; name: string; body: Node }
  | { op: "named"; name: string; at: Spot }
  | { op: "drag"; name: string; at: Spot; on: { l: Node; r: Node } | { f: Node } | null }
  | { op: "eq"; l: Node; r: Node; asymptote?: boolean }
  | { op: "ineq"; cond: Node }
  | { op: "pair"; at: Spot }
  | { op: "points"; spots: Spot[]; list: Node | null }
  | { op: "trend" }
  | { op: "segment" | "line" | "ray" | "vector" | "polygon" | "rectangle" | "angle"; spots: Spot[] }
  | { op: "circle"; center: Spot; r: Node | Spot }
  | { op: "ellipse"; center: Spot; a: Node; b: Node }
  | { op: "arc"; center: Spot; r: Node; from: Node; to: Node }
  | { op: "tangent"; f: Node; at: Node }
  | { op: "area"; fs: Node[]; from: Node; to: Node }
  | { op: "roots" | "extrema"; f: Node | null }
  | { op: "intersections"; fs: Node[] }
  | { op: "field"; at: Spot }
  | { op: "text"; at: Spot }
  | { op: "bad"; why: string };

export type Line = Body & {
  src: string;
  /** The equation without its label and options, for the legend. */
  shown: string;
  label: Array<string | Node> | null;
  dashed: boolean;
  /** A series colour (0 to 5) the model asked for. */
  color: number | null;
  /** "for 0 <= x <= 3" */
  when: Node | null;
};

const COLORS: Record<string, number> = { blue: 0, green: 1, teal: 1, orange: 2, red: 2, purple: 3, violet: 3, yellow: 4, gold: 4, pink: 5, magenta: 5 };
const WORDS = "drag|draggable|movable|points?|scatter|segment|line|ray|vector|arrow|polygon|triangle|quadrilateral|rectangle|circle|ellipse|angle|arc|tangent|area|integral|shade|asymptote|roots?|zeros|intersections?|intersect|extrema|vertex|field|trend|regression|text|label";
const KEYWORD = new RegExp(`^(${WORDS})\\b(?!\\s*=)\\s*:?\\s*`, "i");
const NAME = /^[A-Za-z\u0370-\u03ff]\w*'?/;

/** The parts of `s` between separators that aren't inside brackets. */
export function splitTop(s: string, sep: RegExp): string[] {
  const out: string[] = [];
  let from = 0;
  for (let i = 0; i < s.length; ) {
    if ("([{".includes(s[i]!)) {
      const e = matchBrace(s, i);
      if (e < 0) break;
      i = e + 1;
      continue;
    }
    const m = sep.exec(s.slice(i, i + 12));
    if (m && m.index === 0) {
      out.push(s.slice(from, i));
      from = i += m[0].length;
    } else i++;
  }
  out.push(s.slice(from));
  return out;
}

/** "(a, b)" → its two halves, or null. */
function pairOf(s: string): [string, string] | null {
  const t = s.trim();
  if (t[0] !== "(" || matchBrace(t, 0) !== t.length - 1) return null;
  const p = splitTop(t.slice(1, -1), /,|;/);
  return p.length === 2 && p[0]!.trim() && p[1]!.trim() ? [p[0]!, p[1]!] : null;
}

/** Points one after another: "(0, 0) (3, 4)", "A B C", "A(0, 0), B(4, 0)", "from A to B". */
function spots(s: string): { spots: Spot[]; rest: string } {
  const out: Spot[] = [];
  let i = 0;
  for (;;) {
    const gap = /^(?:[\s,;]|->|→|–|(?:to|from|and|at|through|center|centre|vertex|between)\b(?!\())+/.exec(s.slice(i));
    if (gap) i += gap[0].length;
    if (i >= s.length) break;
    const name = NAME.exec(s.slice(i))?.[0] ?? "";
    const j = i + name.length;
    const at = s[j] === "(" ? j : name ? -1 : s[i] === "(" ? i : -1;
    if (at >= 0) {
      const e = matchBrace(s, at);
      const p = e > 0 ? pairOf(s.slice(at, e + 1)) : null;
      if (!p) break;
      out.push({ x: parseMath(p[0]), y: parseMath(p[1]), ...(name ? { name } : {}) });
      i = e + 1;
    } else if (name && /^(?:[\s,;)]|->|→|$)/.test(s.slice(j)) && !/^(radius|r)$/.test(name)) {
      out.push({ of: parseMath(name) });
      i = j;
    } else if (name && /^[A-Z]{2,5}$/.test(name)) i = j;
    else break;
  }
  return { spots: out, rest: s.slice(i).trim() };
}

const oneSpot = (s: string): Spot => {
  const r = spots(s);
  if (r.spots.length !== 1 || r.rest) throw new ExprError("not a point");
  return r.spots[0]!;
};

/** Where a single "=" is (not <=, >=, ==, !=, =>), outside brackets; -1 without one. */
function equalsAt(s: string): number {
  for (let i = 0; i < s.length; i++) {
    if ("([{".includes(s[i]!)) {
      const e = matchBrace(s, i);
      if (e < 0) return -1;
      i = e;
    } else if (s[i] === "=" && !/[<>=!]/.test(s[i - 1] ?? "") && !/[=>]/.test(s[i + 1] ?? "")) return i;
  }
  return -1;
}
const COMPARES = /[<>≤≥]/;

/** Text with {…} in it. */
export function pieces(raw: string): Array<string | Node> {
  const out: Array<string | Node> = [];
  let text = "";
  for (let i = 0; i < raw.length; ) {
    const e = raw[i] === "{" ? matchBrace(raw, i) : -1;
    if (e < 0) {
      text += raw[i++];
      continue;
    }
    try {
      const n = parseExpr(raw.slice(i + 1, e));
      if (text) out.push(text);
      text = "";
      out.push(n);
    } catch {
      text += raw.slice(i + 1, e);
    }
    i = e + 1;
  }
  if (text || !out.length) out.push(text);
  return out;
}

const SMALL: Record<string, string> = { "\\alpha": "α", "\\beta": "β", "\\gamma": "γ", "\\delta": "δ", "\\theta": "θ", "\\lambda": "λ", "\\mu": "μ", "\\phi": "φ", "\\varphi": "φ", "\\pi": "π", "\\sigma": "σ", "\\omega": "ω", "\\Delta": "Δ", "\\degree": "°", "\\circ": "°", "\\cdot": "·", "\\times": "×", "\\approx": "≈", "\\le": "≤", "\\ge": "≥", "\\sqrt": "√" };
/** A label as plain text: no LaTeX, no citations. */
export const plainLabel = (s: string) =>
  s.replace(CITE, "").replace(/\$/g, "").replace(/\\[A-Za-z]+/g, (m) => SMALL[m] ?? m.slice(1)).replace(/\^\\?°/g, "°").replace(/\^2(?!\d)/g, "²").replace(/\^3(?!\d)/g, "³").replace(/[{}]/g, "").replace(/(^|[\s(=,])-(?=[\d.])/g, "$1−").replace(/\s+/g, " ").trim().slice(0, 80);

function rangeText(s: string): string {
  // "x in [0, 3]", "x from 0 to 3", "[0, 3]", "-2 to 2"
  const m = /^(?:([A-Za-z]\w*)\s*(?:in|∈|from|on|:)?\s*)?(?:\[|\()?\s*(.+?)\s*(?:,|\bto\b|\.\.+|…)\s*(.+?)\s*(?:\]|\))?$/.exec(s);
  return m && !COMPARES.test(s) ? `(${m[2]}) <= ${m[1] ?? "x"} <= (${m[3]})` : s;
}

function body(text: string): { b: Body; shown: string; when: Node | null } {
  let s = text;
  let when: Node | null = null;
  const domain = (d: string) => {
    const c = parseMath(rangeText(d.trim()));
    when = when ? { t: "log", op: "&&", a: when, b: c } : c;
  };
  const key = KEYWORD.exec(s);
  // point(1, 2), circle((0, 0), 2): written like a function.
  const word = key?.[1]!.toLowerCase();
  let rest = key ? s.slice(key[0].length).trim() : "";
  if (word && rest[0] === "(" && matchBrace(rest, 0) === rest.length - 1) {
    const p = pairOf(rest);
    if (!p ? /^\(\s*(?:\(|[A-Z])/.test(rest) : pairOf(p[0]) || (/^(?:segment|line|ray|vector|arrow|circle)$/.test(word) && /^\s*[A-Z]\w*\s*$/.test(p[0]) && !/^\s*\d/.test(p[1]))) rest = rest.slice(1, -1).trim();
  }
  const done = (b: Body, shown = s): { b: Body; shown: string; when: Node | null } => ({ b, shown: shown.trim(), when });
  const many = (op: Extract<Body, { spots: Spot[] }>["op"], min: number, max: number): ReturnType<typeof body> => {
    // vector A B (0, 0) (3, 1): the names first, then where they are
    const named = /^((?:[A-Z]\w*[\s,]+){2,})(\(.*)$/.exec(rest);
    const r = spots(named ? named[2]! : rest);
    if (r.spots.length < min || r.spots.length > max || r.rest) throw new ExprError("the points can't be read");
    return done({ op, spots: r.spots } as Body);
  };

  switch (word) {
    case "drag": case "draggable": case "movable": {
      rest = rest.replace(/^point\s+/i, "");
      const on = /^(.*?\))\s+(?:on|along)\s+(.+)$/i.exec(rest);
      const main = on ? on[1]! : rest;
      const m = /^([A-Za-z]\w*)\s*=?\s*(\(.*\))$/.exec(main);
      if (!m) throw new ExprError("needs a name and a place, P = (1, 2)");
      let track: Extract<Body, { op: "drag" }>["on"] = null;
      if (on) {
        const t = on[2]!.replace(/^the\s+/, "").replace(/^x[\s-]*axis$/i, "y = 0").replace(/^y[\s-]*axis$/i, "x = 0").replace(/^(?:curve|graph(?: of)?)\s+/i, "");
        const e = equalsAt(t);
        track = e < 0 ? { f: parseMath(t.replace(/\(\s*x\s*\)$/, "")) } : { l: parseMath(t.slice(0, e)), r: parseMath(t.slice(e + 1)) };
      }
      return done({ op: "drag", name: m[1]!, at: oneSpot(m[2]!), on: track });
    }
    case "point": case "points": case "scatter": {
      const eq = equalsAt(rest);
      if (word === "point" && eq > 0) return done({ op: "named", name: NAME.exec(rest)![0], at: oneSpot(rest.slice(eq + 1)) });
      const inner = rest[0] === "[" && matchBrace(rest, 0) === rest.length - 1 && /^\[\s*\(/.test(rest) ? rest.slice(1, -1) : rest;
      let r = { spots: [] as Spot[], rest: inner };
      if (!/^\[/.test(inner)) r = spots(inner);
      if (r.rest || (r.spots.length === 1 && "of" in r.spots[0]! && word !== "point")) return done({ op: "points", spots: [], list: parseExpr(inner) });
      if (!r.spots.length) throw new ExprError("no points");
      const one = r.spots[0]!;
      if (r.spots.length === 1) return "name" in one && one.name ? done({ op: "named", name: one.name, at: one }) : done({ op: "pair", at: one });
      return done({ op: "points", spots: r.spots, list: null });
    }
    case "segment": return many("segment", 2, 2);
    case "ray": return many("ray", 2, 2);
    case "vector": case "arrow": return many("vector", 1, 2);
    case "polygon": case "triangle": case "quadrilateral": return many("polygon", 3, 60);
    case "rectangle": return many("rectangle", 2, 4);
    case "angle": return many("angle", 3, 3);
    case "line":
      if (equalsAt(rest) > 0) {
        s = rest;
        break;
      }
      return many("line", 2, 2);
    case "circle": case "ellipse": {
      if (equalsAt(rest.replace(/\b(?:radius|center|centre|r)\s*=/g, "")) > 0 && !/^\(/.test(rest)) {
        s = rest;
        break;
      }
      const clean = rest.replace(/\b(?:center|centre)\s*[=:]?\s*/i, "");
      // The centre, then the rest is the size.
      const c = clean[0] === "(" ? matchBrace(clean, 0) + 1 : (NAME.exec(clean)?.[0].length ?? 0);
      const center = c > 0 ? oneSpot(clean.slice(0, c)) : null;
      const size = clean.slice(c).replace(/^[\s,;]+/, "").replace(/^(?:with\s+)?(?:radius|r)(?=\s*[=:\s\d(])\s*[=:]?\s*/i, "").trim();
      if (!center || !size) throw new ExprError("needs a centre and a radius");
      if (word === "ellipse") {
        const ab = splitTop(size, /[,\s]+/).filter(Boolean);
        if (ab.length !== 2) throw new ExprError("needs a centre and two half-axes");
        return done({ op: "ellipse", center, a: parseMath(ab[0]!), b: parseMath(ab[1]!) });
      }
      const through = /^through\s+(.+)$/i.exec(size);
      return done({ op: "circle", center, r: through || pairOf(size) ? oneSpot(through ? through[1]! : size) : parseMath(size) });
    }
    case "arc": {
      const m = /^(\(.*?\)|[A-Za-z]\w*)\s*,?\s*(?:radius\s*)?(.+?)\s+from\s+(.+?)\s+to\s+(.+)$/i.exec(rest);
      if (!m) throw new ExprError("needs a centre, a radius and two angles");
      return done({ op: "arc", center: oneSpot(m[1]!), r: parseMath(m[2]!), from: parseMath(m[3]!), to: parseMath(m[4]!) });
    }
    case "tangent": {
      const m = /^(?:line\s+)?(?:(?:to|of)\s+)?(.+?)\s+at\s+(?:x\s*=\s*)?(.+)$/i.exec(rest);
      if (!m) throw new ExprError("needs a function and a place, tangent f at 1");
      return done({ op: "tangent", f: parseMath(refText(m[1]!)), at: parseMath(m[2]!) });
    }
    case "area": case "integral": case "shade": {
      const m = /^(?:(?:under|between|of)\s+)?(.+?)\s*,?\s+(?:(?:for\s+)?x\s+)?from\s+(?:x\s*=\s*)?(.+?)\s+to\s+(?:x\s*=\s*)?(.+)$/i.exec(rest);
      if (!m) throw new ExprError("needs its ends, area f from 0 to 2");
      const fs = splitTop(m[1]!.replace(/\s+and\s+/i, ","), /,/).map((x) => x.trim()).filter(Boolean);
      const two = fs.length === 1 && /^[A-Za-z]\w*\s+[A-Za-z]\w*$/.test(fs[0]!) ? fs[0]!.split(/\s+/) : fs;
      if (!two.length || two.length > 2) throw new ExprError("an area has one or two curves");
      return done({ op: "area", fs: two.map((x) => parseMath(refText(x))), from: parseMath(m[2]!), to: parseMath(m[3]!) });
    }
    case "root": case "roots": case "zeros": case "extrema": case "vertex": {
      const f = rest.replace(/^(?:of)\s+/i, "");
      return done({ op: word === "extrema" || word === "vertex" ? "extrema" : "roots", f: f ? parseMath(refText(f)) : null });
    }
    case "intersection": case "intersections": case "intersect": {
      const list = rest.replace(/^(?:of|between)\s+/i, "").replace(/\s+and\s+/gi, ",");
      const fs = /^[A-Za-z]\w*(?:\s+[A-Za-z]\w*)+$/.test(list) ? list.split(/\s+/) : splitTop(list, /,/).map((x) => x.trim()).filter(Boolean);
      return done({ op: "intersections", fs: fs.map((f) => parseMath(refText(f))) });
    }
    case "field": return done({ op: "field", at: oneSpot(rest) });
    case "text": case "label": return done({ op: "text", at: oneSpot(rest) });
    case "trend": case "regression": return done({ op: "trend" });
    case "asymptote": {
      const e = equalsAt(rest);
      if (e < 0) throw new ExprError("needs an equation, x = 1");
      return done({ op: "eq", l: parseMath(rest.slice(0, e)), r: parseMath(rest.slice(e + 1)), asymptote: true }, rest);
    }
  }

  // An equation, an inequality, a pair. First where it holds.
  const tail = /\s*\{([^{}:]*)\}\s*$/.exec(s);
  if (tail && COMPARES.test(tail[1]!)) {
    domain(tail[1]!);
    s = s.slice(0, tail.index);
  }
  const cond = /^(.*?[\w)\]}])\s*,?\s+(?:for|if|when|where|with)\s+(.+)$/i.exec(s) ?? /^(.*=.*?)\s*,?\s+from\s+(.+)$/i.exec(s);
  if (cond && (COMPARES.test(cond[2]!) || /\bin\b|∈|\bto\b|\[|\.\./.test(cond[2]!))) {
    domain(cond[2]!);
    s = cond[1]!;
  }
  const parts = splitTop(s, /,/);
  if (parts.length === 2 && equalsAt(parts[0]!) > 0 && COMPARES.test(parts[1]!)) {
    domain(parts[1]!);
    s = parts[0]!;
  }
  const eq = equalsAt(s);
  if (eq < 0) {
    const named = /^([A-Za-z]\w*)\s*(\(.*\))$/.exec(s);
    if (named && /^[A-Z]/.test(named[1]!) && pairOf(named[2]!)) return done({ op: "named", name: named[1]!, at: oneSpot(named[2]!) });
    if (pairOf(s)) return done({ op: "pair", at: oneSpot(s) });
    if (COMPARES.test(s)) return done({ op: "ineq", cond: parseMath(s) });
    // Only an expression: the curve's right side.
    return done({ op: "eq", l: { t: "id", name: "y" }, r: parseMath(s) }, `y = ${s}`);
  }
  const [l, r] = [s.slice(0, eq).trim(), s.slice(eq + 1).trim()];
  if (!r) throw new ExprError("nothing after the =");
  const def = /^([A-Za-z\u0370-\u03ff]\w*)\s*\(\s*([A-Za-z\u0370-\u03ff]\w*(?:\s*,\s*[A-Za-z]\w*)?)\s*\)$/.exec(l);
  if (def) return done({ op: "def", name: def[1]!, params: def[2]!.split(/\s*,\s*/).map((p) => (p === "θ" ? "theta" : p)), body: parseMath(r) });
  if (pairOf(l) && pairOf(r) && /^\(\s*x\s*,\s*y\s*\)$/.test(l)) return done({ op: "pair", at: oneSpot(r) });
  if (NAME.exec(l)?.[0] === l) {
    if (pairOf(r)) return done({ op: "named", name: l, at: oneSpot(r) });
    if (!/^(?:x|y|r|theta|θ)$/.test(l)) return done({ op: "const", name: l, body: parseMath(r) });
  }
  return done({ op: "eq", l: parseMath(l), r: parseMath(r) });
}
/** A function where one is meant: "f(x)" and "y = x^2" are f and x^2. */
const refText = (s: string) => s.trim().replace(/^y\s*=\s*/, "").replace(/^([A-Za-z]\w*)\s*\(\s*x\s*\)$/, (m, f: string) => (/^(?:a?(?:sin|cos|tan)h?|sec|csc|cot|ln|log\d*|exp|sqrt|cbrt|abs|floor|ceil|sign|round|normal|normalcdf)$/.test(f) ? m : f));

const unescape = (s: string) => s.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&amp;/g, "&");
export function readLine(raw: string): Line | null {
  let s = unescape(raw).replace(/\s(?:\/\/|#\s).*$/, "").replace(/^\s*(?:\/\/|#).*$/, "").trim();
  if (!s || /^```/.test(s)) return null;
  s = s.replace(/^[-*•]\s+(?=[A-Za-z(])/, "").replace(/[;,]$/, "").trim();
  const src = s;
  let label: Line["label"] = null;
  let dashed = false;
  let color: number | null = null;
  // From the end: a label in quotes, a style, a colour, in any order.
  for (let more = true; more; ) {
    more = false;
    const q = /^(.*?)\s*(?:\b(?:label|title|name|text)\s*[=:]\s*)?["“]([^"“”]*)["”]$/s.exec(s);
    if (q && label === null && (q[1] || !label)) {
      label = pieces(q[2]!);
      s = q[1]!.trim();
      more = true;
      continue;
    }
    const w = /^(.*[^\s,])[\s,]+(?:(?:style|line|color|colour|fill|width|opacity|stroke)\s*[=:]\s*["']?([\w#.]+)["']?|(dashed|dotted|dash|solid|filled|bold|blue|green|teal|orange|red|purple|violet|yellow|gold|pink|magenta|gray|grey|black))$/i.exec(s);
    if (w) {
      const v = (w[2] ?? w[3])!.toLowerCase();
      if (/^(dash|dot)/.test(v)) dashed = true;
      else if (Object.hasOwn(COLORS, v)) color = COLORS[v]!;
      s = w[1]!.trim();
      more = true;
    }
  }
  s = s.replace(/[;,]$/, "").trim();
  if (!s) return null;
  const common = { src, label, dashed, color };
  try {
    const { b, shown, when } = body(s);
    return { ...b, ...common, shown, when };
  } catch (e) {
    return { op: "bad", why: e instanceof ExprError ? e.message : "can't be read", ...common, shown: s, when: null };
  }
}

const read = new Map<string, Line[]>();
/** points (1, 2) "A" (3, 4) "B": a line for each. */
function eachPoint(line: string): string[] {
  const m = /^\s*points?\s+(.*)$/i.exec(line);
  const all = m ? [...m[1]!.matchAll(/\s*,?\s*([^"“”]+?)\s*(["“][^"“”]*["”])/g)] : [];
  return all.length > 1 && all.map((x) => x[0]).join("").length >= m![1]!.trimEnd().length ? all.map((x) => `point ${x[1]} ${x[2]}`) : [line];
}

/** The lines of a graph. Without `done`, the last one may still be growing and is left out. */
export function parsePlot(source: string, done = true): Line[] {
  const text = done ? source : source.slice(0, source.lastIndexOf("\n") + 1);
  const hit = read.get(text);
  if (hit) return hit;
  const lines = unescape(text.slice(0, 20_000)).split(/\n|;(?=[^"“”]*(?:["“][^"“”]*["”][^"“”]*)*(?:\n|$))/).flatMap(eachPoint).flatMap((l) => readLine(l) ?? []).slice(0, 80);
  if (read.size > 60) read.clear();
  read.set(text, lines);
  return lines;
}

/** A <graph> whose lines are equations was meant as a graph on a plane. */
export function looksLikePlot(source: string): boolean {
  const first = source.split("\n").map((l) => l.trim()).filter(Boolean)[0] ?? "";
  return /^(?:y|x|r|[a-z]\s*\(\s*[a-z]\s*\))\s*(?:=|<|>)[^=]/.test(first) && !/-->|\[|-\.->/.test(first);
}

// ---------------------------------------------------------------------------------------------------
// Names the lines define, for the whole widget

export type Definer = Extract<Line, { op: "def" | "const" | "named" | "drag" }>;
export function definedBy(lines: Line[]): Map<string, Definer> {
  const out = new Map<string, Definer>();
  for (const l of lines) {
    if ((l.op === "def" || l.op === "const" || l.op === "named" || l.op === "drag") && !out.has(l.name)) out.set(l.name, l);
    // polygon A(0, 0) B(4, 0) C(0, 3) names its corners
    else if ("spots" in l) for (const s of l.spots) if ("name" in s && s.name && !out.has(s.name)) out.set(s.name, { ...l, op: "named", name: s.name, at: s } as Definer);
  }
  // point (2, 1) "A" is called A too, unless something else is.
  for (const l of lines) {
    const label = l.op === "pair" && l.label?.length === 1 && typeof l.label[0] === "string" ? l.label[0] : "";
    if (l.op === "pair" && /^[A-Z]\w*$/.test(label) && !out.has(label)) out.set(label, { ...l, op: "named", name: label });
  }
  return out;
}

const pointValue = (p: Pt): Value => Object.assign(Object.create(null), { x: p[0], y: p[1] }) as Value;

/** The value of a name a line defines. `saved`: where the reader dragged the point. */
export function definedValue(l: Definer, scope: Scope, run: Run, saved: unknown): Value {
  if (l.op === "def") return mathFn(l.params, l.body, scope);
  if (l.op === "const") {
    // g = x^2 is a function too.
    const free = freeNames(l.body, scope, run);
    free.delete(l.name);
    return free.size === 1 && free.has("x") ? mathFn(["x"], l.body, scope) : valueOf(l.body, scope, run);
  }
  if (l.op === "named") return pointValue(spotAt(l.at, scope, run));
  return pointValue(dragPlace(l, scope, run, saved).at);
}

export function spotAt(s: Spot, scope: Scope, run: Run): Pt {
  if ("of" in s) {
    const p = asPoint(evaluate(s.of, scope, run));
    if (!p) throw new ExprError("not a point");
    return p;
  }
  const p: Pt = [valueOf(s.x, scope, run), valueOf(s.y, scope, run)];
  if (!Number.isFinite(p[0]) || !Number.isFinite(p[1])) throw new ExprError("not a place");
  return p;
}

type Drag = Extract<Line, { op: "drag" }>;
/** Keeps a point on its curve: the nearest place on it to (x, y). Undefined: it moves freely. */
export function trackOf(l: Drag, scope: Scope, run: Run): ((x: number, y: number, view?: { dx: number; dy: number }) => Pt) | undefined {
  if (!l.on) return undefined;
  const on = l.on;
  const isY = "l" in on && on.l.t === "id" && on.l.name === "y" && !freeNames(on.r, scope, run).has("y");
  if ("f" in on || isY) {
    const f = funcOf("f" in on ? on.f : on.r, scope, run);
    return (x) => [x, f(x)];
  }
  const F = compile({ t: "bin", op: "-", a: on.l, b: on.r }, ["x", "y"], scope, run);
  return (x, y, view = { dx: 1, dy: 1 }) => {
    // Down the slope of F to where it's zero, in steps that look straight on the screen.
    let [p, q] = [x, y];
    for (let i = 0; i < 60; i++) {
      const v = F(p, q);
      const [h, k] = [view.dx * 1e-4, view.dy * 1e-4];
      const [gx, gy] = [((F(p + h, q) - F(p - h, q)) / (2 * h)) * view.dx, ((F(p, q + k) - F(p, q - k)) / (2 * k)) * view.dy];
      const g = gx * gx + gy * gy;
      if (!Number.isFinite(v) || !(g > 0)) return Number.isFinite(v) && Math.abs(v) < 1e-9 ? [p, q] : [p + view.dx * 0.01, q];
      p -= (v * gx * view.dx) / g;
      q -= (v * gy * view.dy) / g;
      if (Math.abs(v) < 1e-13) break;
    }
    return [p, q];
  };
}

/** Where a draggable point is now, and where it started. */
export function dragPlace(l: Drag, scope: Scope, run: Run, saved: unknown): { at: Pt; first: Pt; moved: boolean } {
  const track = trackOf(l, scope, run);
  const first0 = spotAt(l.at, scope, run);
  const keep = (p: Pt): Pt => {
    const q = track ? track(p[0], p[1]) : p;
    return Number.isFinite(q[0]) && Number.isFinite(q[1]) ? q : p;
  };
  const first = keep(first0);
  const p = Array.isArray(saved) && saved.length === 2 && saved.every((v) => typeof v === "number" && Number.isFinite(v)) ? (saved as unknown as Pt) : null;
  return p ? { at: keep([p[0], p[1]]), first, moved: Math.hypot(p[0] - first[0], p[1] - first[1]) > 1e-9 } : { at: first, first, moved: false };
}

/** A function named or written out, of x. */
function funcOf(n: Node, scope: Scope, run: Run): ReturnType<typeof compile> {
  if (n.t === "id" && scope.get(n.name, run) instanceof Fn) return compile({ t: "call", f: n, args: [{ spread: false, v: { t: "id", name: "x" } }], opt: false }, ["x"], scope, run);
  return compile(n, ["x"], scope, run);
}

// ---------------------------------------------------------------------------------------------------
// Shapes

export type Ink = number | "ink" | "muted";
interface Base {
  /** Its line's place, for a stable key. */
  id: string;
  ink: Ink;
  dashed: boolean;
  label: string | null;
  /** What the legend says: the formula as written, or words. */
  legend: { formula: string } | { text: string } | null;
}
export type Shape = Base &
  (
    | { k: "fn"; axis: "y" | "x"; f: F1; stepped: boolean; trig: boolean; within: [number, number] | null }
    | { k: "param"; p: (t: number) => Pt; from: number; to: number; closed: boolean }
    | { k: "implicit"; F: F2 }
    | { k: "region"; side: "above" | "below" | "left" | "right"; f: F1; strict: boolean }
    | { k: "zone"; F: F2; strict: boolean; /** Where all the inequalities hold. */ all?: boolean }
    | { k: "area"; f: F1; g: F1 | null; from: number; to: number; value: number }
    | { k: "point"; at: Pt; drag: { name: string; line: Drag } | null; quiet?: boolean }
    | { k: "points"; list: Pt[] }
    | { k: "line"; a: Pt; b: Pt; ends: "none" | "one" | "both"; arrow: boolean }
    | { k: "polygon"; pts: Pt[] }
    | { k: "circle"; c: Pt; r: number }
    | { k: "angle"; a: Pt; o: Pt; b: Pt; value: number }
    | { k: "field"; v: (x: number, y: number) => Pt }
    | { k: "text"; at: Pt }
  );
export type ShapeOf<K extends Shape["k"]> = Extract<Shape, { k: K }>;

export interface Plot {
  shapes: Shape[];
  /** Lines that couldn't be drawn. */
  errors: Array<{ src: string; why: string }>;
}

/** The bounds a condition sets for a variable: "0 <= x <= 3" → [0, 3]. */
function boundsOf(c: Node | null, v: string, scope: Scope, run: Run): [number, number] {
  if (!c) return [-Infinity, Infinity];
  if (c.t === "log" && c.op === "&&") {
    const [a, b] = [boundsOf(c.a, v, scope, run), boundsOf(c.b, v, scope, run)];
    return [Math.max(a[0], b[0]), Math.min(a[1], b[1])];
  }
  if (c.t === "bin" && /^[<>]=?$/.test(c.op)) {
    const is = (n: Node) => n.t === "id" && n.name === v;
    const [mine, other] = is(c.a) ? [true, c.b] : is(c.b) ? [false, c.a] : [null, null];
    if (other) {
      const k = valueOf(other, scope, run);
      return (c.op[0] === "<") === mine ? [-Infinity, k] : [k, Infinity];
    }
  }
  return [-Infinity, Infinity];
}

/** A condition as a function that's at least zero where it holds. */
function signed(c: Node, vars: string[], scope: Scope, run: Run): { F: F2; strict: boolean } {
  if (c.t === "log" && (c.op === "&&" || c.op === "||")) {
    const [a, b] = [signed(c.a, vars, scope, run), signed(c.b, vars, scope, run)];
    const [f, g] = [a.F, b.F];
    return { F: c.op === "&&" ? (x, y) => Math.min(f(x, y), g(x, y)) : (x, y) => Math.max(f(x, y), g(x, y)), strict: a.strict && b.strict };
  }
  if (c.t === "bin" && /^[<>]=?$/.test(c.op)) {
    const [l, r] = c.op[0] === ">" ? [c.a, c.b] : [c.b, c.a];
    return { F: compile({ t: "bin", op: "-", a: l, b: r }, vars, scope, run) as F2, strict: c.op.length === 1 };
  }
  throw new ExprError("not an inequality");
}

const both = (a: Node | null, b: Node): Node => (a ? { t: "log", op: "&&", a, b } : b);
const isId = (n: Node, name: string) => n.t === "id" && n.name === name;
/** One name for a hidden scope: x and y stand for the plane, whatever a slider is called. */
const without = (scope: Scope, names: string[]): Scope => ({ get: (k, run) => (names.includes(k) ? NONE : scope.get(k, run)) });
const at = (p: Pt) => `(${short(p[0], 3)}, ${short(p[1], 3)})`;

/** Works out what to draw for the current values. */
export function resolvePlot(lines: Line[], scope0: Scope, savedOf: (name: string) => unknown = () => undefined, near: { x0: number; x1: number } | null = null, run = new Run(3_000_000)): Plot {
  const shapes: Shape[] = [];
  const errors: Plot["errors"] = [];
  const scope = without(scope0, ["x", "y"]);
  let next = 0;
  /** Curves so far, for "y", roots and intersections, and for giving an area its curve's colour. */
  interface Curve { name: string | null; node: string; f: F1 | null; F: F2 | null; ink: Ink; trig: boolean }
  const curves: Curve[] = [];
  const later: Array<() => void> = [];
  const text = (l: Line, run: Run): string | null =>
    l.label && plainLabel(l.label.map((p) => {
      if (typeof p === "string") return p;
      try {
        const v = evaluate(p, scope0, run);
        return typeof v === "number" ? short(v) : toText(v, run);
      } catch {
        return "";
      }
    }).join(""));
  const [lo, hi] = near ? [near.x0, near.x1] : [-10, 10];

  const add = (l: Line, i: number, run: Run) => {
    const id = String(i);
    const label = text(l, run);
    const color = (): Ink => l.color ?? next++ % 6;
    const base = (ink: Ink, legend: Base["legend"] = null, own = label): Base => ({ id, ink, dashed: l.dashed, label: own, legend });
    const formula = (): Base["legend"] => (label ? { text: label } : { formula: l.shown });
    const spot = (s: Spot) => spotAt(s, scope, run);
    const func = (n: Node): { f: F1; ink: Ink | null; trig: boolean } => {
      if (isId(n, "y")) {
        const c = curves.findLast((x) => x.f);
        if (!c) throw new ExprError("no curve y = … to use");
        return { f: c.f!, ink: c.ink, trig: c.trig };
      }
      const f = funcOf(n, scope, run);
      const known = curves.find((c) => (n.t === "id" && c.name === n.name) || c.node === JSON.stringify(n));
      return { f: known?.f ?? f, ink: known?.ink ?? null, trig: f.trig };
    };
    const curve = (axis: "y" | "x", body: Node, name: string | null, param = axis === "y" ? "x" : "y", ink: Ink = color(), extra: Partial<Base> = {}) => {
      const f0 = compile(body, [param], without(scope, [param]), run);
      const c = l.when ? compile(l.when, [axis === "y" ? "x" : "y"], without(scope, [param]), run) : null;
      const f: F1 = c ? (u) => (c(u) ? f0(u) : NaN) : f0;
      const b = boundsOf(l.when, axis === "y" ? "x" : "y", scope, run);
      shapes.push({ ...base(ink, formula()), ...extra, k: "fn", axis, f, stepped: f0.stepped || !!c, trig: f0.trig, within: l.when ? b : null });
      curves.push({ name, node: JSON.stringify(body), f: axis === "y" ? f : null, F: axis === "y" ? (x, y) => y - f(x) : (x, y) => x - f(y), ink, trig: f0.trig });
    };
    const param = (p: (t: number) => Pt, from: number, to: number, ink: Ink, legend: Base["legend"]) => {
      const [a, b] = [p(from), p(to)];
      shapes.push({ ...base(ink, legend), k: "param", p, from, to, closed: Math.hypot(a[0] - b[0], a[1] - b[1]) < 1e-9 * (1 + Math.hypot(...a)) });
    };
    const needs = (n: Node, ok: string[]) => {
      const bad = [...freeNames(n, scope, run)].find((x) => !ok.includes(x));
      if (bad) throw new ExprError(`unknown name "${bad}"`);
    };

    switch (l.op) {
      case "bad": throw new ExprError(l.why);
      case "def":
        if (l.params.length === 1) {
          // r(theta) = … and x(t) = … are drawn for what they are only where that's clear.
          if (l.params[0] === "theta") return polar(l.body);
          return curve("y", l.body, l.name, l.params[0]!);
        }
        return;
      case "const": {
        const v = scope.get(l.name, run);
        // Only a number: nothing to draw.
        if (v instanceof Fn) curve("y", l.body, l.name);
        return;
      }
      case "eq": {
        const free = new Set([...freeNames(l.l, scope, run), ...freeNames(l.r, scope, run)]);
        const ink = l.asymptote ? "muted" : undefined;
        const extra: Partial<Base> = l.asymptote ? { dashed: true, legend: label ? { text: label } : null } : {};
        if ((isId(l.l, "r") || isId(l.l, "theta")) && scope.get("r", run) === NONE && !free.has("x") && !free.has("y")) return isId(l.l, "r") ? polar(l.r) : ray(l.r);
        if (isId(l.l, "y") && !freeNames(l.r, scope, run).has("y")) { needs(l.r, ["x"]); return curve("y", l.r, null, "x", ink, extra); }
        if (isId(l.l, "x") && !freeNames(l.r, scope, run).has("x")) { needs(l.r, ["y"]); return curve("x", l.r, null, "y", ink, extra); }
        if (isId(l.r, "y") && !freeNames(l.l, scope, run).has("y")) { needs(l.l, ["x"]); return curve("y", l.l, null, "x", ink, extra); }
        for (const n of [l.l, l.r]) needs(n, ["x", "y"]);
        if (!free.has("x") && !free.has("y")) throw new ExprError("nothing to draw: no x or y");
        const F0 = compile({ t: "bin", op: "-", a: l.l, b: l.r }, ["x", "y"], scope, run);
        const c = l.when ? compile(l.when, ["x", "y"], scope, run) : null;
        const F: F2 = c ? (x, y) => (c(x, y) ? F0(x, y) : NaN) : (F0 as F2);
        const own = ink ?? color();
        shapes.push({ ...base(own, formula()), ...extra, k: "implicit", F });
        curves.push({ name: null, node: "", f: null, F, ink: own, trig: false });
        return;
      }
      case "ineq": {
        const c = both(l.when, l.cond);
        needs(c, ["x", "y"]);
        const ink = color();
        if (c.t === "bin" && /^[<>]=?$/.test(c.op)) {
          const strict = c.op.length === 1;
          for (const v of ["y", "x"] as const) {
            const other = v === "y" ? "x" : "y";
            const [mine, rest] = isId(c.a, v) ? [true, c.b] : isId(c.b, v) ? [false, c.a] : [null, null];
            if (!rest || freeNames(rest, scope, run).has(v)) continue;
            const more = (c.op[0] === ">") === mine;
            const f = compile(rest, [other], scope, run);
            shapes.push({ ...base(ink, formula()), k: "region", side: v === "y" ? (more ? "above" : "below") : more ? "right" : "left", f, strict });
            curves.push({ name: null, node: JSON.stringify(rest), f: v === "y" ? f : null, F: v === "y" ? (x, y) => y - f(x) : (x, y) => x - f(y), ink, trig: f.trig });
            return;
          }
        }
        const s = signed(c, ["x", "y"], scope, run);
        shapes.push({ ...base(ink, formula()), k: "zone", ...s });
        curves.push({ name: null, node: "", f: null, F: s.F, ink, trig: false });
        return;
      }
      case "pair": {
        if ("of" in l.at) {
          shapes.push({ ...base("ink"), k: "point", at: spot(l.at), drag: null });
          return;
        }
        const free = new Set([...freeNames(l.at.x, scope, run), ...freeNames(l.at.y, scope, run)]);
        const whenFree = l.when ? [...freeNames(l.when, scope0, run)] : [];
        // With "for 0 <= t <= 5" the variable is what's between, even if a slider has that name.
        const v = free.size === 1 ? [...free][0]! : free.size === 0 && l.when ? whenVar(l.when) ?? whenFree[0] : undefined;
        if (free.size > 1) throw new ExprError(`unknown name "${[...free][1]}"`);
        if (v) {
          const inner = without(scope, [v]);
          const [fx, fy] = [compile(l.at.x, [v], inner, run), compile(l.at.y, [v], inner, run)];
          const b = boundsOf(l.when, v, inner, run);
          const ink = color();
          return param((t) => [fx(t), fy(t)], Number.isFinite(b[0]) ? b[0] : 0, Number.isFinite(b[1]) ? b[1] : 2 * Math.PI, ink, label ? { text: label } : { formula: l.shown });
        }
        const p = spot(l.at);
        shapes.push({ ...base(l.color ?? "ink", null, label ?? at(p)), k: "point", at: p, drag: null });
        return;
      }
      case "named":
        shapes.push({ ...base(l.color ?? "ink", null, label ?? l.name), k: "point", at: spot({ of: { t: "id", name: l.name } }), drag: null });
        return;
      case "drag": {
        const { at: p } = dragPlace(l, scope, run, savedOf(l.name));
        shapes.push({ ...base(l.color ?? "ink", null, label ?? l.name), k: "point", at: p, drag: { name: l.name, line: l } });
        return;
      }
      case "points": {
        let list: Pt[];
        if (l.list) {
          const v = evaluate(l.list, scope0, run);
          if (!Array.isArray(v)) throw new ExprError("not a list of points");
          list = v.slice(0, 2000).flatMap((x, k): Pt[] => {
            const p = asPoint(x) ?? (typeof x === "number" ? ([k + 1, x] as Pt) : null);
            return p ? [p] : [];
          });
        } else list = l.spots.map(spot);
        if (!list.length) throw new ExprError("no points");
        shapes.push({ ...base(color(), label ? { text: label } : null, null), k: "points", list });
        return;
      }
      case "trend": {
        const p = shapes.findLast((s): s is ShapeOf<"points"> => s.k === "points");
        const t = p && trendOf(p.list);
        if (!t) throw new ExprError("no points for a trend line");
        const sign = t.from < 0 ? "−" : "+";
        shapes.push({ ...base(color(), { text: `${label ?? "Trend"}: y = ${short(t.slope, 3)}x ${sign} ${short(Math.abs(t.from), 3)}, r² = ${short(t.r2, 2)}` }, null), k: "fn", axis: "y", f: (x) => t.from + t.slope * x, stepped: false, trig: false, within: null });
        return;
      }
      case "segment": case "line": case "ray": case "vector": {
        const p = l.spots.map(spot);
        const [a, b] = p.length === 1 ? ([[0, 0], p[0]!] as [Pt, Pt]) : [p[0]!, p[1]!];
        const ink = l.color ?? (l.op === "vector" || l.op === "line" ? next++ % 6 : "ink");
        shapes.push({ ...base(ink), k: "line", a, b, ends: l.op === "line" ? "both" : l.op === "ray" ? "one" : "none", arrow: l.op === "vector" });
        corners(l.spots);
        return;
      }
      case "polygon": case "rectangle": {
        let p = l.spots.map(spot);
        if (l.op === "rectangle" && p.length === 2) p = [p[0]!, [p[1]![0], p[0]![1]], p[1]!, [p[0]![0], p[1]![1]]];
        shapes.push({ ...base(color()), k: "polygon", pts: p });
        corners(l.spots);
        return;
      }
      case "circle": {
        const c = spot(l.center);
        const r = "t" in l.r ? valueOf(l.r, scope, run) : Math.hypot(...(spot(l.r).map((v, k) => v - c[k]!) as Pt));
        if (!(r > 0) || !Number.isFinite(r)) throw new ExprError("a circle needs a radius above 0");
        const ink = color();
        shapes.push({ ...base(ink), k: "circle", c, r });
        curves.push({ name: null, node: "", f: null, F: (x, y) => (x - c[0]) ** 2 + (y - c[1]) ** 2 - r * r, ink, trig: false });
        return;
      }
      case "ellipse": {
        const c = spot(l.center);
        const [a, b] = [valueOf(l.a, scope, run), valueOf(l.b, scope, run)];
        const ink = color();
        param((t) => [c[0] + a * Math.cos(t), c[1] + b * Math.sin(t)], 0, 2 * Math.PI, ink, label ? { text: label } : null);
        curves.push({ name: null, node: "", f: null, F: (x, y) => ((x - c[0]) / a) ** 2 + ((y - c[1]) / b) ** 2 - 1, ink, trig: false });
        return;
      }
      case "arc": {
        const c = spot(l.center);
        const [r, from, to] = [l.r, l.from, l.to].map((n) => valueOf(n, scope, run)) as [number, number, number];
        shapes.push({ ...base(l.color ?? "ink"), k: "param", p: (t) => [c[0] + r * Math.cos(t), c[1] + r * Math.sin(t)], from, to, closed: false });
        return;
      }
      case "angle": {
        const [a, o, b] = l.spots.map(spot) as [Pt, Pt, Pt];
        const v = Math.abs(Math.atan2((a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]), (a[0] - o[0]) * (b[0] - o[0]) + (a[1] - o[1]) * (b[1] - o[1]))) * (180 / Math.PI);
        if (!Number.isFinite(v) || Math.hypot(a[0] - o[0], a[1] - o[1]) === 0 || Math.hypot(b[0] - o[0], b[1] - o[1]) === 0) throw new ExprError("not an angle");
        const right = Math.abs(v - 90) < 0.005;
        shapes.push({ ...base(l.color ?? "ink", null, label ?? (right ? null : `${short(v, 3)}°`)), k: "angle", a, o, b, value: v });
        return;
      }
      case "tangent": {
        const { f, trig } = func(l.f);
        const p = asPoint(l.at.t === "id" ? scope.get(l.at.name, run) as Value : null);
        const x = p ? p[0] : valueOf(l.at, scope, run);
        const m = slopeAt(f, x);
        const y = f(x);
        const where = `${label ?? "Tangent"} at x = ${short(x)}`;
        const ink = color();
        if (Number.isNaN(m)) shapes.push({ ...base(ink, { text: `No tangent at x = ${short(x)}` }, null), k: "points", list: [] });
        else if (!Number.isFinite(m)) shapes.push({ ...base(ink, { text: `${where}: vertical` }, null), k: "fn", axis: "x", f: () => x, stepped: false, trig: false, within: null });
        else shapes.push({ ...base(ink, { text: `${where}: slope ${short(tidy(m))}` }, null), k: "fn", axis: "y", f: (u) => y + m * (u - x), stepped: false, trig: trig, within: null });
        if (Number.isFinite(y) && !Number.isNaN(m)) {
          later.push(() => {
            // Where it touches, unless a point is there already.
            if (!shapes.some((s) => s.k === "point" && Math.hypot(s.at[0] - x, s.at[1] - y) < 1e-6 * (1 + Math.abs(x) + Math.abs(y)))) shapes.push({ ...base(ink, null, null), id: `${id}t`, dashed: false, k: "point", at: [x, y], drag: null, quiet: true });
          });
        }
        return;
      }
      case "area": {
        const [a, b] = [valueOf(l.from, scope, run), valueOf(l.to, scope, run)];
        const F = func(l.fs[0]!);
        const G = l.fs[1] ? func(l.fs[1]) : null;
        const f = F.f;
        const g = G ? G.f : null;
        const [p, q] = [Math.min(a, b), Math.max(a, b)];
        const plain = integral(g ? (x) => f(x) - g(x) : f, a, b);
        const size = integral(g ? (x) => Math.abs(f(x) - g(x)) : (x) => Math.abs(f(x)), p, q);
        const from = `from ${short(a)} to ${short(b)}`;
        const sum = (v: number) => (Number.isNaN(v) ? "not defined" : short(tidy(v)));
        const same = Math.abs(plain - size) <= 1e-9 * Math.max(1, size);
        const words = g || same || Number.isNaN(size) ? `${label ?? `Area ${from}`}: ${sum(size)}` : `${label ?? `Integral ${from}`}: ${sum(plain)} (area ${sum(size)})`;
        shapes.push({ ...base(l.color ?? F.ink ?? next++ % 6, { text: words }, null), k: "area", f, g, from: p, to: q, value: g ? size : plain });
        return;
      }
      case "roots": case "extrema":
        // After all curves are known, whatever the order of the lines.
        later.push(() => {
          const from = l.f ? [func(l.f)] : curves.filter((c) => c.f).map((c) => ({ f: c.f!, ink: c.ink }));
          if (!from.length) throw new ExprError("no curve to look at");
          from.forEach((c, k) => {
            const list: Pt[] = l.op === "roots" ? roots(c.f, lo, hi).map((x) => [x, 0]) : extrema(c.f, lo, hi).map((e) => [e.x, e.y]);
            list.slice(0, 20).forEach((p, j) => shapes.push({ ...base(c.ink ?? "ink", null, label ? `${label} ${at(p)}` : at(p)), id: `${id}.${k}.${j}`, k: "point", at: p, drag: null }));
          });
        });
        return;
      case "intersections":
        later.push(() => {
          const list = l.fs.length ? l.fs.map((n) => { const c = func(n); return { F: ((x, y) => y - c.f(x)) as F2, f: c.f as F1 | null }; }) : curves.flatMap((c) => (c.F ? [{ F: c.F, f: c.f }] : []));
          if (list.length < 2) throw new ExprError("needs two curves");
          const found: Pt[] = [];
          for (let a = 0; a < Math.min(6, list.length); a++) for (let b = a + 1; b < Math.min(6, list.length); b++) found.push(...crossings(list[a]!, list[b]!, lo, hi));
          const seen: Pt[] = [];
          for (const p of found) if (!seen.some((q) => Math.hypot(p[0] - q[0], p[1] - q[1]) < 1e-6 * (hi - lo))) seen.push(p);
          seen.slice(0, 20).forEach((p, j) => shapes.push({ ...base("ink", null, label ? `${label} ${at(p)}` : at(p)), id: `${id}.${j}`, k: "point", at: p, drag: null }));
        });
        return;
      case "field": {
        if ("of" in l.at) throw new ExprError("needs two formulas, field (y, -x)");
        needs(l.at.x, ["x", "y"]);
        needs(l.at.y, ["x", "y"]);
        const [u, v] = [compile(l.at.x, ["x", "y"], scope, run), compile(l.at.y, ["x", "y"], scope, run)];
        shapes.push({ ...base(color(), formula(), null), k: "field", v: (x, y) => [u(x, y), v(x, y)] });
        return;
      }
      case "text":
        shapes.push({ ...base("ink"), k: "text", at: spot(l.at) });
        return;
    }

    function polar(n: Node) {
      const v = freeNames(n, scope, run).has("t") ? "t" : "theta";
      needs(n, [v]);
      const f = compile(n, [v], without(scope, [v]), run);
      const b = boundsOf(l.when, v, scope, run);
      const from = Number.isFinite(b[0]) ? b[0] : 0;
      // Round until it closes: r = cos(θ/2) needs two turns.
      const same = (k: number) => [0.3, 1.1, 2.3, 4.9].every((t) => {
        const [p, q] = [f(from + t), f(from + t + 2 * Math.PI * k)];
        return (Number.isNaN(p) && Number.isNaN(q)) || Math.abs(p - q) < 1e-9 * (1 + Math.abs(p));
      });
      const turns = [1, 2, 3, 4, 5, 6, 8, 10, 12].find(same) ?? 2;
      const to = Number.isFinite(b[1]) ? b[1] : from + 2 * Math.PI * turns;
      param((t) => { const r = f(t); return [r * Math.cos(t), r * Math.sin(t)]; }, from, to, color(), label ? { text: label } : { formula: l.shown });
    }
    function ray(n: Node) {
      const a = valueOf(n, scope, run);
      shapes.push({ ...base(color(), formula(), null), k: "line", a: [0, 0], b: [Math.cos(a), Math.sin(a)], ends: "one", arrow: false });
    }
    /** Points named inside a figure's line get their dot and name. */
    function corners(list: Spot[]) {
      list.forEach((s, k) => {
        if ("name" in s && s.name) shapes.push({ ...base("ink", null, s.name), id: `${id}c${k}`, dashed: false, k: "point", at: spot(s), drag: null });
      });
    }
  };

  const attempt = (src: string, f: () => void) => {
    try {
      f();
    } catch (e) {
      if (!(e instanceof ExprError)) throw e;
      errors.push({ src, why: e.message });
    }
  };
  lines.forEach((l, i) => {
    attempt(l.src, () => add(l, i, run));
    for (const f of later.splice(0)) deferred.push([l.src, f]);
  });
  for (const [src, f] of deferred.splice(0)) attempt(src, f);
  // Several inequalities: where they all hold is the answer, so it stands out.
  const parts = shapes.flatMap((s): F2[] => {
    if (s.k === "zone") return [s.F];
    if (s.k !== "region") return [];
    const f = s.f;
    return [s.side === "above" ? (x, y) => y - f(x) : s.side === "below" ? (x, y) => f(x) - y : s.side === "right" ? (x, y) => x - f(y) : (x, y) => f(y) - x];
  });
  if (parts.length > 1) {
    const F: F2 = (x, y) => { let m = Infinity; for (const p of parts) m = Math.min(m, p(x, y)); return m; };
    let some = false;
    for (let i = 0; i <= 80 && !some; i++) for (let j = 0; j <= 80 && !some; j++) some = F(lo + ((hi - lo) * i) / 80, lo + ((hi - lo) * j) / 80) > 0;
    if (some) shapes.push({ id: "all", ink: "ink", dashed: false, label: null, legend: { text: "All hold" }, k: "zone", F, strict: false, all: true });
  }
  return { shapes, errors };
}
const deferred: Array<[string, () => void]> = [];

/** The variable in the middle of "0 <= t <= 5", or beside a bound. */
function whenVar(c: Node): string | null {
  if (c.t === "log") return whenVar(c.a) ?? whenVar(c.b);
  if (c.t !== "bin") return null;
  if (c.a.t === "id" && !/^(pi|e)$/.test(c.a.name)) return c.a.name;
  return c.b.t === "id" && !/^(pi|e)$/.test(c.b.name) ? c.b.name : null;
}

/** Where two curves meet, for x (and y) in the window. */
function crossings(a: { F: F2; f: F1 | null }, b: { F: F2; f: F1 | null }, lo: number, hi: number): Pt[] {
  if (a.f && b.f) {
    const [f, g] = [a.f, b.f];
    return roots((x) => f(x) - g(x), lo, hi).map((x) => [x, tidy(f(x))]);
  }
  // Along the lines of one, where the other changes sign; then exactly.
  const n = 140;
  const d = (hi - lo) / n;
  const out: Pt[] = [];
  for (const run of contour(a.F, { x0: lo, y0: lo, dx: d, dy: d, nx: n, ny: n })) {
    for (let i = 0; i < run.length; i++) {
      const p = run[i]!;
      const v = b.F(p[0], p[1]);
      const q = run[i + 1];
      const w = q ? b.F(q[0], q[1]) : NaN;
      const prev = i ? Math.abs(b.F(run[i - 1]![0], run[i - 1]![1])) : Infinity;
      // Touching without crossing: where it comes closest.
      const touch = Math.abs(v) <= prev && Math.abs(v) <= Math.abs(w);
      if (!(v > 0 !== w > 0 && Number.isFinite(w)) && !touch) continue;
      const m = meet(a.F, b.F, p[0], p[1], d, d);
      if (!m) continue;
      const zero = (q: Pt, tol: number) => Math.abs(a.F(q[0], q[1])) < tol && Math.abs(b.F(q[0], q[1])) < tol;
      // Touching is only found to a few digits: the round numbers there, if they fit as well.
      const round: Pt = [Number(m[0].toFixed(4)) + 0, Number(m[1].toFixed(4)) + 0];
      if (zero(round, 1e-12)) out.push(round);
      else if (zero(m, 1e-9)) out.push([tidy(m[0], hi - lo), tidy(m[1], hi - lo)]);
    }
  }
  return out;
}

// ---------------------------------------------------------------------------------------------------
// What part of the plane to show

export interface View {
  x0: number;
  x1: number;
  y0: number;
  y1: number;
}

/** Figures keep their proportions: a circle is round. */
export const wantsEqual = (shapes: Shape[]) => shapes.some((s) => s.k === "circle" || s.k === "polygon" || s.k === "angle" || (s.k === "param" && s.closed));
const mayBeEqual = (shapes: Shape[]) => shapes.some((s) => s.k === "param" || s.k === "implicit" || (s.k === "line" && s.arrow));

const spanOf = (vs: number[]): [number, number] | null => {
  const ok = vs.filter(Number.isFinite);
  return ok.length ? [Math.min(...ok), Math.max(...ok)] : null;
};

/** The ranges as given, and what isn't given chosen so that everything of interest is in sight. */
export function chooseView(shapes: Shape[], given: { x?: [number, number]; y?: [number, number] }, tight = false): View {
  const xs: number[] = [];
  const ys: number[] = [];
  const box = (p: Pt) => {
    xs.push(p[0]);
    ys.push(p[1]);
  };
  const fns = shapes.filter((s): s is ShapeOf<"fn"> => s.k === "fn" && !(s.legend && "text" in s.legend && /^(Tangent|Trend)/.test(s.legend.text)));
  for (const s of shapes) {
    if (s.k === "point" || s.k === "text") box(s.at);
    else if (s.k === "points") s.list.forEach(box);
    else if (s.k === "line") [s.a, s.b].forEach(box);
    else if (s.k === "polygon") s.pts.forEach(box);
    else if (s.k === "circle") box([s.c[0] - s.r, s.c[1] - s.r]), box([s.c[0] + s.r, s.c[1] + s.r]);
    else if (s.k === "param") for (let i = 0; i <= 200; i++) box(s.p(s.from + ((s.to - s.from) * i) / 200));
    else if (s.k === "area") xs.push(s.from, s.to);
    else if (s.k === "angle") [s.a, s.o, s.b].forEach(box);
    else if (s.k === "fn" && s.within) (s.axis === "y" ? xs : ys).push(...s.within.filter(Number.isFinite));
  }
  // Closed curves given by an equation: how far they reach.
  let open = false;
  for (const s of shapes) {
    if (s.k !== "implicit" && s.k !== "zone") continue;
    for (const R of [10, 100]) {
      const g = { x0: -R, y0: -R, dx: R / 40, dy: R / 40, nx: 80, ny: 80 };
      const pts = contour(s.F, g).flat();
      const b = [spanOf(pts.map((p) => p[0])), spanOf(pts.map((p) => p[1]))] as const;
      if (!b[0] || !b[1]) continue;
      if (Math.max(Math.abs(b[0][0]), Math.abs(b[0][1]), Math.abs(b[1][0]), Math.abs(b[1][1])) > R * 0.99) {
        open = true;
        continue;
      }
      box([b[0][0], b[1][0]]);
      box([b[0][1], b[1][1]]);
      open = false;
      break;
    }
  }
  let x = given.x;
  if (!x) {
    const [has] = [spanOf(xs)];
    const turns: number[] = [];
    let trig = false;
    let bell: [number, number] | null = null;
    for (const s of fns) {
      if (s.axis !== "y") continue;
      trig ||= s.trig;
      const from = has ? Math.min(-10, has[0] * 1.5) : -10;
      const to = has ? Math.max(10, has[1] * 1.5) : 10;
      turns.push(...roots(s.f, from, to, 500), ...extrema(s.f, from, to, 500).map((e) => e.x));
      // A hill far from zero (a bell curve around 100): where most of it is.
      const wide = [1, 10, 100, 1000, 1e4].map((k) => 10 * k).find((R) => { const e = extrema(s.f, -R, R, 2000).filter((q) => q.max); return e.length === 1 && Math.abs(s.f(R)) < e[0]!.y * 0.01 && Math.abs(s.f(-R)) < e[0]!.y * 0.01 && e[0]!.y > 0; });
      if (wide) {
        const top = extrema(s.f, -wide, wide, 2000).find((q) => q.max)!;
        let w = wide;
        while (w > 1e-9 && s.f(top.x + w) < top.y * 5e-4 && s.f(top.x - w) < top.y * 5e-4) w /= 1.05;
        bell = [top.x - w, top.x + w];
      }
    }
    const t = turns.length && turns.length < 12 ? spanOf(turns) : null;
    if (bell) x = [Math.min(bell[0], has?.[0] ?? Infinity), Math.max(bell[1], has?.[1] ?? -Infinity)];
    else if (trig && !has) x = [-2 * Math.PI, 2 * Math.PI];
    else {
      const all = spanOf([...(has ?? []), ...(t ?? [])]);
      if (!all) x = open || !shapes.length || fns.length ? [-5, 5] : [-10, 10];
      else {
        const within = fns.length > 0 && fns.every((f) => f.within && f.within.every(Number.isFinite));
        const pad = Math.max((all[1] - all[0]) * (fns.length && !within ? 0.35 : tight ? 0.2 : 0.1), all[1] === all[0] ? 3 : 0, fns.length && !within ? 1.5 : 0);
        x = [all[0] - pad, all[1] + pad];
        // What starts at zero stays there (time, distance).
        if (all[0] >= 0 && shapes.every((s) => s.k !== "fn" || (s.within && s.within[0] >= 0) || (s.legend && "text" in s.legend)) && all[1] > 0 && !tight) x[0] = Math.min(0, x[0]) < -0.3 * all[1] ? x[0] : -0.04 * all[1];
      }
    }
  }
  let y = given.y;
  if (!y) {
    const vs = [...ys];
    for (const s of shapes) {
      if (s.k !== "fn" && s.k !== "region" && s.k !== "area") continue;
      if (s.k === "fn" && s.axis === "x") {
        vs.push(-(x[1] - x[0]) / 3, (x[1] - x[0]) / 3);
        continue;
      }
      if (s.k === "region" && (s.side === "left" || s.side === "right")) continue;
      // Most of the curve, without the parts that shoot up at a pole or far out.
      const [from, to] = s.k === "area" ? [s.from, s.to] : x;
      const all = Array.from({ length: 401 }, (_, i) => s.f(from + ((to - from) * (i + 0.37)) / 401.7)).filter(Number.isFinite).sort((p, q) => p - q);
      if (!all.length) continue;
      const pick = (q: number) => all[Math.min(all.length - 1, Math.max(0, Math.round(q * (all.length - 1))))]!;
      const [lo, hi] = [all[0]!, all.at(-1)!];
      const [q0, q1] = [pick(0.12), pick(0.88)];
      const mid = Math.max(q1 - q0, 1e-9);
      vs.push(Math.max(lo, q0 - mid * 1.1), Math.min(hi, q1 + mid * 1.1));
    }
    const has = spanOf(vs);
    if (!has) y = open || !shapes.length ? [-5, 5] : [-(x[1] - x[0]) / 3, (x[1] - x[0]) / 3];
    else {
      let [lo, hi] = has;
      if (!tight) {
        // Zero is worth seeing when it's not far.
        if (lo > 0 && lo < (hi - lo) * 0.8) lo = 0;
        if (hi < 0 && -hi < (hi - lo) * 0.8) hi = 0;
      }
      const pad = hi === lo ? Math.max(1, Math.abs(hi) * 0.3) : (hi - lo) * (tight ? 0.15 : 0.12);
      y = [lo === 0 && !tight ? -pad * 0.6 : lo - pad, hi + pad];
    }
  }
  return { x0: x[0], x1: x[1], y0: y[0], y1: y[1] };
}

/** Whether the figure's proportions are kept, given what's to be shown. */
export function keepsShape(shapes: Shape[], v: View, asked: boolean | undefined): boolean {
  if (asked !== undefined) return asked;
  if (wantsEqual(shapes)) return true;
  const q = (v.x1 - v.x0) / (v.y1 - v.y0);
  return mayBeEqual(shapes) && q < 3.2 && q > 0.4;
}

/** The view at the size of the drawing: with `equal`, more is shown in the direction that has room. */
export function fitView(v: View, w: number, h: number, equal: boolean): View {
  if (!equal || !(w > 0) || !(h > 0)) return v;
  const [sx, sy] = [(v.x1 - v.x0) / w, (v.y1 - v.y0) / h];
  if (sx > sy) {
    const [c, r] = [(v.y0 + v.y1) / 2, (sx * h) / 2];
    return { ...v, y0: c - r, y1: c + r };
  }
  const [c, r] = [(v.x0 + v.x1) / 2, (sy * w) / 2];
  return { ...v, x0: c - r, x1: c + r };
}

/** "-5..5", "-2pi to 2pi", [-5, 5] or 5 → a range. */
export function readRange(v: Value, scope: Scope, run: Run): [number, number] | undefined {
  let r: number[] | null = null;
  if (typeof v === "number") r = [-Math.abs(v), Math.abs(v)];
  else if (Array.isArray(v)) r = v.slice(0, 2).map((x) => (typeof x === "string" ? textValue(x, scope, run) : toNumber(x)));
  else if (typeof v === "string") {
    const p = v.trim().replace(/^[[(]|[\])]$/g, "").split(/\s*(?:\.\.+|…|\bto\b|,|;|:)\s*/);
    r = p.length === 2 ? p.map((x) => textValue(x, scope, run)) : null;
  }
  return r && r.length === 2 && r.every(Number.isFinite) && r[0]! < r[1]! && r[1]! - r[0]! < 1e15 ? [r[0]!, r[1]!] : undefined;
}
function textValue(s: string, scope: Scope, run: Run): number {
  try {
    return valueOf(parseMath(s), scope, run);
  } catch {
    return NaN;
  }
}

// ---------------------------------------------------------------------------------------------------
// In words

/** A formula as people write it: "a*x^2 >= 3" → a·x², with raised parts marked. */
export function pretty(src: string): Array<{ t: string; up?: boolean }> {
  let s = src.replace(/\*\*/g, "^").replace(/<=/g, "≤").replace(/>=/g, "≥").replace(/\\([a-zA-Z]+)/g, "$1").replace(/\bMath\.(PI)\b/g, "pi").replace(/\bMath\./g, "")
    .replace(/\bpi\b/g, "π").replace(/\btheta\b/g, "θ").replace(/\binf(?:inity)?\b/gi, "∞").replace(/\bsqrt\s*\(/g, "√(").replace(/(\d)pi\b/g, "$1π").replace(/(\d)theta\b/g, "$1θ")
    .replace(/\s*\*\s*/g, "·").replace(/(\d|\))·(?=[A-Za-zπθ√(])/g, "$1").replace(/(?<![\w])([A-Za-zπθ])·(?=(?:[xytπθ]|[a-z](?![\w(])|√|\())/gu, "$1").replace(/(?<![\w])([A-Za-zπθ])·(?=[\p{L}]{2,}\()/gu, "$1 ").replace(/√\((\d+|[A-Za-zπθ])\)/g, "√$1").replace(/-/g, "−").replace(/\s+/g, " ").trim();
  s = s.replace(/\^\s+/g, "^");
  const out: Array<{ t: string; up?: boolean }> = [];
  const push = (t: string, up?: boolean) => {
    if (!t) return;
    const last = out.at(-1);
    if (last && !!last.up === !!up) last.t += t;
    else out.push(up ? { t, up } : { t });
  };
  for (let i = 0; i < s.length; ) {
    if (s[i] !== "^") {
      push(s[i]!);
      i++;
      continue;
    }
    i++;
    if (s[i] === "(") {
      const e = matchBrace(s, i);
      if (e > 0) {
        push(s.slice(i + 1, e), true);
        i = e + 1;
        continue;
      }
    }
    const m = /^−?[\wπθ.]+/.exec(s.slice(i));
    // x^2y is x²·y
    const n = m && (/^−?\d+(?:\.\d+)?/.exec(m[0]) ?? m);
    if (!n) push("^");
    else push(n[0], true);
    i += n ? n[0].length : 0;
  }
  return out;
}
export const prettyText = (src: string) => pretty(src).map((p) => (p.up ? (/^\d$/.test(p.t) ? "⁰¹²³⁴⁵⁶⁷⁸⁹"[Number(p.t)]! : `^(${p.t})`).replace(/^\^\((\w)\)$/, "^$1") : p.t)).join("");

/** Each shape in a few words, for screen readers and for copying. */
export function describePlot(shapes: Shape[]): string[] {
  return shapes.flatMap((s): string[] => {
    const words = s.legend ? ("text" in s.legend ? s.legend.text : prettyText(s.legend.formula)) : "";
    const label = s.label && s.label !== words ? s.label : "";
    switch (s.k) {
      case "fn": case "implicit": case "region": case "zone": case "field": case "area":
        return [words || (s.k === "fn" && s.dashed ? `asymptote ${s.axis} = ${short(s.f(0))}` : "curve")];
      case "param": return [words || (label ? `arc ${label}` : "arc")];
      case "points": return s.list.length ? [`${s.list.length} points${words ? ` (${words})` : ""}`] : [words];
      case "point": return s.quiet ? [] : [label === at(s.at) ? `point ${label}` : `point ${label ? `${label} ` : ""}${at(s.at)}`];
      case "line": return [`${s.arrow ? "vector" : s.ends === "both" ? "line through" : s.ends === "one" ? "ray" : "segment"} ${at(s.a)} ${s.arrow || s.ends === "none" ? "to" : "and"} ${at(s.b)}${label ? `, ${label}` : ""}`];
      case "polygon": return [`${s.pts.length === 3 ? "triangle" : "polygon"} ${s.pts.map(at).join(", ")}${label ? `, ${label}` : ""}`];
      case "circle": return [`circle around ${at(s.c)} with radius ${short(s.r)}${label ? `, ${label}` : ""}`];
      case "angle": return [`${Math.abs(s.value - 90) < 0.005 ? "right angle" : `angle ${label && !label.includes("°") ? `${label} = ` : ""}${short(s.value, 3)}°`} at ${at(s.o)}`];
      case "text": return label ? [label] : [];
    }
  });
}

// ---------------------------------------------------------------------------------------------------
// Number lines

export interface Span {
  from: number;
  to: number;
  /** The end belongs to it. */
  fromIn: boolean;
  toIn: boolean;
}
export interface Strip {
  src: string;
  label: string | null;
  spans: Span[];
}

const holds = (c: Node, v: string, scope: Scope, run: Run) => {
  const f = compile(c, [v], without(scope, [v]), run);
  return (x: number) => f(x) > 0;
};

/** Sets of numbers, one per line: "x < 2", "-1 <= x < 3", "x < 0 or x > 4", "[1, 3)", "x = 2". */
export function readStrips(source: string, scope: Scope, run: Run, done = true): { strips: Strip[]; errors: Plot["errors"] } {
  const strips: Strip[] = [];
  const errors: Plot["errors"] = [];
  for (const raw of (done ? source : source.slice(0, source.lastIndexOf("\n") + 1)).split("\n").slice(0, 12)) {
    const line = raw.replace(/&lt;/g, "<").replace(/&gt;/g, ">").trim();
    if (!line) continue;
    const q = /^(.*?)\s*["“]([^"”]*)["”]\s*$/.exec(line);
    const src = (q ? q[1]! : line).replace(/^points?\s*/i, "").replace(/^(?:interval|range|segment)\s+/i, "").replace(/[;,]$/, "").trim();
    try {
      const label = q ? plainLabel(pieces(q[2]!).map((p) => (typeof p === "string" ? p : toText(evaluate(p, scope, run), run))).join("")) : null;
      const inner: Span[] = src.split(/\s+(?:or|∪|U)\s+|\s*∪\s*/).flatMap((part) => strip(part.trim(), src));
      if (inner.length === 0) throw new ExprError("no number fits");
      strips.push({ src, label, spans: merge(inner) });
    } catch (e) {
      if (!(e instanceof ExprError)) throw e;
      errors.push({ src: line, why: e.message });
    }
  }
  return { strips, errors };

  function strip(s: string, whole: string): Span[] {
    const iv = /^(?:[A-Za-z]\s*(?:∈|in)\s*)?([[(])\s*(.+?)\s*[,;]\s*(.+?)\s*([\])])$/.exec(s);
    const num = (t: string) => valueOf(parseMath(t.replace(/−/g, "-")), scope, run);
    if (iv) {
      const [from, to] = [num(iv[2]!), num(iv[3]!)];
      if (!(from <= to)) throw new ExprError("its ends are the wrong way round");
      return [{ from, to, fromIn: iv[1] === "[" && Number.isFinite(from), toIn: iv[4] === "]" && Number.isFinite(to) }];
    }
    const eq = /^(?:[A-Za-z]\s*=\s*)?([^<>≤≥=!≠]+)$/.exec(s);
    if (eq) return splitTop(eq[1]!, /,/).map((t) => { const v = num(t); return { from: v, to: v, fromIn: true, toIn: true }; });
    const ne = /^([A-Za-z])\s*(?:!=|≠)\s*(.+)$/.exec(s);
    if (ne) {
      const v = num(ne[2]!);
      return [{ from: -Infinity, to: v, fromIn: false, toIn: false }, { from: v, to: Infinity, fromIn: false, toIn: false }];
    }
    const c = parseMath(s);
    const free = [...freeNames(c, scope, run)];
    const v = free.length === 1 ? free[0]! : free.length === 0 ? whenVar(c) : null;
    if (!v) throw new ExprError(free.length ? "more than one unknown" : `can't be read: ${whole}`);
    const test = holds(c, v, scope, run);
    // Where it changes between true and false, outward to ±1000; then each end to the last digit.
    const at: number[] = [];
    for (let x = -1000; x <= 1000; x += Math.abs(x) < 60 ? 0.05 : 1) at.push(x + 0.00137);
    const out: Span[] = [];
    let open: Span | null = null;
    const end = (a: number, b: number) => {
      for (let i = 0; i < 70; i++) {
        const m = (a + b) / 2;
        if (test(m) === test(a)) a = m;
        else b = m;
      }
      return tidy((a + b) / 2);
    };
    at.forEach((x, i) => {
      const on = test(x);
      if (i === 0) open = on ? { from: -Infinity, to: Infinity, fromIn: false, toIn: false } : null;
      else if (on !== !!open) {
        const e = end(at[i - 1]!, x);
        if (on) open = { from: e, to: Infinity, fromIn: test(e), toIn: false };
        else {
          out.push({ ...open!, to: e, toIn: test(e) });
          open = null;
        }
      }
    });
    if (open) out.push(open);
    return out;
  }
}
function merge(s: Span[]): Span[] {
  const out: Span[] = [];
  for (const x of [...s].sort((a, b) => a.from - b.from || a.to - b.to)) {
    const l = out.at(-1);
    if (l && (x.from < l.to || (x.from === l.to && (x.fromIn || l.toIn)))) {
      if (x.to > l.to || (x.to === l.to && x.toIn)) [l.to, l.toIn] = [x.to, x.toIn];
    } else out.push({ ...x });
  }
  return out;
}

/** "−1 ≤ x < 3" in words that need no picture. */
export function spanText(s: Span): string {
  if (s.from === s.to) return short(s.from);
  return `${s.fromIn ? "[" : "("}${short(s.from)}, ${short(s.to)}${s.toIn ? "]" : ")"}`;
}
