// A file's text while it's written. It arrives in pieces a few times a second; here it flows in evenly (the spring of
// lib/smooth.ts), new letters fade in, and the view glides along at the end unless the reader scrolled up. All of it is
// put straight into the page: only what is new is added, so a long file costs no more than a short one.

import { FADE_EASING, SMOOTH } from "@/lib/smooth-config";
import { type RevealState, stepReveal } from "@/lib/smooth";
import { useEffect, useLayoutEffect, useRef } from "react";

/** Pieces come further apart than a reply's tokens: a softer spring evens them out. */
const SPRING = { ...SMOOTH, omega: 9 };
/** The view's way to the end: this much of it (1/e) in this many ms. */
const GLIDE_MS = 110;
/** Finished text is kept in blocks of about this many characters, so that new text only lays out the last one. */
const BLOCK = 8_000;
/** Scrolled to within this many pixels of the end, the view follows again. */
const NEAR = 40;

/** Up to where the text can be shown: never half of a character that takes two units. */
export function wholeCut(text: string, x: number): number {
  const n = Math.min(text.length, Math.floor(x));
  const c = text.charCodeAt(n - 1);
  return n > 0 && n < text.length && c >= 0xd800 && c < 0xdc00 ? n - 1 : n;
}

class Flow {
  private text: string;
  private at: RevealState;
  /** How much is on the page. */
  private cut = 0;
  private rate = 0;
  private counted: number;
  private block!: Text;
  private young: Array<{ el: HTMLElement; born: number }> = [];
  private frame = 0;
  private last = 0;
  private follow = true;
  private top = 0;
  private readonly still = matchMedia("(prefers-reduced-motion: reduce)").matches;

  constructor(private readonly box: HTMLElement, private readonly pre: HTMLElement, text: string) {
    // What was there before the panel opened is simply there.
    this.text = text;
    this.at = { x: text.length, v: 0 };
    this.counted = text.length;
    this.clear();
    this.settle(text);
    this.cut = text.length;
    this.toEnd();
  }

  set(text: string) {
    if (text === this.text) return;
    const goesOn = text.startsWith(this.text);
    this.text = text;
    if (!goesOn || this.still) {
      if (!goesOn) {
        this.clear();
        this.cut = 0;
      }
      this.settle(text.slice(this.cut));
      this.cut = this.counted = text.length;
      this.at = { x: text.length, v: 0 };
      if (this.follow) this.toEnd();
      return;
    }
    if (!this.frame) {
      this.last = performance.now();
      this.frame = requestAnimationFrame(this.step);
    }
  }

  stop() {
    cancelAnimationFrame(this.frame);
    this.frame = 0;
  }

  /** The reader scrolls up: the view stays. Back at the end: it follows again. */
  scrolled() {
    const el = this.box;
    const left = el.scrollHeight - el.clientHeight - el.scrollTop;
    if (el.scrollTop < this.top - 2) this.follow = false;
    else if (left < NEAR) this.follow = true;
    this.top = el.scrollTop;
  }

  private clear() {
    this.pre.replaceChildren();
    this.young = [];
    this.newBlock();
  }

  private newBlock() {
    const el = document.createElement("div");
    this.block = document.createTextNode("");
    el.append(this.block);
    this.pre.append(el);
  }

  /** Adds finished text. A block ends with a line, whose end the next block's start stands for. */
  private settle(s: string) {
    let from = 0;
    while (this.block.length + s.length - from > BLOCK) {
      const nl = s.indexOf("\n", from + Math.max(0, BLOCK - this.block.length));
      if (nl < 0 || this.young.length) break;
      this.block.appendData(s.slice(from, nl + 1));
      this.newBlock();
      from = nl + 1;
    }
    this.block.appendData(s.slice(from));
  }

  /** Letters that have faded in join the finished text. When that is long enough, the rest moves on to a new block. */
  private join(old: string) {
    const nl = this.block.length > BLOCK ? old.lastIndexOf("\n") + 1 : 0;
    this.block.appendData(nl ? old.slice(0, nl) : old);
    if (!nl) return;
    this.newBlock();
    this.block.appendData(old.slice(nl));
    this.block.after(...this.young.map((y) => y.el));
  }

  private toEnd() {
    this.box.scrollTop = this.box.scrollHeight;
    this.top = this.box.scrollTop;
  }

  private readonly step = (now: number) => {
    const ms = Math.max(0, now - this.last);
    this.last = now;
    const s = Math.min(ms, 2000) / 1000;
    if (s > 0) this.rate += ((this.text.length - this.counted) / s - this.rate) * (1 - Math.exp(-s / SPRING.rateTauS));
    this.counted = this.text.length;
    this.at = stepReveal(this.at, { target: this.text.length, dt: s, rate: this.rate, finishing: false }, SPRING);

    // Faded in: plain text from now on, oldest first, so the order stays.
    let old = "";
    while (this.young[0] && now - this.young[0].born > SPRING.fadeMs + SPRING.fadeKeepMs) {
      const { el } = this.young.shift()!;
      old += el.textContent;
      el.remove();
    }
    if (old) this.join(old);

    const cut = Math.max(this.cut, wholeCut(this.text, this.at.x));
    if (cut > this.cut) {
      const el = document.createElement("span");
      el.textContent = this.text.slice(this.cut, cut);
      this.block.parentNode!.appendChild(el);
      el.animate([{ opacity: 0 }, { opacity: 1 }], { duration: SPRING.fadeMs, easing: FADE_EASING });
      this.young.push({ el, born: now });
      this.cut = cut;
    }

    let left = 0;
    if (this.follow) {
      const end = this.box.scrollHeight - this.box.clientHeight;
      left = end - this.top;
      if (left > 0) {
        this.top = Math.min(end, this.top + Math.max(0.5, left * (1 - Math.exp(-ms / GLIDE_MS))));
        this.box.scrollTop = this.top;
      }
    }
    const more = this.cut < this.text.length || this.young.length > 0 || left >= 0.5;
    this.frame = more ? requestAnimationFrame(this.step) : 0;
  };
}

export function LiveCode({ text }: { text: string }) {
  const box = useRef<HTMLDivElement>(null);
  const pre = useRef<HTMLPreElement>(null);
  const flow = useRef<Flow | null>(null);
  const first = useRef(text);
  useLayoutEffect(() => {
    const f = (flow.current = new Flow(box.current!, pre.current!, first.current));
    return () => f.stop();
  }, []);
  useEffect(() => {
    first.current = text;
    flow.current?.set(text);
  }, [text]);
  return (
    <div ref={box} className="thin-scroll file-scroll file-code" tabIndex={0} onScroll={() => flow.current?.scrolled()}>
      <pre ref={pre} className="file-plain" />
    </div>
  );
}
