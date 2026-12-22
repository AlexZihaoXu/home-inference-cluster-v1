// KaTeX, its markup as hast, and the Markdown math parser (INF-1 r9). Loaded only when a reply has math (lib/math-loader.ts):
// KaTeX is about a fifth of the app's JavaScript.
// - Safe options: no \href / \url / \includegraphics / \htmlClass … (trust: false), limited macro
//   expansion and sizes, no warnings for non-standard input.
// - Each formula's markup is cached, so a paragraph that's still streaming doesn't run KaTeX again for
//   the formulas it already has (Streamdown re-runs the whole block when its text grows).

import { createMathPlugin } from "@streamdown/math";
import { fromHtmlIsomorphic } from "hast-util-from-html-isomorphic";
import katex from "katex";
import { rehypeMath } from "./rehype-math";

// remark-math with $$ … $$ only (normalizeMath has turned \( \), \[ \] and Pandoc-style $ … $ into
// it, and prices stay text); rendering by our rehype step (after sanitize and harden). The package's
// own rehype step (and with it KaTeX) is why the parser is loaded here, on demand, too.
export const mathPlugin = { ...createMathPlugin({ singleDollarTextMath: false }), rehypePlugin: rehypeMath };

export type HNode = { type: string; tagName?: string; value?: string; properties?: Record<string, unknown>; children?: HNode[] };

export const KATEX_OPTIONS = {
  trust: false,
  maxExpand: 500,
  maxSize: 20,
  strict: "ignore",
  throwOnError: true,
  output: "htmlAndMathml",
} as const;

/** Numbered environments without their "(1)" (as ChatGPT shows them), unless the formula has a \tag. */
const NUMBERED = /\\(begin|end)\{(equation|align|alignat|gather|multline|eqnarray)\}/g;
export function unnumbered(tex: string): string {
  return /\\tag\b/.test(tex) ? tex : tex.replace(NUMBERED, (_, be: string, env: string) => `\\${be}{${env}*}`);
}

const cache = new Map<string, HNode[]>();
const CACHE_MAX = 400;

/** KaTeX's markup for a formula as hast, or null if KaTeX can't render it. */
export function renderTex(tex: string, display: boolean): HNode[] | null {
  const key = (display ? "D" : "I") + tex;
  let nodes = cache.get(key);
  if (nodes === undefined) {
    try {
      const plain = unnumbered(tex);
      let html: string;
      try {
        html = katex.renderToString(plain, { ...KATEX_OPTIONS, displayMode: display });
      } catch (err) {
        if (plain === tex) throw err;
        html = katex.renderToString(tex, { ...KATEX_OPTIONS, displayMode: display }); // no starred form
      }
      nodes = fromHtmlIsomorphic(html, { fragment: true }).children as HNode[];
    } catch {
      nodes = [];
    }
    if (cache.size >= CACHE_MAX) cache.delete(cache.keys().next().value!);
    cache.set(key, nodes);
  } else {
    // Most recently used last.
    cache.delete(key);
    cache.set(key, nodes);
  }
  return nodes.length ? structuredClone(nodes) : null;
}
