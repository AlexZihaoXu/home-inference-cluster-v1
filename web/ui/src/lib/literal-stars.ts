// "0.5*k*x*x" is a product, but Markdown reads it as emphasis: the stars go and the rest turns italic, often for a whole
// paragraph. Models write like that a lot while thinking. A single star with something to multiply on both sides gets a
// backslash, which makes it a plain star. Real emphasis has a space or the start of the line before its first star, and
// a space or punctuation after its last one.

import { codeRanges } from "./citations";
import { scanMath } from "./math";

const PRODUCT = /(?<=[\p{L}\p{N})\]}])\*(?=[\p{L}\p{N}([{]|\.\d|-[\p{L}\p{N}(]|-\.\d)/gu;

/** `inserted`: positions of the added backslashes in the result. */
export function literalStars(md: string): { text: string; inserted: number[] } {
  const found = md.includes("*") ? [...md.matchAll(PRODUCT)].map((m) => m.index) : [];
  if (found.length === 0) return { text: md, inserted: [] };
  const skip: Array<readonly [number, number]> = [...codeRanges(md), ...(/\$|\\[([]/.test(md) ? scanMath(md, true).spans.map((s) => [s.start, s.end] as const) : [])];
  let text = "";
  let from = 0;
  const inserted: number[] = [];
  for (const p of found) {
    if (skip.some(([a, b]) => p >= a && p < b)) continue;
    text += md.slice(from, p);
    inserted.push(text.length);
    text += "\\";
    from = p;
  }
  return { text: text + md.slice(from), inserted };
}
