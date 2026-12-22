import { describe, expect, test } from "bun:test";
import { evaluate, ExprError, Fn, matchBrace, NONE, parseExpr, Run, toText, toValue, type Scope, type Value } from "./expr";

const scope = (vars: Record<string, unknown> = {}): Scope => ({ get: (n) => (Object.hasOwn(vars, n) ? toValue(vars[n]) : NONE) });
const ev = (src: string, vars: Record<string, unknown> = {}, run = new Run()): Value => evaluate(parseExpr(src), scope(vars), run);
/** The value, or "error" for an ExprError. Anything else that's thrown is a bug. */
const safe = (src: string, vars: Record<string, unknown> = {}): Value | "error" => {
  try {
    return ev(src, vars);
  } catch (e) {
    if (e instanceof ExprError) return "error";
    throw e;
  }
};

describe("the same results as JavaScript", () => {
  const vars = { a: 7, b: 2.5, s: "Hello", t: true, list: [3, 1, 2], items: [{ name: "Tea", price: 3 }, { name: "Cake", price: 4.5 }], o: { x: 1, y: { z: 2 } } };
  const cases = [
    "a + b * 2", "(a + b) * 2", "a - b - 1", "2 ** 3 ** 2", "(-a) ** 0 + 1", "a % 3", "10 / 4", "1e3 + 0.5", ".5 + 1", "0xff", "1_000 * 2",
    "a > b", "a >= 7 && b < 3", "a < 1 || t", "!t", "!!a", "a === 7", "a !== 7", "null ?? 5", "0 || 3", "0 ?? 3", "t ? 'yes' : 'no'", "a > 5 ? a > 6 ? 'big' : 'mid' : 'small'",
    "s + ' ' + a", "'a' + 1 + 2", "1 + 2 + 'a'", "`${s}, ${a + 1}!`", "`n: ${list.map(x => `<${x}>`).join('')}`", "s.toUpperCase()", "s.length", "s[1]", "s.slice(1, 3)", "s.slice(-2)", "s.includes('ell')", "'a,b,c'.split(',')", "' x '.trim()", "'5'.padStart(3, '0')", "'ab'.repeat(3)", "s.replace('l', 'L')", "s.replaceAll('l', 'L')", "s.indexOf('l')", "s.startsWith('He')",
    "list.map(x => x * 2)", "list.map((x, i) => x + i)", "list.filter(x => x > 1)", "list.reduce((s, x) => s + x, 0)", "list.reduce((a, b) => a + b)", "[...list].sort()", "[...list].sort((p, q) => q - p)", "list.slice(1)", "list.concat([4, 5])", "list.includes(2)", "list.indexOf(2)", "list.length", "[...list, 9]", "list.some(x => x > 2)", "list.every(x => x > 0)", "list.find(x => x < 3)", "list.at(-1)", "[1, [2, 3]].flat()", "list.flatMap(x => [x, x])", "list.join('-')", "[].length", "list.findIndex(x => x === 2)",
    "items.map(i => i.price).reduce((a, b) => a + b, 0)", "items.map(({ name, price }) => name + price)", "items.map(i => ({ ...i, price: i.price * 2 }))", "o.y.z", "o['x']", "o?.nope?.deep", "o.nope?.deep.er", "Object.keys(o)", "Object.values({ a: 1, b: 2 })", "Object.entries({ a: 1, b: 2 }).map(([k, v]) => k + v)", "Object.entries({ a: 1 })",
    "Math.round(2.5)", "Math.max(1, 5, 3)", "Math.min(...list)", "Math.max(...list)", "Math.pow(2, 10)", "Math.sqrt(16)", "Math.PI", "Math.floor(-1.5)", "Math.hypot(3, 4)", "Math.log(1)", "(1.005).toFixed(1)", "a.toFixed(2)", "Number('12.5')", "String(5) + 1", "parseInt('42px')", "parseFloat('3.14abc')", "Array.from({ length: 3 }, (_, i) => i * i)", "Array(3).fill(0)", "new Array(2).fill('x')", "[...Array(3).keys()]", "Array.isArray(list)", "isNaN('x')", "typeof a", "typeof s", "typeof o.nope",
    "((x, y = 2) => x * y)(4)", "(([p, q]) => p - q)([5, 3])", "[1,2].map(n => { const k = n * 2; return k + 1; })", "'x' in { x: 1 }", "[1, 2, 3,]", "({ a: 1, 'b c': 2 })['b c']", "1 /* note */ + 2", "a ?.5 : 1",
    "[1,2,3,4].map(y => { let b = 0; for (let i = 0; i < y; i++) { b += i; } return b; })",
    "(() => { let out = []; for (const x of [1, 2, 3, 4, 5]) { if (x === 2) continue; if (x === 5) break; out.push(x * 10); } return out; })()",
    "(n => { if (n > 3) { return 'big'; } else if (n > 1) return 'mid'; else return 'small'; })(2)",
    "(() => { let i = 3; let s = 0; for (; i > 0; i--) s += i; return s })()",
    "(() => { let t = 0; [1, 2, 3].forEach(x => { t += x; }); return t; })()",
  ];
  for (const src of cases) {
    test(src, () => {
      // eslint-disable-next-line no-new-func -- the reference, in the test only
      const js = new Function(...Object.keys(vars), `return (${src});`)(...Object.values(vars));
      expect(JSON.stringify(ev(src, vars))).toBe(JSON.stringify(js));
    });
  }
  test("differences on purpose", () => {
    expect(toText(ev("0.1 + 0.2"))).toBe("0.3"); // shown without the noise
    expect(ev("'5' == 5")).toBe(true);
    expect(ev("'5' === 5")).toBe(true); // an input's text and a number are the same choice
    expect(toText(ev("1 / 0"))).toBe("–");
    expect(toText(ev("undefined"))).toBe("");
    expect(ev("[1, 2].forEach(x => x)")).toBe(undefined);
    expect(ev("a × 2 − 1 ÷ 1", { a: 3 })).toBe(5);
  });
});

describe("helpers", () => {
  const t = (src: string, want: string, vars = {}) => test(src, () => expect(toText(ev(src, vars))).toBe(want));
  t("money(1234.5)", "$1,235"); t("money(1234.5, 2)", "$1,234.50"); t("money(-12, 0)", "−$12"); t("money(5, 2, '€')", "€5.00"); t("money(5, 'EUR')", "€5"); t("money(0/0)", "–"); t("money(-0.2)", "$0");
  t("num(1234.567, 1)", "1,234.6"); t("num(1234.567)", "1,235"); t("num(3.14159)", "3.14"); t("num(12)", "12"); t("num(1/0)", "–");
  t("pct(5)", "5%"); t("pct(12.345, 1)", "12.3%"); t("(1234.5).toLocaleString('en-US', { style: 'currency', currency: 'USD' })", "$1,234.50"); t("(0.256).toLocaleString(undefined, { style: 'percent' })", "26%"); t("(1e6).toLocaleString()", "1,000,000");
  t("date('2026-12-31')", "Thu, Dec 31, 2026"); t("date(addDays('2026-12-31', 1))", "Fri, Jan 1, 2027"); t("daysBetween('2026-12-22', '2027-01-01')", "10"); t("date('soon')", "–");
  t("range(1, 5)", "1, 2, 3, 4, 5"); t("range(3)", "1, 2, 3"); t("range(0, 1, 0.25)", "0, 0.25, 0.5, 0.75, 1"); t("range(5, 1, 2)", "5, 3, 1"); t("range(1, 0)", ""); t("sum([1, 2, 3])", "6"); t("sum(1, 2)", "3"); t("round(2.345, 2)", "2.35");
});

describe("attacks", () => {
  const nothing = [
    "[].constructor", "''.constructor", "(5).constructor", "({}).constructor", "(x => x).constructor", "money.constructor", "Math.constructor", "({}).__proto__", "[].__proto__", "''.__proto__",
    "({}).toString", "({}).hasOwnProperty", "[].map.constructor", "[].map.call", "(x => x).call", "(x => x).bind", "({})['const' + 'ructor']", "[]['__pro' + 'to__']", "[][['constructor']]", "'x'['constructor']", "({ a: 1 }).valueOf", "[]['push']",
  ];
  for (const src of nothing) test(`${src} is nothing`, () => expect(["error", undefined]).toContain(safe(src) as undefined));

  const refused = [
    "window", "globalThis", "self", "document", "this", "process", "Bun", "require('fs')", "import('x')", "eval('1')", "Function('return 1')()", "fetch('/')", "constructor", "__proto__", "hasOwnProperty", "toString",
    "[].constructor.constructor('return 1')()", "(() => {}).constructor('return globalThis')()", "''.constructor.constructor('return 1')()", "Object.getPrototypeOf({})", "Object.defineProperty({}, 'a', {})", "Object.assign", "Reflect.ownKeys({})", "Proxy", "Symbol.iterator", "Array.prototype", "Math.__proto__", "Number.constructor",
    "a = 1", "a.b = 1", "delete a.b", "function f() {}", "class A {}", "(() => { while (true) {} })()", "(() => { a = 5; })()", "(() => { window = 5; })()", "x => { this.y = 1 }", "new Function('1')", "`${constructor}`", "a++", "/re/.test('x')", "'x'.match(/x/)", "async () => 1", "void 0", "throw 1",
  ];
  for (const src of refused) test(`${src} is refused`, () => expect(safe(src, { a: 1 })).toBe("error"));

  test("an own key named like a prototype's is only data", () => {
    const v = ev("({ __proto__: { polluted: 1 }, constructor: 2 })") as Record<string, unknown>;
    expect(Object.getPrototypeOf(v)).toBe(null);
    expect(ev("({ constructor: 2 }).constructor")).toBe(2);
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
    expect(ev("({ ...{ __proto__: { polluted: 1 } } }).polluted")).toBeUndefined();
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
  });
  test("a helper can be passed on, but gives nothing away", () => {
    expect(ev("[1, 2].map(money)")).toEqual(["$1", "$2"]);
    expect(ev("money") instanceof Fn).toBe(true);
    expect(toText(ev("money"))).toBe("");
    expect(toText(ev("[money, x => x]"))).toBe(", ");
  });

  const limits: Array<[string, string]> = [
    ["a long loop", "(() => { let n = 0; for (;;) { n++; } })()"],
    ["loops in loops", "range(1, 9000).map(x => range(1, 9000).length)"],
    ["a list too long", "range(1, 1000000)"],
    ["a list too long, filled", "Array(1e9).fill(0)"],
    ["a list from a length", "Array.from({ length: 1e9 })"],
    ["a text too long", "'x'.repeat(1e9)"],
    ["a text that doubles", "range(1, 60).reduce(s => s + s, 'xx')"],
    ["a list that doubles", "range(1, 60).reduce(l => [...l, ...l], [1, 2])"],
    ["joining into a long text", "range(1, 9999).map(() => 'x'.repeat(1000)).join('')"],
    ["a long separator", "Array(9000).fill('a').join('x'.repeat(40000))"],
    ["replacing into a long text", "'a'.repeat(40000).replaceAll('a', 'b'.repeat(40000))"],
    ["calls without end", "(f => f(f))(f => f(f))"],
    ["sorting with work", "range(1, 9999).sort((a, b) => range(1, 9999).length)"],
    ["nested parentheses", `${"(".repeat(5000)}1${")".repeat(5000)}`],
    ["nested lists", `${"[".repeat(5000)}${"]".repeat(5000)}`],
    ["a chain of calls", `1${".toFixed()".repeat(1500)}`],
    ["a long source", "1+".repeat(20000) + "1"],
    ["nested templates", "`${".repeat(40) + "1" + "}`".repeat(40)],
    ["a chain of minus signs", "-".repeat(9000) + "1"],
  ];
  for (const [name, src] of limits) {
    test(`stops: ${name}`, () => {
      const t = performance.now();
      expect(safe(src)).toBe("error");
      expect(performance.now() - t).toBeLessThan(1500); // stopped, not finished; roomy for a busy build machine
    });
  }
  test("a name that asks for itself through a function stops too", () => {
    const f = parseExpr("n => n > 0 ? f(n - 1) : 0");
    const s: Scope = { get: (n, run) => (n === "f" ? evaluate(f, s, run) : NONE) };
    expect(evaluate(parseExpr("f(20)"), s, new Run())).toBe(0);
    expect(() => evaluate(parseExpr("f(100000)"), s, new Run())).toThrow(ExprError);
  });
  test("one budget can be shared", () => {
    const run = new Run(1000);
    ev("range(1, 500).length", {}, run);
    expect(() => ev("range(1, 600).length", {}, run)).toThrow(ExprError);
  });
  test("random garbage never throws anything but ExprError", () => {
    const bits = ["a", "(", ")", "[", "]", "{", "}", "=>", "+", "-", "*", "?", ":", ".", "?.", "...", ",", "'x'", "`", "${", "1", "=", "==", "&&", "||", "??", "let ", "return ", "if ", "for ", "of ", ";", "\n", "Math", "map", "!", "new ", "typeof ", "in ", "\\", '"', "/*", "//", "ε", "\u0000", "}`"];
    let seed = 7;
    const next = () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff);
    for (let i = 0; i < 20_000; i++) safe(Array.from({ length: 1 + (next() % 14) }, () => bits[next() % bits.length]).join(""), { a: [1, 2] });
  });
});

test("matchBrace finds the end past strings, templates and comments", () => {
  const at = (s: string) => matchBrace(s, 0);
  expect(at("{a}")).toBe(2);
  expect(at("{'}'}")).toBe(4);
  expect(at('{"\\"}"}')).toBe(6);
  expect(at("{`${'}'}`}")).toBe(9);
  expect(at("{/* } */}")).toBe(8);
  expect(at("{{a: 1}}x")).toBe(7);
  expect(at("{'}")).toBe(-1);
  expect(at("{`${a}")).toBe(-1);
});
