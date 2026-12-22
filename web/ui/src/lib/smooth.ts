// Smooth streaming (INF-1), the parts without React so they can be tested with bun test:
//   1. stepReveal: a critically damped spring moves the visible length (in characters, continuous)
//      toward the received length, so clumps of tokens come out as an even flow of letters.
//   2. safeCut: where to cut the received Markdown so a half-typed marker never flashes ("**", "[x]",
//      "1.", a fence's language, a table's header before its separator line).
//   3. FadeClock: when each visible character appeared, and whether it's still fading.
//   4. wrapYoungText: a rehype step that wraps only the newest letters of a block in one element per
//      letter, keyed by the letter's index. Older text stays plain text, so the DOM holds an element
//      per letter only for the last ~0.4 s of text.
//   5. animateLetters: after a render, gives each new letter element its fade (Web Animations, opacity
//      0 → 1, ease-out) starting exactly when the letter appeared. The browser runs the fade; React
//      renders only when letters are revealed, and a re-created element continues where it was.

import { FADE_EASING, SMOOTH, type SmoothConfig } from "./smooth-config";
import { maskMath, mathReady, scanMathCached, type MathSpan } from "./math";
import { findMarkers, markerHold } from "./citations";
import { maskWidgets, widgetSpans } from "@/widgets/spans";

// ---------------------------------------------------------------------------------------------------
// 1. The spring

export interface RevealState {
  /** Visible length in characters (continuous). */
  x: number;
  /** Speed in characters per second. */
  v: number;
}

export interface RevealInput {
  /** Received length (characters). */
  target: number;
  /** Frame time in seconds. */
  dt: number;
  /** Incoming rate estimate (characters per second). */
  rate: number;
  /** The reply has ended: finish quickly. */
  finishing: boolean;
}

/** Below this many characters from the target, the reveal is done. */
const SNAP = 0.5;

/** The lag (characters) beyond which the spring speeds up. */
export function softLag(rate: number, c: SmoothConfig = SMOOTH): number {
  return Math.max(c.minSoftLagChars, rate * c.softLagS);
}

/**
 * One step of a critically damped spring toward `target`, solved exactly for the frame (so the path
 * doesn't depend on the frame rate while ω is constant). Never moves backward, never passes the
 * target, and speeds up when it falls behind (ω × lag / softLag, and a hard cap).
 */
export function stepReveal(s: RevealState, inp: RevealInput, c: SmoothConfig = SMOOTH): RevealState {
  const dt = Math.min(Math.max(inp.dt, 0), c.maxDtS);
  let { x, v } = s;
  const T = inp.target;
  if (x >= T - SNAP) return { x: Math.max(x, T), v: 0 };
  if (dt === 0) return s;
  const soft = softLag(inp.rate, c);
  if (T - x > c.hardLagChars) x = T - soft;
  const lag = T - x;
  const omega = (inp.finishing ? Math.max(c.finishOmega, c.omega) : c.omega) * Math.max(1, lag / soft);
  // x'' = ω²(T − x) − 2ωx', exact over dt with T fixed: e = x − T.
  const e = x - T;
  const k = Math.exp(-omega * dt);
  const tmp = (v + omega * e) * dt;
  let x2 = T + (e + tmp) * k;
  let v2 = (v - omega * tmp) * k;
  if (x2 < x) x2 = x; // never backward
  if (v2 < 0) v2 = 0;
  if (x2 >= T - SNAP) return { x: T, v: 0 }; // never past the target
  return { x: x2, v: v2 };
}

// ---------------------------------------------------------------------------------------------------
// 2. Where to cut the Markdown

/** Inline syntax: a cut right after one of these would show half a marker for a frame. */
const INLINE = new Set(["*", "_", "~", "`", "[", "]", "(", ")", "!", "\\"]);
/**
 * True if a line so far holds only block syntax: quote, list, ordered-list and heading markers, a task
 * box, or a rule / fence / table-separator in progress ("> - [ ] ", "12.", "## ", "---", "|--").
 */
export function lineSyntaxOnly(head: string): boolean {
  let s = head.replace(/^[ \t]+/, "");
  for (;;) {
    const m = /^>[ \t]*/.exec(s);
    if (!m || !m[0]) break;
    s = s.slice(m[0].length);
  }
  if (/^\d{1,9}[.)]?$/.test(s)) return true; // an ordered-list marker so far
  s = s.replace(/^\d{1,9}[.)][ \t]+/, "").replace(/^[-*+][ \t]+/, "");
  if (/^\[[ xX]?\]?$/.test(s)) return true; // a task box so far
  s = s.replace(/^\[[ xX]\][ \t]*/, "").replace(/^#{1,6}([ \t]+|$)/, "");
  return /^[-*+=_`~|: \t]*$/.test(s);
}
const FENCE = /^ {0,3}(`{3,}|~{3,})/;
/** Link text longer than this isn't held back (see safeCut). */
const MAX_LINK_TEXT = 160;
const TABLE_SEP = /^[ \t]*\|?[ \t]*:?-+:?[ \t]*(\|[ \t]*:?-*:?[ \t]*)*\|?[ \t]*$/;

const lineStart = (t: string, i: number) => (i <= 0 ? 0 : t.lastIndexOf("\n", i - 1) + 1);
const lineEnd = (t: string, i: number) => t.indexOf("\n", i);
const pipeLine = (t: string, ls: number) => /^[ \t]*\|/.test(t.slice(ls, ls + 16));
const prevLine = (t: string, ls: number) => (ls === 0 ? -1 : lineStart(t, ls - 1));

/** If the line at `ls` is a table's first (header) row or second (separator) row: the header's start. */
function tableHeader(t: string, ls: number): number {
  if (!pipeLine(t, ls)) return -1;
  const p = prevLine(t, ls);
  if (p < 0 || !pipeLine(t, p)) return ls; // first pipe line: a header
  const pp = prevLine(t, p);
  if (pp < 0 || !pipeLine(t, pp)) return p; // second pipe line: the separator, header above
  return -1; // a body row
}

let segmenter: Intl.Segmenter | null | undefined;
/** Move `cut` forward to a grapheme boundary (an emoji with a skin tone or joiner shows whole). */
export function graphemeCut(t: string, cut: number): number {
  if (cut <= 0 || cut >= t.length) return Math.max(0, Math.min(cut, t.length));
  if (segmenter === undefined) segmenter = typeof Intl !== "undefined" && "Segmenter" in Intl ? new Intl.Segmenter() : null;
  if (!segmenter) {
    const c = t.charCodeAt(cut);
    return c >= 0xdc00 && c <= 0xdfff ? cut + 1 : cut;
  }
  const from = Math.max(0, cut - 32);
  let at = from;
  for (const g of segmenter.segment(t.slice(from, Math.min(t.length, cut + 32)))) {
    at = from + g.index;
    if (at >= cut) return at;
  }
  return Math.min(t.length, cut + 32);
}

/**
 * The visible length for a reveal position `n` in the received text `t`: never ends on a half-typed
 * Markdown marker. Moves forward over syntax (it doesn't render, so showing it early costs nothing)
 * when the text after it has arrived; otherwise holds back to before it. With `final` (the text won't
 * grow) nothing is held back. Always returns a value in [0, t.length].
 */
export function safeCut(whole: string, n: number, final: boolean): number {
  const len = whole.length;
  let cut = Math.max(0, Math.min(Math.floor(n), len));
  // Widgets (INF-5) aren't Markdown: their parser copes with any cut, and an app shows nothing until
  // it's complete, so it's passed at once. The rules below see widgets as plain letters.
  const widgets = widgetSpans(whole);
  for (const w of widgets) {
    if (cut <= w.start || cut > w.end || (cut === w.end && !w.open)) continue;
    return widgetCut(whole, w, cut, final);
  }
  return markdownCut(widgets.length ? maskWidgets(whole, widgets) : whole, cut, final);
}

/** safeCut inside a widget. */
export function widgetCut(whole: string, w: { start: number; end: number; app: boolean }, cut: number, final: boolean): number {
  if (w.app) return w.end;
  let at = graphemeCut(whole, cut);
  if (!final) while (at > w.start && INLINE.has(whole[at - 1]!)) at--;
  // A citation in its text shows whole, or not yet.
  const cite = /\[S[\dS,; ]*$/.exec(whole.slice(Math.max(w.start, at - 40), at));
  if (cite) {
    const close = whole.indexOf("]", at);
    if (close >= 0 && close - at < 40) at = close + 1;
    else if (!final) at -= cite[0].length;
  }
  return at;
}

/** safeCut in Markdown, with widgets as plain letters. */
export function markdownCut(text: string, cut: number, final: boolean): number {
  const len = text.length;
  // Formulas (lib/math.ts): wait at the opener of one that's still arriving; a complete one shows
  // whole. The other rules see formulas as plain letters, so syntax inside them ("_", "[") is ignored.
  const math = text.includes("$") || text.includes("\\") ? scanMathCached(text, final) : null;
  let hold = math?.hold ?? len;
  // KaTeX not loaded yet (math-loader): wait at the first formula while it loads.
  if (math && (math.spans.length || math.hold !== null) && !mathReady()) hold = Math.min(hold, math.spans[0]?.start ?? len);
  if (cut > hold) cut = hold;
  const spans = math?.spans ?? [];
  const t = math ? maskMath(text, spans) : text;
  // A citation marker that's still arriving ("[S", "[S3, S", "[S3]" that "[S5]" may follow): wait at its start,
  // so the chip appears once, whole (lib/citations).
  if (!final) {
    const h = markerHold(t);
    if (h >= 0) hold = Math.min(hold, h);
  }
  return Math.min(hold, cutRules(t, cut, final, spans));
}

/** The end of the formula that `cut` falls inside, or `cut`. */
function pastFormula(spans: MathSpan[], cut: number): number {
  let lo = 0;
  let hi = spans.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const s = spans[mid]!;
    if (cut <= s.start) hi = mid - 1;
    else if (cut >= s.end) lo = mid + 1;
    else return s.end;
  }
  return cut;
}

function cutRules(t: string, n: number, final: boolean, spans: MathSpan[]): number {
  const len = t.length;
  let cut = pastFormula(spans, n);
  // At the received end the rules still apply while the reply streams ("**" alone must not show).
  if (cut === 0 || (cut === len && (final || !INLINE.has(t[len - 1]!)))) return cut;
  for (let guard = 0; guard < 8; guard++) {
    cut = pastFormula(spans, cut);
    const before = cut;
    const ls = lineStart(t, cut);
    const le = lineEnd(t, ls);
    const head = t.slice(ls, cut);

    // A fence line ("```ts") shows whole, so the language label never flickers.
    if (FENCE.test(t.slice(ls, Math.min(len, ls + 8))) && cut > ls) {
      if (le >= 0) cut = Math.max(cut, le + 1);
      else return final ? len : ls;
    }
    // A table's header row waits for its separator line, then both show at once (otherwise the
    // header shows as a line of text with pipes until the separator is complete).
    else if (tableHeader(t, ls) >= 0) {
      const hs = tableHeader(t, ls);
      const hle = lineEnd(t, hs);
      if (hle < 0) return final ? len : hs;
      const sle = lineEnd(t, hle + 1);
      if (sle < 0 && !final) return hs; // separator not complete yet (or not a table: wait one line)
      const sep = t.slice(hle + 1, sle < 0 ? len : sle);
      if (TABLE_SEP.test(sep) && sep.includes("-")) cut = Math.max(cut, sle < 0 ? len : sle + 1);
    }
    // Only block markers so far on this line ("- ", "1.", "## ", "> ", "- [ ]", "---"): include the
    // first real character, or the whole line if it has none (a rule, a table separator).
    else if (head.length > 0 && lineSyntaxOnly(head)) {
      const stop = le < 0 ? len : le;
      let j = cut;
      while (j < stop && lineSyntaxOnly(t.slice(ls, j + 1))) j++;
      if (j < stop) cut = j + 1;
      else if (le >= 0) cut = le + 1;
      else return final ? len : ls;
    }

    // Link text "[the docs": wait until the whole link has arrived, then show it at once. Until then
    // remend renders an unfinished link (which our link hardening shows as "[blocked]"), and the switch
    // to the finished link would restart the fade of its letters. Not for long brackets (an aside in
    // [brackets] without a link shows as it comes).
    {
      const from = Math.max(lineStart(t, cut), cut - MAX_LINK_TEXT);
      const near = t.slice(from, cut);
      const ob = from + near.lastIndexOf("[");
      if (ob >= from && !near.includes("]", ob - from)) {
        const nl = lineEnd(t, cut);
        const cb = t.indexOf("]", cut);
        if (cb >= 0 && (nl < 0 || cb < nl)) {
          if (t[cb + 1] === "(") {
            const pc = t.indexOf(")", cb + 2);
            if (pc >= 0 && (nl < 0 || pc < nl)) cut = pc + 1;
            else if (nl < 0) return final ? len : ob;
          } else if (cb + 1 >= len) return final ? len : ob; // can't tell yet whether "(" follows
        } else if (nl < 0) return final ? len : ob;
      }
    }

    // Inside a complete run of citation markers ("[S3, S5]"): show it whole (it renders as one chip).
    if (t.includes("[S")) {
      const ml = lineStart(t, cut);
      const me = lineEnd(t, cut);
      for (const r of findMarkers(t.slice(ml, me < 0 ? len : me))) {
        if (cut > ml + r.start && cut < ml + r.end) cut = ml + r.end;
      }
    }

    // Inside a link's destination "](https://…": the URL doesn't render; skip it when it's complete.
    const lineHead = t.slice(lineStart(t, cut), cut);
    const open = lineHead.lastIndexOf("](");
    if (open >= 0 && !lineHead.includes(")", open + 2)) {
      const close = t.indexOf(")", cut);
      const nl = lineEnd(t, cut);
      if (close >= 0 && (nl < 0 || close < nl)) cut = close + 1;
    }

    // An open ``double-backtick`` code span: remend doesn't close these, so the backticks would show
    // as text until the closing run arrives. Show the span whole once it's complete.
    const cls = lineStart(t, cut);
    const lineSoFar = t.slice(cls, cut);
    const ticks = FENCE.test(lineSoFar) ? [] : [...lineSoFar.matchAll(/`{2,}/g)];
    if (ticks.length % 2 === 1) {
      const run = ticks[ticks.length - 1]!;
      const runStart = cls + run.index!;
      const close = t.indexOf(run[0], Math.max(cut, runStart + run[0].length));
      const nl = lineEnd(t, cut);
      if (close >= 0 && (nl < 0 || close < nl)) cut = close + run[0].length;
      else if (nl < 0) return final ? len : runStart; // the line is still arriving: wait for the close
    }

    // Never end on inline syntax ("text *", "**", "a\"): include the next real character.
    if (cut >= len && (final || !INLINE.has(t[len - 1]!))) return len;
    if (INLINE.has(t[cut - 1]!)) {
      let j = cut;
      while (j < len && INLINE.has(t[j - 1]!)) j++;
      if (INLINE.has(t[j - 1]!)) {
        // Only syntax left: hold back to before it.
        if (final) return len;
        let k = cut;
        while (k > cls && INLINE.has(t[k - 1]!)) k--;
        return k;
      }
      cut = j;
    }

    cut = pastFormula(spans, graphemeCut(t, cut));
    if (cut === before || cut >= len) break;
  }
  return Math.min(cut, len);
}

// ---------------------------------------------------------------------------------------------------
// 3. When each character appeared

interface Birth {
  /** Characters [from, to) appeared between t0 and t1 (ms), spread evenly. */
  from: number;
  to: number;
  t0: number;
  t1: number;
}

export class FadeClock {
  /** The current frame time (ms). */
  now = 0;
  private births: Birth[] = [];
  private listeners = new Set<() => void>();

  /**
   * @param fadeMs how long a letter fades in
   * @param keepMs extra time a letter keeps its element after its fade, so taking the element away
   *               (the letter becomes plain text) happens only once the animation has surely ended
   * @param groupMs birth times are rounded down to a multiple of this, so letters of one slot share
   *               an element (see SMOOTH.fadeGroupMs)
   */
  constructor(
    private readonly fadeMs: number = SMOOTH.fadeMs,
    private readonly keepMs: number = SMOOTH.fadeKeepMs,
    private readonly groupMs: number = SMOOTH.fadeGroupMs,
  ) {}

  /** Characters [from, to) became visible during the frame from t0 to t1. */
  add(from: number, to: number, t0: number, t1: number) {
    if (to > from) this.births.push({ from, to, t0: Math.min(t0, t1), t1 });
  }

  /** Move to frame time `now` and forget letters whose fade is over. */
  tick(now: number) {
    this.now = now;
    const cutoff = now - this.fadeMs - this.keepMs;
    let drop = 0;
    while (drop < this.births.length && this.births[drop]!.t1 <= cutoff) drop++;
    if (drop) this.births.splice(0, drop);
  }

  /** Smallest character index that may still be fading (Infinity if none). */
  get youngFrom(): number {
    return this.births.length ? this.births[0]!.from : Infinity;
  }

  /**
   * When character `i` appeared (ms, on the performance.now() / document.timeline clock), spread
   * evenly over the frame it appeared in and rounded down to its group slot; null when its fade is
   * over (or it's older than anything recorded). Constant for a letter, so its fade can start exactly
   * then, whenever it's rendered; letters of one slot expire together.
   */
  born(i: number): number | null {
    const b = this.births;
    if (!b.length || i < b[0]!.from) return null;
    for (let k = b.length - 1; k >= 0; k--) {
      const s = b[k]!;
      if (i >= s.to) return k === b.length - 1 ? this.now : null; // past the visible text (a repaired "**")
      if (i >= s.from) {
        const raw = s.t0 + ((s.t1 - s.t0) * (i - s.from + 1)) / (s.to - s.from);
        const t = Math.floor(raw / this.groupMs) * this.groupMs;
        return this.now - t >= this.fadeMs + this.keepMs ? null : t;
      }
    }
    return null;
  }

  /** Clear everything (a reset to the full text). */
  clear() {
    this.births = [];
  }

  subscribe = (fn: () => void) => {
    this.listeners.add(fn);
    return () => void this.listeners.delete(fn);
  };

  emit() {
    for (const fn of this.listeners) fn();
  }
}

// ---------------------------------------------------------------------------------------------------
// 4. Wrapping the newest letters (a rehype step, run on one Streamdown block)

type HText = { type: "text"; value: string };
type HElement = { type: "element"; tagName: string; properties?: Record<string, unknown>; children: HNode[] };
type HNode = HText | HElement | { type: string; children?: HNode[]; value?: string };
type HParent = { children: HNode[] };

/** No fade in these: code blocks are rendered from their text by the highlighter; SVG/math are not text. */
const SKIP = new Set(["pre", "svg", "math", "annotation", "script", "style", "textarea"]);

export interface WrapParams {
  /** The block's Markdown source (as Streamdown parsed it). */
  source: string;
  /** Index of the block's first character in the clock's text. */
  start: number;
  /** When character `i` of the clock's text appeared (FadeClock.born); null once its fade is over. */
  born: (i: number) => number | null;
  /** Smallest index that may still be fading. */
  youngFrom: number;
  /**
   * Maps a position (start + an index in the source) to the clock's text, when the source isn't the
   * clock's text itself (formulas rewritten by normalizeMath). Default: the same position.
   */
  toClock?: (i: number) => number;
}

function graphemes(s: string): Array<{ index: number; segment: string }> {
  if (segmenter === undefined) segmenter = typeof Intl !== "undefined" && "Segmenter" in Intl ? new Intl.Segmenter() : null;
  if (segmenter) return Array.from(segmenter.segment(s), (g) => ({ index: g.index, segment: g.segment }));
  const out: Array<{ index: number; segment: string }> = [];
  let i = 0;
  for (const ch of s) {
    out.push({ index: i, segment: ch });
    i += ch.length;
  }
  return out;
}

/**
 * The element for a group of fading letters (those of one text node that appeared in the same slot).
 * Its tag name carries the index of its first letter in the text: React keys children by tag name and
 * position among same-named siblings, so a unique name keeps the same DOM element for the same letters
 * on every re-render however the text before it changes, and the animation (animateLetters) can find
 * their birth time. Custom element names need a hyphen; "sd-" + index is a valid one.
 */
export const fadeTag = (i: number) => `sd-${i}`;
export const fadeIndex = (tagName: string) => Number(tagName.slice(3));

/** The pieces for one text node: plain text for letters that are done, an element per group of fading ones. */
function splitText(value: string, absStart: number, p: WrapParams, toClock: (i: number) => number): HNode[] | null {
  const parts: HNode[] = [];
  let plain = "";
  let group: { start: number; born: number; text: string } | null = null;
  const flushGroup = () => {
    if (!group) return;
    parts.push({
      type: "element",
      tagName: fadeTag(group.start),
      properties: { className: ["sd-fade"] },
      children: [{ type: "text", value: group.text }],
    });
    group = null;
  };
  for (const g of graphemes(value)) {
    const abs = toClock(absStart + g.index);
    const born = abs < p.youngFrom ? null : p.born(abs);
    if (born === null) {
      flushGroup();
      plain += g.segment;
      continue;
    }
    if (plain) {
      parts.push({ type: "text", value: plain });
      plain = "";
    }
    if (group && group.born === born) group.text += g.segment;
    else {
      flushGroup();
      group = { start: abs, born, text: g.segment };
    }
  }
  flushGroup();
  if (plain) parts.push({ type: "text", value: plain });
  return parts.some((x) => x.type === "element") ? parts : null;
}

const classOf = (n: HElement) => {
  const c = n.properties?.className;
  return Array.isArray(c) ? (c as string[]) : typeof c === "string" ? c.split(" ") : [];
};
/** A rendered formula (lib/rehype-math.ts): fades as one piece, never letter by letter. */
const isFormula = (n: HElement) => classOf(n).includes("math");
const texOf = (n: HElement) => String(n.properties?.dataTex ?? "");

/**
 * Wrap the letters of `tree` that are still fading, one element per group that appeared together
 * (<sd-123 class="sd-fade">), which animateLetters then fades in. A formula is wrapped whole.
 * Text nodes are matched to the block's source from the end (text in Markdown appears verbatim in
 * its source, so this finds each node's position without hast positions, which sanitizing drops).
 * Only nodes that reach into the young range are touched; everything older stays as it is.
 */
export function wrapYoungText(tree: HParent, p: WrapParams): number {
  const items: Array<{ node: HText | HElement; parent: HParent; index: number }> = [];
  const collect = (n: HParent) => {
    n.children.forEach((c, index) => {
      if (c.type === "text") items.push({ node: c as HText, parent: n, index });
      else if (c.type === "element") {
        const el = c as HElement;
        if (isFormula(el)) items.push({ node: el, parent: n, index });
        else if (!SKIP.has(el.tagName)) collect(el);
      } else if (c.type === "root") collect(c as HParent);
    });
  };
  collect(tree);

  const toClock = p.toClock ?? ((i: number) => i);
  let cursor = p.source.length;
  let wrapped = 0;
  for (let k = items.length - 1; k >= 0; k--) {
    const { node, parent, index } = items[k]!;
    if (node.type === "element") {
      // A formula: find its TeX in the source (a display formula in a quote or list lost its line
      // prefixes: then its last line), and fade it from when its end appeared.
      const tex = texOf(node);
      let pos = tex ? p.source.lastIndexOf(tex, Math.max(0, cursor - tex.length)) : -1;
      if (pos < 0 && tex) {
        const lastLine = tex.slice(tex.lastIndexOf("\n") + 1);
        const q = lastLine ? p.source.lastIndexOf(lastLine, Math.max(0, cursor - lastLine.length)) : -1;
        if (q >= 0) pos = Math.max(0, q + lastLine.length - tex.length);
      }
      if (pos < 0) pos = Math.max(0, cursor - tex.length);
      const endAt = toClock(p.start + Math.min(p.source.length, pos + tex.length));
      cursor = pos;
      if (endAt < p.youngFrom) break;
      const born = p.born(endAt);
      if (born !== null) {
        const display = classOf(node).includes("math-display");
        parent.children.splice(index, 1, {
          type: "element",
          tagName: fadeTag(endAt),
          properties: { className: display ? ["sd-fade", "sd-block"] : ["sd-fade"] },
          children: [node],
        });
        wrapped++;
      }
      continue;
    }
    const value = node.value;
    if (!value.trim()) continue;
    let pos = cursor - value.length >= 0 ? p.source.lastIndexOf(value, cursor - value.length) : -1;
    if (pos < 0) pos = Math.max(0, cursor - value.length); // decoded entity or escape: close enough
    cursor = pos;
    const absStart = p.start + pos;
    if (toClock(absStart + value.length) <= p.youngFrom) break; // this node and everything before it is opaque
    const pieces = splitText(value, absStart, p, toClock);
    if (pieces) {
      parent.children.splice(index, 1, ...pieces);
      wrapped++;
    }
  }
  return wrapped;
}

// ---------------------------------------------------------------------------------------------------
// 5. Starting the fades (in the browser, after each render)

const started = new WeakSet<Element>();
const FADE_KEYFRAMES = [{ opacity: 0 }, { opacity: 1 }];

/** Fading letters are at the end of the text: elements looked at without finding (more of) them. */
const LOOK = 300;
/** The element before `el` under `root`, last things first; not into a letter's element or a formula. */
function before(el: Element, root: Element, into: boolean): Element | null {
  if (into && el.lastElementChild) return el.lastElementChild;
  let e: Element | null = el;
  while (e && e !== root) {
    if (e.previousElementSibling) return e.previousElementSibling;
    e = e.parentElement;
  }
  return null;
}

/**
 * Give each letter element under `root` that has no fade yet its fade, on the document timeline from
 * the moment the letter appeared (so letters of one frame are staggered, a late render doesn't delay
 * a fade, and an element that React re-created picks up where the old one was). Only the end is searched.
 */
export function animateLetters(root: Element, clock: FadeClock, c: SmoothConfig = SMOOTH): number {
  let n = 0;
  let left = LOOK;
  let into = true;
  for (let el = root.lastElementChild; el && left > 0; el = before(el, root, into)) {
    left--;
    const fades = el.classList.contains("sd-fade");
    into = !fades && !el.classList.contains("katex");
    if (!fades) continue;
    left = LOOK;
    if (started.has(el)) continue;
    started.add(el);
    const born = clock.born(fadeIndex(el.tagName.toLowerCase()));
    if (born === null || typeof el.animate !== "function") continue;
    const anim = el.animate(FADE_KEYFRAMES, { duration: c.fadeMs, easing: FADE_EASING, fill: "backwards" });
    anim.startTime = born;
    n++;
  }
  return n;
}
