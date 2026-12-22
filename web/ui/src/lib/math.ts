// Math in replies (INF-1 r9). Models write LaTeX in four ways: \( … \) and $ … $ inline, \[ … \] and
// $$ … $$ for display. The Markdown parser (remark-math, from @streamdown/math) only knows $$ … $$, so
// before parsing, normalizeMath rewrites the others into that form:
//   \( x \)          → $$ x $$                    (inline, same length)
//   $x$ (Pandoc rule) → $$x$$                     (inline)
//   \[ x \], $$ x $$ alone on their lines → a $$ fence block on lines of its own (display)
//   \[ x \] inside a sentence → $$ x $$           (inline)
// Code (fences and `spans`) is never touched, and an escaped \$ stays a dollar sign.
//
// A single $ is math only by Pandoc's rule, so prices stay text: the opening $ is followed by a
// non-space, the closing $ (the next unescaped $ on the line) has a non-space before it and no digit
// after it. On top of that, a $ followed by a plain number and then a space or punctuation ("$5 and",
// "$20/month" is not: see MONEY) never opens, and single-dollar math is at most MAX_INLINE characters.
//
// mathHold tells smooth streaming (safeCut) where to wait: a formula shows whole once it's closed, its
// raw LaTeX never shows while it's still arriving. A lone $ that turns out not to be math is released
// as soon as that's known (the next $, the end of the line, or MAX_INLINE characters).

/** Single-dollar math is at most this many characters (longer: text, and the hold ends there). */
export const MAX_INLINE = 120;
/** A \( … \) formula longer than this isn't waited for. */
const MAX_PAREN = 2000;
/** A display formula longer than this isn't waited for. */
const MAX_DISPLAY = 8000;

/** "$5", "$1,200.50", "$3.5k" followed by a space, punctuation or the end of the line: a price. */
const MONEY = /^\$\d[\d.,]*[kKmMbB]?(?=[\s)!?;:/,.\-–—+*]|$)/;

export type MathKind = "$" | "$$" | "\\(" | "\\[";

export interface MathSpan {
  kind: MathKind;
  /** Index of the opening delimiter. */
  start: number;
  /** Index just after the closing delimiter. */
  end: number;
  /** The delimiters' lengths (1 for $, 2 for the others). */
  delim: number;
}

export interface MathScan {
  spans: MathSpan[];
  /** While the text is still arriving: where an opener whose formula isn't complete yet starts (or null). */
  hold: number | null;
}

const isSpace = (c: string | undefined) => c === " " || c === "\t" || c === "\n" || c === "\r";
const isDigit = (c: string | undefined) => c !== undefined && c >= "0" && c <= "9";
const PUNCT = /[!-/:-@[-`{-~]/;

const FENCE_OPEN = /^[ \t>]*(?:(?:[-*+]|\d{1,9}[.)])[ \t]+)?[ \t]*(`{3,}|~{3,})/;
const FENCE_CLOSE = /^[ \t>]*(`{3,}|~{3,})[ \t]*$/;

function lineEndAt(t: string, i: number) {
  const e = t.indexOf("\n", i);
  return e < 0 ? t.length : e;
}

/** A blank line (only spaces and quote markers) starts at `i` (just after a newline). */
function blankLineAt(t: string, i: number) {
  const e = lineEndAt(t, i);
  return e < t.length && /^[ \t>]*$/.test(t.slice(i, e));
}

/**
 * Find the formulas in `t`, skipping code. With `final` false (the text is still arriving), an opener
 * whose formula can't be decided yet is reported as `hold` and scanning stops there.
 */
export function scanMath(t: string, final: boolean): MathScan {
  const spans: MathSpan[] = [];
  const len = t.length;
  let i = 0;
  let atLineStart = true;
  const hold = (at: number): MathScan => ({ spans, hold: final ? null : at });

  while (i < len) {
    // Fenced code: skip to its closing fence (an unclosed fence runs to the end).
    if (atLineStart) {
      atLineStart = false;
      const le = lineEndAt(t, i);
      const m = FENCE_OPEN.exec(t.slice(i, le));
      if (m) {
        const run = m[1]!;
        let j = le + 1;
        let closed = false;
        while (j <= len) {
          const e = lineEndAt(t, j);
          const c = FENCE_CLOSE.exec(t.slice(j, e));
          if (c && c[1]![0] === run[0] && c[1]!.length >= run.length) {
            i = e + 1;
            closed = true;
            break;
          }
          if (e >= len) break;
          j = e + 1;
        }
        if (!closed) return { spans, hold: null };
        atLineStart = true;
        continue;
      }
    }
    const c = t[i]!;
    if (c === "\n") {
      i++;
      atLineStart = true;
      continue;
    }
    // Inline code: a run of backticks up to the same run (unclosed: code until a blank line, as the
    // streaming renderer shows it).
    if (c === "`") {
      let n = 1;
      while (t[i + n] === "`") n++;
      const run = "`".repeat(n);
      let j = i + n;
      let close = -1;
      while (j < len) {
        const k = t.indexOf(run, j);
        if (k < 0) break;
        if (t[k + n] === "`" || t[k - 1] === "`") {
          let e = k;
          while (t[e] === "`") e++;
          j = e;
          continue;
        }
        const nl = t.slice(i, k).search(/\n[ \t>]*\n/);
        if (nl < 0) close = k;
        break;
      }
      if (close >= 0) {
        i = close + n;
        continue;
      }
      const blank = t.slice(i).search(/\n[ \t>]*\n/);
      if (blank < 0) return { spans, hold: null };
      i = i + blank + 1;
      atLineStart = true;
      continue;
    }
    if (c === "\\") {
      const d = t[i + 1];
      if (d === "(" || d === "[") {
        const kind: MathKind = d === "(" ? "\\(" : "\\[";
        const closer = d === "(" ? ")" : "]";
        const max = d === "(" ? MAX_PAREN : MAX_DISPLAY;
        let j = i + 2;
        let end = -1;
        let broke = false;
        while (j < len) {
          const ch = t[j]!;
          if (ch === "\\") {
            if (t[j + 1] === closer) {
              end = j + 2;
              break;
            }
            j += 2;
            continue;
          }
          if (ch === "\n" && d === "(" && blankLineAt(t, j + 1)) {
            broke = true;
            break;
          }
          if (j - i > max) {
            broke = true;
            break;
          }
          j++;
        }
        if (end > 0 && t.slice(i + 2, end - 2).trim()) {
          spans.push({ kind, start: i, end, delim: 2 });
          i = end;
          continue;
        }
        if (!final && end < 0 && !broke && j >= len) return hold(i);
        i += 2;
        continue;
      }
      i += d !== undefined && PUNCT.test(d) ? 2 : 1;
      continue;
    }
    if (c === "$") {
      if (i + 1 >= len) {
        if (final) break;
        return hold(i);
      }
      if (t[i + 1] === "$") {
        // $$ … $$ (inline or display).
        if (t[i + 2] === "$") {
          // "$$$": not ours; skip the run.
          let e = i;
          while (t[e] === "$") e++;
          i = e;
          continue;
        }
        let j = i + 2;
        let end = -1;
        while (j < len) {
          const ch = t[j]!;
          if (ch === "\\") {
            j += 2;
            continue;
          }
          if (ch === "$") {
            if (t[j + 1] === "$") end = j + 2;
            break;
          }
          if (j - i > MAX_DISPLAY) break;
          j++;
        }
        if (end > 0 && t.slice(i + 2, end - 2).trim()) {
          spans.push({ kind: "$$", start: i, end, delim: 2 });
          i = end;
          continue;
        }
        if (!final && end < 0 && j >= len - 1 && len - i <= MAX_DISPLAY) return hold(i);
        i += 2;
        continue;
      }
      // A single $: Pandoc's rule.
      const next = t[i + 1]!;
      if (isSpace(next)) {
        i++;
        continue;
      }
      const head = t.slice(i, Math.min(len, i + 24));
      // A number running to the end of what has arrived: can't tell yet ("$5" then " and" or "$").
      if (!final && /^\$\d[\d.,]*[kKmMbB]?$/.test(head) && i + head.length >= len) return hold(i);
      const money = MONEY.exec(head);
      if (money) {
        i += money[0].length;
        continue;
      }
      const le = lineEndAt(t, i);
      let j = i + 1;
      let close = -1;
      while (j < le) {
        const ch = t[j]!;
        if (ch === "\\") {
          j += 2;
          continue;
        }
        if (ch === "$") {
          close = j;
          break;
        }
        j++;
      }
      if (close < 0) {
        // No closing $ on the line (yet).
        if (le >= len && len - i <= MAX_INLINE + 1 && !final) return hold(i);
        i++;
        continue;
      }
      if (close + 1 >= len && !final) return hold(i); // can't see what follows the closer yet
      const ok = close - i - 1 <= MAX_INLINE && !isSpace(t[close - 1]) && !isDigit(t[close + 1]) && t[close + 1] !== "$";
      if (ok) {
        spans.push({ kind: "$", start: i, end: close + 1, delim: 1 });
        i = close + 1;
      } else i = close; // the $ there may open a formula of its own
      continue;
    }
    i++;
  }
  return { spans, hold: null };
}

// ---------------------------------------------------------------------------------------------------
// Rewriting into the parser's form

/** Normalized text plus a map from its positions back to the original's. */
export interface NormalizedMath {
  text: string;
  /** The text has formulas. */
  hasMath: boolean;
  /** Position in `text` → position in the original (monotonic; inserted characters map to where they were inserted). */
  toSource: ((i: number) => number) | null;
}

/** The line's text before `at` is only container syntax (indent, "> ", a list marker): its prefix. */
function containerPrefix(t: string, at: number): { prefix: string; cont: string } | null {
  const ls = t.lastIndexOf("\n", at - 1) + 1;
  const prefix = t.slice(ls, at);
  const m = /^((?:[ \t]*>)*[ \t]*)((?:[-*+]|\d{1,9}[.)])[ \t]+)?([ \t]*)$/.exec(prefix);
  if (!m) return null;
  return { prefix, cont: m[1]! + " ".repeat((m[2] ?? "").length) + m[3]! };
}

const onlySpaceToLineEnd = (t: string, i: number) => /^[ \t]*$/.test(t.slice(i, lineEndAt(t, i)));
const isTableLine = (t: string, i: number) => /^[ \t]*\|/.test(t.slice(t.lastIndexOf("\n", i - 1) + 1, i + 1));

class Builder {
  parts: string[] = [];
  len = 0;
  /** n: position in the output; s: position in the source; copy: the piece is a copy (else inserted). */
  segs: Array<{ n: number; s: number; copy: boolean }> = [];
  constructor(private readonly src: string) {}
  copy(from: number, to: number) {
    if (to <= from) return;
    this.segs.push({ n: this.len, s: from, copy: true });
    this.parts.push(this.src.slice(from, to));
    this.len += to - from;
  }
  emit(text: string, at: number) {
    if (!text) return;
    this.segs.push({ n: this.len, s: at, copy: false });
    this.parts.push(text);
    this.len += text.length;
  }
  result(): NormalizedMath {
    const segs = this.segs;
    const toSource = (i: number) => {
      let lo = 0;
      let hi = segs.length - 1;
      if (hi < 0) return i;
      while (lo < hi) {
        const mid = (lo + hi + 1) >> 1;
        if (segs[mid]!.n <= i) lo = mid;
        else hi = mid - 1;
      }
      const g = segs[lo]!;
      return g.copy ? g.s + Math.max(0, i - g.n) : g.s;
    };
    return { text: this.parts.join(""), hasMath: true, toSource };
  }
}

const cache = new Map<string, NormalizedMath>();

/** Rewrite the text's formulas into $$ … $$ (see the top of this file). Cached for recent texts. */
export function normalizeMath(t: string): NormalizedMath {
  if (!t.includes("$") && !t.includes("\\(") && !t.includes("\\[")) return { text: t, hasMath: false, toSource: null };
  const hit = cache.get(t);
  if (hit) return hit;
  const { spans } = scanMath(t, true);
  let out: NormalizedMath;
  if (!spans.length) out = { text: t, hasMath: false, toSource: null };
  else {
    const b = new Builder(t);
    let at = 0;
    for (const s of spans) {
      b.copy(at, s.start);
      const innerFrom = s.start + s.delim;
      const innerTo = s.end - s.delim;
      const table = isTableLine(t, s.start);
      const cp = (s.kind === "$$" || s.kind === "\\[") && !table ? containerPrefix(t, s.start) : null;
      if (cp && onlySpaceToLineEnd(t, s.end)) {
        // Display: "$$" on a line of its own, the formula, "$$" on a line of its own.
        b.emit("$$", s.start);
        let inner = t.slice(innerFrom, innerTo);
        let from = innerFrom;
        const lead = /^[ \t]*\n/.exec(inner);
        if (lead) {
          b.copy(from, from + lead[0].length);
          from += lead[0].length;
          inner = inner.slice(lead[0].length);
        } else {
          const sp = /^[ \t]*/.exec(inner)![0].length;
          b.emit("\n" + cp.cont, from);
          from += sp;
          inner = inner.slice(sp);
        }
        // Copy line by line, leaving out blank lines (they would end the block).
        const lines = inner.split("\n");
        let pos = from;
        lines.forEach((line, k) => {
          const blank = /^[ \t>]*$/.test(line);
          if (k < lines.length - 1) {
            if (!blank) b.copy(pos, pos + line.length + 1);
          } else if (blank && lines.length > 1) {
            b.copy(pos, pos + line.length); // the closing line's own prefix
          } else {
            b.copy(pos, pos + line.length);
            b.emit("\n" + cp.cont, pos + line.length);
          }
          pos += line.length + 1;
        });
        b.emit("$$", innerTo);
      } else {
        // Inline: "$$" + formula + "$$". In a table row, a | would end the cell: \vert instead.
        b.emit("$$", s.start);
        if (!table) b.copy(innerFrom, innerTo);
        else {
          let p = innerFrom;
          const inner = t.slice(innerFrom, innerTo);
          const re = /\\?\|/g;
          for (let m = re.exec(inner); m; m = re.exec(inner)) {
            b.copy(p, innerFrom + m.index);
            b.emit("\\vert ", innerFrom + m.index);
            p = innerFrom + m.index + m[0].length;
          }
          b.copy(p, innerTo);
        }
        b.emit("$$", innerTo);
      }
      at = s.end;
    }
    b.copy(at, t.length);
    out = b.result();
  }
  if (cache.size >= 16) cache.delete(cache.keys().next().value!);
  cache.set(t, out);
  return out;
}

// ---------------------------------------------------------------------------------------------------
// For safeCut

let gate: (() => boolean) | null = null;
/** Set by math-loader: false while KaTeX isn't loaded (and starts loading it). Unset: always ready. */
export function setMathGate(fn: (() => boolean) | null) {
  gate = fn;
}
/** Formulas can be shown now. */
export const mathReady = () => !gate || gate();

const scanCache = new Map<string, MathScan>();

/** scanMath, remembered for the last few texts (safeCut runs every frame on the same text). */
export function scanMathCached(t: string, final: boolean): MathScan {
  const key = (final ? "1" : "0") + t;
  const hit = scanCache.get(key);
  if (hit) return hit;
  const r = scanMath(t, final);
  if (scanCache.size >= 8) scanCache.delete(scanCache.keys().next().value!);
  scanCache.set(key, r);
  return r;
}

/** `t` with each formula's characters replaced by "x" (newlines kept), so the other cut rules ignore them. */
export function maskMath(t: string, spans: MathSpan[]): string {
  if (!spans.length) return t;
  let out = "";
  let at = 0;
  for (const s of spans) {
    out += t.slice(at, s.start) + t.slice(s.start, s.end).replace(/[^\n]/g, "x");
    at = s.end;
  }
  return out + t.slice(at);
}
