// A file's text while it's written. It arrives in pieces a few times a second; here it flows in evenly (the spring of
// lib/smooth.ts), in its colours, new letters fade in, and the view glides along at the end unless the reader scrolled up.
// All of it is put straight into the page, line by line: only what is new is worked on, so a long file costs no more than
// a short one.

import { behind } from "@/lib/behind";
import { codePlugin } from "@/lib/code-plugin";
import { FADE_EASING, SMOOTH, type SmoothConfig } from "@/lib/smooth-config";
import { type RevealState, stepReveal } from "@/lib/smooth";
import { type ReactNode, useEffect, useLayoutEffect, useRef } from "react";

/** Pieces come further apart than a reply's tokens: a softer spring evens them out. */
const SPRING = { ...SMOOTH, omega: 9 };
/** And for those that come only about twice a second, as from pi: with the one above it would stop and go. */
export const FAR_APART: SmoothConfig = { ...SMOOTH, omega: 4, softLagS: 1, hardLagChars: 4000 };
/** The view's way to the end: this much of it (1/e) in this many ms. */
const GLIDE_MS = 110;
/** Lines are kept in parts of this many; those out of sight aren't laid out. */
const PART = 100;
/** Text that was there already gets its colours in steps of about this many characters. */
const COLOR_STEP = 4_000;
/** A line longer than this gets its colours when it's complete. */
const LONG_LINE = 2_000;
/** Scrolled to within this many pixels of the end, the view follows again. */
const NEAR = 40;

type Language = Parameters<typeof codePlugin.highlight>[0]["language"];
/** A word of code. */
export interface Tok { content: string; htmlStyle?: Record<string, string> }

/** Up to where the text can be shown: never half of a character that takes two units. */
export function wholeCut(text: string, x: number): number {
  const n = Math.min(text.length, Math.floor(x));
  const c = text.charCodeAt(n - 1);
  return n > 0 && n < text.length && c >= 0xd800 && c < 0xdc00 ? n - 1 : n;
}

/** The first `n` letters of a line, in words; what the highlighter doesn't know (yet) as one without a colour. */
export function words(row: readonly Tok[] | undefined, line: string, n: number): Tok[] {
  const out: Tok[] = [];
  let at = 0;
  for (const t of row ?? []) {
    if (at >= n || !line.startsWith(t.content, at)) break;
    out.push(at + t.content.length <= n ? t : { ...t, content: t.content.slice(0, n - at) });
    at += t.content.length;
  }
  if (at < n) out.push({ content: line.slice(at, n) });
  return out;
}

/** The colours at a place in a line. */
export function styleAt(row: readonly Tok[] | undefined, col: number): Tok["htmlStyle"] {
  let at = 0;
  for (const t of row ?? []) if ((at += t.content.length) > col) return t.htmlStyle;
  return undefined;
}

function dress(el: HTMLElement, style: Tok["htmlStyle"]) {
  el.className = style ? "code-tk" : "";
  el.removeAttribute("style");
  for (const [k, v] of Object.entries(style ?? {})) el.style.setProperty(k === "color" ? "--c" : k, v);
}

/** One line on the page: what has faded in, in words, and the newest letters. */
class Line {
  readonly el = document.createElement("span");
  private readonly calm = document.createElement("span");
  private readonly young: Array<{ el: HTMLElement; born: number; col: number }> = [];
  /** How many of its letters have faded in. */
  private old = 0;
  text = "";

  constructor(readonly index: number) {
    this.el.append(this.calm);
  }

  get complete(): boolean {
    return this.text.endsWith("\n");
  }
  get still(): boolean {
    return this.young.length === 0;
  }

  /** `born` null: without a fade. */
  add(s: string, born: number | null, row: readonly Tok[] | undefined) {
    const col = this.text.length;
    this.text += s;
    if (born === null) {
      this.old = this.text.length;
      return;
    }
    const el = document.createElement("span");
    el.textContent = s;
    dress(el, styleAt(row, col));
    this.el.append(el);
    el.animate([{ opacity: 0 }, { opacity: 1 }], { duration: SPRING.fadeMs, easing: FADE_EASING });
    this.young.push({ el, born, col });
  }

  age(now: number, row: readonly Tok[] | undefined) {
    let added = "";
    while (this.young[0] && now - this.young[0].born > SPRING.fadeMs + SPRING.fadeKeepMs) {
      const { el } = this.young.shift()!;
      added += el.textContent;
      el.remove();
    }
    if (!added) return;
    this.old += added.length;
    if (this.old > LONG_LINE && !(this.complete && this.still)) this.calm.append(added);
    else this.draw(row);
  }

  draw(row: readonly Tok[] | undefined) {
    this.calm.replaceChildren(...words(row, this.text, this.old).map((t) => {
      if (!t.htmlStyle) return document.createTextNode(t.content);
      const el = document.createElement("span");
      el.textContent = t.content;
      dress(el, t.htmlStyle);
      return el;
    }));
  }

  /** The highlighter knows more now. */
  recolour(row: readonly Tok[] | undefined) {
    for (const y of this.young) dress(y.el, styleAt(row, y.col));
    if (this.old <= LONG_LINE) this.draw(row);
  }
}

class Flow {
  private text = "";
  private at: RevealState = { x: 0, v: 0 };
  /** How much is on the page. */
  private cut = 0;
  private rate = 0;
  private counted = 0;
  /** Lines that still change: letters fade in, or colours are missing. */
  private open: Line[] = [];
  private newest: Line | null = null;
  private part!: HTMLElement;
  private inPart = 0;
  private widest = 0;
  private rows: readonly (readonly Tok[])[] = [];
  /** How much of the text `rows` is about; how often the text began anew. */
  private read = 0;
  private round = 0;
  private busy = false;
  private frame = 0;
  private last = 0;
  private follow = true;
  private pinned = false;
  private top = 0;
  /** Nothing more comes: the rest appears quickly. */
  private done = false;
  private readonly calm = matchMedia("(prefers-reduced-motion: reduce)").matches;

  constructor(private readonly box: HTMLElement, private readonly pre: HTMLElement, private readonly language: string, text: string, private readonly spring: SmoothConfig, private readonly diff: boolean, /** Long lines break. */ private readonly wraps: boolean) {
    this.begin(text);
  }

  /** Always at its end: the reader can't scroll it. */
  pin(on: boolean) {
    this.pinned = on;
    if (!on) return;
    this.follow = true;
    this.toEnd();
  }

  /** The box got another height. */
  resized() {
    if (this.follow) this.toEnd();
  }

  end(done: boolean) {
    this.done = done;
  }

  set(text: string) {
    if (text === this.text) return;
    if (!text.startsWith(this.text)) return this.begin(text);
    this.text = text;
    this.colour();
    this.run();
  }

  /** What was there before the panel opened is simply there. */
  private begin(text: string) {
    this.round++;
    [this.text, this.at, this.cut, this.counted] = [text, { x: text.length, v: 0 }, 0, text.length];
    [this.open, this.newest, this.rows, this.read, this.busy, this.inPart, this.widest] = [[], null, [], 0, false, 0, 0];
    this.pre.replaceChildren();
    this.newPart();
    this.show(text.length, null);
    this.colour();
    if (this.follow) this.toEnd();
    this.run();
  }

  stop() {
    this.round++;
    cancelAnimationFrame(this.frame);
    this.frame = 0;
  }

  /** The reader scrolls up: the view stays. Back at the end: it follows again. */
  scrolled() {
    const el = this.box;
    // (Selecting text, or a search in the page, can move it all the same.)
    if (this.pinned) return void (el.scrollTop < this.top - 2 && this.toEnd());
    const left = el.scrollHeight - el.clientHeight - el.scrollTop;
    if (el.scrollTop < this.top - 2) this.follow = false;
    else if (left < NEAR) this.follow = true;
    this.top = el.scrollTop;
    this.above();
  }

  private run() {
    if (this.frame) return;
    this.last = performance.now();
    this.frame = requestAnimationFrame(this.step);
  }

  private newPart() {
    // The one before is complete: its size is known while it's skipped.
    if (this.part) {
      const high = this.wraps ? `${this.part.offsetHeight}px` : `${this.inPart}lh`;
      this.part.className = "live-part";
      this.part.style.containIntrinsicSize = `auto ${this.widest}ch auto ${high}`;
    }
    this.part = document.createElement("div");
    this.pre.append(this.part);
    this.inPart = this.widest = 0;
  }

  /** Puts the text up to `to` on the page. */
  private show(to: number, born: number | null) {
    while (this.cut < to) {
      if (!this.newest || this.newest.complete) {
        if (this.inPart === PART) this.newPart();
        this.newest = new Line((this.newest?.index ?? -1) + 1);
        this.part.append(this.newest.el);
        this.open.push(this.newest);
        this.inPart++;
      }
      const nl = this.text.indexOf("\n", this.cut) + 1;
      const end = nl > 0 && nl <= to ? nl : to;
      if (this.diff && !this.newest.text) this.newest.el.className = lineClass(this.text[this.cut]);
      this.newest.add(this.text.slice(this.cut, end), born, this.rows[this.newest.index]);
      if (born === null) this.newest.draw(undefined);
      this.widest = Math.max(this.widest, this.newest.text.length);
      this.cut = end;
    }
  }

  /** Whether a line's colours are final: the highlighter has read all of it. */
  private known = (l: Line) => !this.language || l.index < this.rows.length - 1;

  /** Asks for the colours of what has come. The highlighter goes on from the lines it has read. */
  private colour() {
    if (!this.language || this.busy || this.read >= this.text.length) return;
    let to = this.text.length;
    if (to - this.read > COLOR_STEP * 1.5) to = this.text.indexOf("\n", this.read + COLOR_STEP) + 1 || to;
    this.busy = true;
    const round = this.round;
    const got = (r: { tokens: readonly (readonly Tok[])[] }) => {
      if (round !== this.round) return;
      [this.rows, this.read, this.busy] = [r.tokens, to, false];
      this.open = this.open.filter((l) => {
        if (l.index >= this.rows.length) return true;
        l.recolour(this.rows[l.index]);
        if (l.complete && l.still && this.known(l)) {
          l.draw(this.rows[l.index]);
          return false;
        }
        return true;
      });
      this.run();
    };
    const now = codePlugin.highlight({ code: this.text.slice(0, to), language: this.language as Language, isIncomplete: true, themes: codePlugin.getThemes() }, got);
    if (now) got(now);
  }

  private toEnd() {
    this.box.scrollTop = this.box.scrollHeight;
    this.top = this.box.scrollTop;
    this.above();
  }

  /** For a fade at the top, where there is more. */
  private above() {
    this.box.toggleAttribute("data-above", this.top > 1);
  }

  private readonly step = (now: number) => {
    const ms = Math.max(0, now - this.last);
    this.last = now;
    const s = Math.min(ms, 2000) / 1000;
    if (s > 0) this.rate += ((this.text.length - this.counted) / s - this.rate) * (1 - Math.exp(-s / SPRING.rateTauS));
    this.counted = this.text.length;
    const atOnce = this.calm || behind();
    this.at = atOnce ? { x: this.text.length, v: 0 } : stepReveal(this.at, { target: this.text.length, dt: s, rate: this.rate, finishing: this.done }, this.spring);
    this.show(Math.max(this.cut, wholeCut(this.text, this.at.x)), atOnce ? null : now);
    this.colour();

    let fading = false;
    this.open = this.open.filter((l) => {
      if (l.still) return !(l.complete && this.known(l) && (l.draw(this.rows[l.index]), true));
      l.age(now, this.rows[l.index]);
      fading ||= !l.still;
      return !(l.complete && l.still && this.known(l));
    });

    let left = 0;
    if (this.follow) {
      const end = this.box.scrollHeight - this.box.clientHeight;
      left = end - this.top;
      if (left > 0) {
        this.top = Math.min(end, this.top + Math.max(0.5, left * (1 - Math.exp(-ms / GLIDE_MS))));
        this.box.scrollTop = this.top;
        this.above();
      }
    }
    const more = this.cut < this.text.length || fading || left >= 0.5;
    this.frame = more ? requestAnimationFrame(this.step) : 0;
  };
}

/** Added and removed lines in their colours, by what they begin with. */
export const lineClass = (sign: string | undefined) => (sign === "+" ? "changes-added-line" : sign === "-" || sign === "\u2212" ? "changes-removed-line" : "");

interface LiveCodeProps {
  text: string;
  /** For the highlighter; "" for none. */
  language: string;
  spring?: SmoothConfig;
  /** Its lines begin with + and -. */
  diff?: boolean;
  /** Nothing more comes. */
  done?: boolean;
  /** Instead of the look of a file; long lines break. */
  className?: string;
  /** Small, and always at its end. */
  pinned?: boolean;
  /** What it is, for those who can't see it. */
  label?: string;
  /** Above the text. */
  children?: ReactNode;
}
export function LiveCode({ text, language, spring = SPRING, diff = false, done = false, className, pinned = false, label, children }: LiveCodeProps) {
  const wraps = className !== undefined;
  const box = useRef<HTMLDivElement>(null);
  const pre = useRef<HTMLPreElement>(null);
  const flow = useRef<Flow | null>(null);
  const newest = useRef(text);
  useLayoutEffect(() => {
    const f = (flow.current = new Flow(box.current!, pre.current!, language, newest.current, spring, diff, wraps));
    const size = new ResizeObserver(() => f.resized());
    size.observe(box.current!);
    return () => {
      size.disconnect();
      f.stop();
    };
  }, [language, spring, diff, wraps]);
  useLayoutEffect(() => flow.current?.pin(pinned), [pinned]);
  useEffect(() => flow.current?.end(done), [done]);
  useEffect(() => {
    newest.current = text;
    flow.current?.set(text);
  }, [text]);
  return (
    <div ref={box} className={className ?? "thin-scroll file-scroll file-code"} tabIndex={pinned ? undefined : 0} role={label && "group"} aria-label={label} onScroll={() => flow.current?.scrolled()}>
      {children}
      <pre ref={pre} className={className ? undefined : "file-plain"} />
    </div>
  );
}
