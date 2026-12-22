// A long text that is already there when it's opened isn't drawn in one go: that would hold up the page for seconds.
// What the reader sees first (the end of an answer, the start of a thought) is drawn at once. The rest is empty room of
// about the right height, filled in from there outwards, a bit between frames (lib/later), and at once where the reader
// scrolls to. What is on the screen stays where it is while the rest gets its real height.
// React-free apart from flushSync: components/Segments.tsx asks it what to draw.

import { flushSync } from "react-dom";
import { later } from "./later";
import type { Part, Piece } from "./split";

/** Shorter texts are drawn at once. */
const LONG = 8000;
/** Characters drawn right away for each pixel of the window's height: a bit more than fits. */
const FIRST = 4.5;

/** How text is set where it stands, to guess heights. */
interface Setting {
  width: number;
  char: number;
  line: number;
}

/** For tests: draw everything at once. */
export const filling = { off: false };

export class Fill {
  private listeners = new Set<() => void>();
  /** Everything from `lo` on and before `hi` is drawn, and what's in `more`. */
  private lo: number;
  private hi: number;
  private more = new Set<number>();
  /** Close to the screen: these go first. */
  private soon: number[] = [];
  private stop: (() => void) | null = null;
  private rooms = new Map<number, HTMLElement>();
  setting: Setting = { width: 700, char: 7.2, line: 26 };

  /** `from`: where the reader starts. Null when the text is short. */
  static of(text: string, from: "start" | "end"): Fill | null {
    return filling.off || text.length < LONG ? null : new Fill(text.length, from);
  }
  private constructor(length: number, private readonly from: "start" | "end") {
    const first = Math.max(3000, innerHeight * FIRST);
    this.lo = from === "end" ? length - first : length;
    this.hi = from === "end" ? 0 : first;
  }

  subscribe = (fn: () => void) => {
    this.listeners.add(fn);
    return () => void this.listeners.delete(fn);
  };
  private changed() {
    for (const fn of [...this.listeners]) fn();
  }

  /** Whether [start, end) is to be drawn. */
  has(start: number, end: number): boolean {
    return end > this.lo || start < this.hi || this.more.has(start);
  }

  /** It's on the page: measure how text is set there, and go on with the rest. */
  begin(el: HTMLElement, groups: Part[][]) {
    const style = getComputedStyle(el);
    const box = el.parentElement?.clientWidth || el.clientWidth;
    this.setting = { width: Math.max(200, box), char: charWidth(`${style.fontSize} ${style.fontFamily}`), line: parseFloat(style.lineHeight) || 26 };
    const units = groups.flat().flatMap((p) => p.pieces.map((x) => x.start));
    let k = this.from === "end" ? units.length - 1 : 0;
    this.changed();
    this.stop = later(() => {
      const next = this.soon.pop();
      if (next !== undefined) {
        this.now(next);
        return true;
      }
      if (this.from === "end") {
        while (k >= 0 && units[k]! >= this.lo) k--;
        if (k < 0) return false;
        this.draw(units[k]!, () => (this.lo = units[k]!));
        return k > 0;
      }
      while (k < units.length && units[k]! < this.hi) k++;
      if (k >= units.length) return false;
      this.draw(units[k]!, () => (this.hi = units[k]! + 1));
      return k < units.length - 1;
    });
  }
  end() {
    this.stop?.();
    this.stop = null;
  }

  /** The reader is near. */
  near(start: number) {
    this.soon.push(start);
  }
  /** It's on the screen. */
  now(start: number) {
    if (!this.more.has(start)) this.draw(start, () => this.more.add(start));
  }

  /** Empty room on the page. */
  room(start: number, el: HTMLElement | null) {
    if (el) this.rooms.set(start, el);
    else this.rooms.delete(start);
  }

  private draw(start: number, change: () => void) {
    const el = this.rooms.get(start) ?? null;
    inPlace(el, () => {
      change();
      this.changed();
    }, el?.tagName === "SPAN");
  }
}

/** Draws what `change` asks for in place of the empty room `el`. Browsers keep what is on the screen where it is when
 * something above it changes its height; but not Safari, and none does it inside one paragraph (`within`). */
export function inPlace(el: HTMLElement | null, change: () => void, within = false) {
  const scroller = el && (within || !anchors()) ? scrollerOf(el) : null;
  const above = !!scroller && el!.getBoundingClientRect().bottom <= scroller.getBoundingClientRect().top;
  const [height, top] = [scroller?.scrollHeight ?? 0, scroller?.scrollTop ?? 0];
  flushSync(change);
  if (scroller && above) scroller.scrollTop = top + scroller.scrollHeight - height;
}

const widths = new Map<string, number>();
/** How wide a letter is, on average (px). */
function charWidth(font: string): number {
  let w = widths.get(font);
  if (w === undefined) {
    const cx = document.createElement("canvas").getContext("2d");
    if (cx) cx.font = font;
    const sample = "The quick brown fox jumps over the lazy dog, and then it rests for a while.";
    widths.set(font, (w = (cx?.measureText(sample).width ?? 0) / sample.length || 7.2));
  }
  return w;
}

const anchors = () => typeof CSS !== "undefined" && CSS.supports("overflow-anchor", "auto");

/** The element that scrolls `el` up and down. (A wide table or code block scrolls too, but only sideways.) */
export function scrollerOf(el: Element): HTMLElement | null {
  for (let e = el.parentElement; e; e = e.parentElement) {
    if (/auto|scroll/.test(getComputedStyle(e).overflowY) && e.scrollHeight > e.clientHeight + 1) return e;
  }
  return null;
}

const watchers = new Map<number, WeakMap<Element | Document, { io: IntersectionObserver; calls: Map<Element, () => void> }>>();
/** Calls `fn` once when `el` is on the screen or at most `margin` px from it. */
export function whenNear(el: Element, fn: () => void, margin = 1200): () => void {
  const root = scrollerOf(el);
  const key = root ?? document;
  const same = watchers.get(margin) ?? new WeakMap();
  watchers.set(margin, same);
  let w = same.get(key);
  if (!w) {
    const calls = new Map<Element, () => void>();
    const io = new IntersectionObserver((list) => {
      for (const e of list) {
        if (!e.isIntersecting) continue;
        const call = calls.get(e.target);
        calls.delete(e.target);
        io.unobserve(e.target);
        call?.();
      }
    }, { root, rootMargin: `${margin}px 0px` });
    same.set(key, (w = { io, calls }));
  }
  const { io, calls } = w;
  calls.set(el, fn);
  io.observe(el);
  return () => {
    calls.delete(el);
    io.unobserve(el);
  };
}

/** About how high a piece will be (px). */
export function heightOf(part: Part, piece: Piece, s: Setting): number {
  const lines = piece.text.trimEnd().split("\n");
  if (part.kind === "table") return lines.length * 37;
  if (part.kind === "code") return (lines.length - 2) * 20.8 + 62;
  const wide = part.kind === "list" || part.kind === "quote" ? s.width - 24 : s.width;
  let h = 0;
  let code = false;
  for (const l of lines) {
    const t = l.trim();
    if (/^(?:> ?)*(`{3,}|~{3,})/.test(t)) {
      h += code ? 25 : 51;
      code = !code;
    } else if (code) h += 20.8;
    else if (!t || t === ">") h += part.kind === "list" ? 0 : 16;
    else if (/^#{1,6} /.test(t)) h += s.line + 14;
    else h += Math.max(1, Math.ceil((t.length * s.char) / (wide - (l.length - l.trimStart().length) * 6))) * s.line + (part.kind === "list" ? 4 : 0);
  }
  return Math.round(h + (part.kind === "wall" ? 0 : 16));
}
