// A small, safe interpreter for the expressions in widgets (INF-5): the parts of JavaScript the model
// uses for arithmetic, text and lists, evaluated by walking a syntax tree. No eval, no Function.
//
// What keeps it safe:
//   - Values are only numbers, strings, booleans, null/undefined, arrays, plain records without a
//     prototype, and our own function objects (Fn). A real JavaScript function or object of the page
//     never enters, so there is nothing to escape to.
//   - Names resolve to the widget's variables and a fixed list of helpers; there are no globals.
//   - Members: list items, a record's own keys, `length`, and the methods in METHODS. Everything else
//     ("constructor", "__proto__", …) is undefined.
//   - Every step costs budget; making long lists or strings costs in proportion to their size. A loop
//     that's too long, a list that's too big or nesting that's too deep stops with an ExprError.

export class ExprError extends Error {}

export type Node =
  | { t: "lit"; v: string | number | boolean | null | undefined }
  | { t: "tpl"; parts: Array<string | Node> }
  | { t: "id"; name: string }
  | { t: "arr"; items: Array<{ spread: boolean; v: Node }> }
  | { t: "obj"; props: Array<{ key: string | Node; v: Node } | { spread: Node }> }
  | { t: "fn"; params: Pattern[]; body: Node | Stmt[] }
  | { t: "get"; o: Node; key: string | Node; opt: boolean }
  | { t: "call"; f: Node; args: Array<{ spread: boolean; v: Node }>; opt: boolean }
  | { t: "un"; op: string; v: Node }
  | { t: "bin"; op: string; a: Node; b: Node }
  | { t: "log"; op: string; a: Node; b: Node }
  | { t: "cond"; c: Node; a: Node; b: Node };

export type Pattern =
  | { t: "name"; name: string; def?: Node }
  | { t: "list"; items: Array<Pattern | null>; rest?: string; def?: Node }
  | { t: "rec"; props: Array<{ key: string; p: Pattern }>; def?: Node };

/** Statements, only inside an arrow function's braces. */
export type Stmt =
  | { t: "let"; p: Pattern; v: Node | null }
  | { t: "set"; name: string; op: string; v: Node }
  | { t: "expr"; v: Node }
  | { t: "if"; c: Node; a: Stmt[]; b: Stmt[] }
  | { t: "for"; init: Stmt[]; c: Node | null; next: Stmt[]; body: Stmt[] }
  | { t: "of"; p: Pattern; list: Node; body: Stmt[] }
  | { t: "ret"; v: Node | null }
  | { t: "break" }
  | { t: "continue" };

const MAX_SOURCE = 20_000;
const MAX_NESTING = 60;

// ---------------------------------------------------------------------------------------------------
// Tokens

type Tok =
  | { k: "num"; v: number; at: number; nl: boolean }
  | { k: "str"; v: string; at: number; nl: boolean }
  | { k: "tpl"; parts: Array<string | Node>; at: number; nl: boolean }
  | { k: "id"; v: string; at: number; nl: boolean }
  | { k: "op"; v: string; at: number; nl: boolean }
  | { k: "end"; v: ""; at: number; nl: boolean };

const OPS = [
  "===", "!==", "**=", "...", "&&=", "||=", "??=",
  "=>", "==", "!=", "<=", ">=", "&&", "||", "??", "?.", "**", "++", "--", "+=", "-=", "*=", "/=", "%=",
  "+", "-", "*", "/", "%", "^", "<", ">", "=", "!", "?", ":", ",", ".", ";", "(", ")", "[", "]", "{", "}",
];
/** In math notation "|" is the bar of |x| ("or" is the word). */
const MATH_OPS = [...OPS.filter((o) => o !== "||" && o !== "||="), "|"];
const ID_START = /[A-Za-z_$\u00aa-\uffff]/;
const ID_PART = /[\w$\u00aa-\uffff]/;
/** Typographic characters the model may write for the operators. */
const LOOKALIKE: Record<string, string> = { "×": "*", "÷": "/", "−": "-", "≤": "<=", "≥": ">=", "≠": "!=" };

const ESCAPES: Record<string, string> = { n: "\n", t: "\t", r: "\r", b: "\b", f: "\f", v: "\v", "0": "\0" };

function readEscape(s: string, i: number): [string, number] {
  const c = s[i] ?? "";
  if (c === "u" || c === "x") {
    const m = c === "x" ? /^x([0-9a-f]{2})/i.exec(s.slice(i, i + 3)) : /^u(?:([0-9a-f]{4})|\{([0-9a-f]{1,6})\})/i.exec(s.slice(i, i + 10));
    if (m) {
      const code = parseInt(m[1] ?? m[2] ?? "", 16);
      if (code <= 0x10ffff) return [String.fromCodePoint(code), i + m[0].length];
    }
  }
  if (c === "\n") return ["", i + 1];
  return [ESCAPES[c] ?? c, i + 1];
}

function tokenize(s: string, depth: number, math = false): Tok[] {
  const ops = math ? MATH_OPS : OPS;
  if (s.length > MAX_SOURCE) throw new ExprError("expression too long");
  const out: Tok[] = [];
  let i = 0;
  let nl = false;
  const push = (t: { k: string; v?: unknown; parts?: unknown }, at: number) => {
    out.push({ ...t, at, nl } as Tok);
    nl = false;
  };
  while (i < s.length) {
    const c = s[i]!;
    if (c === "\n") nl = true;
    if (/\s/.test(c)) {
      i++;
      continue;
    }
    if (c === "/" && s[i + 1] === "/") {
      while (i < s.length && s[i] !== "\n") i++;
      continue;
    }
    if (c === "/" && s[i + 1] === "*") {
      const e = s.indexOf("*/", i + 2);
      if (e < 0) throw new ExprError("open comment");
      i = e + 2;
      continue;
    }
    const at = i;
    if (/[0-9]/.test(c) || (c === "." && /[0-9]/.test(s[i + 1] ?? ""))) {
      const m = /^(?:0x[0-9a-f]+|(?:\d[\d_]*)?\.?\d*(?:e[+-]?\d+)?)/i.exec(s.slice(i, i + 40))!;
      const v = Number(m[0].replace(/_/g, ""));
      if (Number.isNaN(v)) throw new ExprError(`bad number ${m[0]}`);
      i += m[0].length;
      push({ k: "num", v }, at);
      continue;
    }
    if (c === '"' || c === "'" || c === "“" || c === "‘") {
      const close = c === "“" ? "”" : c === "‘" ? "’" : c;
      let v = "";
      i++;
      for (;;) {
        if (i >= s.length) throw new ExprError("open string");
        if (s[i] === close) break;
        if (s[i] === "\\") {
          const [e, n] = readEscape(s, i + 1);
          v += e;
          i = n;
        } else v += s[i++];
      }
      i++;
      push({ k: "str", v }, at);
      continue;
    }
    if (c === "`") {
      const parts: Array<string | Node> = [];
      let v = "";
      i++;
      for (;;) {
        if (i >= s.length) throw new ExprError("open template");
        if (s[i] === "`") break;
        if (s[i] === "\\") {
          const [e, n] = readEscape(s, i + 1);
          v += e;
          i = n;
        } else if (s[i] === "$" && s[i + 1] === "{") {
          const e = matchBrace(s, i + 1);
          if (e < 0) throw new ExprError("open template");
          if (v) parts.push(v);
          v = "";
          parts.push(parseExpr(s.slice(i + 2, e), depth + 1));
          i = e + 1;
        } else v += s[i++];
      }
      i++;
      if (v || parts.length === 0) parts.push(v);
      push({ k: "tpl", parts }, at);
      continue;
    }
    if (ID_START.test(c) && !LOOKALIKE[c]) {
      let j = i + 1;
      while (j < s.length && ID_PART.test(s[j]!) && !LOOKALIKE[s[j]!]) j++;
      push({ k: "id", v: s.slice(i, j) }, at);
      i = j;
      continue;
    }
    if (LOOKALIKE[c]) {
      push({ k: "op", v: LOOKALIKE[c] }, at);
      i++;
      continue;
    }
    const op = ops.find((o) => s.startsWith(o, i));
    if (!op) throw new ExprError(`unexpected "${c}"`);
    // "a ?.5 : 1" is a condition, not optional chaining.
    if (op === "?." && /[0-9]/.test(s[i + 2] ?? "")) {
      push({ k: "op", v: "?" }, at);
      i++;
      continue;
    }
    push({ k: "op", v: op === "^" ? "**" : op }, at);
    i += op.length;
  }
  out.push({ k: "end", v: "", at: s.length, nl });
  return out;
}

/** The index of the brace that closes the one at `open`, or -1 while it's still open. Knows strings,
 * templates and comments. */
export function matchBrace(s: string, open: number): number {
  let depth = 0;
  let i = open;
  while (i < s.length) {
    const c = s[i]!;
    if (c === "{" || c === "[" || c === "(") depth++;
    else if (c === "}" || c === "]" || c === ")") {
      depth--;
      if (depth <= 0) return i;
    } else if (c === '"' || c === "'") {
      i++;
      while (i < s.length && s[i] !== c) i += s[i] === "\\" ? 2 : 1;
      if (i >= s.length) return -1;
    } else if (c === "`") {
      i++;
      while (i < s.length && s[i] !== "`") {
        if (s[i] === "\\") i += 2;
        else if (s[i] === "$" && s[i + 1] === "{") {
          const e = matchBrace(s, i + 1);
          if (e < 0) return -1;
          i = e + 1;
        } else i++;
      }
      if (i >= s.length) return -1;
    } else if (c === "/" && s[i + 1] === "*") {
      const e = s.indexOf("*/", i + 2);
      if (e < 0) return -1;
      i = e + 1;
    }
    i++;
  }
  return -1;
}

// ---------------------------------------------------------------------------------------------------
// Parser (precedence climbing)

const BINARY: Record<string, number> = {
  "??": 1, "||": 2, "&&": 3, "==": 5, "!=": 5, "===": 5, "!==": 5,
  "<": 6, ">": 6, "<=": 6, ">=": 6, in: 6, "+": 7, "-": 7, "*": 8, "/": 8, "%": 8,
};
const RESERVED = new Set(["function", "class", "this", "import", "await", "async", "yield", "delete", "void", "super", "while", "do", "switch", "throw", "try", "var", "instanceof"]);

/** Functions that math notation also writes without parentheses: sin x, sin^2 x, ln x. */
const NAMED = new Set(["sin", "cos", "tan", "sec", "csc", "cot", "asin", "acos", "atan", "arcsin", "arccos", "arctan", "sinh", "cosh", "tanh", "ln", "log", "exp", "sqrt", "cbrt", "abs"]);
const INVERSE: Record<string, string> = { sin: "asin", cos: "acos", tan: "atan" };
const callOf = (name: string, v: Node): Node => ({ t: "call", f: { t: "id", name }, args: [{ spread: false, v }], opt: false });
const COMPARE = 6;

/**
 * `math`: the notation of a graph's lines instead of JavaScript's. On top of the usual operators it has
 * 2x and 2(x + 1) as products, |x|, sin x and sin^2 x, 0 <= x <= 3, "and"/"or", n!, and
 * {x < 0: -x, x^2} for a function in pieces. Which of a(x) is a call and which a product is only known
 * with the names' values: see compile() in mathexpr.ts.
 */
class Parser {
  private i = 0;
  private depth: number;
  /** Inside |…|, where the next bar closes it. */
  private bars = false;
  constructor(private readonly toks: Tok[], depth: number, private readonly math = false) {
    this.depth = depth;
  }

  private get tok(): Tok {
    return this.toks[this.i]!;
  }
  private is(v: string): boolean {
    return this.tok.k === "op" && this.tok.v === v;
  }
  private word(v: string): boolean {
    return this.tok.k === "id" && this.tok.v === v;
  }
  private eat(v: string): boolean {
    if (!this.is(v)) return false;
    this.i++;
    return true;
  }
  private need(v: string) {
    if (!this.eat(v)) throw new ExprError(`expected "${v}" at ${this.tok.at}`);
  }
  private name(): string {
    const t = this.tok;
    if (t.k !== "id" || RESERVED.has(t.v)) throw new ExprError(`expected a name at ${t.at}`);
    this.i++;
    return t.v;
  }
  done(): boolean {
    return this.tok.k === "end";
  }
  finish<T>(v: T): T {
    this.eat(";");
    if (!this.done()) throw new ExprError(`unexpected text at ${this.tok.at}`);
    return v;
  }
  private nest<T>(f: () => T): T {
    if (++this.depth > MAX_NESTING) throw new ExprError("nested too deeply");
    try {
      return f();
    } finally {
      this.depth--;
    }
  }

  expr(): Node {
    return this.nest(() => {
      const fn = this.arrow();
      if (fn) return fn;
      const c = this.binary(1);
      if (!this.eat("?")) return c;
      const a = this.expr();
      this.need(":");
      return { t: "cond", c, a, b: this.expr() };
    });
  }

  /** `x => …`, `(a, b) => …`, `([k, v]) => …`, `({ name }) => …`; null when this isn't one. */
  private arrow(): Node | null {
    const start = this.i;
    if (this.tok.k === "id") {
      const next = this.toks[this.i + 1];
      if (!(next?.k === "op" && next.v === "=>")) return null;
      const p: Pattern = { t: "name", name: this.name() };
      this.i++;
      return this.body([p]);
    }
    if (!this.is("(")) return null;
    // Find the matching ")" and check for "=>" after it.
    let d = 0;
    let j = this.i;
    for (; j < this.toks.length; j++) {
      const t = this.toks[j]!;
      if (t.k !== "op") continue;
      if (t.v === "(" || t.v === "[" || t.v === "{") d++;
      else if (t.v === ")" || t.v === "]" || t.v === "}") {
        if (--d === 0) break;
      }
    }
    const after = this.toks[j + 1];
    if (!(after?.k === "op" && after.v === "=>")) return null;
    this.i++;
    const params: Pattern[] = [];
    while (!this.is(")")) {
      params.push(this.pattern());
      if (!this.eat(",")) break;
    }
    this.need(")");
    if (!this.eat("=>")) {
      this.i = start;
      return null;
    }
    return this.body(params);
  }

  private body(params: Pattern[]): Node {
    if (!this.is("{")) return { t: "fn", params, body: this.expr() };
    return { t: "fn", params, body: this.nest(() => this.block()) };
  }

  /** `withDefault`: false in a declaration, whose "=" is its value. */
  pattern(withDefault = true): Pattern {
    let p: Pattern;
    if (this.eat("[")) {
      const items: Array<Pattern | null> = [];
      let rest: string | undefined;
      while (!this.is("]")) {
        if (this.is(",")) {
          this.i++;
          items.push(null);
          continue;
        }
        if (this.eat("...")) {
          rest = this.name();
          break;
        }
        items.push(this.pattern());
        if (!this.eat(",")) break;
      }
      this.need("]");
      p = { t: "list", items, rest };
    } else if (this.eat("{")) {
      const props: Array<{ key: string; p: Pattern }> = [];
      while (!this.is("}")) {
        const key = this.name();
        if (this.eat(":")) props.push({ key, p: this.pattern() });
        else {
          const def = this.eat("=") ? this.expr() : undefined;
          props.push({ key, p: { t: "name", name: key, def } });
        }
        if (!this.eat(",")) break;
      }
      this.need("}");
      p = { t: "rec", props };
    } else p = { t: "name", name: this.name() };
    if (withDefault && this.eat("=")) p.def = this.expr();
    return p;
  }

  private binary(min: number): Node {
    let a = this.unary();
    /** The right side of the comparison before, for 0 <= x <= 3. */
    let mid: Node | null = null;
    for (;;) {
      const t = this.tok;
      let op = t.k === "op" ? t.v : t.k === "id" && t.v === "in" && !this.math ? "in" : "";
      let implied = false;
      if (this.math) {
        if (t.k === "id" && (t.v === "and" || t.v === "or")) op = t.v === "and" ? "&&" : "||";
        else if (t.k === "num" || t.k === "id" || op === "(" || (op === "|" && !this.bars)) {
          op = "*";
          implied = true;
        }
      }
      const p = BINARY[op];
      if (!p || p < min || !Object.hasOwn(BINARY, op)) return a;
      if (!implied) this.i++;
      const b = this.nest(() => this.binary(p + 1));
      if (this.math && p === COMPARE) {
        const one: Node = { t: "bin", op, a: mid ?? a, b };
        a = mid ? { t: "log", op: "&&", a, b: one } : one;
        mid = b;
        continue;
      }
      mid = null;
      a = p <= 3 ? { t: "log", op, a, b } : { t: "bin", op, a, b };
    }
  }

  private unary(): Node {
    for (const op of ["!", "-", "+"]) {
      if (this.eat(op)) return { t: "un", op, v: this.nest(() => this.unary()) };
    }
    if (this.word("typeof")) {
      this.i++;
      return { t: "un", op: "typeof", v: this.nest(() => this.unary()) };
    }
    // The power binds tighter than a sign before it: -x^2 is -(x^2).
    const base = this.postfix(this.primary());
    return this.eat("**") ? { t: "bin", op: "**", a: base, b: this.nest(() => this.unary()) } : base;
  }

  private args(): Array<{ spread: boolean; v: Node }> {
    const out: Array<{ spread: boolean; v: Node }> = [];
    while (!this.is(")")) {
      const spread = this.eat("...");
      out.push({ spread, v: this.expr() });
      if (!this.eat(",")) break;
    }
    this.need(")");
    return out;
  }

  private postfix(o: Node): Node {
    for (let guard = 0; ; guard++) {
      if (guard > 400) throw new ExprError("too long");
      if (this.eat(".")) {
        const t = this.tok;
        if (t.k !== "id") throw new ExprError(`expected a name at ${t.at}`);
        this.i++;
        o = { t: "get", o, key: t.v, opt: false };
      } else if (this.eat("?.")) {
        if (this.eat("(")) o = { t: "call", f: o, args: this.args(), opt: true };
        else if (this.eat("[")) {
          const key = this.expr();
          this.need("]");
          o = { t: "get", o, key, opt: true };
        } else o = { t: "get", o, key: this.name(), opt: true };
      } else if (this.is("[")) {
        this.i++;
        const key = this.expr();
        this.need("]");
        o = { t: "get", o, key, opt: false };
      } else if (this.is("(") && !(this.math && o.t !== "id" && o.t !== "call" && o.t !== "get")) {
        this.i++;
        o = { t: "call", f: o, args: this.args(), opt: false };
      } else if (this.math && this.is("!")) {
        this.i++;
        o = callOf("factorial", o);
      } else return o;
    }
  }

  private primary(): Node {
    const t = this.tok;
    if (t.k === "num" || t.k === "str") {
      this.i++;
      return { t: "lit", v: t.v };
    }
    if (t.k === "tpl") {
      this.i++;
      return { t: "tpl", parts: t.parts };
    }
    if (t.k === "id") {
      if (t.v === "true" || t.v === "false") {
        this.i++;
        return { t: "lit", v: t.v === "true" };
      }
      if (t.v === "null" || t.v === "undefined") {
        this.i++;
        return { t: "lit", v: t.v === "null" ? null : undefined };
      }
      if (t.v === "new") {
        // "new Array(n)", "new Date(…)": the same as calling them.
        this.i++;
        return this.primary();
      }
      const name = this.name();
      if (this.math && NAMED.has(name) && !this.is("(")) return this.nest(() => this.bareCall(name));
      return { t: "id", name };
    }
    if (this.math && this.eat("|")) {
      const outer = this.bars;
      this.bars = true;
      const v = this.expr();
      this.bars = outer;
      this.need("|");
      return callOf("abs", v);
    }
    if (this.math && this.eat("{")) return this.nest(() => this.pieces());
    if (this.eat("(")) {
      const v = this.expr();
      this.need(")");
      return v;
    }
    if (this.eat("[")) {
      const items: Array<{ spread: boolean; v: Node }> = [];
      while (!this.is("]")) {
        const spread = this.eat("...");
        items.push({ spread, v: this.expr() });
        if (!this.eat(",")) break;
      }
      this.need("]");
      return { t: "arr", items };
    }
    if (this.is("{")) return this.nest(() => this.object());
    throw new ExprError(t.k === "end" ? "unfinished expression" : `unexpected ${t.k === "op" ? `"${t.v}" ` : ""}at ${t.at}`);
  }

  /** After a function's name without "(": sin 2x, sin^2 x, sin^2(x), sin^-1 x. */
  private bareCall(name: string): Node {
    let power: Node | null = null;
    if (this.eat("**")) {
      if (this.eat("-")) {
        const one = this.tok;
        if (one.k !== "num" || one.v !== 1 || !INVERSE[name]) throw new ExprError(`unexpected power at ${one.at}`);
        this.i++;
        name = INVERSE[name]!;
      } else power = this.primary();
    }
    let v: Node;
    if (this.eat("(")) {
      v = this.expr();
      this.need(")");
    } else {
      v = this.unary();
      // sin 2x cos x: up to the next function.
      for (let t = this.tok; t.k === "num" || (t.k === "id" && t.v !== "and" && t.v !== "or" && !NAMED.has(t.v)); t = this.tok) v = { t: "bin", op: "*", a: v, b: this.unary() };
    }
    const c = callOf(name, v);
    return power ? { t: "bin", op: "**", a: c, b: power } : c;
  }

  /** {x < 0: -x, x < 2: 1, x^2}: the first piece whose condition holds; without a last one, nothing. */
  private pieces(): Node {
    const arms: Array<{ c: Node | null; v: Node }> = [];
    while (!this.is("}")) {
      const v = this.expr();
      arms.push(this.eat(":") ? { c: v, v: this.expr() } : { c: null, v });
      if (!this.eat(",")) break;
    }
    this.need("}");
    return arms.reduceRight<Node>((rest, a) => (a.c ? { t: "cond", c: a.c, a: a.v, b: rest } : a.v), { t: "lit", v: NaN });
  }

  private object(): Node {
    this.need("{");
    const props: Array<{ key: string | Node; v: Node } | { spread: Node }> = [];
    while (!this.is("}")) {
      if (this.eat("...")) props.push({ spread: this.expr() });
      else {
        const t = this.tok;
        let key: string | Node;
        if (this.eat("[")) {
          key = this.expr();
          this.need("]");
        } else if (t.k === "id" || t.k === "str" || t.k === "num") {
          this.i++;
          key = String(t.v);
        } else throw new ExprError(`bad key at ${t.at}`);
        if (this.eat(":")) props.push({ key, v: this.expr() });
        else if (t.k === "id") props.push({ key, v: { t: "id", name: t.v } });
        else throw new ExprError(`expected ":" at ${this.tok.at}`);
      }
      if (!this.eat(",")) break;
    }
    this.need("}");
    return { t: "obj", props };
  }

  // Statements, for arrow functions with a body.

  private block(): Stmt[] {
    this.need("{");
    const out: Stmt[] = [];
    while (!this.is("}")) {
      if (this.done()) throw new ExprError("open block");
      out.push(...this.stmt());
    }
    this.need("}");
    return out;
  }
  private blockOrOne(): Stmt[] {
    return this.nest(() => (this.is("{") ? this.block() : this.stmt()));
  }
  private end() {
    if (!this.eat(";") && !this.is("}") && !this.tok.nl) throw new ExprError(`unexpected text at ${this.tok.at}`);
  }

  private simple(): Stmt[] {
    if (this.word("let") || this.word("const")) {
      this.i++;
      const out: Stmt[] = [];
      do {
        const p = this.pattern(false);
        out.push({ t: "let", p, v: this.eat("=") ? this.expr() : null });
      } while (this.eat(","));
      return out;
    }
    const t = this.tok;
    const next = this.toks[this.i + 1];
    if (t.k === "id" && next?.k === "op") {
      if (/^(=|\+=|-=|\*=|\/=|%=|\*\*=)$/.test(next.v)) {
        const name = this.name();
        this.i++;
        return [{ t: "set", name, op: next.v.slice(0, -1), v: this.expr() }];
      }
      if (next.v === "++" || next.v === "--") {
        const name = this.name();
        this.i++;
        return [{ t: "set", name, op: next.v[0]!, v: { t: "lit", v: 1 } }];
      }
    }
    if (this.is("++") || this.is("--")) {
      const op = this.is("++") ? "+" : "-";
      this.i++;
      return [{ t: "set", name: this.name(), op, v: { t: "lit", v: 1 } }];
    }
    return [{ t: "expr", v: this.expr() }];
  }
  private stmt(): Stmt[] {
    if (this.eat(";")) return [];
    if (this.word("return")) {
      this.i++;
      const v = this.is(";") || this.is("}") ? null : this.expr();
      this.end();
      return [{ t: "ret", v }];
    }
    if (this.word("break") || this.word("continue")) {
      const t = this.word("break") ? ("break" as const) : ("continue" as const);
      this.i++;
      this.end();
      return [{ t }];
    }
    if (this.word("if")) {
      this.i++;
      this.need("(");
      const c = this.expr();
      this.need(")");
      const a = this.blockOrOne();
      let b: Stmt[] = [];
      if (this.word("else")) {
        this.i++;
        b = this.blockOrOne();
      }
      return [{ t: "if", c, a, b }];
    }
    if (this.word("for")) {
      this.i++;
      this.need("(");
      if (this.word("let") || this.word("const")) {
        const save = this.i;
        this.i++;
        const p = this.pattern(false);
        if (this.word("of")) {
          this.i++;
          const list = this.expr();
          this.need(")");
          return [{ t: "of", p, list, body: this.blockOrOne() }];
        }
        this.i = save;
      }
      const init = this.is(";") ? [] : this.simple();
      this.need(";");
      const c = this.is(";") ? null : this.expr();
      this.need(";");
      const next = this.is(")") ? [] : this.simple();
      while (this.eat(",")) next.push(...this.simple());
      this.need(")");
      return [{ t: "for", init, c, next, body: this.blockOrOne() }];
    }
    if (this.is("{")) return this.nest(() => this.block());
    const out = this.simple();
    this.end();
    return out;
  }
}

const cache = new Map<string, Node | ExprError>();

/** Parse one expression; with `math`, in math notation (see Parser). Throws ExprError. */
export function parseExpr(src: string, depth = 0, math = false): Node {
  if (depth > 12) throw new ExprError("nested too deeply");
  const key = math ? `\n${src}` : src;
  const hit = cache.get(key);
  if (hit) {
    if (hit instanceof ExprError) throw hit;
    return hit;
  }
  let v: Node | ExprError;
  try {
    const p = new Parser(tokenize(src, depth, math), depth, math);
    v = p.finish(p.expr());
  } catch (e) {
    v = e instanceof ExprError ? e : new ExprError("can't be read");
  }
  if (cache.size > 2000) cache.clear();
  cache.set(key, v);
  if (v instanceof ExprError) throw v;
  return v;
}

/** The pattern in `{#each list as [name, price], i}`. Throws ExprError. */
export function parsePattern(src: string): Pattern {
  const p = new Parser(tokenize(src, 0), 0);
  return p.finish(p.pattern());
}

// ---------------------------------------------------------------------------------------------------
// Values and scopes

/** A function value: one of ours, or a closure from an arrow function. */
export class Fn {
  constructor(
    readonly call: (args: Value[], run: Run) => Value,
    /** For x => …: its parts, so a graph can work it out faster than by calling it. */
    readonly def?: { params: string[]; body: Node; scope: Scope },
  ) {}
}
export type Rec = { [key: string]: Value };
export type Value = number | string | boolean | null | undefined | Value[] | Rec | Fn;

export interface Scope {
  /** The value of a name, or NONE when this scope doesn't have it. */
  get(name: string, run: Run): Value | typeof NONE;
}
export const NONE = Symbol("none");

const isRec = (v: unknown): v is Rec => typeof v === "object" && v !== null && !Array.isArray(v) && !(v instanceof Fn);
export const isRecord = isRec;
export const record = (entries: Iterable<readonly [string, Value]> = []): Rec => {
  const r = Object.create(null) as Rec;
  for (const [k, v] of entries) r[k] = v;
  return r;
};

/** Plain JSON-like data (saved state) → a Value; anything else becomes undefined. */
export function toValue(v: unknown, depth = 0): Value {
  if (v === null || v === undefined || typeof v === "string" || typeof v === "number" || typeof v === "boolean") return v;
  if (depth > 8 || typeof v !== "object") return undefined;
  if (Array.isArray(v)) return v.slice(0, MAX_LIST).map((x) => toValue(x, depth + 1));
  return record(Object.entries(v).slice(0, 1000).map(([k, x]) => [k, toValue(x, depth + 1)] as const));
}

export const MAX_LIST = 10_000;
export const MAX_TEXT = 50_000;

/** The budget of one evaluation (or of one render, when shared). */
export class Run {
  /** Expressions being evaluated inside each other, and function calls. */
  depth = 0;
  private calls = 0;
  constructor(public left = 300_000) {}
  spend(n = 1) {
    this.left -= n;
    if (this.left < 0) throw new ExprError("took too long");
  }
  list<T extends Value[]>(v: T): T {
    if (v.length > MAX_LIST) throw new ExprError("list too long");
    this.spend(v.length);
    return v;
  }
  text(v: string): string {
    if (v.length > MAX_TEXT) throw new ExprError("text too long");
    this.spend(v.length >> 3);
    return v;
  }
  call(f: Value, args: Value[]): Value {
    if (!(f instanceof Fn)) throw new ExprError("not a function");
    this.spend(2);
    if (++this.calls > 100) {
      this.calls--;
      throw new ExprError("nested too deeply");
    }
    try {
      return f.call(args, this);
    } finally {
      this.calls--;
    }
  }
}

export function toNumber(v: Value): number {
  if (typeof v === "number") return v;
  if (typeof v === "string") return v.trim() === "" ? 0 : Number(v);
  if (typeof v === "boolean") return v ? 1 : 0;
  if (v === null) return 0;
  return NaN;
}

/** A number as text without the noise of binary fractions (0.1 + 0.2 → "0.3"). */
export function plainNumber(n: number): string {
  if (!Number.isFinite(n)) return "–";
  if (Number.isInteger(n)) return String(n);
  return String(Number(n.toPrecision(12)));
}

export function toText(v: Value, run: Run = new Run(), depth = 0): string {
  run.spend();
  if (typeof v === "string") return v;
  if (typeof v === "number") return plainNumber(v);
  if (typeof v === "boolean") return String(v);
  if (v === null || v === undefined || v instanceof Fn || depth > 4) return "";
  if (Array.isArray(v)) return run.text(v.map((x) => toText(x, run, depth + 1)).join(", "));
  return "";
}

const looseEq = (a: Value, b: Value): boolean => {
  if (typeof a === typeof b || a === null || b === null || a === undefined || b === undefined) return a === b || ((a ?? null) === null && (b ?? null) === null);
  if (typeof a === "object" || typeof b === "object") return false;
  return toNumber(a) === toNumber(b);
};

// ---------------------------------------------------------------------------------------------------
// Helpers and methods

const clampInt = (v: Value, def: number, lo: number, hi: number) => {
  const n = v === undefined ? def : Math.trunc(toNumber(v));
  return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : def;
};

const formats = new Map<string, Intl.NumberFormat>();
function grouped(n: number, min: number, max: number): string {
  const key = `${min}/${max}`;
  let f = formats.get(key);
  if (!f) formats.set(key, (f = new Intl.NumberFormat("en-US", { minimumFractionDigits: min, maximumFractionDigits: max })));
  return f.format(Object.is(n, -0) || Math.abs(n) < 0.5 * 10 ** -max ? 0 : n);
}

/** num(1234.56) → "1,234.6"-style text: at most `digits` decimals (by default what the size needs). */
export function num(x: number, digits?: number): string {
  if (!Number.isFinite(x)) return "–";
  if (digits !== undefined) return grouped(x, digits, digits);
  const a = Math.abs(x);
  return grouped(x, 0, a >= 1000 ? 0 : a >= 10 ? 1 : 2);
}
const CURRENCY: Record<string, string> = { USD: "$", EUR: "€", GBP: "£", CAD: "CA$", AUD: "A$", JPY: "¥", CNY: "¥", INR: "₹" };
export function money(x: number, digits?: number, symbol = "$"): string {
  if (!Number.isFinite(x)) return "–";
  const d = digits ?? 0;
  const sym = Object.hasOwn(CURRENCY, symbol) ? CURRENCY[symbol]! : symbol.slice(0, 6);
  const t = grouped(Math.abs(x), d, d);
  return `${x < 0 && /[1-9]/.test(t) ? "−" : ""}${sym}${t}`;
}
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
/** Days since 1970-01-01 for "YYYY-MM-DD" (or a number of days), or NaN. */
function dayNumber(v: Value): number {
  if (typeof v === "number") return Math.floor(v);
  const m = typeof v === "string" ? /^(\d{4})-(\d{1,2})(?:-(\d{1,2}))?/.exec(v.trim()) : null;
  return m ? Math.floor(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3] ?? 1)) / 86_400_000) : NaN;
}
const isoDay = (day: number) => (Number.isFinite(day) && Math.abs(day) < 3_000_000 ? new Date(day * 86_400_000).toISOString().slice(0, 10) : "");
export function dateText(v: Value): string {
  const day = dayNumber(v);
  if (!Number.isFinite(day) || Math.abs(day) > 3_000_000) return "–";
  const d = new Date(day * 86_400_000);
  return `${DAYS[d.getUTCDay()]}, ${MONTHS[d.getUTCMonth()]} ${d.getUTCDate()}, ${d.getUTCFullYear()}`;
}

const asList = (v: Value): Value[] => (Array.isArray(v) ? v : []);
/** Math functions take a list too: Math.max([1, 2]). */
const spreadList = (a: Value[]) => (a.length === 1 && Array.isArray(a[0]) ? a[0] : a);

const fn = (f: (args: Value[], run: Run) => Value) => new Fn(f);
/** A formatter: in list.map(money) the index and the list aren't its options. */
const format = (f: (args: Value[]) => Value) => new Fn((a) => f(a.length === 3 && Array.isArray(a[2]) ? [a[0]] : a));
const math1 = (f: (x: number) => number) => fn((a) => f(toNumber(a[0])));

const MATH = new Map<string, Value>([
  ...(["abs", "ceil", "floor", "round", "trunc", "sqrt", "cbrt", "exp", "log", "log2", "log10", "log1p", "expm1", "sin", "cos", "tan", "asin", "acos", "atan", "sinh", "cosh", "tanh", "sign"] as const)
    .map((k) => [k, math1((x) => Math[k](x))] as const),
  ["pow", fn((a) => toNumber(a[0]) ** toNumber(a[1]))],
  ["atan2", fn((a) => Math.atan2(toNumber(a[0]), toNumber(a[1])))],
  ["hypot", fn((a, r) => Math.sqrt(r.list(a).reduce<number>((s, x) => s + toNumber(x) ** 2, 0)))],
  ["min", fn((a, r) => r.list(spreadList(a)).reduce<number>((m, x) => Math.min(m, toNumber(x)), Infinity))],
  ["max", fn((a, r) => r.list(spreadList(a)).reduce<number>((m, x) => Math.max(m, toNumber(x)), -Infinity))],
  ["PI", Math.PI], ["E", Math.E], ["SQRT2", Math.SQRT2], ["LN2", Math.LN2], ["LN10", Math.LN10],
]);

/** range(1, 5) → [1, 2, 3, 4, 5]; range(5) → [1, …, 5]; range(0, 100, 25). */
const range = fn((a, run) => {
  const from = a.length > 1 ? toNumber(a[0]) : 1;
  const to = toNumber(a.length > 1 ? a[1] : a[0]);
  const step = a[2] === undefined ? 1 : Math.abs(toNumber(a[2]));
  if (!Number.isFinite(from) || !Number.isFinite(to) || !(step > 0)) return [];
  const n = Math.floor(Math.abs(to - from) / step + 1e-9) + 1;
  if (a[2] === undefined && to < from) return []; // range(1, 0): nothing
  if (n > MAX_LIST) throw new ExprError("list too long");
  run.spend(n);
  return Array.from({ length: n }, (_, i) => Number((from + (to < from ? -i : i) * step).toPrecision(12)));
});

function filled(n: Value, run: Run): Value[] {
  const len = clampInt(n, 0, 0, MAX_LIST + 1);
  if (len > MAX_LIST) throw new ExprError("list too long");
  run.spend(len);
  return new Array<Value>(len).fill(undefined);
}

const ns = (m: Map<string, Value>) => m;
const NUMBER = fn((a) => toNumber(a[0] ?? 0));
const STRING = fn((a, r) => toText(a[0], r));
const OBJECT = ns(new Map<string, Value>([
  ["keys", fn((a, r) => r.list(isRec(a[0]) ? Object.keys(a[0]) : []))],
  ["values", fn((a, r) => r.list(isRec(a[0]) ? Object.values(a[0]) : asList(a[0])))],
  ["entries", fn((a, r) => r.list(isRec(a[0]) ? Object.entries(a[0]).map(([k, v]) => [k, v]) : asList(a[0]).map((v, i) => [String(i), v])))],
]));
const ARRAY = ns(new Map<string, Value>([
  ["isArray", fn((a) => Array.isArray(a[0]))],
  ["of", fn((a, r) => r.list([...a]))],
  ["from", fn((a, r) => {
    const src = a[0];
    const list = typeof src === "string" ? r.list([...src]) : isRec(src) && Object.hasOwn(src, "length") ? filled(src.length, r) : r.list([...asList(src)]);
    return a[1] === undefined ? list : list.map((x, i) => r.call(a[1], [x, i]));
  })],
]));
const NUMBERS = ns(new Map<string, Value>([
  ["isFinite", fn((a) => typeof a[0] === "number" && Number.isFinite(a[0]))],
  ["isInteger", fn((a) => typeof a[0] === "number" && Number.isInteger(a[0]))],
  ["isNaN", fn((a) => typeof a[0] === "number" && Number.isNaN(a[0]))],
  ["parseFloat", fn((a, r) => Number.parseFloat(toText(a[0], r)))],
  ["parseInt", fn((a, r) => Number.parseInt(toText(a[0], r), clampInt(a[1], 10, 2, 36)))],
]));

/** Names with members: Math.round, Object.entries, Array.from, Number.isFinite. */
const NAMESPACES = new Map<string, Map<string, Value>>([["Math", MATH], ["Object", OBJECT], ["Array", ARRAY], ["Number", NUMBERS]]);

export function factorial(n: number): number {
  if (!Number.isInteger(n) || n < 0) return NaN;
  let p = 1;
  for (let i = 2; i <= Math.min(n, 171); i++) p *= i;
  return p;
}
/** The bell curve's height at x. */
export const normalPdf = (x: number, mean = 0, sd = 1) => (sd > 0 ? Math.exp(-(((x - mean) / sd) ** 2) / 2) / (sd * Math.sqrt(2 * Math.PI)) : NaN);
/** The share of a normal distribution below x, to about 14 digits. */
export function normalCdf(x: number, mean = 0, sd = 1): number {
  if (!(sd > 0)) return NaN;
  const z = (x - mean) / sd;
  if (Math.abs(z) > 38) return z > 0 ? 1 : 0;
  const a = Math.abs(z);
  let q: number;
  if (a < 6) {
    // Φ(z) = 1/2 + φ(z)·(z + z³/3 + z⁵/15 + …)
    let term = a;
    let sum = a;
    for (let i = 3; term > sum * 1e-17 && i < 400; i += 2) sum += term *= (a * a) / i;
    q = 0.5 - normalPdf(a) * sum;
  } else {
    // Far out: a continued fraction, exact where 1/2 − … would lose its digits.
    let f = a;
    for (let i = 40; i > 0; i--) f = a + i / f;
    q = normalPdf(a) / f;
  }
  return z > 0 ? 1 - q : q;
}

export const HELPERS = new Map<string, Value>([
  ["money", format((a) => {
    // money(x, digits, symbol); money(x, "€") too
    const sym = typeof a[1] === "string" ? a[1] : typeof a[2] === "string" ? a[2] : "$";
    const digits = typeof a[1] === "number" ? clampInt(a[1], 0, 0, 6) : typeof a[2] === "number" ? clampInt(a[2], 0, 0, 6) : undefined;
    return money(toNumber(a[0]), digits, sym);
  })],
  ["num", format((a) => num(toNumber(a[0]), a[1] === undefined ? undefined : clampInt(a[1], 0, 0, 10)))],
  ["pct", format((a) => {
    const x = toNumber(a[0]);
    return Number.isFinite(x) ? `${a[1] === undefined ? num(x) : num(x, clampInt(a[1], 0, 0, 10))}%` : "–";
  })],
  ["date", fn((a) => dateText(a[0]))],
  ["addDays", fn((a) => isoDay(dayNumber(a[0]) + Math.trunc(toNumber(a[1]))))],
  ["daysBetween", fn((a) => dayNumber(a[1]) - dayNumber(a[0]))],
  ["range", range],
  ["sum", fn((a, r) => r.list(spreadList(a)).reduce<number>((s, x) => s + toNumber(x), 0))],
  ["min", MATH.get("min")], ["max", MATH.get("max")], ["round", format((a) => {
    const d = clampInt(a[1], 0, 0, 10);
    return Math.round(toNumber(a[0]) * 10 ** d) / 10 ** d;
  })],
  ["Number", NUMBER], ["String", STRING], ["Boolean", fn((a) => truthy(a[0]))],
  ["Array", fn((a, r) => (a.length === 1 && typeof a[0] === "number" ? filled(a[0], r) : r.list([...a])))],
  ["parseFloat", NUMBERS.get("parseFloat")], ["parseInt", NUMBERS.get("parseInt")],
  ["isNaN", fn((a) => Number.isNaN(toNumber(a[0])))], ["isFinite", fn((a) => Number.isFinite(toNumber(a[0])))],
  ["Infinity", Infinity], ["NaN", NaN],
  // Math without "Math.", as people write it.
  ...(["abs", "ceil", "floor", "sqrt", "cbrt", "exp", "sin", "cos", "tan", "asin", "acos", "atan", "sinh", "cosh", "tanh", "sign", "atan2", "hypot", "log2", "log10"] as const).map((k) => [k, MATH.get(k)] as const),
  ["arcsin", MATH.get("asin")], ["arccos", MATH.get("acos")], ["arctan", MATH.get("atan")],
  ["ln", MATH.get("log")], ["log", math1(Math.log10)], ["pi", Math.PI], ["e", Math.E],
  ["factorial", math1(factorial)],
  ["normal", fn((a) => normalPdf(toNumber(a[0]), a[1] === undefined ? 0 : toNumber(a[1]), a[2] === undefined ? 1 : toNumber(a[2])))],
  ["normalcdf", fn((a) => normalCdf(toNumber(a[0]), a[1] === undefined ? 0 : toNumber(a[1]), a[2] === undefined ? 1 : toNumber(a[2])))],
]);

export const truthy = (v: Value) => !!v;

const slice = (len: number, a: Value[]): [number, number] => {
  const at = (v: Value, def: number) => {
    const n = v === undefined ? def : Math.trunc(toNumber(v)) || 0;
    return n < 0 ? Math.max(0, len + n) : Math.min(len, n);
  };
  return [at(a[0], 0), at(a[1], len)];
};

type Method<T> = (self: T, args: Value[], run: Run) => Value;
const LIST_METHODS = new Map<string, Method<Value[]>>([
  ["map", (l, a, r) => r.list(l).map((x, i) => r.call(a[0], [x, i, l]))],
  ["filter", (l, a, r) => r.list(l).filter((x, i) => (a[0] instanceof Fn ? truthy(r.call(a[0], [x, i, l])) : truthy(x)))],
  ["reduce", (l, a, r) => {
    r.list(l);
    if (a.length < 2 && l.length === 0) return undefined;
    let acc = a.length < 2 ? l[0] : a[1];
    for (let i = a.length < 2 ? 1 : 0; i < l.length; i++) acc = r.call(a[0], [acc, l[i], i, l]);
    return acc;
  }],
  ["forEach", (l, a, r) => void r.list(l).forEach((x, i) => r.call(a[0], [x, i, l]))],
  ["find", (l, a, r) => r.list(l).find((x, i) => truthy(r.call(a[0], [x, i, l])))],
  ["findIndex", (l, a, r) => r.list(l).findIndex((x, i) => truthy(r.call(a[0], [x, i, l])))],
  ["findLast", (l, a, r) => [...r.list(l)].reverse().find((x, i) => truthy(r.call(a[0], [x, l.length - 1 - i, l])))],
  ["some", (l, a, r) => r.list(l).some((x, i) => truthy(r.call(a[0], [x, i, l])))],
  ["every", (l, a, r) => r.list(l).every((x, i) => truthy(r.call(a[0], [x, i, l])))],
  ["includes", (l, a, r) => r.list(l).includes(a[0])],
  ["indexOf", (l, a, r) => r.list(l).indexOf(a[0])],
  ["join", (l, a, r) => {
    const sep = a[0] === undefined ? "," : toText(a[0], r);
    if (sep.length * r.list(l).length > MAX_TEXT) throw new ExprError("text too long");
    let out = "";
    l.forEach((x, i) => (out = r.text(out + (i ? sep : "") + toText(x, r))));
    return out;
  }],
  ["slice", (l, a, r) => r.list(l.slice(...slice(l.length, a)))],
  ["concat", (l, a, r) => r.list(l.concat(...a.map((x) => (Array.isArray(x) ? r.list(x) : [x]))))],
  ["reverse", (l, _a, r) => [...r.list(l)].reverse()],
  ["toReversed", (l, _a, r) => [...r.list(l)].reverse()],
  ["sort", (l, a, r) => sorted(l, a, r)],
  ["toSorted", (l, a, r) => sorted(l, a, r)],
  ["flat", (l, _a, r) => r.list(l.reduce<Value[]>((o, x) => (r.spend(), Array.isArray(x) ? r.list([...o, ...x]) : r.list([...o, x])), []))],
  ["flatMap", (l, a, r) => {
    const out: Value[] = [];
    r.list(l).forEach((x, i) => {
      const v = r.call(a[0], [x, i, l]);
      if (Array.isArray(v)) for (const y of r.list(v)) out.push(y);
      else out.push(v);
      if (out.length > MAX_LIST) throw new ExprError("list too long");
    });
    return out;
  }],
  ["fill", (l, a, r) => r.list(l).map(() => a[0])],
  ["keys", (l, _a, r) => r.list(l).map((_, i) => i)],
  ["entries", (l, _a, r) => r.list(l).map((x, i) => [i, x])],
  ["values", (l) => l],
  ["at", (l, a) => l.at(Math.trunc(toNumber(a[0])) || 0)],
  ["toString", (l, _a, r) => toText(l, r)],
]);
function sorted(l: Value[], a: Value[], r: Run): Value[] {
  const cmp = a[0];
  return [...r.list(l)].sort((x, y) => {
    r.spend();
    if (cmp instanceof Fn) return toNumber(r.call(cmp, [x, y])) || 0;
    const p = toText(x, r);
    const q = toText(y, r);
    return p < q ? -1 : p > q ? 1 : 0;
  });
}
const TEXT_METHODS = new Map<string, Method<string>>([
  ["toUpperCase", (s, _a, r) => r.text(s.toUpperCase())],
  ["toLowerCase", (s, _a, r) => r.text(s.toLowerCase())],
  ["trim", (s, _a, r) => r.text(s.trim())],
  ["slice", (s, a, r) => r.text(s.slice(...slice(s.length, a)))],
  ["substring", (s, a, r) => r.text(s.substring(clampInt(a[0], 0, 0, MAX_TEXT), clampInt(a[1], s.length, 0, MAX_TEXT)))],
  ["charAt", (s, a) => s.charAt(clampInt(a[0], 0, 0, MAX_TEXT))],
  ["at", (s, a) => s.at(Math.trunc(toNumber(a[0])) || 0)],
  ["split", (s, a, r) => {
    r.text(s);
    if (a[0] === undefined) return [s];
    return r.list(s.split(toText(a[0], r), MAX_LIST));
  }],
  ["includes", (s, a, r) => r.text(s).includes(toText(a[0], r))],
  ["startsWith", (s, a, r) => r.text(s).startsWith(toText(a[0], r))],
  ["endsWith", (s, a, r) => r.text(s).endsWith(toText(a[0], r))],
  ["indexOf", (s, a, r) => r.text(s).indexOf(toText(a[0], r))],
  ["repeat", (s, a, r) => {
    const n = clampInt(a[0], 0, 0, MAX_TEXT + 1);
    if (s.length * n > MAX_TEXT) throw new ExprError("text too long");
    return r.text(s.repeat(n));
  }],
  ["padStart", (s, a, r) => r.text(s.padStart(clampInt(a[0], 0, 0, 1000), a[1] === undefined ? " " : toText(a[1], r)))],
  ["padEnd", (s, a, r) => r.text(s.padEnd(clampInt(a[0], 0, 0, 1000), a[1] === undefined ? " " : toText(a[1], r)))],
  // Only text for text (a function or pattern isn't taken); "$" in the new text isn't special.
  ["replace", (s, a, r) => {
    const to = toText(a[1], r);
    return r.text(r.text(s).replace(toText(a[0], r), () => to));
  }],
  ["replaceAll", (s, a, r) => {
    const from = toText(a[0], r);
    const to = toText(a[1], r);
    if (!from) return s;
    const parts = r.text(s).split(from);
    if (s.length + parts.length * to.length > MAX_TEXT) throw new ExprError("text too long");
    return r.text(parts.join(to));
  }],
  ["concat", (s, a, r) => a.reduce<string>((o, x) => r.text(o + toText(x, r)), s)],
  ["toString", (s) => s],
]);
const NUMBER_METHODS = new Map<string, Method<number>>([
  ["toFixed", (n, a) => (Number.isFinite(n) ? (Math.abs(n) >= 1e21 ? String(n) : n.toFixed(clampInt(a[0], 0, 0, 20))) : "–")],
  ["toPrecision", (n, a) => (a[0] === undefined ? plainNumber(n) : n.toPrecision(clampInt(a[0], 6, 1, 20)))],
  ["toString", (n) => plainNumber(n)],
  ["toLocaleString", (n, a, r) => {
    // (locale, options): always English, with the options that matter for numbers.
    if (!Number.isFinite(n)) return "–";
    const o = isRec(a[1]) ? a[1] : record();
    const opt = (k: string) => (Object.hasOwn(o, k) ? o[k] : undefined);
    const hi0 = opt("maximumFractionDigits");
    const lo0 = opt("minimumFractionDigits");
    const cur = opt("style") === "currency";
    const pc = opt("style") === "percent";
    const lo = clampInt(lo0, hi0 === undefined && cur ? 2 : 0, 0, 10);
    const hi = Math.max(lo, clampInt(hi0, cur ? 2 : pc ? 0 : 3, 0, 10));
    const t = grouped(Math.abs(pc ? n * 100 : n), Math.min(lo, hi), hi);
    const sign = n < 0 && /[1-9]/.test(t) ? "−" : "";
    if (cur) {
      const code = toText(opt("currency"), r) || "USD";
      return `${sign}${Object.hasOwn(CURRENCY, code) ? CURRENCY[code] : `${code.slice(0, 6)} `}${t}`;
    }
    return `${sign}${t}${pc ? "%" : ""}`;
  }],
]);

/** A member as a value; for methods, a function bound to its object. */
function member(o: Value, key: Value, run: Run): Value {
  run.spend();
  if (Array.isArray(o)) {
    if (typeof key === "number") return Number.isInteger(key) && key >= 0 ? o[key] : undefined;
    const k = toText(key, run);
    if (k === "length") return o.length;
    if (/^\d{1,6}$/.test(k)) return o[Number(k)];
    const m = LIST_METHODS.get(k);
    return m && new Fn((a, r) => m(o, a, r));
  }
  if (typeof o === "string") {
    if (typeof key === "number") return o[key];
    const k = toText(key, run);
    if (k === "length") return o.length;
    if (/^\d{1,6}$/.test(k)) return o[Number(k)];
    const m = TEXT_METHODS.get(k);
    return m && new Fn((a, r) => m(o, a, r));
  }
  if (typeof o === "number") {
    const m = NUMBER_METHODS.get(toText(key, run));
    return m && new Fn((a, r) => m(o, a, r));
  }
  if (isRec(o)) {
    const k = toText(key, run);
    return Object.hasOwn(o, k) ? o[k] : undefined;
  }
  if (o === null || o === undefined) throw new ExprError(`no value to read "${toText(key, run)}" from`);
  return undefined;
}

// ---------------------------------------------------------------------------------------------------
// Evaluation

/** A scope with fixed or changing values on top of another one. */
class Local implements Scope {
  readonly vars = new Map<string, Value>();
  constructor(readonly parent: Scope) {}
  get(name: string, run: Run): Value | typeof NONE {
    return this.vars.has(name) ? this.vars.get(name) : this.parent.get(name, run);
  }
  set(name: string, v: Value): boolean {
    if (this.vars.has(name)) {
      this.vars.set(name, v);
      return true;
    }
    return this.parent instanceof Local ? this.parent.set(name, v) : false;
  }
}

function bind(p: Pattern, v: Value, into: Map<string, Value>, scope: Scope, run: Run) {
  run.spend();
  if (v === undefined && p.def) v = evaluate(p.def, scope, run);
  if (p.t === "name") into.set(p.name, v);
  else if (p.t === "list") {
    const l = asList(v);
    p.items.forEach((q, i) => q && bind(q, l[i], into, scope, run));
    if (p.rest) into.set(p.rest, run.list(l.slice(p.items.length)));
  } else {
    for (const { key, p: q } of p.props) bind(q, isRec(v) && Object.hasOwn(v, key) ? v[key] : undefined, into, scope, run);
  }
}

/** A scope where the pattern's names stand for the parts of `v` (for {#each}). */
export function bindScope(p: Pattern, v: Value, parent: Scope, run: Run, extra: Iterable<readonly [string, Value]> = []): Scope {
  const s = new Local(parent);
  for (const [k, x] of extra) s.vars.set(k, x);
  bind(p, v, s.vars, parent, run);
  return s;
}

const BREAK = Symbol("break");
const CONTINUE = Symbol("continue");
type Flow = { ret: Value } | typeof BREAK | typeof CONTINUE | null;

function block(body: Stmt[], scope: Local, run: Run): Flow {
  for (const s of body) {
    run.spend();
    switch (s.t) {
      case "let":
        bind(s.p, s.v ? evaluate(s.v, scope, run) : undefined, scope.vars, scope, run);
        break;
      case "set": {
        const v = evaluate(s.v, scope, run);
        const old = s.op ? scope.get(s.name, run) : undefined;
        if (!scope.set(s.name, s.op ? binary(s.op, old === NONE ? undefined : old, v, run) : v)) throw new ExprError(`can't change "${s.name}" here`);
        break;
      }
      case "expr": {
        // list.push(x): the one method that changes something, on a list made in this function.
        const c = s.v;
        if (c.t === "call" && c.f.t === "get" && c.f.key === "push" && c.f.o.t === "id") {
          const list = evaluate(c.f.o, scope, run);
          if (!Array.isArray(list)) throw new ExprError("not a list");
          const next = run.list([...list, ...c.args.map((a) => evaluate(a.v, scope, run))]);
          if (!scope.set(c.f.o.name, next)) throw new ExprError(`can't change "${c.f.o.name}" here`);
        } else evaluate(c, scope, run);
        break;
      }
      case "if": {
        const f = block(truthy(evaluate(s.c, scope, run)) ? s.a : s.b, new Local(scope), run);
        if (f) return f;
        break;
      }
      case "of": {
        const list = evaluate(s.list, scope, run);
        for (const x of Array.isArray(list) ? list : typeof list === "string" ? [...list] : []) {
          run.spend();
          const inner = new Local(scope);
          bind(s.p, x, inner.vars, scope, run);
          const f = block(s.body, inner, run);
          if (f === BREAK) break;
          if (f && f !== CONTINUE) return f;
        }
        break;
      }
      case "for": {
        const outer = new Local(scope);
        block(s.init, outer, run);
        while (!s.c || truthy(evaluate(s.c, outer, run))) {
          run.spend();
          const f = block(s.body, new Local(outer), run);
          if (f === BREAK) break;
          if (f && f !== CONTINUE) return f;
          block(s.next, outer, run);
        }
        break;
      }
      case "ret":
        return { ret: s.v ? evaluate(s.v, scope, run) : undefined };
      case "break":
        return BREAK;
      case "continue":
        return CONTINUE;
    }
  }
  return null;
}

function binary(op: string, a: Value, b: Value, run: Run): Value {
  switch (op) {
    case "+":
      if (typeof a === "string" || typeof b === "string" || Array.isArray(a) || Array.isArray(b)) return run.text(toText(a, run) + toText(b, run));
      return toNumber(a) + toNumber(b);
    case "-": return toNumber(a) - toNumber(b);
    case "*": return toNumber(a) * toNumber(b);
    case "/": return toNumber(a) / toNumber(b);
    case "%": return toNumber(a) % toNumber(b);
    case "**": return toNumber(a) ** toNumber(b);
    case "==": case "===": return looseEq(a, b);
    case "!=": case "!==": return !looseEq(a, b);
    case "in": return isRec(b) && Object.hasOwn(b, toText(a, run));
  }
  const [x, y] = typeof a === "string" && typeof b === "string" ? [a, b] : [toNumber(a), toNumber(b)];
  switch (op) {
    case "<": return x < y;
    case ">": return x > y;
    case "<=": return x <= y;
    case ">=": return x >= y;
  }
  throw new ExprError(`unknown operator ${op}`);
}

function argList(args: Array<{ spread: boolean; v: Node }>, scope: Scope, run: Run): Value[] {
  const out: Value[] = [];
  for (const a of args) {
    const v = evaluate(a.v, scope, run);
    if (!a.spread) out.push(v);
    else {
      const l = typeof v === "string" ? [...v] : asList(v);
      run.list(l);
      for (const x of l) out.push(x);
    }
    if (out.length > MAX_LIST) throw new ExprError("list too long");
  }
  return out;
}

export function evaluate(n: Node, scope: Scope, run: Run = new Run()): Value {
  run.spend();
  if (++run.depth > 400) {
    run.depth--;
    throw new ExprError("nested too deeply");
  }
  try {
    return evalNode(n, scope, run);
  } finally {
    run.depth--;
  }
}

function evalNode(n: Node, scope: Scope, run: Run): Value {
  switch (n.t) {
    case "lit":
      return n.v;
    case "tpl": {
      let s = "";
      for (const p of n.parts) s = run.text(s + (typeof p === "string" ? p : toText(evaluate(p, scope, run), run)));
      return s;
    }
    case "id": {
      const v = scope.get(n.name, run);
      if (v !== NONE) return v;
      if (HELPERS.has(n.name)) return HELPERS.get(n.name);
      throw new ExprError(`unknown name "${n.name}"`);
    }
    case "arr":
      return argList(n.items, scope, run);
    case "obj": {
      const r = record();
      for (const p of n.props) {
        if ("spread" in p) {
          const v = evaluate(p.spread, scope, run);
          if (isRec(v)) for (const [k, x] of Object.entries(v)) (run.spend(), (r[k] = x));
        } else r[typeof p.key === "string" ? p.key : toText(evaluate(p.key, scope, run), run)] = evaluate(p.v, scope, run);
      }
      return r;
    }
    case "fn":
      return new Fn((args, r) => {
        const s = new Local(scope);
        n.params.forEach((p, i) => bind(p, args[i], s.vars, s, r));
        if (!Array.isArray(n.body)) return evaluate(n.body, s, r);
        const f = block(n.body, s, r);
        return f && typeof f === "object" ? f.ret : undefined;
      }, !Array.isArray(n.body) && n.params.every((p) => p.t === "name" && !p.def) ? { params: n.params.map((p) => (p as { name: string }).name), body: n.body, scope } : undefined);
    case "get": {
      // Math.PI, Object.entries: only when the widget has no variable of that name.
      if (n.o.t === "id" && typeof n.key === "string" && NAMESPACES.has(n.o.name) && scope.get(n.o.name, run) === NONE) {
        const m = NAMESPACES.get(n.o.name)!;
        if (!m.has(n.key)) throw new ExprError(`unknown name "${n.o.name}.${n.key}"`);
        return m.get(n.key);
      }
      const o = evaluate(n.o, scope, run);
      if ((o === null || o === undefined) && (n.opt || chained(n.o))) return undefined;
      return member(o, typeof n.key === "string" ? n.key : evaluate(n.key, scope, run), run);
    }
    case "call": {
      const f = evaluate(n.f, scope, run);
      if ((f === null || f === undefined) && (n.opt || chained(n.f))) return undefined;
      if (!(f instanceof Fn)) throw new ExprError(n.f.t === "get" && typeof n.f.key === "string" ? `unknown function "${n.f.key}"` : "not a function");
      return run.call(f, argList(n.args, scope, run));
    }
    case "un": {
      if (n.op === "typeof") {
        const v = evaluate(n.v, scope, run);
        return v instanceof Fn ? "function" : typeof v;
      }
      const v = evaluate(n.v, scope, run);
      return n.op === "!" ? !truthy(v) : n.op === "-" ? -toNumber(v) : toNumber(v);
    }
    case "bin":
      return binary(n.op, evaluate(n.a, scope, run), evaluate(n.b, scope, run), run);
    case "log": {
      const a = evaluate(n.a, scope, run);
      const useA = n.op === "&&" ? !truthy(a) : n.op === "||" ? truthy(a) : a !== null && a !== undefined;
      return useA ? a : evaluate(n.b, scope, run);
    }
    case "cond":
      return evaluate(truthy(evaluate(n.c, scope, run)) ? n.a : n.b, scope, run);
  }
}

/** a?.b.c: after an optional link, the rest of the chain is skipped too. */
const chained = (n: Node): boolean => (n.t === "get" || n.t === "call") && (n.opt || chained(n.t === "get" ? n.o : n.f));
