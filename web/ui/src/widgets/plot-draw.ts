// From shapes on the plane to paths on the screen (INF-5): curves, areas, marks, ticks and where labels
// go. Pure, so it can be measured and tested without a browser; PlotView.tsx puts it into SVG.

import { contour, multiples, region, stepFor, thin, tickText, traceFn, traceParam, type Pt, type Steps } from "./numeric";
import type { Ink, Shape, View } from "./plot";

/** The drawing: its size, and the room outside the plane for axis labels. */
export interface Frame {
  w: number;
  h: number;
  left: number;
  bottom: number;
  view: View;
}
export const planeOf = (f: Frame) => ({ x: f.left, y: 0, w: f.w - f.left, h: f.h - f.bottom });
export const toX = (f: Frame, x: number) => f.left + ((x - f.view.x0) / (f.view.x1 - f.view.x0)) * (f.w - f.left);
export const toY = (f: Frame, y: number) => ((f.view.y1 - y) / (f.view.y1 - f.view.y0)) * (f.h - f.bottom);
export const fromX = (f: Frame, px: number) => f.view.x0 + ((px - f.left) / (f.w - f.left)) * (f.view.x1 - f.view.x0);
export const fromY = (f: Frame, py: number) => f.view.y1 - (py / (f.h - f.bottom)) * (f.view.y1 - f.view.y0);

export interface Mark {
  id: string;
  ink: Ink;
  dashed: boolean;
  /** Lines. */
  line?: string;
  /** Thin lines (a figure's segments, vectors' field). */
  fine?: boolean;
  /** A filled area. */
  fill?: string;
  /** Solid small shapes: arrow heads. */
  solid?: string;
  dots?: Array<{ x: number; y: number; r: number; open?: boolean }>;
  /** Points along it in pixels, for reading off and keeping labels away. */
  along: Pt[][];
  shape: Shape;
}
export interface Note {
  id: string;
  text: string;
  /** What it belongs to, and how far away from it the text starts. */
  at: Pt;
  gap: number;
  /** A direction it should go, as an angle on the screen. */
  toward?: number;
  bold?: boolean;
}

const FAR = 3000;
const fix = (n: number) => Math.round(n * 10) / 10;
const path = (run: Pt[], close = false) => {
  let d = "";
  for (let i = 0; i < run.length; i++) d += `${i ? "L" : "M"}${fix(run[i]![0])},${fix(run[i]![1])}`;
  return close ? `${d}Z` : d;
};
const clampPx = (v: number) => Math.min(FAR, Math.max(-FAR, v));

/** An arrow head at `tip`, pointing along `a`. */
const headAt = (tip: Pt, a: number, size = 9): string => {
  const [c, s] = [Math.cos(a), Math.sin(a)];
  const p = (u: number, v: number): Pt => [tip[0] + u * c - v * s, tip[1] + u * s + v * c];
  return path([tip, p(-size, size * 0.42), p(-size, -size * 0.42)], true);
};

export function drawPlot(shapes: Shape[], f: Frame): { marks: Mark[]; notes: Note[] } {
  const { view } = f;
  const plane = planeOf(f);
  const X = (x: number) => clampPx(toX(f, x));
  const Y = (y: number) => clampPx(toY(f, y));
  const P = (p: Pt): Pt => [X(p[0]), Y(p[1])];
  const marks: Mark[] = [];
  const notes: Note[] = [];
  const grid = (cell: number) => {
    const [nx, ny] = [Math.ceil(plane.w / cell), Math.ceil(plane.h / cell)];
    return { x0: view.x0, y0: view.y0, dx: (view.x1 - view.x0) / nx, dy: (view.y1 - view.y0) / ny, nx, ny };
  };
  // The middle of a figure: its labels go outward from there.
  const corners = shapes.flatMap((s) => (s.k === "polygon" ? s.pts : s.k === "line" && s.ends === "none" && !s.arrow ? [s.a, s.b] : s.k === "circle" ? [s.c] : []));
  const middle: Pt | null = corners.length ? P([corners.reduce((a, p) => a + p[0], 0) / corners.length, corners.reduce((a, p) => a + p[1], 0) / corners.length]) : null;

  for (const s of shapes) {
    const m: Mark = { id: s.id, ink: s.ink, dashed: s.dashed, along: [], shape: s };
    const strokes = (runs: Pt[][]) => {
      m.along = runs.map((r) => thin(r));
      m.line = m.along.map((r) => path(r)).join("");
    };
    const label = (at: Pt, gap: number, toward?: number, bold?: boolean) => {
      if (s.label) notes.push({ id: s.id, text: s.label, at, gap, toward, bold });
    };
    switch (s.k) {
      case "fn": {
        const y = s.axis === "y";
        const t = y ? traceFn(s.f, view.x0, view.x1, plane.w, view.y0, view.y1) : traceFn(s.f, view.y0, view.y1, plane.h, view.x0, view.x1);
        strokes(t.runs.map((r) => r.map(([u, v]): Pt => (y ? [X(u), Y(v)] : [X(v), Y(u)]))));
        if (s.stepped) {
          m.dots = t.jumps.slice(0, 40).flatMap((j) => {
            const at = Number(j.at.toPrecision(10));
            const v = s.f(at);
            const near = (a: number, b: number) => Math.abs(a - b) <= 1e-6 * (Math.abs(view.y1 - view.y0) + Math.abs(b));
            return [j.left, j.right].map((e) => ({ ...(y ? { x: X(j.at), y: Y(e) } : { x: X(e), y: Y(j.at) }), r: 3.5, open: !near(e, v) }));
          });
          // The ends of a limited domain.
          if (s.within) for (const e of s.within) if (Number.isFinite(e)) {
            const [a, b] = [s.f(e), s.f(e - 1e-9 * Math.max(1, Math.abs(e)))];
            const v = Number.isFinite(a) ? a : Number.isFinite(b) ? b : s.f(e + 1e-9 * Math.max(1, Math.abs(e)));
            if (Number.isFinite(v)) m.dots.push({ ...(y ? { x: X(e), y: Y(v) } : { x: X(v), y: Y(e) }), r: 3.5, open: !Number.isFinite(a) });
          }
        }
        break;
      }
      case "param":
        strokes(traceParam((t) => { const p = s.p(t); return [toX(f, p[0]), toY(f, p[1])]; }, s.from, s.to, Math.min(1500, Math.max(360, Math.ceil(((s.to - s.from) / (2 * Math.PI)) * 240)))).map((r) => r.map(([a, b]): Pt => [clampPx(a), clampPx(b)])));
        if (s.label && !s.legend) {
          const p = P(s.p((s.from + s.to) / 2));
          const q = P(s.p(s.from + (s.to - s.from) * 0.5 + 1e-3));
          label(p, 6, Math.atan2(q[1] - p[1], q[0] - p[0]) + Math.PI / 2);
        }
        break;
      case "implicit":
        strokes(contour(s.F, grid(6)).map((r) => r.map(P)));
        break;
      case "region": {
        const tall = s.side === "above" || s.side === "below";
        const t = tall ? traceFn(s.f, view.x0, view.x1, plane.w, view.y0, view.y1) : traceFn(s.f, view.y0, view.y1, plane.h, view.x0, view.x1);
        strokes(t.runs.map((r) => r.map(([u, v]): Pt => (tall ? [X(u), Y(v)] : [X(v), Y(u)]))));
        const end = s.side === "above" || s.side === "left" ? -FAR : FAR;
        m.fill = m.along.map((r) => path(tall ? [...r, [r.at(-1)![0], end], [r[0]![0], end]] : [...r, [end, r.at(-1)![1]], [end, r[0]![1]]], true)).join("");
        m.dashed ||= s.strict;
        break;
      }
      case "zone":
        if (!s.all) strokes(contour(s.F, grid(6)).map((r) => r.map(P)));
        m.fill = region(s.F, grid(6)).map((r) => path(r.map(P), true)).join("");
        m.dashed ||= s.strict;
        break;
      case "area": {
        const [a, b] = [Math.max(s.from, view.x0), Math.min(s.to, view.x1)];
        if (!(b > a)) break;
        const base = (x: number) => (s.g ? s.g(x) : 0);
        const top = traceFn(s.f, a, b, ((b - a) / (view.x1 - view.x0)) * plane.w, view.y0, view.y1).runs;
        m.fill = top
          .map((r) => {
            const back: Pt[] = s.g ? traceFn(s.g, r[0]![0], r.at(-1)![0], plane.w / 2, view.y0, view.y1).runs.flat().reverse() : [[r.at(-1)![0], 0], [r[0]![0], 0]];
            return path([...thin(r.map(P)), ...thin((back.length ? back : ([[r.at(-1)![0], base(r.at(-1)![0])]] as Pt[])).map(P))], true);
          }).join("");
        // Its two ends.
        m.line = [s.from, s.to].filter((x) => x >= view.x0 && x <= view.x1 && Number.isFinite(s.f(x)) && Number.isFinite(base(x))).map((x) => path([P([x, s.f(x)]), P([x, base(x)])])).join("");
        m.fine = true;
        break;
      }
      case "point":
        if (!s.drag) m.dots = [{ x: X(s.at[0]), y: Y(s.at[1]), r: 4 }];
        m.along = [[P(s.at)]];
        label(P(s.at), s.drag ? 11 : 7, middle ? Math.atan2(Y(s.at[1]) - middle[1], X(s.at[0]) - middle[0]) : undefined, !!s.drag);
        break;
      case "points":
        m.dots = s.list.map((p) => ({ x: X(p[0]), y: Y(p[1]), r: 4 }));
        m.along = [s.list.map(P)];
        break;
      case "line": {
        let [a, b] = [P(s.a), P(s.b)];
        if (s.ends !== "none") {
          // Far beyond the drawing, in the direction it has.
          const [p, q]: [Pt, Pt] = [[toX(f, s.a[0]), toY(f, s.a[1])], [toX(f, s.b[0]), toY(f, s.b[1])]];
          const d = Math.hypot(q[0] - p[0], q[1] - p[1]) || 1;
          const [u, v] = [(q[0] - p[0]) / d, (q[1] - p[1]) / d];
          const k = FAR + Math.hypot(p[0], p[1]);
          b = [p[0] + u * k, p[1] + v * k];
          a = s.ends === "both" ? [p[0] - u * k, p[1] - v * k] : p;
        }
        const angle = Math.atan2(b[1] - a[1], b[0] - a[0]);
        const long = Math.hypot(b[0] - a[0], b[1] - a[1]);
        if (s.arrow && long > 2) {
          m.solid = headAt(b, angle, Math.min(10, long * 0.6));
          b = [b[0] - Math.cos(angle) * Math.min(7, long * 0.5), b[1] - Math.sin(angle) * Math.min(7, long * 0.5)];
        }
        m.along = [[a, [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2], b]];
        // On a polygon's side only its label is new.
        const same = (p: Pt, q: Pt) => p[0] === q[0] && p[1] === q[1];
        const side0 = s.ink === "ink" && s.ends === "none" && !s.arrow && !s.dashed && shapes.some((o) => o.k === "polygon" && o.pts.some((p, i) => { const q = o.pts[(i + 1) % o.pts.length]!; return (same(p, s.a) && same(q, s.b)) || (same(p, s.b) && same(q, s.a)); }));
        if (!side0) m.line = path([a, b]);
        m.fine = !s.arrow && s.ends === "none";
        const mid: Pt = s.ends === "none" ? [(P(s.a)[0] + P(s.b)[0]) / 2, (P(s.a)[1] + P(s.b)[1]) / 2] : P(s.b);
        let side = angle - Math.PI / 2;
        if (middle && Math.cos(side) * (mid[0] - middle[0]) + Math.sin(side) * (mid[1] - middle[1]) < -0.5) side += Math.PI;
        label(mid, 6, side);
        break;
      }
      case "polygon": {
        const pts = s.pts.map(P);
        m.along = [[...pts, pts[0]!]];
        m.line = path(pts, true);
        m.fill = m.line;
        if (s.label) label([pts.reduce((a, p) => a + p[0], 0) / pts.length, pts.reduce((a, p) => a + p[1], 0) / pts.length], 0);
        break;
      }
      case "circle": {
        const c = P(s.c);
        const r = [Math.abs(toX(f, s.c[0] + s.r) - toX(f, s.c[0])), Math.abs(toY(f, s.c[1] + s.r) - toY(f, s.c[1]))] as const;
        m.line = `M${fix(c[0] - r[0])},${fix(c[1])}a${fix(r[0])},${fix(r[1])} 0 1 0 ${fix(2 * r[0])},0a${fix(r[0])},${fix(r[1])} 0 1 0 ${fix(-2 * r[0])},0Z`;
        m.along = [Array.from({ length: 121 }, (_, i): Pt => [c[0] + r[0] * Math.cos((i * Math.PI) / 60), c[1] + r[1] * Math.sin((i * Math.PI) / 60)])];
        label([c[0] + r[0] * Math.SQRT1_2, c[1] - r[1] * Math.SQRT1_2], 6, -Math.PI / 4);
        break;
      }
      case "angle": {
        const [a, o, b] = [P(s.a), P(s.o), P(s.b)];
        const u = Math.atan2(a[1] - o[1], a[0] - o[0]);
        let d = Math.atan2(b[1] - o[1], b[0] - o[0]) - u;
        if (d > Math.PI) d -= 2 * Math.PI;
        if (d < -Math.PI) d += 2 * Math.PI;
        const arm = Math.min(Math.hypot(a[0] - o[0], a[1] - o[1]), Math.hypot(b[0] - o[0], b[1] - o[1]));
        const on = (r: number, t: number): Pt => [o[0] + r * Math.cos(t), o[1] + r * Math.sin(t)];
        if (Math.abs(s.value - 90) < 0.005) {
          const r = Math.min(13, arm * 0.4);
          m.line = path([on(r, u), on(r * Math.SQRT2, u + d / 2), on(r, u + d)]);
          label(on(r * Math.SQRT2, u + d / 2), 3, u + d / 2);
        } else {
          // Narrow angles get a wider arc, so their label has room.
          const r = Math.min(arm * 0.55, Math.max(20, Math.min(46, 15 / Math.abs(d) + 10)));
          m.line = path(Array.from({ length: 25 }, (_, i) => on(r, u + (d * i) / 24)));
          label(on(r, u + d / 2), 3, u + d / 2);
        }
        m.fine = true;
        m.along = [[on(12, u + d / 2)]];
        break;
      }
      case "field": {
        const g = 30;
        const [nx, ny] = [Math.floor(plane.w / g), Math.floor(plane.h / g)];
        const list: Array<[Pt, Pt]> = [];
        // On round places of the view, so the arrows stay with the plane while it moves.
        const [dx, dy] = [((view.x1 - view.x0) / plane.w) * g, ((view.y1 - view.y0) / plane.h) * g];
        let top = 0;
        for (let i = 0; i <= nx + 1; i++) for (let j = 0; j <= ny + 1; j++) {
          const [x, y] = [(Math.floor(view.x0 / dx) + i + 0.5) * dx, (Math.floor(view.y0 / dy) + j + 0.5) * dy];
          const v = s.v(x, y);
          if (!Number.isFinite(v[0]) || !Number.isFinite(v[1])) continue;
          list.push([[X(x), Y(y)], [(v[0] / dx) * g, (-v[1] / dy) * g]]);
        }
        const sizes = list.map(([, v]) => Math.hypot(v[0], v[1])).sort((a, b) => a - b);
        top = sizes[Math.floor(sizes.length * 0.95)] || 1;
        let [d, heads] = ["", ""];
        for (const [p, v] of list) {
          const n = Math.hypot(v[0], v[1]);
          if (n < 1e-12) continue;
          const len = 6 + 17 * Math.min(1, n / top);
          const [u, w] = [(v[0] / n) * len, (v[1] / n) * len];
          const tip: Pt = [p[0] + u / 2, p[1] + w / 2];
          d += path([[p[0] - u / 2, p[1] - w / 2], [tip[0] - u * 0.2, tip[1] - w * 0.2]]);
          heads += headAt(tip, Math.atan2(w, u), 5.5);
        }
        m.line = d;
        m.solid = heads;
        m.fine = true;
        break;
      }
      case "text":
        label(P(s.at), 0);
        break;
    }
    marks.push(m);
  }
  return { marks, notes };
}

// ---------------------------------------------------------------------------------------------------
// Labels

export interface Placed extends Note {
  /** The middle of the text. */
  x: number;
  y: number;
  /** Which of its places it took, to keep it there while things move. */
  slot: number;
}
interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}
const overlap = (a: Rect, b: Rect) => Math.max(0, Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x)) * Math.max(0, Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y));

/** A place for each label beside what it names: inside the drawing, off other labels, dots and lines. */
export function placeNotes(notes: Note[], marks: Mark[], area: { w: number; h: number }, taken: Rect[], width: (t: string, bold?: boolean) => number, before: Map<string, number>): Placed[] {
  // A little air around the axes' numbers: "3" beside "(3, 0)" would read as one.
  const boxes: Rect[] = taken.map((b) => ({ x: b.x - 4, y: b.y - 1, w: b.w + 8, h: b.h + 2 }));
  const dots = marks.flatMap((m) => [...(m.dots ?? []), ...(m.shape.k === "point" && m.shape.drag ? m.along[0]!.map((p) => ({ x: p[0], y: p[1], r: 8 })) : [])]);
  const out: Placed[] = [];
  const H = 17;
  const lines = lineList(marks, notes.slice(0, 80).map((n) => { const w = width(n.text, n.bold) + n.gap + 24; return { x: n.at[0] - w, y: n.at[1] - 44, w: 2 * w, h: 88 }; }));
  for (const n of notes.slice(0, 80)) {
    const w = width(n.text, n.bold) + 2;
    const inside = n.at[0] > -4 && n.at[0] < area.w + 4 && n.at[1] > -4 && n.at[1] < area.h + 4;
    if (!inside) continue;
    let best: { cost: number; x: number; y: number; slot: number } | null = null;
    const first = n.toward ?? -Math.PI / 4;
    const turns = n.gap === 0 ? [0] : [0, 0.4, -0.4, 0.8, -0.8, 1.3, -1.3, 1.9, -1.9, 2.5, -2.5, Math.PI];
    for (let far = 0; far < (n.gap ? 2 : 1); far++) turns.forEach((t, i) => {
      const a = first + t;
      const [c, s] = [Math.cos(a), Math.sin(a)];
      // The text's box touches the circle around the point.
      const reach = n.gap + far * 14 + Math.min(Math.abs(c) > 1e-6 ? w / 2 / Math.abs(c) : Infinity, Math.abs(s) > 1e-6 ? H / 2 / Math.abs(s) : Infinity);
      const [x, y] = n.gap === 0 ? n.at : [n.at[0] + c * reach, n.at[1] + s * reach];
      const box = { x: x - w / 2 - 1, y: y - H / 2, w: w + 2, h: H };
      const slot = far * 20 + i;
      let cost = Math.abs(t) * 6 + far * 24 - (before.get(n.id) === slot ? 14 : 0);
      const cut = Math.max(0, 3 - box.x) + Math.max(0, box.x + box.w - area.w + 3) + Math.max(0, 2 - box.y) + Math.max(0, box.y + box.h - area.h + 2);
      cost += cut * 60;
      for (const b of boxes) cost += overlap(box, b) * 1.2;
      for (const d of dots) cost += overlap(box, { x: d.x - d.r, y: d.y - d.r, w: 2 * d.r, h: 2 * d.r }) * 1.5;
      if (cost < (best?.cost ?? Infinity)) cost += crossing(lines, box);
      if (cost < (best?.cost ?? Infinity)) best = { cost, x, y, slot };
    });
    const b = best as { cost: number; x: number; y: number; slot: number } | null;
    if (!b) continue;
    const p: Placed = { ...n, x: b.x, y: b.y, slot: b.slot };
    out.push(p);
    boxes.push({ x: b.x - w / 2, y: b.y - H / 2, w, h: H });
  }
  return out;
}

/** The lines as [x0, y0, x1, y1, weight, …], only what's near a label. */
function lineList(marks: Mark[], near: Rect[]): Float64Array {
  const out: number[] = [];
  for (const m of marks) {
    if (!m.line || m.shape.k === "field") continue;
    const w = m.shape.k === "angle" ? 1 : 2.4;
    for (const r of m.along) for (let i = 1; i < r.length; i++) {
      const [p, q] = [r[i - 1]!, r[i]!];
      const [l, t, h, b] = [Math.min(p[0], q[0]), Math.min(p[1], q[1]), Math.max(p[0], q[0]), Math.max(p[1], q[1])];
      if (near.some((n) => l < n.x + n.w && h > n.x && t < n.y + n.h && b > n.y)) out.push(p[0], p[1], q[0], q[1], w);
    }
  }
  return Float64Array.from(out);
}
/** Moves an axis number that a curve runs through a little aside: to the first of its places that's free. */
export function settle<T extends { boxes: Rect[] }>(list: T[], marks: Mark[]): number[] {
  const lines = lineList(marks, list.flatMap((t) => t.boxes));
  if (!lines.length) return list.map(() => 0);
  return list.map((t) => {
    const cost = t.boxes.map((b) => crossing(lines, b));
    if (cost[0]! < 4) return 0;
    const best = cost.indexOf(Math.min(...cost));
    return cost[best]! < cost[0]! * 0.5 ? best : 0;
  });
}
/** About how many pixels of the lines run through the box, by weight. */
function crossing(lines: Float64Array, b: Rect): number {
  const [l, r, t, d] = [b.x, b.x + b.w, b.y, b.y + b.h];
  let n = 0;
  for (let i = 0; i < lines.length; i += 5) {
    const [x0, y0, x1, y1] = [lines[i]!, lines[i + 1]!, lines[i + 2]!, lines[i + 3]!];
    if ((x0 < l && x1 < l) || (x0 > r && x1 > r) || (y0 < t && y1 < t) || (y0 > d && y1 > d)) continue;
    const [dx, dy] = [x1 - x0, y1 - y0];
    let [t0, t1] = [0, 1];
    if (dx !== 0) {
      const [u, v] = [(l - x0) / dx, (r - x0) / dx];
      t0 = Math.max(t0, Math.min(u, v));
      t1 = Math.min(t1, Math.max(u, v));
    }
    if (dy !== 0) {
      const [u, v] = [(t - y0) / dy, (d - y0) / dy];
      t0 = Math.max(t0, Math.min(u, v));
      t1 = Math.min(t1, Math.max(u, v));
    }
    if (t1 > t0) n += (t1 - t0) * Math.hypot(dx, dy) * lines[i + 4]!;
  }
  return n;
}

// ---------------------------------------------------------------------------------------------------
// Axes

export interface Axes {
  xs: Steps;
  ys: Steps;
  /** Labelled steps, and the fine lines between them. */
  x: Array<{ v: number; px: number; text: string }>;
  y: Array<{ v: number; px: number; text: string }>;
  fineX: number[];
  fineY: number[];
}

/** Whether a range was meant in parts of π: both ends are multiples of a quarter of it. */
export const inPi = (lo: number, hi: number) => {
  const whole = (v: number) => Math.abs(v / (Math.PI / 4) - Math.round(v / (Math.PI / 4))) < 1e-9;
  return whole(lo) && whole(hi) && hi - lo > 1;
};

export function axesOf(f: Frame, pi: { x: boolean; y: boolean }, equal: boolean): Axes {
  const { view } = f;
  const p = planeOf(f);
  let xs = stepFor(view.x1 - view.x0, p.w / 62, pi.x);
  let ys = stepFor(view.y1 - view.y0, p.h / 38, pi.y);
  // Square cells on equal scales.
  if (equal && !pi.x && !pi.y) ys = xs = xs.step > ys.step ? xs : ys;
  // Fine lines only where they have room.
  if (Math.min((p.w * xs.step) / (view.x1 - view.x0) / xs.fine, (p.h * ys.step) / (view.y1 - view.y0) / ys.fine) < 10) [xs, ys] = [{ ...xs, fine: 1 }, { ...ys, fine: 1 }];
  const line = (lo: number, hi: number, s: Steps, to: (v: number) => number) => multiples(lo, hi, s.step).map((v) => ({ v, px: to(v), text: tickText(v, s) }));
  const fine = (lo: number, hi: number, s: Steps, to: (v: number) => number) => (s.fine > 1 ? multiples(lo, hi, s.step / s.fine).filter((v) => Math.abs(v / s.step - Math.round(v / s.step)) > 1e-6).map(to) : []);
  return {
    xs, ys,
    x: line(view.x0, view.x1, xs, (v) => toX(f, v)), y: line(view.y0, view.y1, ys, (v) => toY(f, v)),
    fineX: fine(view.x0, view.x1, xs, (v) => toX(f, v)), fineY: fine(view.y0, view.y1, ys, (v) => toY(f, v)),
  };
}

/** The place a pointer stands for: round numbers of the screen's precision, and a grid line when it's close. */
export function snap(v: number, perPx: number, step: number, reach = 5): number {
  const line = Math.round(v / step) * step;
  if (Math.abs(line - v) < perPx * reach) return Number(line.toPrecision(12));
  const unit = stepFor(perPx * 3, 1).step;
  return Number((Math.round(v / unit) * unit).toPrecision(12));
}
