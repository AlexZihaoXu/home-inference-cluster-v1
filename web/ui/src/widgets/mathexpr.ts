// Formulas for drawing (INF-5): a syntax tree in math notation (parseExpr(…, math)) turned into nested
// functions over numbers, so a curve's thousands of points don't walk the tree each time. The functions
// are ours, put together from the tree; no code is generated.
//
// Everything that isn't the curve's own variable (sliders, points, other functions) is worked out once,
// while compiling. There are no loops in a formula, so what a call costs is known beforehand: `cost`
// counts its steps, and one that's too large isn't drawn. What isn't plain arithmetic (sums over lists)
// goes through the interpreter and its budget.

import { evaluate, ExprError, factorial, Fn, HELPERS, isRecord, NONE, normalCdf, normalPdf, parseExpr, toNumber, truthy, type Node, type Run, type Scope, type Value } from "./expr";

/** Values of the variables, by slot. */
type Regs = Float64Array;
type Num = (r: Regs) => number;
interface Part {
  f: Num;
  /** Its value when no variable is in it. */
  fixed: number | null;
  cost: number;
}

/** A formula of `vars.length` variables. */
export interface Compiled {
  (...args: number[]): number;
  cost: number;
  /** It doesn't depend on its variables. */
  fixed: number | null;
  /** The variables it uses. */
  uses: Set<string>;
  /** Made of pieces or steps, so its jumps get end points. */
  stepped: boolean;
  /** It has an angle function of a variable. */
  trig: boolean;
}

const MAX_COST = 4000;
const MAX_PARTS = 6000;
/** A step through the interpreter counts as this many of ours. */
const SLOW = 150;

class NotNumeric extends Error {}

const cdf = (x: number, m?: number, s?: number) => normalCdf(x, m, s);
const F1: Record<string, (x: number) => number> = {
  sin: Math.sin, cos: Math.cos, tan: Math.tan, sec: (x) => 1 / Math.cos(x), csc: (x) => 1 / Math.sin(x), cot: (x) => 1 / Math.tan(x),
  asin: Math.asin, acos: Math.acos, atan: Math.atan, arcsin: Math.asin, arccos: Math.acos, arctan: Math.atan, sinh: Math.sinh, cosh: Math.cosh, tanh: Math.tanh,
  ln: Math.log, log: Math.log10, log2: Math.log2, log10: Math.log10, log1p: Math.log1p, exp: Math.exp, expm1: Math.expm1, sqrt: Math.sqrt, cbrt: Math.cbrt,
  abs: Math.abs, floor: Math.floor, ceil: Math.ceil, trunc: Math.trunc, sign: Math.sign, sgn: Math.sign, round: Math.round, factorial,
};
const FN: Record<string, (...a: number[]) => number> = {
  atan2: (a, b) => Math.atan2(a!, b!), hypot: Math.hypot, pow: (a, b) => a! ** b!, mod: (a, b) => ((a! % b!) + b!) % b!, min: Math.min, max: Math.max,
  normal: (x, m, s) => normalPdf(x!, m, s), normalpdf: (x, m, s) => normalPdf(x!, m, s), normalcdf: (x, m, s) => cdf(x!, m, s),
  // log(x, 2): the base second
  log: (x, b) => Math.log(x!) / Math.log(b!), root: (x, n) => power(x!, 1 / n!),
};
const STEPS = new Set(["floor", "ceil", "trunc", "sign", "sgn", "round"]);
const TRIG = new Set(["sin", "cos", "tan", "sec", "csc", "cot"]);
const CONST: Record<string, number> = { pi: Math.PI, e: Math.E, tau: 2 * Math.PI, inf: Infinity, infinity: Infinity };

/** A real power; an odd root of a negative number is negative, as in x^(1/3). */
export function power(x: number, p: number): number {
  if (x >= 0 || Number.isInteger(p)) return x ** p;
  for (const q of [3, 5, 7, 9]) {
    const n = p * q;
    const k = Math.round(n);
    if (Math.abs(n - k) < 1e-9 && k % q !== 0) return k % 2 === 0 ? (-x) ** p : -((-x) ** p);
  }
  return NaN;
}

/** "f$1": the derivative of f, as parseMath() writes f'. */
const PRIME = /^(.+)\$([12])$/;

/** The slope of f at x, to about ten digits where f is smooth. */
export function derivative(f: (x: number) => number, x: number, order = 1): number {
  const s = Math.max(1, Math.abs(x));
  if (order === 2) {
    const h = 5e-3 * s;
    return (-f(x + 2 * h) + 16 * f(x + h) - 30 * f(x) + 16 * f(x - h) - f(x - 2 * h)) / (12 * h * h);
  }
  const h = 1e-3 * s;
  return (-f(x + 2 * h) + 8 * f(x + h) - 8 * f(x - h) + f(x - 2 * h)) / (12 * h);
}

class Compiler {
  slots = 0;
  parts = 0;
  depth = 0;
  uses = new Set<string>();
  stepped = false;
  trig = false;
  constructor(readonly run: Run) {}

  /** `vars`: names that stand for slots; everything else comes from the scope. */
  node(n: Node, vars: Map<string, number>, scope: Scope): Part {
    if (++this.parts > MAX_PARTS) throw new ExprError("too long to draw");
    if (++this.depth > 150) throw new ExprError("nested too deeply");
    try {
      const p = this.make(n, vars, scope);
      if (p.cost > MAX_COST * 4) throw new ExprError("too much to work out");
      return p;
    } finally {
      this.depth--;
    }
  }

  private number(v: number): Part {
    return { f: () => v, fixed: v, cost: 0 };
  }
  /** One step on top of its parts; done now when they're all fixed. */
  private step(f: Num, ...of: Part[]): Part {
    const fixed = of.every((p) => p.fixed !== null) ? f(new Float64Array(0)) : null;
    if (fixed !== null) return this.number(fixed);
    return { f, fixed, cost: of.reduce((s, p) => s + p.cost, 1) };
  }

  /** A name's value: a slot, a number, or something else. */
  private lookup(name: string, vars: Map<string, number>, scope: Scope): Part | { value: Value } {
    const slot = vars.get(name);
    if (slot !== undefined) {
      this.uses.add(name);
      return { f: (r) => r[slot]!, fixed: null, cost: 1 };
    }
    const v = scope.get(name, this.run);
    if (v !== NONE) return typeof v === "number" || typeof v === "string" || typeof v === "boolean" ? this.number(toNumber(v)) : { value: v };
    if (Object.hasOwn(CONST, name.toLowerCase())) return this.number(CONST[name.toLowerCase()]!);
    // "ax", "xy": single letters next to each other.
    if (name.length > 1 && name.length <= 4 && [...name].every((c) => vars.has(c) || scope.get(c, this.run) !== NONE)) {
      const all = [...name].map((c) => this.lookup(c, vars, scope));
      if (all.every((p): p is Part => "f" in p)) return all.reduce((a, b) => this.times(a, b));
    }
    if (HELPERS.has(name)) return { value: HELPERS.get(name) };
    throw new ExprError(`unknown name "${name.replace(PRIME, (_, f: string, k: string) => f + "'".repeat(Number(k)))}"`);
  }

  private times(a: Part, b: Part): Part {
    const [x, y] = [a.f, b.f];
    if (a.fixed !== null) {
      const k = a.fixed;
      return this.step((r) => k * y(r), a, b);
    }
    return this.step((r) => x(r) * y(r), a, b);
  }

  private raise(a: Part, b: Part): Part {
    const [x, y] = [a.f, b.f];
    const k = b.fixed;
    if (k === 2) return this.step((r) => { const v = x(r); return v * v; }, a, b);
    if (k === 3) return this.step((r) => { const v = x(r); return v * v * v; }, a, b);
    if (k !== null && Number.isInteger(k)) return this.step((r) => x(r) ** k, a, b);
    return this.step((r) => power(x(r), y(r)), a, b);
  }

  private make(n: Node, vars: Map<string, number>, scope: Scope): Part {
    const sub = (m: Node) => this.node(m, vars, scope);
    switch (n.t) {
      case "lit":
        if (typeof n.v === "number" || typeof n.v === "boolean") return this.number(Number(n.v));
        throw new NotNumeric();
      case "id": {
        const p = this.lookup(n.name, vars, scope);
        if ("f" in p) return p;
        throw new NotNumeric(n.name);
      }
      case "un": {
        const a = sub(n.v);
        const x = a.f;
        if (n.op === "-") return this.step((r) => -x(r), a);
        if (n.op === "+") return a;
        if (n.op === "!") return this.step((r) => (x(r) ? 0 : 1), a);
        throw new NotNumeric();
      }
      case "bin": {
        if (n.op === "**") {
          const split = this.lastFactor(n.a, vars, scope);
          if (split) return this.times(split.rest, this.raise(split.last, sub(n.b)));
        }
        const [a, b] = [sub(n.a), sub(n.b)];
        const [x, y] = [a.f, b.f];
        switch (n.op) {
          case "+": return this.step((r) => x(r) + y(r), a, b);
          case "-": return this.step((r) => x(r) - y(r), a, b);
          case "*": return this.times(a, b);
          case "/": return this.step((r) => x(r) / y(r), a, b);
          case "%": return this.step((r) => x(r) % y(r), a, b);
          case "**": return this.raise(a, b);
          case "<": return this.step((r) => (x(r) < y(r) ? 1 : 0), a, b);
          case ">": return this.step((r) => (x(r) > y(r) ? 1 : 0), a, b);
          case "<=": return this.step((r) => (x(r) <= y(r) ? 1 : 0), a, b);
          case ">=": return this.step((r) => (x(r) >= y(r) ? 1 : 0), a, b);
          case "==": case "===": return this.step((r) => (x(r) === y(r) ? 1 : 0), a, b);
          case "!=": case "!==": return this.step((r) => (x(r) !== y(r) ? 1 : 0), a, b);
        }
        throw new NotNumeric();
      }
      case "log": {
        const [a, b] = [sub(n.a), sub(n.b)];
        const [x, y] = [a.f, b.f];
        if (n.op === "&&") return this.step((r) => (x(r) ? y(r) : 0), a, b);
        if (n.op === "||") return this.step((r) => x(r) || y(r), a, b);
        return this.step((r) => { const v = x(r); return Number.isNaN(v) ? y(r) : v; }, a, b);
      }
      case "cond": {
        const c = sub(n.c);
        if (c.fixed !== null) return sub(c.fixed ? n.a : n.b);
        this.stepped = true;
        const [a, b] = [sub(n.a), sub(n.b)];
        const [q, x, y] = [c.f, a.f, b.f];
        return this.step((r) => (q(r) ? x(r) : y(r)), c, a, b);
      }
      case "get": {
        // P.x, Math.PI, or anything fixed the interpreter can read
        if (n.o.t === "id" && n.o.name === "Math" && typeof n.key === "string") return this.number(toNumber(evaluate(n, scope, this.run)));
        const v = evaluate(n, scope, this.run);
        if (typeof v === "number" || typeof v === "string") return this.number(toNumber(v));
        throw new NotNumeric();
      }
      case "call":
        return this.call(n, vars, scope);
    }
    throw new NotNumeric();
  }

  /** a(x - 1)^2 and ax^2 read as a·(x - 1)² and a·x²: what's before the last factor, and that factor. */
  private lastFactor(n: Node, vars: Map<string, number>, scope: Scope): { rest: Part; last: Part } | null {
    if (n.t === "id" && n.name.length > 1 && !vars.has(n.name) && scope.get(n.name, this.run) === NONE && !HELPERS.has(n.name) && !Object.hasOwn(CONST, n.name.toLowerCase())) {
      const last = n.name.slice(-1);
      if (n.name.length > 4 || ![...n.name].every((c) => vars.has(c) || scope.get(c, this.run) !== NONE)) return null;
      return { rest: this.node({ t: "id", name: n.name.slice(0, -1) }, vars, scope), last: this.node({ t: "id", name: last }, vars, scope) };
    }
    if (n.t === "call" && n.args.length === 1) {
      const f = this.factor(n.f, vars, scope);
      if (f) return { rest: f, last: this.node(n.args[0]!.v, vars, scope) };
    }
    return null;
  }

  /** What's called, if it's a number (then it's a factor), else null. */
  private factor(f: Node, vars: Map<string, number>, scope: Scope): Part | null {
    if (f.t === "id") {
      if (!vars.has(f.name) && scope.get(f.name, this.run) === NONE && (F1[f.name] || FN[f.name] || PRIME.test(f.name) || HELPERS.get(f.name) instanceof Fn)) return null;
      const p = this.lookup(f.name, vars, scope);
      return "f" in p ? p : null;
    }
    if (f.t === "get") {
      const v = f.o.t === "id" && f.o.name === "Math" ? null : evaluate(f, scope, this.run);
      return typeof v === "number" ? this.number(v) : null;
    }
    // a(x - 1)(x + 2)
    if (f.t === "call") return this.call(f, vars, scope);
    return null;
  }

  private call(n: Extract<Node, { t: "call" }>, vars: Map<string, number>, scope: Scope): Part {
    const k = this.factor(n.f, vars, scope);
    if (k) {
      if (n.args.length !== 1) throw new ExprError("a number can't be called");
      return this.times(k, this.node(n.args[0]!.v, vars, scope));
    }
    let name = n.f.t === "id" ? n.f.name : n.f.t === "get" && n.f.o.t === "id" && n.f.o.name === "Math" && typeof n.f.key === "string" ? n.f.key : "";
    // Math.log is the natural one.
    if (n.f.t === "get" && name === "log") name = "ln";
    const own = n.f.t === "id" ? scope.get(name, this.run) : NONE;
    const prime = own === NONE ? PRIME.exec(name) : null;
    if (prime) {
      const g = scope.get(prime[1]!, this.run);
      if (!(g instanceof Fn) || n.args.length !== 1) throw new ExprError(`unknown function "${prime[1]}'"`);
      const at = this.node(n.args[0]!.v, vars, scope);
      const slot = this.slots++;
      const body = this.apply(g, [{ f: (r) => r[slot]!, fixed: null, cost: 1 }]);
      const [x, y] = [at.f, body.f];
      const order = Number(prime[2]);
      const p = this.step((r) => derivative((u) => { r[slot] = u; return y(r); }, x(r), order), at, { ...body, fixed: at.fixed === null ? null : 0 });
      // Fixed: worked out with registers of its own.
      return at.fixed === null ? { ...p, cost: at.cost + body.cost * 5 } : this.number(derivative((u) => { const r = new Float64Array(this.slots); r[slot] = u; return y(r); }, at.fixed, order));
    }
    const args = () => n.args.map((a) => (a.spread ? this.fail() : this.node(a.v, vars, scope)));
    if (own instanceof Fn) return this.apply(own, args());
    if (own !== NONE) throw new ExprError(`"${name}" isn't a function`);
    if (n.args.length === 1 && Object.hasOwn(F1, name)) {
      const a = args()[0]!;
      const [f, x] = [F1[name]!, a.f];
      if (a.fixed === null) {
        if (STEPS.has(name)) this.stepped = true;
        if (TRIG.has(name)) this.trig = true;
      }
      return this.step((r) => f(x(r)), a);
    }
    if (Object.hasOwn(FN, name)) {
      const all = args();
      const f = FN[name]!;
      const fs = all.map((a) => a.f);
      const [x, y, z] = fs;
      if (fs.length === 1) return this.step((r) => f(x!(r)), ...all);
      if (fs.length === 2) return this.step((r) => f(x!(r), y!(r)), ...all);
      if (fs.length === 3) return this.step((r) => f(x!(r), y!(r), z!(r)), ...all);
      return this.step((r) => f(...fs.map((g) => g(r))), ...all);
    }
    if (name === "round" && n.args.length === 2) this.fail();
    if (!HELPERS.has(name) && n.f.t === "id") throw new ExprError(`unknown function "${name}"`);
    throw new NotNumeric();
  }
  private fail(): never {
    throw new NotNumeric();
  }

  /** A function of the widget with these arguments. */
  private apply(g: Fn, args: Part[]): Part {
    if (g.def) {
      if (args.length < g.def.params.length) throw new ExprError("not enough arguments");
      // Its arguments are worked out once, into slots of their own.
      const inner = new Map<string, number>();
      const set: Array<[number, Num]> = [];
      let cost = 1;
      const names = this.uses;
      this.uses = new Set();
      const known: Array<[string, Value]> = [];
      g.def.params.forEach((p, i) => {
        const a = args[i]!;
        if (a.fixed !== null) return void known.push([p, a.fixed]);
        const slot = this.slots++;
        inner.set(p, slot);
        set.push([slot, a.f]);
        cost += a.cost;
      });
      const outer = g.def.scope;
      const fixed = new Map(known);
      const body = this.part(g.def.body, inner, known.length ? { get: (k, run) => (fixed.has(k) ? fixed.get(k) : outer.get(k, run)) } : outer);
      this.uses = names;
      if (body.fixed !== null) return body;
      const f = body.f;
      if (set.length === 1) {
        const [s, x] = set[0]!;
        return { f: (r) => { r[s] = x(r); return f(r); }, fixed: null, cost: cost + body.cost };
      }
      return { f: (r) => { const v = set.map(([, x]) => x(r)); set.forEach(([s], i) => (r[s] = v[i]!)); return f(r); }, fixed: null, cost: cost + body.cost };
    }
    // One with statements: through the interpreter.
    const run = this.run;
    const fs = args.map((a) => a.f);
    const f: Num = (r) => toNumber(run.call(g, fs.map((x) => x(r))));
    const p = this.step(f, ...args);
    return p.fixed !== null ? p : { ...p, cost: p.cost + SLOW };
  }

  /** A tree, by our functions or, where it isn't plain arithmetic, by the interpreter. */
  part(n: Node, vars: Map<string, number>, scope: Scope): Part {
    const uses = new Set(this.uses);
    try {
      return this.node(n, vars, scope);
    } catch (e) {
      if (!(e instanceof NotNumeric)) throw e;
    }
    this.uses = uses;
    const run = this.run;
    const used = new Set<string>();
    let regs: Regs | null = null;
    const inner: Scope = {
      get: (k, r) => {
        const slot = vars.get(k);
        if (slot === undefined) return scope.get(k, r);
        used.add(k);
        return regs ? regs[slot] : 1;
      },
    };
    const f: Num = (r) => {
      regs = r;
      const v = evaluate(n, inner, run);
      return typeof v === "number" || typeof v === "boolean" ? Number(v) : NaN;
    };
    const first = evaluate(n, inner, run); // which variables it needs, and whether it works at all
    if (typeof first !== "number" && typeof first !== "boolean") throw new ExprError("not a number");
    for (const k of used) this.uses.add(k);
    return used.size ? { f, fixed: null, cost: SLOW } : this.number(Number(first));
  }
}

/** Throws ExprError when it can't be worked out. */
export function compile(n: Node, vars: readonly string[], scope: Scope, run: Run): Compiled {
  const c = new Compiler(run);
  c.slots = vars.length;
  const p = c.part(n, new Map(vars.map((v, i) => [v, i])), scope);
  if (p.cost > MAX_COST) throw new ExprError("too much to work out");
  const r = new Float64Array(c.slots);
  const f = p.f;
  const call = p.fixed !== null ? () => p.fixed! : vars.length === 1 ? (a: number) => ((r[0] = a), f(r)) : (a: number, b: number) => ((r[0] = a), (r[1] = b), f(r));
  return Object.assign(call as (...a: number[]) => number, { cost: p.cost, fixed: p.fixed, uses: c.uses, stepped: c.stepped, trig: c.trig });
}

/** A formula's value where no variable is left; throws when one is. */
export function valueOf(n: Node, scope: Scope, run: Run): number {
  const v = compile(n, [], scope, run).fixed;
  if (v === null) throw new ExprError("not a number");
  return v;
}

/** A function defined by a graph's line, f(x) = …, for every expression of the widget. */
export function mathFn(params: string[], body: Node, scope: Scope): Fn {
  let made: { run: Run; f: Compiled } | null = null;
  return new Fn((args, run) => {
    if (made?.run !== run) made = { run, f: compile(body, params, scope, run) };
    run.spend(made.f.cost + 5);
    return made.f(...params.map((_, i) => toNumber(args[i])));
  }, { params, body, scope });
}

/** The names in a formula that nothing defines: what it's a function of. */
export function freeNames(n: Node, scope: Scope, run: Run): Set<string> {
  const out = new Set<string>();
  const walk = (m: unknown): void => {
    if (Array.isArray(m)) return m.forEach(walk);
    if (typeof m !== "object" || m === null) return;
    const o = m as Node;
    if (o.t === "id") {
      if (scope.get(o.name, run) === NONE && !HELPERS.has(o.name) && !Object.hasOwn(F1, o.name) && !Object.hasOwn(FN, o.name) && !Object.hasOwn(CONST, o.name) && !PRIME.test(o.name) && o.name !== "Math") {
        // "xy" is x and y
        if (o.name.length > 1 && o.name.length <= 4 && /^[a-z]+$/.test(o.name) && /[xy]/.test(o.name)) for (const c of o.name) { if (scope.get(c, run) === NONE) out.add(c); }
        else out.add(o.name);
      }
      return;
    }
    if (o.t === "fn") return;
    Object.values(o).forEach(walk);
  };
  walk(n);
  return out;
}

const GREEK = "alpha|beta|gamma|delta|epsilon|theta|lambda|mu|omega|phi|pi|rho|sigma|tau|varphi";

/** What the model writes from habit → our notation: Unicode signs, a little LaTeX, f'(x), 30°. */
export function mathSource(src: string): string {
  let s = src.replace(/\$/g, "").replace(/\\left|\\right|\\,|\\;|\\!/g, "").replace(/\\(?:cdot|times)/g, "*").replace(/\\leq?(?![a-z])/g, "<=").replace(/\\geq?(?![a-z])/g, ">=");
  for (let i = 0; i < 4; i++) {
    s = s.replace(/\\[dt]?frac\s*\{([^{}]*)\}\s*\{([^{}]*)\}/g, "(($1)/($2))").replace(/\\sqrt\s*\{([^{}]*)\}/g, "sqrt($1)").replace(/\^\s*\{([^{}:]*)\}/g, "^($1)");
  }
  return s
    .replace(new RegExp(`\\\\(sin|cos|tan|sec|csc|cot|ln|log|exp|arcsin|arccos|arctan|sinh|cosh|tanh|min|max|${GREEK})(?![a-z])`, "g"), "$1 ")
    .replace(/²/g, "^2").replace(/³/g, "^3").replace(/⁴/g, "^4").replace(/⁻¹/g, "^(-1)").replace(/·|⋅|∗/g, "*").replace(/π/g, " pi ").replace(/θ/g, " theta ").replace(/∞/g, " inf ")
    .replace(/√\s*\(/g, "sqrt(").replace(/√\s*([\w.]+)/g, "sqrt($1)")
    .replace(/(\d+(?:\.\d+)?|\)|[A-Za-z]\w*)\s*(?:°|\bdeg\b)/g, "$1*(pi/180)")
    .replace(/([A-Za-z]\w*)('{1,2}|’{1,2})\s*\(/g, (_, f: string, p: string) => `${f}$${p.length}(`)
    .replace(/\btheta\b/g, "theta").trim();
}

/** Parse a formula in math notation. Throws ExprError. */
export const parseMath = (src: string): Node => parseExpr(mathSource(src), 0, true);

/** A value as a point: [1, 2] or { x, y }. */
export function asPoint(v: Value): [number, number] | null {
  const p = Array.isArray(v) && v.length >= 2 ? [toNumber(v[0]), toNumber(v[1])] : isRecord(v) && Object.hasOwn(v, "x") && Object.hasOwn(v, "y") ? [toNumber(v.x), toNumber(v.y)] : null;
  return p && Number.isFinite(p[0]) && Number.isFinite(p[1]) ? [p[0]!, p[1]!] : null;
}
export { truthy };
