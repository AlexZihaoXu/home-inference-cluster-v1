// The numbers behind the graphs (INF-5): following a curve without joining it across a pole or a jump
// and without missing a narrow peak, curves given by an equation in x and y, integrals, roots, lines
// through points, and round steps for axes. Plain functions, tested against known values.

export type F1 = (x: number) => number;
export type F2 = (x: number, y: number) => number;
export type Pt = [number, number];

const finite = Number.isFinite;

// ---------------------------------------------------------------------------------------------------
// Following a curve

export interface Jump {
  /** Where it jumps, and the values just before and after. */
  at: number;
  left: number;
  right: number;
}
export interface Trace {
  /** Unbroken stretches, as [variable, value]. */
  runs: Pt[][];
  jumps: Jump[];
}

/**
 * y = f(x) from a to b for a drawing `px` pixels wide, where `tall` is the height of the view in y and
 * [lo, hi] what it shows. A stretch ends where f stops being defined, jumps, or goes to infinity.
 */
export function traceFn(f: F1, a: number, b: number, px: number, lo: number, hi: number): Trace {
  const n = Math.min(2400, Math.max(200, Math.ceil(px * 1.25)));
  const h = (b - a) / n;
  const tall = hi - lo;
  // One pixel's worth of y, for a plot about half as high as it's wide.
  const unit = tall / Math.max(120, px * 0.6);
  let spare = 30_000;
  const runs: Pt[][] = [];
  const jumps: Jump[] = [];
  let cur: Pt[] = [];
  const end = () => {
    if (cur.length > 1) runs.push(cur);
    cur = [];
  };
  /** Where f stops being defined between p (defined) and q (not). */
  const edge = (p: number, q: number): Pt => {
    let y = f(p);
    for (let i = 0; i < 48 && spare > 0; i++) {
      const m = (p + q) / 2;
      if (m === p || m === q) break;
      const v = f(m);
      spare--;
      if (finite(v)) [p, y] = [m, v];
      else q = m;
    }
    return [p, y];
  };
  /** The highest (s = 1) or lowest (-1) point between p and q, around m. */
  const peak = (p: number, q: number, s: number): Pt => {
    const g = 0.381966;
    let [u, v] = [p + g * (q - p), q - g * (q - p)];
    let [fu, fv] = [s * f(u), s * f(v)];
    for (let i = 0; i < 40 && q - p > Math.abs(q) * 1e-13 + 1e-300; i++) {
      if (fu > fv || Number.isNaN(fv)) {
        [q, v, fv] = [v, u, fu];
        u = p + g * (q - p);
        fu = s * f(u);
      } else {
        [p, u, fu] = [u, v, fv];
        v = q - g * (q - p);
        fv = s * f(v);
      }
    }
    spare -= 42;
    return fu > fv ? [u, s * fu] : [v, s * fv];
  };
  const out = (y: number) => (y > hi + tall ? 1 : y < lo - tall ? -1 : 0);

  /** From p to q, both defined: joined, or broken where it jumps. */
  const join = (p: Pt, q: Pt) => {
    let d = Math.abs(q[1] - p[1]);
    // Small steps, and what's out of sight on the same side, need no closer look.
    if (d < unit * 1.5 || (out(p[1]) && out(p[1]) === out(q[1])) || spare <= 0) return void cur.push(q);
    const first = d;
    const mids: Pt[] = [];
    let [l, r] = [p, q];
    for (let i = 0; i < 52; i++) {
      const m = (l[0] + r[0]) / 2;
      if (m === l[0] || m === r[0]) break;
      const v = f(m);
      spare--;
      if (!finite(v)) {
        // Not defined right here: both sides end at it.
        cur.push(...mids.filter((x) => x[0] <= l[0]), edge(l[0], m));
        end();
        cur.push(edge(r[0], m), ...mids.filter((x) => x[0] >= r[0]), q);
        return;
      }
      const c: Pt = [m, v];
      mids.push(c);
      if (Math.abs(v - l[1]) > Math.abs(r[1] - v)) r = c;
      else l = c;
      d = Math.abs(r[1] - l[1]);
      if (d < first * 0.2 && d < Math.max(unit * 40, first * 0.02)) {
        // It's only steep: with the points found on the way.
        cur.push(...mids.sort((x, y) => x[0] - y[0]), q);
        return;
      }
    }
    if (d < unit * 0.5) return void cur.push(...mids.sort((x, y) => x[0] - y[0]), q);
    mids.sort((x, y) => x[0] - y[0]);
    cur.push(...mids.filter((x) => x[0] <= l[0]));
    if (Math.abs(l[1]) < Math.abs(tall) * 1e4 && Math.abs(r[1]) < Math.abs(tall) * 1e4) jumps.push({ at: (l[0] + r[0]) / 2, left: l[1], right: r[1] });
    end();
    cur.push(...mids.filter((x) => x[0] >= r[0]), q);
  };

  // Off the round numbers, where a hole such as sin(x)/x at 0 sits; the ends themselves are exact.
  const xs = (i: number) => (i === 0 ? a : i === n ? b : a + (i + 0.0137) * h);
  let prev: Pt | null = null;
  let before: Pt | null = null;
  for (let i = 0; i <= n; i++) {
    const x = xs(i);
    const y = f(x);
    if (!finite(y)) {
      if (prev) {
        cur.push(edge(prev[0], x));
        end();
      }
      prev = before = null;
      continue;
    }
    const p: Pt = [x, y];
    if (!prev) {
      if (i > 0) cur.push(edge(x, xs(i - 1)));
      cur.push(p);
    } else {
      // A turn in the last three points: the peak itself may be much higher.
      if (before && spare > 0) {
        const [u, v] = [prev[1] - before[1], prev[1] - y];
        const s = u > 0 && v > 0 ? 1 : u < 0 && v < 0 ? -1 : 0;
        if (s && !(out(prev[1]) && out(prev[1]) === s)) {
          const t = peak(before[0], x, s);
          if (!finite(t[1])) {
            // To infinity on both sides, like 1/x².
            const last = cur.pop()!;
            if (last[0] < t[0]) {
              cur.push(last, edge(last[0], t[0]));
              end();
              cur.push(edge(x, t[0]));
            } else {
              const back: Pt[] = [];
              while (cur.length && cur.at(-1)![0] > t[0]) back.unshift(cur.pop()!);
              if (cur.length) cur.push(edge(cur.at(-1)![0], t[0]));
              end();
              cur.push(edge(last[0], t[0]), ...back, last);
            }
          } else if (s * (t[1] - prev[1]) > unit * 0.2) {
            if (t[0] < prev[0]) {
              const last = cur.pop()!;
              while (cur.length && cur.at(-1)![0] >= t[0]) cur.pop();
              cur.push(t);
              cur.push(last);
            } else cur.push(t);
            prev = cur.at(-1)!;
          }
        }
      }
      join(prev, p);
    }
    before = prev;
    prev = p;
  }
  end();
  return { runs, jumps };
}

/** A curve given by a variable t, in pixels: closer points where it's far between them, broken at jumps. */
export function traceParam(p: (t: number) => Pt, a: number, b: number, n = 720): Pt[][] {
  const runs: Pt[][] = [];
  let cur: Pt[] = [];
  let spare = 12_000;
  const ok = (q: Pt) => finite(q[0]) && finite(q[1]);
  const far = (u: Pt, v: Pt) => Math.hypot(u[0] - v[0], u[1] - v[1]);
  const end = () => {
    if (cur.length > 1) runs.push(cur);
    cur = [];
  };
  const join = (t0: number, u: Pt, t1: number, v: Pt, depth: number, whole: number) => {
    const d = far(u, v);
    if (d < 3 || spare <= 0) return void cur.push(v);
    // Halving again and again without getting closer: a jump.
    if (depth > 12 && d > whole * 0.5) {
      end();
      return void cur.push(v);
    }
    if (depth > 30) return void cur.push(v);
    spare--;
    const t = (t0 + t1) / 2;
    const m = p(t);
    if (!ok(m)) {
      end();
      return void cur.push(v);
    }
    // Straight enough already.
    if (depth > 0 && d < 24 && far(u, m) + far(m, v) < d * 1.0005) return void cur.push(v);
    join(t0, u, t, m, depth + 1, depth ? whole : d);
    join(t, m, t1, v, depth + 1, depth ? whole : d);
  };
  let last: { t: number; q: Pt } | null = null;
  for (let i = 0; i <= n; i++) {
    const t = i === n ? b : a + ((b - a) * i) / n;
    const q = p(t);
    if (!ok(q)) {
      end();
      last = null;
      continue;
    }
    if (last) join(last.t, last.q, t, q, 0, 0);
    else cur.push(q);
    last = { t, q };
  }
  end();
  return runs;
}

/** Points that don't lie on the line between their neighbours, to `tol` pixels: a shorter path. */
export function thin(run: Pt[], tol = 0.12): Pt[] {
  if (run.length < 3) return run;
  const out: Pt[] = [run[0]!];
  let from = run[0]!;
  // The range of directions that still pass every point since `from`.
  let lo = -Infinity;
  let hi = Infinity;
  let base = 0;
  for (let i = 1; i < run.length; i++) {
    const p = run[i]!;
    const [dx, dy] = [p[0] - from[0], p[1] - from[1]];
    const d = Math.hypot(dx, dy);
    if (d < tol) continue;
    if (lo === -Infinity) base = Math.atan2(dy, dx);
    let a = Math.atan2(dy, dx) - base;
    if (a > Math.PI) a -= 2 * Math.PI;
    if (a < -Math.PI) a += 2 * Math.PI;
    if ((a < lo || a > hi) && run[i - 1] !== from) {
      from = run[i - 1]!;
      out.push(from);
      [lo, hi] = [-Infinity, Infinity];
      i--;
      continue;
    }
    const w = Math.asin(Math.min(1, tol / d));
    lo = Math.max(lo, a - w);
    hi = Math.min(hi, a + w);
  }
  out.push(run.at(-1)!);
  return out;
}

// ---------------------------------------------------------------------------------------------------
// Equations and inequalities in x and y (marching squares)

export interface Grid {
  x0: number;
  y0: number;
  dx: number;
  dy: number;
  nx: number;
  ny: number;
}

/** Where F is zero, as lines. */
export function contour(F: F2, g: Grid): Pt[][] {
  const { x0, y0, dx, dy, nx, ny } = g;
  const w = nx + 1;
  const v = new Float64Array(w * (ny + 1));
  // A corner that is exactly zero counts as just above it, so a line through corners stays whole.
  for (let j = 0; j <= ny; j++) for (let i = 0; i <= nx; i++) v[j * w + i] = F(x0 + i * dx, y0 + j * dy) || 1e-300;
  const on = new Map<number, Pt | null>();
  /** The crossing on an edge: 2k is the one to the right of corner k, 2k + 1 the one above it. */
  const cross = (id: number): Pt | null => {
    const hit = on.get(id);
    if (hit !== undefined) return hit;
    const k = id >> 1;
    const up = id & 1;
    const [i, j] = [k % w, Math.floor(k / w)];
    const [ax, ay] = [x0 + i * dx, y0 + j * dy];
    const [va, vb] = [v[k]!, v[k + (up ? w : 1)]!];
    let [lo, hi, flo, fhi] = [0, 1, va, vb];
    let t = 0.5;
    let ft = 0;
    for (let n = 0; n < 10; n++) {
      // Regula falsi, with a halving now and then.
      t = n % 3 === 1 ? (lo + hi) / 2 : lo + ((hi - lo) * flo) / (flo - fhi);
      if (!(t > lo && t < hi)) t = (lo + hi) / 2;
      ft = up ? F(ax, ay + t * dy) : F(ax + t * dx, ay);
      if (!finite(ft)) break;
      if (ft === 0 || hi - lo < 1e-4) break;
      if (ft > 0 === flo > 0) [lo, flo] = [t, ft];
      else [hi, fhi] = [t, ft];
    }
    // A sign change through infinity is no crossing.
    const p: Pt | null = !finite(ft) || Math.abs(ft) > Math.max(Math.abs(va), Math.abs(vb)) ? null : up ? [ax, ay + t * dy] : [ax + t * dx, ay];
    on.set(id, p);
    return p;
  };
  // Each cell joins the crossings on its edges; then the pieces are strung together.
  const next = new Map<number, number[]>();
  const link = (a: number, b: number) => {
    if (!cross(a) || !cross(b)) return;
    (next.get(a) ?? next.set(a, []).get(a)!).push(b);
    (next.get(b) ?? next.set(b, []).get(b)!).push(a);
  };
  for (let j = 0; j < ny; j++) {
    for (let i = 0; i < nx; i++) {
      const k = j * w + i;
      const [a, b, c, d] = [v[k]!, v[k + 1]!, v[k + w + 1]!, v[k + w]!];
      if (!finite(a) || !finite(b) || !finite(c) || !finite(d)) continue;
      const code = (a > 0 ? 1 : 0) | (b > 0 ? 2 : 0) | (c > 0 ? 4 : 0) | (d > 0 ? 8 : 0);
      if (code === 0 || code === 15) continue;
      const [S, E, N, W] = [2 * k, 2 * (k + 1) + 1, 2 * (k + w), 2 * k + 1];
      const mid = code === 5 || code === 10 ? F(x0 + (i + 0.5) * dx, y0 + (j + 0.5) * dy) > 0 : false;
      switch (code) {
        case 1: case 14: link(W, S); break;
        case 2: case 13: link(S, E); break;
        case 3: case 12: link(W, E); break;
        case 4: case 11: link(E, N); break;
        case 6: case 9: link(S, N); break;
        case 7: case 8: link(W, N); break;
        case 5: if (mid) { link(W, N); link(S, E); } else { link(W, S); link(E, N); } break;
        case 10: if (mid) { link(W, S); link(E, N); } else { link(W, N); link(S, E); } break;
      }
    }
  }
  const runs: Pt[][] = [];
  const walk = (from: number) => {
    const run: Pt[] = [cross(from)!];
    let at = from;
    for (;;) {
      const to = next.get(at)?.pop();
      if (to === undefined) break;
      const back = next.get(to)!;
      back.splice(back.indexOf(at), 1);
      run.push(cross(to)!);
      at = to;
    }
    if (run.length > 1) runs.push(run);
  };
  for (const [id, l] of next) if (l.length === 1) walk(id); // open lines from an end
  for (const [id, l] of next) if (l.length) walk(id); // closed ones
  return runs;
}

/** Where F is at least zero, as closed shapes that fit together without gaps. */
export function region(F: F2, g: Grid): Pt[][] {
  const { x0, y0, dx, dy, nx, ny } = g;
  const w = nx + 1;
  const v = new Float64Array(w * (ny + 1));
  for (let j = 0; j <= ny; j++) for (let i = 0; i <= nx; i++) {
    const f = F(x0 + i * dx, y0 + j * dy);
    v[j * w + i] = Number.isNaN(f) ? -Infinity : f;
  }
  const out: Pt[][] = [];
  const part = (a: number, b: number) => (!finite(a) || !finite(b) ? 0.5 : a / (a - b));
  for (let j = 0; j < ny; j++) {
    const y = y0 + j * dy;
    let full = -1;
    const close = (i: number) => {
      if (full >= 0) out.push([[x0 + full * dx, y], [x0 + i * dx, y], [x0 + i * dx, y + dy], [x0 + full * dx, y + dy]]);
      full = -1;
    };
    for (let i = 0; i < nx; i++) {
      const k = j * w + i;
      const q = [v[k]!, v[k + 1]!, v[k + w + 1]!, v[k + w]!];
      const inside = q.filter((f) => f >= 0).length;
      if (inside === 4) {
        if (full < 0) full = i;
        continue;
      }
      close(i);
      if (!inside) continue;
      const x = x0 + i * dx;
      const c: Pt[] = [[x, y], [x + dx, y], [x + dx, y + dy], [x, y + dy]];
      const poly: Pt[] = [];
      for (let m = 0; m < 4; m++) {
        const [a, b] = [q[m]!, q[(m + 1) % 4]!];
        const [p, r] = [c[m]!, c[(m + 1) % 4]!];
        if (a >= 0) poly.push(p);
        if (a >= 0 !== b >= 0) {
          const t = part(a, b);
          poly.push([p[0] + t * (r[0] - p[0]), p[1] + t * (r[1] - p[1])]);
        }
      }
      out.push(poly);
    }
    close(nx);
  }
  return out;
}

// ---------------------------------------------------------------------------------------------------
// Integrals

// Gauss–Kronrod, 7 and 15 points.
const GK_X = [0.991455371120812639206854697526329, 0.949107912342758524526189684047851, 0.864864423359769072789712788640926, 0.741531185599394439863864773280788, 0.586087235467691130294144745693910, 0.405845151377397166906606412076961, 0.207784955007898467600689403773245, 0];
const GK_K = [0.022935322010529224963732008058970, 0.063092092629978553290700663189204, 0.104790010322250183839876322541518, 0.140653259715525918745189590510238, 0.169004726639267902826583426598550, 0.190350578064785409913256402421014, 0.204432940075298892414161999234649, 0.209482141084727828012999174891714];
const GK_G = [0.129484966168869693270611432679082, 0.279705391489276667901467771423780, 0.381830050505118944950369775488975, 0.417959183673469387755102040816327];

/** The integral of f from a to b, or NaN where it isn't defined or doesn't exist (1/x across 0). */
export function integral(f: F1, a: number, b: number): number {
  if (!finite(a) || !finite(b)) return infinite(f, a, b);
  if (a === b) return 0;
  if (a > b) return -integral(f, b, a);
  let bad = 0;
  const rule = (p: number, q: number) => {
    const [c, h] = [(p + q) / 2, (q - p) / 2];
    let [k, g] = [0, 0];
    for (let i = 0; i < 8; i++) {
      const x = GK_X[i]!;
      let s = 0;
      for (const y of x === 0 ? [f(c)] : [f(c - h * x), f(c + h * x)]) {
        if (finite(y)) s += y;
        else bad++;
      }
      k += GK_K[i]! * s;
      if (i % 2) g += GK_G[(i - 1) / 2]! * s;
    }
    return { p, q, v: k * h, e: Math.abs(k - g) * h };
  };
  // Many parts to start with, so a narrow peak isn't overlooked.
  const N = 200;
  const list = Array.from({ length: N }, (_, i) => rule(a + ((b - a) * i) / N, a + ((b - a) * (i + 1)) / N));
  let err = Infinity;
  let total = 0;
  for (let n = 0; n < 1200; n++) {
    total = 0;
    err = 0;
    let worst = 0;
    list.forEach((s, i) => {
      total += s.v;
      err += s.e;
      if (s.e > list[worst]!.e) worst = i;
    });
    if (err <= Math.max(1e-13, Math.abs(total) * 1e-11)) break;
    const s = list[worst]!;
    const m = (s.p + s.q) / 2;
    if (!(m > s.p && m < s.q)) break;
    list.splice(worst, 1, rule(s.p, m), rule(m, s.q));
  }
  // Holes at single points are fine, stretches without a value aren't.
  if (bad > 40) return NaN;
  return finite(total) && err <= Math.max(1e-7, Math.abs(total) * 1e-6) ? total : NaN;
}

/** With an end at infinity: x = t / (1 − t²). */
function infinite(f: F1, a: number, b: number): number {
  if (Number.isNaN(a) || Number.isNaN(b)) return NaN;
  const to = (x: number) => (x === Infinity ? 1 : x === -Infinity ? -1 : x === 0 ? 0 : (Math.sqrt(1 + 4 * x * x) - 1) / (2 * x));
  return integral((t) => {
    const d = 1 - t * t;
    const v = f(t / d);
    return v === 0 ? 0 : (v * (1 + t * t)) / (d * d);
  }, to(a), to(b));
}

// ---------------------------------------------------------------------------------------------------
// Slopes, roots, turning points

/** The slope of f at x; ±Infinity where the tangent is vertical, NaN at a corner, a jump or a gap. */
export function slopeAt(f: F1, x: number): number {
  const y = f(x);
  if (!finite(y)) return NaN;
  const s = Math.max(1, Math.abs(x));
  /** One-sided, better with each halving (Richardson). */
  const side = (dir: number) => {
    let h = 1e-2 * s * dir;
    const t: number[] = [];
    let best = NaN;
    let err = Infinity;
    for (let i = 0; i < 11; i++, h /= 2) {
      let cur = (f(x + h) - y) / h;
      for (let k = 0; k < i; k++) {
        const old = t[k]!;
        t[k] = cur;
        const next = cur + (cur - old) / (2 ** (k + 1) - 1);
        const e = Math.max(Math.abs(next - cur), Math.abs(next - old));
        if (e < err) [err, best] = [e, next];
        cur = next;
      }
      t[i] = cur;
    }
    return { v: best, err };
  };
  // Both sides together where that works: more digits.
  const central = (h: number) => (-f(x + 2 * h) + 8 * f(x + h) - 8 * f(x - h) + f(x - 2 * h)) / (12 * h);
  const [p, q] = [central(1e-3 * s), central(5e-4 * s)];
  // At a corner the two sides cancel; what's left of the bend doesn't shrink with the step.
  const bend = Math.abs(f(x + 1e-6 * s) - 2 * y + f(x - 1e-6 * s)) / (1e-6 * s);
  if (finite(p) && finite(q) && bend < 1e-3 * Math.max(1, Math.abs(q)) && Math.abs(p - q) <= 1e-7 * Math.max(1, Math.abs(q))) return q;
  const [l, r] = [side(-1), side(1)];
  const steep = (d: number) => {
    const [u, v] = [(f(x + d * 1e-6 * s) - y) / (d * 1e-6 * s), (f(x + d * 1e-9 * s) - y) / (d * 1e-9 * s)];
    return finite(u) && finite(v) && Math.abs(v) > 1e3 && Math.abs(v) > 8 * Math.abs(u) ? Math.sign(v) * Infinity : NaN;
  };
  const [sl, sr] = [steep(-1), steep(1)];
  if (!Number.isNaN(sl) || !Number.isNaN(sr)) return sl === sr ? sl : NaN;
  // At the end of the domain one side is all there is.
  if (!finite(f(x + 1e-6 * s))) return l.v;
  if (!finite(f(x - 1e-6 * s))) return r.v;
  return Math.abs(l.v - r.v) <= 1e-4 * Math.max(1, Math.abs(l.v)) ? (l.v + r.v) / 2 : NaN;
}

/** Within rounding of a round number: that number. */
export function tidy(v: number, scale = 1): number {
  const r = Number(v.toPrecision(9));
  return Math.abs(r) < scale * 1e-9 ? 0 : r;
}

/** Where f is zero between a and b, touching ones (x² at 0) included; poles aren't. */
export function roots(f: F1, a: number, b: number, n = 1200): number[] {
  const out: number[] = [];
  const add = (x: number) => {
    const t = tidy(x, b - a);
    if (!out.some((o) => Math.abs(o - t) < (b - a) * 1e-6)) out.push(t);
  };
  const xs = Array.from({ length: n + 1 }, (_, i) => (i === n ? b : a + ((b - a) * i) / n));
  const ys = xs.map(f);
  const size = Math.max(...ys.filter(finite).map(Math.abs).sort((p, q) => p - q).slice(0, Math.ceil(n * 0.7)), 1e-300);
  // Zero all along: no single places.
  if (ys.filter((y) => y === 0).length > n / 4) return [];
  for (let i = 0; i <= n; i++) {
    const y = ys[i]!;
    if (y === 0) {
      add(xs[i]!);
      continue;
    }
    if (i < n) {
      const z = ys[i + 1]!;
      if (finite(y) && finite(z) && z !== 0 && y > 0 !== z > 0) {
        const r = bisect(f, xs[i]!, xs[i + 1]!, y);
        // Through infinity or across a jump: no root.
        if (Math.abs(f(r)) <= Math.min(Math.abs(y), Math.abs(z)) + size * 1e-9 && Math.abs(f(r)) < size * 1e-6) add(r);
      }
    }
    if (i > 0 && i < n) {
      const [p, q] = [ys[i - 1]!, ys[i + 1]!];
      if (finite(p) && finite(y) && finite(q) && p > 0 === y > 0 && y > 0 === q > 0 && Math.abs(y) <= Math.abs(p) && Math.abs(y) <= Math.abs(q)) {
        const m = turn((x) => Math.abs(f(x)), xs[i - 1]!, xs[i + 1]!);
        if (Math.abs(f(m)) < size * 1e-10) add(tidy(m, b - a) === tidy(xs[i]!, b - a) ? xs[i]! : Number(m.toPrecision(7)));
      }
    }
  }
  return out.sort((p, q) => p - q);
}

function bisect(f: F1, a: number, b: number, fa: number): number {
  for (let i = 0; i < 80; i++) {
    const m = (a + b) / 2;
    if (m === a || m === b) break;
    const v = f(m);
    if (v === 0) return m;
    if (v > 0 === fa > 0) [a, fa] = [m, v];
    else b = m;
  }
  return Math.abs(f(a)) < Math.abs(f(b)) ? a : b;
}

/** Where f is lowest between a and b (one valley). */
function turn(f: F1, a: number, b: number): number {
  const g = 0.3819660112501051;
  let [u, v] = [a + g * (b - a), b - g * (b - a)];
  let [fu, fv] = [f(u), f(v)];
  for (let i = 0; i < 70; i++) {
    if (fu < fv) {
      [b, v, fv] = [v, u, fu];
      u = a + g * (b - a);
      fu = f(u);
    } else {
      [a, u, fu] = [u, v, fv];
      v = b - g * (b - a);
      fv = f(v);
    }
  }
  return (a + b) / 2;
}

/** The highest and lowest points of f's hills and valleys between a and b. */
export function extrema(f: F1, a: number, b: number, n = 1200): Array<{ x: number; y: number; max: boolean }> {
  const out: Array<{ x: number; y: number; max: boolean }> = [];
  const h = (b - a) / n;
  // Off the grid, so a turning point isn't hit exactly by two samples.
  const x = (i: number) => a + (i + 0.0137) * h;
  const y = Array.from({ length: n }, (_, i) => f(x(i)));
  for (let i = 1; i < n - 1; i++) {
    const [p, q, r] = [y[i - 1]!, y[i]!, y[i + 1]!];
    if (!finite(p) || !finite(q) || !finite(r)) continue;
    const s = q > p && q > r ? 1 : q < p && q < r ? -1 : 0;
    if (!s) continue;
    const m0 = turn((u) => -s * f(u), x(i - 1), x(i + 1));
    const m = nicer(f, m0);
    const v = f(m);
    // A pole or a jump looks like a peak from afar; its neighbours give it away.
    if (!finite(v) || Math.abs(v) > 1e3 * (Math.abs(p) + Math.abs(r) + 1e-9) || Math.abs(v - f(m + s * 1e-7 * (b - a))) > 0.3 * (Math.abs(p - q) + Math.abs(r - q))) continue;
    out.push({ x: tidy(m, b - a), y: tidy(v), max: s > 0 });
  }
  return out;
}

/** A turning point is only found to about 8 digits; the round number next to it, if it's as good. */
function nicer(f: F1, x: number): number {
  for (const d of [3, 4, 5, 6, 7]) {
    const r = Number(x.toFixed(d));
    if (Math.abs(r - x) < 1e-7 * Math.max(1, Math.abs(x)) && Math.abs(f(r) - f(x)) <= 1e-12 * Math.max(1, Math.abs(f(x)))) return r;
  }
  return x;
}

/** From a rough place to the exact one where F and G are both zero (Newton; where the curves only touch,
 * with a little damping), or null. */
export function meet(F: F2, G: F2, x: number, y: number, dx: number, dy: number): Pt | null {
  const [x0, y0] = [x, y];
  for (let i = 0; i < 60; i++) {
    const [f, g] = [F(x, y), G(x, y)];
    const [h, k] = [dx * 1e-4, dy * 1e-4];
    const [fx, fy] = [(F(x + h, y) - F(x - h, y)) / (2 * h), (F(x, y + k) - F(x, y - k)) / (2 * k)];
    const [gx, gy] = [(G(x + h, y) - G(x - h, y)) / (2 * h), (G(x, y + k) - G(x, y - k)) / (2 * k)];
    // (JᵀJ + λ) step = Jᵀ(f, g)
    const size = fx * fx + fy * fy + gx * gx + gy * gy;
    const [a, b, c] = [fx * fx + gx * gx + size * 1e-13, fx * fy + gx * gy, fy * fy + gy * gy + size * 1e-13];
    const d = a * c - b * b;
    if (!finite(d) || d === 0) return finite(d) && f === 0 && g === 0 ? [x, y] : null;
    const [p, q] = [fx * f + gx * g, fy * f + gy * g];
    const [u, v] = [(p * c - b * q) / d, (a * q - b * p) / d];
    x -= u;
    y -= v;
    if (Math.abs(x - x0) > dx * 4 || Math.abs(y - y0) > dy * 4) return null;
    if (Math.abs(u) < dx * 1e-11 && Math.abs(v) < dy * 1e-11) return [x, y];
  }
  return finite(x) && finite(y) ? [x, y] : null;
}

// ---------------------------------------------------------------------------------------------------
// Points

export interface Trend {
  slope: number;
  from: number;
  /** Share of the spread that the line explains. */
  r2: number;
}
/** The least-squares line, or null without one. */
export function trendOf(points: Pt[]): Trend | null {
  const n = points.length;
  if (n < 2) return null;
  const mx = points.reduce((s, p) => s + p[0], 0) / n;
  const my = points.reduce((s, p) => s + p[1], 0) / n;
  let [sxx, sxy, syy] = [0, 0, 0];
  for (const [x, y] of points) {
    sxx += (x - mx) ** 2;
    sxy += (x - mx) * (y - my);
    syy += (y - my) ** 2;
  }
  if (!(sxx > 0)) return null;
  const slope = sxy / sxx;
  return { slope, from: my - slope * mx, r2: syy > 0 ? (sxy * sxy) / (sxx * syy) : 1 };
}

// ---------------------------------------------------------------------------------------------------
// Axes

export interface Steps {
  /** Between labels. */
  step: number;
  /** Fine lines per step. */
  fine: number;
  pi: boolean;
}

/** A round step near `span / count`: 1, 2 or 5 times a power of ten, or a simple part of π. */
export function stepFor(span: number, count: number, pi = false): Steps {
  const raw = span / Math.max(1, count);
  if (pi) {
    for (const [m, fine] of [[1 / 12, 1], [1 / 6, 2], [1 / 4, 2], [1 / 2, 2], [1, 2], [2, 2], [4, 4], [8, 4], [16, 4]] as const) if (m * Math.PI >= raw * 0.95) return { step: m * Math.PI, fine, pi: true };
  }
  const p = 10 ** Math.floor(Math.log10(raw));
  for (const [m, fine] of [[1, 5], [2, 4], [5, 5], [10, 5]] as const) if (m * p >= raw * 0.92) return { step: m * p, fine, pi: false };
  return { step: 10 * p, fine: 5, pi: false };
}

export function multiples(lo: number, hi: number, step: number): number[] {
  const out: number[] = [];
  if (!(step > 0) || (hi - lo) / step > 400) return out;
  for (let i = Math.ceil(lo / step - 1e-9); i * step <= hi + step * 1e-9; i++) out.push(i === 0 ? 0 : Number((i * step).toPrecision(14)));
  return out;
}

/** v as a simple multiple of π, "3π/4", or null. */
export function piText(v: number): string | null {
  const q = v / Math.PI;
  for (const d of [1, 2, 3, 4, 6, 8, 12]) {
    const n = Math.round(q * d);
    if (Math.abs(q * d - n) > 1e-7 * Math.max(1, Math.abs(n))) continue;
    if (n === 0) return "0";
    const top = `${n < 0 ? "−" : ""}${Math.abs(n) === 1 ? "" : Math.abs(n)}π`;
    return d === 1 ? top : `${top}/${d}`;
  }
  return null;
}

const plain = Array.from({ length: 16 }, (_, d) => new Intl.NumberFormat("en-US", { maximumFractionDigits: d, useGrouping: false }));
const grouped = Array.from({ length: 16 }, (_, d) => new Intl.NumberFormat("en-US", { maximumFractionDigits: d }));
/** Digits of a number that isn't negative; thousands apart from 10,000 on. */
const digitsOf = (a: number, d: number) => (a >= 10_000 ? grouped : plain)[Math.min(15, d)]!.format(a);

/** A tick's number, with the decimals its step needs. */
export function tickText(v: number, s: Steps): string {
  if (s.pi) return piText(v) ?? "";
  const a = Math.abs(v);
  if (a >= 1e6 || (a > 0 && s.step < 1e-4)) {
    const e = Math.floor(Math.log10(a) + 1e-9);
    const m = Number((v / 10 ** e).toPrecision(4));
    return `${m === 1 ? "" : m === -1 ? "−" : `${String(m).replace("-", "−")}·`}10${[...String(e)].map((c) => "⁰¹²³⁴⁵⁶⁷⁸⁹"["0123456789".indexOf(c)] ?? "⁻").join("")}`;
  }
  const digits = Math.max(0, -Math.floor(Math.log10(s.step) + 1e-9));
  return `${v < 0 ? "−" : ""}${digitsOf(a, digits)}`;
}

/** A number for a label: about `digits` significant ones, no noise, a real minus sign. */
export function short(v: number, digits = 4): string {
  if (!finite(v)) return v > 0 ? "∞" : v < 0 ? "−∞" : "–";
  const r = Math.abs(v) < 1e-10 ? 0 : Number(v.toPrecision(digits));
  const a = Math.abs(r);
  if (a !== 0 && (a >= 1e7 || a < 1e-4)) {
    const e = Math.floor(Math.log10(a) + 1e-12);
    return `${r < 0 ? "−" : ""}${Number((a / 10 ** e).toPrecision(3))}·10${[...String(e)].map((c) => "⁰¹²³⁴⁵⁶⁷⁸⁹"["0123456789".indexOf(c)] ?? "⁻").join("")}`;
  }
  const whole = a >= 10 ** digits ? Math.round(Math.abs(v)) : a;
  return `${r < 0 ? "−" : ""}${digitsOf(whole, 10)}`;
}
