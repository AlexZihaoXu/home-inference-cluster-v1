// A formula with the current values in it (INF-5): LaTeX, where ${…} is an expression as in the other
// tags. Put together so it reads well for any value: "x + -3" becomes "x - 3", "1x" becomes "x".

import { evaluate, matchBrace, parseExpr, toText, type Run, type Scope } from "./expr";
import { short } from "./numeric";

/** A value's LaTeX: a number in plain digits, a text with its signs kept from meaning something. */
function value(src: string, scope: Scope, run: Run): string {
  try {
    const v = evaluate(parseExpr(src), scope, run);
    const s = typeof v === "number" ? short(v, 6) : toText(v, run);
    return s.replace(/[\\{}^_~]/g, "").replace(/−/g, "-").replace(/([$%#&])/g, "\\$1").replace(/(\d),(?=\d{3})/g, "$1{,}").replace(/·10([⁻⁰¹²³⁴⁵⁶⁷⁸⁹]+)/g, (_, e: string) => ` \\cdot 10^{${[...e].map((c) => (c === "⁻" ? "-" : "⁰¹²³⁴⁵⁶⁷⁸⁹".indexOf(c))).join("")}}`).replace(/€/g, "\\text{€}").replace(/∞/g, "\\infty ") || "\\text{–}";
  } catch {
    return "\\text{–}";
  }
}

const OPEN = "\u0001";
const CLOSE = "\u0002";

/** The LaTeX to draw. Without `done`, what's unfinished at the end is left out. */
export function formulaTex(source: string, scope: Scope, run: Run): string {
  const src = source.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&").trim().replace(/^(?:\$\$|\\\[|\\\()\s*/, "").replace(/\s*(?:\$\$|\\\]|\\\))$/, "");
  let s = "";
  for (let i = 0; i < src.length; ) {
    // P.x isn't LaTeX: a point's place, written without the braces.
    const spot = /[A-Z]/.test(src[i]!) && !/[A-Za-z\\]/.test(src[i - 1] ?? "") ? /^[A-Z]\w*\.[xy](?!\w)/.exec(src.slice(i, i + 40))?.[0] : undefined;
    if (spot) {
      s += OPEN + value(spot, scope, run) + CLOSE;
      i += spot.length;
      continue;
    }
    // ${…}, and {{…}} from other habits
    const at = src[i] === "$" && src[i + 1] === "{" ? i + 1 : src.startsWith("{{", i) && src[i + 2] !== "{" ? i : -1;
    const e = at < 0 ? -1 : matchBrace(src, at);
    if (e < 0) {
      s += src[i] === OPEN || src[i] === CLOSE ? "" : src[i];
      i++;
      continue;
    }
    const inner = src.slice(at + 1, e);
    s += OPEN + value(at === i ? inner.trim().replace(/^\{|\}$/g, "") : inner, scope, run) + CLOSE;
    i = e + 1;
  }
  s = s.replace(/(?<!\\)\$/g, "");
  return s
    // a + -3 → a - 3, x - -2 → x + 2; at the start of something a sign stays one sign
    .replace(/([+-])\s*\u0001-/g, (_, op: string) => (op === "+" ? `- ${OPEN}` : `+ ${OPEN}`))
    .replace(/(^|[=({&]|\\\\)\s*\+ \u0001/g, `$1${OPEN}`)
    // 2 · -3 and (-3)² need their parentheses
    .replace(/(\\cdot|\\times|\\div|[*/\w)}\u0002])(\s*)\u0001(-[^\u0002]*)\u0002/g, (m, a: string, sp: string, v: string) => (/^[a-z]$/i.test(a) && sp && !/\\/.test(a) ? m : `${a}${sp}${OPEN}(${v.replace(/^-/, "\u0003")})${CLOSE}`))
    .replace(/\u0001(-[^\u0002]*)\u0002(?=\s*(?:\^|!))/g, `${OPEN}($1)${CLOSE}`)
    // 1x → x
    .replace(/\u0001(-?)1\u0002(?=\s*(?:[a-zA-Z(]|\\(?:sin|cos|tan|ln|log|sqrt|theta|pi|left|frac|cdot\s*[a-z]\b)(?![a-z])))/g, (_, sign: string) => sign)
    // 4a becoming 43: a dot between numbers
    .replace(/(\d)(\s*)\u0001(?=\d)/g, `$1 \\cdot ${OPEN}`).replace(/(\d)\u0002(\s*)(?=\u0001?\d)/g, `$1${CLOSE} \\cdot `)
    .replace(/\u0003/g, "-").replace(/[\u0001\u0002]/g, "")
    .replace(/^([\s\S]*(?:\\\\|&)[\s\S]*)$/, (all) => (/\\begin\{/.test(all) ? all : `\\begin{aligned}${all}\\end{aligned}`));
}
